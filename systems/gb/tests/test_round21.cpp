// Round 21: APU sweep/envelope/wave-RAM/NR52 and mid-tone save-states,
// MBC1 multicart + bank limits, MBC2/MBC5/HuC1 details with real bank
// switches, window line counter/STAT blocking/OAM DMA/LCD off, CGB palette
// auto-increment/VRAM bank 1 and HDMA colliding with the STOP speed switch.
#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/apu.hpp"
#include "polycore/gb/cartridge.hpp"
#include "polycore/gb/gameboy.hpp"
#include "test_bus.hpp"
#include "test_framework.hpp"

using namespace polycore::gb;

namespace {

// DMG palette default colors (0xAARRGGBB)
constexpr uint32_t kCol0 = 0xFF9BBC0Fu;
constexpr uint32_t kCol1 = 0xFF8BAC0Fu;
constexpr uint32_t kCol2 = 0xFF306230u;
constexpr uint32_t kCol3 = 0xFF0F380Fu;
constexpr uint32_t kWhite = 0xFFFFFFFFu;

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

bool wait_serial(GameBoy& gb, const std::string& marker, int max_frames = 30) {
    for (int i = 0; i < max_frames; ++i) {
        if (serial_string(gb).find(marker) != std::string::npos) return true;
        if (gb.cpu().locked) break;
        gb.run_frame();
    }
    return serial_string(gb).find(marker) != std::string::npos;
}

void power_ap(APU& apu) {
    apu.write(0x26, 0x80);
    apu.write(0x24, 0x77);
    apu.write(0x25, 0xFF);
}

void fill_wave(APU& apu, uint8_t first) {
    for (int i = 0; i < 16; ++i) apu.write(uint8_t(0x30 + i), uint8_t(first + i));
}

uint32_t cgb_color(uint16_t color) {
    const uint32_t r = color & 0x1F;
    const uint32_t g = (color >> 5) & 0x1F;
    const uint32_t b = (color >> 10) & 0x1F;
    const uint32_t r8 = (r << 3) | (r >> 2);
    const uint32_t g8 = (g << 3) | (g >> 2);
    const uint32_t b8 = (b << 3) | (b >> 2);
    return 0xFF000000u | (r8 << 16) | (g8 << 8) | b8;
}

std::vector<uint8_t> make_cart_rom(size_t size, uint8_t cart_type, uint8_t ram_code,
                                   uint8_t rom_code, const std::string& title) {
    std::vector<uint8_t> rom(size, 0xFF);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    for (int i = 0; i < 16; ++i) rom[0x134 + i] = 0;
    for (size_t i = 0; i < title.size() && i < 15; ++i) {
        rom[0x134 + i] = uint8_t(title[i]);
    }
    rom[0x147] = cart_type;
    rom[0x148] = rom_code;
    rom[0x149] = ram_code;
    uint8_t sum = 0;
    for (uint16_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
    rom[0x14D] = sum;
    return rom;
}

void mark_banks16(std::vector<uint8_t>& rom, size_t banks) {
    for (size_t b = 0; b < banks; ++b) {
        const size_t off = b * 0x4000 + 0x1000;
        rom[off] = uint8_t(b & 0xFF);
        rom[off + 1] = uint8_t((b >> 8) & 0xFF);
    }
}

uint16_t low_bank_marker(const Cartridge& cart) {
    return uint16_t(uint16_t(cart.read(0x1000)) | (uint16_t(cart.read(0x1001)) << 8));
}

uint16_t high_bank_marker(const Cartridge& cart) {
    return uint16_t(uint16_t(cart.read(0x5000)) | (uint16_t(cart.read(0x5001)) << 8));
}

struct Ppu21 {
    TestIrqSink irq;
    PPU ppu{&irq};

    explicit Ppu21(bool cgb = false) {
        // Start from the power-on state (LCD off) so later LCD-on runs do not
        // inherit a DMG mid-frame shutdown glitch frame.
        ppu.reset(cgb, false, false);
        irq.clear();
    }

    void lcd_off() { ppu.write_reg(0x40, 0x00); }

    void fill_tile(uint16_t offset, uint8_t lo, uint8_t hi) {
        for (int row = 0; row < 8; ++row) {
            ppu.write_vram_bank(0, uint16_t(offset + row * 2), lo);
            ppu.write_vram_bank(0, uint16_t(offset + row * 2 + 1), hi);
        }
    }

    void write_bg_palette(uint8_t palette, const std::vector<uint8_t>& bytes) {
        ppu.write_reg(0x68, uint8_t(0x80 | ((palette * 8) & 0x3F)));
        for (uint8_t b : bytes) ppu.write_reg(0x69, b);
    }
};

std::vector<uint8_t> idle_cgb_rom() {
    std::vector<uint8_t> rom(32768, 0xFF);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x00;
    rom[0x103] = 0x01;
    const char title[] = "ROUND21IDLE";
    for (size_t i = 0; i < sizeof(title) - 1; ++i) rom[0x134 + i] = uint8_t(title[i]);
    rom[0x143] = 0x80;
    rom[0x147] = 0x00;
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    return rom;
}

std::vector<uint8_t> idle_dmg_rom() {
    std::vector<uint8_t> rom(32768, 0xFF);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x00;
    rom[0x103] = 0x01;
    const char title[] = "ROUND21DMG";
    for (size_t i = 0; i < sizeof(title) - 1; ++i) rom[0x134 + i] = uint8_t(title[i]);
    rom[0x147] = 0x00;
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    return rom;
}

void advance_to_mode0(GameBoy& gb, int line) {
    for (int guard = 0; guard < 5000; ++guard) {
        if (gb.ppu().line() == line && gb.ppu().mode() == 0) return;
        gb.tick();
    }
    CHECK_MSG(false, "PPU never reached the requested HBlank");
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. APU: sweep overflow, envelope timing, CH1/CH2 clocking
// ---------------------------------------------------------------------------

GB_TEST(round21_apu_sweep_overflow_and_envelope_rate) {
    // CH1: 0x200 trigger -> 0x300; sweep clock 1 -> 0x480; clock 2 overflow.
    APU a;
    power_ap(a);
    a.write(0x10, 0x11);
    a.write(0x11, 0x80);
    a.write(0x12, 0xF0);
    a.write(0x13, 0x00);
    a.write(0x14, 0x82);
    CHECK(a.channel_enabled(0));
    CHECK_EQ(int(a.read(0x14) & 0x07), 0x03);
    int sweep_clocks = 0;
    int steps = 0;
    while (a.channel_enabled(0) && steps < 64) {
        const int step = a.frame_step();
        a.clock_frame_sequencer();
        if (step == 2 || step == 6) ++sweep_clocks;
        ++steps;
    }
    CHECK_EQ(sweep_clocks, 2);
    CHECK(!a.channel_enabled(0));
    CHECK_EQ(int(a.read(0x26) & 0x01), 0x00);
    // The second sweep clock commits 0x480 + 0x240 = 0x6C0 (NR14 low bits 6).
    CHECK_EQ(int(a.read(0x14) & 0x07), 0x06);
    // Once off the channel stays off through further sweep clocks.
    for (int i = 0; i < 32; ++i) {
        a.clock_frame_sequencer();
        CHECK(!a.channel_enabled(0));
        CHECK_EQ(int(a.read(0x26) & 0x01), 0x00);
    }

    // Trigger-time overflow disables the channel at once.
    APU b;
    power_ap(b);
    b.write(0x10, 0x11);
    b.write(0x11, 0x80);
    b.write(0x12, 0xF0);
    b.write(0x13, 0xFF);
    b.write(0x14, 0x87);  // 0x7FF + 0x3FF > 0x7FF
    CHECK(!b.channel_enabled(0));
    CHECK_EQ(int(b.read(0x26) & 0x01), 0x00);

    // CH2 decreasing envelope, period 2: one volume step every 16 sequencer
    // clocks (two envelope clocks at step 7).
    APU c;
    power_ap(c);
    c.write(0x16, 0x80);
    c.write(0x17, 0xF2);  // volume 15, decrease, period 2
    c.write(0x18, 0x00);
    c.write(0x19, 0x86);
    CHECK(c.channel_enabled(1));
    CHECK_EQ(int(c.channel_volume(1)), 15);
    for (int i = 0; i < 8; ++i) c.clock_frame_sequencer();
    CHECK_EQ(int(c.channel_volume(1)), 15);  // timer 2 -> 1
    for (int i = 0; i < 8; ++i) c.clock_frame_sequencer();
    CHECK_EQ(int(c.channel_volume(1)), 14);  // timer 1 -> 0, step 15 -> 14
    for (int i = 0; i < 16; ++i) c.clock_frame_sequencer();
    CHECK_EQ(int(c.channel_volume(1)), 13);
    CHECK(c.channel_enabled(1));

    // CH2 increasing envelope, period 1: one step every 8 sequencer clocks;
    // stops at 15 while the channel keeps playing.
    APU d;
    power_ap(d);
    d.write(0x16, 0x80);
    d.write(0x17, 0x09);  // volume 0, raise, period 1
    d.write(0x18, 0x00);
    d.write(0x19, 0x86);
    CHECK_EQ(int(d.channel_volume(1)), 0);
    for (int i = 0; i < 8; ++i) d.clock_frame_sequencer();
    CHECK_EQ(int(d.channel_volume(1)), 1);
    for (int i = 0; i < 8; ++i) d.clock_frame_sequencer();
    CHECK_EQ(int(d.channel_volume(1)), 2);
    for (int i = 0; i < 8 * 16; ++i) d.clock_frame_sequencer();
    CHECK_EQ(int(d.channel_volume(1)), 15);
    CHECK(d.channel_enabled(1));
    // The frame sequencer clocking does not lose the CH2 frequency (0x600).
    CHECK_EQ(int(d.read(0x19) & 0x07), 0x06);
}

// ---------------------------------------------------------------------------
// 2. APU: wave RAM access (DMG vs CGB) and NR52 power-off register reset
// ---------------------------------------------------------------------------

GB_TEST(round21_apu_wave_ram_access_and_nr52_power_off) {
    // DMG: while CH3 plays, reads return 0xFF outside the fetch window and
    // writes are ignored; inside the fetch window the current byte is visible.
    APU dmg;
    power_ap(dmg);
    fill_wave(dmg, 0x10);
    dmg.write(0x1A, 0x80);
    dmg.write(0x1C, 0x20);
    dmg.write(0x1D, 0x00);
    dmg.write(0x1E, 0x80);  // trigger freq 0
    CHECK(dmg.channel_enabled(2));
    CHECK_EQ(int(dmg.read(0x30)), 0xFF);
    CHECK_EQ(int(dmg.read(0x35)), 0xFF);
    dmg.write(0x35, 0xAA);  // ignored while active outside the window
    dmg.tick(1);
    CHECK_EQ(int(dmg.read(0x35)), 0xFF);
    dmg.write(0x1A, 0x00);  // DAC off: channel stops, wave RAM free
    CHECK(!dmg.channel_enabled(2));
    CHECK_EQ(int(dmg.read(0x30)), 0x10);
    CHECK_EQ(int(dmg.read(0x35)), 0x15);  // 0xAA was dropped

    // DMG fetch window at freq 0x7FE: read returns the current byte; a write
    // inside the window hits the currently fetched byte.
    dmg.write(0x1A, 0x80);
    dmg.write(0x1C, 0x20);
    dmg.write(0x1D, 0xFE);
    dmg.write(0x1E, 0x87);
    CHECK_EQ(int(dmg.read(0x30)), 0xFF);  // trigger alone: window still closed
    dmg.tick(4);                          // pos 1, window open (2 cycles)
    CHECK(dmg.wave_access_window());
    CHECK_EQ(int(dmg.read(0x30)), 0x10);  // byte 0 (pos 1 >> 1)
    CHECK_EQ(int(dmg.read(0x3F)), 0x10);  // any address maps to current byte
    dmg.write(0x3F, 0x99);                // redirected to wave_ram[pos >> 1]
    dmg.tick(1);
    CHECK_EQ(int(dmg.read(0x30)), 0xFF);  // window closed again
    dmg.write(0x1A, 0x00);
    CHECK_EQ(int(dmg.read(0x30)), 0x99);
    CHECK_EQ(int(dmg.read(0x31)), 0x11);

    // CGB: while CH3 plays every access sees the current byte and writes hit
    // it; stopping the channel re-enables normal wave RAM indexing.
    APU cgb;
    cgb.set_cgb(true);
    power_ap(cgb);
    fill_wave(cgb, 0x20);
    cgb.write(0x1A, 0x80);
    cgb.write(0x1C, 0x20);
    cgb.write(0x1D, 0x00);
    cgb.write(0x1E, 0x80);  // trigger freq 0, pos 0
    CHECK_EQ(int(cgb.read(0x30)), 0x20);
    CHECK_EQ(int(cgb.read(0x3F)), 0x20);
    cgb.write(0x3F, 0x77);  // redirected to byte 0
    CHECK_EQ(int(cgb.read(0x30)), 0x77);
    cgb.write(0x1A, 0x00);
    CHECK_EQ(int(cgb.read(0x31)), 0x21);

    // NR52 power off resets every register and keeps the wave RAM intact.
    APU p;
    power_ap(p);
    fill_wave(p, 0x10);
    p.write(0x10, 0x77);
    p.write(0x11, 0xC5);
    p.write(0x12, 0xF3);
    p.write(0x13, 0x55);
    p.write(0x14, 0x87);
    p.write(0x16, 0x80);
    p.write(0x17, 0xF1);
    p.write(0x19, 0x86);
    p.write(0x1A, 0x80);
    p.write(0x1B, 0x33);
    p.write(0x1C, 0x40);
    p.write(0x1E, 0x86);
    p.write(0x20, 0x12);
    p.write(0x21, 0xF0);
    p.write(0x22, 0x50);
    p.write(0x24, 0x55);
    p.write(0x25, 0xAA);
    CHECK(p.channel_enabled(0));
    CHECK(p.channel_enabled(1));
    CHECK(p.channel_enabled(2));
    p.write(0x26, 0x00);
    CHECK(!p.powered());
    CHECK(!p.channel_enabled(0));
    CHECK(!p.channel_enabled(1));
    CHECK(!p.channel_enabled(2));
    CHECK_EQ(int(p.read(0x26)), 0x70);
    CHECK_EQ(int(p.read(0x10)), 0x80);
    CHECK_EQ(int(p.read(0x11)), 0x3F);
    CHECK_EQ(int(p.read(0x12)), 0x00);
    CHECK_EQ(int(p.read(0x16)), 0x3F);
    CHECK_EQ(int(p.read(0x17)), 0x00);
    CHECK_EQ(int(p.read(0x1A)), 0x7F);
    CHECK_EQ(int(p.read(0x1B)), 0xFF);
    CHECK_EQ(int(p.read(0x1C)), 0x9F);
    CHECK_EQ(int(p.read(0x24)), 0x00);
    CHECK_EQ(int(p.read(0x25)), 0x00);
    // Wave RAM survives the power-off.
    for (int i = 0; i < 16; ++i) {
        CHECK_EQ(int(p.read(uint8_t(0x30 + i))), 0x10 + i);
    }
    // Register writes while powered off are ignored.
    p.write(0x11, 0x80);
    p.write(0x24, 0x77);
    CHECK_EQ(int(p.read(0x11)), 0x3F);
    CHECK_EQ(int(p.read(0x24)), 0x00);
    CHECK_EQ(int(p.read(0x30)), 0x10);
    // Power back on: register state stays reset; channels are off.
    p.write(0x26, 0x80);
    CHECK(p.powered());
    CHECK_EQ(int(p.read(0x26)), 0xF0);
    CHECK_EQ(int(p.read(0x11)), 0x3F);
    CHECK_EQ(int(p.read(0x24)), 0x00);
    CHECK(!p.channel_enabled(0));
    CHECK(!p.channel_enabled(1));
    CHECK(!p.channel_enabled(2));
}

// ---------------------------------------------------------------------------
// 3. APU test ROM + save-state mid-tone
// ---------------------------------------------------------------------------

GB_TEST(round21_apu_save_state_mid_tone_and_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/apu_round21_test.gb");
    CHECK_MSG(!rom.empty(), "missing test ROM apu_round21_test.gb");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK_MSG(wait_serial(gb, "APU21OK", 30), "apu_round21_test.gb printed " + serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    // ROM leaves CH2 and CH3 playing while CH1 (swept off) stays disabled.
    CHECK(gb.apu().powered());
    CHECK(gb.apu().channel_enabled(1));
    CHECK(gb.apu().channel_enabled(2));
    CHECK(!gb.apu().channel_enabled(0));

    // Let the tone evolve mid-note (envelope and wave position change).
    gb.clear_audio_samples();
    gb.run_frame();
    CHECK(gb.apu().channel_enabled(1));
    CHECK(gb.apu().channel_enabled(2));
    const int vol_before_save = int(gb.apu().channel_volume(1));
    CHECK(vol_before_save > 0 && vol_before_save <= 15);
    const int wave_pos_before_save = int(gb.apu().wave_position());

    const std::vector<uint8_t> state = gb.save_state();
    CHECK_EQ(int(state[4]), 5);

    GameBoy fresh;
    CHECK_MSG(fresh.load_rom(rom, &error), error);
    CHECK_MSG(fresh.load_state(state, &error), error);
    CHECK(fresh.save_state() == state);
    CHECK(fresh.apu().channel_enabled(1));
    CHECK(fresh.apu().channel_enabled(2));
    CHECK_EQ(int(fresh.apu().channel_volume(1)), vol_before_save);
    CHECK_EQ(int(fresh.apu().wave_position()), wave_pos_before_save);

    // Both machines continue sample-identically from the mid-tone state.
    gb.clear_audio_samples();
    fresh.clear_audio_samples();
    for (int i = 0; i < 4000; ++i) {
        gb.tick();
        fresh.tick();
    }
    CHECK(!gb.audio_samples().empty());
    CHECK(gb.audio_samples() == fresh.audio_samples());
    CHECK(gb.save_state() == fresh.save_state());
    bool any_audio = false;
    for (int16_t s : gb.audio_samples()) {
        if (s != 0) any_audio = true;
    }
    CHECK(any_audio);
    // The tone is still running after the restore.
    CHECK(gb.apu().channel_enabled(1));
    CHECK(gb.apu().channel_enabled(2));
}

// ---------------------------------------------------------------------------
// 4. MBC1 multicart + bank register limits
// ---------------------------------------------------------------------------

GB_TEST(round21_cart_mbc1_multicart_bank_limits) {
    Cartridge cart;
    std::string err;

    auto check_mapping = [&](uint8_t mode, uint8_t bank2, uint8_t bank1,
                             uint16_t expect_low, uint16_t expect_high) {
        cart.write_control(0x6000, mode);
        cart.write_control(0x4000, bank2);
        cart.write_control(0x2000, bank1);
        CHECK_EQ(cart.rom_bank_low(), expect_low);
        CHECK_EQ(cart.rom_bank_high(), expect_high);
        CHECK_EQ(low_bank_marker(cart), expect_low);
        CHECK_EQ(high_bank_marker(cart), expect_high);
    };

    // Four 256 KiB MBC1M slots: 4-bit BANK1, 2-bit BANK2, bank-0 translation
    // based on the effective low bits (bit 4 of BANK1 is ignored).
    std::vector<uint8_t> four = make_cart_rom(1024u * 1024u, 0x03, 0x02, 0x05, "FOUR21");
    for (int i = 0; i < 0x30; ++i) four[0x104 + i] = uint8_t(0x10 + i);
    mark_banks16(four, 64);
    std::copy(four.begin() + 0x100, four.begin() + 0x150, four.begin() + 0x40100);
    CHECK_MSG(cart.load(four, &err), err);
    CHECK(cart.mapper() == Mapper::MBC1);
    CHECK(cart.mbc1_multicart_variant() == Cartridge::Mbc1Multicart::Four256K);
    check_mapping(0, 0, 0, 0x00, 0x01);
    check_mapping(0, 0, 0x10, 0x00, 0x01);  // low bits 0 -> bank 0 -> 1
    check_mapping(0, 1, 0x10, 0x00, 0x11);
    check_mapping(0, 1, 0x1F, 0x00, 0x1F);
    check_mapping(0, 0, 0x20, 0x00, 0x01);  // BANK1 is 4 bits: 0x20 -> 0
    check_mapping(0, 3, 0x1F, 0x00, 0x3F);
    check_mapping(1, 0, 0, 0x00, 0x01);
    check_mapping(1, 1, 0, 0x10, 0x11);
    check_mapping(1, 1, 0x10, 0x10, 0x11);
    check_mapping(1, 1, 0x1F, 0x10, 0x1F);
    check_mapping(1, 3, 0, 0x30, 0x31);
    check_mapping(1, 3, 15, 0x30, 0x3F);
    // BANK2 is masked to two bits by write_control (0xFF -> 3).
    check_mapping(1, 0xFF, 2, 0x30, 0x32);
    // Note: 1 MiB has 64 banks, so addresses >= 0x40 wrap by 0x40.

    // Two 512 KiB games: standard 5-bit BANK1, 2-bit BANK2.
    std::vector<uint8_t> two = make_cart_rom(1024u * 1024u, 0x03, 0x02, 0x05, "TWO21");
    for (int i = 0; i < 0x30; ++i) two[0x104 + i] = uint8_t(0x10 + i);
    mark_banks16(two, 64);
    std::copy(two.begin() + 0x100, two.begin() + 0x150, two.begin() + 0x80100);
    CHECK_MSG(cart.load(two, &err), err);
    CHECK(cart.mbc1_multicart_variant() == Cartridge::Mbc1Multicart::Two512K);
    check_mapping(0, 0, 0x10, 0x00, 0x10);
    check_mapping(0, 1, 0, 0x00, 0x21);
    check_mapping(0, 0, 0x20, 0x00, 0x01);
    check_mapping(1, 1, 0x1F, 0x20, 0x3F);
    check_mapping(1, 0xFF, 0, 0x20, 0x21);  // 0x60/0x61 masked to 64 banks

    // Plain 1 MiB MBC1 (not a multicart): same standard register limits.
    std::vector<uint8_t> normal = make_cart_rom(1024u * 1024u, 0x03, 0x02, 0x05, "NORM21");
    mark_banks16(normal, 64);
    CHECK_MSG(cart.load(normal, &err), err);
    CHECK(!cart.mbc1_multicart());
    check_mapping(0, 0, 0x1F, 0x00, 0x1F);
    check_mapping(0, 3, 0x10, 0x00, 0x30);  // 0x70 masked to 64 banks
    check_mapping(1, 2, 0x1F, 0x00, 0x1F);  // 0x40/0x5F masked

    // Test ROM: real bank switches from WRAM code in mode 0 and mode 1.
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc1_round21_test.gb");
    CHECK_MSG(!rom.empty(), "missing test ROM mbc1_round21_test.gb");
    if (rom.empty()) return;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &err), err);
    CHECK_MSG(wait_serial(gb, "MBC121OK", 30),
              "mbc1_round21_test.gb printed " + serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK(gb.mapper() == Mapper::MBC1);
    CHECK(gb.cartridge().mbc1_multicart_variant() == Cartridge::Mbc1Multicart::Four256K);
    // End state: mode 0, BANK2=1 (RAM test write), BANK1=1 -> high bank 0x11.
    CHECK_EQ(gb.cartridge().rom_bank_high(), 0x11);
    CHECK_EQ(int(gb.read(0x5000)), 0x11);
    CHECK_EQ(int(gb.read(0x1000)), 0x00);
}

// ---------------------------------------------------------------------------
// 5. MBC2, MBC5 rumble separation, HuC1 IR and mapper detection
// ---------------------------------------------------------------------------

GB_TEST(round21_cart_mbc2_mbc5_huc1_details) {
    Cartridge cart;
    std::string err;

    // MBC2: A8 decode, 4-bit ROM banks with bank-0 translation, 512 x 4-bit
    // RAM (upper nibble reads 0xF0), 512-byte mirror, 0x4000/0x6000 ignored.
    std::vector<uint8_t> mbc2 = make_cart_rom(256u * 1024u, 0x06, 0x00, 0x03, "MBC2U");
    mark_banks16(mbc2, 16);
    CHECK_MSG(cart.load(mbc2, &err), err);
    CHECK(cart.mapper() == Mapper::MBC2);
    CHECK(cart.has_ram());
    CHECK_EQ(cart.ram().size(), size_t(512));
    CHECK_EQ(high_bank_marker(cart), 1);
    CHECK_EQ(low_bank_marker(cart), 0);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xFF);
    cart.write_control(0x2100, 2);  // A8=1: ROM bank register
    CHECK_EQ(high_bank_marker(cart), 2);
    cart.write_control(0x2000, 0x07);  // A8=0: enable only, bank unchanged
    CHECK_EQ(high_bank_marker(cart), 2);
    cart.write_control(0x2300, 0x10);  // 4-bit 0 -> bank 1
    CHECK_EQ(high_bank_marker(cart), 1);
    cart.write_control(0x0100, 0xFF);  // A8=1: bank 0x0F
    CHECK_EQ(high_bank_marker(cart), 0x0F);
    cart.write_control(0x2300, 7);
    CHECK_EQ(high_bank_marker(cart), 7);
    cart.write_control(0x4000, 3);
    cart.write_control(0x6000, 5);
    CHECK_EQ(high_bank_marker(cart), 7);
    cart.write_control(0x0000, 0x0A);  // enable RAM (A8=0)
    cart.write_ram(0xA000, 0xA5);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xF5);
    cart.write_ram(0xA000, 0xF0);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xF0);
    cart.write_ram(0xA3FF, 0x3C);
    CHECK_EQ(int(cart.read_ram(0xA1FF)), 0xFC);  // 512-byte mirror
    cart.write_control(0x0200, 0x00);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xFF);
    cart.write_control(0x2300, 5);  // bank write works while RAM disabled
    CHECK_EQ(high_bank_marker(cart), 5);
    cart.write_control(0x0200, 0x0A);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xF0);
    CHECK_EQ(int(cart.read_ram(0xA1FF)), 0xFC);

    // MBC5 rumble: bit 3 of 0x4000 drives the motor, not the ROM bank; ROM
    // register 0x2000 keeps its bit 3 and 0x3000 holds bit 8.
    std::vector<uint8_t> mbc5 = make_cart_rom(512u * 1024u, 0x1E, 0x05, 0x04, "MBC5R");
    mark_banks16(mbc5, 32);
    CHECK_MSG(cart.load(mbc5, &err), err);
    CHECK(cart.mapper() == Mapper::MBC5);
    CHECK(cart.header().has_rumble);
    CHECK_EQ(cart.ram().size(), size_t(64 * 1024));
    CHECK_EQ(cart.ram_banks(), size_t(8));
    CHECK_EQ(cart.rumble_event_count(), 0u);
    cart.write_control(0x2000, 0x08);  // bit 3 is part of the ROM bank
    CHECK_EQ(cart.rom_bank_high(), 8);
    CHECK(!cart.rumble_active());
    CHECK_EQ(cart.rumble_event_count(), 0u);
    cart.write_control(0x2000, 0x05);
    CHECK_EQ(cart.rom_bank_high(), 5);
    cart.write_control(0x0000, 0x0A);
    cart.write_control(0x4000, 0x0F);  // rumble on, RAM bank 7
    CHECK(cart.rumble_active());
    CHECK_EQ(cart.rumble_event_count(), 1u);
    CHECK_EQ(cart.ram_bank_selected(), 7);
    CHECK_EQ(cart.rom_bank_high(), 5);
    cart.write_control(0x4000, 0x0F);  // no output change
    CHECK_EQ(cart.rumble_event_count(), 1u);
    cart.write_ram(0xA000, 0x77);
    cart.write_control(0x4000, 0x0E);  // still on, RAM bank 6
    CHECK(cart.rumble_active());
    CHECK_EQ(cart.ram_bank_selected(), 6);
    CHECK_EQ(cart.rumble_event_count(), 1u);
    cart.write_ram(0xA000, 0x66);
    cart.write_control(0x4000, 0x0F);  // still on, bank 7
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x77);
    cart.write_control(0x4000, 0x07);  // rumble off, bank 7
    CHECK(!cart.rumble_active());
    CHECK_EQ(cart.rumble_event_count(), 2u);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x77);
    cart.write_control(0x4000, 0x08);  // on, bank 0
    CHECK(cart.rumble_active());
    CHECK_EQ(cart.rumble_event_count(), 3u);
    CHECK_EQ(cart.ram_bank_selected(), 0);
    cart.write_ram(0xA000, 0x11);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x11);
    cart.write_control(0x4000, 0x00);  // off, bank 0
    CHECK(!cart.rumble_active());
    CHECK_EQ(cart.rumble_event_count(), 4u);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x11);
    cart.write_control(0x4000, 0x0E);  // back to bank 6, motor on
    CHECK_EQ(cart.ram_bank_selected(), 6);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x66);
    cart.write_control(0x4000, 0x00);  // motor off, bank 0
    CHECK_EQ(cart.rumble_event_count(), 6u);
    cart.write_control(0x6000, 3);
    CHECK_EQ(cart.rom_bank_high(), 5);
    cart.write_control(0x0000, 0x00);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xFF);

    // 8 MiB MBC5 (512 banks): bit 8 in 0x3000 selects banks 0x100..0x1FF.
    std::vector<uint8_t> large = make_cart_rom(8u * 1024u * 1024u, 0x1B, 0x00, 0x08, "MBC5L");
    mark_banks16(large, 512);
    CHECK_MSG(cart.load(large, &err), err);
    CHECK_EQ(cart.rom_banks(), size_t(512));
    cart.write_control(0x2000, 0x05);
    CHECK_EQ(high_bank_marker(cart), 0x0005);
    cart.write_control(0x3000, 0x01);
    CHECK_EQ(high_bank_marker(cart), 0x0105);
    cart.write_control(0x2000, 0xFE);
    CHECK_EQ(high_bank_marker(cart), 0x01FE);
    cart.write_control(0x3000, 0x00);
    CHECK_EQ(high_bank_marker(cart), 0x00FE);
    cart.write_control(0x3000, 0x01);
    cart.write_control(0x2000, 0x00);
    CHECK_EQ(high_bank_marker(cart), 0x0100);

    // HuC1: 6-bit ROM banking, fixed low window, 4-bank 8 KiB RAM, IR mode.
    std::vector<uint8_t> huc1 = make_cart_rom(128u * 1024u, 0xFF, 0x03, 0x02, "HUC1U");
    mark_banks16(huc1, 8);
    CHECK_MSG(cart.load(huc1, &err), err);
    CHECK(cart.mapper() == Mapper::HuC1);
    CHECK(cart.has_ram());
    CHECK_EQ(cart.ram_banks(), size_t(4));
    CHECK_EQ(low_bank_marker(cart), 0);
    CHECK_EQ(high_bank_marker(cart), 1);
    cart.write_control(0x2000, 2);
    CHECK_EQ(high_bank_marker(cart), 2);
    cart.write_control(0x2000, 0);
    CHECK_EQ(high_bank_marker(cart), 0);
    cart.write_control(0x2000, 0xFF);  // 6-bit 0x3F, masked to 8 banks -> 7
    CHECK_EQ(high_bank_marker(cart), 7);
    cart.write_control(0x2000, 3);
    cart.write_control(0x4000, 1);  // RAM bank only
    cart.write_control(0x6000, 0x0F);
    CHECK_EQ(high_bank_marker(cart), 3);
    CHECK_EQ(low_bank_marker(cart), 0);
    CHECK(cart.ram_enabled());  // no enable gate on HuC1
    cart.write_control(0x4000, 0);
    cart.write_ram(0xA000, 0x11);
    cart.write_control(0x4000, 1);
    cart.write_ram(0xA000, 0x22);
    cart.write_control(0x4000, 2);
    cart.write_ram(0xA000, 0x33);
    cart.write_control(0x4000, 0xFF);  // masked to 3
    CHECK_EQ(cart.ram_bank_selected(), 3);
    cart.write_ram(0xA000, 0x44);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x44);
    cart.write_control(0x4000, 0);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x11);
    cart.write_control(0x4000, 1);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x22);
    cart.write_control(0x4000, 2);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x33);
    // IR mode via 0x0E: read returns 0xC0 | light, LED is write-only.
    cart.write_control(0x0000, 0x0E);
    CHECK(cart.huc1_ir_mode());
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xC0);
    cart.set_huc1_ir_light(true);
    CHECK_EQ(int(cart.read_ram(0xA123)), 0xC1);
    cart.write_ram(0xA123, 0x01);
    CHECK(cart.huc1_ir_led());
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xC1);
    cart.write_ram(0xA000, 0x00);
    CHECK(!cart.huc1_ir_led());
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xC1);
    cart.set_huc1_ir_light(false);
    cart.write_control(0x0100, 0x0D);  // any other low nibble -> RAM
    CHECK(!cart.huc1_ir_mode());
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x33);  // RAM bank 2 preserved

    // Type 0xFE is HuC3, not HuC1.
    std::vector<uint8_t> huc3 = make_cart_rom(64u * 1024u, 0xFE, 0x03, 0x01, "HUC3U");
    CHECK_MSG(cart.load(huc3, &err), err);
    CHECK(cart.mapper() == Mapper::HuC3);

    // ROM checks: real bank switches and IR/rumble end states.
    const std::vector<uint8_t> rom2 = read_file(rom_dir() + "/mbc2_round21_test.gb");
    CHECK_MSG(!rom2.empty(), "missing test ROM mbc2_round21_test.gb");
    if (!rom2.empty()) {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom2, &err), err);
        CHECK_MSG(wait_serial(gb, "MBC221OK", 30),
                  "mbc2_round21_test.gb printed " + serial_string(gb));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        CHECK(gb.mapper() == Mapper::MBC2);
        // Final state: bank 5, RAM enabled.
        CHECK_EQ(gb.cartridge().rom_bank_high(), 5);
        CHECK(gb.read(0xA000) == 0xF0);
    }

    const std::vector<uint8_t> rom5 = read_file(rom_dir() + "/mbc5_round21_test.gb");
    CHECK_MSG(!rom5.empty(), "missing test ROM mbc5_round21_test.gb");
    if (!rom5.empty()) {
        GameBoy gb;
        std::vector<bool> events;
        gb.set_rumble_callback([&](bool on) { events.push_back(on); });
        CHECK_MSG(gb.load_rom(rom5, &err), err);
        CHECK_MSG(wait_serial(gb, "MBC521OK", 30),
                  "mbc5_round21_test.gb printed " + serial_string(gb));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        CHECK(gb.mapper() == Mapper::MBC5);
        CHECK(gb.header().has_rumble);
        CHECK_EQ(events.size(), size_t(4));
        if (events.size() == 4) {
            CHECK(events[0]);
            CHECK(!events[1]);
            CHECK(events[2]);
            CHECK(!events[3]);
        }
        CHECK(!gb.rumble_active());
        CHECK_EQ(gb.rumble_event_count(), 4u);
        CHECK_EQ(gb.cartridge().rom_bank_high(), 8);
    }

    const std::vector<uint8_t> romh = read_file(rom_dir() + "/huc1_round21_test.gb");
    CHECK_MSG(!romh.empty(), "missing test ROM huc1_round21_test.gb");
    if (!romh.empty()) {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(romh, &err), err);
        CHECK_MSG(wait_serial(gb, "HUC121OK", 30),
                  "huc1_round21_test.gb printed " + serial_string(gb));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        CHECK(gb.mapper() == Mapper::HuC1);
        CHECK(gb.cartridge().huc1_ir_mode());
        CHECK(gb.cartridge().huc1_ir_led());
        CHECK(!gb.cartridge().huc1_ir_light());
        CHECK_EQ(gb.cartridge().rom_bank_high(), 3);
        CHECK_EQ(gb.cartridge().ram_bank_selected(), 2);
        CHECK_EQ(int(gb.read(0xA000)), 0xC0);
        gb.cartridge().set_huc1_ir_light(true);
        CHECK_EQ(int(gb.read(0xA000)), 0xC1);
        gb.cartridge().set_huc1_ir_light(false);
        CHECK_EQ(int(gb.read(0xA000)), 0xC0);
    }
}

// ---------------------------------------------------------------------------
// 6. PPU: window line counter, STAT blocking, LCD off, OAM DMA during display
// ---------------------------------------------------------------------------

GB_TEST(round21_ppu_window_stat_blocking_and_lcd_off) {
    // Window line counter: WY=2, WX=7. Window map rows: row 0 tile 1 (colour
    // 2), row 1 tile 2 (colour 3), rows 2+ tile 1. BG map tile 0 (colour 1).
    Ppu21 f;
    f.lcd_off();
    f.fill_tile(0x0000, 0xFF, 0x00);  // tile 0 colour 1
    f.fill_tile(0x0010, 0x00, 0xFF);  // tile 1 colour 2
    f.fill_tile(0x0020, 0xFF, 0xFF);  // tile 2 colour 3
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1C00 + i), 1);
    for (int i = 0; i < 32; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1C20 + i), 2);
    f.ppu.write_reg(0x47, 0xE4);  // BGP
    f.ppu.write_reg(0x42, 0x00);
    f.ppu.write_reg(0x43, 0x00);
    f.ppu.write_reg(0x4A, 2);  // WY
    f.ppu.write_reg(0x4B, 7);  // WX
    f.irq.clear();
    f.ppu.write_reg(0x40, 0xF3);  // LCD on, window map 0x9C00, window on
    CHECK_EQ(int(f.ppu.window_line()), 0);
    f.ppu.tick(144 * 456);  // blank first frame -> VBlank
    CHECK(f.ppu.frame_complete());
    f.ppu.clear_frame_complete();
    f.ppu.tick((10 + 18) * 456);  // VBlank + lines 0..17
    CHECK_EQ(int(f.ppu.line()), 18);
    // 16 window lines (LY 2..17) have been counted.
    CHECK_EQ(int(f.ppu.window_line()), 16);
    CHECK_EQ(f.ppu.pixel(0, 1), kCol1);
    CHECK_EQ(f.ppu.pixel(0, 2), kCol2);  // window line 0: row 0 tile 1
    CHECK_EQ(f.ppu.pixel(0, 9), kCol2);  // window line 7: row 0
    CHECK_EQ(f.ppu.pixel(0, 10), kCol3);  // window line 8: row 1 tile 2
    CHECK_EQ(f.ppu.pixel(0, 17), kCol3);
    CHECK_EQ(f.ppu.pixel(159, 10), kCol3);  // WX=7 covers the full width
    f.ppu.tick((144 - 18) * 456);  // finish the frame
    CHECK(f.ppu.frame_complete());
    CHECK_EQ(f.ppu.pixel(0, 18), kCol2);  // row 2 wraps back to tile 1
    CHECK_EQ(f.ppu.pixel(0, 143), kCol2);
    CHECK_EQ(int(f.ppu.window_line()), 0);  // reset for the next frame

    // Window disabled (LCDC bit 5 = 0): no window line counting.
    f.lcd_off();
    f.ppu.write_reg(0x40, 0xD3);  // window off (LCDC bit 5 = 0)
    f.ppu.tick(144 * 456);
    f.ppu.tick((10 + 18) * 456);
    CHECK_EQ(int(f.ppu.window_line()), 0);
    CHECK_EQ(f.ppu.pixel(0, 2), kCol1);
    f.ppu.write_reg(0x40, 0x00);

    // STAT blocking: enabling LYC/mode 0 while the condition is already true
    // does not request a second interrupt. It only fires on a new edge.
    Ppu21 s;
    s.lcd_off();
    s.ppu.write_reg(0x47, 0xE4);
    s.ppu.write_reg(0x45, 50);  // LYC=50, no match on line 0
    s.ppu.write_reg(0x41, 0x08);  // HBlank source
    s.irq.clear();
    s.ppu.write_reg(0x40, 0x91);
    CHECK_EQ(s.irq.count, 0);
    int guard = 0;
    while (!(s.ppu.line() == 0 && s.ppu.mode() == 0) && guard++ < 5000) s.ppu.tick(1);
    CHECK_EQ(int(s.ppu.line()), 0);
    CHECK_EQ(int(s.ppu.mode()), 0);
    CHECK_EQ(s.irq.count, 1);
    // Now LYC=0 (matches) and mode 0 is still active: no new edge.
    s.ppu.write_reg(0x45, 0);
    s.ppu.write_reg(0x41, 0x48);
    CHECK_EQ(s.irq.count, 1);
    guard = 0;
    while (!(s.ppu.line() == 1 && s.ppu.mode() == 0) && guard++ < 5000) s.ppu.tick(1);
    CHECK_EQ(s.irq.count, 2);
    guard = 0;
    while (!(s.ppu.line() == 2 && s.ppu.mode() == 0) && guard++ < 5000) s.ppu.tick(1);
    CHECK_EQ(s.irq.count, 3);

    // LYC-only blocking: line 0 match raises one IRQ; line 1 has no match
    // and mode 0 is disabled, so no further IRQ.
    Ppu21 l;
    l.lcd_off();
    l.ppu.write_reg(0x47, 0xE4);
    l.ppu.write_reg(0x45, 0);
    l.ppu.write_reg(0x41, 0x40);
    l.irq.clear();
    l.ppu.write_reg(0x40, 0x91);
    CHECK_EQ(l.irq.count, 1);  // immediate LYC=LY at start_lcd
    guard = 0;
    while (!(l.ppu.line() == 4 && l.ppu.mode() == 0) && guard++ < 5000) l.ppu.tick(1);
    CHECK_EQ(l.irq.count, 1);

    // LCD off: LY=0, mode 0, VRAM/OAM free, no STAT interrupts even with all
    // sources enabled, and ticking does not advance.
    Ppu21 o;
    o.lcd_off();
    o.ppu.write_reg(0x45, 0);
    o.ppu.write_reg(0x41, 0x78);  // LYC + mode 0/1/2
    o.irq.clear();
    o.ppu.tick(70224 * 2);
    CHECK_EQ(o.irq.count, 0);
    CHECK_EQ(int(o.ppu.line()), 0);
    CHECK_EQ(int(o.ppu.mode()), 0);
    o.ppu.write_vram(0x8123, 0xA5);
    CHECK_EQ(int(o.ppu.read_vram(0x8123)), 0xA5);
    o.ppu.write_oam(0xFE10, 0x5A);
    CHECK_EQ(int(o.ppu.read_oam(0xFE10)), 0x5A);

    // OAM DMA during display: mode 2 sees no sprites while DMA is active, so
    // nothing is drawn; after the DMA ends the sprite renders normally.
    Ppu21 d;
    d.lcd_off();
    d.fill_tile(0x0020, 0xFF, 0xFF);  // tile 2 colour 3
    d.ppu.write_reg(0x47, 0xE4);
    d.ppu.write_reg(0x48, 0xE4);
    d.ppu.write_reg(0x45, 50);
    d.ppu.write_oam(0xFE00, 16);  // Y=16 -> screen top 0
    d.ppu.write_oam(0xFE01, 16);  // X=16 -> screen left 8
    d.ppu.write_oam(0xFE02, 2);
    d.ppu.write_oam(0xFE03, 0);
    auto render_line0 = [&](bool dma) {
        d.ppu.write_reg(0x40, 0x00);
        d.ppu.set_oam_dma_active(dma);
        d.ppu.write_reg(0x40, 0x93);
        d.ppu.tick(144 * 456);  // blank first frame -> VBlank
        d.ppu.tick(10 * 456);  // VBlank lines -> line 0 dot 0
        int g = 0;
        while (d.ppu.mode() != 0 && d.ppu.line() == 0 && g++ < 1000) d.ppu.tick(1);
    };
    render_line0(true);
    CHECK_EQ(d.ppu.line_sprite_count(), 0);
    CHECK_EQ(d.ppu.pixel(8, 0), kCol0);  // background colour 0 only
    render_line0(false);
    CHECK_EQ(d.ppu.line_sprite_count(), 1);
    CHECK_EQ(d.ppu.pixel(8, 0), kCol3);
    d.ppu.set_oam_dma_active(false);
}

// ---------------------------------------------------------------------------
// 7. PPU ROM + machine-level OAM DMA during display
// ---------------------------------------------------------------------------

GB_TEST(round21_ppu_rom_window_stat_oam_dma) {
    // Machine-level OAM DMA from VRAM while the display is running.
    {
        GameBoy gb;
        std::string err;
        const std::vector<uint8_t> idle = idle_dmg_rom();
        CHECK_MSG(gb.load_rom(idle, &err), err);
        CHECK(gb.ppu().lcd_enabled());
        // Move into mode 3 of line 0, then start a DMA from VRAM 0x8800.
        int guard = 0;
        while (gb.ppu().mode() != 3 && guard++ < 1000) gb.tick();
        CHECK_EQ(gb.ppu().mode(), 3);
        for (int i = 0; i < 160; ++i) {
            gb.ppu().write_vram_bank(0, uint16_t(0x0800 + i), uint8_t(0x40 + i));
        }
        // WRAM source: unaffected by PPU VRAM access restrictions.
        for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xC000 + i), uint8_t(0x40 + i));
        gb.write(0xFF46, 0xC0);
        CHECK(!gb.oam_dma_active());  // one startup M-cycle
        gb.tick();
        CHECK(gb.oam_dma_active());
        CHECK(gb.ppu().oam_dma_active());
        for (int i = 0; i < 100 && gb.oam_dma_active(); ++i) gb.tick();
        CHECK(gb.oam_dma_active());
        guard = 0;
        while (gb.oam_dma_active() && guard++ < 300) gb.tick();
        CHECK(!gb.oam_dma_active());
        CHECK(!gb.ppu().oam_dma_active());
        for (int i = 0; i < 160; ++i) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(0xFE00 + i))), (0x40 + i) & 0xFF);
        }
    }

    const std::vector<uint8_t> rom = read_file(rom_dir() + "/ppu_round21_test.gb");
    CHECK_MSG(!rom.empty(), "missing test ROM ppu_round21_test.gb");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK_MSG(wait_serial(gb, "PPU21OK", 30),
              "ppu_round21_test.gb printed " + serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    // OAM DMA copied the sprite from VRAM 0x8800 during the display.
    CHECK_EQ(int(gb.ppu().read_oam(0xFE00)), 120);
    CHECK_EQ(int(gb.ppu().read_oam(0xFE01)), 20);
    CHECK_EQ(int(gb.ppu().read_oam(0xFE02)), 2);
    CHECK_EQ(int(gb.ppu().read_oam(0xFE03)), 0);
    for (int i = 0; i < 3; ++i) gb.run_frame();
    const uint32_t* fb = gb.framebuffer();
    auto px = [&](int x, int y) { return fb[y * 160 + x]; };
    CHECK_EQ(px(0, 0), kCol1);
    CHECK_EQ(px(0, 1), kCol1);
    CHECK_EQ(px(0, 2), kCol2);
    CHECK_EQ(px(0, 9), kCol2);
    CHECK_EQ(px(0, 10), kCol3);
    CHECK_EQ(px(0, 17), kCol3);
    CHECK_EQ(px(0, 18), kCol2);
    CHECK_EQ(px(159, 10), kCol3);
    // Sprite at screen (12..19, 104..111) over the window.
    CHECK_EQ(px(8, 104), kCol2);
    CHECK_EQ(px(12, 104), kCol3);
    CHECK_EQ(px(19, 111), kCol3);
    CHECK_EQ(px(20, 104), kCol2);
}

// ---------------------------------------------------------------------------
// 8. CGB: BCPS/BCPD auto-increment, VRAM bank 1 attributes + ROM
// ---------------------------------------------------------------------------

GB_TEST(round21_cgb_palette_auto_increment_and_vram_bank1) {
    const std::vector<uint8_t> pal = {0x00, 0x00, 0x1F, 0x00,
                                      0x00, 0x7C, 0xFF, 0x7F};
    Ppu21 f(true);
    f.lcd_off();
    CHECK(f.ppu.cgb());

    // BCPS/BCPD auto-increment and read-back.
    f.ppu.write_reg(0x68, 0x80);
    for (uint8_t b : pal) f.ppu.write_reg(0x69, b);
    CHECK_EQ(int(f.ppu.read_reg(0x68)), 0xC8);  // auto-inc + index 8
    // Reads never auto-increment: select each index explicitly.
    for (uint8_t i = 0; i < 8; ++i) {
        f.ppu.write_reg(0x68, uint8_t(0x80 | i));
        CHECK_EQ(int(f.ppu.read_reg(0x69)), pal[i]);
    }
    // Manual index (bit 7 = 0) write/read without auto-increment.
    f.ppu.write_reg(0x68, 0x02);
    f.ppu.write_reg(0x69, 0xE1);
    CHECK_EQ(int(f.ppu.read_reg(0x69)), 0xE1);
    CHECK_EQ(int(f.ppu.read_reg(0x68)), 0x42);
    // Auto-increment wraps from index 63 to 0.
    f.ppu.write_reg(0x68, 0xBF);
    f.ppu.write_reg(0x69, 0x34);  // stored at index 63, index -> 0
    CHECK_EQ(int(f.ppu.read_reg(0x68)), 0xC0);
    f.ppu.write_reg(0x69, 0x56);  // now index 0
    f.ppu.write_reg(0x68, 0xBF);
    CHECK_EQ(int(f.ppu.read_reg(0x69)), 0x34);
    f.ppu.write_reg(0x68, 0x80);
    CHECK_EQ(int(f.ppu.read_reg(0x69)), 0x56);
    // OCPS/OCPD behave the same way.
    f.ppu.write_reg(0x6A, 0x80);
    for (uint8_t b : {0x00, 0x00, 0x1F, 0x00}) f.ppu.write_reg(0x6B, b);
    CHECK_EQ(int(f.ppu.read_reg(0x6A)), 0xC4);
    const uint8_t obj_pal[4] = {0x00, 0x00, 0x1F, 0x00};
    for (uint8_t i = 0; i < 4; ++i) {
        f.ppu.write_reg(0x6A, uint8_t(0x80 | i));
        CHECK_EQ(int(f.ppu.read_reg(0x6B)), obj_pal[i]);
    }
    // Index 2 is unaffected by the wrap write at index 0.
    f.ppu.write_reg(0x68, 0x82);
    CHECK_EQ(int(f.ppu.read_reg(0x69)), 0xE1);

    // Mode 3 blocks palette data writes and reads but the index still
    // increments; the old colour stays stored.
    f.ppu.write_reg(0x68, 0x80);
    const int old0 = int(f.ppu.read_reg(0x69));
    f.ppu.write_reg(0x40, 0x91);
    f.ppu.tick(100);
    CHECK_EQ(int(f.ppu.mode()), 3);
    f.ppu.write_reg(0x68, 0x80);
    f.ppu.write_reg(0x69, 0x99);  // blocked
    CHECK_EQ(int(f.ppu.read_reg(0x68)), 0xC1);  // auto-increment still happens
    CHECK_EQ(int(f.ppu.read_reg(0x69)), 0xFF);  // reads blocked in mode 3
    f.lcd_off();
    f.ppu.write_reg(0x68, 0x80);
    CHECK_EQ(int(f.ppu.read_reg(0x69)), old0);  // old colour untouched

    // VRAM bank 1 attributes and tile data: cell (0,0) attr 0x09 selects
    // tile data bank 1 and BG palette 1; cell (1,0) uses bank 0 palette 0.
    Ppu21 r(true);
    r.lcd_off();
    r.write_bg_palette(0, {0x00, 0x00, 0x1F, 0x00, 0x00, 0x7C, 0xFF, 0x7F});
    r.write_bg_palette(1, {0x00, 0x00, 0xFF, 0x03, 0xE0, 0x03, 0x1F, 0x7C});
    r.ppu.write_reg(0x4F, 0);  // VBK = 0
    CHECK_EQ(int(r.ppu.read_reg(0x4F)), 0xFE);
    for (int i = 0; i < 0x400; ++i) r.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    r.fill_tile(0x0000, 0xFF, 0x00);  // bank 0 tile 0: colour 1
    r.ppu.write_reg(0x4F, 1);  // VBK = 1
    CHECK_EQ(int(r.ppu.read_reg(0x4F)), 0xFF);
    for (int i = 0; i < 0x400; ++i) r.ppu.write_vram_bank(1, uint16_t(0x1800 + i), 0);
    for (int row = 0; row < 8; ++row) {
        r.ppu.write_vram_bank(1, uint16_t(0x0000 + row * 2), 0x00);
        r.ppu.write_vram_bank(1, uint16_t(0x0000 + row * 2 + 1), 0xFF);
    }
    r.ppu.write_vram_bank(1, 0x1800, 0x09);
    r.ppu.write_reg(0x4F, 0);
    r.ppu.write_reg(0x40, 0x91);  // LCD on, BG on, tile data 0x8000
    r.ppu.tick(144 * 456);  // blank first frame
    r.ppu.clear_frame_complete();
    r.ppu.tick(70224);  // full rendered frame
    CHECK(r.ppu.frame_complete());
    CHECK_EQ(r.ppu.pixel(0, 0), cgb_color(0x03E0));   // green, bank 1, pal 1
    CHECK_EQ(r.ppu.pixel(8, 0), cgb_color(0x001F));   // red, bank 0, pal 0
    CHECK_EQ(r.ppu.pixel(16, 0), cgb_color(0x001F));
    CHECK_EQ(r.ppu.pixel(0, 8), cgb_color(0x001F));   // next tile row, attr 0

    // CGB test ROM: palette auto-increment, VRAM bank 1 picture and the
    // HBlank HDMA + speed switch collision.
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_round21_test.gb");
    CHECK_MSG(!rom.empty(), "missing test ROM cgb_round21_test.gb");
    if (rom.empty()) return;
    GameBoy gb;
    std::string err;
    CHECK_MSG(gb.load_rom(rom, &err), err);
    CHECK(gb.is_cgb());
    CHECK_MSG(wait_serial(gb, "CGB21OK", 30),
              "cgb_round21_test.gb printed " + serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK(gb.double_speed());
    CHECK((gb.read(0xFF4D) & 0x80) != 0);
    CHECK_EQ(gb.hdma_source(), 0xC380);
    CHECK_EQ(gb.hdma_dest(), 0x9280);
    for (int i = 0; i < 640; ++i) {
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1000 + i))),
                 (0x40 + i) & 0xFF);
    }
    for (int i = 0; i < 3; ++i) gb.run_frame();
    const uint32_t* fb = gb.framebuffer();
    CHECK_EQ(fb[0], cgb_color(0x03E0));
    CHECK_EQ(fb[8], cgb_color(0x001F));
    CHECK_EQ(fb[16], cgb_color(0x001F));
}

// ---------------------------------------------------------------------------
// 9. CGB: HDMA crossing the STOP speed switch (exact byte pacing)
// ---------------------------------------------------------------------------

GB_TEST(round21_cgb_hdma_speed_switch_collision) {
    GameBoy gb;
    std::string err;
    const std::vector<uint8_t> idle = idle_cgb_rom();
    CHECK_MSG(gb.load_rom(idle, &err), err);
    CHECK(gb.is_cgb());
    CHECK(!gb.double_speed());

    // Source in WRAM bank 1 (0xC100), destination VRAM 0x9000 (640 bytes).
    for (int i = 0; i < 640; ++i) gb.write(uint16_t(0xC100 + i), uint8_t(0x40 + i));
    for (int i = 0; i < 640; ++i) {
        gb.ppu().write_vram_bank(0, uint16_t(0x1000 + i), 0xEE);
    }
    gb.write(0xFF51, 0xC1);
    gb.write(0xFF52, 0x00);
    gb.write(0xFF53, 0x90);
    gb.write(0xFF54, 0x00);
    gb.write(0xFF4D, 0x01);  // prepare speed switch
    gb.ppu().write_reg(0x40, 0x00);
    gb.ppu().write_reg(0x40, 0x91);  // LCD on, line 0 mode 2
    gb.write(0xFF55, 0xA7);  // HBlank HDMA, 40 blocks (0x27 + 1)

    advance_to_mode0(gb, 0);
    CHECK_EQ(gb.hdma_source(), 0xC100);
    // Three normal ticks: 2 bytes each, 6 bytes into block 1.
    for (int i = 0; i < 3; ++i) {
        gb.tick();
        CHECK_EQ(gb.hdma_source(), uint16_t(0xC100 + (i + 1) * 2));
    }
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1000)), 0x40);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1005)), 0x45);

    // Start the 2050-M-cycle STOP wait while HDMA runs in HBlank.
    gb.cpu_stop();
    CHECK(gb.stop_waiting());
    CHECK(gb.stop_switching());
    uint16_t prev_src = gb.hdma_source();
    int last_wait_delta = -1;
    for (int i = 0; i < 2050; ++i) {
        CHECK(!gb.double_speed());
        gb.step_instruction();
        const uint16_t src = gb.hdma_source();
        const int delta = int(src) - int(prev_src);
        CHECK(delta == 0 || delta == 2);
        if (i == 2049) last_wait_delta = delta;
        if (i < 2049) CHECK(!gb.double_speed());
        prev_src = src;
    }
    // The wait ends exactly on the 2050th M-cycle; the last normal tick
    // already moved 2 bytes into the block that started at line 18 HBlank.
    CHECK(gb.double_speed());
    CHECK(!gb.stop_waiting());
    CHECK_EQ(last_wait_delta, 2);
    CHECK_EQ(gb.hdma_source(), 0xC222);
    CHECK((gb.read(0xFF4D) & 0x80) != 0);
    CHECK_EQ(int(gb.read(0xFF4D) & 0x01), 0);
    // 6 bytes before the wait + 284 during it = 290 bytes, block 18 is 2 bytes in.
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1100 + 2)), (0x40 + 258) & 0xFF);

    // Double speed: 2 base dots per tick = 1 byte per tick, same block.
    prev_src = gb.hdma_source();
    gb.tick();
    CHECK_EQ(int(gb.hdma_source()) - int(prev_src), 1);
    CHECK_EQ(gb.hdma_source(), 0xC223);
    prev_src = gb.hdma_source();
    gb.tick();
    CHECK_EQ(int(gb.hdma_source()) - int(prev_src), 1);
    CHECK_EQ(gb.hdma_source(), 0xC224);

    // Continue until all 40 blocks are done; no delta above 1 per tick.
    int guard = 0;
    while ((gb.read(0xFF55) & 0x80) == 0 && guard++ < 5000) {
        prev_src = gb.hdma_source();
        gb.tick();
        const int delta = int(gb.hdma_source()) - int(prev_src);
        CHECK(delta == 0 || delta == 1);
    }
    CHECK(guard < 5000);
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    CHECK_EQ(gb.hdma_source(), 0xC100 + 640);
    CHECK_EQ(gb.hdma_dest(), 0x9000 + 640);
    for (int i = 0; i < 640; ++i) {
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1000 + i))),
                 (0x40 + i) & 0xFF);
    }
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x127F)), (0x40 + 639) & 0xFF);
}
