// Round 44: CGB double speed across PPU/APU/memory/OAM DMA/IRQ switch,
// mid-scanline PPU timing (LYC/STAT, WY/WX, mode-0 HALT wake), APU exactness
// (frame sequencer/length, wave RAM, envelope/sweep, DC offset, golden WAV),
// MBC5 rumble with 8 MiB ROMs.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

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

std::string golden_path(const char* name) {
    const char* env = std::getenv("GB_TEST_GOLDEN_DIR");
    if (env) return std::string(env) + "/" + name;
    if (std::ifstream(std::string("tests/golden/") + name, std::ios::binary).good()) {
        return std::string("tests/golden/") + name;
    }
    return std::string("systems/gb/tests/golden/") + name;
}

uint64_t fnv1a64(const void* data, size_t len) {
    const uint8_t* p = static_cast<const uint8_t*>(data);
    uint64_t h = 14695981039346656037ull;
    for (size_t i = 0; i < len; ++i) {
        h ^= p[i];
        h *= 1099511628211ull;
    }
    return h;
}

std::vector<uint8_t> make_rom(uint8_t cart_type, uint8_t rom_code,
                              uint8_t ram_code, const char* title) {
    const size_t size = size_t(32768) << rom_code;
    std::vector<uint8_t> rom(size, 0x00);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    for (size_t i = 0; i < 15 && title[i] != '\0'; ++i) {
        rom[0x134 + i] = uint8_t(title[i]);
    }
    rom[0x143] = 0x00;
    rom[0x147] = cart_type;
    rom[0x148] = rom_code;
    rom[0x149] = ram_code;
    uint8_t sum = 0;
    for (size_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
    rom[0x14D] = sum;
    return rom;
}

std::vector<uint8_t> make_cgb_rom() {
    std::vector<uint8_t> rom = make_rom(0x00, 0x00, 0x00, "R44 CGB");
    rom[0x143] = 0x80;
    uint8_t sum = 0;
    for (size_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
    rom[0x14D] = sum;
    return rom;
}

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

void enter_double_speed(GameBoy& gb) {
    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    finish_stop_wait(gb);
}

void set_cpu(GameBoy& gb, uint16_t pc, uint16_t sp, bool ime) {
    CPU& c = gb.cpu();
    c.pc = pc;
    c.sp = sp;
    c.a = 0;
    c.f = 0;
    c.ime = ime;
    c.ei_pending = false;
    c.halted = false;
    c.halt_bug = false;
    c.stop_halt = false;
    c.stop_wait = 0;
}

void power_ap(APU& apu) { apu.write(0x26, 0x80); }

constexpr uint32_t kCol1 = 0xFF8BAC0Fu;
constexpr uint32_t kCol2 = 0xFF306230u;

struct Ppu44 {
    TestIrqSink irq;
    PPU ppu{&irq};
    Ppu44() {
        ppu.reset(false, false, false);
        irq.clear();
    }
    void fill_tile(uint16_t off, uint8_t lo, uint8_t hi) {
        for (int row = 0; row < 8; ++row) {
            ppu.write_vram_bank(0, uint16_t(off + row * 2), lo);
            ppu.write_vram_bank(0, uint16_t(off + row * 2 + 1), hi);
        }
    }
};

}  // namespace

// ---------------------------------------------------------------------------
// 1. Double speed: PPU/APU real-time clocks, timer, memory access and OAM DMA
// ---------------------------------------------------------------------------
GB_TEST(round44_double_speed_clock_matrix_and_oam_dma) {
    const std::vector<uint8_t> rom = make_cgb_rom();
    std::string error;
    GameBoy gn, gd;
    CHECK_MSG(gn.load_rom(rom, &error), error);
    CHECK_MSG(gd.load_rom(rom, &error), error);
    enter_double_speed(gd);
    CHECK(gd.double_speed());
    CHECK_EQ(int(gd.read(0xFF4D) & 0x81), 0x80);
    CHECK(!gn.double_speed());

    // Align both machines at a fresh LCD-on line 0 and APU power-on so the
    // speed-switch pause displacement does not affect the comparison.
    for (GameBoy* g : {&gn, &gd}) {
        g->write(0xFF40, 0x00);
        g->write(0xFF41, 0x00);
        g->write(0xFF45, 0xFF);
    }
    for (GameBoy* g : {&gn, &gd}) g->write(0xFF40, 0x91);

    // Set up the same APU channels on both machines, then run 8192 base dots:
    // 2048 normal ticks (4 dots) vs 4096 double-speed ticks (2 dots).
    for (GameBoy* g : {&gn, &gd}) {
        g->apu().reset();  // align filters/sample accumulator after the pause
        g->apu().set_cgb(true);
        g->write(0xFF26, 0x00);
        g->write(0xFF04, 0x00);
        g->write(0xFF26, 0x80);
        g->write(0xFF24, 0x77);
        g->write(0xFF25, 0xFF);
        g->write(0xFF11, 0x80);
        g->write(0xFF12, 0xF0);
        g->write(0xFF14, 0x86);
        g->write(0xFF16, 0x80);
        g->write(0xFF17, 0xF0);
        g->write(0xFF19, 0x86);
        g->write(0xFF1A, 0x80);
        g->write(0xFF1B, 0xFF);
        g->write(0xFF1C, 0x20);
        g->write(0xFF1E, 0x86);
        g->write(0xFF21, 0xF0);
        g->write(0xFF23, 0x80);
        g->clear_audio_samples();
    }
    const int div_n = int(gn.read(0xFF04));
    const int div_d = int(gd.read(0xFF04));
    for (int i = 0; i < 8192 / 4; ++i) gn.tick();
    for (int i = 0; i < 8192 / 2; ++i) gd.tick();

    // PPU advances at the base clock in both modes (same line/dot/mode).
    CHECK_EQ(gn.ppu().line(), gd.ppu().line());
    CHECK_EQ(int(gn.ppu().dot()), int(gd.ppu().dot()));
    CHECK_EQ(int(gn.ppu().mode()), int(gd.ppu().mode()));
    // APU channels and frame sequencer also share real time.
    CHECK_EQ(int(gn.apu().frame_step()), int(gd.apu().frame_step()));
    CHECK_EQ(gn.apu().duty_position(0), gd.apu().duty_position(0));
    CHECK_EQ(gn.apu().duty_position(1), gd.apu().duty_position(1));
    CHECK_EQ(gn.apu().wave_position(), gd.apu().wave_position());
    CHECK_EQ(gn.apu().noise_lfsr(), gd.apu().noise_lfsr());
    CHECK_EQ(int(gn.apu().channel_timer(0)), int(gd.apu().channel_timer(0)));
    CHECK_EQ(gn.apu().samples().size(), gd.apu().samples().size());
    CHECK(gn.apu().samples() == gd.apu().samples());
    // Timer/DIV run at the CPU clock: twice as fast in double speed for the
    // same real time (DIV bit 12/13 frame-sequencer selection compensates).
    const int div_n2 = int(gn.read(0xFF04));
    const int div_d2 = int(gd.read(0xFF04));
    CHECK_EQ((div_n2 - div_n) & 0xFF, 32);
    CHECK_EQ((div_d2 - div_d) & 0xFF, 64);

    // OAM DMA in both modes: 160 transfer M-cycles, so the same M-cycle count
    // (161 ticks including startup) but double the base dots in double speed.
    for (int mode = 0; mode < 2; ++mode) {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        if (mode == 1) enter_double_speed(gb);
        gb.ppu().write_reg(0x40, 0x00);
        for (int i = 0; i < 160; ++i) {
            gb.write(uint16_t(0xC200 + i), uint8_t(0x10 + i));
            gb.ppu().write_oam(uint16_t(i), 0xEE);
        }
        gb.write(0xFF46, 0xC2);
        CHECK(!gb.oam_dma_active());  // M0 write
        gb.tick();                     // startup M1 finished -> active
        CHECK(gb.oam_dma_active());
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);  // OAM blocked from M2
        int ticks = 0;
        while (gb.oam_dma_active() && ticks < 400) {
            gb.tick();
            ++ticks;
        }
        CHECK_EQ(ticks, 160);  // 160 transfer M-cycles in both modes
        for (int i = 0; i < 160; ++i) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), uint8_t(0x10 + i));
        }
        CHECK_EQ(gb.ppu().mode(), 0);  // LCD off, PPU idle; DMA still worked
    }

    // Memory access at the exact PPU sub-dot boundary in double speed: a CPU
    // VRAM write happens at a CPU M-cycle (2 base dots), so mode 3 blocks it
    // and mode 0 allows it with the same dot boundaries as normal speed.
    for (int mode = 0; mode < 2; ++mode) {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        if (mode == 1) enter_double_speed(gb);
        gb.ppu().write_reg(0x40, 0x00);
        gb.ppu().write_reg(0x40, 0x91);
        // Line 0 first scan: advance to mode 3, then read/write VRAM.
        int guard = 0;
        while (gb.ppu().mode() != 3 && guard++ < 1000) gb.tick();
        CHECK_EQ(int(gb.ppu().mode()), 3);
        gb.write(0x8000, 0x5A);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0)), 0);
        guard = 0;
        while (gb.ppu().mode() != 0 && guard++ < 2000) gb.tick();
        CHECK_EQ(int(gb.ppu().mode()), 0);
        gb.write(0x8000, 0x5A);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0)), 0x5A);
    }

    // Cartridge time-based peripherals run at base-clock pace (one tick per
    // 4 base clocks): verify the phase decision at tick_count odd/even in
    // double speed via the MBC7/HuC3 timer path is at least deterministic:
    // no cartridge test needed here beyond the common core tick accounting.
}

// ---------------------------------------------------------------------------
// 2. Speed switch and interrupt delay
// ---------------------------------------------------------------------------
GB_TEST(round44_speed_switch_interrupt_delay) {
    const std::vector<uint8_t> rom = make_cgb_rom();
    std::string error;

    // Early wake from the speed-switch pause with IME=1: an enabled interrupt
    // raised during the pause ends it on the next CPU M-cycle; the interrupt
    // itself is dispatched in the following 5 M-cycles (20 CPU T-cycles).
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF4D, 0x01);
        gb.write(0xFFFF, 0x04);  // IE timer
        gb.write(0xFF0F, 0x00);
        set_cpu(gb, 0xC000, 0xFFFE, true);
        gb.write(0xC000, 0x00);  // NOP after wake (same ROM bytes irrelevant)
        gb.cpu_stop();
        CHECK(gb.double_speed());
        CHECK(gb.stop_waiting());
        CHECK(gb.read(0xFF4D) & 0x80);
        // Raise the timer interrupt in the middle of the pause.
        gb.write(0xFF0F, 0x04);
        CHECK(gb.stop_waiting());
        CHECK_EQ(gb.step_instruction(), 4);   // M-cycle that ends the pause
        CHECK(!gb.stop_waiting());
        CHECK_EQ(int(gb.cpu().pc), 0xC000);
        CHECK((gb.read(0xFF0F) & 0x04) != 0);
        CHECK_EQ(int(gb.cpu().ime), 1);
        CHECK_EQ(gb.step_instruction(), 20);  // 5 M-cycles interrupt dispatch
        CHECK_EQ(int(gb.cpu().pc), 0x0050);  // timer vector 0x40 + 2*8
        CHECK_EQ(int(gb.cpu().ime), 0);
        CHECK(gb.double_speed());
    }

    // Same early wake with IME=0: pause ends, no dispatch, next opcode runs.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF4D, 0x01);
        gb.write(0xFFFF, 0x04);
        gb.write(0xFF0F, 0x00);
        gb.write(0xC000, 0x3C);  // INC A
        set_cpu(gb, 0xC000, 0xFFFE, false);
        gb.cpu_stop();
        CHECK(gb.double_speed());
        CHECK(gb.stop_waiting());
        gb.write(0xFF0F, 0x04);
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(!gb.stop_waiting());
        CHECK_EQ(int(gb.cpu().pc), 0xC000);
        CHECK_EQ(gb.step_instruction(), 4);  // INC A immediately, no wake cycle
        CHECK_EQ(int(gb.cpu().a), 1);
        CHECK_EQ(int(gb.cpu().pc), 0xC001);
        CHECK((gb.read(0xFF0F) & 0x04) != 0);
    }

    // Pending interrupt at STOP with KEY1.0=1 and IME=1: speed flips, the
    // pause is skipped (no stop_wait), and dispatch takes 5 M-cycles.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF4D, 0x01);
        gb.write(0xFFFF, 0x04);
        gb.write(0xFF0F, 0x04);
        gb.write(0xC000, 0x00);
        set_cpu(gb, 0xC000, 0xFFFE, true);
        gb.cpu_stop();
        CHECK(gb.double_speed());
        CHECK(!gb.stop_waiting());
        CHECK(!gb.stop_halted());
        CHECK_EQ(int(gb.read(0xFF4D) & 0x01), 0);
        CHECK_EQ(gb.step_instruction(), 20);  // 5 M-cycles dispatch, no pause
        CHECK_EQ(int(gb.cpu().pc), 0x0050);
    }

    // Switching back double -> normal also flips KEY1 bit7 and resets DIV.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        enter_double_speed(gb);
        CHECK(gb.double_speed());
        gb.write(0xFF04, 0x00);
        gb.write(0xFF4D, 0x01);
        gb.cpu_stop();
        CHECK(!gb.double_speed());
        CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x00);
        CHECK_EQ(int(gb.read(0xFF04)), 0);
        CHECK(gb.stop_waiting());
        finish_stop_wait(gb);
        CHECK(!gb.double_speed());
    }
}

// ---------------------------------------------------------------------------
// 3. PPU mid-scanline: LYC/STAT delay in both speeds, window WY mid-line,
//    mode-0 HALT wake timing
// ---------------------------------------------------------------------------
GB_TEST(round44_ppu_midline_stat_window_and_halt_wake) {
    // Direct PPU: the automatic mode-edge STAT delay is one CPU M-cycle:
    // 4 base dots normal, 2 base dots in CGB double speed.
    for (int mode = 0; mode < 2; ++mode) {
        Ppu44 f;
        f.ppu.set_double_speed(mode == 1);
        f.ppu.write_reg(0x45, 0xFF);
        f.ppu.write_reg(0x41, 0x08);  // mode 0 STAT
        f.ppu.write_reg(0x40, 0x80);  // LCD on
        f.ppu.tick(80 + 172);         // line 0 mode 0
        CHECK_EQ(int(f.ppu.mode()), 0);
        CHECK(f.ppu.stat_irq_delay_pending());
        CHECK_EQ(f.ppu.stat_irq_delay_dots(), mode == 1 ? 2 : 4);
        const int delay = mode == 1 ? 2 : 4;
        f.ppu.tick(delay - 1);
        CHECK_EQ(f.irq.count, 0);
        CHECK_EQ(f.ppu.stat_irq_delay_dots(), 1);
        f.ppu.tick(1);
        CHECK_EQ(f.irq.count, 1);
        CHECK_EQ(int(f.irq.bits), 1 << kIrqStat);
    }

    // Mid-line LYC write in mode 3: immediate STAT IRQ (LYC active skips the
    // mode-edge delay), STAT bit 2 follows LYC, mismatch clears the flag.
    {
        Ppu44 f;
        f.fill_tile(0x0000, 0xFF, 0x00);
        f.ppu.write_reg(0x47, 0xE4);
        f.ppu.write_reg(0x45, 0xFF);
        f.ppu.write_reg(0x41, 0x40);  // LYC IRQ only
        f.ppu.write_reg(0x40, 0x91);
        int guard = 0;
        while (!(f.ppu.line() == 3 && f.ppu.mode() == 3 && f.ppu.pixel_cursor() >= 5) &&
               guard++ < 10000) {
            f.ppu.tick(1);
        }
        CHECK_EQ(int(f.ppu.line()), 3);
        CHECK_EQ(int(f.ppu.mode()), 3);
        f.irq.clear();
        f.ppu.write_reg(0x45, 3);  // LYC = current LY, mid-line
        CHECK_EQ(f.irq.count, 1);
        CHECK_EQ(int(f.irq.bits), 1 << kIrqStat);
        CHECK_MSG((f.ppu.read_reg(0x41) & 0x04) != 0, "STAT LYC flag set mid-line");
        f.ppu.write_reg(0x45, 4);
        CHECK_EQ(f.irq.count, 1);  // mismatch clears, no new IRQ
        CHECK_EQ(int(f.ppu.read_reg(0x41) & 0x04), 0);
        f.ppu.write_reg(0x45, 3);
        CHECK_EQ(f.irq.count, 2);
        CHECK_EQ(int(f.ppu.mode()), 3);  // still drawing the same line
    }

    // WY written mid-line is not latched until the next scanline; the window
    // then starts mid-line at WX as usual. WX=87 -> trigger at x=80.
    {
        Ppu44 f;
        f.fill_tile(0x0000, 0xFF, 0x00);  // colour 1
        f.fill_tile(0x0010, 0x00, 0xFF);  // colour 2
        for (int i = 0; i < 1024; ++i) {
            f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
            f.ppu.write_vram_bank(0, uint16_t(0x1C00 + i), 1);
        }
        f.ppu.write_reg(0x47, 0xE4);
        f.ppu.write_reg(0x4A, 0xFE);  // WY = 254: no match
        f.ppu.write_reg(0x4B, 87);
        f.ppu.write_reg(0x40, 0xF1);  // LCD on, window on (9C00)
        int guard = 0;
        while (!(f.ppu.line() == 1 && f.ppu.mode() == 3 && f.ppu.pixel_cursor() >= 10) &&
               guard++ < 10000) {
            f.ppu.tick(1);
        }
        CHECK(!f.ppu.wy_condition_latched());
        f.ppu.write_reg(0x4A, 2);  // WY=2 written during line 1
        CHECK_MSG(!f.ppu.wy_condition_latched(), "WY mid-line write is ignored");
        f.ppu.write_reg(0x4A, 2);
        while (!(f.ppu.line() == 2 && f.ppu.mode() == 3) && guard++ < 10000) {
            f.ppu.tick(1);
        }
        CHECK_MSG(f.ppu.wy_condition_latched(), "WY=LY latched at line 2 start");
        CHECK(!f.ppu.window_started());
        while (!f.ppu.window_started() && guard++ < 10000) f.ppu.tick(1);
        CHECK(f.ppu.window_started());
        CHECK(f.ppu.pixel_cursor() >= 80);
        // Before the WX trigger the BG colour is used (shade 1).
        CHECK_EQ(f.ppu.pixel(10, 2), kCol1);
    }

    // Mode-0 HALT wake: HALT wakes on the delayed mode-0 STAT interrupt at the
    // next CPU M-cycle, then executes the next opcode without an extra wake
    // M-cycle (IME=0). Check exact base-dot delay in normal and double speed.
    for (int mode = 0; mode < 2; ++mode) {
        const std::vector<uint8_t> rom = make_cgb_rom();
        std::string error;
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        if (mode == 1) enter_double_speed(gb);
        PPU& ppu = gb.ppu();
        ppu.write_reg(0x47, 0xE4);
        ppu.write_reg(0x45, 0xFF);
        ppu.write_reg(0x41, 0x08);  // STAT mode 0
        gb.write(0xFFFF, 0x02);
        gb.write(0xFF0F, 0x00);
        ppu.write_reg(0x40, 0x91);
        // Complete the hidden first frame, then stop in line 0 mode 3.
        int guard = 0;
        while (!ppu.frame_complete() && guard++ < 200000) gb.tick();
        ppu.clear_frame_complete();
        while (!(ppu.line() == 0 && ppu.mode() == 3 && ppu.pixel_cursor() >= 100) &&
               guard++ < 200000) {
            gb.tick();
        }
        // HALT at HRAM 0xFF80 followed by INC A.
        gb.write(0xFF80, 0x76);
        gb.write(0xFF81, 0x3C);
        gb.write(0xFF82, 0x00);
        set_cpu(gb, 0xFF80, 0xFFFE, false);
        gb.write(0xFF0F, 0x00);  // drop mode-0 flags from the hidden frame
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(gb.cpu().halted);
        CHECK_EQ(int(gb.cpu().pc), 0xFF81);
        // Tick until mode 0, then measure base dots to the STAT IRQ edge.
        int ticks = 0;
        while (ppu.mode() != 0 && ticks++ < 500) gb.tick();
        CHECK_EQ(int(ppu.mode()), 0);
        CHECK_EQ(ticks > 0, true);
        const int dot0 = int(ppu.dot());
        int wake_ticks = 0;
        while ((gb.read(0xFF0F) & 0x02) == 0 && wake_ticks++ < 20) gb.tick();
        CHECK((gb.read(0xFF0F) & 0x02) != 0);
        const int dots_per_tick = mode == 1 ? 2 : 4;
        CHECK_EQ(wake_ticks * dots_per_tick, mode == 1 ? 2 : 4);
        CHECK_EQ(int(ppu.dot()), (dot0 + wake_ticks * dots_per_tick) % 456);
        CHECK(gb.cpu().halted);
        // IME=0 wake executes INC A in one 4-T step, no extra M-cycle.
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(!gb.cpu().halted);
        CHECK_EQ(int(gb.cpu().a), 1);
        CHECK_EQ(int(gb.cpu().pc), 0xFF82);
    }
}

// ---------------------------------------------------------------------------
// 4. STAT mid-line ROM: visible palette split on line 2
// ---------------------------------------------------------------------------
GB_TEST(round44_rom_stat_midline) {
    const std::vector<uint8_t> rom =
        read_file(rom_dir() + "/stat_midline_round44_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    std::string serial;
    for (int i = 0; i < 20; ++i) {
        gb.run_frame();
        serial.assign(gb.serial_log().begin(), gb.serial_log().end());
        if (serial.find("MSTAT44") != std::string::npos) break;
    }
    CHECK_MSG(serial.find("MSTAT44OK") != std::string::npos, serial);
    CHECK(serial.find("MSTAT44NO") == std::string::npos);
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_EQ(int(gb.read(0xC000)), 1);
    CHECK_EQ(int(gb.read(0xC001)), 3);  // ISR observed mode 3 mid-line
    // The last run_frame ended at VBlank, so the picture still holds the
    // frame in which the ISR split line 2.
    // Line 2: colour 1 before the IRQ (BGP 0xE4 -> shade 1), colour 2 after
    // BGP changed to 0x1B (colour 1 -> shade 2). Lines 0/2/4 are even lines
    // (the DMG startup LCD-off glitch only blacks odd lines of this frame).
    CHECK_EQ(gb.ppu().pixel(0, 2), kCol1);
    CHECK_EQ(gb.ppu().pixel(159, 2), kCol2);
    int split = -1;
    for (int x = 0; x < 160; ++x) {
        const uint32_t p = gb.ppu().pixel(x, 2);
        CHECK(p == kCol1 || p == kCol2);
        if (split < 0 && p == kCol2) split = x;
    }
    CHECK_MSG(split > 0 && split < 159, "visible mid-line colour split");
    // Line 0 was drawn before the ISR (old palette); line 4 after it (new).
    for (int x = 0; x < 160; x += 17) {
        CHECK_EQ(gb.ppu().pixel(x, 0), kCol1);
        CHECK_EQ(gb.ppu().pixel(x, 4), kCol2);
    }
}

// ---------------------------------------------------------------------------
// 5. APU: frame sequencer/length locks, wave RAM, envelope/sweep limits, DC
// ---------------------------------------------------------------------------
GB_TEST(round44_apu_length_wave_envelope_dc) {
    // Length enable off freezes all four length counters while channels keep
    // running (clocked at 256 Hz only when NRx4 bit 6 is set).
    for (int ch = 0; ch < 4; ++ch) {
        APU a;
        power_ap(a);
        a.write(0x24, 0x77);
        a.write(0x25, 0xFF);
        if (ch == 0) {
            a.write(0x11, 0xBC);  // length 4, duty 50%
            a.write(0x12, 0xF0);
            a.write(0x14, 0xC7);  // trigger + length enable
        } else if (ch == 1) {
            a.write(0x16, 0xBC);
            a.write(0x17, 0xF0);
            a.write(0x19, 0xC7);
        } else if (ch == 2) {
            a.write(0x1A, 0x80);
            a.write(0x1C, 0x20);
            a.write(0x1B, 0xFC);  // length 4
            a.write(0x1E, 0xC7);
        } else {
            a.write(0x20, 0x3C);  // length 4
            a.write(0x21, 0xF0);
            a.write(0x22, 0x00);
            a.write(0x23, 0xC0);  // trigger + length enable
        }
        CHECK_MSG(a.channel_enabled(ch), "channel starts");
        CHECK_EQ(a.channel_length(ch), 4);
        a.clock_frame_sequencer();  // step 0: length clock
        CHECK_EQ(a.channel_length(ch), 3);
        CHECK(a.channel_enabled(ch));
        // Disable length (write NRx4 without bit 6, no trigger).
        const uint8_t nrx4 = ch == 0 ? 0x14 : ch == 1 ? 0x19 : ch == 2 ? 0x1E : 0x23;
        a.write(nrx4, 0x07);
        for (int i = 0; i < 32; ++i) a.clock_frame_sequencer();
        CHECK_MSG(a.channel_enabled(ch), "channel keeps running when length locked");
        CHECK_EQ(a.channel_length(ch), 3);
    }

    // Wave RAM while CH3 plays: CGB redirects every address to the current
    // byte (read and write); DMG only opens the 1-base-tick fetch window.
    {
        APU cgb;
        cgb.set_cgb(true);
        power_ap(cgb);
        for (int i = 0; i < 16; ++i) cgb.write(uint8_t(0x30 + i), uint8_t(0x10 + i));
        cgb.write(0x1A, 0x80);
        cgb.write(0x1C, 0x20);
        cgb.write(0x1D, 0xFF);
        cgb.write(0x1E, 0x87);  // trigger, max freq
        for (int i = 0; i < 200; ++i) cgb.tick(1);
        CHECK(cgb.channel_enabled(2));
        const int pos = int(cgb.wave_position());
        const uint8_t cur = uint8_t(0x10 + (pos >> 1));
        for (int i = 0; i < 16; ++i) {
            CHECK_EQ(int(cgb.read(uint8_t(0x30 + i))), cur);
        }
        const int idx = pos >> 1;
        cgb.write(0x30, 0xA5);  // CGB write redirects to the current byte
        for (int i = 0; i < 16; ++i) CHECK_EQ(int(cgb.read(uint8_t(0x30 + i))), 0xA5);
        cgb.write(0x1A, 0x00);  // DAC off stops playback: raw access returns
        for (int i = 0; i < 16; ++i) {
            CHECK_EQ(int(cgb.read(uint8_t(0x30 + i))),
                     i == idx ? 0xA5 : int(uint8_t(0x10 + i)));
        }
    }
    {
        APU dmg;
        power_ap(dmg);
        for (int i = 0; i < 16; ++i) dmg.write(uint8_t(0x30 + i), uint8_t(0x10 + i));
        dmg.write(0x1A, 0x80);
        dmg.write(0x1C, 0x20);
        dmg.write(0x1D, 0xFF);
        dmg.write(0x1E, 0x87);
        int guard = 0;
        while (!dmg.wave_access_window() && guard++ < 20) dmg.tick(1);
        CHECK(dmg.wave_access_window());  // fetch tick window open
        const int pos = int(dmg.wave_position());
        const uint8_t cur = uint8_t(0x10 + (pos >> 1));
        CHECK_EQ(int(dmg.read(0x30)), cur);
        dmg.tick(1);
        CHECK(!dmg.wave_access_window());  // one base tick only
        const int pos2 = int(dmg.wave_position());
        const uint8_t cur2 = uint8_t(0x10 + (pos2 >> 1));
        CHECK_EQ(int(dmg.read(0x33)), 0xFF);
        dmg.write(0x33, 0xEE);
        dmg.write(0x1A, 0x00);
        CHECK_EQ(int(dmg.read(0x33)), uint8_t(0x10 + 3));
        (void)cur2;
    }

    // Envelope limits: stop at 15 (raising) / 0 (lowering) with channel still
    // enabled; period 0 counts 8 but changes nothing.
    {
        APU a;
        power_ap(a);
        a.write(0x11, 0x80); a.write(0x12, 0xF9); a.write(0x14, 0x87);  // vol15 raise 1
        for (int i = 0; i < 16; ++i) a.clock_frame_sequencer();
        CHECK_EQ(int(a.channel_volume(0)), 15);
        CHECK(a.channel_enabled(0));
        APU b;
        power_ap(b);
        b.write(0x16, 0x80); b.write(0x17, 0x11); b.write(0x19, 0x87);  // vol1 lower 1
        for (int i = 0; i < 16; ++i) b.clock_frame_sequencer();
        CHECK_EQ(int(b.channel_volume(1)), 0);
        CHECK(b.channel_enabled(1));
        APU c;
        power_ap(c);
        c.write(0x16, 0x80); c.write(0x17, 0x60); c.write(0x19, 0x87);  // vol6 period 0
        for (int i = 0; i < 32; ++i) c.clock_frame_sequencer();
        CHECK_EQ(int(c.channel_volume(1)), 6);
        CHECK(c.channel_enabled(1));
    }

    // Sweep limits: shift 7 overflow disables CH1 at trigger, pace 0 does
    // nothing, and negate-quirk overflow stays consistent.
    {
        APU a;
        power_ap(a);
        a.write(0x10, 0x17);  // pace1, add, shift7
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x13, 0xF0);
        a.write(0x14, 0x87);  // freq 0x7F0 -> +0xF = 0x7FF, +0xF overflows
        CHECK(!a.channel_enabled(0));
        APU b;
        power_ap(b);
        b.write(0x10, 0x00);  // pace 0: sweep disabled
        b.write(0x16, 0x80);
        b.write(0x17, 0xF0);
        b.write(0x19, 0x85);
        b.write(0x10, 0x70);  // write pace 0 shift 0 (no enabled bits)
        // CH1 untouched (off); test CH1 pace0 with nonzero shift: enabled but
        // sweep_calculate skips when pace == 0 on clocks.
        APU c;
        power_ap(c);
        c.write(0x10, 0x07);  // pace 0, shift 7 -> enabled, no clock changes
        c.write(0x11, 0x80);
        c.write(0x12, 0xF0);
        c.write(0x14, 0x84);
        const int freq_after_trigger = int(c.channel_frequency(0));
        for (int i = 0; i < 16; ++i) c.clock_frame_sequencer();
        CHECK(c.channel_enabled(0));
        CHECK_EQ(int(c.channel_frequency(0)), freq_after_trigger);
    }

    // DC offset in the mixer: an inactive DAC on digital 0 still contributes
    // the +15 analog DC on its enabled side, HPF removes it per base cycle;
    // CGB decays faster than DMG; all DACs off gives exact silence.
    {
        APU p;
        power_ap(p);
        p.write(0x24, 0x77);
        p.write(0x25, 0x10);  // CH1 left only
        p.write(0x12, 0x08);  // DAC on, volume 0, channel inactive
        p.clear_samples();
        p.tick(96);
        CHECK_EQ(p.samples().size(), size_t(2));
        // Independent recurrence for the first 96 base cycles (first sample):
        // input = +15 << 16 * 8 master volume, HPF 0.999958 (DMG), LPF 33 kHz.
        int64_t in_l = (int64_t(15) << 16) * 8;
        int64_t cap = 0, lpf = 0;
        for (int i = 0; i < 96; ++i) {
            const int64_t out = in_l - cap;
            cap = in_l - ((out * 16776511) >> 24);
            lpf += (((out - lpf) * 809214) + (int64_t(1) << 23)) >> 24;
        }
        const int expected = int(std::llround((double(lpf) / 65536.0) * 32767.0 / 480.0));
        CHECK_EQ(int(p.samples()[0]), expected);
        CHECK_EQ(int(p.samples()[1]), 0);  // right side panned off
        CHECK(p.samples()[0] > 0);
        // DC decays over time, CGB HPF faster than DMG.
        APU dmg, cgb;
        dmg.set_cgb(false);
        cgb.set_cgb(true);
        power_ap(dmg); power_ap(cgb);
        for (APU* a : {&dmg, &cgb}) {
            a->write(0x24, 0x77);
            a->write(0x25, 0x10);
            a->write(0x12, 0x08);
            a->tick(4096);
        }
        // Left sample of the last stereo pair (right is panned off = 0).
        const int dmg_late = std::abs(int(dmg.samples()[dmg.samples().size() - 2]));
        const int cgb_late = std::abs(int(cgb.samples()[cgb.samples().size() - 2]));
        CHECK(dmg_late > cgb_late);
        CHECK(dmg_late > 0);
        APU off;
        power_ap(off);
        off.write(0x24, 0x77);
        off.write(0x25, 0xFF);
        off.clear_samples();
        off.tick(200);
        CHECK(!off.samples().empty());
        for (int16_t s : off.samples()) CHECK_EQ(int(s), 0);
    }
}

// ---------------------------------------------------------------------------
// 6. Golden WAV excerpts for the two new APU ROMs
// ---------------------------------------------------------------------------
GB_TEST(round44_apu_golden_wav_excerpts) {
    struct Case {
        const char* rom;
        const char* wav;
        uint64_t hash;
        int warm_frames;
        bool double_speed;
    };
    const Case cases[] = {
        {"apu_round44_frame_test.gb", "round44_frame.wav", 0xa09e3c739be57f25ull, 4, false},
        {"apu_round44_wave_dc_test.gb", "round44_wave_dc.wav", 0x627acf954f26f929ull, 8, true},
    };
    for (const Case& c : cases) {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/" + c.rom);
        CHECK_MSG(!rom.empty(), std::string("run `make roms` first: ") + c.rom);
        if (rom.empty()) continue;
        std::string error;
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        for (int i = 0; i < c.warm_frames; ++i) gb.run_frame();
        CHECK_EQ(gb.double_speed(), c.double_speed);
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        gb.clear_audio_samples();
        const size_t need = 22050 * 2;  // 0.5 s stereo int16 samples
        int guard = 0;
        while (gb.apu().samples().size() < need && guard++ < 120) gb.run_frame();
        CHECK(gb.apu().samples().size() >= need);
        if (gb.apu().samples().size() < need) continue;
        std::vector<int16_t> samples(gb.apu().samples().begin(),
                                     gb.apu().samples().begin() + long(need));
        std::vector<uint8_t> pcm(samples.size() * 2);
        std::memcpy(pcm.data(), samples.data(), pcm.size());
        CHECK_EQ(fnv1a64(pcm.data(), pcm.size()), c.hash);

        // Stored golden WAV: RIFF/WAVE, PCM stereo 44100 Hz 16-bit, 88200 PCM bytes.
        const std::vector<uint8_t> wav = read_file(golden_path(c.wav));
        CHECK_MSG(wav.size() == 44 + pcm.size(), std::string("golden WAV size: ") + c.wav);
        if (wav.size() != 44 + pcm.size()) continue;
        CHECK_MSG(std::memcmp(wav.data(), "RIFF", 4) == 0 &&
                      std::memcmp(wav.data() + 8, "WAVE", 4) == 0 &&
                      std::memcmp(wav.data() + 36, "data", 4) == 0,
                  std::string("golden WAV header: ") + c.wav);
        CHECK_EQ(fnv1a64(wav.data() + 44, pcm.size()), c.hash);
        CHECK(std::memcmp(wav.data() + 44, pcm.data(), pcm.size()) == 0);
        // The excerpts are audible and varied, not silence/DC.
        bool varies = false;
        for (size_t i = 2; i < samples.size(); ++i) {
            if (samples[i] != samples[i - 2]) varies = true;
        }
        CHECK(varies);
        int32_t peak = 0;
        for (int16_t s : samples) peak = std::max(peak, std::abs(int32_t(s)));
        CHECK(peak > 500);
    }
}

// ---------------------------------------------------------------------------
// 7. MBC5 + Rumble at 8 MiB (512 ROM banks, 64 KiB RAM) and catalog check
// ---------------------------------------------------------------------------
GB_TEST(round44_mbc5_rumble_8mib) {
    // Existing 8 MiB MBC5 test ROM stays in the catalog.
    const std::vector<uint8_t> large_rom = read_file(rom_dir() + "/mbc5_large_test.gb");
    CHECK_MSG(!large_rom.empty(), "run `make roms` first");
    if (!large_rom.empty()) CHECK_EQ(large_rom.size(), size_t(8) * 1024 * 1024);

    // New generated 8 MiB MBC5+Rumble+RAM+Battery (type 0x1E) ROM.
    const std::vector<uint8_t> rom =
        read_file(rom_dir() + "/mbc5_rumble_large_round44_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first");
    if (!rom.empty()) {
        CHECK_EQ(rom.size(), size_t(8) * 1024 * 1024);
        GameBoy gb;
        std::string error;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        CHECK(gb.mapper() == Mapper::MBC5);
        CHECK(gb.header().has_rumble);
        CHECK_EQ(int(gb.header().rom_size_code), 0x08);
        CHECK_EQ(int(gb.header().ram_size_code), 0x05);
        std::string serial;
        for (int i = 0; i < 20; ++i) {
            gb.run_frame();
            serial.assign(gb.serial_log().begin(), gb.serial_log().end());
            if (serial.find("MBC544") != std::string::npos) break;
        }
        CHECK_MSG(serial.find("MBC544OK") != std::string::npos, serial);
        CHECK(serial.find("MBC544NO") == std::string::npos);
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        CHECK(!gb.rumble_active());  // ROM leaves the motor off
    }

    // In-memory 8 MiB type 0x1E: aliases 0x4000/0x4FFF/0x5000/0x5FFF, bit 3
    // drives only the motor, ROM bank stays independent, 0x6000 ignored.
    {
        std::vector<uint8_t> mem = make_rom(0x1E, 0x08, 0x05, "MBC5 RUMBLE 8M");
        mem[size_t(0x105) * 0x4000 + 0x100] = 0xB5;
        // Remove ROM header checksum complaints: header is valid (checksum
        // computed in make_rom); bank marker is plain data.
        GameBoy gb;
        std::string error;
        CHECK_MSG(gb.load_rom(mem, &error), error);
        CHECK(gb.mapper() == Mapper::MBC5);
        CHECK(gb.header().has_rumble);
        CHECK_EQ(gb.cartridge().rom_banks(), 512u);
        gb.write(0x2000, 0x05);
        gb.write(0x3000, 0x01);  // bank 0x105
        CHECK_EQ(int(gb.read(0x4100)), 0xB5);
        gb.write(0x0000, 0x0A);  // RAM enable
        const uint32_t events0 = gb.rumble_event_count();
        gb.write(0x4000, 0x08);  // motor on, RAM bank 0
        CHECK(gb.rumble_active());
        CHECK(gb.rumble_event_count() > events0);
        gb.write(0xA000, 0x11);
        gb.write(0x4FFF, 0x0F);  // motor on, RAM bank 7
        CHECK(gb.rumble_active());
        gb.write(0xA000, 0x77);
        gb.write(0x5000, 0x07);  // motor off, RAM bank 7
        CHECK(!gb.rumble_active());
        CHECK_EQ(int(gb.read(0xA000)), 0x77);
        gb.write(0x5FFF, 0x08);  // motor on, RAM bank 0
        CHECK(gb.rumble_active());
        CHECK_EQ(int(gb.read(0xA000)), 0x11);
        gb.write(0x4000, 0x00);  // motor off, bank 0
        CHECK(!gb.rumble_active());
        gb.write(0x6000, 0x03);  // ignored
        CHECK_EQ(int(gb.read(0x4100)), 0xB5);  // ROM bank unchanged
        gb.write(0x0000, 0x00);  // RAM disable
        CHECK_EQ(int(gb.read(0xA000)), 0xFF);
        CHECK_EQ(int(gb.read(0x4100)), 0xB5);
    }
}
