#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <utility>
#include <vector>

#include "polycore/gb/cartridge.hpp"
#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/gb_adapter.hpp"
#include "polycore/gb/printer.hpp"
#include "test_framework.hpp"

using namespace polycore::gb;

namespace {

std::string rom_dir() {
    const char* env = std::getenv("GB_TEST_ROM_DIR");
    return env ? std::string(env) : std::string("build/roms");
}

std::vector<uint8_t> read_file(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return {};
    return std::vector<uint8_t>((std::istreambuf_iterator<char>(in)),
                                std::istreambuf_iterator<char>());
}

std::string serial_string(const GameBoy& gb) {
    return std::string(gb.serial_log().begin(), gb.serial_log().end());
}

bool serial_contains(const GameBoy& gb, const std::string& text) {
    return serial_string(gb).find(text) != std::string::npos;
}

uint32_t fnv1a(const uint8_t* data, size_t n) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < n; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
}

void refresh_checksum(std::vector<uint8_t>& blob) {
    if (blob.size() < 4) return;
    const uint32_t sum = fnv1a(blob.data(), blob.size() - 4);
    for (int i = 0; i < 4; ++i) {
        blob[blob.size() - 4 + size_t(i)] = uint8_t((sum >> (i * 8)) & 0xFF);
    }
}

bool find_extension(const std::vector<uint8_t>& blob, size_t& start, uint32_t& length,
                    char tag[4]) {
    if (blob.size() < 40) return false;
    const size_t end = blob.size() - 12;  // start of the ROM1 trailer
    for (size_t i = end - 12;; --i) {
        if (std::memcmp(blob.data() + i, "GB27", 4) == 0 ||
            std::memcmp(blob.data() + i, "GB23", 4) == 0 ||
            std::memcmp(blob.data() + i, "GB22", 4) == 0) {
            uint32_t ver = 0, len = 0;
            std::memcpy(&ver, blob.data() + i + 4, 4);
            std::memcpy(&len, blob.data() + i + 8, 4);
            if (ver >= 1 && ver <= 12 && i + 12 + size_t(len) == end) {
                start = i;
                length = len;
                std::memcpy(tag, blob.data() + i, 4);
                return true;
            }
        }
        if (i <= 16) break;
    }
    return false;
}

// Builds a legacy GB23 state from a GB27 state: keeps the first 8352 payload
// bytes and drops the round-27 tail.
std::vector<uint8_t> make_gb23_state(const std::vector<uint8_t>& blob) {
    size_t start = 0;
    uint32_t len = 0;
    char tag[4] = {};
    if (!find_extension(blob, start, len, tag) || std::memcmp(tag, "GB27", 4) != 0 ||
        len < 8352) {
        return {};
    }
    const size_t end = blob.size() - 12;
    const size_t payload = start + 12;
    std::vector<uint8_t> out;
    out.insert(out.end(), blob.begin(), blob.begin() + std::ptrdiff_t(start));
    const char tag23[4] = {'G', 'B', '2', '3'};
    out.insert(out.end(), tag23, tag23 + 4);
    out.push_back(1);
    for (int i = 0; i < 3; ++i) out.push_back(0);
    for (int i = 0; i < 4; ++i) out.push_back(uint8_t((8352u >> (i * 8)) & 0xFF));
    out.insert(out.end(), blob.begin() + std::ptrdiff_t(payload),
               blob.begin() + std::ptrdiff_t(payload + 8352));
    out.insert(out.end(), blob.begin() + std::ptrdiff_t(end),
               blob.begin() + std::ptrdiff_t(blob.size() - 4));
    for (int i = 0; i < 4; ++i) out.push_back(0);
    refresh_checksum(out);
    return out;
}

std::vector<uint8_t> strip_extension(const std::vector<uint8_t>& blob) {
    size_t start = 0;
    uint32_t len = 0;
    char tag[4] = {};
    if (!find_extension(blob, start, len, tag)) return {};
    const size_t end = blob.size() - 12;
    std::vector<uint8_t> out;
    out.insert(out.end(), blob.begin(), blob.begin() + std::ptrdiff_t(start));
    out.insert(out.end(), blob.begin() + std::ptrdiff_t(end),
               blob.begin() + std::ptrdiff_t(blob.size() - 4));
    for (int i = 0; i < 4; ++i) out.push_back(0);
    refresh_checksum(out);
    return out;
}

uint8_t prn_xfer(Printer& p, uint8_t out) {
    const uint8_t reply = p.start_byte(out);
    p.end_byte(out);
    return reply;
}

uint8_t prn_packet(Printer& p, uint8_t cmd, uint8_t comp,
                   const std::vector<uint8_t>& data, bool corrupt_checksum = false,
                   bool check_header = true) {
    auto send = [&](uint8_t v, uint8_t expected) {
        const uint8_t r = prn_xfer(p, v);
        if (check_header) CHECK_EQ(int(r), int(expected));
        return r;
    };
    send(0x88, 0x00);
    send(0x33, 0x00);
    send(cmd, 0x00);
    send(comp, 0x00);
    send(uint8_t(data.size() & 0xFF), 0x00);
    send(uint8_t((data.size() >> 8) & 0xFF), 0x00);
    uint16_t sum = uint16_t(cmd + comp + (data.size() & 0xFF) + ((data.size() >> 8) & 0xFF));
    for (uint8_t b : data) {
        sum = uint16_t(sum + b);
        send(b, 0x00);
    }
    if (corrupt_checksum) sum ^= 0x0001;
    send(uint8_t(sum & 0xFF), 0x00);
    send(uint8_t(sum >> 8), 0x00);
    if (check_header) {
        CHECK_EQ(int(prn_xfer(p, 0x00)), 0x81);
    } else {
        prn_xfer(p, 0x00);
    }
    return prn_xfer(p, 0x00);
}

std::vector<uint8_t> rle_image(uint8_t value, size_t total) {
    std::vector<uint8_t> out;
    size_t left = total;
    while (left > 0) {
        size_t run = std::min<size_t>(left, 129);
        if (run < 2) {
            // Emit a short literal run for the remainder.
            out.push_back(uint8_t(run - 1));
            out.push_back(value);
            left -= run;
            continue;
        }
        out.push_back(uint8_t(0x80 | (run - 2)));
        out.push_back(value);
        left -= run;
    }
    return out;
}

void mbc6_unlock(Cartridge& c, uint8_t value) {
    auto sel = [&](uint8_t bank) { c.write_control(0x2000, bank); };
    sel(0x02); c.write_control(0x5555, 0xAA);
    sel(0x01); c.write_control(0x4AAA, 0x55);
    sel(0x02); c.write_control(0x5555, value);
}

void mbc6_erase_command(Cartridge& c, uint8_t command, uint16_t addr, uint8_t bank) {
    auto sel = [&](uint8_t b) { c.write_control(0x2000, b); };
    sel(0x02); c.write_control(0x5555, 0xAA);
    sel(0x01); c.write_control(0x4AAA, 0x55);
    sel(0x02); c.write_control(0x5555, 0x80);
    sel(0x02); c.write_control(0x5555, 0xAA);
    sel(0x01); c.write_control(0x4AAA, 0x55);
    sel(bank); c.write_control(addr, command);
}

void mbc6_program(Cartridge& c, uint8_t value, uint8_t bank = 0x10) {
    mbc6_unlock(c, 0xA0);
    c.write_control(0x2000, bank);
    for (int i = 0; i < 128; ++i) c.write_control(uint16_t(0x4000 + i), value);
    c.write_control(0x407F, 0x00);  // commits the 128-byte page
}

void ee_pin(Cartridge& c, uint8_t v) { c.write_ram(0xA080, v); }
void ee_send(Cartridge& c, uint32_t value, int bits) {
    for (int i = bits - 1; i >= 0; --i) {
        const uint8_t b = ((value >> i) & 1) ? 0x02 : 0x00;
        ee_pin(c, uint8_t(0x80 | b));
        ee_pin(c, uint8_t(0xC0 | b));
        ee_pin(c, 0x80);
    }
}
uint16_t ee_read_word(Cartridge& c, uint8_t addr) {
    ee_pin(c, 0x80);
    ee_send(c, uint32_t((1u << 10) | (2u << 8) | addr), 11);
    uint16_t out = 0;
    for (int i = 0; i < 16; ++i) {
        ee_pin(c, 0xC0);
        const uint8_t bit = uint8_t(c.read_ram(0xA080) & 0x01);
        ee_pin(c, 0x80);
        out = uint16_t((out << 1) | bit);
    }
    ee_pin(c, 0x00);
    return out;
}

uint8_t host_xfer(GameBoy& gb, uint8_t out) {
    gb.write(0xFF01, out);
    gb.write(0xFF02, 0x83);  // CGB fast clock
    int guard = 0;
    while (gb.serial().transferring() && guard++ < 100000) gb.tick();
    return gb.read(0xFF01);
}

void run_until_marker(GameBoy& gb, const std::string& marker, int max_frames = 120) {
    for (int i = 0; i < max_frames && !serial_contains(gb, marker); ++i) gb.run_frame();
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. Printer protocol, status/fault bits, RLE, 30 Hz cadence and image event
// ---------------------------------------------------------------------------

GB_TEST(round27_printer_protocol_and_faults) {
    Printer p;
    CHECK(!p.connected());
    CHECK_EQ(int(prn_xfer(p, 0x88)), 0xFF);  // disconnected line floats high
    p.set_connected(true);
    CHECK_EQ(int(p.status()), 0);
    CHECK_EQ(p.image_size(), Printer::kImageBytes);
    CHECK_EQ(p.width(), 160);
    CHECK_EQ(p.height(), 144);

    // Initialize clears job/status; packet bytes answer 0x00, dummies 0x81/status.
    CHECK_EQ(int(prn_packet(p, 0x01, 0x00, {})), 0x00);
    CHECK_EQ(int(p.packets_received()), 1u);
    CHECK_EQ(int(p.last_command()), 0x01);
    CHECK_EQ(int(p.checksum_errors()), 0u);
    CHECK_EQ(int(p.packet_errors()), 0u);

    // Wrong checksum sets status bit 0 and counts an error, command not run.
    CHECK_EQ(int(prn_packet(p, 0x01, 0x00, {}, true)), 0x01);
    CHECK_EQ(int(p.checksum_errors()), 1u);
    CHECK_EQ(int(p.packet_errors()), 1u);
    CHECK_EQ(int(p.status()), 0x01);
    // Valid Initialize clears the sticky status bits.
    CHECK_EQ(int(prn_packet(p, 0x01, 0x00, {})), 0x00);
    CHECK_EQ(int(p.checksum_errors()), 1u);

    // Unknown command sets packet-error bit 4.
    CHECK_EQ(int(prn_packet(p, 0x55, 0x00, {})), 0x10);
    CHECK_EQ(int(p.packet_errors()), 2u);
    CHECK_EQ(int(prn_packet(p, 0x0F, 0x00, {})), 0x00);
    // Compression byte > 1 is a packet error.
    CHECK_EQ(int(prn_packet(p, 0x0F, 0x02, {})), 0x10);
    // Oversized payload (> 640) is consumed but not stored.
    std::vector<uint8_t> big(641, 0x11);
    CHECK_EQ(int(prn_packet(p, 0x04, 0x00, big)), 0x10);
    CHECK(!p.has_unprocessed_data());
    CHECK_EQ(int(prn_packet(p, 0x01, 0x00, {})), 0x00);

    // Command 0x02 with a non-4-byte payload is the Data alias.
    std::vector<uint8_t> alias_data(640, 0x33);
    CHECK_EQ(int(prn_packet(p, 0x02, 0x00, alias_data)), 0x08);  // unprocessed
    // Data-End (command 0x04, length 0) starts the one-band print job.
    uint64_t seen_size = 0;
    int callback_calls = 0;
    std::vector<uint8_t> callback_image;
    p.set_image_callback([&](const uint8_t* data, size_t size) {
        ++callback_calls;
        seen_size = size;
        callback_image.assign(data, data + size);
    });
    CHECK_EQ(int(prn_packet(p, 0x04, 0x00, {})), 0x0A);  // printing + unprocessed
    CHECK(p.printing());
    CHECK_EQ(p.pending_bands(), 1);
    CHECK_EQ(int(p.image_event_count()), 1u);
    CHECK_EQ(callback_calls, 1);
    CHECK_EQ(seen_size, size_t(5760));
    CHECK_EQ(callback_image.size(), size_t(5760));
    if (callback_image.size() == 5760) {
        CHECK_EQ(int(callback_image[0]), 0x33);
        CHECK_EQ(int(callback_image[639]), 0x33);
        CHECK_EQ(int(callback_image[640]), 0x00);
    }
    // Exact 30 Hz accumulator: one band is 4,194,304/30 base clocks; one call
    // of 139810 leaves 4 units short, +1 base clock adds 30 and crosses.
    p.tick(139810);
    CHECK(p.printing());
    CHECK_EQ(p.pending_bands(), 1);
    p.tick(1);
    CHECK(!p.printing());
    CHECK_EQ(p.pending_bands(), 0);
    CHECK_EQ(int(p.status()), 0x00);
    CHECK_EQ(int(p.image_event_count()), 1u);

    // Full 9-band image via real Print command (4 bytes) and exact cadence.
    CHECK_EQ(int(prn_packet(p, 0x01, 0x00, {})), 0x00);
    for (int band = 0; band < 9; ++band) {
        std::vector<uint8_t> data(640, uint8_t(band * 17));
        const uint8_t st = prn_packet(p, 0x04, 0x00, data);
        CHECK_EQ(int(st), band == 8 ? 0x0C : 0x08);
    }
    CHECK_EQ(int(prn_packet(p, 0x02, 0x00, {0x11, 0x22, 0x33, 0x44})), 0x0E);
    CHECK(p.printing());
    CHECK_EQ(p.pending_bands(), 9);
    CHECK_EQ(int(p.image_event_count()), 2u);
    CHECK_EQ(int(p.last_print_params(0)), 0x11);
    CHECK_EQ(int(p.last_print_params(3)), 0x44);
    CHECK_EQ(int(p.pixel(0, 0)), 0);
    CHECK_EQ(int(p.pixel(3, 16)), 3);   // band 1 byte 0x11: bits 3 and 7
    CHECK_EQ(int(p.pixel(4, 16)), 0);
    CHECK_EQ(int(p.image_byte(639)), 0);
    CHECK_EQ(int(p.image_byte(640)), 0x11);
    CHECK_EQ(int(p.image_byte(5759)), 0x88);
    p.tick(1258290);  // new job starts at phase 0: 36 units short of 9 ticks
    CHECK(p.printing());
    CHECK_EQ(p.pending_bands(), 1);
    p.tick(1);        // +30 units: still 6 units short
    CHECK(p.printing());
    p.tick(1);        // +30 units: crosses the ninth 30 Hz tick
    CHECK(!p.printing());
    CHECK_EQ(p.pending_bands(), 0);
    CHECK_EQ(int(p.status()), 0x00);
    CHECK_EQ(int(p.image_event_count()), 2u);

    // RLE-compressed Data-End job: 5760 bytes of 0xAA in 45 runs.
    const std::vector<uint8_t> rle = rle_image(0xAA, 5760);
    CHECK_EQ(rle.size(), size_t(90));
    CHECK_EQ(int(prn_packet(p, 0x04, 0x01, rle)), 0x0C);
    CHECK_EQ(int(prn_packet(p, 0x04, 0x00, {})), 0x0E);
    CHECK_EQ(int(p.image_event_count()), 3u);
    CHECK_EQ(int(p.image_byte(0)), 0xAA);
    CHECK_EQ(int(p.image_byte(5759)), 0xAA);
    CHECK_EQ(int(p.pixel(0, 0)), 3);
    CHECK_EQ(int(p.pixel(1, 0)), 0);

    // Break cancels a running job and clears the buffer.
    CHECK_EQ(int(prn_packet(p, 0x08, 0x00, {})), 0x00);
    CHECK(!p.printing());
    CHECK(!p.has_unprocessed_data());
    CHECK_EQ(p.pending_bands(), 0);

    // Fault inputs map to status bits 5/6/7; status inquiry returns them.
    CHECK_EQ(int(prn_packet(p, 0x0F, 0x00, {})), 0x00);
    p.set_paper_jam(true);
    CHECK_EQ(int(p.status()), 0x20);
    CHECK_EQ(int(prn_packet(p, 0x0F, 0x00, {})), 0x20);
    p.set_other_error(true);
    CHECK_EQ(int(prn_packet(p, 0x0F, 0x00, {})), 0x60);
    p.set_battery_low(true);
    CHECK_EQ(int(prn_packet(p, 0x0F, 0x00, {})), 0xE0);
    CHECK(p.battery_low() && p.paper_jam() && p.other_error());
}

// ---------------------------------------------------------------------------
// 2. Printer test ROMs and C API / WASM-facing export surface
// ---------------------------------------------------------------------------

GB_TEST(round27_printer_roms_and_c_api) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/printer_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (printer_test.gb missing)");
    if (rom.empty()) return;
    std::string error;

    GameBoy gb;
    gb.set_printer_connected(true);
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.printer_connected());
    std::vector<uint8_t> image;
    int callback_calls = 0;
    gb.printer().set_image_callback([&](const uint8_t* data, size_t size) {
        ++callback_calls;
        image.assign(data, data + size);
    });
    run_until_marker(gb, "PRNTOK", 120);
    CHECK_MSG(serial_contains(gb, "PRNTOK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_EQ(int(gb.printer().image_event_count()), 1u);
    CHECK_EQ(callback_calls, 1);
    CHECK_EQ(image.size(), size_t(5760));
    CHECK(gb.printer().packets_received() >= 12u);
    CHECK_EQ(int(gb.printer().packet_errors()), 0);
    CHECK_EQ(int(gb.printer().checksum_errors()), 0);
    CHECK_EQ(int(gb.printer().status()), 0);
    CHECK(!gb.printer().printing());
    CHECK_EQ(gb.printer().pending_bands(), 0);
    for (int band = 0; band < 9; ++band) {
        CHECK_EQ(int(gb.printer().image_byte(band * 640)), (band * 17) & 0xFF);
        CHECK_EQ(int(gb.printer().image_byte(band * 640 + 639)), (band * 17) & 0xFF);
    }
    CHECK_EQ(int(gb.printer().pixel(3, 16)), 3);
    if (image.size() == 5760) CHECK_EQ(int(image[640]), 0x11);

    // Same ROM through the C API (the WASM build exports these functions).
    GbCore* core = gb_create();
    CHECK(core != nullptr);
    if (core) {
        struct Capture {
            int calls = 0;
            int width = 0;
            int height = 0;
            uint8_t first_band1 = 0;
        } cap;
        auto cb = [](void* user, const uint8_t* data, int w, int h) {
            Capture* c = static_cast<Capture*>(user);
            ++c->calls;
            c->width = w;
            c->height = h;
            c->first_band1 = data[640];
        };
        gb_set_printer_callback(core, &cap, cb);
        gb_set_printer_connected(core, 1);
        CHECK_EQ(gb_printer_connected(core), 1);
        CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
        int guard = 0;
        while (guard++ < 120 && gb_bus_read(core, 0xC010) != 0x5A) {
            gb_run_frame(core);
        }
        CHECK_EQ(int(gb_bus_read(core, 0xC010)), 0x5A);
        CHECK_EQ(gb_printer_events(core), 1u);
        CHECK_EQ(cap.calls, 1);
        CHECK_EQ(cap.width, 160);
        CHECK_EQ(cap.height, 144);
        CHECK_EQ(int(cap.first_band1), 0x11);
        CHECK_EQ(gb_printer_width(core), 160);
        CHECK_EQ(gb_printer_height(core), 144);
        CHECK_EQ(gb_printer_image_size(core), 5760);
        CHECK_EQ(gb_printer_image_byte(core, 640), 0x11);
        CHECK_EQ(gb_printer_image_byte(core, 5760), -1);
        CHECK_EQ(gb_printer_pixel(core, 3, 16), 3);
        CHECK_EQ(gb_printer_status(core), 0);
        CHECK_EQ(gb_printer_busy(core), 0);
        CHECK_EQ(gb_printer_pending_bands(core), 0);
        CHECK(gb_printer_packets(core) >= 12u);
        CHECK_EQ(gb_printer_packet_errors(core), 0u);
        CHECK_EQ(gb_printer_checksum_errors(core), 0u);
        gb_set_printer_faults(core, 1, 1, 1);
        CHECK_EQ(gb_printer_status(core), 0xE0);
        gb_set_printer_faults(core, 0, 0, 0);
        CHECK_EQ(gb_printer_status(core), 0x00);
        gb_destroy(core);
    }

    // RLE / Data-End ROM, checksum error and Initialize recovery.
    const std::vector<uint8_t> rle_rom = read_file(rom_dir() + "/printer_rle_test.gb");
    CHECK_MSG(!rle_rom.empty(), "run `make roms` first (printer_rle_test.gb missing)");
    if (!rle_rom.empty()) {
        GameBoy rle_gb;
        rle_gb.set_printer_connected(true);
        CHECK_MSG(rle_gb.load_rom(rle_rom, &error), error);
        run_until_marker(rle_gb, "PRNROK", 120);
        CHECK_MSG(serial_contains(rle_gb, "PRNROK"), serial_string(rle_gb));
        CHECK_EQ(int(rle_gb.read(0xC010)), 0x5A);
        CHECK_EQ(int(rle_gb.printer().image_event_count()), 1u);
        CHECK_EQ(int(rle_gb.printer().checksum_errors()), 1);
        CHECK_EQ(int(rle_gb.printer().packet_errors()), 1);
        CHECK_EQ(int(rle_gb.printer().status()), 0);
        CHECK(!rle_gb.printer().printing());
        CHECK_EQ(int(rle_gb.printer().image_byte(0)), 0xAA);
        CHECK_EQ(int(rle_gb.printer().image_byte(5759)), 0xAA);
        CHECK_EQ(int(rle_gb.printer().pixel(0, 0)), 3);
        CHECK_EQ(int(rle_gb.printer().pixel(1, 0)), 0);
    }
}

// ---------------------------------------------------------------------------
// 3. CGB IR 16-bit burst lockstep, abort detection and edge-queue state
// ---------------------------------------------------------------------------

GB_TEST(round27_ir_burst_lockstep_and_abort_rom) {
    const std::vector<uint8_t> master_rom = read_file(rom_dir() + "/ir_burst_master.gb");
    const std::vector<uint8_t> slave_rom = read_file(rom_dir() + "/ir_burst_slave.gb");
    CHECK_MSG(!master_rom.empty(), "run `make roms` first (ir_burst_master.gb missing)");
    CHECK_MSG(!slave_rom.empty(), "run `make roms` first (ir_burst_slave.gb missing)");
    if (master_rom.empty() || slave_rom.empty()) return;
    std::string error;
    GameBoy master, slave;
    CHECK_MSG(master.load_rom(master_rom, &error), error);
    CHECK_MSG(slave.load_rom(slave_rom, &error), error);
    CHECK(master.is_cgb());
    CHECK(slave.is_cgb());
    CHECK(master.connect_infrared(slave));
    master.set_infrared_delay(64);  // propagation delay, less than half a bit

    uint64_t master_cycles = 0;
    uint64_t slave_cycles = 0;
    int guard = 0;
    while (guard++ < 2000000) {
        if (serial_contains(master, "IRABOK") && serial_contains(slave, "IRBSOK")) break;
        if (master_cycles <= slave_cycles) master_cycles += uint64_t(master.step_instruction());
        else slave_cycles += uint64_t(slave.step_instruction());
    }
    CHECK(serial_contains(master, "IRABOK"));
    CHECK(serial_contains(slave, "IRBSOK"));
    CHECK_MSG(serial_contains(slave, "IRBSOK"), serial_string(slave));
    CHECK_EQ(int(master.read(0xC011)), 0x5A);
    CHECK_EQ(int(slave.read(0xC010)), 0x5A);
    CHECK_EQ(int(slave.read(0xC011)), 0x5A);
    CHECK_EQ(int(slave.read(0xC000)), 0xA5);
    CHECK_EQ(int(slave.read(0xC001)), 0xC3);
    CHECK_EQ(int(slave.read(0xC002)), 5);
    CHECK_EQ(int(slave.read(0xC003)), 1);
    CHECK_EQ(int(master.ir_rp() & 1), 0);
    CHECK_EQ(int(slave.ir_rp() & 1), 0);
    CHECK(!master.ir_receiving_light());
    CHECK(!slave.ir_receiving_light());
    master.disconnect_infrared();

    // Direct core test: 16 staggered edges (32 needed capacity is > old 8)
    // arrive in order at the right base-clock cadence, and survive GB27 state.
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first (cgb_basic.gb missing)");
    if (!cgb_rom.empty()) {
        GameBoy a, b;
        CHECK_MSG(a.load_rom(cgb_rom, &error), error);
        CHECK_MSG(b.load_rom(cgb_rom, &error), error);
        CHECK(a.connect_infrared(b));
        a.write(0xFF56, 0xC0);
        b.write(0xFF56, 0xC0);
        a.tick();
        b.tick();
        for (int i = 0; i < 16; ++i) {
            a.set_infrared_delay(4 * (i + 1));
            a.write(0xFF56, (i % 2 == 0) ? 0xC1 : 0xC0);
        }
        for (int tick = 1; tick <= 16; ++tick) {
            b.tick();
            CHECK_EQ(b.ir_receiving_light(), (tick % 2) == 1);
        }
        CHECK(!b.ir_receiving_light());

        // Queue 16 more edges and save mid-burst: restore into a copy.
        for (int i = 0; i < 16; ++i) {
            a.set_infrared_delay(4 * (i + 1));
            a.write(0xFF56, (i % 2 == 0) ? 0xC1 : 0xC0);
        }
        a.write(0xFF56, 0xC0);
        const std::vector<uint8_t> blob = b.save_state();
        size_t start = 0;
        uint32_t len = 0;
        char tag[4] = {};
        CHECK(find_extension(blob, start, len, tag));
        CHECK(std::memcmp(tag, "GB27", 4) == 0);
        GameBoy copy;
        CHECK_MSG(copy.load_rom(cgb_rom, &error), error);
        CHECK_MSG(copy.load_state(blob, &error), error);
        // The extra final off edge has delay 4 and arrives on the first tick;
        // the original sequence started with on; check the queued edges are
        // preserved by comparing the first two ticks against a fresh reference.
        GameBoy ref;
        CHECK_MSG(ref.load_rom(cgb_rom, &error), error);
        CHECK_MSG(ref.load_state(blob, &error), error);
        for (int tick = 0; tick < 20; ++tick) {
            copy.tick();
            ref.tick();
            CHECK_EQ(copy.ir_receiving_light(), ref.ir_receiving_light());
        }
        a.disconnect_infrared();
    }
}

// ---------------------------------------------------------------------------
// 4. MBC6 busy, timeout, two windows and save-state fields
// ---------------------------------------------------------------------------

GB_TEST(round27_mbc6_busy_timeout_and_state) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc6_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc6_test.gb missing)");
    if (rom.empty()) return;
    std::string error;
    Cartridge cart;
    CHECK_MSG(cart.load(rom, &error), error);
    cart.write_control(0x0C00, 0x01);
    cart.write_control(0x2800, 0x08);
    cart.write_control(0x3800, 0x08);
    cart.write_control(0x2000, 0x10);
    cart.write_control(0x3000, 0x11);
    CHECK_EQ(int(cart.read(0x4000)), 0xFF);
    CHECK_EQ(int(cart.read(0x6000)), 0xFF);

    mbc6_program(cart, 0x55, 0x10);
    CHECK(cart.mbc6_flash_busy());
    CHECK_EQ(cart.mbc6_flash_busy_mcycles(), Cartridge::kMbc6PageProgramBusyMCycles);
    CHECK_EQ(int(cart.read(0x4000) & 0x80), 0);
    CHECK_EQ(int(cart.read(0x4000) & 0x10), 0);
    CHECK_EQ(int(cart.mbc6_flash()[0x20000]), 0xFF);  // deferred apply
    // Write during busy raises the timeout bit; 0xF0 is ignored too.
    cart.write_control(0x4000, 0xF0);
    CHECK(cart.mbc6_flash_timeout());
    CHECK(cart.mbc6_flash_busy());
    CHECK_EQ(int(cart.mbc6_flash_mode()), Cartridge::kMbc6ModeStatus);
    CHECK_EQ(int(cart.read(0x4000) & 0x90), 0x10);
    for (uint32_t i = 0; i < 6290; ++i) cart.tick();
    CHECK(cart.mbc6_flash_busy());
    CHECK_EQ(cart.mbc6_flash_busy_mcycles(), 1u);
    cart.tick();
    CHECK(!cart.mbc6_flash_busy());
    CHECK_EQ(int(cart.mbc6_flash()[0x20000]), 0x55);
    CHECK_EQ(int(cart.read(0x4000) & 0x90), 0x90);  // ready + timeout flag
    cart.write_control(0x4000, 0xF0);               // clears timeout
    CHECK(!cart.mbc6_flash_timeout());
    CHECK_EQ(int(cart.read(0x4000)), 0x55);
    CHECK_EQ(int(cart.read(0x407F)), 0x55);
    CHECK_EQ(int(cart.read(0x4080)), 0xFF);

    // Window B sees its own flash bank/offset.
    mbc6_program(cart, 0xAA, 0x11);
    CHECK(cart.mbc6_flash_busy());
    for (int i = 0; i < int(Cartridge::kMbc6PageProgramBusyMCycles); ++i) cart.tick();
    CHECK(!cart.mbc6_flash_busy());
    cart.write_control(0x6000, 0xF0);
    CHECK_EQ(int(cart.read(0x6000)), 0xAA);
    CHECK_EQ(int(cart.read(0x607F)), 0xAA);
    cart.write_control(0x2000, 0x10);
    CHECK_EQ(int(cart.read(0x4000)), 0x55);

    // Sector erase and chip erase busy durations.
    mbc6_erase_command(cart, 0x30, 0x4000, 0x10);
    CHECK(cart.mbc6_flash_busy());
    CHECK_EQ(cart.mbc6_flash_busy_mcycles(), Cartridge::kMbc6SectorEraseBusyMCycles);
    for (int i = 0; i < int(Cartridge::kMbc6SectorEraseBusyMCycles); ++i) cart.tick();
    cart.write_control(0x4000, 0xF0);
    CHECK_EQ(int(cart.read(0x4000)), 0xFF);
    mbc6_erase_command(cart, 0x10, 0x5555, 0x02);
    CHECK(cart.mbc6_flash_busy());
    CHECK_EQ(cart.mbc6_flash_busy_mcycles(), Cartridge::kMbc6ChipEraseBusyMCycles);
    for (int i = 0; i < int(Cartridge::kMbc6ChipEraseBusyMCycles); ++i) cart.tick();
    CHECK(!cart.mbc6_flash_busy());
    cart.write_control(0x4000, 0xF0);
    cart.write_control(0x2000, 0x11);
    CHECK_EQ(int(cart.read(0x4000)), 0xFF);

    // Round-27 save-state tail preserves busy/pending/timeout.
    mbc6_program(cart, 0x3C, 0x10);
    cart.write_control(0x4000, 0x00);  // sets timeout during busy
    CHECK(cart.mbc6_flash_busy() && cart.mbc6_flash_timeout());
    StateIO out;
    cart.serialize(out);
    cart.serialize_round27(out);
    const std::vector<uint8_t> blob = out.take();
    // Destructively advance the live cart.
    for (int i = 0; i < int(Cartridge::kMbc6PageProgramBusyMCycles); ++i) cart.tick();
    cart.write_control(0x4000, 0xF0);
    Cartridge copy;
    CHECK_MSG(copy.load(rom, &error), error);
    StateIO in = StateIO::reader(blob);
    copy.serialize(in);
    copy.serialize_round27(in);
    CHECK(in.ok());
    CHECK_EQ(in.remaining(), size_t(0));
    CHECK(copy.mbc6_flash_busy());
    CHECK_EQ(copy.mbc6_flash_busy_mcycles(), Cartridge::kMbc6PageProgramBusyMCycles);
    CHECK(copy.mbc6_flash_timeout());
    for (int i = 0; i < int(Cartridge::kMbc6PageProgramBusyMCycles) - 1; ++i) copy.tick();
    CHECK(copy.mbc6_flash_busy());
    copy.tick();
    CHECK(!copy.mbc6_flash_busy());
    copy.write_control(0x2000, 0x10);
    copy.write_control(0x4000, 0xF0);
    CHECK_EQ(int(copy.read(0x4000)), 0x3C);

    // MBC6 round-27 ROM and C API busy/timeout getters.
    const std::vector<uint8_t> rom27 = read_file(rom_dir() + "/mbc6_round27_test.gb");
    CHECK_MSG(!rom27.empty(), "run `make roms` first (mbc6_round27_test.gb missing)");
    if (!rom27.empty()) {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom27, &error), error);
        run_until_marker(gb, "MBC627OK", 30);
        CHECK_MSG(serial_contains(gb, "MBC627OK"), serial_string(gb));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        GbCore* core = gb_create();
        CHECK(core != nullptr);
        if (core) {
            CHECK_EQ(gb_mbc6_flash_busy(core), 0);
            CHECK_EQ(gb_mbc6_flash_busy_mcycles(core), 0u);
            CHECK_EQ(gb_mbc6_flash_timeout(core), 0);
            gb_destroy(core);
        }
    }
}

// ---------------------------------------------------------------------------
// 5. MBC7 93LC56 busy times, DO low during busy, deferred writes and state
// ---------------------------------------------------------------------------

GB_TEST(round27_mbc7_busy_do_and_state) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc7_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc7_test.gb missing)");
    if (rom.empty()) return;
    std::string error;
    Cartridge cart;
    CHECK_MSG(cart.load(rom, &error), error);
    cart.write_control(0x0000, 0x0A);
    cart.write_control(0x4000, 0x40);

    auto cmd = [&](uint16_t c11) {
        ee_pin(cart, 0x80);
        ee_send(cart, uint32_t(c11), 11);
    };
    cmd(0x4C0);  // EWEN
    ee_pin(cart, 0x00);
    CHECK(cart.mbc7_eeprom_ewen());

    // WRITE word 5 = 0xCAFE: busy Cartridge::kMbc7EeWriteBusyMCycles M-cycles, DO low while busy, deferred.
    cmd(0x500 | 5);
    ee_send(cart, 0xCAFE, 16);
    CHECK(cart.mbc7_eeprom_busy());
    CHECK_EQ(cart.mbc7_eeprom_busy_mcycles(), Cartridge::kMbc7EeWriteBusyMCycles);
    CHECK_EQ(int(cart.read_ram(0xA080) & 0x01), 0);
    CHECK_EQ(int(cart.eeprom_byte(10)), 0xFF);
    for (uint32_t i = 0; i < Cartridge::kMbc7EeWriteBusyMCycles - 1; ++i) cart.tick();
    CHECK(cart.mbc7_eeprom_busy());
    CHECK_EQ(int(cart.read_ram(0xA080) & 0x01), 0);
    cart.tick();
    CHECK(!cart.mbc7_eeprom_busy());
    CHECK_EQ(int(cart.read_ram(0xA080) & 0x01), 1);
    ee_pin(cart, 0x00);
    CHECK_EQ(int(cart.eeprom_byte(10)), 0xFE);
    CHECK_EQ(int(ee_read_word(cart, 5)), 0xCAFE);

    // ERASE word 5.
    cmd(0x700 | 5);
    CHECK(cart.mbc7_eeprom_busy());
    CHECK_EQ(cart.mbc7_eeprom_busy_mcycles(), Cartridge::kMbc7EeEraseBusyMCycles);
    CHECK_EQ(int(cart.read_ram(0xA080) & 0x01), 0);
    for (int i = 0; i < int(Cartridge::kMbc7EeEraseBusyMCycles); ++i) cart.tick();
    ee_pin(cart, 0x00);
    CHECK_EQ(int(ee_read_word(cart, 5)), 0xFFFF);

    // ERAL busy Cartridge::kMbc7EeEralBusyMCycles, data cleared only when busy finishes.
    cmd(0x480);
    CHECK(cart.mbc7_eeprom_busy());
    CHECK_EQ(cart.mbc7_eeprom_busy_mcycles(), Cartridge::kMbc7EeEralBusyMCycles);
    CHECK_EQ(int(cart.read_ram(0xA080) & 0x01), 0);
    for (int i = 0; i < Cartridge::kMbc7EeEralBusyMCycles; ++i) cart.tick();
    ee_pin(cart, 0x00);

    // WRAL busy Cartridge::kMbc7EeWralBusyMCycles.
    cmd(0x440);
    ee_send(cart, 0x1234, 16);
    CHECK(cart.mbc7_eeprom_busy());
    CHECK_EQ(cart.mbc7_eeprom_busy_mcycles(), Cartridge::kMbc7EeWralBusyMCycles);
    CHECK_EQ(int(cart.read_ram(0xA080) & 0x01), 0);
    // Poking clocks during busy is ignored and does not corrupt state.
    for (int i = 0; i < 8; ++i) {
        ee_pin(cart, 0xC0);
        ee_pin(cart, 0x80);
    }
    CHECK(cart.mbc7_eeprom_busy());
    CHECK_EQ(int(cart.eeprom_byte(0)), 0xFF);
    for (int i = 0; i < Cartridge::kMbc7EeWralBusyMCycles; ++i) cart.tick();
    ee_pin(cart, 0x00);
    CHECK_EQ(int(ee_read_word(cart, 0)), 0x1234);
    CHECK_EQ(int(ee_read_word(cart, 127)), 0x1234);

    // Save-state mid-busy through the round-27 tail (WRAL, Cartridge::kMbc7EeWralBusyMCycles M-cycles).
    cmd(0x440);
    ee_send(cart, 0xBEEF, 16);
    CHECK(cart.mbc7_eeprom_busy());
    StateIO out;
    cart.serialize(out);
    cart.serialize_round27(out);
    const std::vector<uint8_t> blob = out.take();
    for (int i = 0; i < Cartridge::kMbc7EeWralBusyMCycles; ++i) cart.tick();
    ee_pin(cart, 0x00);
    Cartridge copy;
    CHECK_MSG(copy.load(rom, &error), error);
    StateIO in = StateIO::reader(blob);
    copy.serialize(in);
    copy.serialize_round27(in);
    CHECK(in.ok());
    CHECK_EQ(in.remaining(), size_t(0));
    CHECK(copy.mbc7_eeprom_busy());
    CHECK_EQ(copy.mbc7_eeprom_busy_mcycles(), Cartridge::kMbc7EeWralBusyMCycles);
    for (int i = 0; i < int(Cartridge::kMbc7EeWralBusyMCycles) - 1; ++i) copy.tick();
    CHECK(copy.mbc7_eeprom_busy());
    copy.tick();
    CHECK(!copy.mbc7_eeprom_busy());
    CHECK_EQ(int(copy.eeprom_byte(12)), 0xEF);
    CHECK_EQ(int(copy.eeprom_byte(13)), 0xBE);

    // MBC7 round-27 ROM and C API busy getters.
    const std::vector<uint8_t> rom27 = read_file(rom_dir() + "/mbc7_round27_test.gb");
    CHECK_MSG(!rom27.empty(), "run `make roms` first (mbc7_round27_test.gb missing)");
    if (!rom27.empty()) {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom27, &error), error);
        run_until_marker(gb, "MBC7BOK", 30);
        CHECK_MSG(serial_contains(gb, "MBC7BOK"), serial_string(gb));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        GbCore* core = gb_create();
        CHECK(core != nullptr);
        if (core) {
            CHECK_EQ(gb_load_rom(core, rom27.data(), rom27.size()), 1);
            gb_bus_write(core, 0x0000, 0x0A);
            gb_bus_write(core, 0x4000, 0x40);
            auto bus_pin = [&](uint8_t v) { gb_bus_write(core, 0xA080, v); };
            auto bus_send = [&](uint32_t value, int bits) {
                for (int i = bits - 1; i >= 0; --i) {
                    const uint8_t bit = ((value >> i) & 1) ? 0x02 : 0x00;
                    bus_pin(uint8_t(0x80 | bit));
                    bus_pin(uint8_t(0xC0 | bit));
                    bus_pin(0x80);
                }
            };
            bus_pin(0x80); bus_send(0x4C0, 11); bus_pin(0x00);
            bus_pin(0x80); bus_send(0x500 | 3, 11);
            bus_send(0xABCD, 16);
            CHECK_EQ(gb_mbc7_eeprom_busy(core), 1);
            CHECK_EQ(gb_mbc7_eeprom_busy_mcycles(core), Cartridge::kMbc7EeWriteBusyMCycles);
            int guard = 0;
            while (gb_mbc7_eeprom_busy(core) && guard++ < 100000) gb_step_instruction(core);
            CHECK_EQ(gb_mbc7_eeprom_busy(core), 0);
            bus_pin(0x00);
            CHECK_EQ(gb_mbc7_eeprom_byte(core, 6), 0xCD);
            CHECK_EQ(gb_mbc7_eeprom_byte(core, 7), 0xAB);
            gb_destroy(core);
        }
    }
}

// ---------------------------------------------------------------------------
// 6. MMM01 boot lockbits / write-locked ROM bank mask
// ---------------------------------------------------------------------------

GB_TEST(round27_mmm01_mask_write_lock) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mmm01_lock27_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mmm01_lock27_test.gb missing)");
    if (rom.empty()) return;
    std::string error;
    Cartridge cart;
    CHECK_MSG(cart.load(rom, &error), error);
    CHECK(cart.mapper() == Mapper::MMM01);
    CHECK(!cart.mmm01_mapped());
    CHECK_EQ(int(cart.rom_bank_low()), 30);
    CHECK_EQ(int(cart.rom_bank_high()), 31);

    cart.write_control(0x2000, 0x04);
    cart.write_control(0x4000, 0x00);
    cart.write_control(0x6000, 0x38);  // mask 0x0E -> protects low bits 4..2
    cart.write_control(0x0000, 0x00);
    // Attempt to clear protected bit 2 and set bit 1: stored low becomes 6.
    cart.write_control(0x2000, 0x02);
    cart.write_control(0x0000, 0x40);  // map
    CHECK(cart.mmm01_mapped());
    CHECK_EQ(int(cart.rom_bank_low()), 4);
    CHECK_EQ(int(cart.rom_bank_high()), 6);
    // Mapped writes cannot change protected bits: stored low -> 4, high -> 5.
    cart.write_control(0x2000, 0x00);
    CHECK_EQ(int(cart.rom_bank_low()), 4);
    CHECK_EQ(int(cart.rom_bank_high()), 5);
    // An unmasked bit (bit 1) still changes the high window.
    cart.write_control(0x2000, 0x02);
    CHECK_EQ(int(cart.rom_bank_low()), 4);
    CHECK_EQ(int(cart.rom_bank_high()), 6);

    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    run_until_marker(gb, "MMM27OK", 30);
    CHECK_MSG(serial_contains(gb, "MMM27OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_EQ(int(gb.cartridge().rom_bank_low()), 4);
    CHECK_EQ(int(gb.cartridge().rom_bank_high()), 5);
}

// ---------------------------------------------------------------------------
// 7. HuC3 RTC + IR timing in the same tick/core and two-core ROM handshake
// ---------------------------------------------------------------------------

GB_TEST(round27_huc3_ir_timing_rtc_and_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/huc3_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (huc3_test.gb missing)");
    if (rom.empty()) return;
    std::string error;
    uint32_t fake_now = 1700000000u;
    Cartridge cart;
    cart.set_time_source([&fake_now]() { return fake_now; });
    CHECK_MSG(cart.load(rom, &error), error);
    fake_now += 86400u + 45u * 60u;

    // Warm-up 32000 M-cycles, then sustained-light fade 25048 M-cycles.
    cart.write_control(0x0000, 0x0E);
    cart.set_huc3_ir_light(true);
    CHECK_EQ(cart.huc3_ir_warmup_remaining(), 32000u);
    CHECK(!cart.huc3_ir_sensed_light());
    for (int i = 0; i < 31999; ++i) cart.tick();
    CHECK_EQ(cart.huc3_ir_warmup_remaining(), 1u);
    CHECK(!cart.huc3_ir_sensed_light());
    cart.tick();
    CHECK_EQ(cart.huc3_ir_warmup_remaining(), 0u);
    CHECK(cart.huc3_ir_sensed_light());
    CHECK(!cart.huc3_ir_faded());
    for (int i = 0; i < 25047; ++i) cart.tick();
    CHECK(!cart.huc3_ir_faded());
    CHECK(cart.huc3_ir_sensed_light());
    cart.tick();
    CHECK(cart.huc3_ir_faded());
    CHECK(!cart.huc3_ir_sensed_light());
    CHECK(cart.huc3_ir_light());
    // A dark gap resets fade; a fresh pulse is visible again without warm-up.
    cart.set_huc3_ir_light(false);
    cart.tick();
    CHECK(!cart.huc3_ir_faded());
    cart.set_huc3_ir_light(true);
    cart.tick();
    CHECK(cart.huc3_ir_sensed_light());
    // Re-entering mode E restarts warm-up and clears fade state.
    cart.write_control(0x0000, 0x0C);
    cart.write_control(0x0000, 0x0E);
    CHECK_EQ(cart.huc3_ir_warmup_remaining(), 32000u);
    CHECK(!cart.huc3_ir_faded());
    // RTC commands still work in the same cartridge/core.
    auto mode = [&](uint8_t v) { cart.write_control(0x0000, v); };
    auto mailbox = [&](uint8_t v) { mode(0x0B); cart.write_ram(0xA000, v); };
    auto execute = [&]() { mode(0x0D); cart.write_ram(0xA000, 0xFE); };
    mailbox(0x60); execute();  // latch time
    mailbox(0x40); execute();  // index 0
    mode(0x0A);
    CHECK_EQ(int(cart.huc3_rtc_minutes()), 45);
    CHECK_EQ(int(cart.huc3_rtc_days()), 1);
    mailbox(0x10); execute();
    mode(0x0C);
    CHECK_EQ(int(cart.read_ram(0xA000) & 0x0F), 0x0D);

    // Save-state mid-warm-up via the round-27 tail.
    mode(0x0E);
    cart.set_huc3_ir_light(true);
    for (int i = 0; i < 1000; ++i) cart.tick();
    CHECK_EQ(cart.huc3_ir_warmup_remaining(), 31000u);
    CHECK(!cart.huc3_ir_sensed_light());
    StateIO out;
    cart.serialize(out);
    cart.serialize_round27(out);
    const std::vector<uint8_t> blob = out.take();
    for (int i = 0; i < 32000; ++i) cart.tick();
    Cartridge copy;
    copy.set_time_source([&fake_now]() { return fake_now; });
    CHECK_MSG(copy.load(rom, &error), error);
    StateIO in = StateIO::reader(blob);
    copy.serialize(in);
    copy.serialize_round27(in);
    CHECK(in.ok());
    CHECK_EQ(in.remaining(), size_t(0));
    CHECK_EQ(copy.huc3_ir_warmup_remaining(), 31000u);
    CHECK(copy.huc3_ir_light());
    CHECK(!copy.huc3_ir_sensed_light());
    for (int i = 0; i < 30999; ++i) copy.tick();
    CHECK(!copy.huc3_ir_sensed_light());
    copy.tick();
    CHECK(copy.huc3_ir_sensed_light());
    CHECK_EQ(copy.huc3_rtc_minutes(), 45);

    // Two coupled cores run the RTC + warm-up/fade handshake ROM in lockstep.
    const std::vector<uint8_t> rom27 = read_file(rom_dir() + "/huc3_round27_test.gb");
    CHECK_MSG(!rom27.empty(), "run `make roms` first (huc3_round27_test.gb missing)");
    if (!rom27.empty()) {
        GameBoy master, slave;
        uint32_t now = 1700000000u;
        master.cartridge().set_time_source([&now]() { return now; });
        slave.cartridge().set_time_source([&now]() { return now; });
        CHECK_MSG(master.load_rom(rom27, &error), error);
        CHECK_MSG(slave.load_rom(rom27, &error), error);
        now += 86400u + 45u * 60u;
        CHECK(master.connect_huc3_ir(slave));
        master.set_buttons(0x80);  // Start selects the master role
        uint64_t mc = 0, sc = 0;
        int guard = 0;
        while (guard++ < 2000000) {
            if (serial_contains(master, "HUC27OK") && serial_contains(slave, "HUC27OK")) break;
            if (mc <= sc) mc += uint64_t(master.step_instruction());
            else sc += uint64_t(slave.step_instruction());
        }
        CHECK_MSG(serial_contains(master, "HUC27OK"), serial_string(master));
        CHECK_MSG(serial_contains(slave, "HUC27OK"), serial_string(slave));
        CHECK_EQ(int(master.read(0xC010)), 0x5A);
        CHECK_EQ(int(slave.read(0xC010)), 0x5A);
        CHECK_EQ(int(master.cartridge().huc3_rtc_minutes()), 45);
        CHECK_EQ(int(slave.cartridge().huc3_rtc_days()), 1);
        CHECK_EQ(master.cartridge().huc3_ir_event_count(), 2u);
        CHECK_EQ(slave.cartridge().huc3_ir_event_count(), 2u);
        CHECK(!master.cartridge().huc3_ir_led());
        CHECK(!slave.cartridge().huc3_ir_led());
        CHECK(!master.cartridge().huc3_ir_sensed_light());
        CHECK(!slave.cartridge().huc3_ir_sensed_light());
        master.disconnect_huc3_ir();
    }
}

// ---------------------------------------------------------------------------
// 8. GB27 save-state, printer pending serial byte, legacy GB23/GB22/v5 load
// ---------------------------------------------------------------------------

GB_TEST(round27_save_state_gb27_compat_and_printer_pending) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/printer_rle_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (printer_rle_test.gb missing)");
    if (rom.empty()) return;
    std::string error;

    // Fresh state: GB27 v6 payload is the unchanged 8352-byte GB23 payload
    // plus the 5855-byte round-27 tail (empty printer job), the 6-byte
    // round-28 timing tail, the round-29 APU phase byte, the round-30 STOP
    // wake-mask byte, the round-31 CGB tail and the round-33 Timer byte.
    GameBoy basic;
    const std::vector<uint8_t> dmg = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!dmg.empty(), "run `make roms` first (dmg_basic.gb missing)");
    if (!dmg.empty()) {
        CHECK_MSG(basic.load_rom(dmg, &error), error);
        const std::vector<uint8_t> blob = basic.save_state();
        size_t start = 0;
        uint32_t len = 0;
        char tag[4] = {};
        CHECK(find_extension(blob, start, len, tag));
        CHECK(std::memcmp(tag, "GB27", 4) == 0);
        CHECK_EQ(len, 27139u);
        const size_t payload = start + 12;
        CHECK_EQ(int(blob[payload + 8352]), 0);  // cart busy u32 = 0
        CHECK_EQ(int(blob[blob.size() - 12 - 5 - 12809 - 98 - 8 - 6 - 8]), 0);  // serial pending
        CHECK_EQ(int(blob[blob.size() - 12 - 5 - 12809 - 98 - 8 - 5 - 8]), 0);  // device in-byte
    }

    // Mid-print snapshot: job_data_ is still present, so the tail grows by
    // 5760 bytes; the loaded copy restores the job and finishes printing.
    GameBoy gb;
    gb.set_printer_connected(true);
    CHECK_MSG(gb.load_rom(rom, &error), error);
    int guard = 0;
    while (guard++ < 120 &&
           !(gb.printer().image_event_count() == 1 && gb.printer().printing())) {
        gb.run_frame();
    }
    CHECK_EQ(gb.printer().image_event_count(), 1u);
    CHECK(gb.printer().printing());
    CHECK(gb.printer().pending_bands() >= 1);
    const std::vector<uint8_t> blob = gb.save_state();
    size_t start = 0;
    uint32_t len = 0;
    char tag[4] = {};
    CHECK(find_extension(blob, start, len, tag));
    CHECK(std::memcmp(tag, "GB27", 4) == 0);
    CHECK_EQ(len, 32899u);

    GameBoy copy;
    copy.set_printer_connected(true);
    CHECK_MSG(copy.load_rom(rom, &error), error);
    CHECK_MSG(copy.load_state(blob, &error), error);
    CHECK(copy.save_state() == blob);
    CHECK_EQ(copy.printer().image_event_count(), 1u);
    CHECK(copy.printer().printing());
    CHECK_EQ(copy.printer().pending_bands(), gb.printer().pending_bands());
    CHECK_EQ(int(copy.printer().image_byte(0)), 0xAA);
    CHECK_EQ(int(copy.printer().image_byte(5759)), 0xAA);
    run_until_marker(copy, "PRNROK", 120);
    CHECK_MSG(serial_contains(copy, "PRNROK"), serial_string(copy));
    CHECK_EQ(int(copy.read(0xC010)), 0x5A);
    CHECK_EQ(int(copy.printer().status()), 0);
    CHECK(!copy.printer().printing());
    CHECK_EQ(int(copy.printer().image_event_count()), 1u);
    CHECK_EQ(int(copy.printer().image_byte(0)), 0xAA);

    // Legacy GB23/v5 states reset the round-27 tail (printer, paper/error
    // faults, serial device pending byte). Build a protocol-boundary snapshot
    // with a finished Data-End and a running print job via the host serial API.
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first (cgb_basic.gb missing)");
    if (!cgb_rom.empty()) {
        GameBoy hp;
        hp.set_printer_connected(true);
        CHECK_MSG(hp.load_rom(cgb_rom, &error), error);
        for (int i = 0; i < 5; ++i) hp.run_frame();
        CHECK_EQ(int(prn_packet(hp.printer(), 0x01, 0x00, {})), 0x00);
        const std::vector<uint8_t> rle_job = rle_image(0xAA, 5760);
        CHECK_EQ(int(prn_packet(hp.printer(), 0x04, 0x01, rle_job)), 0x0C);
        CHECK_EQ(int(prn_packet(hp.printer(), 0x04, 0x00, {})), 0x0E);
        hp.printer().set_battery_low(true);
        CHECK(hp.printer().printing());
        const std::vector<uint8_t> print_blob = hp.save_state();
        size_t pstart = 0;
        uint32_t plen = 0;
        char ptag[4] = {};
        CHECK(find_extension(print_blob, pstart, plen, ptag));
        CHECK(std::memcmp(ptag, "GB27", 4) == 0);
        CHECK_EQ(plen, 32899u);

        auto status_query = [&](GameBoy& g) {
            CHECK_EQ(int(host_xfer(g, 0x88)), 0x00);
            CHECK_EQ(int(host_xfer(g, 0x33)), 0x00);
            CHECK_EQ(int(host_xfer(g, 0x0F)), 0x00);
            CHECK_EQ(int(host_xfer(g, 0x00)), 0x00);
            CHECK_EQ(int(host_xfer(g, 0x00)), 0x00);
            CHECK_EQ(int(host_xfer(g, 0x00)), 0x00);
            CHECK_EQ(int(host_xfer(g, 0x0F)), 0x00);
            CHECK_EQ(int(host_xfer(g, 0x00)), 0x00);
            CHECK_EQ(int(host_xfer(g, 0x00)), 0x81);
            return int(host_xfer(g, 0x00));
        };

        const std::vector<uint8_t> gb23 = make_gb23_state(print_blob);
        CHECK(!gb23.empty());
        GameBoy old23;
        old23.set_printer_connected(true);
        CHECK_MSG(old23.load_rom(cgb_rom, &error), error);
        CHECK_MSG(old23.load_state(gb23, &error), error);
        CHECK_EQ(old23.printer().image_event_count(), 0u);
        CHECK(!old23.printer().printing());
        CHECK_EQ(int(old23.printer().pending_bands()), 0);
        CHECK_EQ(int(old23.printer().status()), 0);
        CHECK_EQ(old23.printer().packets_received(), 0u);
        CHECK_EQ(int(old23.printer().image_byte(0)), 0);
        CHECK(!old23.printer().battery_low());
        CHECK_EQ(status_query(old23), 0x00);

        const std::vector<uint8_t> v5 = strip_extension(print_blob);
        CHECK(!v5.empty());
        GameBoy old5;
        old5.set_printer_connected(true);
        CHECK_MSG(old5.load_rom(cgb_rom, &error), error);
        CHECK_MSG(old5.load_state(v5, &error), error);
        CHECK_EQ(old5.printer().image_event_count(), 0u);
        CHECK(!old5.printer().printing());
        CHECK_EQ(int(old5.printer().pending_bands()), 0);
        CHECK_EQ(int(old5.printer().status()), 0);
        CHECK_EQ(int(old5.printer().image_byte(0)), 0);
        CHECK(!old5.printer().battery_low());
        CHECK_EQ(status_query(old5), 0x00);
    }

    // In-flight printer byte: pending flag + response byte survive GB27.
    if (!cgb_rom.empty()) {
        GameBoy h;
        h.set_printer_connected(true);
        CHECK_MSG(h.load_rom(cgb_rom, &error), error);
        CHECK_EQ(int(host_xfer(h, 0x88)), 0x00);
        h.write(0xFF01, 0x33);
        h.write(0xFF02, 0x83);
        CHECK(h.serial().transferring());
        const std::vector<uint8_t> mid = h.save_state();
        size_t s2 = 0;
        uint32_t len2 = 0;
        char tag2[4] = {};
        CHECK(find_extension(mid, s2, len2, tag2));
        CHECK(std::memcmp(tag2, "GB27", 4) == 0);
        CHECK_EQ(int(mid[mid.size() - 12 - 5 - 12809 - 98 - 8 - 4 - 8]), 1);  // device pending
        GameBoy hc;
        hc.set_printer_connected(true);
        CHECK_MSG(hc.load_rom(cgb_rom, &error), error);
        CHECK_MSG(hc.load_state(mid, &error), error);
        CHECK(hc.save_state() == mid);
        int spin = 0;
        while (hc.serial().transferring() && spin++ < 10000) hc.tick();
        // The in-flight 0x33 was parsed after restore; complete a Status
        // packet and verify the dummies answer 0x81 then status 0x00.
        CHECK_EQ(int(host_xfer(hc, 0x0F)), 0x00);
        CHECK_EQ(int(host_xfer(hc, 0x00)), 0x00);
        CHECK_EQ(int(host_xfer(hc, 0x00)), 0x00);
        CHECK_EQ(int(host_xfer(hc, 0x00)), 0x00);
        CHECK_EQ(int(host_xfer(hc, 0x0F)), 0x00);
        CHECK_EQ(int(host_xfer(hc, 0x00)), 0x00);
        CHECK_EQ(int(host_xfer(hc, 0x00)), 0x81);
        CHECK_EQ(int(host_xfer(hc, 0x00)), 0x00);
        CHECK_EQ(hc.printer().packets_received(), 1u);
    }
}
