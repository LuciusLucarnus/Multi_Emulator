// Round 29: close the remaining round-28 estimates.
//  - Pulse trigger startup phase: no DIV bits 5-7 / frame-sequencer dependency
//    (Pan Docs/SameBoy/Mesen/SameSuite); the 1 MHz APU clock phase is modelled
//    (+10/+8 inactive, +6/+4 active) and tested directly plus with the new
//    apu_trigger_phase_test.gb ROM.
//  - Mode-3 lengths: 36-case ROM values plus a large direct SCX/SCY/WX/WY
//    cross-product against the measured model formula.
//  - HDMA/OAM side write: SameBoy phase model (phase 2 mod 4 in normal speed,
//    every byte in double speed); no sub-dot component is documented, so none
//    is implemented (documented as open).
//  - LCD-off glitches: lcd_off_round29_test.gb covers LY/STAT, LYC latch,
//    STAT IRQ silence, VRAM/OAM access and re-enable.
//  - Save-state: GB27 v3 adds the APU clock phase byte; v1/v2/v5 legacy loads
//    reset it; 300-frame exact round-trip in CGB double speed with phase set.
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <map>
#include <sstream>
#include <string>
#include <vector>

#include "polycore/gb/apu.hpp"
#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/ppu.hpp"
#include "test_bus.hpp"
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

bool run_until_serial(GameBoy& gb, const std::string& marker, int max_frames = 120) {
    for (int i = 0; i < max_frames; ++i) {
        if (serial_string(gb).find(marker) != std::string::npos) return true;
        gb.run_frame();
    }
    return serial_string(gb).find(marker) != std::string::npos;
}

void power_apu(APU& apu) {
    apu.write(0x26, 0x00);
    apu.write(0x26, 0x80);
    apu.write(0x24, 0x77);
    apu.write(0x25, 0xFF);
}

void setup_ch1(APU& apu) {
    apu.write(0x10, 0x00);  // sweep off
    apu.write(0x11, 0x80);  // duty 50%, length 0
    apu.write(0x12, 0xF0);  // volume 15, DAC on
    apu.write(0x13, 0x00);
}

void setup_ch2(APU& apu) {
    apu.write(0x16, 0x80);
    apu.write(0x17, 0xF0);
    apu.write(0x18, 0x00);
}

int mode3_len_case(uint8_t lcdc, uint8_t scx, uint8_t scy, uint8_t wx, uint8_t wy) {
    TestIrqSink irq;
    PPU ppu(&irq);
    ppu.reset(false, false, false);
    irq.clear();
    ppu.write_reg(0x40, 0x00);
    ppu.write_reg(0x41, 0x00);
    ppu.write_reg(0x42, scy);
    ppu.write_reg(0x43, scx);
    ppu.write_reg(0x4A, wy);
    ppu.write_reg(0x4B, wx);
    ppu.write_reg(0x40, lcdc);
    ppu.tick(456);  // line 0 complete
    ppu.tick(80);   // line 1 mode 2 -> mode 3
    int guard = 0;
    while (ppu.mode() == 3 && guard++ < 500) ppu.tick(1);
    return ppu.mode3_length();
}

bool find_extension(const std::vector<uint8_t>& blob, size_t& start, uint32_t& length,
                    uint32_t& version, char tag[4]) {
    if (blob.size() < 40) return false;
    const size_t end = blob.size() - 12;
    for (size_t i = end - 12;; --i) {
        if (std::memcmp(blob.data() + i, "GB27", 4) == 0 ||
            std::memcmp(blob.data() + i, "GB23", 4) == 0 ||
            std::memcmp(blob.data() + i, "GB22", 4) == 0) {
            uint32_t ver = 0, len = 0;
            std::memcpy(&ver, blob.data() + i + 4, 4);
            std::memcpy(&len, blob.data() + i + 8, 4);
            const bool is27 = std::memcmp(blob.data() + i, "GB27", 4) == 0;
            const uint32_t max_ver = is27 ? 10u : 1u;
            if (ver >= 1 && ver <= max_ver && i + 12 + size_t(len) == end) {
                start = i;
                length = len;
                version = ver;
                std::memcpy(tag, blob.data() + i, 4);
                return true;
            }
        }
        if (i <= 16) break;
    }
    return false;
}

void switch_double_speed(GameBoy& gb) {
    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. APU pulse trigger startup phase
// ---------------------------------------------------------------------------

GB_TEST(round29_apu_pulse_trigger_phase_and_div_independence) {
    // Direct APU: phase 0 -> +10/+6; tick(2) flips the 1 MHz phase bit ->
    // +8/+4; tick(2) returns to phase 0. Low timer bits and duty position
    // stay untouched in every case.
    {
        APU a;
        power_apu(a);
        setup_ch1(a);
        CHECK_EQ(int(a.clock_phase()), 0);
        CHECK(!a.pulse_phase_bit());
        a.write(0x14, 0x87);  // trigger, freq 0x700 -> base 1024 T
        CHECK_EQ(a.channel_timer(0), 1024 + 10);
        CHECK_EQ(int(a.duty_position(0)), 0);

        a.tick(2);  // phase bit -> 1, timer 1034 -> 1032
        CHECK_EQ(int(a.clock_phase()), 2);
        CHECK(a.pulse_phase_bit());
        CHECK_EQ(a.channel_timer(0), 1032);
        a.write(0x14, 0x87);  // active retrigger, phase 1: +4
        CHECK_EQ(a.channel_timer(0), (1024 | (1032 & 3)) + 4);
        CHECK_EQ(int(a.duty_position(0)), 0);

        a.tick(2);  // phase bit -> 0, timer 1028 -> 1026
        CHECK_EQ(int(a.clock_phase()), 0);
        CHECK_EQ(a.channel_timer(0), 1026);
        a.write(0x14, 0x87);  // active retrigger, phase 0: +6
        CHECK_EQ(a.channel_timer(0), (1024 | (1026 & 3)) + 6);
        CHECK_EQ(a.channel_timer(0), 1032);

        // Trigger from inactive at phase 0: +10 (DAC off/on disables CH1).
        a.write(0x12, 0x00);
        CHECK(!a.channel_enabled(0));
        a.write(0x12, 0xF0);
        CHECK(!a.channel_enabled(0));
        a.write(0x14, 0x87);
        CHECK_EQ(a.channel_timer(0), (1024 | (1032 & 3)) + 10);
        CHECK_EQ(a.channel_timer(0), 1034);

        // Trigger from inactive at phase 1: +8.
        a.tick(2);
        CHECK(a.pulse_phase_bit());
        a.write(0x12, 0x00);
        a.write(0x12, 0xF0);
        a.write(0x14, 0x87);
        CHECK_EQ(a.channel_timer(0), (1024 | (1032 & 3)) + 8);
        CHECK_EQ(a.channel_timer(0), 1032);
    }

    // CH2 uses the same phase-dependent +10/+8 and +6/+4 values.
    {
        APU b;
        power_apu(b);
        setup_ch2(b);
        b.write(0x19, 0x87);
        CHECK_EQ(b.channel_timer(1), 1034);
        b.tick(2);
        CHECK(b.pulse_phase_bit());
        CHECK_EQ(b.channel_timer(1), 1032);
        b.write(0x19, 0x87);  // active at phase 1
        CHECK_EQ(b.channel_timer(1), (1024 | (1032 & 3)) + 4);
        b.tick(2);
        CHECK(!b.pulse_phase_bit());
        b.write(0x17, 0x00);
        b.write(0x17, 0xF0);
        CHECK(!b.channel_enabled(1));
        b.write(0x19, 0x87);  // inactive at phase 0, low timer bits kept
        CHECK_EQ(b.channel_timer(1), (1024 | (1026 & 3)) + 10);
        CHECK_EQ(b.channel_timer(1), 1036);
    }

    // APU power-on resets the phase counter to 0 (Mesen _powerOnCycle /
    // SameBoy GB_apu_init lf_div); a plain DIV write does not touch it.
    {
        APU c;
        power_apu(c);
        setup_ch1(c);
        c.tick(2);
        CHECK(c.pulse_phase_bit());
        c.write(0x26, 0x00);
        c.write(0x26, 0x80);
        CHECK_EQ(int(c.clock_phase()), 0);
        CHECK(!c.pulse_phase_bit());
        c.write(0x10, 0x00);
        c.write(0x11, 0x80);
        c.write(0x12, 0xF0);
        c.write(0x13, 0x00);
        c.write(0x14, 0x87);
        CHECK_EQ(c.channel_timer(0), 1034);
    }

    // Trigger delay is identical for all eight frame-sequencer positions.
    // The documented DIV-APU phase effects concern extra length clocks and
    // the envelope +1 reload, not the startup delay.
    {
        APU d;
        d.reset();
        d.set_cgb(false);
        d.write(0x26, 0x80);
        d.write(0x24, 0x77);
        d.write(0x25, 0x0F);
        setup_ch1(d);
        CHECK_EQ(int(d.clock_phase()), 0);
        for (int step = 0; step < 8; ++step) {
            CHECK_EQ(int(d.frame_step()), step);
            CHECK(!d.channel_enabled(0));
            const int low = d.channel_timer(0) & 3;
            d.write(0x14, 0x87);
            CHECK_EQ(d.channel_timer(0), (1024 | low) + 10);
            CHECK_EQ(int(d.duty_position(0)), 0);
            CHECK(d.channel_enabled(0));
            d.write(0x12, 0x00);  // channel off for the next trial
            CHECK(!d.channel_enabled(0));
            d.write(0x12, 0xF0);  // DAC on, channel stays off
            d.clock_frame_sequencer();
        }
        CHECK_EQ(int(d.frame_step()), 0);

        // Contrast: the real frame-sequencer trigger quirk (envelope timer +1
        // when the next step clocks the envelope, fs_step == 7) is intact.
        APU e;
        e.reset();
        e.write(0x26, 0x80);
        e.write(0x24, 0x77);
        e.write(0x25, 0x0F);
        while (e.frame_step() != 7) e.clock_frame_sequencer();
        setup_ch1(e);
        e.write(0x12, 0xF1);  // volume 15, period 1
        e.write(0x14, 0x87);  // trigger at fs_step 7
        CHECK_EQ(e.channel_timer(0), 1024 + 10);
        // The trigger at fs_step 7 sets env_timer = period + 1 = 2, so the
        // step-7 envelope clock directly after the trigger does not decrement
        // the volume; the following step-7 clock does (15 -> 14).
        e.clock_frame_sequencer();  // executes step 7: env_timer 2 -> 1
        CHECK_EQ(int(e.channel_volume(0)), 15);
        while (e.frame_step() != 7) e.clock_frame_sequencer();
        e.clock_frame_sequencer();  // executes step 7 again: 1 -> 0, vol 14
        CHECK_EQ(int(e.channel_volume(0)), 14);
    }

    // Machine level: in single speed every CPU write lands on phase 0
    // (+10); in CGB double speed the phase alternates per M-cycle (+8/+10
    // and +4/+6 for an active retrigger).
    {
        const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
        const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
        CHECK_MSG(!dmg_rom.empty() && !cgb_rom.empty(), "run `make roms` first");
        if (dmg_rom.empty() || cgb_rom.empty()) return;
        std::string error;

        GameBoy dmg;
        CHECK_MSG(dmg.load_rom(dmg_rom, &error), error);
        dmg.write(0xFF26, 0x00);
        dmg.write(0xFF26, 0x80);
        dmg.write(0xFF10, 0x00);
        dmg.write(0xFF11, 0x80);
        dmg.write(0xFF12, 0xF0);
        dmg.write(0xFF13, 0x00);
        dmg.tick();  // single speed M-cycle = 4 base dots: phase stays 0
        CHECK_EQ(int(dmg.apu().clock_phase()), 0);
        dmg.write(0xFF14, 0x87);
        CHECK_EQ(dmg.apu().channel_timer(0), 1024 + 10);

        GameBoy cgb;
        CHECK_MSG(cgb.load_rom(cgb_rom, &error), error);
        cgb.write(0xFF40, 0x00);  // LCD off keeps the frame short
        switch_double_speed(cgb);
        CHECK(cgb.double_speed());
        cgb.write(0xFF26, 0x00);
        cgb.write(0xFF26, 0x80);
        cgb.write(0xFF10, 0x00);
        cgb.write(0xFF11, 0x80);
        cgb.write(0xFF12, 0xF0);
        cgb.write(0xFF13, 0x00);
        CHECK_EQ(int(cgb.apu().clock_phase()), 0);
        cgb.tick();  // double speed M-cycle = 2 base dots -> phase bit 1
        CHECK(cgb.apu().pulse_phase_bit());
        cgb.write(0xFF14, 0x87);  // inactive, phase 1: +8
        CHECK_EQ(cgb.apu().channel_timer(0), 1024 + 8);
        cgb.tick();  // phase bit 0, timer 1032 -> 1030
        CHECK(!cgb.apu().pulse_phase_bit());
        cgb.write(0xFF14, 0x87);  // active, phase 0: base|low + 6
        CHECK_EQ(cgb.apu().channel_timer(0), (1024 | (1030 & 3)) + 6);
        CHECK_EQ(cgb.apu().channel_timer(0), 1032);
    }
}

GB_TEST(round29_apu_trigger_phase_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/apu_trigger_phase_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (apu_trigger_phase_test.gb missing)");
    if (rom.empty()) return;
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.is_cgb());
    CHECK_MSG(run_until_serial(gb, "APU29OK", 120), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    // Raw PCM12 samples at the two check points (all values also in WRAM).
    for (int s = 0; s < 8; ++s) {
        CHECK_EQ(int(gb.read(uint16_t(0xC000 + s * 2))), 0);
        CHECK_EQ(int(gb.read(uint16_t(0xC001 + s * 2))), 8);
    }
    CHECK_EQ(int(gb.read(0xC020)), 0);
    CHECK_EQ(int(gb.read(0xC021)), 8);
    CHECK_EQ(int(gb.read(0xC022)), 8);
    CHECK_EQ(int(gb.read(0xC023)), 8);

    std::map<std::string, std::string> lines;
    {
        std::istringstream iss(serial_string(gb));
        std::string line;
        while (std::getline(iss, line)) {
            const size_t eq = line.find('=');
            if (eq != std::string::npos) {
                std::string key = line.substr(0, eq);
                std::string val = line.substr(eq + 1);
                if (key.size() == 2 && (key[0] == 'D' || key[0] == 'P')) {
                    lines[key] = val;
                }
            }
        }
    }
    for (int s = 0; s < 8; ++s) {
        const std::string key = std::string("D") + char('0' + s);
        CHECK_EQ(lines.count(key), size_t(1));
        CHECK_EQ(lines[key], std::string("000,008"));
    }
    CHECK_EQ(lines.count("P0"), size_t(1));
    CHECK_EQ(lines.count("P1"), size_t(1));
    CHECK_EQ(lines["P0"], std::string("000,008"));
    CHECK_EQ(lines["P1"], std::string("008,008"));
    CHECK_MSG(serial_string(gb).find("APU29OK") != std::string::npos, serial_string(gb));
    CHECK_MSG(serial_string(gb).find("APU29NO") == std::string::npos, serial_string(gb));
}

// ---------------------------------------------------------------------------
// 2. PPU mode 3: 36 ROM cases + direct SCX/SCY/WX/WY cross-product
// ---------------------------------------------------------------------------

GB_TEST(round29_ppu_mode3_30plus_cases) {
    // Direct cross-product: 8 SCX x 4 SCY x 7 WX x 3 WY x 2 LCDC = 1344
    // cases. Model formula: 172 + (SCX & 7) + window penalty, where the
    // window normally triggers on line 1 for WY <= 1 and WX <= 166, and the
    // penalty is 6 dots, or 5 dots for WX=0 with SCX%8 != 0 (one discard dot
    // shared). DMG WX=166 bug (round 35): line 1 shows the full window only
    // when WY=0 (the line is shifted down by one scanline; WY=1 starts at
    // line 2), and still costs the 6-dot window penalty plus SCX%8.
    const uint8_t scys[4] = {0, 1, 7, 255};
    const uint8_t wxs[7] = {0, 1, 7, 8, 15, 40, 166};
    int checked = 0;
    for (int lcdc_win = 0; lcdc_win < 2; ++lcdc_win) {
        const uint8_t lcdc = lcdc_win ? 0xB1 : 0x91;
        for (int scx = 0; scx < 8; ++scx) {
            for (uint8_t scy : scys) {
                for (uint8_t wx : wxs) {
                    for (int wy = 0; wy <= 2; ++wy) {
                        const bool win = lcdc_win &&
                            (wx == 166 ? wy == 0 : wy <= 1);
                        int expected = 172 + (scx & 7);
                        if (win) expected += (wx == 0 && (scx & 7) != 0) ? 5 : 6;
                        const int got = mode3_len_case(lcdc, uint8_t(scx), scy, wx,
                                                       uint8_t(wy));
                        CHECK_EQ(got, expected);
                        ++checked;
                    }
                }
            }
        }
    }
    CHECK_EQ(checked, 1344);

    // WX beyond the visible line never starts the window (WX=167 would start
    // at pixel_x=160, after the last pixel; 255 is even further out).
    for (uint8_t wx : {uint8_t(167), uint8_t(255)}) {
        CHECK_EQ(mode3_len_case(0xB1, 5, 0, wx, 0), 172 + 5);
        CHECK_EQ(mode3_len_case(0xB1, 0, 0, wx, 0), 172);
    }

    // DMG WX=166: WY=0 starts the full window on line 1 (with SCX fine
    // penalty); WY=1 does not start on line 1.
    CHECK_EQ(mode3_len_case(0xB1, 0, 0, 166, 0), 178);
    CHECK_EQ(mode3_len_case(0xB1, 7, 0, 166, 0), 185);
    CHECK_EQ(mode3_len_case(0xB1, 7, 0, 166, 1), 179);

    // Spot checks matching the extended test ROM's 36 fixed values (A..Z,a..j).
    CHECK_EQ(mode3_len_case(0x91, 0, 0, 0, 0), 172);
    CHECK_EQ(mode3_len_case(0x91, 7, 255, 0, 0), 179);
    CHECK_EQ(mode3_len_case(0xB1, 2, 0, 0, 0), 179);
    CHECK_EQ(mode3_len_case(0xB1, 7, 0, 0, 0), 184);
    CHECK_EQ(mode3_len_case(0xB1, 1, 0, 7, 0), 179);
    CHECK_EQ(mode3_len_case(0xB1, 7, 0, 7, 0), 185);
    CHECK_EQ(mode3_len_case(0xB1, 0, 0, 10, 0), 178);
    CHECK_EQ(mode3_len_case(0xB1, 7, 0, 10, 0), 185);
    CHECK_EQ(mode3_len_case(0xB1, 0, 0, 7, 0), 178);
}

// ---------------------------------------------------------------------------
// 3. HDMA/OAM side write: SameBoy phase model, no sub-dot share
// ---------------------------------------------------------------------------

GB_TEST(round29_hdma_oam_phase_model) {
    // SameBoy memory.c GB_hdma_run: while OAM DMA is active, an HDMA byte is
    // also written to OAM[src & 0xFF] when dma_cycles_modulo == 2 (normal
    // speed) or always in CGB double speed. No source documents a sub-dot
    // share beyond this 1-dot phase model, so none is implemented.
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty()) return;
    std::string error;

    auto run_case = [&](bool double_speed, int ticks) {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        CHECK(gb.is_cgb());
        gb.ppu().write_reg(0x40, 0x00);  // LCD off
        if (double_speed) {
            switch_double_speed(gb);
            CHECK(gb.double_speed());
        }
        for (int i = 0; i < 16; ++i) {
            gb.write(uint16_t(0xC050 + i), uint8_t(0x40 + i));
            gb.write(uint16_t(0xC200 + i), uint8_t(0x80 + i));
        }
        for (int i = 0; i < 0xA0; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        gb.write(0xFF51, 0xC0);
        gb.write(0xFF52, 0x50);  // source 0xC050, low byte 0x50 -> OAM[0x50..]
        gb.write(0xFF53, 0x98);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF55, 0x80);  // HBlank HDMA, 1 block; LCD off starts now
        gb.write(0xFF46, 0xC2);  // OAM DMA from 0xC200
        gb.tick();               // setup M-cycle (HDMA start delay + DMA delay)
        CHECK(gb.oam_dma_active());
        for (int i = 0; i < ticks; ++i) gb.tick();
        for (int i = 0; i < 16; ++i) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(0x50 + i))),
                     double_speed ? 0x40 + i : ((i & 1) == 0 ? 0x40 + i : 0xEE));
        }
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);  // HDMA block finished
        for (int i = 0; i < 16; ++i) {
            CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + i))), 0x40 + i);
        }
    };
    // Normal speed: 16 HDMA bytes take 8 M-cycles; even bytes (phase 2) alias.
    run_case(false, 8);
    // Double speed: 16 HDMA bytes take 16 M-cycles; every byte aliases.
    run_case(true, 16);
}

// ---------------------------------------------------------------------------
// 4. LCD-off glitches: test ROM and direct PPU checks
// ---------------------------------------------------------------------------

GB_TEST(round29_lcd_off_glitch_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/lcd_off_round29_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (lcd_off_round29_test.gb missing)");
    if (rom.empty()) return;
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK_MSG(run_until_serial(gb, "LCO29OK", 30), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_MSG(serial_string(gb).find("LCO29OK") != std::string::npos, serial_string(gb));
    CHECK_MSG(serial_string(gb).find("LCO29NO") == std::string::npos, serial_string(gb));

    // Direct PPU: while the LCD is off no frame completes, LY reads 0, STAT
    // mode bits read 0, the coincidence latch stays frozen, VRAM/OAM are free
    // and no STAT interrupt is requested.
    TestIrqSink irq;
    PPU ppu(&irq);
    ppu.reset(false, false, true);  // post-boot LCD on (LCDC=0x91)
    irq.clear();
    ppu.write_reg(0x45, 0x00);
    ppu.write_reg(0x40, 0x91);
    ppu.tick(456 + 100);  // line 1, mode 3 (LY=1, LYC=0 -> no match)
    CHECK_EQ(ppu.line(), 1);
    CHECK(!ppu.lyc_match());
    ppu.write_reg(0x45, 0x01);
    CHECK(ppu.lyc_match());
    ppu.write_reg(0x41, 0x78);
    irq.clear();
    ppu.write_reg(0x40, 0x00);  // LCD off during mode 3
    CHECK(!ppu.lcd_enabled());
    CHECK(ppu.lyc_match());  // frozen
    ppu.write_reg(0x45, 0x00);  // stored, comparison ignored
    CHECK(ppu.lyc_match());
    ppu.write_vram(0x8000, 0x5A);
    CHECK_EQ(int(ppu.read_vram(0x8000)), 0x5A);
    ppu.write_oam(0x10, 0x66);
    CHECK_EQ(int(ppu.read_oam(0x10)), 0x66);
    for (int i = 0; i < 2000; ++i) ppu.tick(1);
    CHECK_EQ(ppu.line(), 0);
    CHECK_EQ(ppu.dot(), 0);
    CHECK(!ppu.frame_complete());
    CHECK_EQ(int(ppu.mode()), 0);
    CHECK_EQ(int(ppu.read_reg(0x41) & 0x03), 0);
    CHECK(ppu.lyc_match());
    CHECK_EQ(irq.count, 0);
    ppu.write_reg(0x40, 0x91);  // LCD on refreshes comparison: LY=0 vs LYC=0
    CHECK(ppu.lyc_match());
    CHECK_EQ(ppu.line(), 0);
}

// ---------------------------------------------------------------------------
// 5. Save-state GB27 v6: APU phase byte, legacy resets, 300-frame round-trip
// ---------------------------------------------------------------------------

GB_TEST(round29_save_state_v3_phase_and_300_frame_roundtrip) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty()) return;
    std::string error;

    // Non-default APU phase (bit 1 set) in CGB double speed with a freshly
    // triggered CH1 (+8 delay).
    GameBoy gb;
    CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
    gb.ppu().write_reg(0x40, 0x00);
    switch_double_speed(gb);
    CHECK(gb.double_speed());
    gb.write(0xFF26, 0x00);
    gb.write(0xFF26, 0x80);
    gb.write(0xFF10, 0x00);
    gb.write(0xFF11, 0x80);
    gb.write(0xFF12, 0xF0);
    gb.write(0xFF13, 0x00);
    gb.tick();  // phase 2 (bit 1 set)
    CHECK(gb.apu().pulse_phase_bit());
    gb.write(0xFF14, 0x87);
    CHECK_EQ(gb.apu().channel_timer(0), 1024 + 8);

    const std::vector<uint8_t> blob = gb.save_state();
    size_t start = 0;
    uint32_t len = 0, ver = 0;
    char tag[4] = {};
    CHECK(find_extension(blob, start, len, ver, tag));
    CHECK((std::memcmp(tag, "GB27", 4) == 0));
    CHECK_EQ(ver, 10u);
    CHECK_EQ(len, 8352u + 5855u + 6u + 1u + 1u + 1u + 96u + 1u + 1u + 1u + 1u + 1u + 8u);
    CHECK_EQ(int(blob[size_t(start + 12 + len - 112)]), 2);  // clock_phase_ (before later tail bytes)

    GameBoy copy;
    CHECK_MSG(copy.load_rom(cgb_rom, &error), error);
    CHECK_MSG(copy.load_state(blob, &error), error);
    CHECK(copy.save_state() == blob);
    CHECK(copy.double_speed());
    CHECK_EQ(int(copy.apu().clock_phase()), 2);
    CHECK(copy.apu().pulse_phase_bit());
    CHECK_EQ(copy.apu().channel_timer(0), 1024 + 8);

    // Old v5 fixture still loads and starts with phase 0.
    const std::vector<uint8_t> fixture = read_file("tests/fixtures/round12_v5_state.bin");
    CHECK_MSG(!fixture.empty(), "round12_v5_state.bin fixture missing");
    if (!fixture.empty()) {
        const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
        CHECK_MSG(!dmg_rom.empty(), "run `make roms` first");
        if (!dmg_rom.empty()) {
            GameBoy old5;
            CHECK_MSG(old5.load_rom(dmg_rom, &error), error);
            CHECK_MSG(old5.load_state(fixture, &error), error);
            CHECK_EQ(int(old5.apu().clock_phase()), 0);
            CHECK(!old5.apu().pulse_phase_bit());
        }
    }

    // 300-frame exact round-trip from the double-speed state with the phase
    // bit set: complete save-state (APU phase, timers, PPU/APU pipeline and
    // framebuffer) stays byte-identical.
    GameBoy a;
    CHECK_MSG(a.load_rom(cgb_rom, &error), error);
    CHECK_MSG(a.load_state(blob, &error), error);
    GameBoy b;
    CHECK_MSG(b.load_rom(cgb_rom, &error), error);
    CHECK_MSG(b.load_state(blob, &error), error);
    for (int i = 0; i < 300; ++i) {
        a.run_frame();
        b.run_frame();
    }
    CHECK(a.save_state() == b.save_state());
    CHECK((std::memcmp(a.framebuffer(), b.framebuffer(),
                       160 * 144 * sizeof(uint32_t)) == 0));
    CHECK_EQ(a.audio_samples().size(), b.audio_samples().size());
}
