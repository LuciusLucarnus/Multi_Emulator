// Round 17: bank-qualified MBC6 flash commands, MMM01 mode/mask semantics,
// MBC7 edge cases, and the default link-cable delay between two cores.
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/cartridge.hpp"
#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/serial.hpp"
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

void run_until_text_or_frames(GameBoy& gb, const std::string& text, int frames) {
    int guard = 0;
    while (guard++ < frames && !serial_contains(gb, text)) gb.run_frame();
}

}  // namespace

GB_TEST(round17_updated_and_new_mapper_roms) {
    struct Case {
        const char* file;
        const char* text;
    };
    const Case cases[] = {
        {"mbc6_test.gb", "MBC6OK"},
        {"mbc7_edge_test.gb", "MBC7EOK"},
        {"mmm01_test.gb", "MMM01OK"},
        {"mmm01_lock_test.gb", "MMM01LK"},
    };
    for (const Case& c : cases) {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/" + c.file);
        CHECK_MSG(!rom.empty(), std::string("missing test ROM ") + c.file);
        if (rom.empty()) continue;
        GameBoy gb;
        std::string error;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        run_until_text_or_frames(gb, c.text, 30);
        CHECK_MSG(serial_contains(gb, c.text),
                  std::string(c.file) + " printed " + serial_string(gb));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    }
}

GB_TEST(round17_mbc6_bank_qualified_unlock_via_cpu) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc6_test.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    // Let the ROM complete so flash writes are enabled and sector 0 is erased.
    run_until_text_or_frames(gb, "MBC6OK", 30);
    CHECK(serial_contains(gb, "MBC6OK"));

    // Set up window A = flash bank 0x10 (offset 0x20000) and enable flash.
    gb.write(0x0C00, 0x01);
    gb.write(0x2000, 0x10);
    gb.write(0x2800, 0x08);
    // Wrong bank for 0xAA: right window offset, flash offset 0x21555.
    gb.write(0x5555, 0xAA);
    gb.write(0x2000, 0x01);
    gb.write(0x4AAA, 0x55);
    gb.write(0x2000, 0x02);
    gb.write(0x5555, 0x90);
    CHECK_EQ(int(gb.cartridge().mbc6_flash_mode()), Cartridge::kMbc6ModeArray);

    // Correct bank-qualified unlock enters ID mode.
    gb.write(0x2000, 0x02);
    gb.write(0x5555, 0xAA);
    gb.write(0x2000, 0x01);
    gb.write(0x4AAA, 0x55);
    gb.write(0x2000, 0x02);
    gb.write(0x5555, 0x90);
    CHECK_EQ(int(gb.cartridge().mbc6_flash_mode()), Cartridge::kMbc6ModeId);
    CHECK_EQ(int(gb.read(0x4000)), 0xC2);  // bank 2 offset 0: ID low byte
    CHECK_EQ(int(gb.read(0x4001)), 0x81);
    gb.write(0x4000, 0xF0);
    CHECK_EQ(int(gb.cartridge().mbc6_flash_mode()), Cartridge::kMbc6ModeArray);
}

GB_TEST(round17_mbc7_gate_rumble_latch_and_edge_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc7_edge_test.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    run_until_text_or_frames(gb, "MBC7EOK", 30);
    CHECK_MSG(serial_contains(gb, "MBC7EOK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);

    Cartridge cart;
    CHECK_MSG(cart.load(rom, &error), error);
    int latch_calls = 0;
    cart.set_accelerometer_callback([&](uint16_t& x, uint16_t& y) {
        ++latch_calls;
        x = 0x1234;
        y = 0xABCD;
    });
    int rumble_events = 0;
    bool last_rumble = false;
    cart.set_rumble_callback([&](bool active) {
        ++rumble_events;
        last_rumble = active;
    });
    // Closed gates hide the register window.
    cart.write_ram(0xA010, 0xAA);
    CHECK_EQ(int(cart.read_ram(0xA020)), 0xFF);
    cart.write_control(0x0000, 0x0A);
    cart.write_control(0x4000, 0x48);  // enable2 + rumble bit 3
    CHECK(cart.rumble_active());
    CHECK(last_rumble);
    CHECK_EQ(rumble_events, 1);
    cart.write_ram(0xA000, 0x55);
    cart.write_ram(0xA010, 0xAA);
    CHECK_EQ(latch_calls, 1);
    CHECK_EQ(int(cart.read_ram(0xA020)), 0x34);
    CHECK_EQ(int(cart.read_ram(0xA030)), 0x12);
    CHECK_EQ(int(cart.read_ram(0xA040)), 0xCD);
    CHECK_EQ(int(cart.read_ram(0xA050)), 0xAB);
    // Latch stays held until a clear write.
    cart.write_ram(0xA010, 0xAA);
    CHECK_EQ(latch_calls, 1);
    cart.write_ram(0xA000, 0x55);
    cart.write_ram(0xA010, 0xAA);
    CHECK_EQ(latch_calls, 2);
    cart.write_control(0x4000, 0x40);
    CHECK(!cart.rumble_active());
    CHECK(!last_rumble);
    CHECK_EQ(rumble_events, 2);
    cart.write_control(0x4000, 0x41);  // wrong enable2 value closes the window
    CHECK_EQ(int(cart.read_ram(0xA020)), 0xFF);
    cart.write_control(0x4000, 0x40);
    CHECK_EQ(int(cart.read_ram(0xA030)), 0x12);
    cart.write_control(0x0000, 0x00);  // closing gate 1 also closes gate 2
    CHECK_EQ(int(cart.read_ram(0xA020)), 0xFF);
}

GB_TEST(round17_link_default_cable_delay_between_two_cores) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/apu_test.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    std::string error;

    GameBoy master, slave;
    CHECK_MSG(master.load_rom(rom, &error), error);
    CHECK_MSG(slave.load_rom(rom, &error), error);
    master.write(0xFF0F, 0x00);
    slave.write(0xFF0F, 0x00);
    master.connect_serial(slave);
    CHECK_EQ(master.serial_cable_delay(), Serial::kDefaultLinkDelay);
    CHECK_EQ(slave.serial_cable_delay(), Serial::kDefaultLinkDelay);
    CHECK_EQ(Serial::kDefaultLinkDelay, 8);

    master.write(0xFF01, 0x96);
    slave.write(0xFF01, 0x3A);
    slave.write(0xFF02, 0x80);  // external clock
    master.write(0xFF02, 0x81); // internal clock, 8192 Hz
    for (int i = 0; i < 1024; ++i) {
        master.tick();
        slave.tick();
    }
    // The master completes at 4096 T; the last clock edge is still in flight.
    CHECK(!master.serial().transferring());
    CHECK(slave.serial().transferring());
    CHECK_EQ(int(master.read(0xFF01)), 0x3A);
    CHECK_EQ(master.serial_log().size(), size_t(1));
    CHECK_EQ(slave.serial_log().size(), size_t(0));
    // 8 T-cycles of delay = two GameBoy ticks (4 T each): one more slave
    // tick delivers the delayed last edge and completes the transfer.
    master.tick();
    slave.tick();
    CHECK(!slave.serial().transferring());
    CHECK_EQ(int(slave.read(0xFF01)), 0x96);
    CHECK_EQ(slave.serial_log().size(), size_t(1));
    CHECK_EQ(int(slave.serial_log()[0]), 0x3A);
    CHECK_EQ(master.read(0xFF0F) & 0x08, 0x08);
    CHECK_EQ(slave.read(0xFF0F) & 0x08, 0x08);

    // An explicit delay (here 0) overrides the default for that machine.
    master.disconnect_serial();
    GameBoy m2, s2;
    CHECK_MSG(m2.load_rom(rom, &error), error);
    CHECK_MSG(s2.load_rom(rom, &error), error);
    m2.set_serial_cable_delay(0);
    s2.set_serial_cable_delay(0);
    m2.connect_serial(s2);
    CHECK_EQ(m2.serial_cable_delay(), 0);
    CHECK_EQ(s2.serial_cable_delay(), 0);
    m2.write(0xFF0F, 0x00);
    s2.write(0xFF0F, 0x00);
    m2.write(0xFF01, 0x12);
    s2.write(0xFF01, 0x34);
    s2.write(0xFF02, 0x80);
    m2.write(0xFF02, 0x81);
    for (int i = 0; i < 1024; ++i) {
        m2.tick();
        s2.tick();
    }
    CHECK(!m2.serial().transferring());
    CHECK(!s2.serial().transferring());
    CHECK_EQ(int(m2.read(0xFF01)), 0x34);
    CHECK_EQ(int(s2.read(0xFF01)), 0x12);
}
