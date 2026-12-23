#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <fstream>
#include <string>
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

void run_until_marker_or_serial(GameBoy& gb, const std::string& text, int max_frames = 12) {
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

// MMM01 images carry their header in the trailing 32 KiB block.
std::vector<uint8_t> make_mmm01_rom(size_t size, uint8_t cart_type, uint8_t rom_code,
                                    uint8_t ram_code, bool valid_footer = true) {
    std::vector<uint8_t> rom(size, 0xFF);
    const size_t hdr = size - 0x8000;
    rom[hdr + 0x100] = 0x00;
    rom[hdr + 0x101] = 0xC3;
    rom[hdr + 0x102] = 0x50;
    rom[hdr + 0x103] = 0x01;
    for (int i = 0; i < 16; ++i) rom[hdr + 0x134 + i] = 0;
    const char* title = "MMM01TEST";
    for (size_t i = 0; title[i]; ++i) rom[hdr + 0x134 + i] = static_cast<uint8_t>(title[i]);
    rom[hdr + 0x147] = cart_type;
    rom[hdr + 0x148] = rom_code;
    rom[hdr + 0x149] = ram_code;
    uint8_t sum = 0;
    for (size_t a = 0x134; a <= 0x14C; ++a) {
        sum = static_cast<uint8_t>(sum - rom[hdr + a] - 1);
    }
    rom[hdr + 0x14D] = valid_footer ? sum : uint8_t(sum ^ 0xFF);
    return rom;
}

void mark_banks(std::vector<uint8_t>& rom, size_t banks, size_t offset = 0x1000) {
    for (size_t b = 0; b < banks; ++b) {
        const size_t off = b * 0x4000 + offset;
        if (off < rom.size()) rom[off] = static_cast<uint8_t>(b & 0xFF);
    }
}

uint8_t read_marker(const Cartridge& cart) { return cart.read(0x5000); }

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
uint8_t huc3_cmd_read(Cartridge& c, uint8_t cmd_arg) {
    huc3_mailbox(c, cmd_arg);
    huc3_execute(c);
    return huc3_result(c);
}

// ---- TAMA5 helpers ----
void tama_select(Cartridge& c, uint8_t reg, uint16_t base = 0xA000) {
    c.write_ram(uint16_t(base + 1), reg);
}
void tama_port(Cartridge& c, uint8_t reg, uint8_t value, uint16_t base = 0xA000) {
    c.write_ram(uint16_t(base + 1), reg);
    c.write_ram(base, value);
}
uint8_t tama_read_out(Cartridge& c, uint8_t reg) {
    tama_select(c, reg);
    return uint8_t(c.read_ram(0xA000) & 0x0F);
}

// ---- MBC7 EEPROM bit-bang helpers ----
void ee_pin(Cartridge& c, uint8_t value) { c.write_ram(0xA080, value); }
void ee_begin(Cartridge& c) { ee_pin(c, 0x80); }
void ee_cs_off(Cartridge& c) {
    ee_pin(c, 0x00);
    while (c.mbc7_eeprom_busy()) c.tick();
}
void ee_send_bits(Cartridge& c, uint32_t value, int count) {
    for (int i = count - 1; i >= 0; --i) {
        const uint8_t bit = ((value >> i) & 1) ? 0x02 : 0x00;
        ee_pin(c, uint8_t(0x80 | bit));
        ee_pin(c, uint8_t(0xC0 | bit));
        ee_pin(c, 0x80);
    }
}
uint32_t ee_read_bits(Cartridge& c, int count) {
    uint32_t out = 0;
    for (int i = 0; i < count; ++i) {
        ee_pin(c, 0xC0);  // rising clock shifts the next bit onto DO
        const uint8_t bit = uint8_t(c.read_ram(0xA080) & 0x01);
        ee_pin(c, 0x80);
        out = (out << 1) | bit;
    }
    return out;
}
void ee_command(Cartridge& c, uint16_t cmd11) {
    ee_begin(c);
    ee_send_bits(c, cmd11, 11);
}
void ee_ewen(Cartridge& c) {
    ee_command(c, (1u << 10) | (0u << 8) | (3u << 6));  // 0011xxxxxx
    ee_cs_off(c);
}
void ee_ewds(Cartridge& c) {
    ee_command(c, (1u << 10) | (0u << 8) | (0u << 6));  // 0000xxxxxx
    ee_cs_off(c);
}
uint16_t ee_write_word(Cartridge& c, uint8_t addr, uint16_t data) {
    ee_command(c, uint16_t((1u << 10) | (1u << 8) | addr));
    ee_send_bits(c, data, 16);
    ee_cs_off(c);
    return 0;
}
uint16_t ee_read_word(Cartridge& c, uint8_t addr) {
    ee_command(c, uint16_t((1u << 10) | (2u << 8) | addr));
    const uint16_t data = uint16_t(ee_read_bits(c, 16));
    ee_cs_off(c);
    return data;
}

// Expected 2bpp tile bytes for a pixel-level function (used by camera tests).
template <typename Fn>
std::vector<uint8_t> render_expected(Fn level) {
    std::vector<uint8_t> out(Cartridge::kCameraBytes, 0);
    for (size_t ty = 0; ty < 14; ++ty) {
        for (size_t tx = 0; tx < 16; ++tx) {
            const size_t base = (ty * 16 + tx) * 16;
            for (size_t row = 0; row < 8; ++row) {
                uint8_t low = 0, high = 0;
                for (size_t col = 0; col < 8; ++col) {
                    const size_t x = tx * 8 + col;
                    const size_t y = ty * 8 + row;
                    const uint8_t px = uint8_t(level(x, y) & 3);
                    const uint8_t bit = uint8_t(0x80u >> col);
                    if (px & 1) low = uint8_t(low | bit);
                    if (px & 2) high = uint8_t(high | bit);
                }
                out[base + row * 2] = low;
                out[base + row * 2 + 1] = high;
            }
        }
    }
    return out;
}

}  // namespace

// ---------------------------------------------------------------------------
// HuC1
// ---------------------------------------------------------------------------

GB_TEST(cart_huc1_banking_ir_and_state) {
    Cartridge cart;
    std::string error;
    std::vector<uint8_t> rom = make_rom(1024u * 1024u, 0xFF, 0x05, 0x03, "HUC1TEST");
    mark_banks(rom, 64);
    CHECK_MSG(cart.load(rom, &error), error);
    CHECK(cart.mapper() == Mapper::HuC1);
    CHECK(cart.has_ram());
    CHECK(cart.has_battery());
    CHECK(!cart.has_rtc());
    CHECK_EQ(cart.ram().size(), size_t(32768));
    CHECK_EQ(cart.rom_banks(), size_t(64));
    CHECK_EQ(int(read_marker(cart)), 1);

    // HuC1 banking: low window fixed bank 0, 6-bit BANK1 in the high window
    // (bank 0 selectable), 2-bit BANK2 for RAM, 0x6000 ignored.
    CHECK_EQ(int(cart.rom_bank_low()), 0);
    CHECK_EQ(int(cart.read(0x1000)), 0);
    CHECK_EQ(int(read_marker(cart)), 1);
    cart.write_control(0x2000, 0x02);
    CHECK_EQ(int(read_marker(cart)), 2);
    cart.write_control(0x2000, 0x00);
    CHECK_EQ(int(read_marker(cart)), 0);  // bank 0 is selectable, no 0->1 rule
    CHECK_EQ(int(cart.read(0x1000)), 0);
    cart.write_control(0x2000, 0x20);     // bit 5 is part of the 6-bit bank
    CHECK_EQ(int(read_marker(cart)), 32);
    CHECK_EQ(int(cart.rom_bank_low()), 0);
    cart.write_control(0x2000, 0x25);
    CHECK_EQ(int(read_marker(cart)), 37);
    // BANK2 and 0x6000 never affect either ROM window.
    cart.write_control(0x4000, 0x01);
    cart.write_control(0x6000, 0x01);
    CHECK_EQ(int(cart.read(0x5000)), 37);
    CHECK_EQ(int(cart.rom_bank_low()), 0);
    CHECK_EQ(int(cart.read(0x1000)), 0);
    cart.write_control(0x6000, 0x00);

    // RAM is always accessible (no enable gate) and BANK2 selects all four
    // banks independent of 0x6000.
    CHECK(cart.ram_enabled());
    cart.write_control(0x4000, 0x00);
    cart.write_ram(0xA000, 0x11);
    cart.write_control(0x4000, 0x02);
    cart.write_ram(0xA000, 0x22);
    cart.write_control(0x4000, 0x03);
    cart.write_ram(0xA000, 0x33);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x33);
    cart.write_control(0x6000, 0x01);  // ignored
    cart.write_control(0x4000, 0x00);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x11);
    cart.write_control(0x4000, 0x02);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x22);
    cart.write_control(0x6000, 0x00);

    // IR register stub: low nibble 0xE selects it across A000-BFFF.
    cart.write_control(0x0000, 0x0E);
    CHECK(cart.huc1_ir_mode());
    CHECK(!cart.huc1_ir_led());
    CHECK(!cart.huc1_ir_light());
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xC0);
    cart.set_huc1_ir_light(true);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xC1);
    CHECK_EQ(int(cart.read_ram(0xA123)), 0xC1);
    cart.write_ram(0xA456, 0x01);
    CHECK(cart.huc1_ir_led());
    CHECK_EQ(int(cart.read_ram(0xBFFF)), 0xC1);  // light, not LED, is read back
    cart.write_ram(0xA000, 0x00);
    CHECK(!cart.huc1_ir_led());
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xC1);
    cart.set_huc1_ir_light(false);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xC0);

    // Any non-0x0E value returns to RAM; BANK2=3 selects RAM bank 3.
    cart.write_control(0x4000, 0x03);
    cart.write_control(0x0000, 0x00);
    CHECK(!cart.huc1_ir_mode());
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x33);
    cart.write_control(0x0000, 0x0F);
    CHECK(!cart.huc1_ir_mode());
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x33);

    // Save-state roundtrip: IR state, bank registers and RAM.
    cart.write_control(0x0000, 0x0E);
    cart.write_ram(0xA000, 0x01);
    cart.set_huc1_ir_light(true);
    StateIO out;
    cart.serialize(out);
    const std::vector<uint8_t> blob = out.take();
    cart.write_control(0x0000, 0x00);
    cart.write_ram(0xA000, 0x00);
    cart.write_control(0x2000, 0x01);
    cart.write_control(0x4000, 0x00);
    cart.set_huc1_ir_light(false);
    StateIO in = StateIO::reader(blob);
    cart.serialize(in);
    CHECK(in.ok());
    CHECK(cart.huc1_ir_mode());
    CHECK(cart.huc1_ir_led());
    CHECK(cart.huc1_ir_light());
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xC1);
    CHECK_EQ(int(cart.read(0x5000)), 37);
    CHECK_EQ(int(cart.ram_bank_selected()), 3);
    cart.write_control(0x0000, 0x00);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x33);
}

// ---------------------------------------------------------------------------
// HuC3
// ---------------------------------------------------------------------------

GB_TEST(cart_huc3_banking_rtc_and_state) {
    Cartridge cart;
    std::string error;
    uint32_t fake_now = 1700000000u;
    cart.set_time_source([&fake_now]() { return fake_now; });
    std::vector<uint8_t> rom = make_rom(131072, 0xFE, 0x02, 0x03, "HUC3TEST");
    mark_banks(rom, 8);
    CHECK_MSG(cart.load(rom, &error), error);
    CHECK(cart.mapper() == Mapper::HuC3);
    CHECK(cart.has_ram());
    CHECK(cart.has_rtc());
    CHECK(cart.has_battery());
    CHECK_EQ(cart.ram().size(), size_t(32768));
    CHECK_EQ(cart.save_ram_size(), size_t(32768 + 16));

    // Banking: 7-bit ROM bank, bank 0 selectable, 4 RAM banks.
    CHECK_EQ(int(read_marker(cart)), 1);  // power-on bank 1
    cart.write_control(0x2000, 0x02);
    CHECK_EQ(int(read_marker(cart)), 2);
    cart.write_control(0x2000, 0x00);
    CHECK_EQ(int(read_marker(cart)), 0);
    huc3_mode(cart, 0x0A);
    cart.write_control(0x4000, 0x00);
    cart.write_ram(0xA000, 0x11);
    cart.write_control(0x4000, 0x02);
    cart.write_ram(0xA000, 0x22);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x22);
    cart.write_control(0x4000, 0x00);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x11);
    // Mode 0: read-only RAM; other modes expose nothing at A000.
    huc3_mode(cart, 0x00);
    cart.write_control(0x4000, 0x02);
    cart.write_ram(0xA000, 0x33);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x22);
    cart.write_control(0x4000, 0x00);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x11);
    huc3_mode(cart, 0x05);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xFF);
    cart.write_ram(0xA000, 0x44);
    huc3_mode(cart, 0x0A);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x11);

    // RTC: advance host time by 1 day + 123 minutes, latch (ext command 0).
    fake_now += 86400u + 123u * 60u;
    huc3_mode(cart, 0x0D);
    CHECK((cart.read_ram(0xA000) & 0x01) == 0x01);
    huc3_mailbox(cart, 0x60);
    huc3_execute(cart);
    CHECK_EQ(int(huc3_result(cart)), 0);
    CHECK_EQ(int(cart.huc3_rtc_minutes()), 123);
    CHECK_EQ(int(cart.huc3_rtc_days()), 1);
    CHECK_EQ(int(cart.huc3_register(0)), 0x0B);
    CHECK_EQ(int(cart.huc3_register(1)), 0x07);
    CHECK_EQ(int(cart.huc3_register(2)), 0x00);
    CHECK_EQ(int(cart.huc3_register(3)), 0x01);
    CHECK_EQ(int(cart.huc3_register(4)), 0x00);
    CHECK_EQ(int(cart.huc3_register(5)), 0x00);
    // Read minutes via index + command 1 (incrementing read).
    huc3_mailbox(cart, 0x40);
    huc3_execute(cart);
    CHECK_EQ(int(huc3_cmd_read(cart, 0x10)), 0x0B);
    CHECK_EQ(int(huc3_cmd_read(cart, 0x10)), 0x07);
    CHECK_EQ(int(huc3_cmd_read(cart, 0x10)), 0x00);
    // Result byte layout: 0x80 | cmd<<4 | result nibble.
    huc3_mailbox(cart, 0x40);
    huc3_execute(cart);
    huc3_mailbox(cart, 0x10);
    huc3_execute(cart);
    huc3_mode(cart, 0x0C);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x80 | (0x01 << 4) | 0x0B);
    // Write minutes = 45 (12-bit binary 0x02D), days = 2 through registers
    // 0..5, then apply them with extended command 1.
    huc3_mailbox(cart, 0x40);
    huc3_execute(cart);
    for (uint8_t nib : {uint8_t(0x0D), uint8_t(0x02), uint8_t(0x00)}) {
        huc3_mailbox(cart, uint8_t(0x30 | nib));
        huc3_execute(cart);
    }
    huc3_mailbox(cart, 0x43);
    huc3_execute(cart);
    for (uint8_t nib : {uint8_t(2), uint8_t(0), uint8_t(0)}) {
        huc3_mailbox(cart, uint8_t(0x30 | nib));
        huc3_execute(cart);
    }
    huc3_mailbox(cart, 0x61);
    huc3_execute(cart);
    CHECK_EQ(int(cart.huc3_rtc_minutes()), 45);
    CHECK_EQ(int(cart.huc3_rtc_days()), 2);
    huc3_mailbox(cart, 0x60);
    huc3_execute(cart);
    CHECK_EQ(int(cart.huc3_register(0)), 0x0D);
    CHECK_EQ(int(cart.huc3_register(1)), 0x02);
    CHECK_EQ(int(cart.huc3_register(3)), 2);
    // Semaphore write with bit 0 set does not execute a pending command.
    huc3_mailbox(cart, 0x62);  // status handshake
    huc3_mode(cart, 0x0D);
    cart.write_ram(0xA000, 0xFF);  // bit 0 = 1: no execution
    CHECK_EQ(int(huc3_result(cart)), 0);
    huc3_execute(cart);
    CHECK_EQ(int(huc3_result(cart)), 1);
    CHECK_EQ(int(huc3_result(cart)), 1);

    // IR mode 0x0E: bits 2-6 share the mode-C command/result register
    // (last command 0x62 -> command 6, result 1), bit 7 is high, bit 1 is 0.
    huc3_mode(cart, 0x0E);
    for (int i = 0; i < 32000; ++i) cart.tick();  // receiver warm-up
    CHECK(cart.huc3_ir_mode());
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xE0);
    cart.set_huc3_ir_light(true);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xE1);
    cart.write_ram(0xA000, 0x01);
    CHECK(cart.huc3_ir_led());
    cart.write_ram(0xA000, 0x00);
    CHECK(!cart.huc3_ir_led());

    // Battery save: 32 KiB RAM + RTC1 trailer; elapsed host time is added.
    const std::vector<uint8_t> sav = cart.export_save_ram();
    CHECK_EQ(sav.size(), size_t(32768 + 16));
    CHECK_EQ(int(sav[32768]), 'R');
    CHECK_EQ(int(sav[32772]), 1);
    auto read_le32 = [](const std::vector<uint8_t>& v, size_t off) {
        return uint32_t(v[off]) | (uint32_t(v[off + 1]) << 8) |
               (uint32_t(v[off + 2]) << 16) | (uint32_t(v[off + 3]) << 24);
    };
    CHECK_EQ(read_le32(sav, 32774), 2u * 86400u + 45u * 60u);
    CHECK_EQ(read_le32(sav, 32778), fake_now);
    fake_now += 60;
    cart.write_control(0x2000, 0x03);
    CHECK(cart.import_save_ram(sav));
    CHECK_EQ(int(cart.huc3_rtc_minutes()), 46);
    CHECK_EQ(int(cart.huc3_rtc_days()), 2);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xE1);  // IR mode, command bits and light kept
    CHECK(cart.huc3_ir_mode());
    huc3_mode(cart, 0x0A);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x11);

    // Save-state stores the RTC with a host offset: time passes between save
    // and load and is added to the restored RTC.
    StateIO out;
    cart.serialize(out);
    const std::vector<uint8_t> blob = out.take();
    fake_now += 120;  // +2 minutes -> 48 minutes
    cart.write_control(0x2000, 0x00);
    huc3_mode(cart, 0x0A);
    cart.write_ram(0xA000, 0x00);
    cart.set_huc3_ir_light(false);
    StateIO in = StateIO::reader(blob);
    cart.serialize(in);
    CHECK(in.ok());
    CHECK_EQ(int(cart.huc3_rtc_minutes()), 48);
    CHECK_EQ(int(cart.huc3_rtc_days()), 2);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x11);
    CHECK_EQ(int(read_marker(cart)), 3);
    CHECK_EQ(int(cart.huc3_mode()), 0x0A);
    CHECK_EQ(int(cart.huc3_register(0)), 0x0D);
}

// ---------------------------------------------------------------------------
// MMM01
// ---------------------------------------------------------------------------

GB_TEST(cart_mmm01_boot_mapping_and_ram) {
    Cartridge cart;
    std::string error;

    // 1 MiB image (64 banks), 32 KiB RAM, header in the trailing 32 KiB.
    std::vector<uint8_t> rom = make_mmm01_rom(1024u * 1024u, 0x0D, 0x05, 0x03);
    mark_banks(rom, 64);
    CHECK_MSG(cart.load(rom, &error), error);
    CHECK(cart.mapper() == Mapper::MMM01);
    CHECK_EQ(cart.header().title, std::string("MMM01TEST"));
    CHECK(cart.header().checksum_ok);
    CHECK_EQ(cart.header_offset(), size_t(1024 * 1024 - 0x8000));
    CHECK_EQ(cart.rom_banks(), size_t(64));
    CHECK_EQ(cart.ram().size(), size_t(32768));
    CHECK(cart.has_battery());
    CHECK(!cart.mmm01_mapped());
    // Boot mapping: both windows show the trailing 32 KiB (banks 62/63).
    CHECK_EQ(int(cart.rom_bank_low()), 62);
    CHECK_EQ(int(cart.rom_bank_high()), 63);
    CHECK_EQ(int(cart.read(0x1000)), 62);
    CHECK_EQ(int(cart.read(0x5000)), 63);

    // Configure banks before mapping: mid=1 (0x20), low=1. The 64-bank
    // image wraps bank_high bits 7-8, so keep BANK2 = 0 here.
    cart.write_control(0x2000, 0x21);
    cart.write_control(0x4000, 0x00);
    cart.write_control(0x6000, 0x00);  // mask 0 (all 5 bits), mode 0
    cart.write_control(0x0000, 0x40);  // mapping enable, RAM disabled
    CHECK(cart.mmm01_mapped());
    CHECK(!cart.ram_enabled());
    const int base = (1 << 5);  // 32
    CHECK_EQ(int(cart.rom_bank_low()), base);
    CHECK_EQ(int(cart.rom_bank_high()), base | 1);
    CHECK_EQ(int(cart.read(0x1000)), base);
    CHECK_EQ(int(cart.read(0x5000)), base | 1);
    // Mapped mode still changes the low 5 bank bits; mask 0 keeps low window.
    cart.write_control(0x2000, 0x03);
    CHECK_EQ(int(cart.rom_bank_low()), base);
    CHECK_EQ(int(cart.rom_bank_high()), base | 3);
    cart.write_control(0x2000, 0x00);
    CHECK_EQ(int(cart.rom_bank_high()), base | 1);  // bank-0 rule

    // RAM banking: high bits latched before mapping (hi=1), low bits live.
    cart.write_control(0x0000, 0x0A);  // mapped: RAM enable only
    CHECK(cart.ram_enabled());
    // For RAM high bits we need a separate cart configured before mapping.
    Cartridge ram_cart;
    std::vector<uint8_t> rom2 = make_mmm01_rom(1024u * 1024u, 0x0D, 0x05, 0x03);
    mark_banks(rom2, 64);
    CHECK_MSG(ram_cart.load(rom2, &error), error);
    ram_cart.write_control(0x0000, 0x00);
    ram_cart.write_control(0x4000, 0x04);  // RAM high bits (AA16-15) = 1
    ram_cart.write_control(0x6000, 0x00);
    ram_cart.write_control(0x2000, 0x00);
    ram_cart.write_control(0x0000, 0x4A);  // mapping enable + RAM enable
    CHECK(ram_cart.mmm01_mapped());
    CHECK(ram_cart.ram_enabled());
    // Mode 0 blocks unmasked RAM bank low bits: low=1 still selects bank 4.
    ram_cart.write_control(0x4000, 0x01);
    CHECK_EQ(int(ram_cart.ram_bank_selected()), 4);
    ram_cart.write_ram(0xA000, 0x5A);
    ram_cart.write_control(0x4000, 0x00);
    CHECK_EQ(int(ram_cart.read_ram(0xA000)), 0x5A);
    // Mode 1 enables the low bits: bank 5 is separate from bank 4.
    ram_cart.write_control(0x6000, 0x01);
    ram_cart.write_control(0x4000, 0x01);
    CHECK_EQ(int(ram_cart.ram_bank_selected()), 5);
    CHECK_EQ(int(ram_cart.read_ram(0xA000)), 0x00);
    ram_cart.write_ram(0xA000, 0x33);
    ram_cart.write_control(0x4000, 0x00);  // bank 4
    CHECK_EQ(int(ram_cart.ram_bank_selected()), 4);
    CHECK_EQ(int(ram_cart.read_ram(0xA000)), 0x5A);
    ram_cart.write_control(0x4000, 0x01);  // bank 5
    CHECK_EQ(int(ram_cart.read_ram(0xA000)), 0x33);
    ram_cart.write_control(0x0000, 0x40);  // RAM disabled
    CHECK(!ram_cart.ram_enabled());
    CHECK_EQ(int(ram_cart.read_ram(0xA000)), 0xFF);
    ram_cart.write_ram(0xA000, 0x00);
    ram_cart.write_control(0x0000, 0x4A);
    CHECK_EQ(int(ram_cart.read_ram(0xA000)), 0x33);

    // RAM bank low mask (0x0000 bits 5-4): bit 0 locked at 1 is preserved.
    Cartridge ram_mask_cart;
    std::vector<uint8_t> rom_r = make_mmm01_rom(1024u * 1024u, 0x0D, 0x05, 0x03);
    mark_banks(rom_r, 64);
    CHECK_MSG(ram_mask_cart.load(rom_r, &error), error);
    ram_mask_cart.write_control(0x4000, 0x01);  // RAM low = 1 before masking
    ram_mask_cart.write_control(0x0000, 0x10);  // mask bit 0
    ram_mask_cart.write_control(0x2000, 0x00);
    ram_mask_cart.write_control(0x6000, 0x00);
    ram_mask_cart.write_control(0x0000, 0x5A);  // map + RAM enable, mask=1
    CHECK(ram_mask_cart.mmm01_mapped());
    CHECK(ram_mask_cart.ram_enabled());
    CHECK_EQ(int(ram_mask_cart.ram_bank_selected()), 1);  // mode 0 keeps masked bit
    ram_mask_cart.write_control(0x6000, 0x01);
    ram_mask_cart.write_control(0x4000, 0x00);  // masked low bit stays 1
    CHECK_EQ(int(ram_mask_cart.ram_bank_selected()), 1);
    ram_mask_cart.write_control(0x4000, 0x02);  // bit 1 writable -> 3
    CHECK_EQ(int(ram_mask_cart.ram_bank_selected()), 3);
    ram_mask_cart.write_control(0x4000, 0x00);
    CHECK_EQ(int(ram_mask_cart.ram_bank_selected()), 1);
    ram_mask_cart.write_control(0x6000, 0x00);  // mode 0 again: masked bit kept
    CHECK_EQ(int(ram_mask_cart.ram_bank_selected()), 1);

    // Mode write lock (0x4000 bit 6 set before mapping) freezes the mode.
    Cartridge lock_cart;
    std::vector<uint8_t> rom_l = make_mmm01_rom(1024u * 1024u, 0x0D, 0x05, 0x03);
    mark_banks(rom_l, 64);
    CHECK_MSG(lock_cart.load(rom_l, &error), error);
    lock_cart.write_control(0x4000, 0x45);  // lock bit 6, RAM high=1, RAM low=1
    lock_cart.write_control(0x2000, 0x00);
    lock_cart.write_control(0x6000, 0x00);
    lock_cart.write_control(0x0000, 0x4A);  // map + RAM enable
    lock_cart.write_control(0x6000, 0x01);  // ignored by the write lock
    CHECK_EQ(int(lock_cart.ram_bank_selected()), 4);  // still mode 0
    lock_cart.write_control(0x6000, 0x00);
    CHECK_EQ(int(lock_cart.ram_bank_selected()), 4);

    // Mask register: mask 0x0F protects low bits 4..1 (0x1E).
    Cartridge mask_cart;
    std::vector<uint8_t> rom3 = make_mmm01_rom(1024u * 1024u, 0x0D, 0x05, 0x03);
    mark_banks(rom3, 64);
    CHECK_MSG(mask_cart.load(rom3, &error), error);
    mask_cart.write_control(0x2000, 0x04);  // low = 4
    mask_cart.write_control(0x4000, 0x00);
    mask_cart.write_control(0x6000, 0x3C);  // mask bits D5-D2 = 1111
    mask_cart.write_control(0x0000, 0x40);
    CHECK_EQ(int(mask_cart.rom_bank_low()), 4);
    CHECK_EQ(int(mask_cart.rom_bank_high()), 5);  // low & ~prot == 0 -> |1
    mask_cart.write_control(0x2000, 0x05);
    CHECK_EQ(int(mask_cart.rom_bank_low()), 4);
    CHECK_EQ(int(mask_cart.rom_bank_high()), 5);
    // Masked bits 4..1 are also write-locked: writing 6 keeps the old
    // bit 1 value and only bit 0 is writable, so the mapped low bank stays 4.
    mask_cart.write_control(0x2000, 0x06);
    CHECK_EQ(int(mask_cart.rom_bank_low()), 4);
    CHECK_EQ(int(mask_cart.rom_bank_high()), 5);

    // More than 1 MiB is rejected for MMM01.
    std::vector<uint8_t> too_big = make_mmm01_rom(2u * 1024u * 1024u, 0x0D, 0x06, 0x03);
    error.clear();
    CHECK(!cart.load(too_big, &error));
    CHECK(error.find("MMM01") != std::string::npos);
    CHECK(error.find("maximum") != std::string::npos);
}

// ---------------------------------------------------------------------------
// TAMA5
// ---------------------------------------------------------------------------

GB_TEST(cart_tama5_ports_rtc_and_rejection) {
    Cartridge cart;
    std::string error;
    uint32_t fake_now = 946684800u + 86400u + 3u * 3600u + 4u * 60u + 5u;  // 2000-01-02 03:04:05 UTC
    cart.set_time_source([&fake_now]() { return fake_now; });
    std::vector<uint8_t> rom = make_rom(512u * 1024u, 0xFD, 0x04, 0x00, "TAMA5TEST");
    mark_banks(rom, 32);
    CHECK_MSG(cart.load(rom, &error), error);
    CHECK(cart.mapper() == Mapper::TAMA5);
    CHECK(cart.has_rtc());
    CHECK(cart.has_battery());
    CHECK(!cart.has_ram());
    CHECK_EQ(cart.save_ram_size(), size_t(32));
    CHECK_EQ(cart.rom_banks(), size_t(32));

    // Status register: ready bits 01.
    tama_select(cart, 0x0A);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xF1);
    // ROM bank low/high registers.
    tama_port(cart, 0x00, 0x03);
    CHECK_EQ(int(read_marker(cart)), 3);
    tama_port(cart, 0x01, 0x01);
    CHECK_EQ(int(read_marker(cart)), 19);
    tama_port(cart, 0x00, 0x0F);
    tama_port(cart, 0x01, 0x01);
    CHECK_EQ(int(read_marker(cart)), 31);
    // 32-byte memory: write 0x3C to address 5 and read it back.
    tama_port(cart, 0x04, 0x0C);
    tama_port(cart, 0x05, 0x03);
    tama_port(cart, 0x06, 0x00);
    tama_port(cart, 0x07, 0x05);
    tama_port(cart, 0x06, 0x02);
    tama_port(cart, 0x07, 0x05);
    CHECK_EQ(int(tama_read_out(cart, 0x0C)), 0x0C);
    CHECK_EQ(int(tama_read_out(cart, 0x0D)), 0x03);
    // Mirrored port addresses: A100/A101 decode the same (only A15,A14,A0).
    tama_port(cart, 0x06, 0x02, 0xA100);
    tama_port(cart, 0x07, 0x05, 0xA100);
    CHECK_EQ(int(tama_read_out(cart, 0x0C)), 0x0C);

    // RTC transparent mode: timer page from the injected host clock.
    tama_port(cart, 0x06, 0x08);
    auto rtc_read = [&](int idx, uint8_t op) {
        tama_port(cart, 0x04, uint8_t(idx));
        tama_port(cart, 0x07, op);
        return tama_read_out(cart, 0x0C);
    };
    CHECK_EQ(int(rtc_read(0, 1)), 5);   // seconds ones
    CHECK_EQ(int(rtc_read(1, 1)), 0);   // seconds tens
    CHECK_EQ(int(rtc_read(2, 1)), 4);   // minutes ones
    CHECK_EQ(int(rtc_read(3, 1)), 0);
    CHECK_EQ(int(rtc_read(4, 1)), 3);   // hours ones
    CHECK_EQ(int(rtc_read(5, 1)), 0);
    CHECK_EQ(int(rtc_read(6, 1)), 0);   // weekday: Sunday
    CHECK_EQ(int(rtc_read(7, 1)), 2);   // day ones
    CHECK_EQ(int(rtc_read(8, 1)), 0);
    CHECK_EQ(int(rtc_read(9, 1)), 1);   // month ones
    CHECK_EQ(int(rtc_read(10, 1)), 0);
    CHECK_EQ(int(rtc_read(11, 1)), 0);  // year ones (2000)
    CHECK_EQ(int(rtc_read(12, 1)), 0);
    // Host time advances by one second; the RTC follows.
    fake_now += 1;
    CHECK_EQ(int(rtc_read(0, 1)), 6);
    // Alarm page (page 1) and free RAM page 2 store nibbles.
    tama_port(cart, 0x04, 0x02);
    tama_port(cart, 0x05, 0x07);
    tama_port(cart, 0x07, 0x02);  // write alarm page
    CHECK_EQ(int(rtc_read(2, 3)), 7);
    tama_port(cart, 0x04, 0x00);
    tama_port(cart, 0x05, 0x09);
    tama_port(cart, 0x07, 0x04);  // write free page 2
    CHECK_EQ(int(rtc_read(0, 5)), 9);

    // TAMA6 MCU commands: get minutes (0x46), then set minutes = 25 (0x44).
    tama_port(cart, 0x06, 0x04);
    tama_port(cart, 0x07, 0x06);
    CHECK_EQ(int(tama_read_out(cart, 0x0C)), 4);
    CHECK_EQ(int(tama_read_out(cart, 0x0D)), 0);
    tama_port(cart, 0x04, 0x05);
    tama_port(cart, 0x05, 0x02);
    tama_port(cart, 0x06, 0x04);
    tama_port(cart, 0x07, 0x04);
    tama_port(cart, 0x06, 0x08);
    CHECK_EQ(int(rtc_read(2, 1)), 5);
    CHECK_EQ(int(rtc_read(3, 1)), 2);

    // Unsupported modes and MCU commands are rejected deterministically.
    tama_port(cart, 0x06, 0x06);
    tama_port(cart, 0x07, 0x00);  // mode 3
    tama_port(cart, 0x06, 0x04);
    tama_port(cart, 0x07, 0x03);  // unknown MCU command 0x43
    CHECK_EQ(cart.tama5_rejections(), 2u);
    CHECK_EQ(int(cart.tama5_last_rejected()), 0x43);
    // Rejected reads return 0; state did not change.
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 2)), 5);
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 3)), 2);
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 13)), 0);
    CHECK_EQ(int(cart.tama5_rtc_nibble(4, 0)), 0);

    // Battery file: 32-byte memory image.
    std::vector<uint8_t> sav = cart.export_save_ram();
    CHECK_EQ(sav.size(), size_t(32));
    CHECK_EQ(int(sav[5]), 0x3C);
    sav[5] = 0x77;
    CHECK(cart.import_save_ram(sav));
    tama_port(cart, 0x06, 0x02);
    tama_port(cart, 0x07, 0x05);
    CHECK_EQ(int(tama_read_out(cart, 0x0C)), 0x07);
    CHECK_EQ(int(tama_read_out(cart, 0x0D)), 0x07);

    // Save-state roundtrip: registers, memory, rejection count and an RTC
    // that accounts for host time passed while the state was stored.
    StateIO out;
    cart.serialize(out);
    const std::vector<uint8_t> blob = out.take();
    fake_now += 60;
    cart.write_control(0x2000, 0x00);  // ignored, but changes nothing on TAMA5
    tama_port(cart, 0x00, 0x02);
    tama_port(cart, 0x04, 0x01);
    tama_port(cart, 0x05, 0x01);
    tama_port(cart, 0x06, 0x00);
    tama_port(cart, 0x07, 0x01);  // overwrite memory[1]
    StateIO in = StateIO::reader(blob);
    cart.serialize(in);
    CHECK(in.ok());
    CHECK_EQ(int(read_marker(cart)), 31);  // bank 31 restored
    CHECK_EQ(cart.tama5_rejections(), 2u);
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 2)), 6);  // 60 s passed while stored
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 3)), 2);
    // Memory byte 5 still 0x77 (was written through .sav import before save).
    tama_port(cart, 0x06, 0x02);
    tama_port(cart, 0x07, 0x05);
    CHECK_EQ(int(tama_read_out(cart, 0x0C)), 0x07);
    CHECK_EQ(int(tama_read_out(cart, 0x0D)), 0x07);
    // RTC includes the 60 seconds that passed since the save-state snapshot.
    // 03:25:?? + 60 s -> minutes 26 (nibbles 6,2).
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 2)), 6);
    CHECK_EQ(int(cart.tama5_rtc_nibble(0, 3)), 2);
}

// ---------------------------------------------------------------------------
// MBC7: accelerometer, rumble bit, 93C56 EEPROM
// ---------------------------------------------------------------------------

GB_TEST(cart_mbc7_sensor_rumble_eeprom_and_state) {
    Cartridge cart;
    std::string error;
    std::vector<uint8_t> rom = make_rom(262144, 0x22, 0x03, 0x00, "MBC7FULL");
    mark_banks(rom, 16);
    CHECK_MSG(cart.load(rom, &error), error);
    CHECK(cart.mapper() == Mapper::MBC7);
    CHECK_EQ(cart.rom_banks(), size_t(16));
    CHECK_EQ(cart.ram().size(), size_t(0));
    CHECK_EQ(cart.eeprom_size(), size_t(256));
    CHECK_EQ(cart.save_ram_size(), size_t(256));

    // Both gates needed for the register window.
    CHECK_EQ(int(cart.read_ram(0xA060)), 0xFF);
    cart.write_control(0x0000, 0x0A);
    cart.write_control(0x4000, 0x40);
    CHECK_EQ(int(cart.read_ram(0xA060)), 0x00);

    // Accelerometer: clear resets, latch pulls from the host callback once.
    int accel_calls = 0;
    uint16_t host_x = 0x1234, host_y = 0xABCD;
    cart.set_accelerometer_callback([&](uint16_t& x, uint16_t& y) {
        x = host_x;
        y = host_y;
        ++accel_calls;
    });
    cart.write_ram(0xA000, 0x55);
    CHECK(!cart.mbc7_latched());
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x8000);
    CHECK_EQ(int(cart.mbc7_accel_y()), 0x8000);
    cart.write_ram(0xA010, 0xAA);
    CHECK(cart.mbc7_latched());
    CHECK_EQ(accel_calls, 1);
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x1234);
    CHECK_EQ(int(cart.mbc7_accel_y()), 0xABCD);
    CHECK_EQ(int(cart.read_ram(0xA020)), 0x34);
    CHECK_EQ(int(cart.read_ram(0xA030)), 0x12);
    CHECK_EQ(int(cart.read_ram(0xA040)), 0xCD);
    CHECK_EQ(int(cart.read_ram(0xA050)), 0xAB);
    // A second latch without clear is ignored.
    host_x = 0x9999;
    host_y = 0x8888;
    cart.write_ram(0xA010, 0xAA);
    CHECK_EQ(accel_calls, 1);
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x1234);
    // Clear + latch picks up the new host values.
    cart.write_ram(0xA000, 0x55);
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x8000);
    cart.write_ram(0xA010, 0xAA);
    CHECK_EQ(accel_calls, 2);
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x9999);
    // Without a callback the stored values are latched.
    cart.set_accelerometer_callback(nullptr);
    cart.set_accelerometer_values(0x1111, 0x2222);
    cart.write_ram(0xA000, 0x55);
    cart.write_ram(0xA010, 0xAA);
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x1111);
    CHECK_EQ(int(cart.mbc7_accel_y()), 0x2222);

    // MBC7 rumble bit (bit 3 of 0x4000 alongside the 0x40 enable).
    std::vector<int> events;
    cart.set_rumble_callback([&](bool active) { events.push_back(active ? 1 : 0); });
    CHECK(!cart.rumble_active());
    cart.write_control(0x4000, 0x40);
    CHECK(!cart.rumble_active());
    cart.write_control(0x4000, 0x48);
    CHECK(cart.rumble_active());
    cart.write_control(0x4000, 0x48);
    CHECK_EQ(events.size(), 1u);
    cart.write_control(0x4000, 0x40);
    CHECK(!cart.rumble_active());
    CHECK_EQ(events.size(), 2u);
    if (events.size() == 2) {
        CHECK_EQ(events[0], 1);
        CHECK_EQ(events[1], 0);
    }
    // Window is still open with 0x40 only.
    CHECK_EQ(int(cart.read_ram(0xA030)), 0x11);
    cart.write_control(0x4000, 0x00);
    CHECK_EQ(int(cart.read_ram(0xA030)), 0xFF);
    cart.write_control(0x4000, 0x40);

    // EEPROM pin register: bits 2-5 read high, DO idle = ready (1).
    ee_cs_off(cart);
    CHECK_EQ(int(cart.read_ram(0xA080)), 0x3D);

    // Power-up: write-disabled, all words erased (0xFFFF).
    CHECK(!cart.mbc7_eeprom_ewen());
    CHECK_EQ(int(ee_read_word(cart, 0)), 0xFFFF);
    CHECK_EQ(int(cart.eeprom_byte(0)), 0xFF);

    // EWEN, WRITE word 5 = 0xCAFE, READ back.
    ee_ewen(cart);
    CHECK(cart.mbc7_eeprom_ewen());
    ee_write_word(cart, 5, 0xCAFE);
    CHECK_EQ(int(cart.eeprom_byte(10)), 0xFE);
    CHECK_EQ(int(cart.eeprom_byte(11)), 0xCA);
    CHECK_EQ(int(ee_read_word(cart, 5)), 0xCAFE);
    // EWDS: writes are ignored until EWEN again.
    ee_ewds(cart);
    CHECK(!cart.mbc7_eeprom_ewen());
    ee_write_word(cart, 6, 0x1111);
    CHECK_EQ(int(ee_read_word(cart, 6)), 0xFFFF);
    // EWEN + WRITE word 6 works; ERASE clears one word.
    ee_ewen(cart);
    ee_write_word(cart, 6, 0xBEEF);
    CHECK_EQ(int(ee_read_word(cart, 6)), 0xBEEF);
    ee_command(cart, uint16_t((1u << 10) | (3u << 8) | 6));
    ee_cs_off(cart);
    CHECK_EQ(int(ee_read_word(cart, 6)), 0xFFFF);
    // Word 5 untouched by the erase of word 6.
    CHECK_EQ(int(ee_read_word(cart, 5)), 0xCAFE);
    // WRAL fills all 128 words; ERAL clears all words.
    ee_command(cart, uint16_t((1u << 10) | (0u << 8) | (1u << 6)));  // WRAL
    ee_send_bits(cart, 0x1234, 16);
    ee_cs_off(cart);
    CHECK_EQ(int(ee_read_word(cart, 0)), 0x1234);
    CHECK_EQ(int(ee_read_word(cart, 127)), 0x1234);
    CHECK_EQ(int(ee_read_word(cart, 5)), 0x1234);
    ee_command(cart, uint16_t((1u << 10) | (0u << 8) | (2u << 6)));  // ERAL
    ee_cs_off(cart);
    CHECK_EQ(int(ee_read_word(cart, 0)), 0xFFFF);
    CHECK_EQ(int(ee_read_word(cart, 127)), 0xFFFF);
    // Sequential read: addresses auto-increment after 16 bits.
    ee_ewen(cart);
    ee_write_word(cart, 10, 0x1111);
    ee_write_word(cart, 11, 0x2222);
    ee_command(cart, uint16_t((1u << 10) | (2u << 8) | 10));
    const uint32_t pair = ee_read_bits(cart, 32);
    ee_cs_off(cart);
    CHECK_EQ(pair, 0x11112222u);
    // Ready/busy: DO reads 1 when idle after operations.
    CHECK((cart.read_ram(0xA080) & 0x01) == 0x01);

    // Battery save (256-byte EEPROM image, little-endian words).
    ee_write_word(cart, 2, 0xA55A);
    const std::vector<uint8_t> sav = cart.export_save_ram();
    CHECK_EQ(sav.size(), size_t(256));
    CHECK_EQ(int(sav[4]), 0x5A);
    CHECK_EQ(int(sav[5]), 0xA5);
    std::vector<uint8_t> changed = sav;
    changed[4] = 0x00;
    CHECK(cart.import_save_ram(changed));
    CHECK_EQ(int(ee_read_word(cart, 2)), 0xA500);
    CHECK(cart.import_save_ram(sav));
    CHECK_EQ(int(ee_read_word(cart, 2)), 0xA55A);

    // Save-state roundtrip: latched sensor, rumble, EWEN and EEPROM words.
    cart.set_accelerometer_callback([&](uint16_t& x, uint16_t& y) {
        x = 0x4567;
        y = 0x89AB;
    });
    cart.write_ram(0xA000, 0x55);
    cart.write_ram(0xA010, 0xAA);
    cart.write_control(0x4000, 0x48);
    CHECK(cart.rumble_active());
    StateIO out;
    cart.serialize(out);
    const std::vector<uint8_t> blob = out.take();
    cart.write_ram(0xA000, 0x55);
    cart.write_control(0x4000, 0x40);
    ee_ewds(cart);
    ee_command(cart, uint16_t((1u << 10) | (0u << 8) | (2u << 6)));  // ERAL
    ee_cs_off(cart);
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x8000);
    CHECK(!cart.rumble_active());
    StateIO in = StateIO::reader(blob);
    cart.serialize(in);
    CHECK(in.ok());
    CHECK(cart.mbc7_latched());
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x4567);
    CHECK_EQ(int(cart.mbc7_accel_y()), 0x89AB);
    CHECK(cart.rumble_active());
    CHECK(cart.mbc7_eeprom_ewen());
    CHECK_EQ(int(ee_read_word(cart, 2)), 0xA55A);
    CHECK_EQ(int(ee_read_word(cart, 10)), 0x1111);
}

// ---------------------------------------------------------------------------
// Game Boy Camera skeleton
// ---------------------------------------------------------------------------

GB_TEST(cart_camera_mapper_registers_capture_and_state) {
    Cartridge cart;
    std::string error;
    std::vector<uint8_t> rom = make_rom(32768, 0xFC, 0x00, 0x04, "CAMERATEST");
    CHECK_MSG(cart.load(rom, &error), error);
    CHECK(cart.mapper() == Mapper::Camera);
    CHECK_EQ(cart.rom_banks(), size_t(2));
    CHECK_EQ(cart.ram().size(), size_t(131072));
    CHECK_EQ(cart.ram_banks(), size_t(16));
    CHECK(cart.has_battery());
    CHECK(cart.save_ram_size() == 131072);

    // Camera registers: bank register bit 4 selects the 0x80-mirrored window.
    cart.write_control(0x4000, 0x10);
    CHECK(cart.camera_regs_selected());
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x00);
    cart.write_ram(0xA000, 0x04);  // bit 0 = 0: no capture, bits 2:1 stored
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x04);
    cart.write_ram(0xA000, 0x00);
    // Registers A001-A035 are write-only; unsupported offsets are rejected.
    cart.write_ram(0xA001, 0x80);
    CHECK_EQ(int(cart.read_ram(0xA001)), 0x00);
    cart.write_ram(0xA040, 0x55);
    CHECK_EQ(cart.camera_rejections(), 1u);
    CHECK_EQ(int(cart.camera_last_rejected()), 0x40);
    CHECK_EQ(int(cart.read_ram(0xA040)), 0x00);
    // Mirror at +0x80: A101 is A001 (N bit).
    cart.write_ram(0xA101, 0x80);
    cart.write_ram(0xA102, 0x00);
    cart.write_ram(0xA103, 0x00);
    // RAM writes need the RAM enable; RAM reads do not.
    cart.write_control(0x4000, 0x00);  // select SRAM bank 0
    CHECK(!cart.ram_enabled());
    cart.write_ram(0xA010, 0x55);
    cart.write_control(0x0000, 0x0A);
    cart.write_ram(0xA010, 0x55);
    CHECK_EQ(int(cart.read_ram(0xA010)), 0x55);
    cart.write_control(0x0000, 0x00);
    CHECK_EQ(int(cart.read_ram(0xA010)), 0x55);

    // Capture: N=1, exposure=0 -> 32446 M-cycles; start through the mirror.
    cart.write_control(0x4000, 0x10);
    cart.write_ram(0xA100, 0x01);  // A000 bit 0 = 1
    CHECK(cart.camera_capture_active());
    CHECK_EQ(cart.camera_capture_total(), 32446u);
    CHECK_EQ(cart.camera_capture_remaining(), 32446u);
    CHECK((cart.read_ram(0xA000) & 0x01) == 0x01);
    // While busy all SRAM banks read 0 and RAM writes are ignored.
    cart.write_control(0x4000, 0x00);
    CHECK(!cart.camera_regs_selected());
    CHECK_EQ(int(cart.read_ram(0xA010)), 0x00);
    cart.write_control(0x0000, 0x0A);  // RAM enabled, but busy blocks writes
    cart.write_ram(0xA011, 0x77);
    // Camera-register writes are not gated by the RAM enable bit.
    cart.write_control(0x0000, 0x00);
    cart.write_control(0x4000, 0x10);
    cart.write_ram(0xA000, 0x00);  // pause
    CHECK(!cart.camera_capture_active());
    CHECK_EQ(cart.camera_capture_remaining(), 32446u);
    cart.write_control(0x4000, 0x00);
    CHECK_EQ(int(cart.read_ram(0xA010)), 0x55);
    CHECK_EQ(int(cart.read_ram(0xA011)), 0x00);  // write during busy ignored
    cart.write_control(0x0000, 0x0A);
    cart.write_ram(0xA011, 0x77);
    CHECK_EQ(int(cart.read_ram(0xA011)), 0x77);

    // Resume, tick 1000 cycles, save-state mid-capture, restore, finish.
    cart.set_camera_image_callback([](uint8_t* pixels) {
        for (size_t y = 0; y < 112; ++y) {
            for (size_t x = 0; x < 128; ++x) {
                pixels[y * 128 + x] = uint8_t(((x * 3 + y) & 3));
            }
        }
    });
    cart.write_control(0x4000, 0x10);
    cart.write_ram(0xA000, 0x01);  // resume
    CHECK(cart.camera_capture_active());
    for (int i = 0; i < 1000; ++i) cart.tick();
    CHECK_EQ(cart.camera_capture_remaining(), 31446u);
    StateIO out;
    cart.serialize(out);
    const std::vector<uint8_t> blob = out.take();
    for (int i = 0; i < 500; ++i) cart.tick();
    CHECK_EQ(cart.camera_capture_remaining(), 30946u);
    // Corrupt live state, then restore.
    cart.write_ram(0xA000, 0x00);  // pause
    cart.write_control(0x4000, 0x00);
    cart.write_ram(0xA011, 0x12);
    StateIO in = StateIO::reader(blob);
    cart.serialize(in);
    CHECK(in.ok());
    CHECK(cart.camera_capture_active());
    CHECK_EQ(cart.camera_capture_remaining(), 31446u);
    CHECK(cart.camera_regs_selected());
    for (int i = 0; i < 31446; ++i) cart.tick();
    CHECK(!cart.camera_capture_active());
    CHECK_EQ(cart.camera_capture_remaining(), 0u);
    // Image landed at SRAM bank 0 offset 0x100, 14x16 tiles.
    const std::vector<uint8_t> expected =
        render_expected([](size_t x, size_t y) { return int((x * 3 + y) & 3); });
    for (size_t i = 0; i < expected.size(); ++i) {
        if (cart.ram()[Cartridge::kCameraOffset + i] != expected[i]) {
            CHECK_EQ(int(cart.ram()[Cartridge::kCameraOffset + i]), int(expected[i]));
            break;
        }
    }
    CHECK(std::equal(expected.begin(), expected.end(),
                     cart.ram().begin() + Cartridge::kCameraOffset));
    // RAM bank 1 is untouched (capture only writes bank 0).
    cart.write_control(0x4000, 0x01);
    CHECK_EQ(int(cart.read_ram(0xA010)), 0x00);

    // Default capture timing without N bit: 32446 + 512 cycles; default mock
    // image is used when no callback is set.
    Cartridge plain;
    CHECK_MSG(plain.load(rom, &error), error);
    plain.write_control(0x4000, 0x10);
    plain.write_ram(0xA001, 0x00);  // N=0
    plain.write_ram(0xA000, 0x01);
    CHECK_EQ(plain.camera_capture_total(), 32446u + 512u);
    for (int i = 0; i < 32958; ++i) plain.tick();
    CHECK(!plain.camera_capture_active());
    // Default mock is deterministic (some tile data is non-zero).
    bool any = false;
    for (size_t i = 0; i < Cartridge::kCameraBytes; ++i) {
        if (plain.ram()[Cartridge::kCameraOffset + i] != 0) any = true;
    }
    CHECK(any);
}

// ---------------------------------------------------------------------------
// System tests with the new test ROMs
// ---------------------------------------------------------------------------

GB_TEST(system_huc1_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/huc1_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (huc1_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.cartridge().set_huc1_ir_light(true);
    run_until_marker_or_serial(gb, "HUC1OK");
    CHECK_MSG(serial_contains(gb, "HUC1OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK(gb.mapper() == Mapper::HuC1);
    CHECK(gb.cartridge().huc1_ir_led());
    CHECK(!gb.cartridge().huc1_ir_mode());
    CHECK_EQ(int(gb.read(0xA000)), 0x11);
}

GB_TEST(system_huc3_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/huc3_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (huc3_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    uint32_t fake_now = 1700000000u;
    gb.cartridge().set_time_source([&fake_now]() { return fake_now; });
    CHECK_MSG(gb.load_rom(rom, &error), error);
    fake_now += 86400u + 123u * 60u;
    gb.cartridge().set_huc3_ir_light(true);
    run_until_marker_or_serial(gb, "HUC3OK");
    CHECK_MSG(serial_contains(gb, "HUC3OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK(gb.mapper() == Mapper::HuC3);
    CHECK(gb.cartridge().huc3_ir_mode());
    CHECK(gb.cartridge().huc3_ir_led());
    CHECK_EQ(int(gb.read(0xA000)), 0x91);
    CHECK_EQ(int(gb.cartridge().huc3_register(0)), 0x0D);
    CHECK_EQ(int(gb.cartridge().huc3_register(3)), 2);
}

GB_TEST(system_mmm01_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mmm01_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mmm01_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::MMM01);
    CHECK_EQ(gb.cartridge().header_offset(), size_t(512 * 1024 - 0x8000));
    CHECK(!gb.cartridge().mmm01_mapped());
    run_until_marker_or_serial(gb, "MMM01OK");
    CHECK_MSG(serial_contains(gb, "MMM01OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK(gb.cartridge().mmm01_mapped());
    CHECK_EQ(int(gb.cartridge().rom_bank_low()), 0);
    CHECK_EQ(int(gb.cartridge().rom_bank_high()), 1);
}

GB_TEST(system_tama5_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/tama5_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (tama5_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    uint32_t fake_now = 946684800u + 86400u + 3u * 3600u + 4u * 60u + 5u;
    gb.cartridge().set_time_source([&fake_now]() { return fake_now; });
    CHECK_MSG(gb.load_rom(rom, &error), error);
    run_until_marker_or_serial(gb, "TAMA5OK", 20);
    CHECK_MSG(serial_contains(gb, "TAMA5OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_EQ(gb.cartridge().tama5_rejections(), 2u);
    CHECK_EQ(int(gb.cartridge().tama5_last_rejected()), 0x43);
    CHECK_EQ(int(gb.cartridge().tama5_rtc_nibble(0, 2)), 5);
    CHECK_EQ(int(gb.cartridge().tama5_rtc_nibble(0, 3)), 2);
}

GB_TEST(system_mbc7_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc7_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc7_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    int accel_calls = 0;
    gb.cartridge().set_accelerometer_callback([&](uint16_t& x, uint16_t& y) {
        x = 0x1234;
        y = 0xABCD;
        ++accel_calls;
    });
    std::vector<int> rumble_events;
    gb.set_rumble_callback([&](bool active) { rumble_events.push_back(active ? 1 : 0); });
    run_until_marker_or_serial(gb, "MBC7OK", 10);
    CHECK_MSG(serial_contains(gb, "MBC7OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_EQ(int(gb.read(0xC000)), 0x34);
    CHECK_EQ(int(gb.read(0xC001)), 0x12);
    CHECK_EQ(int(gb.read(0xC002)), 0xCD);
    CHECK_EQ(int(gb.read(0xC003)), 0xAB);
    CHECK_EQ(int(gb.read(0xC004)), 0xCA);
    CHECK_EQ(int(gb.read(0xC005)), 0xFE);
    CHECK_EQ(accel_calls, 1);
    CHECK_EQ(int(gb.cartridge().mbc7_accel_x()), 0x1234);
    CHECK_EQ(int(gb.cartridge().mbc7_accel_y()), 0xABCD);
    CHECK(gb.cartridge().mbc7_latched());
    CHECK_EQ(rumble_events.size(), 2u);
    if (rumble_events.size() == 2) {
        CHECK_EQ(rumble_events[0], 1);
        CHECK_EQ(rumble_events[1], 0);
    }
    CHECK(!gb.rumble_active());
    CHECK(gb.cartridge().mbc7_eeprom_ewen());
    CHECK_EQ(int(gb.cartridge().eeprom_byte(10)), 0xFE);
    CHECK_EQ(int(gb.cartridge().eeprom_byte(11)), 0xCA);
}

GB_TEST(system_camera_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/camera_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (camera_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::Camera);
    gb.cartridge().set_camera_image_callback([](uint8_t* pixels) {
        for (size_t y = 0; y < 112; ++y) {
            for (size_t x = 0; x < 128; ++x) {
                pixels[y * 128 + x] = uint8_t(((x * 3 + y) & 3));
            }
        }
    });
    run_until_marker_or_serial(gb, "CAMERAOK", 12);
    CHECK_MSG(serial_contains(gb, "CAMERAOK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK(!gb.cartridge().camera_capture_active());
    CHECK_EQ(gb.cartridge().camera_capture_total(), 32446u);
    CHECK_EQ(gb.cartridge().camera_rejections(), 0u);
    const std::vector<uint8_t> expected =
        render_expected([](size_t x, size_t y) { return int((x * 3 + y) & 3); });
    CHECK_EQ(int(gb.read(0xC000)), int(expected[0]));
    CHECK_EQ(int(gb.read(0xC001)), int(expected[1]));
    CHECK_EQ(int(gb.read(0xC002)), int(expected[Cartridge::kCameraBytes - 1]));
    CHECK_EQ(int(gb.cartridge().ram()[Cartridge::kCameraOffset]), int(expected[0]));
    CHECK_EQ(int(gb.cartridge().ram()[Cartridge::kCameraOffset + 1]), int(expected[1]));
    CHECK_EQ(int(gb.cartridge().ram()[Cartridge::kCameraOffset +
                                      Cartridge::kCameraBytes - 1]),
             int(expected[Cartridge::kCameraBytes - 1]));
}

// ---------------------------------------------------------------------------
// C API round-9 surface
// ---------------------------------------------------------------------------

namespace {

struct TimeState {
    uint32_t now;
};

uint32_t time_cb(void* user) { return static_cast<TimeState*>(user)->now; }
struct AccelState {
    uint16_t x;
    uint16_t y;
    int calls;
};
void accel_cb(void* user, uint16_t* x, uint16_t* y) {
    AccelState* s = static_cast<AccelState*>(user);
    *x = s->x;
    *y = s->y;
    ++s->calls;
}
struct RumbleLog {
    int events[8];
    int count;
};
void rumble_cb(void* user, int active) {
    RumbleLog* l = static_cast<RumbleLog*>(user);
    if (l->count < 8) l->events[l->count++] = active;
}
void camera_cb(void* user, uint8_t* pixels, int width, int height) {
    int* calls = static_cast<int*>(user);
    ++(*calls);
    for (int y = 0; y < height; ++y) {
        for (int x = 0; x < width; ++x) pixels[y * width + x] = uint8_t(((x + 2 * y) & 3));
    }
}
void run_core_until_marker(GbCore* core, uint8_t marker, int max_frames) {
    for (int i = 0; i < max_frames && gb_bus_read(core, 0xC010) != marker; ++i) {
        gb_run_frame_raw(core);
    }
}

}  // namespace

GB_TEST(system_adapter_round9_api) {
    // ---- HuC1 ----
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/huc1_test.gb");
        CHECK(!rom.empty());
        if (!rom.empty()) {
            GbCore* core = gb_create();
            CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
            gb_set_huc1_ir_light(core, 1);
            CHECK_EQ(gb_huc1_ir_light(core), 1);
            run_core_until_marker(core, 0x5A, 12);
            CHECK_EQ(int(gb_bus_read(core, 0xC010)), 0x5A);
            CHECK_EQ(gb_huc1_ir_mode(core), 0);
            CHECK_EQ(gb_huc1_ir_led(core), 1);
            CHECK_EQ(gb_huc1_ir_light(core), 1);
            const uint32_t* d = gb_debug_u32(core);
            CHECK_EQ(d[5], 7u);
            CHECK((d[10] & (1u << 1)) != 0);
            CHECK((d[10] & (1u << 2)) != 0);
            const size_t size = gb_save_state(core, nullptr, 0);
            std::vector<uint8_t> blob(size);
            gb_save_state(core, blob.data(), blob.size());
            CHECK_EQ(int(blob[4]), 5);
            std::vector<uint8_t> old = blob;
            old[4] = 4;  // v5 layout relabelled as v4 -> checksum mismatch
            CHECK_EQ(gb_load_state(core, old.data(), old.size()), 0);
            CHECK(std::string(gb_last_error(core)).find("checksum mismatch") != std::string::npos);
            CHECK_EQ(gb_load_state(core, blob.data(), blob.size()), 1);
            gb_destroy(core);
        }
    }

    // ---- HuC3 with injected host clock ----
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/huc3_test.gb");
        CHECK(!rom.empty());
        if (!rom.empty()) {
            GbCore* core = gb_create();
            TimeState ts{1700000000u};
            gb_set_time_source(core, &ts, time_cb);
            CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
            ts.now += 86400u + 123u * 60u;
            gb_set_huc3_ir_light(core, 1);
            run_core_until_marker(core, 0x5A, 20);
            CHECK_EQ(int(gb_bus_read(core, 0xC010)), 0x5A);
            CHECK_EQ(gb_huc3_ir_mode(core), 1);
            CHECK_EQ(gb_huc3_ir_led(core), 1);
            CHECK_EQ(gb_huc3_ir_light(core), 1);
            CHECK_EQ(gb_huc3_rtc_minutes(core), 45u);
            CHECK_EQ(gb_huc3_rtc_days(core), 2u);
            CHECK_EQ(gb_huc3_register(core, 0), 0x0D);
            CHECK_EQ(gb_huc3_register(core, 3), 2);
            CHECK_EQ(gb_huc3_register(core, 256), -1);
            const uint32_t* d = gb_debug_u32(core);
            CHECK_EQ(d[5], 8u);
            CHECK((d[10] & (1u << 3)) != 0);
            CHECK((d[10] & (1u << 4)) != 0);
            CHECK((d[10] & (1u << 5)) != 0);
            gb_destroy(core);
        }
    }

    // ---- MMM01 ----
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/mmm01_test.gb");
        CHECK(!rom.empty());
        if (!rom.empty()) {
            GbCore* core = gb_create();
            CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
            CHECK_EQ(gb_mmm01_mapped(core), 0);
            CHECK_EQ(gb_mmm01_header_offset(core), int(512 * 1024 - 0x8000));
            run_core_until_marker(core, 0x5A, 12);
            CHECK_EQ(int(gb_bus_read(core, 0xC010)), 0x5A);
            CHECK_EQ(gb_mmm01_mapped(core), 1);
            const uint32_t* d = gb_debug_u32(core);
            CHECK_EQ(d[5], 9u);
            CHECK((d[10] & (1u << 6)) != 0);
            gb_destroy(core);
        }
    }

    // ---- TAMA5 ----
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/tama5_test.gb");
        CHECK(!rom.empty());
        if (!rom.empty()) {
            GbCore* core = gb_create();
            TimeState ts{946684800u + 86400u + 3u * 3600u + 4u * 60u + 5u};
            gb_set_time_source(core, &ts, time_cb);
            CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
            run_core_until_marker(core, 0x5A, 25);
            CHECK_EQ(int(gb_bus_read(core, 0xC010)), 0x5A);
            CHECK_EQ(gb_tama5_rejections(core), 2u);
            CHECK_EQ(gb_tama5_last_rejected(core), 0x43);
            CHECK_EQ(gb_tama5_rtc_nibble(core, 0, 2), 5);
            CHECK_EQ(gb_tama5_rtc_nibble(core, 0, 3), 2);
            CHECK_EQ(gb_tama5_rtc_nibble(core, 4, 0), -1);
            CHECK_EQ(gb_debug_u32(core)[5], 10u);
            gb_destroy(core);
        }
    }

    // ---- Game Boy Camera ----
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/camera_test.gb");
        CHECK(!rom.empty());
        if (!rom.empty()) {
            GbCore* core = gb_create();
            CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
            int camera_calls = 0;
            gb_set_camera_image_callback(core, &camera_calls, camera_cb);
            run_core_until_marker(core, 0x5A, 14);
            CHECK_EQ(int(gb_bus_read(core, 0xC010)), 0x5A);
            CHECK_EQ(camera_calls, 1);
            CHECK_EQ(gb_camera_active(core), 0);
            CHECK_EQ(gb_camera_total(core), 32446u);
            CHECK_EQ(gb_camera_rejections(core), 0u);
            CHECK_EQ(gb_camera_last_rejected(core), 0);
            const std::vector<uint8_t> expected =
                render_expected([](size_t x, size_t y) { return int((x + 2 * y) & 3); });
            CHECK_EQ(int(gb_bus_read(core, 0xC000)), int(expected[0]));
            CHECK_EQ(int(gb_bus_read(core, 0xC001)), int(expected[1]));
            CHECK_EQ(int(gb_bus_read(core, 0xC002)), int(expected[Cartridge::kCameraBytes - 1]));
            const uint32_t* d = gb_debug_u32(core);
            CHECK_EQ(d[5], 11u);
            CHECK((d[10] & (1u << 9)) == 0);   // RAM bank selected after capture
            CHECK((d[10] & (1u << 10)) == 0);  // capture complete
            gb_destroy(core);
        }
    }

    // ---- MBC7 accelerometer, EEPROM and rumble via C API ----
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc7_test.gb");
        CHECK(!rom.empty());
        if (!rom.empty()) {
            GbCore* core = gb_create();
            CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
            AccelState accel{0x1234, 0xABCD, 0};
            gb_set_accelerometer_callback(core, &accel, accel_cb);
            RumbleLog log = {{0}, 0};
            gb_set_rumble_callback(core, &log, rumble_cb);
            run_core_until_marker(core, 0x5A, 10);
            CHECK_EQ(int(gb_bus_read(core, 0xC010)), 0x5A);
            CHECK_EQ(accel.calls, 1);
            CHECK_EQ(gb_mbc7_accel_x(core), 0x1234);
            CHECK_EQ(gb_mbc7_accel_y(core), 0xABCD);
            CHECK_EQ(gb_mbc7_latched(core), 1);
            CHECK_EQ(gb_mbc7_eeprom_size(core), 256);
            CHECK_EQ(gb_mbc7_eeprom_byte(core, 10), 0xFE);
            CHECK_EQ(gb_mbc7_eeprom_byte(core, 11), 0xCA);
            CHECK_EQ(gb_mbc7_eeprom_byte(core, 256), -1);
            CHECK_EQ(gb_mbc7_eeprom_ewen(core), 1);
            CHECK_EQ(gb_rumble_active(core), 0);
            CHECK_EQ(log.count, 2);
            if (log.count == 2) {
                CHECK_EQ(log.events[0], 1);
                CHECK_EQ(log.events[1], 0);
            }
            const uint32_t* d = gb_debug_u32(core);
            CHECK_EQ(d[5], 6u);
            CHECK((d[9] & (1u << 9)) != 0);
            CHECK((d[10] & (1u << 7)) != 0);
            CHECK((d[10] & (1u << 8)) == 0);
            CHECK((d[10] & (1u << 11)) != 0);
            CHECK_EQ(d[11], 0x1234u | (0xABCDu << 16));
            // Host setter is used as the default when no callback is present.
            gb_set_accelerometer_callback(core, nullptr, nullptr);
            gb_set_mbc7_accel(core, 0x2222, 0x3333);
            gb_bus_write(core, 0xA000, 0x55);
            gb_bus_write(core, 0xA010, 0xAA);
            CHECK_EQ(gb_mbc7_accel_x(core), 0x2222);
            CHECK_EQ(gb_mbc7_accel_y(core), 0x3333);
            CHECK_EQ(gb_debug_u32(core)[11], 0x2222u | (0x3333u << 16));
            gb_destroy(core);
        }
    }
}
