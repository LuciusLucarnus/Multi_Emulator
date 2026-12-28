#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <utility>
#include <vector>

#include "test_framework.hpp"
#include "polycore/gb/cartridge.hpp"
#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/gb_adapter.hpp"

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

void run_until_marker_or_serial(GameBoy& gb, const std::string& text, int max_frames = 16) {
    int guard = 0;
    while (guard++ < max_frames && !serial_contains(gb, text)) gb.run_frame();
}

std::vector<uint8_t> make_rom(size_t size, uint8_t cart_type, uint8_t rom_code,
                              uint8_t ram_code, const std::string& title = "PCTEST") {
    std::vector<uint8_t> rom(size, 0xFF);
    if (size >= 0x150) {
        rom[0x100] = 0x00;
        rom[0x101] = 0xC3;
        rom[0x102] = 0x50;
        rom[0x103] = 0x01;
        for (int i = 0; i < 16; ++i) rom[0x134 + i] = 0;
        for (size_t i = 0; i < title.size() && i < 15; ++i) {
            rom[0x134 + i] = static_cast<uint8_t>(title[i]);
        }
        rom[0x147] = cart_type;
        rom[0x148] = rom_code;
        rom[0x149] = ram_code;
        uint8_t sum = 0;
        for (size_t a = 0x134; a <= 0x14C; ++a) sum = static_cast<uint8_t>(sum - rom[a] - 1);
        rom[0x14D] = sum;
    }
    return rom;
}

uint32_t fnv1a(const uint8_t* data, size_t n) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < n; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
}

// Removes the round-22/23 extension ("GB22"/"GB23") from a save-state and
// recomputes the trailing FNV-1a checksum, producing a true pre-round-22 v5 blob.
bool strip_round22(std::vector<uint8_t>& blob) {
    if (blob.size() < 16 + 12 + 12) return false;
    const size_t end = blob.size() - 12;  // start of the ROM1 trailer
    size_t start = 0;
    bool found = false;
    for (size_t i = end - 12;; --i) {
        const bool tag22 = std::memcmp(blob.data() + i, "GB22", 4) == 0;
        const bool tag23 = std::memcmp(blob.data() + i, "GB23", 4) == 0;
        const bool tag27 = std::memcmp(blob.data() + i, "GB27", 4) == 0;
        if (tag22 || tag23 || tag27) {
            uint32_t ver = 0, len = 0;
            std::memcpy(&ver, blob.data() + i + 4, 4);
            std::memcpy(&len, blob.data() + i + 8, 4);
            if (ver >= 1 && ver <= 12 && i + 12 + size_t(len) == end) {
                start = i;
                found = true;
                break;
            }
        }
        if (i <= 16) break;
    }
    if (!found) return false;
    blob.erase(blob.begin() + std::ptrdiff_t(start),
               blob.begin() + std::ptrdiff_t(end));
    const uint32_t sum = fnv1a(blob.data(), blob.size() - 4);
    for (int i = 0; i < 4; ++i) {
        blob[blob.size() - 4 + size_t(i)] = uint8_t((sum >> (i * 8)) & 0xFF);
    }
    return true;
}

bool has_gb22_tag(const std::vector<uint8_t>& blob) {
    static const char tag22[4] = {'G', 'B', '2', '2'};
    static const char tag23[4] = {'G', 'B', '2', '3'};
    static const char tag27[4] = {'G', 'B', '2', '7'};
    return std::search(blob.begin(), blob.end(), tag22, tag22 + 4) != blob.end() ||
           std::search(blob.begin(), blob.end(), tag23, tag23 + 4) != blob.end() ||
           std::search(blob.begin(), blob.end(), tag27, tag27 + 4) != blob.end();
}

// ---- HuC3 helpers ----
void huc3_mode(Cartridge& c, uint8_t mode) { c.write_control(0x0000, mode); }
void huc3_mailbox(Cartridge& c, uint8_t value) {
    huc3_mode(c, 0x0B);
    c.write_ram(0xA000, value);
}
void huc3_execute(Cartridge& c) {
    huc3_mode(c, 0x0D);
    c.write_ram(0xA000, 0xFE);
}
uint8_t huc3_result(Cartridge& c) {
    huc3_mode(c, 0x0C);
    return uint8_t(c.read_ram(0xA000) & 0x0F);
}

// ---- TAMA5 helpers ----
void tama_select(Cartridge& c, uint8_t reg) { c.write_ram(0xA001, reg); }
void tama_port(Cartridge& c, uint8_t reg, uint8_t value) {
    c.write_ram(0xA001, reg);
    c.write_ram(0xA000, value);
}
uint8_t tama_read_out(Cartridge& c, uint8_t reg) {
    tama_select(c, reg);
    return uint8_t(c.read_ram(0xA000) & 0x0F);
}

struct TiltLog {
    int calls = 0;
    int last_x = 0;
    int last_y = 0;
};

void tilt_cb(void* user, int x, int y) {
    TiltLog* log = static_cast<TiltLog*>(user);
    log->calls++;
    log->last_x = x;
    log->last_y = y;
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. MBC30 banking, RAM, RTC and save-state
// ---------------------------------------------------------------------------

GB_TEST(round22_mbc30_banking_ram_rtc_and_state) {
    std::vector<uint8_t> rom = make_rom(4u * 1024u * 1024u, 0x10, 0x07, 0x05, "MBC30TEST");
    const uint16_t banks[] = {0, 1, 2, 0x40, 0x7F, 0x80, 0xC3, 0xFF};
    for (uint16_t b : banks) {
        rom[size_t(b) * 0x4000 + 0x1000] = uint8_t(b & 0xFF);
        rom[size_t(b) * 0x4000 + 0x1001] = uint8_t(b >> 8);
    }
    Cartridge cart;
    std::string error;
    CHECK_MSG(cart.load(rom, &error), error);
    CHECK(cart.mapper() == Mapper::MBC30);
    CHECK(cart.is_mbc30());
    CHECK_EQ(cart.rom_banks(), size_t(256));
    CHECK_EQ(cart.ram().size(), size_t(65536));  // RAM code 0x05 = 64 KiB MBC30
    CHECK_EQ(cart.ram_banks(), size_t(8));
    CHECK(cart.has_rtc());
    CHECK(cart.has_battery());

    // 8-bit ROM bank register on MBC3 type 0x10, bank 0 -> 1 rule.
    CHECK_EQ(int(cart.read(0x1000)), 0x00);
    CHECK_EQ(int(cart.read(0x1001)), 0x00);
    for (uint16_t b : banks) {
        cart.write_control(0x2000, uint8_t(b));
        const uint16_t mapped = b == 0 ? uint16_t(1) : b;
        CHECK_EQ(int(cart.read(0x5000)), int(mapped & 0xFF));
        CHECK_EQ(int(cart.read(0x5001)), int(mapped >> 8));
        CHECK_EQ(int(cart.read(0x1000)), 0x00);  // low window stays bank 0
    }

    // RAM: 8 addressable banks of 8 KiB, gated by the MBC3 enable.
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xFF);
    cart.write_control(0x0000, 0x0A);
    for (int b = 0; b < 8; ++b) {
        cart.write_control(0x4000, uint8_t(b));
        cart.write_ram(0xA000, uint8_t(0xA0 + b));
    }
    for (int b = 0; b < 8; ++b) {
        cart.write_control(0x4000, uint8_t(b));
        CHECK_EQ(int(cart.read_ram(0xA000)), 0xA0 + b);
    }
    // RTC selectors 0x08-0x0C still work; 0x0F is not RAM.
    cart.write_control(0x4000, 0x08);
    cart.write_ram(0xA000, 0x00);
    CHECK_EQ(int(cart.read_ram(0xA000) & 0x3F), 0x00);
    cart.write_control(0x4000, 0x0F);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xFF);

    // Save-state roundtrip via GameBoy: MBC30 banking, RAM and RTC selection.
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::MBC30);
    gb.write(0x0000, 0x0A);
    gb.write(0x2000, 0xC3);
    gb.write(0x4000, 0x07);
    gb.write(0xA123, 0x5E);
    const std::vector<uint8_t> blob = gb.save_state();
    CHECK(has_gb22_tag(blob));
    gb.write(0x4000, 0x00);
    gb.write(0x2000, 0x01);
    gb.write(0xA123, 0x00);
    CHECK_MSG(gb.load_state(blob, &error), error);
    CHECK_EQ(int(gb.read(0x5000)), 0xC3);
    CHECK_EQ(int(gb.read(0xA123)), 0x5E);
    CHECK_EQ(int(gb.cartridge().ram_bank_selected()), 7);

    // A normal 32 KiB MBC3 image with RAM code 4 remains rejected as before.
    Cartridge mbc3;
    error.clear();
    CHECK(!mbc3.load(make_rom(32768, 0x13, 0x00, 0x04, "BIG3"), &error));
    CHECK(error.find("RAM size") != std::string::npos);
}

// ---------------------------------------------------------------------------
// 2. Game Boy Camera sensor shift register, matrix and save-state
// ---------------------------------------------------------------------------

GB_TEST(round22_camera_sensor_shift_matrix_and_state) {
    const std::vector<uint8_t> rom = make_rom(32768, 0xFC, 0x00, 0x04, "CAM22");
    std::string error;

    // Sensor latch and serial bit view (8 registers x 11 bits, LSB first).
    Cartridge cart;
    CHECK_MSG(cart.load(rom, &error), error);
    cart.write_control(0x4000, 0x10);
    cart.write_ram(0xA001, 0x80);
    cart.write_ram(0xA002, 0x12);
    cart.write_ram(0xA003, 0x34);
    cart.write_ram(0xA004, 0x08);
    cart.write_ram(0xA005, 0x5A);
    // P/M = 01 (value bits 2:1 = 01): P=1, M=0.
    cart.write_ram(0xA000, 0x03);
    CHECK(cart.camera_capture_active());
    CHECK_EQ(int(cart.camera_sensor_register(0)), 0x5A);
    CHECK_EQ(int(cart.camera_sensor_register(1)), 0x80);
    CHECK_EQ(int(cart.camera_sensor_register(2)), 0x12);
    CHECK_EQ(int(cart.camera_sensor_register(3)), 0x34);
    CHECK_EQ(int(cart.camera_sensor_register(4)), 1);
    CHECK_EQ(int(cart.camera_sensor_register(5)), 0);
    CHECK_EQ(int(cart.camera_sensor_register(6)), 1);
    CHECK_EQ(int(cart.camera_sensor_register(7)), 0x08);
    CHECK_EQ(cart.camera_sensor_register(-1), 0);
    CHECK_EQ(cart.camera_sensor_register(8), 0);
    CHECK_EQ(cart.camera_sensor_serial_bit(0), 0);  // 0x5A LSB = 0
    CHECK_EQ(cart.camera_sensor_serial_bit(1), 1);
    CHECK_EQ(cart.camera_sensor_serial_bit(2), 0);
    CHECK_EQ(cart.camera_sensor_serial_bit(3), 1);
    CHECK_EQ(cart.camera_sensor_serial_bit(4), 1);
    CHECK_EQ(cart.camera_sensor_serial_bit(5), 0);
    CHECK_EQ(cart.camera_sensor_serial_bit(6), 1);
    CHECK_EQ(cart.camera_sensor_serial_bit(7), 0);
    CHECK_EQ(cart.camera_sensor_serial_bit(11 + 7), 1);  // 0x80 bit 7
    CHECK_EQ(cart.camera_sensor_serial_bit(22 + 2), 0);  // 0x12 bit 2
    CHECK_EQ(cart.camera_sensor_serial_bit(22 + 1), 1);
    CHECK_EQ(cart.camera_sensor_serial_bit(77 /*reg7 bit0*/), 0);
    CHECK_EQ(cart.camera_sensor_serial_bit(84 /*reg7 bit7*/), 0);
    CHECK_EQ(cart.camera_sensor_serial_bit(87), 0);
    CHECK_EQ(cart.camera_sensor_serial_bit(88), 0);
    CHECK_EQ(cart.camera_sensor_serial_bit(-1), 0);

    // P/M mapping: 00 -> P=0 M=1, 1x -> P=1 M=2.
    cart.write_ram(0xA000, 0x00);  // pause, bits 2:1 = 00
    cart.write_ram(0xA000, 0x01);  // fresh capture? pause keeps params; finish first
    // Use fresh cartridges for the other two P/M encodings.
    Cartridge pm0;
    CHECK_MSG(pm0.load(rom, &error), error);
    pm0.write_control(0x4000, 0x10);
    pm0.write_ram(0xA001, 0x80);
    pm0.write_ram(0xA000, 0x01);  // P/M = 00
    CHECK_EQ(int(pm0.camera_sensor_register(4)), 0);
    CHECK_EQ(int(pm0.camera_sensor_register(5)), 1);
    Cartridge pm2;
    CHECK_MSG(pm2.load(rom, &error), error);
    pm2.write_control(0x4000, 0x10);
    pm2.write_ram(0xA001, 0x80);
    pm2.write_ram(0xA000, 0x05);  // P/M = 10
    CHECK_EQ(int(pm2.camera_sensor_register(4)), 1);
    CHECK_EQ(int(pm2.camera_sensor_register(5)), 2);
    pm2.write_ram(0xA000, 0x07);  // P/M = 11
    CHECK_EQ(int(pm2.camera_sensor_register(4)), 1);
    CHECK_EQ(int(pm2.camera_sensor_register(5)), 2);

    // Shift timing: one bit per two M-cycles, 88 bits total; pause freezes it.
    Cartridge shift;
    CHECK_MSG(shift.load(rom, &error), error);
    shift.write_control(0x4000, 0x10);
    shift.write_ram(0xA001, 0x80);
    shift.write_ram(0xA000, 0x03);
    CHECK_EQ(shift.camera_shift_bits_shifted(), 0);
    for (int i = 0; i < 100; ++i) shift.tick();
    CHECK_EQ(shift.camera_shift_bits_shifted(), 50);
    CHECK_EQ(shift.camera_capture_remaining(), 32446u - 100u);
    shift.write_ram(0xA000, 0x02);  // pause
    CHECK(!shift.camera_capture_active());
    for (int i = 0; i < 20; ++i) shift.tick();
    CHECK_EQ(shift.camera_shift_bits_shifted(), 50);
    CHECK_EQ(shift.camera_capture_remaining(), 32446u - 100u);
    shift.write_ram(0xA000, 0x03);  // resume
    CHECK(shift.camera_capture_active());
    for (int i = 0; i < 76; ++i) shift.tick();  // +152 clocks -> 38 more bits
    CHECK_EQ(shift.camera_shift_bits_shifted(), 88);
    for (int i = 0; i < 50; ++i) shift.tick();
    CHECK_EQ(shift.camera_shift_bits_shifted(), 88);

    // Matrix thresholds and invert bit (default deterministic mock image).
    Cartridge cam;
    CHECK_MSG(cam.load(rom, &error), error);
    cam.write_control(0x4000, 0x10);
    for (int cell = 0; cell < 16; ++cell) {
        cam.write_ram(uint16_t(0xA006 + cell * 3), 0x40);
        cam.write_ram(uint16_t(0xA007 + cell * 3), 0x80);
        cam.write_ram(uint16_t(0xA008 + cell * 3), 0xC0);
    }
    cam.write_ram(0xA001, 0x80);
    cam.write_ram(0xA002, 0x00);
    cam.write_ram(0xA003, 0x00);
    cam.write_ram(0xA000, 0x03);
    CHECK(cam.camera_matrix_configured());
    for (int i = 0; i < 176; ++i) cam.tick();
    CHECK_EQ(cam.camera_shift_bits_shifted(), 88);
    for (uint32_t i = 176; i < 32446u; ++i) cam.tick();
    CHECK(!cam.camera_capture_active());
    auto tile_low = [&](size_t tile_index) {
        return int(cam.ram()[Cartridge::kCameraOffset + tile_index * 16]);
    };
    auto tile_high = [&](size_t tile_index) {
        return int(cam.ram()[Cartridge::kCameraOffset + tile_index * 16 + 1]);
    };
    CHECK_EQ(tile_low(0), 0xFF);
    CHECK_EQ(tile_high(0), 0xFF);  // level 0 -> colour 3
    CHECK_EQ(tile_low(2), 0x00);
    CHECK_EQ(tile_high(2), 0xFF);  // level 1 -> colour 2
    CHECK_EQ(tile_low(4), 0xFF);
    CHECK_EQ(tile_high(4), 0x00);  // level 2 -> colour 1
    CHECK_EQ(tile_low(6), 0x00);
    CHECK_EQ(tile_high(6), 0x00);  // level 3 -> colour 0

    // Inverted capture (A004 bit 3): level 0 -> colour 0, level 1 -> colour 1.
    cam.write_ram(0xA004, 0x08);
    cam.write_ram(0xA000, 0x03);
    for (uint32_t i = 0; i < 32446u; ++i) cam.tick();
    CHECK_EQ(tile_low(0), 0x00);
    CHECK_EQ(tile_high(0), 0x00);
    CHECK_EQ(tile_low(2), 0xFF);
    CHECK_EQ(tile_high(2), 0x00);
    CHECK_EQ(tile_low(4), 0x00);
    CHECK_EQ(tile_high(4), 0xFF);

    // A matrix of all zeroes keeps the legacy direct level -> 2bpp path.
    Cartridge direct;
    CHECK_MSG(direct.load(rom, &error), error);
    direct.set_camera_image_callback([](uint8_t* pixels) {
        for (size_t i = 0; i < 128 * 112; ++i) pixels[i] = uint8_t((i / 128) & 3);
    });
    direct.write_control(0x4000, 0x10);
    direct.write_ram(0xA001, 0x80);
    CHECK(!direct.camera_matrix_configured());
    direct.write_ram(0xA000, 0x03);
    for (uint32_t i = 0; i < 32446u; ++i) direct.tick();
    CHECK_EQ(int(direct.ram()[Cartridge::kCameraOffset]), 0x00);  // row 0 parity bits
    CHECK_EQ(int(direct.ram()[Cartridge::kCameraOffset + 1]), 0x00);

    // Save-state roundtrip mid-capture keeps shift progress; an old v5 blob
    // without the GB22 block still loads and starts with zero shift state.
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.write(0x4000, 0x10);
    gb.write(0xA001, 0x80);
    gb.write(0xA005, 0x5A);
    gb.write(0xA000, 0x03);
    for (int i = 0; i < 60; ++i) gb.tick();
    CHECK_EQ(gb.cartridge().camera_shift_bits_shifted(), 30);
    const std::vector<uint8_t> mid = gb.save_state();
    CHECK(has_gb22_tag(mid));
    GameBoy copy;
    CHECK_MSG(copy.load_rom(rom, &error), error);
    CHECK_MSG(copy.load_state(mid, &error), error);
    CHECK_EQ(copy.cartridge().camera_shift_bits_shifted(), 30);
    CHECK_EQ(copy.cartridge().camera_sensor_register(0), 0x5A);
    for (int i = 0; i < 60; ++i) copy.tick();
    CHECK_EQ(copy.cartridge().camera_shift_bits_shifted(), 60);
    CHECK(copy.save_state() != mid);

    std::vector<uint8_t> legacy = mid;
    CHECK(strip_round22(legacy));
    CHECK(!has_gb22_tag(legacy));
    GameBoy old_gb;
    CHECK_MSG(old_gb.load_rom(rom, &error), error);
    CHECK_MSG(old_gb.load_state(legacy, &error), error);
    CHECK(old_gb.cartridge().camera_capture_active());
    CHECK_EQ(old_gb.cartridge().camera_capture_remaining(),
             mid.empty() ? 0u : 32446u - 60u);
    CHECK_EQ(old_gb.cartridge().camera_shift_bits_shifted(), 0);
}

// ---------------------------------------------------------------------------
// 3. MBC7 tilt model, calibration and events
// ---------------------------------------------------------------------------

GB_TEST(round22_mbc7_tilt_model_calibration_events_state) {
    const std::vector<uint8_t> rom = make_rom(262144, 0x22, 0x03, 0x00, "TILT22");
    Cartridge cart;
    std::string error;
    CHECK_MSG(cart.load(rom, &error), error);
    cart.write_control(0x0000, 0x0A);
    cart.write_control(0x4000, 0x40);
    CHECK(!cart.tilt_model_active());
    CHECK_EQ(int(cart.tilt_neutral_x()), 0x81D0);
    CHECK_EQ(int(cart.tilt_neutral_y()), 0x81D0);
    CHECK_EQ(cart.tilt_rate_q16(), 32u);

    // Calibrate at a tilted resting position: current raw pair becomes 0 g.
    cart.set_accelerometer_values(0x9000, 0x7000);
    CHECK(!cart.tilt_model_active());
    cart.calibrate_tilt();
    CHECK(cart.tilt_model_active());
    CHECK_EQ(int(cart.tilt_neutral_x()), 0x9000);
    CHECK_EQ(int(cart.tilt_neutral_y()), 0x7000);
    CHECK_EQ(int(cart.tilt_axis_x()), 0x9000);
    CHECK_EQ(int(cart.tilt_axis_y()), 0x7000);
    CHECK_EQ(cart.tilt_offset_x(), 0);
    CHECK_EQ(cart.tilt_offset_y(), 0);

    // Slewing: 1 raw unit per M-cycle with a 0x10000 rate.
    cart.set_tilt_rate_q16(0x00010000);
    cart.set_tilt_target(0x0800, -0x0400);
    cart.tick();
    CHECK_EQ(int(cart.tilt_axis_x()), 0x9001);
    CHECK_EQ(int(cart.tilt_axis_y()), 0x6FFF);
    CHECK_EQ(cart.tilt_offset_x(), 1);
    CHECK_EQ(cart.tilt_offset_y(), -1);
    for (int i = 0; i < 0x7FF; ++i) cart.tick();
    CHECK_EQ(int(cart.tilt_axis_x()), 0x9800);
    CHECK_EQ(int(cart.tilt_axis_y()), 0x6C00);
    CHECK_EQ(cart.tilt_offset_x(), 0x0800);
    CHECK_EQ(cart.tilt_offset_y(), -0x0400);

    // Latch turns a changed axis pair into a tilt event (like rumble).
    std::vector<std::pair<int, int>> events;
    cart.set_tilt_callback([&events](uint16_t x, uint16_t y) {
        events.emplace_back(int(x), int(y));
    });
    const uint32_t before = cart.tilt_event_count();
    cart.write_ram(0xA000, 0x55);
    cart.write_ram(0xA010, 0xAA);
    CHECK_EQ(cart.tilt_event_count(), before + 1);
    CHECK_EQ(events.size(), size_t(1));
    if (!events.empty()) {
        CHECK_EQ(events[0].first, 0x9800);
        CHECK_EQ(events[0].second, 0x6C00);
    }
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x9800);
    CHECK_EQ(int(cart.mbc7_accel_y()), 0x6C00);
    // Second latch without clear is ignored and does not add an event.
    cart.write_ram(0xA010, 0xAA);
    CHECK_EQ(cart.tilt_event_count(), before + 1);
    CHECK_EQ(events.size(), size_t(1));

    // Change the target, move, clear + latch -> another event.
    cart.set_tilt_target(-0x1000, 0x0800);
    for (int i = 0; i < 0x1800; ++i) cart.tick();
    // x stops at 0x9000 - 0x1000 = 0x8000, y at 0x7000 + 0x800 = 0x7800.
    CHECK_EQ(int(cart.tilt_axis_x()), 0x8000);
    CHECK_EQ(int(cart.tilt_axis_y()), 0x7800);
    cart.write_ram(0xA000, 0x55);
    cart.write_ram(0xA010, 0xAA);
    CHECK_EQ(cart.tilt_event_count(), before + 2);
    CHECK_EQ(events.size(), size_t(2));
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x8000);
    CHECK_EQ(int(cart.mbc7_accel_y()), 0x7800);

    // Unchanged latch: neutral 0x8000, target 0 and clear resets the latch
    // registers to 0x8000, so latching the same values adds no event.
    cart.set_tilt_neutral(0x8000, 0x8000);
    cart.set_tilt_target(0, 0);
    const uint32_t events_now = cart.tilt_event_count();
    cart.write_ram(0xA000, 0x55);
    cart.write_ram(0xA010, 0xAA);
    CHECK_EQ(cart.tilt_event_count(), events_now);
    CHECK_EQ(events.size(), size_t(2));

    // Default rate: 32/65536 raw per M-cycle = 1 raw unit per 2048 M-cycles.
    Cartridge slow;
    CHECK_MSG(slow.load(rom, &error), error);
    slow.write_control(0x0000, 0x0A);
    slow.write_control(0x4000, 0x40);
    slow.set_tilt_target(0x4000, 0);
    CHECK_EQ(slow.tilt_rate_q16(), 32u);
    for (int i = 0; i < 2047; ++i) slow.tick();
    CHECK_EQ(slow.tilt_offset_x(), 0);
    slow.tick();
    CHECK_EQ(slow.tilt_offset_x(), 1);

    // Save-state roundtrip through GameBoy (extension persists tilt model).
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    Cartridge& gc = gb.cartridge();
    gc.write_control(0x0000, 0x0A);
    gc.write_control(0x4000, 0x40);
    gc.set_tilt_rate_q16(0x00010000);
    gc.set_tilt_target(0x0040, -0x0020);
    for (int i = 0; i < 100; ++i) gb.tick();
    CHECK_EQ(gc.tilt_axis_x(), 0x8210);
    CHECK_EQ(gc.tilt_axis_y(), 0x81B0);
    gc.write_ram(0xA000, 0x55);
    gc.write_ram(0xA010, 0xAA);
    const uint32_t saved_events = gc.tilt_event_count();
    const std::vector<uint8_t> blob = gb.save_state();
    gc.set_tilt_target(-0x0100, 0x0100);
    for (int i = 0; i < 300; ++i) gb.tick();
    CHECK_MSG(gb.load_state(blob, &error), error);
    CHECK_EQ(gc.tilt_target_x(), 0x0040);
    CHECK_EQ(gc.tilt_target_y(), -0x0020);
    CHECK_EQ(gc.tilt_axis_x(), 0x8210);
    CHECK_EQ(gc.tilt_axis_y(), 0x81B0);
    CHECK_EQ(gc.tilt_event_count(), saved_events);
    CHECK_EQ(gc.mbc7_accel_x(), 0x8210);
    CHECK_EQ(gc.mbc7_accel_y(), 0x81B0);
}

// ---------------------------------------------------------------------------
// 4. HuC3 RTC / IR coupling and MBC5 rumble regression
// ---------------------------------------------------------------------------

GB_TEST(round22_huc3_rtc_ir_coupling_and_mbc5_rumble) {
    const std::vector<uint8_t> rom = make_rom(65536, 0xFE, 0x01, 0x03, "HUC3R22");
    uint32_t fake_now = 1700000000u;
    std::string error;

    Cartridge cart;
    cart.set_time_source([&fake_now]() { return fake_now; });
    CHECK_MSG(cart.load(rom, &error), error);
    CHECK(cart.mapper() == Mapper::HuC3);
    fake_now += 86400u + 123u * 60u;
    huc3_mailbox(cart, 0x60);
    huc3_execute(cart);
    CHECK_EQ(int(huc3_result(cart)), 0);
    CHECK_EQ(int(cart.huc3_rtc_minutes()), 123);
    CHECK_EQ(int(cart.huc3_rtc_days()), 1);
    CHECK_EQ(int(cart.huc3_register(0)), 0x0B);
    CHECK_EQ(int(cart.huc3_register(1)), 0x07);
    // Command 2 status handshake.
    huc3_mailbox(cart, 0x62);
    CHECK_EQ(int(huc3_result(cart)), 0);
    huc3_execute(cart);
    CHECK_EQ(int(huc3_result(cart)), 1);
    huc3_execute(cart);
    CHECK_EQ(int(huc3_result(cart)), 1);
    CHECK_EQ(int(huc3_result(cart)), 1);
    // Host-light IR mode remains available without a peer.
    huc3_mode(cart, 0x0E);
    for (int i = 0; i < 32000; ++i) cart.tick();
    cart.set_huc3_ir_light(true);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xE1);
    cart.write_ram(0xA000, 0x01);
    cart.tick();  // own LED is invisible
    CHECK(cart.huc3_ir_led());
    CHECK(cart.huc3_ir_light());
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xE1);
    cart.set_huc3_ir_light(false);

    // Cartridge-level IR coupling: peer LED drives the receiver, own LED not.
    Cartridge a, b;
    CHECK_MSG(a.load(rom, &error), error);
    CHECK_MSG(b.load(rom, &error), error);
    a.set_huc3_ir_peer(&b);
    b.set_huc3_ir_peer(&a);
    CHECK(a.huc3_ir_connected() && b.huc3_ir_connected());
    huc3_mode(a, 0x0E);
    huc3_mode(b, 0x0E);
    for (int i = 0; i < 32000; ++i) { a.tick(); b.tick(); }
    a.write_ram(0xA000, 0x01);  // A LED on
    a.tick();
    b.tick();
    CHECK(a.huc3_ir_led());
    CHECK(b.huc3_ir_light());
    CHECK(!a.huc3_ir_light());  // own LED is invisible
    CHECK_EQ(int(b.read_ram(0xA000)), 0x81);
    CHECK_EQ(b.huc3_ir_event_count(), 1u);
    b.write_ram(0xA000, 0x01);  // B LED on
    a.tick();
    b.tick();
    CHECK(a.huc3_ir_light());
    CHECK_EQ(a.huc3_ir_event_count(), 1u);
    b.write_ram(0xA000, 0x00);  // B LED off
    a.tick();
    CHECK(!a.huc3_ir_light());
    CHECK_EQ(a.huc3_ir_event_count(), 2u);
    CHECK_EQ(b.huc3_ir_event_count(), 1u);
    a.set_huc3_ir_peer(nullptr);
    b.set_huc3_ir_peer(nullptr);
    CHECK(!a.huc3_ir_connected());

    // Save-state preserves the HuC3 IR event counters via the GB22 block.
    GameBoy ga, gb_ir;
    CHECK_MSG(ga.load_rom(rom, &error), error);
    CHECK_MSG(gb_ir.load_rom(rom, &error), error);
    CHECK(ga.connect_huc3_ir(gb_ir));
    ga.cartridge().write_control(0x0000, 0x0E);
    gb_ir.cartridge().write_control(0x0000, 0x0E);
    ga.cartridge().write_ram(0xA000, 0x01);
    ga.tick();
    gb_ir.tick();
    CHECK_EQ(gb_ir.cartridge().huc3_ir_event_count(), 1u);
    const std::vector<uint8_t> blob = gb_ir.save_state();
    CHECK(has_gb22_tag(blob));
    ga.cartridge().write_ram(0xA000, 0x00);
    gb_ir.tick();
    CHECK_EQ(gb_ir.cartridge().huc3_ir_event_count(), 2u);
    CHECK(!gb_ir.cartridge().huc3_ir_light());
    CHECK_MSG(gb_ir.load_state(blob, &error), error);
    CHECK(gb_ir.cartridge().huc3_ir_light());
    CHECK_EQ(gb_ir.cartridge().huc3_ir_event_count(), 1u);
    gb_ir.tick();  // peer LED is off now -> counterpart updates
    CHECK(!gb_ir.cartridge().huc3_ir_light());
    CHECK_EQ(gb_ir.cartridge().huc3_ir_event_count(), 2u);
    ga.disconnect_huc3_ir();

    // MBC5 rumble register is independent and still works (regression).
    Cartridge mbc5;
    std::vector<uint8_t> rumble_rom = make_rom(131072, 0x1E, 0x02, 0x05, "MBC5RUM");
    CHECK(rumble_rom.size() > 131072 - 1);
    CHECK_MSG(mbc5.load(rumble_rom, &error), error);
    CHECK(mbc5.header().has_rumble);
    mbc5.write_control(0x0000, 0x0A);
    mbc5.write_control(0x4000, 0x0B);  // RAM bank 3 + motor on
    CHECK(mbc5.rumble_active());
    CHECK_EQ(int(mbc5.ram_bank_selected()), 3);
    mbc5.write_ram(0xA000, 0x42);
    mbc5.write_control(0x4000, 0x03);  // motor off, bank 3
    CHECK(!mbc5.rumble_active());
    CHECK_EQ(int(mbc5.ram_bank_selected()), 3);
    CHECK_EQ(int(mbc5.read_ram(0xA000)), 0x42);
}

// ---------------------------------------------------------------------------
// 5. TAMA5 timer stop/start, alarm flags and MCU registers
// ---------------------------------------------------------------------------

GB_TEST(round22_tama5_timer_stop_start_alarm_and_state) {
    const std::vector<uint8_t> rom = make_rom(65536, 0xFD, 0x01, 0x00, "TAMA22");
    uint32_t fake_now = 946684800u + 86400u + 3u * 3600u + 4u * 60u + 5u;
    std::string error;
    Cartridge cart;
    cart.set_time_source([&fake_now]() { return fake_now; });
    CHECK_MSG(cart.load(rom, &error), error);
    CHECK(cart.tama5_timer_enabled());
    CHECK(!cart.tama5_alarm_enabled());

    // MCU 0x44/0x45 set minutes = 25, hours = 12 atomically (BCD).
    tama_port(cart, 0x04, 5);
    tama_port(cart, 0x05, 2);
    tama_port(cart, 0x06, 0x04);
    tama_port(cart, 0x07, 0x44);
    tama_port(cart, 0x04, 2);
    tama_port(cart, 0x05, 1);
    tama_port(cart, 0x06, 0x04);
    tama_port(cart, 0x07, 0x45);
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 2)), 5);
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 3)), 2);
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 4)), 2);
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 5)), 1);
    // MCU 0x46/0x47 get minutes/hours as BCD (low/high nibbles).
    tama_port(cart, 0x06, 0x04);
    tama_port(cart, 0x07, 0x46);
    CHECK_EQ(int(tama_read_out(cart, 0x0C)), 5);
    CHECK_EQ(int(tama_read_out(cart, 0x0D)), 2);
    tama_port(cart, 0x07, 0x47);
    CHECK_EQ(int(tama_read_out(cart, 0x0C)), 2);
    CHECK_EQ(int(tama_read_out(cart, 0x0D)), 1);

    // Stop the timer: host time passing must not advance the calendar.
    tama_port(cart, 0x06, 0x04);
    tama_port(cart, 0x07, 0x40);
    CHECK(!cart.tama5_timer_enabled());
    fake_now += 300;
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 2)), 5);
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 3)), 2);
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 4)), 2);
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 5)), 1);

    // Save-state while stopped: the stopped flag and frozen calendar persist;
    // time passing while stored is still not added.
    GameBoy gb;
    gb.cartridge().set_time_source([&fake_now]() { return fake_now; });
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.cartridge().set_time_source([&fake_now]() { return fake_now; });
    // Recreate the stopped state directly through ports on the system cart.
    Cartridge& sc = gb.cartridge();
    tama_port(sc, 0x04, 5);
    tama_port(sc, 0x05, 2);
    tama_port(sc, 0x06, 0x04);
    tama_port(sc, 0x07, 0x44);
    tama_port(sc, 0x06, 0x04);
    tama_port(sc, 0x07, 0x40);
    CHECK(!sc.tama5_timer_enabled());
    const std::vector<uint8_t> blob = gb.save_state();
    fake_now += 600;
    CHECK_MSG(gb.load_state(blob, &error), error);
    CHECK(!sc.tama5_timer_enabled());
    CHECK_EQ(int(sc.tama5_rtc_nibble(0, 2)), 5);
    CHECK_EQ(int(sc.tama5_rtc_nibble(0, 3)), 2);

    // Start the timer again: stopped time is not added; new time counts.
    tama_port(cart, 0x06, 0x04);
    tama_port(cart, 0x07, 0x41);
    CHECK(cart.tama5_timer_enabled());
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 2)), 5);
    fake_now += 180;
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 2)), 8);
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 3)), 2);

    // Alarm enable/disable MCU commands 0x51 / 0x50 (high nibble 5 on port 6).
    tama_port(cart, 0x06, 0x05);
    tama_port(cart, 0x07, 0x01);
    CHECK(cart.tama5_alarm_enabled());
    tama_port(cart, 0x07, 0x00);
    CHECK(!cart.tama5_alarm_enabled());
    tama_port(cart, 0x07, 0x01);
    CHECK(cart.tama5_alarm_enabled());
    CHECK_EQ(cart.tama5_rejections(), 0u);
}

// ---------------------------------------------------------------------------
// 6. GBC IR timing: propagation delay, enable settle, fade and save-state
// ---------------------------------------------------------------------------

GB_TEST(round22_ir_edge_delay_enable_fade_and_state) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!cgb_rom.empty());
    if (cgb_rom.empty()) return;
    std::string error;

    GameBoy a, b;
    CHECK_MSG(a.load_rom(cgb_rom, &error), error);
    CHECK_MSG(b.load_rom(cgb_rom, &error), error);
    a.write(0xFF56, 0xC0);
    b.write(0xFF56, 0xC0);
    CHECK_EQ(a.ir_enable_remaining(), 0);  // first enable without carrier
    CHECK_EQ(int(b.read(0xFF56) & 0x02), 0x02);
    for (int i = 0; i < 130; ++i) {
        a.tick();
        b.tick();
    }
    CHECK_EQ(a.ir_enable_remaining(), 0);
    CHECK_EQ(b.ir_enable_remaining(), 0);
    CHECK_EQ(int(b.read(0xFF56) & 0x02), 0x02);
    CHECK(a.connect_infrared(b));
    CHECK_EQ(a.infrared_delay(), 0);

    // Propagation delay 100 base clocks: LED on/off edges arrive late,
    // pulse widths are preserved bit-exactly.
    a.set_infrared_delay(100);
    CHECK_EQ(a.infrared_delay(), 100);
    a.write(0xFF56, 0xC1);  // LED on at t=0
    CHECK(!b.ir_receiving_light());
    for (int i = 0; i < 24; ++i) {
        a.tick();
        b.tick();
    }
    CHECK(!b.ir_receiving_light());  // 96 base clocks
    a.tick();
    b.tick();
    CHECK(b.ir_receiving_light());   // 100 base clocks
    CHECK(b.ir_signal_visible());
    CHECK_EQ(int(b.read(0xFF56) & 0x02), 0x00);
    a.write(0xFF56, 0xC0);  // LED off 25 ticks after on (100-dot pulse)
    for (int i = 0; i < 24; ++i) {
        a.tick();
        b.tick();
    }
    CHECK(b.ir_receiving_light());
    a.tick();
    b.tick();
    CHECK(!b.ir_receiving_light());
    CHECK(!b.ir_faded());

    // Fade: after 3 ms (12583 base clocks) of sustained light the receiver
    // reads bit 1 = 1 again while raw light is still present; an off edge
    // resets the fade for the next pulse.
    a.set_infrared_delay(0);
    a.write(0xFF56, 0xC1);
    a.tick();
    b.tick();
    CHECK(b.ir_receiving_light());
    CHECK(!b.ir_faded());
    for (int i = 0; i < 3144; ++i) {
        a.tick();
        b.tick();
    }
    CHECK(!b.ir_faded());  // 12580 base clocks
    a.tick();
    b.tick();
    CHECK(b.ir_faded());   // 12584 base clocks
    CHECK(b.ir_receiving_light());
    CHECK(!b.ir_signal_visible());
    CHECK_EQ(int(b.read(0xFF56) & 0x02), 0x02);
    a.write(0xFF56, 0xC0);
    a.tick();
    b.tick();
    CHECK(!b.ir_receiving_light());
    CHECK(!b.ir_faded());
    a.write(0xFF56, 0xC1);
    a.tick();
    b.tick();
    CHECK(b.ir_receiving_light());
    CHECK(b.ir_signal_visible());  // a short pulse is visible again

    // Enable settling: re-enabling the receiver (00 -> C0) hides the signal
    // for 512 base clocks even while raw light is present.
    b.write(0xFF56, 0x00);
    b.write(0xFF56, 0xC0);
    CHECK_EQ(b.ir_enable_remaining(), 512);
    CHECK(!b.ir_signal_visible());
    CHECK_EQ(int(b.read(0xFF56) & 0x02), 0x02);
    for (int i = 0; i < 127; ++i) {
        a.tick();
        b.tick();
    }
    CHECK(!b.ir_signal_visible());  // 508 base clocks
    a.tick();
    b.tick();
    CHECK(b.ir_signal_visible());   // 512 base clocks
    CHECK_EQ(int(b.read(0xFF56) & 0x02), 0x00);
    a.write(0xFF56, 0x00);
    b.write(0xFF56, 0x00);
    a.disconnect_infrared();

    // Save-state mid-flight keeps the pending edge delay and raw light.
    GameBoy s, r;
    CHECK_MSG(s.load_rom(cgb_rom, &error), error);
    CHECK_MSG(r.load_rom(cgb_rom, &error), error);
    CHECK(s.connect_infrared(r));
    s.write(0xFF56, 0xC0);
    r.write(0xFF56, 0xC0);
    for (int i = 0; i < 130; ++i) {
        s.tick();
        r.tick();
    }
    s.set_infrared_delay(200);
    s.write(0xFF56, 0xC1);
    for (int i = 0; i < 10; ++i) {  // 40 base clocks -> 160 remain
        s.tick();
        r.tick();
    }
    CHECK(!r.ir_receiving_light());
    const std::vector<uint8_t> mid = r.save_state();
    CHECK(has_gb22_tag(mid));
    GameBoy copy;
    CHECK_MSG(copy.load_rom(cgb_rom, &error), error);
    CHECK_MSG(copy.load_state(mid, &error), error);
    CHECK(!copy.ir_receiving_light());
    for (int i = 0; i < 39; ++i) copy.tick();  // 156 clocks
    CHECK(!copy.ir_receiving_light());
    copy.tick();  // 160 clocks -> edge arrives
    CHECK(copy.ir_receiving_light());

    // Legacy v5 state without GB22: base raw light is restored, no pending
    // edge is replayed.
    std::vector<uint8_t> legacy = mid;
    CHECK(strip_round22(legacy));
    GameBoy old_r;
    CHECK_MSG(old_r.load_rom(cgb_rom, &error), error);
    CHECK_MSG(old_r.load_state(legacy, &error), error);
    CHECK(!old_r.ir_receiving_light());
    for (int i = 0; i < 60; ++i) old_r.tick();
    CHECK(!old_r.ir_receiving_light());
    CHECK_EQ(old_r.ir_enable_remaining(), 0);
    CHECK(!old_r.ir_faded());

    s.disconnect_infrared();
}

// ---------------------------------------------------------------------------
// 7. Round 22 test ROMs
// ---------------------------------------------------------------------------

GB_TEST(round22_mbc30_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc30_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc30_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::MBC30);
    run_until_marker_or_serial(gb, "MB30OK", 8);
    CHECK_MSG(serial_contains(gb, "MB30OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_EQ(gb.cartridge().rom_banks(), size_t(256));
    CHECK_EQ(gb.cartridge().ram().size(), size_t(65536));
    CHECK_EQ(gb.cartridge().ram_banks(), size_t(8));
}

GB_TEST(round22_camera_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/camera_round22_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (camera_round22_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::Camera);
    run_until_marker_or_serial(gb, "CAM22OK", 16);
    CHECK_MSG(serial_contains(gb, "CAM22OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_EQ(int(gb.read(0xC000)), 0xFF);
    CHECK_EQ(int(gb.read(0xC001)), 0x00);
    CHECK(!gb.cartridge().camera_capture_active());
    CHECK(gb.cartridge().camera_matrix_configured());
    CHECK_EQ(gb.cartridge().camera_shift_bits_shifted(), 88);
    CHECK_EQ(int(gb.cartridge().camera_sensor_register(0)), 0x5A);
    CHECK_EQ(int(gb.cartridge().camera_sensor_register(1)), 0x80);
    CHECK_EQ(int(gb.cartridge().camera_sensor_register(4)), 1);
    CHECK_EQ(int(gb.cartridge().camera_sensor_register(5)), 0);
    CHECK_EQ(int(gb.cartridge().camera_sensor_register(6)), 1);
    CHECK_EQ(int(gb.cartridge().camera_sensor_register(7)), 0x08);
}

GB_TEST(round22_tilt_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/tilt_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (tilt_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::MBC7);
    gb.cartridge().set_tilt_rate_q16(0x00010000);
    std::vector<std::pair<int, int>> events;
    gb.cartridge().set_tilt_callback([&events](uint16_t x, uint16_t y) {
        events.emplace_back(int(x), int(y));
    });
    run_until_marker_or_serial(gb, "TILT1", 16);
    CHECK_MSG(serial_contains(gb, "TILT1"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC000)), 0xD0);
    CHECK_EQ(int(gb.read(0xC001)), 0x81);
    CHECK_EQ(int(gb.read(0xC002)), 0xD0);
    CHECK_EQ(int(gb.read(0xC003)), 0x81);
    CHECK_EQ(int(gb.cartridge().mbc7_accel_x()), 0x81D0);

    gb.cartridge().calibrate_tilt();
    gb.cartridge().set_tilt_target(0x1000, -0x0800);
    for (int i = 0; i < 20; ++i) gb.run_frame();
    CHECK_EQ(gb.cartridge().tilt_axis_x(), 0x91D0);
    CHECK_EQ(gb.cartridge().tilt_axis_y(), 0x79D0);
    gb.set_buttons(0x80);  // Start
    run_until_marker_or_serial(gb, "TILT22OK", 16);
    CHECK_MSG(serial_contains(gb, "TILT22OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_EQ(int(gb.read(0xC004)), 0xD0);
    CHECK_EQ(int(gb.read(0xC005)), 0x91);
    CHECK_EQ(int(gb.read(0xC006)), 0xD0);
    CHECK_EQ(int(gb.read(0xC007)), 0x79);
    CHECK_EQ(int(gb.cartridge().mbc7_accel_x()), 0x91D0);
    CHECK_EQ(int(gb.cartridge().mbc7_accel_y()), 0x79D0);
    CHECK_EQ(gb.cartridge().tilt_event_count(), 2u);
    CHECK_EQ(events.size(), size_t(2));
    if (events.size() == 2) {
        CHECK_EQ(events[1].first, 0x91D0);
        CHECK_EQ(events[1].second, 0x79D0);
    }
}

GB_TEST(round22_huc3_ir_rom_coupled) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/huc3_round22_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (huc3_round22_test.gb missing)");
    if (rom.empty()) return;
    GameBoy master, slave;
    std::string error;
    CHECK_MSG(master.load_rom(rom, &error), error);
    CHECK_MSG(slave.load_rom(rom, &error), error);
    CHECK(master.mapper() == Mapper::HuC3 && slave.mapper() == Mapper::HuC3);
    CHECK(master.connect_huc3_ir(master) == false);
    CHECK(master.connect_huc3_ir(slave));
    CHECK(master.cartridge().huc3_ir_connected());
    CHECK(slave.cartridge().huc3_ir_connected());
    master.set_buttons(0x80);  // Start selects the master role
    uint64_t master_cycles = 0;
    uint64_t slave_cycles = 0;
    int guard = 0;
    while (guard++ < 2000000) {
        if (serial_contains(master, "HUC22OK") && serial_contains(slave, "HUC22OK")) break;
        if (master_cycles <= slave_cycles) {
            master_cycles += uint64_t(master.step_instruction());
        } else {
            slave_cycles += uint64_t(slave.step_instruction());
        }
    }
    CHECK_MSG(serial_contains(master, "HUC22OK"), serial_string(master));
    CHECK_MSG(serial_contains(slave, "HUC22OK"), serial_string(slave));
    CHECK_EQ(int(master.read(0xC010)), 0x5A);
    CHECK_EQ(int(slave.read(0xC010)), 0x5A);
    CHECK_EQ(master.cartridge().huc3_ir_event_count(), 2u);
    CHECK_EQ(slave.cartridge().huc3_ir_event_count(), 2u);
    CHECK(!master.cartridge().huc3_ir_led());
    CHECK(!slave.cartridge().huc3_ir_led());
    master.disconnect_huc3_ir();
    CHECK(!master.cartridge().huc3_ir_connected());
    CHECK(!slave.cartridge().huc3_ir_connected());
}

GB_TEST(round22_tama5_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/tama5_round22_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (tama5_round22_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    uint32_t fake_now = 946684800u + 86400u + 3u * 3600u + 4u * 60u + 5u;
    gb.cartridge().set_time_source([&fake_now]() { return fake_now; });
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::TAMA5);
    int guard = 0;
    while (guard++ < 12 && !serial_contains(gb, "STOP")) gb.run_frame();
    CHECK_MSG(serial_contains(gb, "STOP"), serial_string(gb));
    CHECK(!gb.cartridge().tama5_timer_enabled());
    CHECK_EQ(int(gb.cartridge().tama5_rtc_nibble(0, 2)), 5);
    CHECK_EQ(int(gb.cartridge().tama5_rtc_nibble(0, 3)), 2);
    // Host clock passes while the timer is stopped: frozen at 12:25.
    fake_now += 300;
    gb.set_buttons(0x80);  // Start releases the ROM's wait
    guard = 0;
    while (guard++ < 12 && !serial_contains(gb, "GO")) gb.run_frame();
    CHECK_MSG(serial_contains(gb, "GO"), serial_string(gb));
    CHECK(gb.cartridge().tama5_timer_enabled());
    CHECK_EQ(int(gb.cartridge().tama5_rtc_nibble(0, 2)), 5);
    fake_now += 180;  // 12:25 -> 12:28
    guard = 0;
    while (guard++ < 20 && !serial_contains(gb, "TAMA22OK")) gb.run_frame();
    CHECK_MSG(serial_contains(gb, "TAMA22OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK(gb.cartridge().tama5_alarm_enabled());
    CHECK_EQ(int(gb.cartridge().tama5_rtc_nibble(0, 2)), 8);
    CHECK_EQ(int(gb.cartridge().tama5_rtc_nibble(0, 3)), 2);
    CHECK_EQ(int(gb.cartridge().tama5_rtc_nibble(0, 4)), 2);
    CHECK_EQ(int(gb.cartridge().tama5_rtc_nibble(0, 5)), 1);
}

GB_TEST(round22_ir_timing_rom_coupled) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/ir_timing_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (ir_timing_test.gb missing)");
    if (rom.empty()) return;
    GameBoy master, slave;
    std::string error;
    CHECK_MSG(master.load_rom(rom, &error), error);
    CHECK_MSG(slave.load_rom(rom, &error), error);
    CHECK(master.is_cgb() && slave.is_cgb());
    CHECK(master.connect_infrared(slave));
    master.set_buttons(0x80);  // Start selects the master role
    uint64_t master_cycles = 0;
    uint64_t slave_cycles = 0;
    int guard = 0;
    while (guard++ < 2000000) {
        if (serial_contains(master, "IR22OK") && serial_contains(slave, "IR22OK")) break;
        if (master_cycles <= slave_cycles) {
            master_cycles += uint64_t(master.step_instruction());
        } else {
            slave_cycles += uint64_t(slave.step_instruction());
        }
    }
    CHECK_MSG(serial_contains(master, "IR22OK"), serial_string(master));
    CHECK_MSG(serial_contains(slave, "IR22OK"), serial_string(slave));
    CHECK_EQ(int(master.read(0xC010)), 0x5A);
    CHECK_EQ(int(slave.read(0xC010)), 0x5A);
    master.disconnect_infrared();
}

GB_TEST(round22_sgb_rom_and_state) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/sgb_round22_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (sgb_round22_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    CHECK(gb.set_sgb(true));
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    run_until_marker_or_serial(gb, "SGB22OK", 16);
    CHECK_MSG(serial_contains(gb, "SGB22OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_EQ(int(gb.sgb().obj_chr_transfer_mask()), 3);
    CHECK_EQ(int(gb.sgb().chr_transfer_mask()), 0);
    CHECK_EQ(int(gb.sgb().obj_chr_data_byte(0, 0)), 0x33);
    CHECK_EQ(int(gb.sgb().obj_chr_data_byte(1, 0)), 0x33);
    CHECK_EQ(int(gb.sgb().obj_chr_data_byte(0, 4095)), 0x5A);
    CHECK_EQ(int(gb.sgb().obj_chr_data_byte(1, 4095)), 0x5A);
    CHECK_EQ(int(gb.sgb().obj_chr_data_byte(0, 2048)), 0x5A);
    CHECK_EQ(gb.sgb().chr_transfer_count(), 2u);
    CHECK_EQ(gb.sgb().pct_transfer_count(), 1u);
    CHECK(gb.sgb().border_valid());
    CHECK_EQ(int(gb.sgb().mask_mode()), 1);
    CHECK_EQ(int(gb.sgb().icon_disable()), 3);
    CHECK(gb.sgb().icon_builtin_palettes_disabled());
    CHECK(gb.sgb().icon_controller_setup_disabled());
    CHECK(!gb.sgb().icon_commands_disabled());
    // ATTR_BLK inside+outside without middle: inside wins in the interior,
    // outside covers the outside, the boundary tiles stay untouched.
    CHECK_EQ(int(gb.sgb().attribute_tile(5, 5)), 1);
    CHECK_EQ(int(gb.sgb().attribute_tile(3, 3)), 2);
    CHECK_EQ(int(gb.sgb().attribute_tile(9, 9)), 2);
    CHECK_EQ(int(gb.sgb().attribute_tile(4, 5)), 0);
    CHECK_EQ(int(gb.sgb().attribute_tile(8, 8)), 0);
    CHECK_EQ(int(gb.sgb().attribute_tile(0, 0)), 2);

    // Save-state roundtrip includes the OBJ CHR data through GB22.
    const std::vector<uint8_t> blob = gb.save_state();
    CHECK(has_gb22_tag(blob));
    GameBoy copy;
    CHECK(copy.set_sgb(true));
    CHECK_MSG(copy.load_rom(rom, &error), error);
    CHECK_MSG(copy.load_state(blob, &error), error);
    CHECK(copy.save_state() == blob);
    CHECK_EQ(int(copy.sgb().obj_chr_transfer_mask()), 3);
    CHECK_EQ(int(copy.sgb().obj_chr_data_byte(0, 0)), 0x33);
    CHECK_EQ(int(copy.sgb().obj_chr_data_byte(1, 4095)), 0x5A);
    CHECK_EQ(int(copy.sgb().icon_disable()), 3);
    CHECK_EQ(int(copy.sgb().mask_mode()), 1);
    CHECK_EQ(int(copy.sgb().attribute_tile(5, 5)), 1);

    // Old v5 state without GB22 loads: base SGB state kept, OBJ data cleared.
    std::vector<uint8_t> legacy = blob;
    CHECK(strip_round22(legacy));
    GameBoy old_sgb;
    CHECK(old_sgb.set_sgb(true));
    CHECK_MSG(old_sgb.load_rom(rom, &error), error);
    CHECK_MSG(old_sgb.load_state(legacy, &error), error);
    CHECK_EQ(int(old_sgb.sgb().obj_chr_transfer_mask()), 0);
    CHECK_EQ(int(old_sgb.sgb().obj_chr_data_byte(0, 0)), 0);
    CHECK_EQ(int(old_sgb.sgb().obj_chr_data_byte(1, 4095)), 0);
    CHECK_EQ(int(old_sgb.sgb().icon_disable()), 3);
    CHECK_EQ(int(old_sgb.sgb().mask_mode()), 1);
    CHECK_EQ(int(old_sgb.sgb().attribute_tile(5, 5)), 1);
    CHECK(old_sgb.sgb().border_valid());
}

// ---------------------------------------------------------------------------
// 8. C API exports for the round 22 hardware
// ---------------------------------------------------------------------------

GB_TEST(round22_c_api_exports) {
    // Camera sensor getters and mapper debug id.
    {
        const std::vector<uint8_t> cam_rom = read_file(rom_dir() + "/camera_test.gb");
        CHECK(!cam_rom.empty());
        if (!cam_rom.empty()) {
            GbCore* core = gb_create();
            CHECK_EQ(gb_load_rom(core, cam_rom.data(), cam_rom.size()), 1);
            gb_bus_write(core, 0x4000, 0x10);
            gb_bus_write(core, 0xA001, 0x80);
            gb_bus_write(core, 0xA002, 0x00);
            gb_bus_write(core, 0xA003, 0x00);
            gb_bus_write(core, 0xA005, 0x5A);
            gb_bus_write(core, 0xA000, 0x03);
            CHECK_EQ(gb_camera_active(core), 1);
            CHECK_EQ(gb_camera_sensor_register(core, 0), 0x5A);
            CHECK_EQ(gb_camera_sensor_register(core, 1), 0x80);
            CHECK_EQ(gb_camera_sensor_bit(core, 11 + 7), 1);
            CHECK_EQ(gb_camera_sensor_bit(core, 88), -1);
            CHECK_EQ(gb_camera_shift_bits(core), 0);
            CHECK_EQ(gb_camera_matrix_configured(core), 0);
            CHECK_EQ(gb_debug_u32(core)[5], 11u);  // Camera mapper id unchanged
            gb_destroy(core);
        }
    }
    // MBC30 mapper id 13 through the debug words.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc30_test.gb");
        CHECK(!rom.empty());
        if (!rom.empty()) {
            GbCore* core = gb_create();
            CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
            CHECK_EQ(gb_debug_u32(core)[5], 13u);
            gb_destroy(core);
        }
    }
    // Tilt C API.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/tilt_test.gb");
        CHECK(!rom.empty());
        if (!rom.empty()) {
            GbCore* core = gb_create();
            CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
            gb_bus_write(core, 0x0000, 0x0A);
            gb_bus_write(core, 0x4000, 0x40);
            gb_set_mbc7_accel(core, 0x9000, 0x7000);
            gb_tilt_calibrate(core);
            CHECK_EQ(gb_tilt_axis_x(core), 0x9000);
            CHECK_EQ(gb_tilt_axis_y(core), 0x7000);
            gb_set_tilt_rate_q16(core, 0x00010000u);
            gb_set_tilt_target(core, 0x0020, -0x0010);
            for (int i = 0; i < 40; ++i) gb_step_instruction(core);
            CHECK(gb_tilt_axis_x(core) > 0x9000);
            CHECK(gb_tilt_axis_y(core) < 0x7000);
            CHECK_EQ(gb_tilt_offset_x(core), 0x20);
            CHECK_EQ(gb_tilt_offset_y(core), -0x10);
            TiltLog log;
            gb_set_tilt_callback(core, &log, tilt_cb);
            const uint32_t events_before = gb_tilt_events(core);
            gb_bus_write(core, 0xA000, 0x55);
            gb_bus_write(core, 0xA010, 0xAA);
            CHECK(gb_tilt_events(core) == events_before + 1u);
            CHECK_EQ(log.calls, 1);
            CHECK_EQ(log.last_x, 0x9020);
            CHECK_EQ(log.last_y, 0x6FF0);
            gb_destroy(core);
        }
    }
    // HuC3 IR coupling C API.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/huc3_test.gb");
        const std::vector<uint8_t> cgb = read_file(rom_dir() + "/cgb_basic.gb");
        CHECK(!rom.empty() && !cgb.empty());
        if (!rom.empty() && !cgb.empty()) {
            GbCore* a = gb_create();
            GbCore* b = gb_create();
            GbCore* other = gb_create();
            CHECK_EQ(gb_load_rom(a, rom.data(), rom.size()), 1);
            CHECK_EQ(gb_load_rom(b, rom.data(), rom.size()), 1);
            CHECK_EQ(gb_load_rom(other, cgb.data(), cgb.size()), 1);
            CHECK_EQ(gb_huc3_ir_connect(a, other), 0);
            CHECK_EQ(gb_huc3_ir_connect(a, a), 0);
            CHECK_EQ(gb_huc3_ir_connect(a, b), 1);
            gb_bus_write(a, 0x0000, 0x0E);
            gb_bus_write(b, 0x0000, 0x0E);
            gb_bus_write(a, 0xA000, 0x01);
            for (int i = 0; i < 20; ++i) gb_step_instruction(b);
            CHECK_EQ(gb_huc3_ir_light(b), 1);
            CHECK(gb_huc3_ir_events(b) >= 1u);
            CHECK_EQ(gb_huc3_ir_disconnect(a), 1);
            CHECK_EQ(gb_huc3_ir_disconnect(b), 1);
            gb_destroy(a);
            gb_destroy(b);
            gb_destroy(other);
        }
    }
    // TAMA5 timer/alarm C API.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/tama5_test.gb");
        CHECK(!rom.empty());
        if (!rom.empty()) {
            GbCore* core = gb_create();
            CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
            CHECK_EQ(gb_tama5_timer_enabled(core), 1);
            CHECK_EQ(gb_tama5_alarm_enabled(core), 0);
            gb_bus_write(core, 0xA001, 0x06);
            gb_bus_write(core, 0xA000, 0x04);
            gb_bus_write(core, 0xA001, 0x07);
            gb_bus_write(core, 0xA000, 0x40);
            CHECK_EQ(gb_tama5_timer_enabled(core), 0);
            gb_bus_write(core, 0xA001, 0x06);
            gb_bus_write(core, 0xA000, 0x05);
            gb_bus_write(core, 0xA001, 0x07);
            gb_bus_write(core, 0xA000, 0x01);
            CHECK_EQ(gb_tama5_alarm_enabled(core), 1);
            gb_bus_write(core, 0xA001, 0x07);
            gb_bus_write(core, 0xA000, 0x00);
            CHECK_EQ(gb_tama5_alarm_enabled(core), 0);
            gb_bus_write(core, 0xA001, 0x06);
            gb_bus_write(core, 0xA000, 0x04);
            gb_bus_write(core, 0xA001, 0x07);
            gb_bus_write(core, 0xA000, 0x01);
            CHECK_EQ(gb_tama5_timer_enabled(core), 1);
            gb_destroy(core);
        }
    }
    // IR delay/fade/visible C API.
    {
        const std::vector<uint8_t> cgb = read_file(rom_dir() + "/cgb_basic.gb");
        CHECK(!cgb.empty());
        if (!cgb.empty()) {
            GbCore* a = gb_create();
            GbCore* b = gb_create();
            CHECK_EQ(gb_load_rom(a, cgb.data(), cgb.size()), 1);
            CHECK_EQ(gb_load_rom(b, cgb.data(), cgb.size()), 1);
            CHECK_EQ(gb_ir_connect(a, b), 1);
            CHECK_EQ(gb_set_ir_delay(a, 0), 1);
            CHECK_EQ(gb_ir_delay(a), 0);
            gb_bus_write(a, 0xFF56, 0xC0);
            gb_bus_write(b, 0xFF56, 0xC0);
            for (int i = 0; i < 200; ++i) gb_step_instruction(b);
            gb_bus_write(a, 0xFF56, 0xC1);
            for (int i = 0; i < 100; ++i) gb_step_instruction(b);
            CHECK_EQ(gb_ir_signal_visible(b), 1);
            for (int i = 0; i < 4000; ++i) gb_step_instruction(b);
            CHECK_EQ(gb_ir_faded(b), 1);
            CHECK_EQ(gb_bus_read(b, 0xFF56) & 0x02, 0x02);
            CHECK_EQ(gb_ir_disconnect(a), 1);
            gb_destroy(a);
            gb_destroy(b);
        }
    }
    // SGB OBJ CHR / ICON_EN C API.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/sgb_round22_test.gb");
        CHECK(!rom.empty());
        if (!rom.empty()) {
            GbCore* core = gb_create();
            CHECK_EQ(gb_set_sgb(core, 1), 1);
            CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
            int guard = 0;
            while (guard++ < 16 && gb_bus_read(core, 0xC010) != 0x5A) gb_run_frame_raw(core);
            CHECK_EQ(gb_bus_read(core, 0xC010), 0x5A);
            CHECK_EQ(gb_sgb_obj_chr_mask(core), 3);
            CHECK_EQ(gb_sgb_chr_mask(core), 0);
            CHECK_EQ(gb_sgb_obj_chr_byte(core, 0, 0), 0x33);
            CHECK_EQ(gb_sgb_obj_chr_byte(core, 1, 4095), 0x5A);
            CHECK_EQ(gb_sgb_icon_flags(core), 3);
            CHECK_EQ(gb_sgb_mask_mode(core), 1);
            gb_destroy(core);
        }
    }
}
