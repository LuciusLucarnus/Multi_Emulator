// Round 36: PPU window retrigger/per-line exact-dot start and prefill model,
// OAM/PPU during STOP and HALT, CGB STOP frozen video-memory locks, LCD
// off/on during STOP, DMA/bus conflicts in the window fetcher, and the GB27
// v8 STOP-lock save-state tail. Also pins the two round-35 model values
// (OPRI after boot, CGB TAC enable with clock switch) against regressions.
//
// Sources checked (local copies in build/ref/):
//  - Pan Docs "Window": internal window line counter; the window can be
//    restarted more than once per scanline when LCDC.5 is cleared and set
//    again before a new WX trigger; Y condition is reset on CGB when LCDC.5
//    is cleared; WX=0/WX 1..6/SCX%8 left shift; DMG WX=166 bug; CGB WX=166.
//  - Pan Docs "Rendering": mode 3 = 172 + SCX%8 + 6-dot window penalty
//    (5 dots for WX=0 with SCX%8 > 0).
//  - Pan Docs "GBC Registers" STOP pause: on CGB the PPU keeps running with
//    frozen video-memory locks: mode 0/1 -> no video memory, black pixels;
//    mode 2 -> VRAM usable, OAM blocked -> BG/window but no sprites; mode 3
//    -> unaffected.
//  - Pan Docs "Reducing Power Consumption": DMG STOP with LCD on freezes the
//    PPU (horizontal line / stop), CGB STOP with LCD on keeps drawing.
//  - Pan Docs "OAM DMA Transfer"/"VRAM DMA": OAM DMA has priority over the
//    PPU for OAM, GDMA copies blindly during LCD use, HDMA runs in HBlank.
//  - SameBoy Core/display.c (window retrigger/line counter, frozen STOP
//    locks in enter_stop_mode, stopped-only PPU freeze on non-CGB,
//    vram_read OAM-DMA VRAM-source bypass), Core/memory.c GB_IO_OPRI and
//    Core/timing.c GB_emulate_timer_glitch (round-35 model values).
//
// MODEL VALUES (no independent source pins them to an exact value):
//  - kWindowPrefillSteps = 12 extra window-fetcher steps during the fixed
//    window penalty for left-shifted starts (WX 1..6, WX=0 SCX%8>0). Pan
//    Docs only gives the 6/5-dot penalty; SameBoy just lets the fetcher run.
//  - Exact dot order of an HDMA byte versus the window fetcher: PPU tick
//    runs before HDMA tick in GameBoy::tick(), so a HDMA write is visible to
//    the fetcher from the next dot; CPU VRAM writes stay blocked in mode 3.
//  - OAM DMA from VRAM bypasses the PPU mode-3 CPU VRAM lock (SameBoy
//    vram_read special case; Pan Docs only states DMA priority for OAM).
//  - LCD off during STOP releases the frozen CGB locks; LCD on during STOP
//    starts without re-capturing them (host/debugger path only; the CPU
//    cannot write LCDC while it is stopped).
#include <algorithm>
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

constexpr uint32_t kCol0 = 0xFF9BBC0Fu;
constexpr uint32_t kCol1 = 0xFF8BAC0Fu;
constexpr uint32_t kCol2 = 0xFF306230u;
constexpr uint32_t kCol3 = 0xFF0F380Fu;
constexpr uint32_t kRgbYellow = 0xFFFFFF00u;
constexpr uint32_t kRgbCyan = 0xFF00FFFFu;
constexpr uint32_t kRgbBlue = 0xFF0000FFu;
constexpr uint32_t kBlack = 0xFF000000u;

uint32_t fnv1a(const uint8_t* data, size_t len) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < len; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
}

void reseal(std::vector<uint8_t>& blob) {
    if (blob.size() < 4) return;
    const uint32_t sum = fnv1a(blob.data(), blob.size() - 4);
    for (int i = 0; i < 4; ++i) {
        blob[blob.size() - 4 + size_t(i)] = uint8_t((sum >> (i * 8)) & 0xFF);
    }
}

bool find_gb27(const std::vector<uint8_t>& blob, size_t& start, uint32_t& len,
               uint32_t& ver) {
    if (blob.size() < 40) return false;
    const size_t end = blob.size() - 12;
    for (size_t i = end - 12;; --i) {
        if (std::memcmp(blob.data() + i, "GB27", 4) == 0) {
            uint32_t v = 0, l = 0;
            std::memcpy(&v, blob.data() + i + 4, 4);
            std::memcpy(&l, blob.data() + i + 8, 4);
            if (v >= 1 && v <= 12 && i + 12 + size_t(l) == end) {
                start = i;
                len = l;
                ver = v;
                return true;
            }
        }
        if (i <= 16) break;
    }
    return false;
}

// Rewrites a GB27 v9/v8 state as v7 by dropping the round-43 restart flag
// and the STOP-lock tail byte.
std::vector<uint8_t> to_gb27_v7(const std::vector<uint8_t>& blob) {
    size_t start = 0;
    uint32_t len = 0, ver = 0;
    if (!find_gb27(blob, start, len, ver) || ver < 8 || ver > 12) return {};
    const uint32_t drop = (ver >= 12 ? 5u : 0u) + (ver >= 11 ? 12809u : 0u) + (ver >= 10 ? 8u : 0u) + (ver >= 9 ? 1u : 0u) + 1u;
    if (len < drop) return {};
    const uint32_t new_len = len - drop;
    const size_t payload = start + 12;
    std::vector<uint8_t> out = blob;
    out.erase(out.begin() + std::ptrdiff_t(payload + new_len),
              out.begin() + std::ptrdiff_t(payload + len));
    out[start + 4] = 7;
    for (int i = 5; i < 8; ++i) out[start + size_t(i)] = 0;
    for (int i = 8; i < 12; ++i) {
        out[start + size_t(i)] = uint8_t((new_len >> ((i - 8) * 8)) & 0xFF);
    }
    reseal(out);
    return out;
}

struct Ppu36 {
    TestIrqSink irq;
    PPU ppu{&irq};

    explicit Ppu36(bool cgb) {
        ppu.reset(cgb, false, true);
        irq.clear();
    }

    void lcd_off() { ppu.write_reg(0x40, 0x00); }

    void fill_tile(uint16_t offset, uint8_t lo, uint8_t hi) {
        for (int row = 0; row < 8; ++row) {
            ppu.write_vram_bank(0, uint16_t(offset + row * 2), lo);
            ppu.write_vram_bank(0, uint16_t(offset + row * 2 + 1), hi);
        }
    }

    void fill_map(uint16_t base, uint8_t value) {
        for (int i = 0; i < 0x400; ++i) {
            ppu.write_vram_bank(0, uint16_t(base + i), value);
            ppu.write_vram_bank(1, uint16_t(base + i), 0);
        }
    }

    void set_cram(bool obj, int palette, int color, uint16_t rgb555) {
        const uint8_t idx_reg = obj ? 0x6A : 0x68;
        const uint8_t dat_reg = obj ? 0x6B : 0x69;
        const int off = palette * 8 + color * 2;
        ppu.write_reg(idx_reg, uint8_t(off));
        ppu.write_reg(dat_reg, uint8_t(rgb555 & 0xFF));
        ppu.write_reg(idx_reg, uint8_t(off + 1));
        ppu.write_reg(dat_reg, uint8_t(rgb555 >> 8));
    }

    // Tiles: 0=colour1, 1=colour2, 2=colour3, 3=striped (cols 0..3=2, 4..7=3).
    // BG map all tile 0 (colour1). Window map kinds:
    //  rows01: row0 tile1 (colour2), rows1..31 tile2 (colour3)
    //  stripe: all tile3
    //  altrows: even rows tile1 (colour2), odd rows tile2 (colour3)
    void setup(bool cgb, const char* map_kind = "rows01") {
        lcd_off();
        fill_tile(0x0000, 0xFF, 0x00);
        fill_tile(0x0010, 0x00, 0xFF);
        fill_tile(0x0020, 0xFF, 0xFF);
        fill_tile(0x0030, 0x0F, 0xFF);
        // Tile 4: alternating scanline rows, even row colour2, odd row colour3.
        for (int row = 0; row < 8; ++row) {
            ppu.write_vram_bank(0, uint16_t(0x0040 + row * 2), (row & 1) ? 0xFF : 0x00);
            ppu.write_vram_bank(0, uint16_t(0x0041 + row * 2), 0xFF);
        }
        fill_map(0x1800, 0);
        if (std::strcmp(map_kind, "stripe") == 0) {
            fill_map(0x1C00, 3);
        } else if (std::strcmp(map_kind, "altrows") == 0) {
            fill_map(0x1C00, 4);  // tile4 alternates by scanline row
        } else {
            fill_map(0x1C00, 1);
            for (int i = 0; i < 992; ++i) {
                ppu.write_vram_bank(0, uint16_t(0x1C20 + i), 2);
            }
        }
        for (int i = 0; i < 160; ++i) ppu.write_oam(uint16_t(i), 0);
        ppu.write_reg(0x47, 0xE4);
        ppu.write_reg(0x48, 0xE4);
        if (cgb) {
            set_cram(false, 0, 0, 0x7FFF);
            set_cram(false, 0, 1, 0x03FF);
            set_cram(false, 0, 2, 0x7FE0);
            set_cram(false, 0, 3, 0x7C00);
            set_cram(true, 0, 3, 0x7C00);
        }
    }

    // BG tile0 colour1, one 8x8 sprite tile2 colour3 at screen 0..7 on
    // lines 0..7.
    void setup_scene(bool cgb) {
        setup(cgb, "rows01");
        ppu.write_oam(0, 16);
        ppu.write_oam(1, 8);
        ppu.write_oam(2, 2);
        ppu.write_oam(3, 0);
    }

    void lcd_on(uint8_t lcdc) {
        irq.clear();
        ppu.write_reg(0x40, lcdc);
    }

    void advance_to_line(int line) {
        int guard = 0;
        while (!(ppu.line() == line && ppu.mode() == 2) && guard++ < 4000) ppu.tick(1);
    }

    void advance_to_mode1(int line) {
        int guard = 0;
        while (!(ppu.line() == line && ppu.mode() == 1) && guard++ < 400000) ppu.tick(1);
    }

    void run_line(int line) {
        int guard = 0;
        while (!(ppu.line() == line && ppu.mode() == 0) && guard++ < 2000) ppu.tick(1);
        CHECK_EQ(ppu.line(), line);
        CHECK_EQ(int(ppu.mode()), 0);
    }

    void tick_until_pixel(int line, int pixel) {
        int guard = 0;
        while (!(ppu.line() == line && ppu.mode() == 3 &&
                 ppu.pixel_cursor() >= pixel) && guard++ < 2000) {
            ppu.tick(1);
        }
        CHECK_EQ(ppu.line(), line);
        CHECK_EQ(int(ppu.mode()), 3);
        CHECK(ppu.pixel_cursor() >= pixel);
    }
};

struct GbCpu36 {
    GameBoy gb;

    bool load(const std::vector<uint8_t>& rom, std::initializer_list<uint8_t> code) {
        std::string err;
        if (!gb.load_rom(rom, &err)) return false;
        gb.ppu().write_reg(0x40, 0x00);
        gb.write(0xFF00, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        uint16_t a = 0xC000;
        for (uint8_t b : code) gb.write(a++, b);
        CPU& c = gb.cpu();
        c.pc = 0xC000;
        c.sp = 0xFFFE;
        c.a = 0;
        c.ime = false;
        c.ei_pending = false;
        c.halted = false;
        c.halt_bug = false;
        c.stop_halt = false;
        c.stop_wait = 0;
        return true;
    }
};

// Configures a full-screen window on a GameBoy used by the DMA tests:
// window map all tile1 (colour index 2), WY=0, WX=7, SCX=0. VRAM source
// bytes 0x8800..0x889F are filled with 0x40+i for the OAM-DMA-from-VRAM test.
void setup_gb_window(GameBoy& gb, const std::vector<uint8_t>& rom, bool cgb,
                     bool with_vram_source) {
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    PPU& ppu = gb.ppu();
    ppu.write_reg(0x40, 0x00);
    for (int row = 0; row < 8; ++row) {
        auto tile = [&](uint16_t addr, uint8_t lo, uint8_t hi) {
            ppu.write_vram_bank(0, uint16_t(addr + row * 2), lo);
            ppu.write_vram_bank(0, uint16_t(addr + row * 2 + 1), hi);
        };
        tile(0x0000, 0xFF, 0x00);  // colour1
        tile(0x0010, 0x00, 0xFF);  // colour2
        tile(0x0020, 0xFF, 0xFF);  // colour3
        tile(0x0030, 0x0F, 0xFF);  // striped
    }
    for (int i = 0; i < 0x400; ++i) {
        ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
        ppu.write_vram_bank(1, uint16_t(0x1800 + i), 0);
        ppu.write_vram_bank(0, uint16_t(0x1C00 + i), 1);
        ppu.write_vram_bank(1, uint16_t(0x1C00 + i), 0);
    }
    if (with_vram_source) {
        for (int i = 0; i < 160; ++i) {
            ppu.write_vram_bank(0, uint16_t(0x0800 + i), uint8_t(0x40 + i));
        }
    }
    for (int i = 0; i < 160; ++i) ppu.write_oam(uint16_t(i), 0);
    ppu.write_reg(0x47, 0xE4);
    if (cgb) {
        auto set = [&](int color, uint16_t rgb) {
            ppu.write_reg(0x68, uint8_t(color * 2));
            ppu.write_reg(0x69, uint8_t(rgb & 0xFF));
            ppu.write_reg(0x68, uint8_t(color * 2 + 1));
            ppu.write_reg(0x69, uint8_t(rgb >> 8));
        };
        set(0, 0x7FFF);
        set(1, 0x03FF);  // yellow
        set(2, 0x7FE0);  // cyan
        set(3, 0x7C00);  // blue
    }
    ppu.write_reg(0x42, 0x00);  // SCY
    ppu.write_reg(0x43, 0x00);  // SCX
    ppu.write_reg(0x4A, 0x00);  // WY
    ppu.write_reg(0x4B, 0x07);  // WX=7: window starts at x=0
    ppu.write_reg(0x40, 0xF1);  // LCD on, window map 9C00, window on
}

void wait_window_fetch(GameBoy& gb, int line, int pixel) {
    int guard = 0;
    while (!(gb.ppu().line() == line && gb.ppu().mode() == 3 &&
             gb.ppu().pixel_cursor() >= pixel) && guard++ < 4000) {
        gb.tick();
    }
    CHECK_EQ(gb.ppu().line(), line);
    CHECK_EQ(int(gb.ppu().mode()), 3);
    CHECK(gb.ppu().pixel_cursor() >= pixel);
}

bool run_rom(GameBoy& gb, const char* file, const char* marker, std::string& error) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/" + file);
    if (!gb.load_rom(rom, &error)) return false;
    for (int i = 0; i < 40; ++i) {
        const std::string ser(gb.serial_log().begin(), gb.serial_log().end());
        if (ser.find(marker) != std::string::npos) return true;
        gb.run_frame();
    }
    const std::string ser(gb.serial_log().begin(), gb.serial_log().end());
    return ser.find(marker) != std::string::npos;
}

void check_rom_common(GameBoy& gb, const char* marker_ok, const char* marker_no,
                      const char* file, const char* name) {
    std::string error;
    const bool ok = run_rom(gb, file, marker_ok, error);
    const std::string ser(gb.serial_log().begin(), gb.serial_log().end());
    CHECK_MSG(ok, std::string(name) + ": " + ser + " " + error);
    CHECK_MSG(ser.find(marker_ok) != std::string::npos, ser);
    CHECK_MSG(ser.find(marker_no) == std::string::npos, ser);
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. Window retrigger per scanline: exact dot, next window row, 6-dot penalty
// ---------------------------------------------------------------------------

GB_TEST(round36_window_retrigger_exact_dot_and_row) {
    // DMG: line 0 renders window row 0. On line 1 the window starts at x=0
    // (row 1), LCDC.5 is cleared during the line and a new WX=80 triggers a
    // second start at x=73 (row 2). The new row must appear at pixel 73 (not
    // 72), the line counter advances twice on line 1 and the 6-dot penalty
    // is paid twice (mode 3 = 172 + 6 + 6 = 184).
    {
        Ppu36 f(false);
        f.setup(false, "altrows");
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 7);
        f.lcd_on(0xF1);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(0, 0), kCol2);  // row 0: even -> tile1 colour2
        CHECK_EQ(int(f.ppu.window_line()), 1);
        f.advance_to_line(1);
        f.tick_until_pixel(1, 20);
        f.ppu.write_reg(0x40, 0xD1);  // clear LCDC.5 during mode 3
        CHECK(!f.ppu.window_started());
        f.ppu.write_reg(0x4B, 80);    // new WX=80 -> trigger at x=73
        f.ppu.write_reg(0x40, 0xF1);  // window on again before the trigger
        // Advance to just before the new trigger. The first window row on
        // line 1 is row 1 (colour3).
        int guard = 0;
        while (!(f.ppu.mode() == 3 && f.ppu.pixel_cursor() >= 73) && guard++ < 500) {
            f.ppu.tick(1);
        }
        CHECK_EQ(int(f.ppu.mode()), 3);
        // Pixel 72 emitted before the trigger is not the new row 2 colour.
        CHECK(f.ppu.pixel(72, 1) != kCol2);
        f.run_line(1);
        CHECK_EQ(f.ppu.pixel(72, 1) != kCol2, true);
        CHECK_EQ(f.ppu.pixel(73, 1), kCol2);  // row 2: even -> colour2
        CHECK(f.ppu.pixel(73, 1) != kCol3);   // negative: row 1 / BG
        CHECK_EQ(f.ppu.pixel(159, 1), kCol2);
        CHECK_EQ(int(f.ppu.window_line()), 3);  // row0 line0, row1+row2 line1
        CHECK_EQ(f.ppu.mode3_length(), 184);    // 172 + 6 + 6
        CHECK(f.ppu.mode3_length() != 178);     // negative: no retrigger penalty
    }

    // CGB: clearing LCDC.5 resets the Y condition, so on the same line a
    // new LCDC.5/WX does not restart the window until a new WY==LY latch.
    {
        Ppu36 f(true);
        f.setup(true, "altrows");
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 7);
        f.lcd_on(0xF1);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(0, 0), kRgbCyan);  // row 0 colour2
        f.advance_to_line(1);
        f.tick_until_pixel(1, 20);
        f.ppu.write_reg(0x40, 0xD1);  // CGB resets wy_triggered_
        f.ppu.write_reg(0x4B, 80);
        f.ppu.write_reg(0x40, 0xF1);
        f.run_line(1);
        CHECK_EQ(f.ppu.pixel(73, 1), kRgbYellow);  // BG, no second start
        CHECK(f.ppu.pixel(73, 1) != kRgbCyan);
        CHECK_EQ(int(f.ppu.window_line()), 2);  // only the row 1 start counted
    }

    // Negative without changing WX: clear and set LCDC.5 again after the
    // WX=7 trigger passed; no retrigger at x=0, counter advances once.
    {
        Ppu36 f(false);
        f.setup(false, "altrows");
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 7);
        f.lcd_on(0xF1);
        f.run_line(0);
        f.advance_to_line(1);
        f.tick_until_pixel(1, 30);
        f.ppu.write_reg(0x40, 0xD1);
        f.ppu.write_reg(0x40, 0xF1);
        f.run_line(1);
        CHECK_EQ(f.ppu.pixel(100, 1), kCol1);  // BG after the cleared window
        CHECK(f.ppu.pixel(100, 1) != kCol2);
        CHECK(f.ppu.pixel(100, 1) != kCol3);
        CHECK_EQ(int(f.ppu.window_line()), 2);  // line 1 start only
    }
}

// ---------------------------------------------------------------------------
// 2. Prefill constant, WX=0/WX 1..6/SCX penalty model values
// ---------------------------------------------------------------------------

GB_TEST(round36_window_prefill_and_wx0_wx1to6_scx_penalty) {
    static_assert(PPU::kWindowPrefillSteps == 12,
                  "round-36 window prefill constant is 12 fetcher steps");
    // MODEL VALUE: 12 steps (two window tiles) during the fixed penalty.
    // Pan Docs documents only 6 dots / 5 dots at WX=0+fine SCX; the mode-3
    // lengths below stay at the documented 172 + SCX%8 + penalty values.
    auto mode3 = [](bool cgb, uint8_t scx, uint8_t wx) {
        Ppu36 f(cgb);
        f.setup(cgb, "stripe");
        f.ppu.write_reg(0x43, scx);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, wx);
        f.lcd_on(0xF1);
        f.ppu.tick(456);
        f.ppu.tick(80);
        int guard = 0;
        while (f.ppu.mode() == 3 && guard++ < 500) f.ppu.tick(1);
        return int(f.ppu.mode3_length());
    };
    // WX=0 with SCX=5: 172 + 5 + 6 - 1 (shared discard dot) = 182.
    CHECK_EQ(mode3(false, 5, 0), 182);
    CHECK_EQ(mode3(true, 5, 0), 182);
    CHECK(mode3(false, 5, 0) != 183);  // negative: full 6-dot penalty
    // WX 1..6 keeps the plain 6-dot penalty for every fine SCX.
    for (uint8_t wx = 1; wx <= 6; ++wx) {
        CHECK_EQ(mode3(false, 0, wx), 178);
        CHECK_EQ(mode3(false, 5, wx), 183);
        CHECK_EQ(mode3(false, 7, wx), 185);
        CHECK_EQ(mode3(true, 5, wx), 183);
    }
    // WX=7..166 and WX>=167.
    CHECK_EQ(mode3(false, 0, 7), 178);
    CHECK_EQ(mode3(false, 5, 10), 183);
    CHECK_EQ(mode3(false, 5, 167), 177);
    CHECK_EQ(mode3(true, 5, 0), 182);

    // WX=0 SCX=5 pixel shift: window column 5 at x=0, column 0 at x=3.
    {
        Ppu36 f(false);
        f.setup(false, "stripe");
        f.ppu.write_reg(0x43, 5);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 0);
        f.lcd_on(0xF1);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(0, 0), kCol3);
        CHECK_EQ(f.ppu.pixel(3, 0), kCol2);
        CHECK(f.ppu.pixel(0, 0) != kCol2);  // negative: no shift
        CHECK_EQ(f.ppu.mode3_length(), 182);
    }
    // WX 1..6 with SCX=5: left shift is 7-WX window columns plus the SCX
    // base offset. At WX=6 x=0 is window column 1 (still colour2), and the
    // colour boundary sits one pixel earlier than at WX=7.
    {
        Ppu36 f(false);
        f.setup(false, "stripe");
        f.ppu.write_reg(0x43, 5);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 6);
        f.lcd_on(0xF1);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(0, 0), kCol2);   // column 1
        CHECK_EQ(f.ppu.pixel(2, 0), kCol2);   // column 3
        CHECK_EQ(f.ppu.pixel(3, 0), kCol3);   // window column 4
        CHECK_EQ(f.ppu.mode3_length(), 183);
    }
}

// ---------------------------------------------------------------------------
// 3. CGB STOP frozen video-memory locks: mode 0/1 black, mode 2 no sprites,
//    mode 3 unaffected
// ---------------------------------------------------------------------------

GB_TEST(round36_cgb_stop_locks_by_ppu_mode) {
    // Baseline scene: BG yellow, sprite blue at x=0..7 lines 0..7.
    {
        Ppu36 f(true);
        f.setup_scene(true);
        f.lcd_on(0x93);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(0, 0), kRgbBlue);
        CHECK_EQ(f.ppu.pixel(20, 0), kRgbYellow);
    }

    // Mode 0 (HBlank): lock all video memory -> next rendered lines black.
    {
        Ppu36 f(true);
        f.setup_scene(true);
        f.lcd_on(0x93);
        f.run_line(0);
        CHECK_EQ(int(f.ppu.mode()), 0);
        f.ppu.enter_cpu_stop(true);
        CHECK_EQ(int(f.ppu.stop_locks()), int(PPU::kStopLockAllBlocked));
        f.advance_to_line(1);
        f.run_line(1);
        CHECK_EQ(f.ppu.pixel(20, 1), kBlack);
        CHECK_EQ(f.ppu.pixel(0, 1), kBlack);
        CHECK(f.ppu.pixel(20, 1) != kRgbYellow);  // negative: normal output
        f.ppu.leave_cpu_stop();
        CHECK_EQ(int(f.ppu.stop_locks()), int(PPU::kStopLockNone));
        f.advance_to_line(2);
        f.run_line(2);
        CHECK_EQ(f.ppu.pixel(20, 2), kRgbYellow);
        CHECK_EQ(f.ppu.pixel(0, 2), kRgbBlue);
    }

    // Mode 1 (VBlank): lock all -> a complete frame rendered during STOP is
    // black; releasing locks restores the normal scene.
    {
        Ppu36 f(true);
        f.setup_scene(true);
        f.lcd_on(0x93);
        f.advance_to_mode1(144);
        f.ppu.enter_cpu_stop(true);
        CHECK_EQ(int(f.ppu.stop_locks()), int(PPU::kStopLockAllBlocked));
        f.ppu.tick(70224);
        // The PPU ran a complete frame while locked; VBlank lines are not
        // drawn but visible lines of the frame are black.
        f.advance_to_mode1(144);
        CHECK_EQ(f.ppu.pixel(0, 0), kBlack);
        CHECK_EQ(f.ppu.pixel(20, 100), kBlack);
        CHECK(f.ppu.pixel(20, 100) != kRgbYellow);
        f.ppu.leave_cpu_stop();
        f.ppu.tick(70224);
        f.ppu.tick(70224);
        CHECK_EQ(f.ppu.pixel(20, 100), kRgbYellow);
        CHECK_EQ(f.ppu.pixel(0, 0), kRgbBlue);
    }

    // Mode 2 (OAM scan): VRAM stays usable, OAM is blocked -> background
    // renders, all sprites disappear. Works even when part of OAM was
    // already scanned when STOP started (selection is discarded).
    {
        Ppu36 f(true);
        f.setup_scene(true);
        f.lcd_on(0x93);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(0, 0), kRgbBlue);
        f.advance_to_line(1);
        f.ppu.tick(10);  // inside mode 2, scan partially done
        CHECK_EQ(int(f.ppu.mode()), 2);
        f.ppu.enter_cpu_stop(true);
        CHECK_EQ(int(f.ppu.stop_locks()), int(PPU::kStopLockOamBlocked));
        f.run_line(1);
        CHECK_EQ(f.ppu.pixel(20, 1), kRgbYellow);  // BG still draws
        CHECK_EQ(f.ppu.pixel(0, 1), kRgbYellow);   // no sprite
        CHECK(f.ppu.pixel(0, 1) != kRgbBlue);       // negative: sprite leak
        CHECK_EQ(f.ppu.pixel(20, 1) != kBlack, true);
        f.ppu.leave_cpu_stop();
        f.advance_to_line(2);
        f.run_line(2);
        CHECK_EQ(f.ppu.pixel(0, 2), kRgbBlue);  // sprites return after wake
    }

    // Mode 3 (rendering): locks frozen as "unaffected"; output is unchanged.
    {
        Ppu36 f(true);
        f.setup_scene(true);
        f.lcd_on(0x93);
        f.tick_until_pixel(0, 10);
        f.ppu.enter_cpu_stop(true);
        CHECK_EQ(int(f.ppu.stop_locks()), int(PPU::kStopLockUnaffected));
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(0, 0), kRgbBlue);
        CHECK_EQ(f.ppu.pixel(20, 0), kRgbYellow);
        CHECK(f.ppu.pixel(20, 0) != kBlack);
        f.advance_to_line(1);
        f.run_line(1);
        CHECK_EQ(f.ppu.pixel(0, 1), kRgbBlue);
        CHECK_EQ(f.ppu.pixel(20, 1), kRgbYellow);
    }

    // DMG hardware never freezes the CGB locks.
    {
        Ppu36 f(false);
        f.setup_scene(false);
        f.lcd_on(0x93);
        f.run_line(0);
        f.ppu.enter_cpu_stop(false);  // DMG hardware: not CGB
        CHECK_EQ(int(f.ppu.stop_locks()), int(PPU::kStopLockNone));
        f.advance_to_line(1);
        f.run_line(1);
        CHECK_EQ(f.ppu.pixel(20, 1), kCol1);
        CHECK_EQ(f.ppu.pixel(0, 1), kCol3);
    }
}

// ---------------------------------------------------------------------------
// 4. LCD off/on during STOP, DMG STOP freeze, HALT PPU state
// ---------------------------------------------------------------------------

GB_TEST(round36_stop_lcd_off_on_and_dmg_freeze) {
    // CGB: LCD off during an active STOP lock releases the frozen locks;
    // LCD on again renders normally without a new lock capture.
    {
        Ppu36 f(true);
        f.setup_scene(true);
        f.lcd_on(0x93);
        f.advance_to_mode1(144);
        f.ppu.enter_cpu_stop(true);
        CHECK_EQ(int(f.ppu.stop_locks()), int(PPU::kStopLockAllBlocked));
        f.ppu.write_reg(0x40, 0x00);  // LCD off during STOP
        CHECK_EQ(int(f.ppu.stop_locks()), int(PPU::kStopLockNone));
        f.ppu.write_reg(0x40, 0x93);  // LCD on during STOP
        CHECK_EQ(int(f.ppu.stop_locks()), int(PPU::kStopLockNone));
        f.ppu.tick(70224);
        f.ppu.tick(70224);
        CHECK_EQ(f.ppu.pixel(20, 100), kRgbYellow);
        CHECK_EQ(f.ppu.pixel(0, 0), kRgbBlue);
        CHECK(f.ppu.pixel(20, 100) != kBlack);
    }

    // CGB: STOP entered with the LCD off captures no lock; turning the LCD
    // on during STOP does not retroactively capture one.
    {
        Ppu36 f(true);
        f.setup_scene(true);
        f.ppu.write_reg(0x40, 0x00);
        f.ppu.enter_cpu_stop(true);
        CHECK_EQ(int(f.ppu.stop_locks()), int(PPU::kStopLockNone));
        f.ppu.write_reg(0x40, 0x93);
        CHECK_EQ(int(f.ppu.stop_locks()), int(PPU::kStopLockNone));
        f.ppu.tick(70224);
        f.ppu.tick(70224);
        CHECK_EQ(f.ppu.pixel(20, 100), kRgbYellow);
        CHECK(f.ppu.pixel(20, 100) != kBlack);
    }

    // DMG: STOP low-power halt freezes the PPU entirely (no stop_locks_);
    // line/dot stay put while stopped, the CPU wakes on a joypad edge.
    {
        const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
        CHECK_MSG(!dmg_rom.empty(), "run `make roms` first");
        if (dmg_rom.empty()) return;
        GbCpu36 f;
        CHECK(f.load(dmg_rom, {0x10, 0x00, 0x18, 0xFE}));  // STOP 0; JR -2
        GameBoy& gb = f.gb;
        PPU& ppu = gb.ppu();
        ppu.write_reg(0x47, 0xE4);
        ppu.write_reg(0x40, 0x91);
        int guard = 0;
        while (!(ppu.line() == 0 && ppu.mode() == 3 && ppu.dot() >= 100) &&
               guard++ < 5000) {
            gb.tick();
        }
        CHECK_EQ(int(ppu.mode()), 3);
        CHECK_EQ(gb.step_instruction(), 8);
        CHECK(gb.stop_halted());
        CHECK_EQ(int(ppu.stop_locks()), int(PPU::kStopLockNone));
        const int line0 = ppu.line();
        const int dot0 = ppu.dot();
        for (int i = 0; i < 60; ++i) {
            CHECK_EQ(gb.step_instruction(), 4);
            CHECK(gb.stop_halted());
            CHECK_EQ(ppu.line(), line0);
            CHECK_EQ(ppu.dot(), dot0);
            CHECK_EQ(int(ppu.stop_locks()), int(PPU::kStopLockNone));
        }
        gb.write(0xFF00, 0x00);
        gb.set_button(0x01, true);  // A
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(!gb.stop_halted());
        for (int i = 0; i < 100; ++i) gb.step_instruction();
        CHECK(ppu.line() * 456 + ppu.dot() != line0 * 456 + dot0);
    }
}

GB_TEST(round36_halt_ppu_modes_stat_and_host_lcdc) {
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!dmg_rom.empty(), "run `make roms` first");
    if (dmg_rom.empty()) return;

    // HALT with IE=0: PPU renders a full frame while the CPU stays halted,
    // VBlank sets IF bit 0, and the CPU does not execute the next opcode.
    {
        GbCpu36 f;
        CHECK(f.load(dmg_rom, {0x76, 0x3C, 0x00}));  // HALT; INC A; NOP
        GameBoy& gb = f.gb;
        PPU& ppu = gb.ppu();
        for (int row = 0; row < 8; ++row) {
            ppu.write_vram_bank(0, uint16_t(row * 2), 0xFF);
            ppu.write_vram_bank(0, uint16_t(row * 2 + 1), 0x00);
        }
        for (int i = 0; i < 0x400; ++i) ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
        ppu.write_reg(0x47, 0xE4);
        gb.write(0xFFFF, 0x00);
        gb.write(0xFF0F, 0x00);
        ppu.write_reg(0x41, 0x00);
        ppu.write_reg(0x40, 0x91);
        // Complete the hidden first frame after LCD on without running CPU.
        int guard = 0;
        while (!ppu.frame_complete() && guard++ < 40000) gb.tick();
        CHECK(ppu.frame_complete());
        ppu.clear_frame_complete();
        while (!(ppu.line() == 0 && ppu.mode() == 3 && ppu.pixel_cursor() >= 10) &&
               guard++ < 80000) {
            gb.tick();
        }
        CHECK_EQ(gb.step_instruction(), 4);  // HALT
        CHECK(gb.cpu().halted);
        CHECK_EQ(int(gb.cpu().pc), 0xC001);
        gb.run_frame();
        CHECK(gb.cpu().halted);  // no enabled interrupt -> still halted
        CHECK_EQ(int(gb.cpu().a), 0);  // INC A not executed
        CHECK(gb.read(0xFF0F) & 0x01);  // VBlank entered while halted
        CHECK_EQ(ppu.pixel(20, 2), kCol1);  // line 2 drawn without CPU
        CHECK(ppu.pixel(20, 2) != 0xFFFFFFFFu);

        // Host/debugger LCDC write without CPU while halted: LCD off stops
        // and LCD on restarts the PPU; the CPU remains halted.
        gb.write(0xFF40, 0x00);
        int line_off = ppu.line();
        (void)line_off;
        CHECK(!ppu.lcd_enabled());
        for (int i = 0; i < 200; ++i) gb.tick();
        CHECK_EQ(ppu.line(), 0);
        CHECK_EQ(int(ppu.mode()), 0);
        gb.write(0xFF40, 0x91);  // host writes LCDC on without CPU
        CHECK(ppu.lcd_enabled());
        guard = 0;
        while (!(ppu.line() == 0 && ppu.mode() == 0) && guard++ < 5000) gb.tick();
        CHECK(ppu.lcd_enabled());
        CHECK(gb.cpu().halted);
    }

    // HALT with STAT mode-0 interrupt enabled (IME=0): the PPU enters mode
    // 3 and then mode 0 while the CPU is halted, mode 0 sets IF bit 1, and
    // the next CPU step wakes up after HALT without jumping to an ISR.
    {
        GbCpu36 f;
        CHECK(f.load(dmg_rom, {0x76, 0x3C, 0x3C}));  // HALT; INC A; INC A
        GameBoy& gb = f.gb;
        PPU& ppu = gb.ppu();
        for (int row = 0; row < 8; ++row) {
            ppu.write_vram_bank(0, uint16_t(row * 2), 0xFF);
            ppu.write_vram_bank(0, uint16_t(row * 2 + 1), 0x00);
        }
        for (int i = 0; i < 0x400; ++i) ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
        ppu.write_reg(0x47, 0xE4);
        ppu.write_reg(0x41, 0x08);  // STAT mode 0 (HBlank) interrupt
        gb.write(0xFFFF, 0x02);
        gb.write(0xFF0F, 0x00);
        ppu.write_reg(0x40, 0x91);
        int guard = 0;
        while (!(ppu.line() == 0 && ppu.mode() == 3 && ppu.pixel_cursor() >= 10) &&
               guard++ < 5000) {
            gb.tick();
        }
        CHECK_EQ(int(ppu.mode()), 3);
        CHECK_EQ(gb.step_instruction(), 4);  // HALT
        CHECK(gb.cpu().halted);
        bool saw_mode3 = false;
        bool saw_mode0 = false;
        guard = 0;
        while ((gb.read(0xFF0F) & 0x02) == 0 && guard++ < 500) {
            if (ppu.mode() == 3) saw_mode3 = true;
            if (ppu.mode() == 0) saw_mode0 = true;
            gb.tick();
            CHECK(gb.cpu().halted);
        }
        CHECK(gb.read(0xFF0F) & 0x02);  // STAT mode 0 entry during HALT
        CHECK(saw_mode3);
        CHECK(saw_mode0);
        CHECK(gb.cpu().halted);
        CHECK_EQ(int(gb.cpu().pc), 0xC001);
        CHECK_EQ(gb.step_instruction(), 4);  // wake and execute INC A in one step
        CHECK(!gb.cpu().halted);
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
        CHECK_EQ(int(gb.cpu().a), 1);
        gb.step_instruction();  // second INC A at 0xC002
        CHECK_EQ(int(gb.cpu().a), 2);
        CHECK_EQ(int(gb.cpu().pc), 0xC003);
    }
}

// ---------------------------------------------------------------------------
// 5. OAM DMA and HDMA during the window fetcher
// ---------------------------------------------------------------------------

GB_TEST(round36_oam_dma_during_window_fetch) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty()) return;
    GameBoy gb;
    setup_gb_window(gb, cgb_rom, true, true);
    wait_window_fetch(gb, 4, 20);
    PPU& ppu = gb.ppu();
    const int pixel_before = ppu.pixel_cursor();

    // CPU VRAM writes stay blocked in mode 3; CPU VRAM reads return $FF.
    ppu.write_vram_bank(0, 0x0010, 0x00);  // known raw value in tile1 lo
    gb.write(0x8010, 0x55);
    CHECK_EQ(int(ppu.read_vram_bank(0, 0x0010)), 0x00);
    CHECK_EQ(int(gb.read(0x8010)), 0xFF);

    // Start OAM DMA from VRAM (0x8800) while the window fetcher is active.
    gb.write(0xFF46, 0x88);
    gb.tick();  // setup cycle
    CHECK(gb.oam_dma_active());
    gb.tick();
    CHECK(ppu.oam_dma_active());
    for (int i = 0; i < 4; ++i) gb.tick();
    CHECK_EQ(int(ppu.mode()), 3);  // still rendering the window line
    CHECK(ppu.pixel_cursor() > pixel_before);
    // Window output is not disturbed by the OAM DMA; mode 3 keeps its
    // normal window length (172 + SCX%8 + 6 = 178).
    int guard = 0;
    while (!(ppu.line() == 4 && ppu.mode() == 0) && guard++ < 500) gb.tick();
    CHECK_EQ(ppu.pixel(0, 4), kRgbCyan);
    CHECK_EQ(ppu.pixel(100, 4), kRgbCyan);
    CHECK_EQ(ppu.mode3_length(), 178);

    // Finish the transfer and read OAM in the next HBlank: the VRAM-source
    // bytes were transferred (bypass of the mode-3 CPU VRAM lock).
    guard = 0;
    while (gb.oam_dma_active() && guard++ < 1000) gb.tick();
    CHECK(!gb.oam_dma_active());
    guard = 0;
    while (!(ppu.line() == 6 && ppu.mode() == 0) && guard++ < 3000) gb.tick();
    CHECK_EQ(int(ppu.read_oam(0xFE00)), 0x40);
    CHECK_EQ(int(ppu.read_oam(0xFE01)), 0x41);
    CHECK_EQ(int(ppu.read_oam(0xFE9F)), 0x40 + 159);
    CHECK_EQ(ppu.pixel(0, 4), kRgbCyan);  // negative: still window output
    CHECK(ppu.pixel(0, 4) != kRgbYellow);
}

GB_TEST(round36_hdma_during_window_fetch) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty()) return;
    GameBoy gb;
    setup_gb_window(gb, cgb_rom, true, false);
    // HDMA source in WRAM: alternating FF,00 -> colour index 1 (yellow) for
    // tile1 row 4..7 (VRAM 0x8018..0x801F).
    for (int i = 0; i < 8; ++i) {
        gb.write(uint16_t(0xC200 + i * 2), 0xFF);
        gb.write(uint16_t(0xC201 + i * 2), 0x00);
    }
    // Invalid CPU write target at 0x8020 (tile2 lo byte): raw value 0x00.
    gb.ppu().write_vram_bank(0, 0x0020, 0x00);

    wait_window_fetch(gb, 4, 20);
    PPU& ppu = gb.ppu();
    // CPU write during mode 3 is blocked; raw VRAM keeps 0x00.
    gb.write(0x8018, 0x55);
    CHECK_EQ(int(ppu.read_vram_bank(0, 0x0018)), 0x00);
    // HDMA0x8018 update: write pattern for tile1 row4..7.
    gb.write(0xFF51, 0xC2);
    gb.write(0xFF52, 0x00);
    gb.write(0xFF53, 0x80);
    gb.write(0xFF54, 0x18);
    gb.write(0xFF55, 0x00);  // GDMA 1 block (16 bytes)
    int guard = 0;
    while ((gb.read(0xFF55) & 0x80) == 0 && guard++ < 100) gb.tick();
    CHECK(gb.read(0xFF55) & 0x80);
    // HDMA writes were not blocked in mode 3 (raw VRAM changed).
    CHECK_EQ(int(ppu.read_vram_bank(0, 0x0018)), 0xFF);
    CHECK_EQ(int(ppu.read_vram_bank(0, 0x0019)), 0x00);
    CHECK_EQ(int(ppu.read_vram_bank(0, 0x0020)), 0x00);

    // The current window line started with tile1 colour2 (cyan) at x=0; at
    // the dot after the HDMA row bytes landed, the window fetcher reads the
    // new tile row (colour1 = yellow) for the remaining tiles on line 4.
    guard = 0;
    while (!(ppu.line() == 4 && ppu.mode() == 0) && guard++ < 500) gb.tick();
    CHECK_EQ(ppu.pixel(0, 4), kRgbCyan);     // fetched before the DMA
    CHECK_EQ(ppu.pixel(120, 4), kRgbYellow); // fetched after the DMA
    CHECK(ppu.pixel(120, 4) != kRgbCyan);    // negative: blocked HDMA write
    CHECK_EQ(ppu.mode3_length(), 178);       // no fetcher stall from HDMA
    // Next line row5 also uses the HDMA-updated row data.
    guard = 0;
    while (!(ppu.line() == 5 && ppu.mode() == 0) && guard++ < 1000) gb.tick();
    CHECK_EQ(ppu.pixel(120, 5), kRgbYellow);
}

// ---------------------------------------------------------------------------
// 6. Save state: GB27 v8 appends the CGB STOP lock byte; v7 stays loadable
// ---------------------------------------------------------------------------

GB_TEST(round36_save_state_v8_stop_lock_and_v7_legacy) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty()) return;
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
    gb.write(0xFF40, 0x91);
    gb.write(0xFFFF, 0x00);
    gb.write(0xFF0F, 0x00);
    int guard = 0;
    while (!(gb.ppu().line() == 144 && gb.ppu().mode() == 1) && guard++ < 40000) {
        gb.tick();
    }
    CHECK_EQ(gb.ppu().line(), 144);
    gb.cpu_stop();  // CGB low-power STOP in mode 1 -> lock byte 1
    CHECK(gb.stop_halted());
    CHECK_EQ(int(gb.ppu().stop_locks()), int(PPU::kStopLockAllBlocked));
    const std::vector<uint8_t> blob = gb.save_state();
    CHECK_EQ(blob.size() > 8, true);
    uint32_t body_version = 0;
    std::memcpy(&body_version, blob.data() + 4, 4);
    CHECK_EQ(body_version, 5u);  // PGB1 body version unchanged

    size_t start = 0;
    uint32_t len = 0, ver = 0;
    CHECK(find_gb27(blob, start, len, ver));
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
    CHECK_EQ(len, 27139u);
    const size_t payload = start + 12;
    CHECK_EQ(int(blob[payload + len - 5 - 12809 - 10]), 1);  // STOP lock = all blocked
    CHECK_EQ(int(blob[payload + len - 5 - 12809 - 13]), 0);  // R33 Timer byte unchanged
    CHECK_EQ(int(blob[payload + len - 5 - 12809 - 9]), 0);  // R43 restart flag clear

    GameBoy copy;
    CHECK_MSG(copy.load_rom(cgb_rom, &error), error);
    CHECK_MSG(copy.load_state(blob, &error), error);
    CHECK(copy.stop_halted());
    CHECK_EQ(int(copy.ppu().stop_locks()), int(PPU::kStopLockAllBlocked));
    CHECK(copy.save_state() == blob);

    // GB27 v7 (no STOP-lock byte) still loads: the byte resets to 0 while
    // the stopped CPU state from the PGB1 body survives.
    const std::vector<uint8_t> v7 = to_gb27_v7(blob);
    CHECK(!v7.empty());
    {
        size_t s = 0;
        uint32_t l = 0, v = 0;
        CHECK(find_gb27(v7, s, l, v));
        CHECK_EQ(v, 7u);
        CHECK_EQ(l, 14315u);
    }
    GameBoy legacy;
    CHECK_MSG(legacy.load_rom(cgb_rom, &error), error);
    CHECK_MSG(legacy.load_state(blob, &error), error);  // dirty lock byte 1
    CHECK_EQ(int(legacy.ppu().stop_locks()), int(PPU::kStopLockAllBlocked));
    CHECK_MSG(legacy.load_state(v7, &error), error);
    CHECK(legacy.stop_halted());
    CHECK_EQ(int(legacy.ppu().stop_locks()), int(PPU::kStopLockNone));
    const std::vector<uint8_t> resaved = legacy.save_state();
    CHECK(find_gb27(resaved, start, len, ver));
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
    CHECK_EQ(int(resaved[start + 12 + len - 5 - 12809 - 10]), 0);  // legacy resets lock
}

// ---------------------------------------------------------------------------
// 7. Dedicated R36 ROMs (one ROM + marker per case)
// ---------------------------------------------------------------------------

GB_TEST(round36_rom_window_retrigger) {
    GameBoy gb;
    check_rom_common(gb, "WIN36RTOK", "WIN36RTNO",
                     "win_retrigger_round36_test.gb", "win_retrigger");
    // Final frame line 8: window row 8 (even -> colour2) left of x=133,
    // retriggered row 9 (odd -> colour3) from x=133.
    CHECK_EQ(gb.ppu().pixel(0, 8), kCol2);
    CHECK_EQ(gb.ppu().pixel(150, 8), kCol3);
    CHECK(gb.ppu().pixel(150, 8) != kCol2);  // negative: no retrigger
}

GB_TEST(round36_rom_window_wx_rewrite) {
    GameBoy gb;
    check_rom_common(gb, "WIN36GWOK", "WIN36GWNO",
                     "win_wx_rewrite_round36_test.gb", "win_wx_rewrite");
    // WX rewritten mid-line after window start: colour-0 pixel at x=133
    // without FIFO pop shifts the striped window one pixel to the right.
    CHECK_EQ(gb.ppu().pixel(133, 8), kCol0);
    CHECK(gb.ppu().pixel(133, 8) != kCol3);  // negative: no glitch pixel
    CHECK_EQ(gb.ppu().pixel(136, 8), kCol3);  // shifted column 7
    CHECK(gb.ppu().pixel(136, 8) != kCol2);   // negative: unshifted column 0
    CHECK_EQ(gb.ppu().pixel(137, 8), kCol2);  // shifted next tile column 0
}

GB_TEST(round36_rom_window_wx0_scx) {
    GameBoy gb;
    check_rom_common(gb, "WIN36WX0OK", "WIN36WX0NO",
                     "win_wx0_scx_round36_test.gb", "win_wx0_scx");
    CHECK_EQ(gb.ppu().pixel(0, 0), kCol3);  // WX=0 SCX=5: window column 5
    CHECK_EQ(gb.ppu().pixel(3, 0), kCol2);  // window column 0 next tile
    CHECK(gb.ppu().pixel(0, 0) != kCol1);
    // At VBlank mode3_length_ was reset; render line 0 of the next frame to
    // check the documented 172 + 5 + 6 - 1 = 182 dot length.
    gb.ppu().tick(4560 + 80);
    int guard = 0;
    while (gb.ppu().mode() == 3 && guard++ < 500) gb.ppu().tick(1);
    CHECK_EQ(gb.ppu().mode3_length(), 182);  // 172 + 5 + 6 - 1
    CHECK(gb.ppu().mode3_length() != 183);   // negative: full penalty
}

GB_TEST(round36_rom_halt_ppu) {
    GameBoy gb;
    check_rom_common(gb, "HLT36OK", "HLT36NO",
                     "halt_ppu_round36_test.gb", "halt_ppu");
    CHECK_EQ(gb.ppu().pixel(0, 0), kCol1);  // PPU rendered during HALT
    CHECK(gb.ppu().pixel(0, 0) != 0xFFFFFFFFu);
}

namespace {

// Runs a STOP ROM until the CPU enters STOP, runs one full frame while it is
// stopped, checks `lock`, then wakes it with a fresh A button edge and waits
// for the marker.
void run_stop_rom(GameBoy& gb, const char* file, const char* marker_ok,
                  const char* marker_no, int expected_lock,
                  uint32_t stopped_pixel, uint32_t expected_stopped) {
    std::string error;
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/" + file);
    CHECK_MSG(gb.load_rom(rom, &error), error);
    int guard = 0;
    while (!gb.stop_halted() && guard++ < 40) gb.run_frame();
    CHECK_MSG(gb.stop_halted(), std::string(file) + ": STOP not reached");
    CHECK_EQ(int(gb.ppu().stop_locks()), expected_lock);
    gb.run_frame();  // full frame with CPU stopped
    CHECK(gb.stop_halted());
    CHECK_EQ(gb.ppu().pixel(stopped_pixel % 160, stopped_pixel / 160),
             expected_stopped);
    // Wake on a fresh joypad edge, then run frames until the ROM prints.
    gb.write(0xFF00, 0x00);
    gb.set_button(0x01, true);  // A
    guard = 0;
    while (guard++ < 40) {
        const std::string ser(gb.serial_log().begin(), gb.serial_log().end());
        if (ser.find(marker_ok) != std::string::npos) break;
        gb.run_frame();
    }
    const std::string ser(gb.serial_log().begin(), gb.serial_log().end());
    CHECK_MSG(ser.find(marker_ok) != std::string::npos, ser);
    CHECK_MSG(ser.find(marker_no) == std::string::npos, ser);
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
}

}  // namespace

GB_TEST(round36_rom_stop_cgb_vblank) {
    GameBoy gb;
    run_stop_rom(gb, "stop_cgb_vblank_round36_test.gb", "STP36M1OK", "STP36M1NO",
                 int(PPU::kStopLockAllBlocked), 80 + 100 * 160, kBlack);
    // After wake + one ROM frame the normal window scene is visible again.
    CHECK_EQ(gb.ppu().pixel(0, 0), kRgbCyan);
    CHECK(gb.ppu().pixel(0, 0) != kBlack);
}

GB_TEST(round36_rom_stop_cgb_mode3) {
    GameBoy gb;
    run_stop_rom(gb, "stop_cgb_mode3_round36_test.gb", "STP36M3OK", "STP36M3NO",
                 int(PPU::kStopLockUnaffected), 0, kRgbCyan);
    // Window row 100 uses rows1.. tile2 (blue), still tracked in mode 3.
    CHECK_EQ(gb.ppu().pixel(100, 100), kRgbBlue);
    CHECK(gb.ppu().pixel(100, 100) != kBlack);
}

GB_TEST(round36_rom_stop_dmg_freeze) {
    std::string error;
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/stop_dmg_freeze_round36_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first");
    if (rom.empty()) return;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    int guard = 0;
    while (!gb.stop_halted() && guard++ < 40) gb.run_frame();
    CHECK_MSG(gb.stop_halted(), "DMG STOP not reached");
    const int line0 = gb.ppu().line();
    const int dot0 = gb.ppu().dot();
    const int cycles = gb.run_frame();  // frozen PPU -> nominal frame cap
    CHECK(cycles > 0);
    CHECK_EQ(gb.ppu().line(), line0);
    CHECK_EQ(gb.ppu().dot(), dot0);
    CHECK_EQ(int(gb.ppu().stop_locks()), int(PPU::kStopLockNone));
    gb.write(0xFF00, 0x00);
    gb.set_button(0x01, true);
    guard = 0;
    while (guard++ < 40) {
        const std::string ser(gb.serial_log().begin(), gb.serial_log().end());
        if (ser.find("STP36DMGOK") != std::string::npos) break;
        gb.run_frame();
    }
    const std::string ser(gb.serial_log().begin(), gb.serial_log().end());
    CHECK_MSG(ser.find("STP36DMGOK") != std::string::npos, ser);
    CHECK_MSG(ser.find("STP36DMGNO") == std::string::npos, ser);
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
}

GB_TEST(round36_rom_window_hdma_and_oam_dma) {
    // CGB ROM: HDMA rewrites tile3 row4 during the line-4 window fetch while
    // a CPU VRAM write in mode 3 is blocked; final frame line 4 starts cyan
    // (old tile data) and turns yellow (HDMA-written data) after the DMA.
    {
        GameBoy gb;
        check_rom_common(gb, "WIN36DMAOK", "WIN36DMANO",
                         "win_dma_round36_test.gb", "win_dma_hdma");
        CHECK_EQ(gb.ppu().pixel(0, 4), kRgbCyan);
        CHECK_EQ(gb.ppu().pixel(140, 4), kRgbYellow);
        CHECK(gb.ppu().pixel(140, 4) != kRgbCyan);  // negative: no HDMA write
    }
    // CGB ROM: OAM DMA from VRAM during the line-4 window fetch; the VRAM
    // bytes reach OAM while the window keeps rendering cyan.
    {
        GameBoy gb;
        check_rom_common(gb, "WIN36OAMOK", "WIN36OAMNO",
                         "win_oam_dma_round36_test.gb", "win_dma_oam");
        CHECK_EQ(gb.ppu().pixel(0, 4), kRgbCyan);
        CHECK_EQ(gb.ppu().pixel(120, 4), kRgbCyan);
        CHECK(gb.ppu().pixel(120, 4) != kRgbYellow);  // negative: BG instead
    }
}
