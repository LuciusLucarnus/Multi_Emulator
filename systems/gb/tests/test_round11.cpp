#include <cstdlib>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/gb_adapter.hpp"
#include "polycore/gb/ppu.hpp"
#include "polycore/gb/serial.hpp"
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

void run_until_serial(GameBoy& gb, size_t count, int max_frames = 60) {
    for (int i = 0; i < max_frames && gb.serial_log().size() < count; ++i) {
        gb.run_frame();
    }
}

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

int ppu_pos(const GameBoy& gb) {
    return gb.ppu().line() * 456 + gb.ppu().dot();
}

constexpr uint32_t kCol1 = 0xFF8BAC0Fu;
constexpr uint32_t kCol2 = 0xFF306230u;

struct PpuFx {
    TestIrqSink irq;
    PPU ppu{&irq};

    explicit PpuFx(bool cgb, bool compat = false) {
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

    void set_obj(int index, uint8_t y, uint8_t x, uint8_t tile, uint8_t attr) {
        const uint16_t a = uint16_t(index * 4);
        ppu.write_oam(a, y);
        ppu.write_oam(uint16_t(a + 1), x);
        ppu.write_oam(uint16_t(a + 2), tile);
        ppu.write_oam(uint16_t(a + 3), attr);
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
};

constexpr uint32_t kObjBlue = 0xFF0000FFu;
constexpr uint32_t kObjGreen = 0xFF00FF00u;
constexpr uint32_t kBgRed = 0xFFFF0000u;
constexpr uint32_t kWhite = 0xFFFFFFFFu;

void setup_priority_scene(PpuFx& f) {
    f.lcd_off();
    f.fill_tile(0, 0x0000, 0xFF, 0x00);  // tile 0: index 1
    f.fill_tile(0, 0x0010, 0x00, 0xFF);  // tile 1: index 2
    f.fill_tile(0, 0x0020, 0xFF, 0xFF);  // tile 2: index 3
    f.fill_tile(0, 0x0030, 0x00, 0x00);  // tile 3: index 0
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    for (int i = 0; i < 0xA0; ++i) f.ppu.write_oam(uint16_t(i), 0);
    f.ppu.write_reg(0x47, 0xE4);
    f.set_cram(false, 0, 0, 0x7FFF);  // white
    f.set_cram(false, 0, 1, 0x001F);  // red
    f.set_cram(false, 0, 2, 0x03E0);  // green
    f.set_cram(false, 0, 3, 0x7C00);  // blue
    f.set_cram(true, 0, 1, 0x7C00);   // OBJ palette 0 color 1: blue
    f.set_cram(true, 1, 1, 0x03E0);   // OBJ palette 1 color 1: green
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. GBC colour correction (optional, default off, colour ramp)
// ---------------------------------------------------------------------------

GB_TEST(gbc_color_correction_ramp_and_toggle) {
    PpuFx f(true, false);
    f.lcd_off();
    // Tile 0: row 0 pixels have indices 0,1,2,3 (MSB = leftmost pixel:
    // lo bits 7..4 = 0,1,0,1 -> 0x50; hi bits 7..4 = 0,0,1,1 -> 0x30).
    for (int row = 0; row < 8; ++row) {
        f.ppu.write_vram_bank(0, uint16_t(row * 2), 0x50);
        f.ppu.write_vram_bank(0, uint16_t(row * 2 + 1), 0x30);
    }
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    f.ppu.write_reg(0x47, 0xE4);
    // Colour ramp: white, black, full red, full green, full blue.
    // Palette 0 colors 0..3: cyan-ish, magenta, yellow, red? Use easy values.
    f.set_cram(false, 0, 0, 0x7FFF);  // white (255,255,255)
    f.set_cram(false, 0, 1, 0x001F);  // pure red (255,0,0)
    f.set_cram(false, 0, 2, 0x03E0);  // pure green (0,255,0)
    f.set_cram(false, 0, 3, 0x7C00);  // pure blue (0,0,255)

    CHECK(!f.ppu.color_correction());  // default off
    f.render_line(0, 0x91);
    const uint32_t off0 = f.ppu.pixel(0, 0);
    const uint32_t off1 = f.ppu.pixel(1, 0);
    const uint32_t off2 = f.ppu.pixel(2, 0);
    const uint32_t off3 = f.ppu.pixel(3, 0);
    CHECK_EQ(off0, 0xFFFFFFFFu);
    CHECK_EQ(off1, 0xFFFF0000u);
    CHECK_EQ(off2, 0xFF00FF00u);
    CHECK_EQ(off3, 0xFF0000FFu);

    f.ppu.set_color_correction(true);
    CHECK(f.ppu.color_correction());
    f.render_line(0, 0x91);
    // R'=(26R+4G+2B)>>5, G'=(24G+8B)>>5, B'=(16G+16B)>>5
    CHECK_EQ(f.ppu.pixel(0, 0), 0xFFFFFFFFu);  // white stays white (row sum 32)
    CHECK_EQ(f.ppu.pixel(1, 0), 0xFFCF0000u);  // red -> 207,0,0
    CHECK_EQ(f.ppu.pixel(2, 0), 0xFF1FBF7Fu);  // green -> 31,191,127
    CHECK_EQ(f.ppu.pixel(3, 0), 0xFF0F3F7Fu);  // blue -> 15,63,127

    // Option is a host toggle: turning it off restores the uncorrected ramp.
    f.ppu.set_color_correction(false);
    f.render_line(0, 0x91);
    CHECK_EQ(f.ppu.pixel(0, 0), 0xFFFFFFFFu);
    CHECK_EQ(f.ppu.pixel(1, 0), 0xFFFF0000u);
    CHECK_EQ(f.ppu.pixel(2, 0), 0xFF00FF00u);
    CHECK_EQ(f.ppu.pixel(3, 0), 0xFF0000FFu);

    // Colour correction also applies to CGB DMG-compatibility rendering.
    PpuFx compat(false, true);
    compat.lcd_off();
    for (int i = 0; i < 0x400; ++i) compat.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    compat.fill_tile(0, 0x0000, 0xFF, 0x00);  // index 1
    compat.ppu.write_reg(0x47, 0xE4);
    compat.ppu.set_color_correction(true);
    compat.render_line(0, 0x91);
    const uint32_t corrected_compat = compat.ppu.pixel(0, 0);
    compat.ppu.set_color_correction(false);
    compat.render_line(0, 0x91);
    const uint32_t plain_compat = compat.ppu.pixel(0, 0);
    CHECK(corrected_compat != plain_compat);
    CHECK_EQ(plain_compat, 0xFF8CAD08u);  // seeded DMG-like shade 1

    // Plain DMG hardware is never colour-corrected.
    PpuFx dmg(false, false);
    dmg.lcd_off();
    for (int i = 0; i < 0x400; ++i) dmg.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    dmg.fill_tile(0, 0x0000, 0xFF, 0x00);
    dmg.ppu.write_reg(0x47, 0xE4);
    dmg.ppu.set_color_correction(true);
    dmg.render_line(0, 0x91);
    CHECK_EQ(dmg.ppu.pixel(0, 0), kCol1);

    // GameBoy-level API: default off, can be enabled/disabled at runtime.
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!rom.empty());
    if (!rom.empty()) {
        GameBoy gb;
        std::string error;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        CHECK(!gb.color_correction());
        gb.set_color_correction(true);
        CHECK(gb.color_correction());
        CHECK(gb.ppu().color_correction());
        gb.set_color_correction(false);
        CHECK(!gb.color_correction());
    }

    // C-API adapter exposes the same host option.
    GbCore* core = gb_create();
    CHECK(core != nullptr);
    CHECK_EQ(gb_color_correction(core), 0);
    gb_set_color_correction(core, 1);
    CHECK_EQ(gb_color_correction(core), 1);
    gb_set_color_correction(core, 0);
    CHECK_EQ(gb_color_correction(core), 0);
    gb_destroy(core);
}

// ---------------------------------------------------------------------------
// 4. CGB priority: BG attributes, OAM priority, X ties, masking
// ---------------------------------------------------------------------------

GB_TEST(gbc_priority_matrix_and_oam_ties) {
    // Full priority matrix: BG attr bit7, OBJ attr bit7 and LCDC.0.
    for (int lcdc0 = 0; lcdc0 <= 1; ++lcdc0) {
        for (int bg_prio = 0; bg_prio <= 1; ++bg_prio) {
            for (int obj_prio = 0; obj_prio <= 1; ++obj_prio) {
                PpuFx f(true, false);
                setup_priority_scene(f);
                for (int i = 0; i < 0x400; ++i) {
                    f.ppu.write_vram_bank(1, uint16_t(0x1800 + i),
                                          uint8_t(bg_prio ? 0x80 : 0x00));
                }
                f.set_obj(0, 16, 16, 0, uint8_t(obj_prio ? 0x80 : 0x00));  // screen x=8
                f.render_line(0, uint8_t(lcdc0 ? 0x93 : 0x92));
                const uint32_t expected =
                    (!lcdc0 || (!bg_prio && !obj_prio)) ? kObjBlue : kBgRed;
                CHECK_EQ(f.ppu.pixel(8, 0), expected);
                if (lcdc0) CHECK_EQ(f.ppu.pixel(0, 0), kBgRed);
            }
        }
    }

    // BG colour index 0 always lets the OBJ through, even with both priority
    // bits set.
    {
        PpuFx f(true, false);
        setup_priority_scene(f);
        for (int i = 0; i < 0x400; ++i) {
            f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 3);
            f.ppu.write_vram_bank(1, uint16_t(0x1800 + i), 0x80);
        }
        f.set_obj(0, 16, 16, 0, 0x80);
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(8, 0), kObjBlue);
        CHECK_EQ(f.ppu.pixel(0, 0), kWhite);
    }

    // CGB OBJ-vs-OBJ priority is OAM index first, even with different X.
    {
        PpuFx f(true, false);
        setup_priority_scene(f);
        f.set_obj(0, 16, 16, 0, 0x00);  // OAM 0: blue, screen 8..15
        f.set_obj(1, 16, 16, 0, 0x01);  // OAM 1: green, same X
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(8, 0), kObjBlue);  // X tie -> earlier OAM

        f.lcd_off();
        f.set_obj(0, 16, 16, 0, 0x00);  // OAM 0: blue, screen 8..15
        f.set_obj(1, 16, 12, 0, 0x01);  // OAM 1: green, screen 4..11
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(5, 0), kObjGreen);  // only OAM 1 covers x=5
        CHECK_EQ(f.ppu.pixel(9, 0), kObjBlue);   // overlap: earlier OAM wins
    }

    // Masking by the winning OAM entry: OAM 0 has BG priority, OAM 1 does
    // not, same X. OAM 0 wins OBJ selection and then loses to BG; OAM 1 must
    // not show through.
    {
        PpuFx f(true, false);
        setup_priority_scene(f);
        f.set_obj(0, 16, 16, 0, 0x80);  // OAM 0: blue, behind BG, screen 8..15
        f.set_obj(1, 16, 12, 0, 0x01);  // OAM 1: green, screen 4..11
        f.render_line(0, 0x93);
        CHECK_EQ(f.ppu.pixel(9, 0), kBgRed);     // OAM 0 wins, loses to BG
        CHECK_EQ(f.ppu.pixel(5, 0), kObjGreen);  // only OAM 1 covers x=5
    }

    // DMG: smaller X wins; tie -> earlier OAM.
    {
        PpuFx d(false, false);
        d.lcd_off();
        d.fill_tile(0, 0x0000, 0xFF, 0x00);  // index 1
        for (int i = 0; i < 0x400; ++i) d.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
        for (int i = 0; i < 0xA0; ++i) d.ppu.write_oam(uint16_t(i), 0);
        d.ppu.write_reg(0x47, 0xE4);
        d.ppu.write_reg(0x48, 0xE4);  // OBP0: index 1 -> shade 1
        d.ppu.write_reg(0x49, 0x1B);  // OBP1: index 1 -> shade 2
        d.set_obj(0, 16, 20, 0, 0x00);  // OAM 0: col1, screen 12..19
        d.set_obj(1, 16, 16, 0, 0x10);  // OAM 1: col2 (OBP1), screen 8..15
        d.render_line(0, 0x93);
        CHECK_EQ(d.ppu.pixel(13, 0), kCol2);  // smaller X (OAM 1) wins overlap
        CHECK_EQ(d.ppu.pixel(18, 0), kCol1);  // only OAM 0 covers x=18

        d.lcd_off();
        d.set_obj(0, 16, 16, 0, 0x00);
        d.set_obj(1, 16, 16, 0, 0x10);
        d.render_line(0, 0x93);
        CHECK_EQ(d.ppu.pixel(8, 0), kCol1);  // X tie -> earlier OAM wins
    }
}

// ---------------------------------------------------------------------------
// 4. CGB palette registers: auto-increment, wrap, mode 3 lock
// ---------------------------------------------------------------------------

GB_TEST(cgb_palette_registers) {
    PpuFx f(true, false);
    f.lcd_off();

    // BCPS bit 6 always reads 1, bit 7 is preserved, index is bits 0-5.
    CHECK_EQ(f.ppu.read_reg(0x68), 0xC0);  // post-boot BCPS
    f.ppu.write_reg(0x68, 0x80);
    CHECK_EQ(f.ppu.read_reg(0x68), 0xC0);
    f.ppu.write_reg(0x69, 0x1F);
    f.ppu.write_reg(0x69, 0x00);
    CHECK_EQ(f.ppu.read_reg(0x68), 0xC2);  // auto-increment by 2
    f.ppu.write_reg(0x68, 0xBF);           // index 63, auto-increment
    CHECK_EQ(f.ppu.read_reg(0x68), 0xFF);
    f.ppu.write_reg(0x69, 0xAA);
    CHECK_EQ(f.ppu.read_reg(0x68), 0xC0);  // wraps to index 0, bit 7 kept
    f.ppu.write_reg(0x68, 0xBF);
    CHECK_EQ(f.ppu.read_reg(0x69), 0xAA);
    f.ppu.write_reg(0x68, 0x3F);           // no auto-increment, bit 7 clear
    CHECK_EQ(f.ppu.read_reg(0x68), 0x7F);

    // Same auto-increment/wrap for OBJ palettes.
    f.ppu.write_reg(0x6A, 0x80);
    f.ppu.write_reg(0x6B, 0x11);
    f.ppu.write_reg(0x6B, 0x22);
    CHECK_EQ(f.ppu.read_reg(0x6A), 0xC2);

    // Mode 3 blocks BCPD/OCPD writes and reads, but the index still
    // increments after an (ignored) write.
    f.ppu.write_reg(0x68, 0x80);
    f.ppu.write_reg(0x69, 0x1F);
    f.ppu.write_reg(0x68, 0x81);
    f.ppu.write_reg(0x69, 0x00);  // color 0 = red, index -> 0x82
    f.ppu.write_reg(0x40, 0x91);
    f.ppu.tick(90);
    CHECK_EQ(f.ppu.mode(), 3);
    f.ppu.write_reg(0x68, 0x80);
    f.ppu.write_reg(0x69, 0xFF);
    CHECK_EQ(f.ppu.read_reg(0x68), 0xC1);  // incremented despite block
    CHECK_EQ(f.ppu.read_reg(0x69), 0xFF);  // blocked read
    f.ppu.write_reg(0x6A, 0x80);
    f.ppu.write_reg(0x6B, 0xFF);
    CHECK_EQ(f.ppu.read_reg(0x6A), 0xC1);
    CHECK_EQ(f.ppu.read_reg(0x6B), 0xFF);
    f.lcd_off();
    f.ppu.write_reg(0x68, 0x80);
    CHECK_EQ(f.ppu.read_reg(0x69), 0x1F);  // original low byte unchanged
    f.ppu.write_reg(0x68, 0x81);
    CHECK_EQ(f.ppu.read_reg(0x69), 0x00);
}

// ---------------------------------------------------------------------------
// 4. DMG compatibility mode: CGB-only registers
// ---------------------------------------------------------------------------

GB_TEST(cgb_dmg_compat_cgb_only_registers) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.set_hardware_mode(2, &error), error);
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.hardware_cgb());
    CHECK(gb.dmg_compat());
    CHECK(!gb.is_cgb());

    // CGB-only registers read $FF and ignore writes in Non-CGB mode.
    CHECK_EQ(int(gb.read(0xFF4F)), 0xFE);  // VBK
    CHECK_EQ(int(gb.read(0xFF4D)), 0xFF);  // KEY1
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);  // HDMA5
    CHECK_EQ(int(gb.read(0xFF56)), 0xFF);  // RP
    CHECK_EQ(int(gb.read(0xFF6C)), 0xFF);  // OPRI
    CHECK_EQ(int(gb.read(0xFF70)), 0xFF);  // SVBK
    CHECK_EQ(int(gb.read(0xFF4C)), 0xFF);  // KEY0
    gb.write(0xFF4F, 0x01);
    gb.write(0xFF4D, 0x01);
    gb.write(0xFF55, 0x00);
    gb.write(0xFF56, 0x01);
    gb.write(0xFF70, 0x03);
    CHECK_EQ(int(gb.read(0xFF4F)), 0xFE);
    CHECK_EQ(int(gb.read(0xFF4D)), 0xFF);
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    CHECK_EQ(int(gb.read(0xFF56)), 0xFF);
    CHECK_EQ(int(gb.read(0xFF70)), 0xFF);

    // BCPS/OCPS read $FF; their writes still select an index, BCPD/OCPD stay
    // usable, but auto-increment is disabled in compatibility mode.
    CHECK_EQ(int(gb.read(0xFF68)), 0xFF);
    CHECK_EQ(int(gb.read(0xFF6A)), 0xFF);
    gb.write(0xFF68, 0x80);
    gb.write(0xFF69, 0x55);
    gb.write(0xFF69, 0x66);  // no auto-increment: overwrites index 0 again
    CHECK_EQ(int(gb.read(0xFF68)), 0xFF);
    gb.write(0xFF68, 0x80);
    CHECK_EQ(int(gb.read(0xFF69)), 0x66);
    gb.write(0xFF68, 0x81);
    CHECK_EQ(int(gb.read(0xFF69)), 0x06);  // seeded color 0 high byte intact
    gb.write(0xFF6A, 0x80);
    gb.write(0xFF6B, 0x77);
    gb.write(0xFF6B, 0x88);
    CHECK_EQ(int(gb.read(0xFF6A)), 0xFF);
    gb.write(0xFF6A, 0x80);
    CHECK_EQ(int(gb.read(0xFF6B)), 0x88);
    gb.write(0xFF6A, 0x81);
    CHECK_EQ(int(gb.read(0xFF6B)), 0x06);  // seeded compat OBJ color 0 hi
    gb.write(0xFF6C, 0x01);
    CHECK_EQ(int(gb.read(0xFF6C)), 0xFF);

    // Post-boot SC is $7F ($7C | bit0 | forced bit1 in Non-CGB mode).
    CHECK_EQ(int(gb.read(0xFF02)), 0x7F);
}

// ---------------------------------------------------------------------------
// 3. HDMA/GDMA variants, cancel, resume, registers, overflow, pause
// ---------------------------------------------------------------------------

GB_TEST(hdma_registers_completion_cancel_resume) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);

    // Destination/source register masks and write-only reads.
    gb.write(0xFF51, 0xC2);
    gb.write(0xFF52, 0x0F);  // low nibble ignored -> C200
    CHECK_EQ(gb.hdma_source(), 0xC200);
    gb.write(0xFF53, 0xFF);  // bits 5-7 ignored -> 0x9F00 region
    gb.write(0xFF54, 0x0F);  // low nibble ignored
    CHECK_EQ(gb.hdma_dest(), 0x9F00);

    // GDMA completion updates source/dest per byte and preserves them at the
    // end; HDMA1-4 are write-only and read $FF, HDMA5 reads $FF when done.
    gb.write(0xFF40, 0x00);  // LCD off
    for (int i = 0; i < 32; ++i) gb.write(uint16_t(0xC200 + i), uint8_t(0x30 + i));
    for (int i = 0; i < 32; ++i) gb.ppu().write_vram_bank(0, uint16_t(0x1800 + i), 0xEE);
    gb.write(0xFF51, 0xC2);
    gb.write(0xFF52, 0x00);
    gb.write(0xFF53, 0x98);
    gb.write(0xFF54, 0x00);
    CHECK_EQ(gb.hdma_source(), 0xC200);
    CHECK_EQ(gb.hdma_dest(), 0x9800);
    gb.write(0xFF55, 0x01);  // GDMA 2 blocks
    CHECK_EQ(int(gb.read(0xFF55)), 0x01);
    // Startup tick then 8 normal M-cycles per 16-byte block.
    gb.tick();
    for (int i = 0; i < 16; ++i) gb.tick();
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0x30);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x181F)), 0x4F);
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    CHECK_EQ(gb.hdma_source(), 0xC220);
    CHECK_EQ(gb.hdma_dest(), 0x9820);
    CHECK_EQ(int(gb.read(0xFF51)), 0xFF);
    CHECK_EQ(int(gb.read(0xFF52)), 0xFF);
    CHECK_EQ(int(gb.read(0xFF53)), 0xFF);
    CHECK_EQ(int(gb.read(0xFF54)), 0xFF);

    // HBlank DMA: start in mode 2; first block at line 0 HBlank; cancel after
    // one of four blocks keeps remaining count and source/dest; resume without
    // rewriting HDMA1-4 from the preserved addresses.
    gb.write(0xFF40, 0x00);
    for (int i = 0; i < 0x40; ++i) {
        gb.write(uint16_t(0xC300 + i), uint8_t(0x60 + i));
        gb.ppu().write_vram_bank(0, uint16_t(0x1900 + i), 0xEE);
    }
    gb.write(0xFF51, 0xC3);
    gb.write(0xFF52, 0x00);
    gb.write(0xFF53, 0x99);
    gb.write(0xFF54, 0x00);
    gb.write(0xFF40, 0x91);  // LCD on, line 0 mode 2
    gb.write(0xFF55, 0x83);  // HBlank DMA, 4 blocks (value = blocks - 1)
    CHECK_EQ(int(gb.read(0xFF55)), 0x03);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1900)), 0xEE);
    for (int i = 0; i < 63; ++i) gb.tick();  // reach line 0 HBlank
    CHECK_EQ(gb.ppu().mode(), 0);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1900)), 0xEE);
    for (int i = 0; i < 8; ++i) gb.tick();   // first 16-byte block
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1900)), 0x60);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x190F)), 0x6F);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1910)), 0xEE);
    CHECK_EQ(int(gb.read(0xFF55)), 0x02);  // active, 3 blocks remain (2 = -1)
    CHECK_EQ(gb.hdma_source(), 0xC310);
    CHECK_EQ(gb.hdma_dest(), 0x9910);
    gb.write(0xFF55, 0x00);  // cancel HBlank DMA
    CHECK_EQ(int(gb.read(0xFF55)), 0x82);  // inactive, 3 blocks remain
    CHECK_EQ(gb.hdma_source(), 0xC310);
    CHECK_EQ(gb.hdma_dest(), 0x9910);

    // Resume with the preserved source/dest (no HDMA1-4 rewrite). Restart the
    // line counter for deterministic timing.
    gb.write(0xFF40, 0x00);
    gb.write(0xFF40, 0x91);
    gb.write(0xFF55, 0x81);  // resume with 2 blocks
    CHECK_EQ(int(gb.read(0xFF55)), 0x01);
    for (int i = 0; i < 63; ++i) gb.tick();
    for (int i = 0; i < 8; ++i) gb.tick();
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1910)), 0x70);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x191F)), 0x7F);
    CHECK_EQ(int(gb.read(0xFF55)), 0x00);  // active, last block pending
    CHECK_EQ(gb.hdma_source(), 0xC320);
    CHECK_EQ(gb.hdma_dest(), 0x9920);
    // Next line's HBlank transfers the final block.
    int guard = 0;
    while (!(gb.ppu().line() == 1 && gb.ppu().mode() == 0) && guard++ < 500) gb.tick();
    CHECK_EQ(gb.ppu().line(), 1);
    CHECK_EQ(gb.ppu().mode(), 0);
    for (int i = 0; i < 8; ++i) gb.tick();
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1920)), 0x80);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x192F)), 0x8F);
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    CHECK_EQ(gb.hdma_source(), 0xC330);
    CHECK_EQ(gb.hdma_dest(), 0x9930);
}

GB_TEST(hdma_corner_starts_overflow_halt_and_overflow_regs) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    std::string error;

    // ---- LCD off: one block starts immediately, then waits for LCD on ----
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF40, 0x00);
        for (int i = 0; i < 32; ++i) {
            gb.write(uint16_t(0xC400 + i), uint8_t(0x80 + i));
            gb.ppu().write_vram_bank(0, uint16_t(0x1A00 + i), 0xEE);
        }
        gb.write(0xFF51, 0xC4);
        gb.write(0xFF52, 0x00);
        gb.write(0xFF53, 0x9A);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF55, 0x81);  // 2 blocks
        CHECK_EQ(int(gb.read(0xFF55)), 0x01);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1A00)), 0xEE);
        gb.tick();  // startup delay
        for (int i = 0; i < 8; ++i) gb.tick();  // immediate block 0
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1A00)), 0x80);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1A0F)), 0x8F);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1A10)), 0xEE);
        CHECK_EQ(int(gb.read(0xFF55)), 0x00);  // active, last block pending
        CHECK_EQ(gb.hdma_source(), 0xC410);
        CHECK_EQ(gb.hdma_dest(), 0x9A10);
        for (int i = 0; i < 40; ++i) gb.tick();  // LCD off: no further blocks
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1A10)), 0xEE);
        CHECK_EQ(int(gb.read(0xFF55)), 0x00);
        // LCD on: remaining block transfers at the next HBlank.
        gb.write(0xFF40, 0x91);
        for (int i = 0; i < 63; ++i) gb.tick();
        CHECK_EQ(gb.ppu().mode(), 0);
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1A10)), 0x90);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1A1F)), 0x9F);
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        CHECK_EQ(gb.hdma_source(), 0xC420);
        CHECK_EQ(gb.hdma_dest(), 0x9A20);
    }

    // ---- Start while already in HBlank: block starts immediately ----
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF40, 0x00);
        for (int i = 0; i < 16; ++i) {
            gb.write(uint16_t(0xC540 + i), uint8_t(0xD0 + i));
            gb.ppu().write_vram_bank(0, uint16_t(0x1E00 + i), 0xEE);
        }
        gb.write(0xFF51, 0xC5);
        gb.write(0xFF52, 0x40);
        gb.write(0xFF53, 0x9E);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF40, 0x91);
        for (int i = 0; i < 63; ++i) gb.tick();
        CHECK_EQ(gb.ppu().line(), 0);
        CHECK_EQ(gb.ppu().mode(), 0);
        gb.write(0xFF55, 0x80);  // HBlank DMA, 1 block, already in HBlank
        CHECK_EQ(int(gb.read(0xFF55)), 0x00);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1E00)), 0xEE);
        gb.tick();  // startup delay
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1E00)), 0xD0);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1E0F)), 0xDF);
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    }

    // ---- Start during VBlank waits for the next line 0 HBlank ----
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF40, 0x00);
        for (int i = 0; i < 32; ++i) {
            gb.write(uint16_t(0xC440 + i), uint8_t(0xA0 + i));
            gb.ppu().write_vram_bank(0, uint16_t(0x1C00 + i), 0xEE);
        }
        gb.write(0xFF51, 0xC4);
        gb.write(0xFF52, 0x40);
        gb.write(0xFF53, 0x9C);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF40, 0x91);
        int guard = 0;
        while (!(gb.ppu().line() == 144 && gb.ppu().mode() == 1) && guard++ < 30000) gb.tick();
        CHECK_EQ(gb.ppu().line(), 144);
        gb.write(0xFF55, 0x81);
        CHECK_EQ(int(gb.read(0xFF55)), 0x01);
        for (int i = 0; i < 20; ++i) gb.tick();  // still VBlank
        CHECK_EQ(int(gb.ppu().line()), 144);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1C00)), 0xEE);
        guard = 0;
        while (!(gb.ppu().line() == 0 && gb.ppu().mode() == 0) && guard++ < 4000) gb.tick();
        CHECK_EQ(gb.ppu().line(), 0);
        CHECK_EQ(gb.ppu().mode(), 0);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1C00)), 0xEE);
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1C00)), 0xA0);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1C0F)), 0xAF);
        CHECK_EQ(int(gb.read(0xFF55)), 0x00);  // active, last block pending
        guard = 0;
        while (!(gb.ppu().line() == 1 && gb.ppu().mode() == 0) && guard++ < 500) gb.tick();
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(gb.ppu().mode(), 0);
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1C10)), 0xB0);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1C1F)), 0xBF);
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    }

    // ---- HALT pauses an ongoing HBlank DMA block ----
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF40, 0x00);
        for (int i = 0; i < 16; ++i) {
            gb.write(uint16_t(0xC480 + i), uint8_t(0xC0 + i));
            gb.ppu().write_vram_bank(0, uint16_t(0x1D00 + i), 0xEE);
        }
        gb.write(0xFF51, 0xC4);
        gb.write(0xFF52, 0x80);
        gb.write(0xFF53, 0x9D);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF40, 0x91);
        gb.write(0xFF55, 0x80);  // HBlank DMA, 1 block
        for (int i = 0; i < 63; ++i) gb.tick();
        CHECK_EQ(gb.ppu().mode(), 0);
        gb.cpu().halted = true;
        for (int i = 0; i < 20; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1D00)), 0xEE);
        CHECK_EQ(gb.hdma_source(), 0xC480);
        gb.cpu().halted = false;
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1D00)), 0xC0);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1D0F)), 0xCF);
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        CHECK_EQ(gb.hdma_source(), 0xC490);
        CHECK_EQ(gb.hdma_dest(), 0x9D10);
    }

    // ---- Destination overflow past $9FFF aborts and reports $FF ----
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF40, 0x00);
        for (int i = 0; i < 16; ++i) {
            gb.write(uint16_t(0xC500 + i), uint8_t(0x90 + i));
            gb.ppu().write_vram_bank(0, uint16_t(0x1FF0 + i), 0xEE);
        }
        gb.write(0xFF51, 0xC5);
        gb.write(0xFF52, 0x00);
        gb.write(0xFF53, 0x9F);
        gb.write(0xFF54, 0xF0);
        CHECK_EQ(gb.hdma_dest(), 0x9FF0);
        gb.write(0xFF55, 0x00);  // GDMA 1 block
        gb.tick();
        for (int i = 0; i < 12; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1FF0)), 0x90);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1FFF)), 0x9F);
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        CHECK_EQ(gb.hdma_source(), 0xC510);
        CHECK_EQ(gb.hdma_dest(), 0xA000);
    }
}

GB_TEST(system_hdma_double_speed_gdma_timing) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    finish_stop_wait(gb);
    CHECK(gb.double_speed());

    gb.write(0xFF40, 0x00);
    for (int i = 0; i < 32; ++i) {
        gb.write(uint16_t(0xC600 + i), uint8_t(0xA0 + i));
        gb.ppu().write_vram_bank(0, uint16_t(0x1B00 + i), 0xEE);
    }
    gb.write(0xFF51, 0xC6);
    gb.write(0xFF52, 0x00);
    gb.write(0xFF53, 0x9B);
    gb.write(0xFF54, 0x00);
    gb.write(0xFF55, 0x01);  // GDMA 2 blocks
    CHECK_EQ(int(gb.read(0xFF55)), 0x01);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B00)), 0xEE);
    gb.tick();  // startup delay (one double-speed M-cycle)
    for (int i = 0; i < 15; ++i) gb.tick();
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B00)), 0xA0);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B0E)), 0xAE);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B0F)), 0xEE);  // last byte next
    CHECK_EQ(int(gb.read(0xFF55)), 0x01);
    gb.tick();  // byte 15 of block 0; GDMA immediately continues
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B0F)), 0xAF);
    CHECK_EQ(int(gb.read(0xFF55)), 0x00);  // active, last block pending
    for (int i = 0; i < 16; ++i) gb.tick();
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B10)), 0xB0);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B1F)), 0xBF);
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    CHECK_EQ(gb.hdma_source(), 0xC620);
    CHECK_EQ(gb.hdma_dest(), 0x9B20);
}

// ---------------------------------------------------------------------------
// 2. Double speed: DIV/TIMA rates and speed-switch timing
// ---------------------------------------------------------------------------

GB_TEST(system_double_speed_timer_rates_and_switch_back) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    std::string error;

    // Normal speed: 256 M-cycles = 1024 base dots; 4096 Hz TIMA increments
    // once, DIV advances by 1024/256 = 4.
    GameBoy normal;
    CHECK_MSG(normal.load_rom(rom, &error), error);
    normal.write(0xFF07, 0x00);
    normal.write(0xFF05, 0x00);
    normal.write(0xFF04, 0x00);
    normal.write(0xFF07, 0x04);
    for (int i = 0; i < 256; ++i) normal.tick();
    CHECK_EQ(ppu_pos(normal) - 0, 1024);
    CHECK_EQ(int(normal.read(0xFF05)), 1);
    CHECK_EQ(int(normal.read(0xFF04)), 4);

    // Double speed: 512 M-cycles = the same 1024 base dots; timer runs from
    // the CPU clock (4 T per M-cycle), so TIMA increments twice and DIV = 8.
    GameBoy dual;
    CHECK_MSG(dual.load_rom(rom, &error), error);
    dual.write(0xFF4D, 0x01);
    dual.cpu_stop();
    finish_stop_wait(dual);
    CHECK(dual.double_speed());
    dual.write(0xFF07, 0x00);
    dual.write(0xFF05, 0x00);
    dual.write(0xFF04, 0x00);
    dual.write(0xFF07, 0x04);
    const int pos0 = ppu_pos(dual);
    for (int i = 0; i < 512; ++i) dual.tick();
    CHECK_EQ(ppu_pos(dual) - pos0, 1024);
    CHECK_EQ(int(dual.read(0xFF05)), 2);
    CHECK_EQ(int(dual.read(0xFF04)), 8);

    // Speed switch back: the speed flips at STOP and the pause is 32770
    // M-cycles at the new (normal) speed = 131080 base dots (~32 ms).
    const int before_back = ppu_pos(dual);
    dual.write(0xFF4D, 0x01);
    dual.cpu_stop();
    CHECK_EQ(int(dual.timer().system_counter()), 0);
    CHECK(!dual.double_speed());  // flipped at STOP
    CHECK_EQ(int(dual.read(0xFF4D) & 0x81), 0x00);
    for (int i = 0; i < 32769; ++i) CHECK_EQ(dual.step_instruction(), 4);
    CHECK_EQ(int(dual.timer().system_counter()), 4);  // timer runs during pause
    CHECK(!dual.double_speed());
    CHECK(dual.stop_waiting());
    dual.step_instruction();  // 32770th wait M-cycle, normal speed
    CHECK(!dual.stop_waiting());
    CHECK(!dual.stop_switching());
    CHECK(!dual.double_speed());
    CHECK_EQ((ppu_pos(dual) - before_back + 70224) % 70224, (32770 * 4) % 70224);
    CHECK_EQ(int(dual.timer().system_counter()), 8);
    CHECK_EQ(int(dual.read(0xFF4D) & 0x81), 0x00);
    dual.step_instruction();  // CPU runs again at normal speed
}

// ---------------------------------------------------------------------------
// 2. CGB quality test ROM (normal/double timers + HDMA in double speed)
// ---------------------------------------------------------------------------

GB_TEST(system_gbc_quality_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/gbc_quality_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (gbc_quality_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.is_cgb());
    run_until_serial(gb, 6, 30);
    const std::string out = serial_string(gb);
    CHECK_EQ(out, std::string("GBCQOK"));
    if (out != "GBCQOK") {
        // Keep the measured values visible in failure output via checks.
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    }
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);
    const int normal_tima = gb.read(0xC000);
    const int double_tima = gb.read(0xC002);
    const int normal_div = gb.read(0xC001);
    const int double_div = gb.read(0xC003);
    CHECK(normal_tima >= 50 && normal_tima < 85);
    CHECK(double_tima >= 108 && double_tima < 165);
    CHECK(normal_div >= 22 && normal_div < 36);
    CHECK(double_div >= 48 && double_div < 68);
}

// ---------------------------------------------------------------------------
// 5. Post-boot registers without a boot ROM
// ---------------------------------------------------------------------------

GB_TEST(system_post_boot_registers_no_boot_rom) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!cgb_rom.empty() && !dmg_rom.empty());
    if (cgb_rom.empty() || dmg_rom.empty()) return;
    std::string error;

    GameBoy cgb;
    CHECK_MSG(cgb.load_rom(cgb_rom, &error), error);
    CHECK(cgb.hardware_cgb());
    CHECK(cgb.is_cgb());
    // CPU registers (Pan Docs, CGB mode).
    CHECK_EQ(int(cgb.cpu().a), 0x11);
    CHECK_EQ(int(cgb.cpu().f), 0x80);
    CHECK_EQ(int(cgb.cpu().b), 0x00);
    CHECK_EQ(int(cgb.cpu().c), 0x00);
    CHECK_EQ(int(cgb.cpu().d), 0xFF);
    CHECK_EQ(int(cgb.cpu().e), 0x56);
    CHECK_EQ(int(cgb.cpu().h), 0x00);
    CHECK_EQ(int(cgb.cpu().l), 0x0D);
    CHECK_EQ(int(cgb.cpu().sp), 0xFFFE);
    CHECK_EQ(int(cgb.cpu().pc), 0x0100);
    // I/O registers.
    CHECK_EQ(int(cgb.read(0xFF00)), 0xCF);  // JOYP
    CHECK_EQ(int(cgb.read(0xFF02)), 0x7F);  // SC (CGB hardware)
    CHECK_EQ(int(cgb.read(0xFF04)), 0xAB);  // DIV
    CHECK_EQ(int(cgb.read(0xFF05)), 0x00);
    CHECK_EQ(int(cgb.read(0xFF06)), 0x00);
    CHECK_EQ(int(cgb.read(0xFF07)), 0xF8);
    CHECK_EQ(int(cgb.read(0xFF0F)), 0xE1);
    CHECK_EQ(int(cgb.read(0xFF40)), 0x91);
    CHECK_EQ(int(cgb.read(0xFF42)), 0x00);
    CHECK_EQ(int(cgb.read(0xFF43)), 0x00);
    CHECK_EQ(int(cgb.read(0xFF45)), 0x00);
    CHECK_EQ(int(cgb.read(0xFF47)), 0xFC);
    CHECK_EQ(int(cgb.read(0xFF48)), 0xFF);
    CHECK_EQ(int(cgb.read(0xFF49)), 0xFF);
    CHECK_EQ(int(cgb.read(0xFF4A)), 0x00);
    CHECK_EQ(int(cgb.read(0xFF4B)), 0x00);
    CHECK_EQ(int(cgb.read(0xFF4D)), 0x7E);  // KEY1
    CHECK_EQ(int(cgb.read(0xFF4F)), 0xFE);  // VBK
    CHECK_EQ(int(cgb.read(0xFF51)), 0xFF);
    CHECK_EQ(int(cgb.read(0xFF52)), 0xFF);
    CHECK_EQ(int(cgb.read(0xFF53)), 0xFF);
    CHECK_EQ(int(cgb.read(0xFF54)), 0xFF);
    CHECK_EQ(int(cgb.read(0xFF55)), 0xFF);  // HDMA5
    CHECK_EQ(int(cgb.read(0xFF56)), 0x3E);  // RP
    CHECK_EQ(int(cgb.read(0xFF68)), 0xC0);  // BCPS: $40 | $80
    CHECK_EQ(int(cgb.read(0xFF6A)), 0xC0);  // OCPS
    CHECK_EQ(int(cgb.read(0xFF70)), 0xF8);  // SVBK
    CHECK_EQ(int(cgb.read(0xFFFF)), 0x00);  // IE
    // APU post-boot values.
    const struct { uint8_t reg; uint8_t val; } apu[] = {
        {0x10, 0x80}, {0x11, 0xBF}, {0x12, 0xF3}, {0x13, 0xFF}, {0x14, 0xBF},
        {0x16, 0x3F}, {0x17, 0x00}, {0x18, 0xFF}, {0x19, 0xBF}, {0x1A, 0x7F},
        {0x1B, 0xFF}, {0x1C, 0x9F}, {0x1D, 0xFF}, {0x1E, 0xBF}, {0x20, 0xFF},
        {0x21, 0x00}, {0x22, 0x00}, {0x23, 0xBF}, {0x24, 0x77}, {0x25, 0xF3},
        {0x26, 0xF1},
    };
    for (const auto& r : apu) CHECK_EQ(int(cgb.read(uint16_t(0xFF00 + r.reg))), int(r.val));
    // Boot palette RAM: BG white ($FFFF per colour), OBJ black ($0000).
    cgb.write(0xFF40, 0x00);
    cgb.write(0xFF68, 0x80);
    CHECK_EQ(int(cgb.read(0xFF69)), 0xFF);
    cgb.write(0xFF68, 0x81);
    CHECK_EQ(int(cgb.read(0xFF69)), 0xFF);
    cgb.write(0xFF6A, 0x80);
    CHECK_EQ(int(cgb.read(0xFF6B)), 0x00);

    // CGB hardware in DMG compatibility mode (DMG cartridge): CPU registers
    // and SC follow the CGB hardware row, CGB-only registers are locked.
    GameBoy compat;
    CHECK_MSG(compat.set_hardware_mode(2, &error), error);
    CHECK_MSG(compat.load_rom(dmg_rom, &error), error);
    CHECK(compat.hardware_cgb());
    CHECK(compat.dmg_compat());
    CHECK_EQ(int(compat.cpu().a), 0x11);
    CHECK_EQ(int(compat.cpu().f), 0x80);
    CHECK_EQ(int(compat.cpu().b), 0x00);
    CHECK_EQ(int(compat.cpu().c), 0x00);
    CHECK_EQ(int(compat.cpu().d), 0x00);
    CHECK_EQ(int(compat.cpu().e), 0x08);
    CHECK_EQ(int(compat.cpu().h), 0x00);
    CHECK_EQ(int(compat.cpu().l), 0x7C);
    CHECK_EQ(int(compat.read(0xFF00)), 0xCF);
    CHECK_EQ(int(compat.read(0xFF02)), 0x7F);
    CHECK_EQ(int(compat.read(0xFF04)), 0xAB);
    CHECK_EQ(int(compat.read(0xFF4F)), 0xFE);
    CHECK_EQ(int(compat.read(0xFF4D)), 0xFF);
    CHECK_EQ(int(compat.read(0xFF55)), 0xFF);
    CHECK_EQ(int(compat.read(0xFF56)), 0xFF);
    CHECK_EQ(int(compat.read(0xFF68)), 0xFF);
    CHECK_EQ(int(compat.read(0xFF6A)), 0xFF);
    CHECK_EQ(int(compat.read(0xFF70)), 0xFF);
    CHECK_EQ(int(compat.read(0xFF47)), 0xFC);
    // DMG-like compatibility palette seed (kDmgCompatPalette[0] = 0x06F3).
    compat.write(0xFF40, 0x00);
    compat.write(0xFF68, 0x80);
    CHECK_EQ(int(compat.read(0xFF69)), 0xF3);
    compat.write(0xFF68, 0x81);
    CHECK_EQ(int(compat.read(0xFF69)), 0x06);

    // Plain DMG: SC $7E, DMG CPU registers, no CGB palette RAM.
    GameBoy dmg;
    CHECK_MSG(dmg.load_rom(dmg_rom, &error), error);
    CHECK(!dmg.hardware_cgb());
    CHECK_EQ(int(dmg.read(0xFF00)), 0xCF);
    CHECK_EQ(int(dmg.read(0xFF02)), 0x7E);
    CHECK_EQ(int(dmg.read(0xFF04)), 0xAB);
    CHECK_EQ(int(dmg.cpu().a), 0x01);
    CHECK_EQ(int(dmg.cpu().f), 0xB0);
    CHECK_EQ(int(dmg.cpu().b), 0x00);
    CHECK_EQ(int(dmg.cpu().c), 0x13);
    CHECK_EQ(int(dmg.cpu().d), 0x00);
    CHECK_EQ(int(dmg.cpu().e), 0xD8);
    CHECK_EQ(int(dmg.cpu().h), 0x01);
    CHECK_EQ(int(dmg.cpu().l), 0x4D);
    CHECK_EQ(int(dmg.read(0xFF4F)), 0xFF);
    CHECK_EQ(int(dmg.read(0xFF68)), 0xFF);
    // DMG SC bit 1 cannot select the CGB fast clock.
    Serial s;
    s.set_cgb(false);
    s.write_sc(0x83);  // internal clock, fast-clock bit must be dropped
    s.write_sb(0x55);
    s.tick(8 * 16);
    CHECK(s.transferring());  // would be done after 8 fast bits
}
