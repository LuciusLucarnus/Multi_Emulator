// Round 34: close the two remaining accuracy assumptions in the PPU sprite
// rules and the timer: CGB OPRI / object priority, the 10-sprite scan limit
// and its edge cases, and the CGB TAC quirks.
//
// Sources checked:
//  - Pan Docs "OAM": Selection priority (sequential OAM scan, first up to 10
//    Y matches, X=0 / X>=168 hidden but still counted, Y=0 not selected),
//    Drawing priority (Non-CGB: smaller X then OAM index; CGB: OAM index;
//    object priority before BG-over-OBJ masking), object priority interaction
//    with "BG over OBJ".
//  - Pan Docs "GBC Enhancements" FF6C OPRI: bit 0 = 0 CGB-style priority,
//    1 = DMG-style priority; reads $FF in Non-CGB mode.
//  - Pan Docs "Tile Maps": CGB priority table (BG attribute bit 7 per tile,
//    LCDC bit 0 master priority, OAM attribute bit 7; BG colour index 0
//    always lets the OBJ through).
//  - Pan Docs "Accessing VRAM and OAM" / "OAM DMA Transfer": OAM is blocked
//    in modes 2/3 and during OAM DMA the PPU reads $FF, so mode 2 skips all
//    sprites while DMA runs.
//  - Pan Docs "Timer Obscure Behaviour": CGB TAC disable sends no TIMA tick
//    ("This does not happen on Color models"), clock-select 1->0 ticks,
//    enabling while the old selected bit is 1 "may or may not" tick on Color
//    models ("varies between individual consoles").
//  - SameBoy Core/memory.c GB_IO_OPRI, Core/display.c (sprite fetch/overlay
//    priority), Core/timing.c GB_emulate_timer_glitch (old TAC disabled ->
//    no enable tick; DMG disable tick; clock 1->0 tick).
//
// Round 35 correction: OPRI changes the effective priority immediately only
// while the boot ROM is mapped or PGB mode is selected (KEY0 bit 3); after
// boot unmapping a write changes only the readable register (SameBoy
// Core/memory.c; Pan Docs "TO BE VERIFIED: does not have an effect, at least
// not an instant effect"). Non-CGB always uses DMG priority. CGB TAC enable
// with clock change remains the no-tick model value (SameBoy guard).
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

// DMG default palette shades (0xAARRGGBB).
constexpr uint32_t kCol0 = 0xFF9BBC0Fu;
constexpr uint32_t kCol1 = 0xFF8BAC0Fu;
constexpr uint32_t kCol2 = 0xFF306230u;
constexpr uint32_t kCol3 = 0xFF0F380Fu;

// CGB RGB555 colours after the default (correction-off) conversion.
constexpr uint32_t kRgbWhite = 0xFFFFFFFFu;
constexpr uint32_t kRgbRed = 0xFFFF0000u;
constexpr uint32_t kRgbGreen = 0xFF00FF00u;
constexpr uint32_t kRgbBlue = 0xFF0000FFu;
constexpr uint32_t kRgbYellow = 0xFFFFFF00u;
constexpr uint32_t kRgbMagenta = 0xFFFF00FFu;
constexpr uint32_t kRgbCyan = 0xFF00FFFFu;

// Golden screenshot hashes: FNV-1a over the complete 160x144 ARGB
// framebuffer after two full frames (the first frame after LCD on is blank).
constexpr uint32_t kGoldenDmgSpriteScene = 0x58894005u;
constexpr uint32_t kGoldenCgbOpri0Scene = 0x6B8A3625u;
constexpr uint32_t kGoldenCgbOpri1Scene = 0xE45AE145u;
constexpr uint32_t kGoldenLimitX0Y0Scene = 0xABC87545u;

uint32_t fnv1a(const uint8_t* data, size_t len) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < len; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
}

uint32_t framebuffer_hash(const PPU& ppu) {
    return fnv1a(reinterpret_cast<const uint8_t*>(ppu.framebuffer()),
                 size_t(PPU::kWidth) * size_t(PPU::kHeight) * 4u);
}

struct Ppu34 {
    TestIrqSink irq;
    PPU ppu{&irq};

    explicit Ppu34(bool cgb, bool compat = false) {
        ppu.reset(cgb, compat);
        irq.clear();
    }

    void lcd_off() { ppu.write_reg(0x40, 0x00); }

    void fill_tile(uint8_t bank, uint16_t vram_offset, uint8_t lo, uint8_t hi) {
        for (int row = 0; row < 8; ++row) {
            ppu.write_vram_bank(bank, uint16_t(vram_offset + row * 2), lo);
            ppu.write_vram_bank(bank, uint16_t(vram_offset + row * 2 + 1), hi);
        }
    }

    void set_obj(int index, uint8_t y, uint8_t x, uint8_t tile, uint8_t attr) {
        const uint16_t a = uint16_t(index * 4);
        ppu.write_oam(a, y);
        ppu.write_oam(uint16_t(a + 1), x);
        ppu.write_oam(uint16_t(a + 2), tile);
        ppu.write_oam(uint16_t(a + 3), attr);
    }

    void clear_oam() {
        for (int i = 0; i < 0xA0; ++i) ppu.write_oam(uint16_t(i), 0);
    }

    void clear_map(uint16_t base, uint8_t bank, uint8_t value) {
        for (int i = 0; i < 0x400; ++i) {
            ppu.write_vram_bank(bank, uint16_t(base + i), value);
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

    void render_line(int line, uint8_t lcdc = 0x93) {
        ppu.write_reg(0x40, 0x00);
        ppu.write_reg(0x40, lcdc);
        irq.clear();
        ppu.tick(line * 456 + 80);
        int guard = 0;
        while (ppu.mode() == 3 && ppu.line() == line && guard < 400) {
            ppu.tick(1);
            ++guard;
        }
    }

    void render_two_frames(uint8_t lcdc = 0x93) {
        ppu.write_reg(0x40, lcdc);
        ppu.clear_frame_complete();
        int guard = 0;
        while (!ppu.frame_complete() && guard++ < 300000) ppu.tick(1);
        CHECK(ppu.frame_complete());
        ppu.clear_frame_complete();
        guard = 0;
        while (!ppu.frame_complete() && guard++ < 300000) ppu.tick(1);
        CHECK(ppu.frame_complete());
    }
};

void basic_dmg_scene(Ppu34& f) {
    f.lcd_off();
    f.fill_tile(0, 0x0000, 0x00, 0x00);  // tile 0: colour index 0 (BG colour 0)
    f.fill_tile(0, 0x0010, 0xFF, 0x00);  // tile 1: colour index 1
    f.fill_tile(0, 0x0020, 0x00, 0xFF);  // tile 2: colour index 2
    f.fill_tile(0, 0x0030, 0xFF, 0xFF);  // tile 3: colour index 3
    f.clear_map(0x1800, 0, 0);           // background = tile 0 (colour 0)
    f.clear_oam();
    f.ppu.write_reg(0x47, 0xE4);  // BGP: identity
    f.ppu.write_reg(0x48, 0xE4);  // OBP0: identity
    f.ppu.write_reg(0x49, 0x1B);  // OBP1: reversed
    f.ppu.write_reg(0x42, 0x00);  // SCY
    f.ppu.write_reg(0x43, 0x00);  // SCX
}

void basic_cgb_scene(Ppu34& f) {
    f.lcd_off();
    f.fill_tile(0, 0x0000, 0x00, 0x00);
    f.fill_tile(0, 0x0010, 0xFF, 0x00);
    f.fill_tile(0, 0x0020, 0x00, 0xFF);
    f.fill_tile(0, 0x0030, 0xFF, 0xFF);
    f.clear_map(0x1800, 0, 0);
    f.clear_map(0x1800, 1, 0);
    f.clear_oam();
    f.ppu.write_reg(0x42, 0x00);
    f.ppu.write_reg(0x43, 0x00);
}

uint32_t find_gb27_version(const std::vector<uint8_t>& blob, uint32_t& len) {
    size_t start = 0;
    uint32_t ver = 0;
    if (blob.size() < 40) return 0;
    const size_t end = blob.size() - 12;
    for (size_t i = end - 12;; --i) {
        if (std::memcmp(blob.data() + i, "GB27", 4) == 0) {
            uint32_t v = 0, l = 0;
            std::memcpy(&v, blob.data() + i + 4, 4);
            std::memcpy(&l, blob.data() + i + 8, 4);
            if (v >= 1 && v <= 10 && i + 12 + size_t(l) == end) {
                start = i;
                len = l;
                ver = v;
                return ver;
            }
        }
        if (i <= 16) break;
    }
    (void)start;
    return 0;
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. Golden screenshots: four new sprite scenes
// ---------------------------------------------------------------------------

GB_TEST(round34_golden_dmg_sprite_scene) {
    Ppu34 f(false, false);
    f.lcd_off();
    f.fill_tile(0, 0x0000, 0x00, 0x00);
    f.fill_tile(0, 0x0010, 0xFF, 0x00);  // index 1
    f.fill_tile(0, 0x0020, 0x00, 0xFF);  // index 2
    f.fill_tile(0, 0x0030, 0xFF, 0xFF);  // index 3
    // Alternating opaque background tiles (map column parity).
    for (int row = 0; row < 32; ++row) {
        for (int col = 0; col < 32; ++col) {
            f.ppu.write_vram_bank(0, uint16_t(0x1800 + row * 32 + col),
                                  uint8_t((col & 1) ? 2 : 1));
        }
    }
    f.ppu.write_reg(0x47, 0xE4);
    f.ppu.write_reg(0x48, 0xE4);  // OBP0 identity
    f.ppu.write_reg(0x49, 0x1B);  // OBP1 reversed
    f.ppu.write_reg(0x42, 0x00);
    f.ppu.write_reg(0x43, 0x00);
    f.clear_oam();
    // Smaller X (OAM 1) beats earlier OAM 0 on the overlap x=24..27.
    f.set_obj(0, 24, 32, 3, 0x00);  // screen x=24..31, colour 3 OBP0 -> shade 3
    f.set_obj(1, 24, 28, 2, 0x10);  // screen x=20..27, colour 2 OBP1 -> shade 1
    // Same X: OAM 2 has BG-over-OBJ and masks OAM 3; OAM 3 must not show.
    f.set_obj(2, 24, 96, 3, 0x80);  // screen x=88..95, behind BG
    f.set_obj(3, 24, 96, 1, 0x00);  // same X, lower priority, would be shade 1
    // Right-edge sprites (screen x >= 128): old int8_t decode hid all X>=136.
    f.set_obj(4, 24, 140, 3, 0x00);  // screen x=132..139, shade 3
    f.set_obj(5, 24, 152, 2, 0x10);  // screen x=144..151, OBP1 index 2 -> shade 1
    f.set_obj(6, 24, 148, 1, 0x10);  // screen x=140..147, OBP1 index 1 -> shade 2
    f.render_two_frames(0x93);

    CHECK_EQ(f.ppu.pixel(26, 8), kCol1);  // OAM 1 wins overlap
    CHECK(f.ppu.pixel(26, 8) != kCol3);   // negative: earlier OAM 0 would be shade 3
    CHECK_EQ(f.ppu.pixel(29, 8), kCol3);
    CHECK_EQ(f.ppu.pixel(88, 8), kCol2);  // background wins (OAM 2 masked, OAM 3 hidden)
    CHECK(f.ppu.pixel(88, 8) != kCol1);   // negative: OAM 3 would show through
    CHECK_EQ(f.ppu.pixel(134, 8), kCol3);  // right-edge sprite visible
    CHECK_EQ(f.ppu.pixel(142, 8), kCol2);  // smaller X OAM 6 wins overlap
    CHECK(f.ppu.pixel(142, 8) != kCol1);   // negative: OAM 5 would win
    CHECK_EQ(f.ppu.pixel(149, 8), kCol1);
    const uint32_t hash = framebuffer_hash(f.ppu);
    CHECK_EQ(hash, kGoldenDmgSpriteScene);
}

GB_TEST(round34_golden_cgb_opri0_scene) {
    Ppu34 f(true, false);
    basic_cgb_scene(f);
    for (int row = 0; row < 32; ++row) {
        for (int col = 0; col < 32; ++col) {
            f.ppu.write_vram_bank(0, uint16_t(0x1800 + row * 32 + col),
                                  uint8_t((col & 1) ? 2 : 1));
            // BG attribute bit 7 per tile: columns 10..12 are BG-over-OBJ;
            // the right-edge sprite columns stay attr 0 so they are visible.
            f.ppu.write_vram_bank(1, uint16_t(0x1800 + row * 32 + col),
                                  uint8_t(col >= 10 && col <= 12 ? 0x80 : 0x00));
        }
    }
    f.set_cram(false, 0, 0, 0x7FFF);
    f.set_cram(false, 0, 1, 0x001F);  // red
    f.set_cram(false, 0, 2, 0x03E0);  // green
    f.set_cram(false, 0, 3, 0x7C00);  // blue
    f.set_cram(true, 0, 1, 0x7C00);   // OBJ pal 0: blue
    f.set_cram(true, 0, 2, 0x03E0);   // green
    f.set_cram(true, 0, 3, 0x7FFF);   // white
    f.set_cram(true, 1, 1, 0x001F);   // OBJ pal 1: red
    f.set_cram(true, 1, 2, 0x03FF);   // yellow
    f.set_cram(true, 1, 3, 0x7C1F);   // magenta
    f.ppu.write_reg(0x6C, 0x00);      // OPRI=0: CGB OAM-index priority
    // OAM order wins on different X: OAM 0 (blue) beats OAM 1 (yellow).
    f.set_obj(0, 24, 36, 1, 0x00);  // screen x=28..35
    f.set_obj(1, 24, 32, 2, 0x01);  // screen x=24..31, CGB palette 1 -> yellow
    // Same X: earlier OAM wins.
    f.set_obj(2, 24, 64, 1, 0x00);  // screen x=56..63, blue
    f.set_obj(3, 24, 64, 2, 0x00);  // same X, green
    // Boundary sprite across BG priority tiles 9 (attr 0) and 10 (attr 0x80).
    f.set_obj(4, 24, 86, 3, 0x00);  // screen x=78..85, white, OBJ priority clear
    // Right-edge visibility with CGB OAM priority.
    f.set_obj(5, 24, 150, 1, 0x00);  // screen x=142..149, blue
    f.render_two_frames(0x93);

    CHECK_EQ(f.ppu.pixel(28, 8), kRgbBlue);  // OAM 0 wins overlap at OPRI=0
    CHECK(f.ppu.pixel(28, 8) != kRgbYellow);  // negative: smaller-X OAM 1 would win
    CHECK_EQ(f.ppu.pixel(24, 8), kRgbYellow);
    CHECK_EQ(f.ppu.pixel(32, 8), kRgbBlue);
    CHECK_EQ(f.ppu.pixel(56, 8), kRgbBlue);  // same X tie -> OAM 2
    CHECK(f.ppu.pixel(56, 8) != kRgbGreen);
    CHECK_EQ(f.ppu.pixel(78, 8), kRgbWhite);  // BG attr 0 -> OBJ over BG
    CHECK_EQ(f.ppu.pixel(80, 8), kRgbRed);    // BG attr 1 -> BG over OBJ
    CHECK(f.ppu.pixel(80, 8) != kRgbWhite);   // negative: per-tile flag ignored
    CHECK_EQ(f.ppu.pixel(142, 8), kRgbBlue);
    CHECK_EQ(f.ppu.pixel(149, 8), kRgbBlue);
    const uint32_t hash = framebuffer_hash(f.ppu);
    CHECK_EQ(hash, kGoldenCgbOpri0Scene);
}

GB_TEST(round34_golden_cgb_opri1_scene) {
    Ppu34 f(true, false);
    basic_cgb_scene(f);
    for (int row = 0; row < 32; ++row) {
        for (int col = 0; col < 32; ++col) {
            f.ppu.write_vram_bank(0, uint16_t(0x1800 + row * 32 + col),
                                  uint8_t((col & 1) ? 2 : 1));
            f.ppu.write_vram_bank(1, uint16_t(0x1800 + row * 32 + col),
                                  uint8_t(col >= 13 && col <= 15 ? 0x80 : 0x00));
        }
    }
    f.set_cram(false, 0, 0, 0x7FFF);
    f.set_cram(false, 0, 1, 0x03FF);  // yellow
    f.set_cram(false, 0, 2, 0x7FE0);  // cyan
    f.set_cram(false, 0, 3, 0x7C00);  // blue
    f.set_cram(true, 0, 1, 0x001F);   // OBJ pal 0: red
    f.set_cram(true, 0, 2, 0x7C1F);   // magenta
    f.set_cram(true, 0, 3, 0x7FFF);   // white
    f.ppu.write_opri(0x01, true);     // boot/PGB OPRI write: DMG X priority
    // Same OAM layout as the OPRI=0 scene: smaller X now wins.
    f.set_obj(0, 24, 36, 1, 0x00);  // screen x=28..35, red
    f.set_obj(1, 24, 32, 2, 0x00);  // screen x=24..31, magenta
    f.set_obj(2, 24, 64, 1, 0x00);  // same X: OAM 2 red
    f.set_obj(3, 24, 64, 2, 0x00);  // OAM 3 magenta
    f.set_obj(4, 24, 110, 3, 0x00);  // screen x=102..109 across tiles 12/13
    f.set_obj(5, 24, 148, 3, 0x00);  // right edge x=140..147, white
    f.render_two_frames(0x93);

    CHECK_EQ(f.ppu.read_reg(0x6C), 0x01);
    CHECK_EQ(f.ppu.pixel(28, 8), kRgbMagenta);  // smaller X wins at OPRI=1
    CHECK(f.ppu.pixel(28, 8) != kRgbRed);       // negative: earlier OAM 0 would win
    CHECK_EQ(f.ppu.pixel(24, 8), kRgbMagenta);
    CHECK_EQ(f.ppu.pixel(32, 8), kRgbRed);
    CHECK_EQ(f.ppu.pixel(56, 8), kRgbRed);  // same X still earlier OAM
    CHECK(f.ppu.pixel(56, 8) != kRgbMagenta);
    CHECK_EQ(f.ppu.pixel(102, 8), kRgbWhite);  // BG attr 0 -> OBJ
    CHECK_EQ(f.ppu.pixel(104, 8), kRgbCyan);   // BG attr 1 -> BG
    CHECK(f.ppu.pixel(104, 8) != kRgbWhite);
    CHECK_EQ(f.ppu.pixel(140, 8), kRgbWhite);
    CHECK_EQ(f.ppu.pixel(147, 8), kRgbWhite);
    const uint32_t hash = framebuffer_hash(f.ppu);
    CHECK_EQ(hash, kGoldenCgbOpri1Scene);
}

GB_TEST(round34_golden_limit_x0_y0_scene) {
    Ppu34 f(false, false);
    basic_dmg_scene(f);
    // Line 0 (Y=16): 9 visible sprites + OAM 9 with Y=0 (not selected on
    // line 0, so it must not count) + OAM 10 visible as the 10th slot.
    for (int i = 0; i < 9; ++i) {
        f.set_obj(i, 16, uint8_t(12 + 16 * i), 1, 0x00);
    }
    f.set_obj(9, 0, 20, 2, 0x00);    // Y=0: hidden, not counted on line 0
    f.set_obj(10, 16, 152, 2, 0x00);  // screen x=144..151, colour 2
    // Line 40 (Y=56): 9 visible + OAM 20 at X=0 (hidden but counts) + OAM 21
    // visible but 11th -> dropped.
    for (int i = 0; i < 9; ++i) {
        f.set_obj(11 + i, 56, uint8_t(12 + 16 * i), 1, 0x00);
    }
    f.set_obj(20, 56, 0, 2, 0x00);    // screen x=-8..-1, counts, invisible
    f.set_obj(21, 56, 156, 2, 0x00);  // screen x=148..155, dropped
    f.render_two_frames(0x93);

    CHECK_EQ(f.ppu.pixel(4, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(144, 0), kCol2);  // OAM 10 visible: Y=0 did not count
    CHECK(f.ppu.pixel(144, 0) != kCol0);   // negative: Y=0 counted would hide it
    CHECK_EQ(f.ppu.pixel(4, 40), kCol1);
    CHECK_EQ(f.ppu.pixel(148, 40), kCol0);  // OAM 21 dropped: X=0 counted
    CHECK(f.ppu.pixel(148, 40) != kCol2);   // negative: X=0 ignored would show it
    const uint32_t hash = framebuffer_hash(f.ppu);
    CHECK_EQ(hash, kGoldenLimitX0Y0Scene);
    CHECK(kGoldenDmgSpriteScene != kGoldenCgbOpri0Scene);
    CHECK(kGoldenCgbOpri0Scene != kGoldenCgbOpri1Scene);
    CHECK(kGoldenDmgSpriteScene != kGoldenLimitX0Y0Scene);
}

// ---------------------------------------------------------------------------
// 2. OPRI and overlap priority in DMG, CGB and CGB compatibility mode
// ---------------------------------------------------------------------------

GB_TEST(round34_opri_and_overlap_both_modes) {
    // DMG: smaller X wins; tie -> earlier OAM. OPRI reads $FF, write ignored.
    {
        Ppu34 f(false, false);
        basic_dmg_scene(f);
        f.set_obj(0, 16, 36, 2, 0x00);  // screen x=28..35, colour 2 (shade 2)
        f.set_obj(1, 16, 32, 1, 0x00);  // screen x=24..31, colour 1 (shade 1)
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(28, 0), kCol1);  // smaller X (OAM 1) wins
        CHECK(f.ppu.pixel(28, 0) != kCol2);   // negative: OAM-order would pick OAM 0
        CHECK_EQ(f.ppu.pixel(32, 0), kCol2);
        CHECK_EQ(f.ppu.read_reg(0x6C), 0xFF);
        f.ppu.write_reg(0x6C, 0x01);
        CHECK_EQ(f.ppu.read_reg(0x6C), 0xFF);  // write ignored outside CGB mode
        f.lcd_off();
        f.set_obj(0, 16, 16, 2, 0x00);
        f.set_obj(1, 16, 16, 1, 0x00);
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(8, 0), kCol2);  // same X -> earlier OAM 0
        CHECK(f.ppu.pixel(8, 0) != kCol1);   // negative: later OAM would win
    }

    // CGB: OPRI=0 (default) gives OAM-index priority, OPRI=1 gives DMG
    // X-then-OAM priority. Same X keeps earlier OAM in both modes.
    {
        Ppu34 f(true, false);
        basic_cgb_scene(f);
        f.set_cram(false, 0, 0, 0x7FFF);
        f.set_cram(true, 0, 1, 0x7C00);  // blue
        f.set_cram(true, 0, 2, 0x03E0);  // green
        CHECK_EQ(f.ppu.read_reg(0x6C), 0x00);  // CGB reset default: OAM priority
        f.set_obj(0, 16, 36, 1, 0x00);  // screen x=28..35, blue
        f.set_obj(1, 16, 32, 2, 0x00);  // screen x=24..31, green
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(28, 0), kRgbBlue);  // OAM 0 wins despite larger X
        CHECK(f.ppu.pixel(28, 0) != kRgbGreen);  // negative: smaller X would win
        CHECK_EQ(f.ppu.pixel(24, 0), kRgbGreen);
        CHECK_EQ(f.ppu.pixel(32, 0), kRgbBlue);

        // Round 35: after boot the write only updates the readable register;
        // the active priority latch stays CGB OAM-index order.
        f.ppu.write_reg(0x6C, 0x01);
        CHECK_EQ(f.ppu.read_reg(0x6C), 0x01);
        CHECK(!f.ppu.opri_priority_dmg());
        f.ppu.write_reg(0x40, 0x00);
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(28, 0), kRgbBlue);  // negative: no instant switch
        CHECK(f.ppu.pixel(28, 0) != kRgbGreen);

        // Boot/PGB path (priority unlocked): the same write takes effect
        // instantly (SameBoy boot_rom_finished / KEY0 bit 3 condition).
        f.ppu.write_opri(0x01, true);
        CHECK(f.ppu.opri_priority_dmg());
        f.ppu.write_reg(0x40, 0x00);
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(28, 0), kRgbGreen);  // OPRI=1: smaller X wins
        CHECK(f.ppu.pixel(28, 0) != kRgbBlue);    // negative: OAM order would win
        CHECK_EQ(f.ppu.pixel(24, 0), kRgbGreen);
        CHECK_EQ(f.ppu.pixel(32, 0), kRgbBlue);

        // Same X in both OPRI modes: earlier OAM still wins.
        f.ppu.write_reg(0x40, 0x00);
        f.set_obj(0, 16, 16, 1, 0x00);
        f.set_obj(1, 16, 16, 2, 0x00);
        f.ppu.write_opri(0x00, true);
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(8, 0), kRgbBlue);
        CHECK(f.ppu.pixel(8, 0) != kRgbGreen);
        f.ppu.write_reg(0x40, 0x00);
        f.ppu.write_opri(0x01, true);
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(8, 0), kRgbBlue);
        CHECK(f.ppu.pixel(8, 0) != kRgbGreen);

        // Only bit 0 selects the mode; locked normal writes still change the
        // register but not the latched priority.
        f.ppu.write_opri(0xFF, true);
        CHECK_EQ(f.ppu.read_reg(0x6C), 0x01);
        f.ppu.write_opri(0xFE, true);
        CHECK_EQ(f.ppu.read_reg(0x6C), 0x00);
        f.ppu.write_opri(0x01, true);
        f.ppu.write_reg(0x6C, 0x00);
        CHECK_EQ(f.ppu.read_reg(0x6C), 0x00);
        CHECK(f.ppu.opri_priority_dmg());
    }

    // CGB hardware in DMG compatibility mode: OPRI is $FF/ignored and DMG
    // X-priority always applies.
    {
        Ppu34 f(false, true);
        basic_dmg_scene(f);
        // Compat palette entries: BG palette 0 colour 0 white, OBJ palettes
        // 0/1 colour 1 blue/green via OBP mapping.
        f.set_cram(false, 0, 0, 0x7FFF);
        f.set_cram(true, 0, 1, 0x7C00);
        f.set_cram(true, 1, 1, 0x03E0);
        f.ppu.write_reg(0x48, 0xE4);
        f.ppu.write_reg(0x49, 0xE4);
        f.set_obj(0, 16, 36, 1, 0x00);  // screen x=28..35, OBJ pal 0 -> blue
        f.set_obj(1, 16, 32, 1, 0x10);  // screen x=24..31, OBJ pal 1 -> green
        CHECK_EQ(f.ppu.read_reg(0x6C), 0xFF);
        f.ppu.write_reg(0x6C, 0x01);
        CHECK_EQ(f.ppu.read_reg(0x6C), 0xFF);
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(28, 0), kRgbGreen);  // DMG smaller-X rule
        CHECK(f.ppu.pixel(28, 0) != kRgbBlue);    // negative: OAM order would win
        CHECK_EQ(f.ppu.pixel(32, 0), kRgbBlue);
    }
}

// ---------------------------------------------------------------------------
// 3. 10-sprite limit, selection order, X=0, Y=0, blocked OAM
// ---------------------------------------------------------------------------

GB_TEST(round34_sprite_selection_limit_x0_y0) {
    Ppu34 f(false, false);
    basic_dmg_scene(f);

    // 10-sprite limit in OAM order (not X order).
    f.clear_oam();
    for (int i = 0; i < 10; ++i) {
        f.set_obj(i, 16, uint8_t(24 + 8 * i), 1, 0x00);  // screen x=16+8i, colour 1
    }
    f.set_obj(10, 16, 8, 2, 0x00);  // screen x=0..7, colour 2, 11th in OAM
    f.render_line(0, 0x93);
    CHECK_EQ(f.ppu.line_sprite_count(), 10);
    CHECK_EQ(f.ppu.pixel(16, 0), kCol1);  // OAM 0 visible
    CHECK_EQ(f.ppu.pixel(88, 0), kCol1);  // OAM 9 visible (10th)
    CHECK_EQ(f.ppu.pixel(0, 0), kCol0);   // OAM 10 dropped
    CHECK(f.ppu.pixel(0, 0) != kCol2);    // negative: X-sorted selection would draw it
    CHECK_EQ(f.ppu.pixel(0, 0), kCol0);

    // X=0 is hidden but still selected and counts towards the limit.
    f.lcd_off();
    f.clear_oam();
    for (int i = 0; i < 9; ++i) {
        f.set_obj(i, 16, uint8_t(24 + 8 * i), 1, 0x00);  // screen x=16+8i, colour 1
    }
    f.set_obj(9, 16, 0, 2, 0x00);    // screen x=-8..-1, hidden but 10th slot
    f.set_obj(10, 16, 144, 2, 0x00);  // screen x=136..143, 11th -> dropped
    f.render_line(0, 0x93);
    CHECK_EQ(f.ppu.line_sprite_count(), 10);  // includes X=0
    CHECK_EQ(f.ppu.pixel(16, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol0);      // X=0 sprite draws no pixel
    CHECK_EQ(f.ppu.pixel(136, 0), kCol0);    // OAM 10 dropped
    CHECK(f.ppu.pixel(136, 0) != kCol2);     // negative: X=0 not counted shows OAM 10

    // X=0 alone: invisible, but line_sprite_count() == 1.
    f.lcd_off();
    f.clear_oam();
    f.set_obj(0, 16, 0, 2, 0x00);
    f.render_line(0, 0x93);
    CHECK_EQ(f.ppu.line_sprite_count(), 1);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol0);
    CHECK(f.ppu.pixel(0, 0) != kCol2);
    CHECK(f.ppu.line_sprite_count() != 0);  // negative: X=0 not selected

    // Y=0 on line 0: hidden and not selected, so it does not count. The
    // 11th OAM entry becomes the 10th selected sprite and is visible.
    f.lcd_off();
    f.clear_oam();
    for (int i = 0; i < 9; ++i) {
        f.set_obj(i, 16, uint8_t(24 + 8 * i), 1, 0x00);
    }
    f.set_obj(9, 0, 100, 2, 0x00);    // Y=0, top=-16 (8x8): not on line 0
    f.set_obj(10, 16, 144, 2, 0x00);  // screen x=136..143, colour 2
    f.render_line(0, 0x93);
    CHECK_EQ(f.ppu.line_sprite_count(), 10);
    CHECK_EQ(f.ppu.pixel(136, 0), kCol2);
    CHECK(f.ppu.pixel(136, 0) != kCol0);  // negative: Y=0 counted would hide OAM 10

    // Y=0 alone on line 0 (8x8 and 8x16): not selected at all.
    f.lcd_off();
    f.clear_oam();
    f.set_obj(0, 0, 16, 2, 0x00);
    f.render_line(0, 0x93);
    CHECK_EQ(f.ppu.line_sprite_count(), 0);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol0);
    CHECK(f.ppu.line_sprite_count() != 1);
    f.lcd_off();
    f.render_line(0, 0x97);  // LCDC bit 2: 8x16 objects
    CHECK_EQ(f.ppu.line_sprite_count(), 0);
    CHECK(f.ppu.line_sprite_count() != 1);

    // X>=168 is hidden but counts as well (Pan Docs: Y-only scan).
    f.lcd_off();
    f.clear_oam();
    for (int i = 0; i < 10; ++i) {
        f.set_obj(i, 16, 168, 1, 0x00);  // all hidden, all consume a slot
    }
    f.set_obj(10, 16, 16, 2, 0x00);  // screen x=8..15, would be 11th
    f.render_line(0, 0x93);
    CHECK_EQ(f.ppu.line_sprite_count(), 10);
    CHECK_EQ(f.ppu.pixel(8, 0), kCol0);
    CHECK(f.ppu.pixel(8, 0) != kCol2);
}

GB_TEST(round34_sprite_selection_blocked_oam_lock) {
    // Active OAM DMA: mode-2 scan reads $FF and sees every object off-screen,
    // so the line selects no sprites (Pan Docs "Accessing VRAM and OAM" and
    // "OAM DMA Transfer"). OAM contents stay intact.
    {
        Ppu34 f(false, false);
        basic_dmg_scene(f);
        f.set_obj(0, 16, 16, 1, 0x00);  // screen x=8..15, colour 1
        f.ppu.set_oam_dma_active(true);
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.line_sprite_count(), 0);
        CHECK_EQ(f.ppu.pixel(8, 0), kCol0);
        CHECK(f.ppu.pixel(8, 0) != kCol1);  // negative: OAM read ignoring DMA
        CHECK_EQ(int(f.ppu.read_oam(0xFE00)), 16);  // OAM bytes themselves intact
        f.ppu.set_oam_dma_active(false);
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.line_sprite_count(), 1);
        CHECK_EQ(f.ppu.pixel(8, 0), kCol1);
        CHECK(f.ppu.pixel(8, 0) != kCol0);  // negative: sprites permanently lost
    }

    // CPU OAM writes during mode 2 are blocked (Pan Docs "Accessing VRAM and
    // OAM"): they cannot change the selection. The sprite keeps its OAM data
    // and renders, whereas an accepted write (Y=0) would hide it.
    {
        Ppu34 f(true, false);  // CGB avoids the DMG mode-2 read/write corruption
        basic_cgb_scene(f);
        f.set_cram(false, 0, 0, 0x7FFF);
        f.set_cram(true, 0, 1, 0x7C00);
        f.set_obj(0, 16, 16, 1, 0x00);  // screen x=8..15, blue
        f.ppu.write_reg(0x40, 0x93);
        f.ppu.tick(456 + 8);  // CGB first line 456 dots, then line 1 mode 2 dot 8
        CHECK_EQ(f.ppu.line(), 1);
        CHECK_EQ(int(f.ppu.mode()), 2);
        CHECK_EQ(int(f.ppu.dot()), 8);
        CHECK_EQ(int(f.ppu.cpu_read_oam(0xFE00)), 0xFF);  // blocked read
        f.ppu.write_oam(0xFE00, 0x00);  // blocked write: would set Y=0 (hide)
        f.ppu.write_oam(0xFE02, 0x03);  // blocked write: would change tile/colour
        CHECK_EQ(int(f.ppu.cpu_read_oam(0xFE00)), 0xFF);
        f.ppu.write_reg(0x40, 0x00);
        CHECK_EQ(int(f.ppu.read_oam(0xFE00)), 16);  // original OAM kept
        CHECK_EQ(int(f.ppu.read_oam(0xFE02)), 1);
        f.ppu.write_reg(0x42, 0x00);
        f.ppu.write_reg(0x43, 0x00);
        f.render_line(1, 0x93);
        CHECK_EQ(f.ppu.line_sprite_count(), 1);
        CHECK_EQ(f.ppu.pixel(8, 1), kRgbBlue);
        CHECK(f.ppu.pixel(8, 1) != kRgbWhite);  // negative: blocked write accepted
    }
}

// ---------------------------------------------------------------------------
// 4. BG vs OBJ priority: per-tile flag, LCDC.0 master priority, masking
// ---------------------------------------------------------------------------

GB_TEST(round34_bg_obj_priority_rules) {
    // DMG: OAM attr bit 7 hides the sprite behind opaque BG; BG colour
    // index 0 always lets the OBJ through (same screen X as the BG pixel).
    {
        Ppu34 f(false, false);
        basic_dmg_scene(f);
        f.clear_map(0x1800, 0, 1);  // BG tile 1 -> colour 1 -> BGP 0xE4 -> kCol1
        f.set_obj(0, 16, 16, 3, 0x00);  // screen x=8..15, colour 3 -> kCol3
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(8, 0), kCol3);  // OBJ over opaque BG
        CHECK(f.ppu.pixel(8, 0) != kCol1);   // negative: BG wrongly wins

        f.lcd_off();
        f.set_obj(0, 16, 16, 3, 0x80);  // BG-over-OBJ attribute
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(8, 0), kCol1);  // BG over OBJ
        CHECK(f.ppu.pixel(8, 0) != kCol3);   // negative: OBJ wrongly wins

        // BG colour index 0: OBJ wins despite attr bit 7.
        f.lcd_off();
        f.clear_map(0x1800, 0, 0);  // tile 0 colour index 0 -> kCol0
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(8, 0), kCol3);
        CHECK(f.ppu.pixel(8, 0) != kCol0);  // negative: BG colour 0 masks OBJ
    }

    // CGB full priority table (Pan Docs "Tile Maps"): BG colour index 0
    // always OBJ; LCDC.0 clear always OBJ; otherwise OBJ only when both BG
    // attr bit 7 and OAM attr bit 7 are clear. All pixels at same screen X.
    // Negative assertions reject the opposite (BG-vs-OBJ) result.
    for (int lcdc0 = 0; lcdc0 <= 1; ++lcdc0) {
        for (int bg_prio = 0; bg_prio <= 1; ++bg_prio) {
            for (int obj_prio = 0; obj_prio <= 1; ++obj_prio) {
                Ppu34 f(true, false);
                basic_cgb_scene(f);
                f.clear_map(0x1800, 0, 1);  // opaque BG colour 1 -> red
                f.clear_map(0x1800, 1, uint8_t(bg_prio ? 0x80 : 0x00));
                f.set_cram(false, 0, 0, 0x7FFF);
                f.set_cram(false, 0, 1, 0x001F);  // red
                f.set_cram(true, 0, 1, 0x7C00);   // blue
                f.set_obj(0, 16, 16, 1, uint8_t(obj_prio ? 0x80 : 0x00));
                f.render_line(0, uint8_t(lcdc0 ? 0x93 : 0x92));
                const bool obj_wins = !lcdc0 || (!bg_prio && !obj_prio);
                CHECK_EQ(f.ppu.pixel(8, 0), obj_wins ? kRgbBlue : kRgbRed);
                CHECK(f.ppu.pixel(8, 0) != (obj_wins ? kRgbRed : kRgbBlue));
            }
        }
    }

    // Per-tile BG attr bit 7: one sprite spanning two BG tiles behaves
    // differently on each half (LCDC.0=1, OAM attr bit 7 clear).
    {
        Ppu34 f(true, false);
        basic_cgb_scene(f);
        f.clear_map(0x1800, 0, 1);  // all BG tiles opaque colour 1
        f.clear_map(0x1800, 1, 0);
        for (int row = 0; row < 32; ++row) {
            f.ppu.write_vram_bank(1, uint16_t(0x1800 + row * 32 + 1), 0x80);
        }
        f.set_cram(false, 0, 0, 0x7FFF);
        f.set_cram(false, 0, 1, 0x001F);  // red
        f.set_cram(true, 0, 3, 0x7FFF);   // white
        f.set_obj(0, 16, 12, 3, 0x00);    // screen x=4..11: cols 0 (attr 0) and 1 (attr 0x80)
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(4, 0), kRgbWhite);  // col 0 attr 0 -> OBJ over BG
        CHECK_EQ(f.ppu.pixel(8, 0), kRgbRed);    // col 1 attr 0x80 -> BG over OBJ
        CHECK(f.ppu.pixel(8, 0) != kRgbWhite);   // negative: global flag would show OBJ
        CHECK(f.ppu.pixel(4, 0) != kRgbRed);     // negative: global flag would show BG
    }

    // LCDC.0 master priority and BG colour index 0 in CGB mode, explicitly
    // named. Both priority flags set: LCDC.0=0 still puts OBJ on top;
    // LCDC.0=1 puts BG on top; BG colour 0 always puts OBJ on top.
    {
        Ppu34 f(true, false);
        basic_cgb_scene(f);
        f.clear_map(0x1800, 0, 1);
        f.clear_map(0x1800, 1, 0x80);
        f.set_cram(false, 0, 0, 0x7FFF);
        f.set_cram(false, 0, 1, 0x001F);
        f.set_cram(true, 0, 1, 0x7C00);
        f.set_obj(0, 16, 16, 1, 0x80);
        f.render_line(0, 0x92);  // LCDC.0 = 0 (master priority OBJ)
        CHECK_EQ(f.ppu.pixel(8, 0), kRgbBlue);
        CHECK(f.ppu.pixel(8, 0) != kRgbRed);  // negative: BG priority without LCDC.0
        f.lcd_off();
        f.render_line(0, 0x93);  // LCDC.0 = 1, BG attr & OBJ attr set -> BG
        CHECK_EQ(f.ppu.pixel(8, 0), kRgbRed);
        CHECK(f.ppu.pixel(8, 0) != kRgbBlue);
        f.lcd_off();
        f.clear_map(0x1800, 0, 0);  // BG colour index 0
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(8, 0), kRgbBlue);  // BG index 0 never masks OBJ
        CHECK(f.ppu.pixel(8, 0) != kRgbWhite);
    }
}

// ---------------------------------------------------------------------------
// 5. CGB timer quirks: TAC disable, enable timing, clock select
// ---------------------------------------------------------------------------

GB_TEST(round34_timer_tac_disable_cgb_vs_dmg) {
    auto setup = [](Timer& t, uint8_t tma, uint8_t tima) {
        t.write(3, 0x00);
        t.write(2, tma);
        t.write(1, tima);
        t.write(0, 0x00);
        t.tick(8);  // counter=8: selected bit 3 is 1, timer still disabled
        t.write(3, 0x05);  // enable mode 1: old TAC disabled -> no tick
        CHECK_EQ(int(t.read(1)), int(tima));
    };

    // Outside overflow: disabling while selected bit 3 is 1 ticks on DMG
    // (AND gate before the edge detector), but not on CGB (Pan Docs:
    // "This does not happen on Color models").
    {
        TestIrqSink d_irq, c_irq;
        Timer d(&d_irq), c(&c_irq);
        d.set_cgb(false);
        c.set_cgb(true);
        d.reset();
        c.reset();
        setup(d, 0x55, 0x10);
        setup(c, 0x55, 0x10);
        d.write(3, 0x00);
        c.write(3, 0x00);
        CHECK_EQ(int(d.read(1)), 0x11);  // DMG disable tick
        CHECK_EQ(int(c.read(1)), 0x10);  // CGB: no disable tick
        CHECK(c.read(1) != 0x11);        // negative: DMG rule applied to CGB
        c.tick(16);
        CHECK_EQ(int(c.read(1)), 0x10);  // disabled stays quiet on CGB
    }

    // TAC disable during overflow cycle A with the selected bit high:
    // CGB adds no tick but still reloads TMA and raises IF; DMG gets its
    // disable tick on TIMA=$00 (visible before the reload).
    auto overflow_a = [](Timer& t) {
        t.write(3, 0x00);
        t.write(2, 0x55);
        t.write(1, 0xFF);
        t.write(0, 0x00);
        t.tick(8);  // counter=8, bit3=1, disabled
        t.write(3, 0x05);  // enable mode1; TIMA=$FF, no tick (old disabled)
        CHECK_EQ(int(t.read(1)), 0xFF);
        t.write(3, 0x04);  // mode1 bit3 (1) -> mode0 bit9 (0): falling edge -> overflow
        CHECK_EQ(int(t.read(1)), 0x00);
        CHECK(t.reload_pending());
        CHECK(!t.reload_cycle_active());
    };
    {
        TestIrqSink d_irq, c_irq;
        Timer d(&d_irq), c(&c_irq);
        d.set_cgb(false);
        c.set_cgb(true);
        d.reset();
        c.reset();
        overflow_a(d);
        overflow_a(c);
        // Switch back to bit3 (1 at counter 8) while enabled: rising edge,
        // no tick, selected bit is now high for the disable below.
        d.write(3, 0x05);
        c.write(3, 0x05);
        CHECK_EQ(int(d.read(1)), 0x00);
        CHECK_EQ(int(c.read(1)), 0x00);
        d.write(3, 0x00);
        c.write(3, 0x00);
        CHECK_EQ(int(d.read(1)), 0x01);  // DMG glitch tick in cycle A
        CHECK_EQ(int(c.read(1)), 0x00);  // CGB: no tick during overflow
        CHECK(c.read(1) != 0x01);        // negative: DMG glitch on CGB
        CHECK(d.reload_pending());
        CHECK(c.reload_pending());       // TAC disable does not stop reload
        d.tick(4);
        c.tick(4);
        CHECK_EQ(int(d.read(1)), 0x55);
        CHECK_EQ(int(c.read(1)), 0x55);  // reload completed for CGB too
        CHECK(!d.reload_pending());
        CHECK(!c.reload_pending());
        CHECK(c.reload_cycle_active());
        CHECK_EQ(d_irq.count, 1);
        CHECK_EQ(c_irq.count, 1);
        CHECK_EQ(int(d_irq.bits & 0x04), 0x04);
        CHECK_EQ(int(c_irq.bits & 0x04), 0x04);
    }

    // TAC disable during overflow cycle B with selected bit high: CGB TIMA
    // stays at TMA, DMG gets one glitch tick (TMA+1 visible mid-cycle); both
    // finish the reload to TMA and keep IF set.
    {
        TestIrqSink d_irq, c_irq;
        Timer d(&d_irq), c(&c_irq);
        d.set_cgb(false);
        c.set_cgb(true);
        d.reset();
        c.reset();
        overflow_a(d);
        overflow_a(c);
        d.write(3, 0x05);  // enabled mode1 bit3 high at counter 8, no tick
        c.write(3, 0x05);
        d.tick(4);  // reload tick: cycle B starts, counter=12, bit3 still 1
        c.tick(4);
        CHECK_EQ(int(d.read(1)), 0x55);
        CHECK_EQ(int(c.read(1)), 0x55);
        CHECK(d.reload_cycle_active());
        CHECK(c.reload_cycle_active());
        CHECK_EQ(int(d_irq.bits & 0x04), 0x04);
        CHECK_EQ(int(c_irq.bits & 0x04), 0x04);
        d.write(3, 0x00);
        c.write(3, 0x00);
        CHECK_EQ(int(d.read(1)), 0x56);  // DMG disable tick in cycle B
        CHECK_EQ(int(c.read(1)), 0x55);  // CGB: no tick
        CHECK(c.read(1) != 0x56);        // negative: DMG glitch on CGB
        CHECK(d.reload_cycle_active());
        CHECK(c.reload_cycle_active());
        d.tick(4);
        c.tick(4);
        CHECK_EQ(int(d.read(1)), 0x55);  // reload overwrites the glitch value
        CHECK_EQ(int(c.read(1)), 0x55);
        CHECK(!d.reload_cycle_active());
        CHECK(!c.reload_cycle_active());
        CHECK_EQ(d_irq.count, 1);
        CHECK_EQ(c_irq.count, 1);
        CHECK_EQ(int(d_irq.bits & 0x04), 0x04);
        CHECK_EQ(int(c_irq.bits & 0x04), 0x04);
    }
}

GB_TEST(round34_timer_tac_enable_timing_and_clock_select) {
    // Enabling while the selected bit is low: the write itself never ticks;
    // the first tick is the next falling edge of the selected counter bit
    // (counter 16 -> 16 T after DIV reset). Checked for both hardware models.
    for (int model = 0; model < 2; ++model) {
        TestIrqSink irq;
        Timer t(&irq);
        t.set_cgb(model != 0);
        t.reset();
        t.write(3, 0x00);
        t.write(2, 0x55);
        t.write(1, 0x00);
        t.write(0, 0x00);
        t.write(3, 0x05);  // enable mode1 at counter 0, bit3=0
        CHECK_EQ(int(t.read(1)), 0x00);  // no immediate tick
        t.tick(15);
        CHECK_EQ(int(t.read(1)), 0x00);  // counter=15, bit3 still 1
        CHECK(t.read(1) != 0x01);        // negative: immediate/early tick
        t.tick(1);                       // counter=16: bit3 falls
        CHECK_EQ(int(t.read(1)), 0x01);
    }

    // Enabling while the selected bit is high: still no tick at the write;
    // the first tick waits for the next falling edge (counter 8 -> 16, 8 T),
    // not a fresh 16 T period from the enable write.
    for (int model = 0; model < 2; ++model) {
        TestIrqSink irq;
        Timer t(&irq);
        t.set_cgb(model != 0);
        t.reset();
        t.write(3, 0x00);
        t.write(2, 0x55);
        t.write(1, 0x20);
        t.write(0, 0x00);
        t.tick(8);  // counter=8 bit3=1 (timer disabled)
        t.write(3, 0x05);  // enable mode1; old TAC disabled
        CHECK_EQ(int(t.read(1)), 0x20);  // no immediate tick at enable
        CHECK(t.read(1) != 0x21);        // negative: tick-on-enable variant
        t.tick(7);
        CHECK_EQ(int(t.read(1)), 0x20);  // counter=15, no tick yet
        t.tick(1);                       // counter=16 falling edge
        CHECK_EQ(int(t.read(1)), 0x21);
        CHECK(t.read(1) != 0x20);        // negative: period restart (16 T) model
    }

    // Clock-select change while enabled: a 1 -> 0 transition ticks on both
    // models; a 0 -> 1 or 0 -> 0 change does not.
    for (int model = 0; model < 2; ++model) {
        TestIrqSink irq;
        Timer t(&irq);
        t.set_cgb(model != 0);
        t.reset();
        t.write(3, 0x00);
        t.write(2, 0x55);
        t.write(1, 0x30);
        t.write(0, 0x00);
        t.tick(8);  // counter=8: bit3=1, bit5=0, bit7=0, bit9=0
        t.write(3, 0x05);  // enabled mode1 (bit3=1)
        CHECK_EQ(int(t.read(1)), 0x30);
        t.write(3, 0x04);  // mode1 bit3=1 -> mode0 bit9=0: tick
        CHECK_EQ(int(t.read(1)), 0x31);
        CHECK(t.read(1) != 0x30);  // negative: no clock-switch tick
        t.write(3, 0x05);  // mode0 bit9=0 -> mode1 bit3=1: rising, no tick
        CHECK_EQ(int(t.read(1)), 0x31);
        CHECK(t.read(1) != 0x32);  // negative: tick on rising edge
        t.write(3, 0x06);  // mode1 bit3=1 -> mode2 bit5=0: tick
        CHECK_EQ(int(t.read(1)), 0x32);
        t.write(3, 0x07);  // mode2 bit5=0 -> mode3 bit7=0: no tick
        CHECK_EQ(int(t.read(1)), 0x32);
        CHECK(t.read(1) != 0x33);  // negative: tick on 0->0 change
    }

    // CGB (and DMG) model value: enabling with a clock-select change while
    // the old selected bit is 1. Pan Docs says Color models "may or may not"
    // tick; this model follows SameBoy's old-TAC-enabled guard: no tick.
    // The first tick then follows the next falling edge of the new selected
    // bit (bit9 falls at counter 1024 = 8 + 1016 T).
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
        t.write(3, 0x01);  // timer still disabled, old clock select = mode1
        CHECK_EQ(int(t.read(1)), 0x40);
        t.write(3, 0x04);  // enable, switch to mode0 (bit9=0)
        CHECK_EQ(int(t.read(1)), 0x40);  // MODEL VALUE: no enable tick
        CHECK(t.read(1) != 0x41);        // negative: rejected tick-on-enable
        t.tick(1015);
        CHECK_EQ(int(t.read(1)), 0x40);  // counter=1023, bit9=1, no falling edge
        t.tick(1);                       // counter=1024, bit9 falls -> one tick
        CHECK_EQ(int(t.read(1)), 0x41);
        CHECK(t.read(1) != 0x40);        // negative: phase restarted on enable
    }
}

// ---------------------------------------------------------------------------
// 6. Machine wiring and save-state: GB27 stays v6, timer model derived
// ---------------------------------------------------------------------------

GB_TEST(round34_machine_timer_model_and_save_state_v6) {
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!dmg_rom.empty() && !cgb_rom.empty(), "run `make roms` first");
    if (dmg_rom.empty() || cgb_rom.empty()) return;
    std::string error;

    auto prep_machine = [](GameBoy& gb) {
        gb.write(0xFF40, 0x00);  // LCD off
        gb.write(0xFF00, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);  // IE=0
        gb.write(0xFF07, 0x00);
        gb.write(0xFF06, 0x55);
        gb.write(0xFF05, 0x10);
        gb.write(0xFF04, 0x00);
        gb.write(0xFF07, 0x05);  // enabled, bit3
        gb.tick();               // 4 T -> counter 4
        gb.tick();               // 8 T -> counter 8, bit3=1
        CHECK_EQ(int(gb.read(0xFF05)), 0x10);
    };

    // DMG hardware: disable with selected bit high ticks TIMA.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        CHECK(!gb.hardware_cgb());
        CHECK(!gb.timer().cgb_mode());
        prep_machine(gb);
        gb.write(0xFF07, 0x00);
        CHECK_EQ(int(gb.read(0xFF05)), 0x11);
        CHECK(gb.read(0xFF05) != 0x10);  // negative: CGB rule applied to DMG
    }

    // CGB mode and CGB DMG compatibility mode: Color timer model, no tick.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        CHECK(gb.hardware_cgb());
        CHECK(gb.is_cgb());
        CHECK(gb.timer().cgb_mode());
        prep_machine(gb);
        gb.write(0xFF07, 0x00);
        CHECK_EQ(int(gb.read(0xFF05)), 0x10);
        CHECK(gb.read(0xFF05) != 0x11);  // negative: DMG disable tick on CGB
    }
    {
        GameBoy gb;
        CHECK_MSG(gb.set_hardware_mode(2, &error), error);
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        CHECK(gb.hardware_cgb());
        CHECK(gb.dmg_compat());
        CHECK(!gb.is_cgb());
        CHECK(gb.timer().cgb_mode());  // Color hardware even in Non-CGB mode
        prep_machine(gb);
        gb.write(0xFF07, 0x00);
        CHECK_EQ(int(gb.read(0xFF05)), 0x10);
        CHECK(gb.read(0xFF05) != 0x11);  // negative: DMG rule in compat mode
    }

    // Save-state: round 34 added no fields; round 36 later extended GB27 to v8
    // and OPRI is already in the PGB1 body; the timer model is derived from
    // hardware_cgb_ on restore. Round-trip CGB state with OPRI=1.
    uint32_t len = 0;
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        gb.write(0xFF6C, 0x01);  // OPRI = DMG-style priority
        CHECK_EQ(int(gb.read(0xFF6C)), 0x01);
        prep_machine(gb);
        const std::vector<uint8_t> blob = gb.save_state();
        const uint32_t ver = find_gb27_version(blob, len);
        CHECK_EQ(ver, 10u);
        CHECK_EQ(len, 8352u + 5855u + 6u + 1u + 1u + 1u + 96u + 1u + 1u + 1u + 1u + 1u + 8u);
        CHECK_EQ(len, 14325u);

        // Load into a machine that started as DMG hardware (same ROM, so the
        // ROM checksum trailer matches): restore must switch hardware_cgb_
        // to true and derive the CGB timer model.
        GameBoy copy;
        CHECK_MSG(copy.set_hardware_mode(1, &error), error);
        CHECK_MSG(copy.load_rom(cgb_rom, &error), error);
        CHECK(!copy.hardware_cgb());
        CHECK(!copy.timer().cgb_mode());
        CHECK_MSG(copy.load_state(blob, &error), error);
        CHECK(copy.hardware_cgb());
        CHECK(copy.is_cgb());
        CHECK(copy.timer().cgb_mode());
        CHECK_EQ(int(copy.read(0xFF6C)), 0x01);  // OPRI restored from body
        CHECK_EQ(int(copy.read(0xFF05)), 0x10);
        CHECK(!copy.ppu().opri_priority_dmg());  // locked post-boot write kept 0
        CHECK(copy.save_state() == blob);
        copy.write(0xFF07, 0x00);  // selected bit3 high at saved counter 8
        CHECK_EQ(int(copy.read(0xFF05)), 0x10);
        CHECK(copy.read(0xFF05) != 0x11);  // negative: DMG model after restore
    }

    // Round-trip DMG state into a machine that started as CGB hardware: the
    // restore must switch hardware_cgb_ to false and derive the DMG timer
    // model (disable tick returns).
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        CHECK(!gb.hardware_cgb());
        prep_machine(gb);
        const std::vector<uint8_t> blob = gb.save_state();
        uint32_t dlen = 0;
        CHECK_EQ(find_gb27_version(blob, dlen), 10u);
        CHECK_EQ(dlen, 14325u);
        GameBoy copy;
        CHECK_MSG(copy.set_hardware_mode(2, &error), error);
        CHECK_MSG(copy.load_rom(dmg_rom, &error), error);
        CHECK(copy.hardware_cgb());
        CHECK(copy.timer().cgb_mode());
        CHECK_MSG(copy.load_state(blob, &error), error);
        CHECK(!copy.hardware_cgb());
        CHECK(!copy.dmg_compat());
        CHECK(!copy.is_cgb());
        CHECK(!copy.timer().cgb_mode());
        CHECK_EQ(int(copy.read(0xFF05)), 0x10);
        CHECK(!copy.ppu().opri_priority_dmg());  // locked post-boot write kept 0
        CHECK(copy.save_state() == blob);
        copy.write(0xFF07, 0x00);
        CHECK_EQ(int(copy.read(0xFF05)), 0x11);
        CHECK(copy.read(0xFF05) != 0x10);  // negative: CGB model after restore
    }
}
