// Round 35: PPU window / WX / WY edge cases, the OPRI write-timing decision
// and the remaining CGB TAC enable model value.
//
// Sources checked:
//  - Pan Docs "Window" (Y condition cleared at VBlank and by CGB LCDC.5
//    clear, latched when WY==LY; line counter and WX=WX-7 trigger; WX=0
//    switches before the SCX fine-scroll adjustment; DMG WX=166 full-screen
//    window shifted down one scanline).
//  - Pan Docs "Rendering" (mode 3 length 172 + SCX%8 + 6-dot window penalty;
//    WX=0 with SCX%8 != 0 shares one discard dot -> 5 dots).
//  - SameBoy Core/memory.c GB_IO_OPRI (effective priority changes only while
//    boot ROM mapped or KEY0 bit 3 PGB mode; otherwise register-only write)
//    and Core/timing.c GB_emulate_timer_glitch (no TAC enable tick with clock
//    change; kept as documented model value).
#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/ppu.hpp"
#include "polycore/gb/timer.hpp"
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

// Rewrites a v9/v8 state as v7/v6/v5 by dropping the trailing tail bytes.
std::vector<uint8_t> to_legacy_gb27(const std::vector<uint8_t>& blob, uint32_t target) {
    size_t start = 0;
    uint32_t len = 0, ver = 0;
    if (!find_gb27(blob, start, len, ver) || ver < 7 || ver > 12) return {};
    uint32_t drop = 0;
    if (ver >= 12 && target <= 11) drop += 5;  // round-50 MBC6 toggle + camera frame
    if (ver >= 11 && target <= 10) drop += 12809;  // round-48 SGB state block
    if (ver >= 10 && target <= 9) drop += 8;  // round-45 tick_count_ field
    if (ver >= 9 && target <= 8) drop += 1;  // round-43 OAM DMA restart flag
    if (ver >= 8 && target <= 7) drop += 1;  // round-36 STOP lock byte
    if (ver >= 7 && target <= 6) drop += 2;  // OPRI latch + KEY0
    if (ver >= 6 && target <= 5) drop += 1;  // Timer cycle-B byte
    if (drop == 0 || len < drop) return {};
    const uint32_t new_len = len - drop;
    const size_t payload = start + 12;
    std::vector<uint8_t> out = blob;
    out.erase(out.begin() + std::ptrdiff_t(payload + new_len),
              out.begin() + std::ptrdiff_t(payload + len));
    out[start + 4] = uint8_t(target & 0xFF);
    for (int i = 5; i < 8; ++i) out[start + size_t(i)] = 0;
    for (int i = 8; i < 12; ++i) {
        out[start + size_t(i)] = uint8_t((new_len >> ((i - 8) * 8)) & 0xFF);
    }
    reseal(out);
    return out;
}

struct Ppu35 {
    TestIrqSink irq;
    PPU ppu{&irq};

    explicit Ppu35(bool cgb) {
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
    // BG map all tile 0 (colour1). Window map: row0 tile1 (colour2), rows1..31
    // tile2 (colour3); stripe=true fills the window map with tile3 instead.
    void setup(bool cgb, bool stripe = false) {
        lcd_off();
        fill_tile(0x0000, 0xFF, 0x00);
        fill_tile(0x0010, 0x00, 0xFF);
        fill_tile(0x0020, 0xFF, 0xFF);
        fill_tile(0x0030, 0x0F, 0xFF);
        fill_map(0x1800, 0);
        fill_map(0x1C00, stripe ? 3 : 1);
        if (!stripe) {
            for (int i = 0; i < 992; ++i) {
                ppu.write_vram_bank(0, uint16_t(0x1C20 + i), 2);
            }
        }
        ppu.write_reg(0x47, 0xE4);
        if (cgb) {
            set_cram(false, 0, 0, 0x7FFF);
            set_cram(false, 0, 1, 0x03FF);
            set_cram(false, 0, 2, 0x7FE0);
            set_cram(false, 0, 3, 0x7C00);
        }
    }

    void lcd_on(uint8_t lcdc) {
        irq.clear();
        ppu.write_reg(0x40, lcdc);
    }

    void advance_to_line(int line) {
        int guard = 0;
        while (!(ppu.line() == line && ppu.mode() == 2) && guard++ < 4000) {
            ppu.tick(1);
        }
    }

    // Finishes the current target line up to HBlank (mode 0).
    void run_line(int line) {
        int guard = 0;
        while (!(ppu.line() == line && ppu.mode() == 0) && guard++ < 2000) {
            ppu.tick(1);
        }
        CHECK_EQ(ppu.line(), line);
        CHECK_EQ(int(ppu.mode()), 0);
    }
};

int mode3_len_case(bool cgb, uint8_t lcdc, uint8_t scx, uint8_t scy,
                   uint8_t wx, uint8_t wy) {
    Ppu35 f(cgb);
    f.setup(cgb);
    f.ppu.write_reg(0x42, scy);
    f.ppu.write_reg(0x43, scx);
    f.ppu.write_reg(0x4A, wy);
    f.ppu.write_reg(0x4B, wx);
    f.lcd_on(lcdc);
    f.ppu.tick(456);  // line 0 complete
    f.ppu.tick(80);   // line 1 mode 2 -> mode 3
    int guard = 0;
    while (f.ppu.mode() == 3 && guard++ < 500) f.ppu.tick(1);
    return f.ppu.mode3_length();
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
// 1. Window line counter, WY latch, hidden lines, LCD off/on reset
// ---------------------------------------------------------------------------

GB_TEST(round35_window_line_counter_wy_latch_and_lcd_reset) {
    // Visible window lines advance the counter and the window map row only
    // changes every 8 rendered lines (tile row = counter >> 3).
    {
        Ppu35 f(false);
        f.setup(false);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 7);
        f.lcd_on(0xF1);
        f.run_line(0);
        CHECK_EQ(int(f.ppu.window_line()), 1);
        CHECK_EQ(f.ppu.pixel(0, 0), kCol2);
        for (int y = 1; y <= 8; ++y) {
            f.advance_to_line(y);
            f.run_line(y);
        }
        CHECK_EQ(f.ppu.pixel(0, 7), kCol2);
        CHECK_EQ(f.ppu.pixel(0, 8), kCol3);
        CHECK_EQ(int(f.ppu.window_line()), 9);
    }

    // Hidden lines do not advance the counter: WY=0 latches the Y condition
    // at line 0 even while LCDC.5 is off; after 8 hidden lines the window
    // starts at line 8 with row 0 (colour2), not row 8/tile row1 (colour3).
    {
        Ppu35 f(false);
        f.setup(false);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 7);
        f.lcd_on(0xD1);  // LCD on, window off
        for (int y = 0; y <= 7; ++y) {
            f.advance_to_line(y);
            f.run_line(y);
            CHECK_EQ(int(f.ppu.window_line()), 0);
        }
        CHECK_EQ(f.ppu.pixel(0, 7), kCol1);
        f.advance_to_line(8);
        f.ppu.write_reg(0x40, 0xF1);
        f.run_line(8);
        CHECK_EQ(f.ppu.pixel(0, 8), kCol2);
        CHECK(f.ppu.pixel(0, 8) != kCol3);  // negative: hidden lines counted
        CHECK_EQ(int(f.ppu.window_line()), 1);
    }

    // Positive WY check with counter 0: WY=8 matches at line 8 and the
    // window starts there even after being disabled for lines 0..7.
    {
        Ppu35 f(false);
        f.setup(false);
        f.ppu.write_reg(0x4A, 8);
        f.ppu.write_reg(0x4B, 7);
        f.lcd_on(0xD1);
        for (int y = 0; y <= 7; ++y) {
            f.advance_to_line(y);
            f.run_line(y);
        }
        CHECK_EQ(f.ppu.pixel(0, 7), kCol1);
        f.advance_to_line(8);
        f.ppu.write_reg(0x40, 0xF1);
        f.run_line(8);
        CHECK_EQ(f.ppu.pixel(0, 8), kCol2);
        CHECK_EQ(int(f.ppu.window_line()), 1);
    }

    // WY is only checked while the counter is 0. CGB: render 4 window lines,
    // clear LCDC.5 (resets the Y condition but not the line counter), set
    // WY=8, match LY=8 is skipped because counter=4 != 0, then re-enable the
    // window on line 8: the window must stay hidden (BG colour1/yellow).
    {
        Ppu35 f(true);
        f.setup(true);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 7);
        f.lcd_on(0xF1);
        for (int y = 0; y <= 3; ++y) {
            f.advance_to_line(y);
            f.run_line(y);
        }
        CHECK_EQ(int(f.ppu.window_line()), 4);
        CHECK_EQ(f.ppu.pixel(0, 0), kRgbCyan);
        f.advance_to_line(4);
        f.ppu.write_reg(0x4A, 8);        // WY=8
        f.ppu.write_reg(0x40, 0xD1);     // clear LCDC.5: resets Y on CGB
        f.run_line(4);
        CHECK_EQ(f.ppu.pixel(0, 4), kRgbYellow);
        for (int y = 5; y <= 7; ++y) {
            f.advance_to_line(y);
            f.run_line(y);
        }
        CHECK_EQ(f.ppu.pixel(0, 7), kRgbYellow);
        f.advance_to_line(8);
        f.ppu.write_reg(0x40, 0xF1);     // re-enable window on line 8
        f.run_line(8);
        CHECK_EQ(f.ppu.pixel(0, 8), kRgbYellow);
        CHECK(f.ppu.pixel(0, 8) != kRgbBlue);  // negative: WY re-trigger
        CHECK_EQ(int(f.ppu.window_line()), 4);
    }

    // LCD off/on resets the line counter and Y condition: after rendering 10
    // window lines, the next frame starts again at window row 0.
    {
        Ppu35 f(false);
        f.setup(false);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 7);
        f.lcd_on(0xF1);
        for (int y = 0; y <= 9; ++y) {
            f.advance_to_line(y);
            f.run_line(y);
        }
        CHECK_EQ(f.ppu.pixel(0, 9), kCol3);
        f.ppu.write_reg(0x40, 0x00);
        CHECK_EQ(int(f.ppu.window_line()), 0);
        CHECK(!f.ppu.wy_condition_latched());
        f.lcd_on(0xF1);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(0, 0), kCol2);
        CHECK(f.ppu.pixel(0, 0) != kCol3);
        CHECK_EQ(int(f.ppu.window_line()), 1);
    }
}

// ---------------------------------------------------------------------------
// 2. WX ranges, shifts, WX=0 visibility and negative range cases
// ---------------------------------------------------------------------------

GB_TEST(round35_window_wx_ranges_and_negatives) {
    // WX 1..6: window starts before x=0 and is shifted left by 7-WX columns.
    for (int wx = 1; wx <= 6; ++wx) {
        Ppu35 f(false);
        f.setup(false, true);  // striped window tile3
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, uint8_t(wx));
        f.lcd_on(0xF1);
        f.run_line(0);
        const int col = 7 - wx;
        CHECK_EQ(f.ppu.pixel(0, 0), col >= 4 ? kCol3 : kCol2);
        CHECK(f.ppu.pixel(0, 0) != kCol1);  // negative: window hidden
        const int x_col4 = 4 - col;
        if (x_col4 >= 0 && x_col4 < 8) {
            CHECK_EQ(f.ppu.pixel(x_col4, 0), kCol3);  // window column 4
        }
    }

    // WX=0, SCX=0: window is visible and covers the line from x=0 (negative
    // case against the rejected "WX=0 is invisible" reading). 6-dot penalty.
    {
        Ppu35 f(false);
        f.setup(false);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 0);
        f.lcd_on(0xF1);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(0, 0), kCol2);
        CHECK(f.ppu.pixel(0, 0) != kCol1);
        CHECK_EQ(f.ppu.mode3_length(), 178);
    }

    // WX=0, SCX=5: switched before the fine-scroll adjustment, shifted left
    // by SCX%8=5 columns; mode 3 = 172+5+6-1 = 182 dots.
    {
        Ppu35 f(false);
        f.setup(false, true);
        f.ppu.write_reg(0x43, 5);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 0);
        f.lcd_on(0xF1);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(0, 0), kCol3);  // window column 5
        CHECK_EQ(f.ppu.pixel(3, 0), kCol2);  // next tile column 0
        CHECK(f.ppu.pixel(0, 0) != kCol1);
        CHECK(f.ppu.pixel(0, 0) != kCol2);  // negative: no shift
        CHECK_EQ(f.ppu.mode3_length(), 182);
        CHECK(f.ppu.mode3_length() != 183);  // negative: full 6-dot penalty
    }

    // WX 7..166 normal trigger at x = WX-7.
    {
        Ppu35 f(false);
        f.setup(false);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 15);
        f.lcd_on(0xF1);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(7, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(8, 0), kCol2);
        CHECK(f.ppu.pixel(8, 0) != kCol1);
    }
    {
        Ppu35 f(false);
        f.setup(false);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 80);
        f.lcd_on(0xF1);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(72, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(73, 0), kCol2);
        CHECK(f.ppu.pixel(72, 0) != kCol2);  // negative: starts one pixel early
    }

    // WX>=167 never reaches the trigger: BG only, counter stays 0.
    for (int wx : {167, 255}) {
        Ppu35 f(false);
        f.setup(false);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, uint8_t(wx));
        f.lcd_on(0xF1);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(159, 0), kCol1);
        CHECK(f.ppu.pixel(159, 0) != kCol2);
        CHECK_EQ(int(f.ppu.window_line()), 0);
        CHECK(!f.ppu.window_started());
    }

    // Mode 3 lengths: SCX fine scroll + 6-dot window penalty (WX 1..6 keeps
    // the plain 6-dot penalty, WX=0 with fine SCX uses 5 dots).
    CHECK_EQ(mode3_len_case(false, 0xB1, 0, 0, 7, 0), 178);
    CHECK_EQ(mode3_len_case(false, 0xB1, 5, 0, 10, 0), 183);
    CHECK_EQ(mode3_len_case(false, 0xB1, 5, 0, 1, 0), 183);
    CHECK_EQ(mode3_len_case(false, 0xB1, 5, 0, 0, 0), 182);
    CHECK_EQ(mode3_len_case(false, 0xB1, 7, 0, 7, 0), 185);
    CHECK_EQ(mode3_len_case(false, 0xB1, 5, 0, 167, 0), 177);
    CHECK_EQ(mode3_len_case(false, 0xB1, 5, 0, 255, 0), 177);
}

// ---------------------------------------------------------------------------
// 3. Window enabled during mode 3 and mid-line starts
// ---------------------------------------------------------------------------

GB_TEST(round35_window_mode3_enable_and_midline_start) {
    // Enabling LCDC.5 early in mode 3 (before the WX trigger) starts the
    // window at x=WX-7 on the same line.
    {
        Ppu35 f(false);
        f.setup(false);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 80);  // trigger x=73, around dot 165
        f.lcd_on(0xD1);             // window off
        int guard = 0;
        while (!(f.ppu.line() == 0 && f.ppu.mode() == 3 && f.ppu.dot() >= 90) &&
               guard++ < 500) {
            f.ppu.tick(1);
        }
        CHECK_EQ(int(f.ppu.mode()), 3);
        CHECK(f.ppu.pixel_cursor() < 73);
        f.ppu.write_reg(0x40, 0xF1);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(72, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(73, 0), kCol2);
        CHECK(f.ppu.pixel(72, 0) != kCol2);
        CHECK_EQ(int(f.ppu.window_line()), 1);
    }

    // Negative: enabling LCDC.5 during mode 3 AFTER the WX trigger passed
    // must not start the window on that line; the next line starts normally.
    {
        Ppu35 f(false);
        f.setup(false);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 80);
        f.lcd_on(0xD1);
        int guard = 0;
        while (!(f.ppu.line() == 0 && f.ppu.mode() == 3 &&
                 f.ppu.pixel_cursor() >= 74) && guard++ < 700) {
            f.ppu.tick(1);
        }
        CHECK_EQ(int(f.ppu.mode()), 3);
        f.ppu.write_reg(0x40, 0xF1);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(159, 0), kCol1);
        CHECK(f.ppu.pixel(159, 0) != kCol2);
        CHECK_EQ(int(f.ppu.window_line()), 0);
        f.advance_to_line(1);
        f.run_line(1);
        CHECK_EQ(f.ppu.pixel(72, 1), kCol1);
        CHECK_EQ(f.ppu.pixel(73, 1), kCol2);
        CHECK_EQ(int(f.ppu.window_line()), 1);
    }
}

// ---------------------------------------------------------------------------
// 4. Window edges: WX=166 (DMG bug / CGB pixel), WY 140..144
// ---------------------------------------------------------------------------

GB_TEST(round35_window_edges_and_cgb_wx166) {
    // CGB WX=166: normal single right-edge pixel at x=159, counts one window
    // line, 6-dot penalty.
    {
        Ppu35 f(true);
        f.setup(true);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 166);
        f.lcd_on(0xF1);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(158, 0), kRgbYellow);
        CHECK_EQ(f.ppu.pixel(159, 0), kRgbCyan);
        CHECK(f.ppu.pixel(158, 0) != kRgbCyan);
        CHECK_EQ(f.ppu.pixel(0, 0), kRgbYellow);
        CHECK_EQ(int(f.ppu.window_line()), 1);
        CHECK_EQ(f.ppu.mode3_length(), 178);
    }

    // DMG WX=166 bug: line 0 is BG; from line 1 the full-width window is
    // shifted down one scanline (line 1 = window row 0; line 8 is the 8th
    // window line, tile row0; line 9 starts tile row1).
    {
        Ppu35 f(false);
        f.setup(false);
        f.ppu.write_reg(0x4A, 0);
        f.ppu.write_reg(0x4B, 166);
        f.lcd_on(0xF1);
        f.run_line(0);
        CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(159, 0), kCol1);
        CHECK(f.ppu.pixel(159, 0) != kCol2);  // negative: CGB pixel behaviour
        CHECK_EQ(int(f.ppu.window_line()), 0);
        for (int y = 1; y <= 9; ++y) {
            f.advance_to_line(y);
            f.run_line(y);
        }
        CHECK_EQ(f.ppu.pixel(0, 1), kCol2);
        CHECK_EQ(f.ppu.pixel(159, 1), kCol2);
        CHECK_EQ(f.ppu.pixel(0, 8), kCol2);
        CHECK_EQ(f.ppu.pixel(0, 9), kCol3);
    }

    // WY=140: window starts on line 140, four visible rows (140..143); the
    // counter is 4 at HBlank of line 143 (before VBlank resets it).
    {
        Ppu35 f(false);
        f.setup(false);
        f.ppu.write_reg(0x4A, 140);
        f.ppu.write_reg(0x4B, 7);
        f.lcd_on(0xF1);
        for (int y = 0; y <= 143; ++y) {
            f.advance_to_line(y);
            f.run_line(y);
        }
        CHECK_EQ(f.ppu.pixel(0, 139), kCol1);
        CHECK_EQ(f.ppu.pixel(0, 140), kCol2);
        CHECK_EQ(f.ppu.pixel(0, 143), kCol2);
        CHECK_EQ(int(f.ppu.window_line()), 4);
    }

    // WY=143: only line 143 shows the window.
    {
        Ppu35 f(false);
        f.setup(false);
        f.ppu.write_reg(0x4A, 143);
        f.ppu.write_reg(0x4B, 7);
        f.lcd_on(0xF1);
        for (int y = 0; y <= 143; ++y) {
            f.advance_to_line(y);
            f.run_line(y);
        }
        CHECK_EQ(f.ppu.pixel(0, 142), kCol1);
        CHECK_EQ(f.ppu.pixel(0, 143), kCol2);
        CHECK_EQ(int(f.ppu.window_line()), 1);
    }

    // WY=144 (outside visible range): never starts; negative WY=143 check
    // against "WY>143 still shows on line 0/one line".
    {
        Ppu35 f(false);
        f.setup(false);
        f.ppu.write_reg(0x4A, 144);
        f.ppu.write_reg(0x4B, 7);
        f.lcd_on(0xF1);
        for (int y = 0; y <= 143; ++y) {
            f.advance_to_line(y);
            f.run_line(y);
        }
        CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(0, 143), kCol1);
        CHECK_EQ(int(f.ppu.window_line()), 0);
    }
}

// ---------------------------------------------------------------------------
// 5. Dedicated R35 ROMs (one ROM + marker per window case)
// ---------------------------------------------------------------------------

GB_TEST(round35_rom_window_line_counter) {
    GameBoy gb;
    check_rom_common(gb, "WIN35CNTOK", "WIN35CNTNO",
                     "win_line_counter_round35_test.gb", "win_line_counter");
    CHECK_EQ(gb.ppu().pixel(0, 7), kCol1);
    CHECK_EQ(gb.ppu().pixel(0, 8), kCol2);
    CHECK(gb.ppu().pixel(0, 8) != kCol3);  // negative: hidden lines counted
    CHECK_EQ(gb.ppu().pixel(0, 15), kCol2);
    CHECK_EQ(gb.ppu().pixel(0, 16), kCol3);
}

GB_TEST(round35_rom_window_wy_check) {
    GameBoy gb;
    check_rom_common(gb, "WIN35WYOK", "WIN35WYNO",
                     "win_wy_check_round35_test.gb", "win_wy_check");
    CHECK(gb.is_cgb());
    CHECK_EQ(gb.ppu().pixel(0, 0), kRgbCyan);
    CHECK_EQ(gb.ppu().pixel(0, 4), kRgbCyan);
    CHECK_EQ(gb.ppu().pixel(0, 5), kRgbYellow);
    CHECK_EQ(gb.ppu().pixel(0, 8), kRgbYellow);
    CHECK_EQ(gb.ppu().pixel(73, 8), kRgbYellow);
    CHECK(gb.ppu().pixel(73, 8) != kRgbBlue);  // negative: WY re-trigger at line 8
    CHECK_EQ(gb.ppu().pixel(0, 20), kRgbYellow);
}

GB_TEST(round35_rom_window_wx_range) {
    GameBoy gb;
    check_rom_common(gb, "WIN35WXOK", "WIN35WXNO",
                     "win_wx_range_round35_test.gb", "win_wx_range");
    CHECK_EQ(gb.ppu().pixel(0, 0), kCol3);   // shifted: window column 6
    CHECK_EQ(gb.ppu().pixel(1, 0), kCol3);
    CHECK_EQ(gb.ppu().pixel(2, 0), kCol2);   // next tile column 0
    CHECK_EQ(gb.ppu().pixel(6, 0), kCol3);   // column 4 of second tile
    CHECK(gb.ppu().pixel(0, 0) != kCol2);    // negative: no left shift
    CHECK(gb.ppu().pixel(0, 0) != kCol1);    // negative: window hidden
}

GB_TEST(round35_rom_window_mode3_enable) {
    GameBoy gb;
    check_rom_common(gb, "WIN35M3OK", "WIN35M3NO",
                     "win_mode3_enable_round35_test.gb", "win_mode3_enable");
    CHECK_EQ(gb.ppu().pixel(73, 0), kCol1);
    CHECK_EQ(gb.ppu().pixel(73, 19), kCol1);
    CHECK_EQ(gb.ppu().pixel(72, 20), kCol1);
    CHECK_EQ(gb.ppu().pixel(73, 20), kCol2);  // same-line mid-mode3 start
    CHECK(gb.ppu().pixel(72, 20) != kCol2);   // negative: start one pixel early
    CHECK_EQ(gb.ppu().pixel(73, 21), kCol2);
    CHECK_EQ(gb.ppu().pixel(73, 28), kCol3);  // window row 8 -> tile row 1
    CHECK_EQ(gb.ppu().pixel(72, 28), kCol1);
}

GB_TEST(round35_rom_window_midline_start) {
    GameBoy gb;
    check_rom_common(gb, "WIN35MIDOK", "WIN35MIDNO",
                     "win_midline_start_round35_test.gb", "win_midline_start");
    CHECK_EQ(gb.ppu().pixel(72, 0), kCol1);
    CHECK_EQ(gb.ppu().pixel(73, 0), kCol2);
    CHECK_EQ(gb.ppu().pixel(0, 0), kCol1);
    CHECK(gb.ppu().pixel(72, 0) != kCol2);  // negative: starts at x=73
    CHECK_EQ(gb.ppu().pixel(73, 7), kCol2);
    CHECK_EQ(gb.ppu().pixel(73, 8), kCol3);
    CHECK_EQ(gb.ppu().pixel(72, 8), kCol1);
}

GB_TEST(round35_rom_window_edge) {
    GameBoy gb;
    check_rom_common(gb, "WIN35EDGEOK", "WIN35EDGENO",
                     "win_edge_round35_test.gb", "win_edge");
    CHECK_EQ(gb.ppu().pixel(0, 0), kCol1);
    CHECK_EQ(gb.ppu().pixel(159, 0), kCol1);
    CHECK(gb.ppu().pixel(159, 0) != kCol2);  // negative: CGB WX=166 pixel
    CHECK_EQ(gb.ppu().pixel(0, 1), kCol2);
    CHECK_EQ(gb.ppu().pixel(159, 1), kCol2);
    CHECK_EQ(gb.ppu().pixel(0, 8), kCol2);
    CHECK_EQ(gb.ppu().pixel(0, 9), kCol3);
}

GB_TEST(round35_rom_window_scx_penalty) {
    GameBoy gb;
    check_rom_common(gb, "WIN35SCXOK", "WIN35SCXNO",
                     "win_scx_penalty_round35_test.gb", "win_scx_penalty");
    CHECK_EQ(gb.ppu().pixel(0, 0), kCol1);
    CHECK_EQ(gb.ppu().pixel(2, 0), kCol1);
    CHECK_EQ(gb.ppu().pixel(3, 0), kCol2);
    CHECK(gb.ppu().pixel(2, 0) != kCol2);
    CHECK_EQ(gb.ppu().pixel(3, 7), kCol2);
    CHECK_EQ(gb.ppu().pixel(3, 8), kCol3);
    CHECK_EQ(gb.ppu().pixel(2, 8), kCol1);
}

GB_TEST(round35_rom_window_lcd_toggle) {
    GameBoy gb;
    check_rom_common(gb, "WIN35LCDOK", "WIN35LCDNO",
                     "win_lcd_toggle_round35_test.gb", "win_lcd_toggle");
    CHECK_EQ(gb.ppu().pixel(0, 0), kCol2);
    CHECK_EQ(gb.ppu().pixel(0, 7), kCol2);
    CHECK_EQ(gb.ppu().pixel(0, 8), kCol3);
    CHECK_EQ(gb.ppu().pixel(159, 7), kCol2);
    CHECK_EQ(gb.ppu().pixel(159, 8), kCol3);
    CHECK(gb.ppu().pixel(0, 0) != kCol3);  // negative: counter not reset
}

GB_TEST(round35_rom_window_double_speed) {
    GameBoy gb;
    check_rom_common(gb, "WIN35DSOK", "WIN35DSNO",
                     "win_double_speed_round35_test.gb", "win_double_speed");
    CHECK(gb.is_cgb());
    CHECK(gb.double_speed());
    CHECK_EQ(gb.ppu().pixel(7, 0), kRgbYellow);
    CHECK_EQ(gb.ppu().pixel(8, 0), kRgbCyan);
    CHECK(gb.ppu().pixel(7, 0) != kRgbCyan);  // negative: starts at x=8
    CHECK_EQ(gb.ppu().pixel(8, 7), kRgbCyan);
    CHECK_EQ(gb.ppu().pixel(8, 8), kRgbBlue);
    CHECK_EQ(gb.ppu().pixel(7, 8), kRgbYellow);
    CHECK_EQ(gb.ppu().pixel(0, 0), kRgbYellow);
    CHECK_EQ(gb.ppu().pixel(0, 8), kRgbYellow);
}

// ---------------------------------------------------------------------------
// 6. OPRI write timing decision and remaining CGB TAC model value
// ---------------------------------------------------------------------------

GB_TEST(round35_opri_write_timing_and_tac_model_value) {
    // Post-boot PPU: write updates only the readable register. The effective
    // priority latch changes only with the boot/PGB unlock (SameBoy
    // memory.c GB_IO_OPRI).
    {
        TestIrqSink irq;
        PPU ppu(&irq);
        ppu.reset(true, false, true);
        irq.clear();
        CHECK(!ppu.opri_priority_unlocked());
        ppu.write_reg(0x6C, 0x01);
        CHECK_EQ(int(ppu.read_reg(0x6C)), 1);
        CHECK(!ppu.opri_priority_dmg());  // negative: instant switch after boot
        ppu.set_opri_priority_unlocked(true);
        ppu.write_reg(0x6C, 0x00);
        CHECK_EQ(int(ppu.read_reg(0x6C)), 0);
        CHECK(!ppu.opri_priority_dmg());
        ppu.write_reg(0x6C, 0x01);
        CHECK_EQ(int(ppu.read_reg(0x6C)), 1);
        CHECK(ppu.opri_priority_dmg());   // unlocked write takes effect
    }

    // Boot ROM mapped (post_boot=false): priority is unlocked immediately.
    {
        TestIrqSink irq;
        PPU ppu(&irq);
        ppu.reset(true, false, false);
        CHECK(ppu.opri_priority_unlocked());
        ppu.write_reg(0x6C, 0x01);
        CHECK(ppu.opri_priority_dmg());
        ppu.write_reg(0x6C, 0x00);
        CHECK(!ppu.opri_priority_dmg());
    }

    // Non-CGB: OPRI reads $FF, all writes are ignored.
    {
        TestIrqSink irq;
        PPU ppu(&irq);
        ppu.reset(false, false, true);
        ppu.write_reg(0x6C, 0x01);
        CHECK_EQ(int(ppu.read_reg(0x6C)), 0xFF);
        CHECK(!ppu.opri_priority_dmg());
    }

    // Machine path: KEY0 bit 3 selects PGB mode and unlocks OPRI writes even
    // after boot. Without PGB the latch stays independent of the register.
    {
        const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
        CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
        if (!cgb_rom.empty()) {
            std::string error;
            GameBoy gb;
            CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
            gb.write(0xFF6C, 0x01);
            CHECK_EQ(int(gb.read(0xFF6C)), 1);
            CHECK(!gb.ppu().opri_priority_dmg());
            gb.write(0xFF4C, 0x08);  // KEY0 PGB bit
            CHECK(gb.ppu().opri_priority_unlocked());
            gb.write(0xFF6C, 0x00);
            CHECK_EQ(int(gb.read(0xFF6C)), 0);
            CHECK(!gb.ppu().opri_priority_dmg());
            gb.write(0xFF6C, 0x01);
            CHECK_EQ(int(gb.read(0xFF6C)), 1);
            CHECK(gb.ppu().opri_priority_dmg());
            gb.write(0xFF4C, 0x00);  // leave PGB mode: latch stays set
            CHECK(!gb.ppu().opri_priority_unlocked());
            CHECK(gb.ppu().opri_priority_dmg());
            gb.write(0xFF6C, 0x00);
            CHECK_EQ(int(gb.read(0xFF6C)), 0);
            CHECK(gb.ppu().opri_priority_dmg());  // register-only write
        }
    }

    // CGB TAC enable with simultaneous clock switch: MODEL VALUE no tick
    // (SameBoy GB_emulate_timer_glitch; Pan Docs "may or may not tick").
    for (int model = 0; model < 2; ++model) {
        TestIrqSink irq;
        Timer t(&irq);
        t.set_cgb(model != 0);
        t.reset();
        t.write(3, 0x00);
        t.write(2, 0x55);
        t.write(1, 0x40);
        t.write(0, 0x00);
        t.tick(8);  // counter=8: old selectable bit3=1, new bit9=0
        t.write(3, 0x01);  // timer still disabled, clock select mode1
        CHECK_EQ(int(t.read(1)), 0x40);
        t.write(3, 0x04);  // enable + switch to mode0 (bit9=0)
        CHECK_EQ(int(t.read(1)), 0x40);  // MODEL VALUE: no enable tick
        CHECK(t.read(1) != 0x41);        // negative: tick-on-enable variant
        t.tick(1015);
        CHECK_EQ(int(t.read(1)), 0x40);
        t.tick(1);  // counter=1024: bit9 falls -> one tick
        CHECK_EQ(int(t.read(1)), 0x41);
    }
}

// ---------------------------------------------------------------------------
// 7. Save state: GB27 v7 new fields, round-trip, legacy v6/v5 reset
// ---------------------------------------------------------------------------

GB_TEST(round35_save_state_v7_and_legacy) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty()) return;
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
    gb.write(0xFF4C, 0x08);  // PGB mode
    gb.write(0xFF6C, 0x01);  // register=1 and effective latch=1
    CHECK(gb.ppu().opri_priority_dmg());
    const std::vector<uint8_t> blob = gb.save_state();
    size_t start = 0;
    uint32_t len = 0, ver = 0;
    CHECK(find_gb27(blob, start, len, ver));
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
    CHECK_EQ(len, 27139u);
    const size_t payload = start + 12;
    CHECK_EQ(int(blob[payload + len - 5 - 12809 - 12]), 1);    // OPRI priority latch
    CHECK_EQ(int(blob[payload + len - 5 - 12809 - 11]), 0x08); // KEY0
    CHECK_EQ(int(blob[payload + len - 5 - 12809 - 13]), 0);    // R33 Timer cycle-B unchanged
    CHECK_EQ(int(blob[payload + len - 5 - 12809 - 10]), 0);    // R36 STOP lock byte
    CHECK_EQ(int(blob[payload + len - 5 - 12809 - 9]), 0);    // R43 restart flag

    GameBoy copy;
    CHECK_MSG(copy.load_rom(cgb_rom, &error), error);
    CHECK_MSG(copy.load_state(blob, &error), error);
    CHECK_EQ(int(copy.read(0xFF6C)), 1);
    CHECK(copy.ppu().opri_priority_dmg());
    CHECK(copy.ppu().opri_priority_unlocked());
    CHECK(copy.save_state() == blob);

    // Post-boot locked write: register=0, latch stays 1. Both fields must
    // survive independently in v7.
    gb.write(0xFF4C, 0x00);
    gb.write(0xFF6C, 0x00);
    CHECK_EQ(int(gb.read(0xFF6C)), 0);
    CHECK(gb.ppu().opri_priority_dmg());
    const std::vector<uint8_t> blob2 = gb.save_state();
    CHECK(find_gb27(blob2, start, len, ver));
    CHECK_EQ(int(blob2[payload + len - 5 - 12809 - 12]), 1);
    CHECK_EQ(int(blob2[payload + len - 5 - 12809 - 11]), 0);
    GameBoy copy2;
    CHECK_MSG(copy2.load_rom(cgb_rom, &error), error);
    CHECK_MSG(copy2.load_state(blob2, &error), error);
    CHECK_EQ(int(copy2.read(0xFF6C)), 0);
    CHECK(copy2.ppu().opri_priority_dmg());  // latch restored, not opri_
    CHECK(!copy2.ppu().opri_priority_unlocked());
    CHECK(copy2.save_state() == blob2);

    // Legacy GB27 v6 (no OPRI latch / KEY0 bytes) still loads: latch is
    // restored from the OPRI register (old immediate-write semantics), KEY0
    // resets to 0. Loading the register=0 state with legacy semantics gives
    // latch=0 even though the dirty machine had latch=1.
    const std::vector<uint8_t> v6 = to_legacy_gb27(blob2, 6);
    CHECK(!v6.empty());
    {
        size_t s = 0;
        uint32_t l = 0, v = 0;
        CHECK(find_gb27(v6, s, l, v));
        CHECK_EQ(v, 6u);
        CHECK_EQ(l, 14313u);
    }
    GameBoy legacy6;
    CHECK_MSG(legacy6.load_rom(cgb_rom, &error), error);
    CHECK_MSG(legacy6.load_state(blob2, &error), error);  // dirty latch=1
    CHECK(legacy6.ppu().opri_priority_dmg());
    CHECK_MSG(legacy6.load_state(v6, &error), error);
    CHECK_EQ(int(legacy6.read(0xFF6C)), 0);
    CHECK(!legacy6.ppu().opri_priority_dmg());
    CHECK(!legacy6.ppu().opri_priority_unlocked());
    legacy6.write(0xFF6C, 0x01);  // post-boot locked write stays register-only
    CHECK_EQ(int(legacy6.read(0xFF6C)), 1);
    CHECK(!legacy6.ppu().opri_priority_dmg());

    // Legacy GB27 v5 (also without the R33 Timer cycle-B byte) loads: the
    // new latch/KEY0 fields and the Timer cycle-B state reset.
    const std::vector<uint8_t> v5 = to_legacy_gb27(blob, 5);
    CHECK(!v5.empty());
    {
        size_t s = 0;
        uint32_t l = 0, v = 0;
        CHECK(find_gb27(v5, s, l, v));
        CHECK_EQ(v, 5u);
        CHECK_EQ(l, 14312u);
    }
    GameBoy legacy5;
    CHECK_MSG(legacy5.load_rom(cgb_rom, &error), error);
    CHECK_MSG(legacy5.load_state(blob, &error), error);  // dirty latch=1/key0=8
    CHECK_MSG(legacy5.load_state(v5, &error), error);
    CHECK_EQ(int(legacy5.read(0xFF6C)), 1);
    CHECK(legacy5.ppu().opri_priority_dmg());  // restored from opri register=1
    CHECK(!legacy5.ppu().opri_priority_unlocked());
    CHECK(!legacy5.timer().reload_cycle_active());
}
