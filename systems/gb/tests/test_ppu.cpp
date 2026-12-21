#include <cstring>
#include <vector>

#include "test_bus.hpp"
#include "test_framework.hpp"
#include "polycore/gb/ppu.hpp"

using namespace polycore::gb;

namespace {

// DMG palette default colors (0xAARRGGBB)
constexpr uint32_t kCol0 = 0xFF9BBC0Fu;
constexpr uint32_t kCol1 = 0xFF8BAC0Fu;
constexpr uint32_t kCol2 = 0xFF306230u;
constexpr uint32_t kCol3 = 0xFF0F380Fu;
constexpr uint32_t kWhite = 0xFFFFFFFFu;

struct PpuFixture {
    TestIrqSink irq;
    PPU ppu{&irq};

    explicit PpuFixture(bool cgb = false, bool compat = false) {
        ppu.reset(cgb, compat);
        irq.clear();
    }

    void lcd_off() { ppu.write_reg(0x40, 0x00); }

    // Re-enables the LCD (LCDC = lcdc) at line 0, dot 0 and renders up to
    // `line` so that pixel(x, line) contains that scanline.
    void render_line(int line, uint8_t lcdc = 0x91) {
        ppu.write_reg(0x40, 0x00);
        ppu.write_reg(0x40, lcdc);
        irq.clear();
        ppu.tick(line * 456 + 80);
    }

    // Fills an 8x8 tile (16 bytes) with a constant color index.
    void fill_tile(uint8_t bank, uint16_t vram_offset, uint8_t lo, uint8_t hi) {
        for (int row = 0; row < 8; ++row) {
            ppu.write_vram_bank(bank, uint16_t(vram_offset + row * 2), lo);
            ppu.write_vram_bank(bank, uint16_t(vram_offset + row * 2 + 1), hi);
        }
    }
};

}  // namespace

// ---------------------------------------------------------------------------
// Registers and timing
// ---------------------------------------------------------------------------

GB_TEST(ppu_reset_registers) {
    PpuFixture f;
    CHECK_EQ(f.ppu.read_reg(0x40), 0x91);  // LCDC: LCD on, BG on, 0x8000 data, 0x9800 map
    CHECK_EQ(f.ppu.read_reg(0x41), 0x86);  // STAT: 0x80 | LYC=LY | mode 2
    CHECK_EQ(f.ppu.read_reg(0x42), 0x00);
    CHECK_EQ(f.ppu.read_reg(0x43), 0x00);
    CHECK_EQ(f.ppu.read_reg(0x44), 0x00);  // LY
    CHECK_EQ(f.ppu.read_reg(0x45), 0x00);  // LYC
    CHECK_EQ(f.ppu.read_reg(0x47), 0xFC);  // BGP
    CHECK_EQ(f.ppu.read_reg(0x4A), 0x00);
    CHECK_EQ(f.ppu.read_reg(0x4B), 0x00);
    CHECK_EQ(f.ppu.read_reg(0x4F), 0xFF);  // VBK not present in DMG mode
    CHECK_EQ(f.ppu.read_reg(0x68), 0xFF);  // CGB palette registers: 0xFF in DMG mode
    CHECK_EQ(f.ppu.read_reg(0x6C), 0xFF);
    CHECK_EQ(f.ppu.mode(), 2);
    CHECK_EQ(f.ppu.line(), 0);
    CHECK_EQ(f.ppu.dot(), 0);

    CHECK(f.ppu.owns_register(0x40));
    CHECK(f.ppu.owns_register(0x4B));
    CHECK(f.ppu.owns_register(0x68));
    CHECK(!f.ppu.owns_register(0x46));  // OAM DMA lives in the machine
    CHECK(!f.ppu.owns_register(0x4C));  // KEY0 lives in the machine
    CHECK(!f.ppu.owns_register(0x4D));  // KEY1 lives in the machine
    CHECK(!f.ppu.owns_register(0x4E));
    CHECK(f.ppu.owns_register(0x4F));   // VBK
}

GB_TEST(ppu_stat_register_mask) {
    PpuFixture f;
    // Bits 3-6 are writable; bits 0-2 and bit 7 are read-only.
    f.ppu.write_reg(0x41, 0xFF);
    CHECK_EQ(f.ppu.read_reg(0x41), 0xFE);  // 0x80 | 0x78 | coincidence | mode 2
    f.ppu.write_reg(0x41, 0x00);
    CHECK_EQ(f.ppu.read_reg(0x41), 0x86);
    f.ppu.write_reg(0x41, 0x48);
    CHECK_EQ(f.ppu.read_reg(0x41), 0xCE);
    f.ppu.write_reg(0x41, 0x00);
    f.irq.clear();

    // LYC write updates the coincidence flag
    f.ppu.write_reg(0x45, 0x05);
    CHECK_EQ(f.ppu.read_reg(0x41) & 0x04, 0x00);
    f.ppu.write_reg(0x45, 0x00);
    CHECK_EQ(f.ppu.read_reg(0x41) & 0x04, 0x04);
}

GB_TEST(ppu_mode_timing) {
    PpuFixture f;
    // Line 0 starts in mode 2 (OAM scan): 80 dots
    CHECK_EQ(f.ppu.mode(), 2);
    f.ppu.tick(79);
    CHECK_EQ(f.ppu.mode(), 2);
    CHECK_EQ(f.ppu.read_reg(0x41) & 0x03, 0x02);
    f.ppu.tick(1);
    CHECK_EQ(f.ppu.mode(), 3);  // drawing: 172 dots
    CHECK_EQ(f.ppu.dot(), 80);
    f.ppu.tick(171);
    CHECK_EQ(f.ppu.mode(), 3);
    f.ppu.tick(1);
    CHECK_EQ(f.ppu.mode(), 0);  // HBlank: 204 dots
    CHECK_EQ(f.ppu.read_reg(0x41) & 0x03, 0x00);
    CHECK(f.ppu.in_mode0_now());
    CHECK(f.ppu.take_mode0_event());
    CHECK(!f.ppu.take_mode0_event());
    f.ppu.tick(203);
    CHECK_EQ(f.ppu.line(), 0);
    CHECK_EQ(f.ppu.mode(), 0);
    f.ppu.tick(1);
    CHECK_EQ(f.ppu.line(), 1);
    CHECK_EQ(f.ppu.mode(), 2);
    CHECK_EQ(f.ppu.read_reg(0x44), 0x01);
}

GB_TEST(ppu_vblank_and_frame) {
    PpuFixture f;
    f.ppu.tick(456 * 144 - 1);
    CHECK_EQ(f.ppu.line(), 143);
    CHECK(!f.ppu.frame_complete());
    f.ppu.tick(1);
    CHECK_EQ(f.ppu.line(), 144);
    CHECK_EQ(f.ppu.mode(), 1);
    CHECK(f.ppu.frame_complete());
    CHECK_EQ(f.ppu.read_reg(0x44), 144);
    CHECK_EQ(f.irq.bits & (1u << kIrqVBlank), 1u << kIrqVBlank);
    f.ppu.clear_frame_complete();
    CHECK(!f.ppu.frame_complete());

    // Ten VBlank lines, then LY wraps to 0 and mode 2.
    f.ppu.tick(456 * 10);
    CHECK_EQ(f.ppu.line(), 0);
    CHECK_EQ(f.ppu.mode(), 2);
    CHECK_EQ(f.ppu.read_reg(0x44), 0);

    // A full frame later, VBlank is entered again with a new IRQ.
    f.irq.clear();
    f.ppu.tick(456 * 144);
    CHECK_EQ(f.ppu.line(), 144);
    CHECK(f.ppu.frame_complete());
    CHECK_EQ(f.irq.bits & (1u << kIrqVBlank), 1u << kIrqVBlank);

    // STAT mode 1 interrupt on VBlank
    PpuFixture g;
    g.ppu.write_reg(0x41, 0x10);
    g.irq.clear();
    g.ppu.tick(456 * 144);
    CHECK_EQ(g.irq.bits & (1u << kIrqStat), 1u << kIrqStat);
}

GB_TEST(ppu_stat_interrupts) {
    // HBlank (mode 0) interrupt
    {
        PpuFixture f;
        f.ppu.write_reg(0x41, 0x08);
        f.irq.clear();
        f.ppu.tick(80);  // mode 3
        CHECK_EQ(f.irq.count, 0);
        f.ppu.tick(172);  // mode 0
        CHECK_EQ(f.irq.count, 1);
        CHECK_EQ(f.ppu.mode(), 0);
        f.ppu.tick(204 + 80 + 172);  // next line's mode 0
        CHECK_EQ(f.irq.count, 2);
    }
    // OAM scan (mode 2) interrupt
    {
        PpuFixture f;
        f.ppu.tick(456);  // line 1, mode 2
        CHECK_EQ(f.ppu.line(), 1);
        f.irq.clear();
        f.ppu.write_reg(0x41, 0x20);  // enable while in mode 2 -> rising edge
        CHECK_EQ(f.irq.count, 1);
        f.irq.clear();
        f.ppu.tick(456);  // line 2, mode 2 again
        CHECK_EQ(f.ppu.mode(), 2);
        CHECK_EQ(f.irq.count, 1);
    }
    // LYC=LY interrupt
    {
        PpuFixture f;
        f.ppu.write_reg(0x45, 5);
        f.ppu.write_reg(0x41, 0x40);
        f.irq.clear();
        f.ppu.tick(456 * 5);
        CHECK_EQ(f.ppu.line(), 5);
        CHECK_EQ(f.irq.count, 1);
        CHECK_EQ(f.ppu.read_reg(0x41) & 0x04, 0x04);
        f.ppu.tick(456 * 10);
        CHECK_EQ(f.irq.count, 1);  // coincidence stayed true, no new edge
        f.ppu.tick(456 * 140);
        CHECK_EQ(f.ppu.line(), 1);  // wrapped around
        CHECK_EQ(f.ppu.read_reg(0x41) & 0x04, 0x00);

        // Writing LYC = current LY triggers a new edge (count 3: the LYC
        // match, the VBlank at line 144 and now this new LYC match)
        f.ppu.write_reg(0x45, 1);
        CHECK_EQ(f.irq.count, 3);
    }
    // No STAT interrupt when the enable bit is clear
    {
        PpuFixture f;
        f.irq.clear();
        f.ppu.tick(456 * 144);
        CHECK_EQ(f.irq.count, 1);  // only VBlank
        CHECK_EQ(f.irq.bits, uint8_t(1u << kIrqVBlank));
    }
}

GB_TEST(ppu_lcd_disable_and_access_restrictions) {
    PpuFixture f;
    f.lcd_off();  // LCD off

    CHECK(!f.ppu.lcd_enabled());
    CHECK_EQ(f.ppu.line(), 0);
    CHECK_EQ(f.ppu.mode(), 0);
    CHECK_EQ(f.ppu.read_reg(0x41) & 0x03, 0x00);
    CHECK_EQ(f.ppu.read_reg(0x44), 0x00);

    // LCD off: no timing, no frame, VRAM/OAM accessible
    f.ppu.tick(50000);
    CHECK_EQ(f.ppu.line(), 0);
    CHECK(!f.ppu.frame_complete());
    f.ppu.write_vram(0x8000, 0x55);
    CHECK_EQ(f.ppu.read_vram(0x8000), 0x55);
    f.ppu.write_oam(0x0003, 0xAB);
    CHECK_EQ(f.ppu.read_oam(0x0003), 0xAB);

    // Turn the LCD on; mode 2: OAM blocked, VRAM accessible
    f.ppu.write_reg(0x40, 0x91);
    f.ppu.tick(10);
    CHECK_EQ(f.ppu.mode(), 2);
    CHECK_EQ(f.ppu.read_oam(0x0003), 0xFF);
    f.ppu.write_oam(0x0003, 0x11);
    CHECK_EQ(f.ppu.read_vram(0x8000), 0x55);
    f.ppu.write_vram(0x8000, 0x66);
    CHECK_EQ(f.ppu.read_vram(0x8000), 0x66);

    // Mode 3: VRAM and OAM blocked, reads return 0xFF
    f.ppu.tick(70);
    CHECK_EQ(f.ppu.mode(), 3);
    CHECK_EQ(f.ppu.read_vram(0x8000), 0xFF);
    f.ppu.write_vram(0x8000, 0x77);
    CHECK_EQ(f.ppu.read_oam(0x0003), 0xFF);

    // OAM DMA bypasses the mode restrictions
    f.ppu.dma_write_oam(0x0003, 0x42);
    f.lcd_off();
    CHECK_EQ(f.ppu.read_vram(0x8000), 0x66);  // blocked write was ignored
    CHECK_EQ(f.ppu.read_oam(0x0003), 0x42);
    CHECK_EQ(f.ppu.read_oam(0x00A0), 0x00);  // unusable OAM area
    f.ppu.write_oam(0x00A0, 0x12);           // ignored
    CHECK_EQ(f.ppu.read_oam(0x00A0), 0x00);
}

// ---------------------------------------------------------------------------
// CGB palette registers and VRAM banking
// ---------------------------------------------------------------------------

GB_TEST(ppu_cgb_palette_registers) {
    PpuFixture f(true);
    f.lcd_off();

    CHECK_EQ(f.ppu.read_reg(0x68), 0x40);  // bit 6 reads 1
    f.ppu.write_reg(0x68, 0x80);           // auto-increment, index 0
    CHECK_EQ(f.ppu.read_reg(0x68), 0xC0);
    f.ppu.write_reg(0x69, 0x11);
    f.ppu.write_reg(0x69, 0x22);
    CHECK_EQ(f.ppu.read_reg(0x68), 0xC2);  // index 2

    f.ppu.write_reg(0x68, 0x00);  // no auto-increment
    CHECK_EQ(f.ppu.read_reg(0x69), 0x11);
    CHECK_EQ(f.ppu.read_reg(0x69), 0x11);
    CHECK_EQ(f.ppu.read_reg(0x68), 0x40);  // reads do not increment
    f.ppu.write_reg(0x69, 0x33);           // write without auto-increment
    CHECK_EQ(f.ppu.read_reg(0x69), 0x33);

    // Index wraps 63 -> 0 after a write
    f.ppu.write_reg(0x68, 0xBF);  // auto-increment, index 63
    CHECK_EQ(f.ppu.read_reg(0x68), 0xFF);
    f.ppu.write_reg(0x69, 0xAA);
    CHECK_EQ(f.ppu.read_reg(0x68), 0xC0);  // wrapped to index 0
    CHECK_EQ(f.ppu.read_reg(0x69), 0x33);  // index 0 still holds the earlier 0x33

    // OBJ palette bank is separate
    f.ppu.write_reg(0x6A, 0x88);  // auto-increment, index 8
    f.ppu.write_reg(0x6B, 0x55);
    CHECK_EQ(f.ppu.read_reg(0x6A), 0xC9);
    f.ppu.write_reg(0x6A, 0x08);
    CHECK_EQ(f.ppu.read_reg(0x6B), 0x55);
    CHECK_EQ(f.ppu.read_reg(0x69), 0x33);  // BG index 0, untouched
    f.ppu.write_reg(0x68, 0x09);  // index 9 in BG bank
    f.ppu.write_reg(0x69, 0x66);
    f.ppu.write_reg(0x6A, 0x09);
    CHECK_EQ(f.ppu.read_reg(0x6B), 0x00);  // OBJ bank index 9 was never written

    // Palette data registers are blocked during mode 3; writes still
    // increment the index, reads return 0xFF.
    PpuFixture g(true);
    g.ppu.tick(80);
    CHECK_EQ(g.ppu.mode(), 3);
    g.ppu.write_reg(0x68, 0x82);  // auto-increment, index 2
    CHECK_EQ(g.ppu.read_reg(0x69), 0xFF);
    g.ppu.write_reg(0x69, 0x5A);  // blocked write, index still increments
    CHECK_EQ(g.ppu.read_reg(0x68), 0xC3);
    g.ppu.tick(172);  // mode 0
    CHECK_EQ(g.ppu.mode(), 0);
    g.ppu.write_reg(0x68, 0x02);
    CHECK_EQ(g.ppu.read_reg(0x69), 0xFF);  // initial CRAM value; blocked write ignored

    // OPRI (FF6C) is CGB only
    g.ppu.write_reg(0x6C, 0x01);
    CHECK_EQ(g.ppu.read_reg(0x6C), 0x01);
}

GB_TEST(ppu_cgb_vram_banking) {
    PpuFixture f(true);
    f.lcd_off();
    CHECK_EQ(f.ppu.read_reg(0x4F), 0xFE);  // VBK = 0
    f.ppu.write_reg(0x4F, 0x01);
    CHECK_EQ(f.ppu.read_reg(0x4F), 0xFF);
    f.ppu.write_vram(0x0000, 0x10);
    f.ppu.write_reg(0x4F, 0x00);
    f.ppu.write_vram(0x0000, 0x20);
    f.ppu.write_reg(0x4F, 0x03);  // only bit 0 is used
    CHECK_EQ(f.ppu.read_reg(0x4F), 0xFF);
    f.ppu.write_vram(0x0001, 0x30);
    CHECK_EQ(f.ppu.read_vram_bank(0, 0x0000), 0x20);
    CHECK_EQ(f.ppu.read_vram_bank(1, 0x0000), 0x10);
    CHECK_EQ(f.ppu.read_vram_bank(1, 0x0001), 0x30);
    CHECK_EQ(f.ppu.read_vram_bank(0, 0x0001), 0x00);

    // DMG mode: VBK is not writable
    PpuFixture d(false);
    d.lcd_off();
    d.ppu.write_reg(0x4F, 0x01);
    CHECK_EQ(d.ppu.read_reg(0x4F), 0xFF);
    d.ppu.write_vram(0x0000, 0x99);
    CHECK_EQ(d.ppu.read_vram_bank(0, 0x0000), 0x99);
    CHECK_EQ(d.ppu.read_vram_bank(1, 0x0000), 0x00);
}

// ---------------------------------------------------------------------------
// DMG rendering
// ---------------------------------------------------------------------------

GB_TEST(ppu_dmg_bg_rendering) {
    PpuFixture f;
    f.lcd_off();
    f.fill_tile(0, 0x0000, 0xFF, 0x00);  // tile 0: index 1
    f.fill_tile(0, 0x0010, 0x00, 0xFF);  // tile 1: index 2
    f.fill_tile(0, 0x0020, 0xFF, 0xFF);  // tile 2: index 3
    f.fill_tile(0, 0x0030, 0x00, 0x00);  // tile 3: index 0
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    f.ppu.write_vram_bank(0, 0x1800, 1);  // cell (0,0) = tile 1 (index 2)
    f.ppu.write_vram_bank(0, 0x1820, 2);  // cell (0,1) = tile 2 (index 3)
    f.ppu.write_reg(0x47, 0xE4);          // BGP: 0->0, 1->1, 2->2, 3->3

    f.render_line(0);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol2);
    CHECK_EQ(f.ppu.pixel(7, 0), kCol2);
    CHECK_EQ(f.ppu.pixel(8, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(159, 0), kCol1);
    CHECK_EQ(f.ppu.line(), 0);

    // Line 8 uses tile map row 1: cell (0,1) = tile 2 -> index 3
    f.render_line(8);
    CHECK_EQ(f.ppu.pixel(0, 8), kCol3);
    CHECK_EQ(f.ppu.pixel(8, 8), kCol1);

    // Different BGP mapping: 0x1B (0->3, 1->2, 2->1, 3->0)
    f.ppu.write_reg(0x47, 0x1B);
    f.render_line(0);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);  // index 2 -> color 1
    CHECK_EQ(f.ppu.pixel(8, 0), kCol2);  // index 1 -> color 2
    CHECK_EQ(f.ppu.pixel(15, 0), kCol2);
}

GB_TEST(ppu_dmg_scrolling) {
    PpuFixture f;
    f.lcd_off();
    f.fill_tile(0, 0x0000, 0xFF, 0x00);  // tile 0: index 1
    f.fill_tile(0, 0x0010, 0x00, 0xFF);  // tile 1: index 2
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    f.ppu.write_vram_bank(0, 0x1800, 1);  // cell (0,0) = tile 1 (index 2)
    f.ppu.write_vram_bank(0, 0x1840, 1);  // cell (0,2) = tile 1 (index 2)
    f.ppu.write_reg(0x47, 0xE4);

    // SCX = 100: x=156..159 wraps to BG column 0 -> index 2; x=0..7 -> col 12
    f.ppu.write_reg(0x43, 100);
    f.render_line(0);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(155, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(156, 0), kCol2);
    CHECK_EQ(f.ppu.pixel(159, 0), kCol2);

    // SCX = 8: x=0..7 shows BG column 1 (tile 0 -> index 1)
    f.ppu.write_reg(0x43, 8);
    f.render_line(0);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(159, 0), kCol1);

    // SCY = 4: line 4 has bgY = 8 -> tile map row 1 (tile 0); bgY = 16 at line 12
    // With SCY = 4, line 12 -> bgY = 16 -> map row 2 -> cell (0,2) = tile 1 -> index 2
    f.ppu.write_reg(0x43, 0);
    f.ppu.write_reg(0x42, 4);
    f.render_line(4);
    CHECK_EQ(f.ppu.pixel(0, 4), kCol1);
    f.render_line(12);
    CHECK_EQ(f.ppu.pixel(0, 12), kCol2);
    CHECK_EQ(f.ppu.pixel(8, 12), kCol1);
}

GB_TEST(ppu_dmg_tile_data_modes) {
    // LCDC.4 = 0: signed tile indices, 0x8000-0x97FF -> tile 0 at 0x9000
    PpuFixture f;
    f.lcd_off();
    // Tile at VRAM offset 0x1000 (0x9000) = index 2
    f.fill_tile(0, 0x1000, 0x00, 0xFF);
    // Tile 0x80 (signed -128) maps to VRAM offset 0x0800
    f.fill_tile(0, 0x0800, 0xFF, 0x00);  // index 1
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    f.ppu.write_vram_bank(0, 0x1800, 0x00);  // tile 0 -> 0x9000
    f.ppu.write_vram_bank(0, 0x1801, 0x80);  // tile 0x80 -> 0x8800
    f.ppu.write_reg(0x47, 0xE4);

    f.render_line(0, 0x81);  // LCD on, BG on, LCDC.4 = 0, BG map 0x9800
    CHECK_EQ(f.ppu.pixel(0, 0), kCol2);
    CHECK_EQ(f.ppu.pixel(8, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(15, 0), kCol1);

    // LCDC.4 = 1: unsigned tile indices, tile 0 maps to 0x8000 (still empty -> index 0)
    f.render_line(0, 0x91);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol0);
    CHECK_EQ(f.ppu.pixel(8, 0), kCol1);
}

GB_TEST(ppu_dmg_window) {
    PpuFixture f;
    f.lcd_off();
    f.fill_tile(0, 0x0000, 0xFF, 0x00);  // tile 0: index 1
    f.fill_tile(0, 0x0010, 0x00, 0xFF);  // tile 1: index 2
    for (int i = 0; i < 0x400; ++i) {
        f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);  // BG map: tile 0
        f.ppu.write_vram_bank(0, uint16_t(0x1C00 + i), 1);  // window map: tile 1
    }
    f.ppu.write_reg(0x47, 0xE4);

    // Window covers from x=0 (WX=7), starting at line 0 (WY=0).
    // LCDC: on | window on (0x20) | window map 0x9C00 (0x40) | BG on = 0xF1
    f.ppu.write_reg(0x4A, 0x00);  // WY
    f.ppu.write_reg(0x4B, 0x07);  // WX
    f.render_line(0, 0xF1);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol2);
    CHECK_EQ(f.ppu.pixel(159, 0), kCol2);
    CHECK_EQ(f.ppu.window_line(), 1);
    f.ppu.tick(376 + 80);  // render line 1
    CHECK_EQ(f.ppu.pixel(0, 1), kCol2);
    CHECK_EQ(f.ppu.window_line(), 2);

    // WX=15: window starts at x=8
    f.ppu.write_reg(0x4B, 15);
    f.render_line(0, 0xF1);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(7, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(8, 0), kCol2);
    CHECK_EQ(f.ppu.pixel(159, 0), kCol2);

    // WX < 7: window is shifted left and starts from x=0
    f.ppu.write_reg(0x4B, 3);
    f.render_line(0, 0xF1);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol2);

    // WY=1: line 0 shows BG, line 1 shows the window; window line = 1 there
    f.ppu.write_reg(0x4A, 1);
    f.ppu.write_reg(0x4B, 7);
    f.render_line(0, 0xF1);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(f.ppu.window_line(), 0);
    f.render_line(1, 0xF1);
    CHECK_EQ(f.ppu.pixel(0, 1), kCol2);
    CHECK_EQ(f.ppu.window_line(), 1);

    // Window disabled (LCDC.5 = 0): BG everywhere
    f.ppu.write_reg(0x4A, 0);
    f.render_line(0, 0xD1);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(f.ppu.window_line(), 0);
}

GB_TEST(ppu_dmg_sprites) {
    PpuFixture f;
    f.lcd_off();
    f.fill_tile(0, 0x0000, 0xFF, 0x00);  // tile 0: index 1
    f.fill_tile(0, 0x0030, 0x80, 0x00);  // tile 3: left column index 1
    // tile 4: row 0 right column index 1, row 7 left column index 1
    f.fill_tile(0, 0x0040, 0x00, 0x00);
    f.ppu.write_vram_bank(0, uint16_t(0x40 + 0 * 2), 0x01);  // row 0 low byte
    f.ppu.write_vram_bank(0, uint16_t(0x40 + 7 * 2), 0x80);  // row 7 low byte
    // tile 5: left column index 1 (for 8x16 lower half)
    f.fill_tile(0, 0x0050, 0x80, 0x00);
    // tile 6: all pixels index 1
    f.fill_tile(0, 0x0060, 0xFF, 0x00);
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);

    f.ppu.write_reg(0x47, 0xE4);  // BGP: identity
    f.ppu.write_reg(0x48, 0x1B);  // OBP0: index1 -> color 2
    f.ppu.write_reg(0x49, 0xE4);  // OBP1: identity (index1 -> color 1)

    auto set_sprite = [&](int i, uint8_t y, uint8_t x, uint8_t tile, uint8_t attr) {
        f.lcd_off();  // OAM writes are ignored during modes 2 and 3
        f.ppu.write_oam(uint16_t(i * 4 + 0), y);
        f.ppu.write_oam(uint16_t(i * 4 + 1), x);
        f.ppu.write_oam(uint16_t(i * 4 + 2), tile);
        f.ppu.write_oam(uint16_t(i * 4 + 3), attr);
    };
    auto hide_sprites = [&]() {
        for (int i = 0; i < 40; ++i) set_sprite(i, 0, 0, 0, 0);
    };

    // --- basic sprite at screen (0,0) ---
    hide_sprites();
    set_sprite(0, 16, 8, 3, 0);  // Y=16 -> top=0, X=8 -> left=0
    uint8_t lcdc = 0x93;         // on | BG on | OBJ on | 8x8
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol2);  // sprite pixel (OBP0 index 1 -> color 2)
    CHECK_EQ(f.ppu.pixel(1, 0), kCol1);  // transparent -> BG
    f.render_line(1, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 1), kCol2);
    f.render_line(8, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 8), kCol1);

    // --- X flip: index 1 column moves to x=7 ---
    set_sprite(0, 16, 8, 3, 0x20);
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(7, 0), kCol2);

    // --- Y flip with tile 4 ---
    set_sprite(0, 16, 8, 4, 0x40);
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol2);  // row 7 used -> left column
    CHECK_EQ(f.ppu.pixel(7, 0), kCol1);
    set_sprite(0, 16, 8, 4, 0x00);
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);  // row 0 -> right column
    CHECK_EQ(f.ppu.pixel(7, 0), kCol2);

    // --- 8x16 sprites (LCDC.2 = 1) ---
    set_sprite(0, 16, 8, 4, 0x00);  // tiles 4 (top) and 5 (bottom)
    const uint8_t lcdc16 = 0x97;    // on | BG on | OBJ on | 8x16
    f.render_line(0, lcdc16);
    CHECK_EQ(f.ppu.pixel(7, 0), kCol2);  // tile 4 row 0
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
    f.render_line(8, lcdc16);
    CHECK_EQ(f.ppu.pixel(0, 8), kCol2);  // tile 5 row 0 (left column)
    CHECK_EQ(f.ppu.pixel(7, 8), kCol1);
    f.render_line(15, lcdc16);
    CHECK_EQ(f.ppu.pixel(0, 15), kCol2);
    f.render_line(16, lcdc16);
    CHECK_EQ(f.ppu.pixel(0, 16), kCol1);  // below the sprite

    // --- OBP palette select (bit 4) ---
    set_sprite(0, 16, 8, 3, 0x10);  // OBP1 -> index 1 = color 1
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);  // same as BG color here

    // --- priority bit 7: behind BG colors 1-3, visible over BG color 0 ---
    // BG cell 0,0 = tile 0 (index 1); cell 1,0 = tile 0? make cell 1 (x=8..15)
    // index 0 via LCDC.0? Use tile 7 = all zero.
    f.ppu.write_vram_bank(0, 0x1801, 7);
    hide_sprites();
    set_sprite(0, 16, 8, 6, 0x80);   // x=0..7 over BG index 1, priority behind
    set_sprite(1, 16, 16, 3, 0x80);  // x=8..15 over BG index 0 with left column
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);  // BG wins (BG color 1)
    CHECK_EQ(f.ppu.pixel(8, 0), kCol2);  // OBJ wins over BG color 0
    CHECK_EQ(f.ppu.pixel(9, 0), kCol0);  // sprite pixel transparent -> BG index 0

    // Without the priority bit, the sprite wins over BG colors 1-3
    set_sprite(0, 16, 8, 6, 0x00);
    set_sprite(1, 0, 0, 0, 0);
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol2);

    // --- LCDC.0 = 0 (DMG): BG blank white, OBJ always on top ---
    hide_sprites();
    set_sprite(0, 16, 8, 6, 0x80);  // priority bit set, but BG is blanked
    f.render_line(0, 0x92);         // on | BG off | OBJ on | 8x8
    CHECK_EQ(f.ppu.pixel(0, 0), kCol2);  // OBJ still above blank BG
    CHECK_EQ(f.ppu.pixel(100, 0), kWhite);
    f.render_line(0, 0x90);  // BG and OBJ both off
    CHECK_EQ(f.ppu.pixel(0, 0), kWhite);

    // --- DMG OBJ-vs-OBJ priority: smaller X wins, ties by OAM index ---
    hide_sprites();
    set_sprite(0, 16, 12, 6, 0x00);  // left = 4, OBP0 (color 2)
    set_sprite(1, 16, 8, 6, 0x10);   // left = 0, OBP1 (color 1) -> smaller X wins
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);   // sprite 1 only
    CHECK_EQ(f.ppu.pixel(3, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(4, 0), kCol1);   // overlap: smaller X (sprite 1) wins
    CHECK_EQ(f.ppu.pixel(7, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(8, 0), kCol2);   // sprite 0 only
    CHECK_EQ(f.ppu.pixel(11, 0), kCol2);

    // Same X: earlier OAM entry wins
    set_sprite(0, 16, 8, 6, 0x00);  // OBP0, color 2
    set_sprite(1, 16, 8, 6, 0x10);  // OBP1, same X
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol2);

    // --- 10 sprites per scanline limit ---
    hide_sprites();
    for (int i = 0; i < 12; ++i) {
        set_sprite(i, 16, uint8_t(8 + i * 8), 6, 0x00);
    }
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(79, 0), kCol2);  // sprite 9 (x=72..79) is shown
    CHECK_EQ(f.ppu.pixel(80, 0), kCol1);  // sprite 10 (x=80..87) is dropped
    CHECK_EQ(f.ppu.pixel(88, 0), kCol1);  // sprite 11 dropped too

    // --- OBJ disabled (LCDC.1 = 0) ---
    set_sprite(0, 16, 8, 6, 0x00);
    f.render_line(0, 0x91);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
}

// ---------------------------------------------------------------------------
// CGB rendering
// ---------------------------------------------------------------------------

namespace {

// Writes bytes to a CGB palette through BCPS/OCPS (auto-increment) starting at
// the raw palette byte index.
void write_cgb_palette(PPU& ppu, bool obj, uint8_t start_index, std::initializer_list<uint8_t> bytes) {
    ppu.write_reg(obj ? 0x6A : 0x68, uint8_t(0x80 | start_index));
    for (uint8_t b : bytes) ppu.write_reg(obj ? 0x6B : 0x69, b);
}

}  // namespace

GB_TEST(ppu_cgb_rendering_palettes_attributes) {
    PpuFixture f(true);
    f.lcd_off();

    // Bank 0: tile 0 = index 1 everywhere; tile 1 = left column index 1 on row 0 only
    f.fill_tile(0, 0x0000, 0xFF, 0x00);
    f.fill_tile(0, 0x0010, 0x00, 0x00);
    f.ppu.write_vram_bank(0, 0x0010, 0x80);
    // Bank 1: tile 0 = index 2 everywhere
    f.fill_tile(1, 0x0000, 0x00, 0xFF);
    // Tile 2 = all index 0 (for the transparent-BG tests)
    f.fill_tile(0, 0x0020, 0x00, 0x00);

    // BG map (bank 0): cells 0-2 = tile 0; cell 3 = tile 1; cell 4 = tile 1; cell 5 = tile 1
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    f.ppu.write_vram_bank(0, 0x1803, 1);
    f.ppu.write_vram_bank(0, 0x1804, 1);
    f.ppu.write_vram_bank(0, 0x1805, 1);

    // Attribute map (bank 1)
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(1, uint16_t(0x1800 + i), 0);
    f.ppu.write_vram_bank(1, 0x1800, 0x00);  // palette 0, bank 0
    f.ppu.write_vram_bank(1, 0x1801, 0x01);  // palette 1
    f.ppu.write_vram_bank(1, 0x1802, 0x08);  // bank 1 tile data, palette 0
    f.ppu.write_vram_bank(1, 0x1803, 0x20);  // hflip, palette 0
    f.ppu.write_vram_bank(1, 0x1804, 0x00);  // normal, palette 0
    f.ppu.write_vram_bank(1, 0x1805, 0x40);  // vflip, palette 0

    // BG palette 0: color 0 = black, color 1 = red (0x001F), color 2 = blue (0x7C00)
    write_cgb_palette(f.ppu, false, 0, {0x00, 0x00, 0x1F, 0x00, 0x00, 0x7C, 0xFF, 0x7F});
    // BG palette 1: color 1 = green (0x03E0)
    write_cgb_palette(f.ppu, false, 8, {0x00, 0x00, 0xE0, 0x03, 0x00, 0x00, 0x00, 0x00});

    const uint32_t red = 0xFFFF0000u;
    const uint32_t green = 0xFF00FF00u;
    const uint32_t blue = 0xFF0000FFu;
    const uint32_t black = 0xFF000000u;

    f.render_line(0);
    CHECK_EQ(f.ppu.pixel(0, 0), red);    // palette 0 color 1
    CHECK_EQ(f.ppu.pixel(7, 0), red);
    CHECK_EQ(f.ppu.pixel(8, 0), green);  // attr palette 1
    CHECK_EQ(f.ppu.pixel(15, 0), green);
    CHECK_EQ(f.ppu.pixel(16, 0), blue);  // attr bit 3: tile data from bank 1 -> index 2
    CHECK_EQ(f.ppu.pixel(23, 0), blue);
    CHECK_EQ(f.ppu.pixel(24, 0), black); // hflip: tile 1 row 0 has index 1 only at x=0
    CHECK_EQ(f.ppu.pixel(31, 0), red);
    CHECK_EQ(f.ppu.pixel(32, 0), red);   // normal tile 1
    CHECK_EQ(f.ppu.pixel(33, 0), black);
    CHECK_EQ(f.ppu.pixel(40, 0), black); // vflip: row 7 of tile 1 is empty
    CHECK_EQ(f.ppu.pixel(159, 0), red);

    // vflip: line 7 shows tile row 0 of the flipped tile
    f.render_line(7);
    CHECK_EQ(f.ppu.pixel(40, 7), red);
    CHECK_EQ(f.ppu.pixel(41, 7), black);

    // Color 0 uses palette color 0 (black for palette 0); BGP (FF47) is
    // ignored in CGB mode.
    f.ppu.write_reg(0x47, 0xE4);
    CHECK_EQ(f.ppu.pixel(24, 7), black);  // hflip tile 1 line 7: row 7 is empty
    CHECK_EQ(f.ppu.pixel(25, 7), black);
}

GB_TEST(ppu_cgb_sprite_priority) {
    PpuFixture f(true);
    f.lcd_off();

    f.fill_tile(0, 0x0000, 0xFF, 0x00);  // tile 0: index 1
    f.fill_tile(0, 0x0010, 0x00, 0x00);  // tile 1: index 0 (transparent)
    f.fill_tile(1, 0x0000, 0x00, 0xFF);  // bank 1 tile 0: index 2
    for (int i = 0; i < 0x400; ++i) {
        f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
        f.ppu.write_vram_bank(1, uint16_t(0x1800 + i), 0);
    }
    f.ppu.write_vram_bank(0, 0x1801, 1);  // cell 1 = transparent tile 1

    // BG palette 0: color 1 = red, color 2 = yellow-ish
    write_cgb_palette(f.ppu, false, 0, {0x00, 0x00, 0x1F, 0x00, 0xFF, 0x03, 0xFF, 0x7F});
    // OBJ palette 0: color 1 = blue, color 2 = white
    write_cgb_palette(f.ppu, true, 0, {0x00, 0x00, 0x00, 0x7C, 0xFF, 0x7F, 0xFF, 0x7F});
    // OBJ palette 1: color 1 = green
    write_cgb_palette(f.ppu, true, 8, {0x00, 0x00, 0xE0, 0x03, 0x00, 0x00, 0x00, 0x00});

    const uint32_t red = 0xFFFF0000u;
    const uint32_t blue = 0xFF0000FFu;
    const uint32_t green = 0xFF00FF00u;
    const uint32_t black = 0xFF000000u;
    const uint32_t yellow = 0xFF00FFFFu;  // RGB555 0x03FF -> r=FF, g=FF, b=0
    (void)yellow;

    auto set_sprite = [&](int i, uint8_t y, uint8_t x, uint8_t tile, uint8_t attr) {
        f.lcd_off();  // OAM writes are ignored during modes 2 and 3
        f.ppu.write_oam(uint16_t(i * 4 + 0), y);
        f.ppu.write_oam(uint16_t(i * 4 + 1), x);
        f.ppu.write_oam(uint16_t(i * 4 + 2), tile);
        f.ppu.write_oam(uint16_t(i * 4 + 3), attr);
    };
    auto hide_sprites = [&]() {
        for (int i = 0; i < 40; ++i) set_sprite(i, 0, 0, 0, 0);
    };

    const uint8_t lcdc = 0x93;  // on | BG on | OBJ on | 8x8

    // BG color 1 (red), both priority bits 0 -> OBJ (blue) wins
    hide_sprites();
    set_sprite(0, 16, 8, 0, 0x00);
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), blue);

    // OBJ priority bit set, BG priority clear -> BG (red) wins
    set_sprite(0, 16, 8, 0, 0x80);
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), red);

    // BG priority bit set, OBJ priority clear -> BG (red) wins
    f.ppu.write_vram_bank(1, 0x1800, 0x80);
    set_sprite(0, 16, 8, 0, 0x00);
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), red);

    // Both priority bits set -> BG wins
    set_sprite(0, 16, 8, 0, 0x80);
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), red);

    // LCDC.0 = 0 on CGB: OBJ always above BG, even with both priority bits set
    f.render_line(0, 0x92);
    CHECK_EQ(f.ppu.pixel(0, 0), blue);
    CHECK_EQ(f.ppu.pixel(30, 0), red);  // BG still displayed

    // BG color index 0: OBJ always wins (cell 1 = transparent tile 1)
    f.ppu.write_vram_bank(1, 0x1801, 0x80);  // BG priority set, transparent cell
    hide_sprites();
    set_sprite(0, 16, 16, 0, 0x80);  // x=8..15, OBJ priority set
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(8, 0), blue);
    CHECK_EQ(f.ppu.pixel(9, 0), blue);

    // OBJ tile data from VRAM bank 1 (attr bit 3): index 2 -> white
    f.ppu.write_vram_bank(1, 0x1800, 0x00);  // BG priority clear again
    hide_sprites();
    set_sprite(0, 16, 8, 0, 0x08);
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), 0xFFFFFFFFu);

    // OBJ palette select (attr bits 0-2 = 1 -> green)
    set_sprite(0, 16, 8, 0, 0x01);
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), green);

    // CGB OBJ-vs-OBJ priority: earlier OAM entry wins even with larger X
    hide_sprites();
    set_sprite(0, 16, 12, 0, 0x00);  // left = 4, palette 0 (blue)
    set_sprite(1, 16, 8, 0, 0x01);   // left = 0, palette 1 (green), later OAM
    f.ppu.write_vram_bank(1, 0x1800, 0x00);
    f.render_line(0, lcdc);
    CHECK_EQ(f.ppu.pixel(0, 0), green);  // sprite 1 only
    CHECK_EQ(f.ppu.pixel(4, 0), blue);   // overlap: earlier OAM (sprite 0) wins
    CHECK_EQ(f.ppu.pixel(7, 0), blue);
    CHECK_EQ(f.ppu.pixel(8, 0), blue);
    CHECK_EQ(f.ppu.pixel(11, 0), blue);
    (void)black;
}

GB_TEST(ppu_serialize_roundtrip) {
    PpuFixture a(true);
    a.lcd_off();
    a.fill_tile(0, 0x0000, 0xFF, 0x00);
    for (int i = 0; i < 0x400; ++i) a.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    write_cgb_palette(a.ppu, false, 0, {0x00, 0x00, 0x1F, 0x00, 0x00, 0x7C, 0xFF, 0x7F});
    a.ppu.write_reg(0x40, 0x91);
    a.ppu.tick(456 * 3 + 100);  // in the middle of line 3

    StateIO out;
    a.ppu.serialize(out);
    std::vector<uint8_t> blob = out.take();

    TestIrqSink irq_b;
    PPU b(&irq_b);
    StateIO in = StateIO::reader(blob);
    b.serialize(in);
    CHECK(in.ok());
    CHECK_EQ(b.line(), a.ppu.line());
    CHECK_EQ(b.dot(), a.ppu.dot());
    CHECK_EQ(b.mode(), a.ppu.mode());
    CHECK_EQ(std::memcmp(b.framebuffer(), a.ppu.framebuffer(), sizeof(uint32_t) * 160 * 144), 0);
    CHECK_EQ(b.pixel(0, 0), a.ppu.pixel(0, 0));
    CHECK_EQ(b.pixel(0, 0), 0xFFFF0000u);
    CHECK_EQ(b.read_reg(0x40), a.ppu.read_reg(0x40));

    // Continue both and compare
    a.ppu.tick(456 * 5 + 123);
    b.tick(456 * 5 + 123);
    CHECK_EQ(b.line(), a.ppu.line());
    CHECK_EQ(b.mode(), a.ppu.mode());
    CHECK_EQ(std::memcmp(b.framebuffer(), a.ppu.framebuffer(), sizeof(uint32_t) * 160 * 144), 0);
}

// ---------------------------------------------------------------------------
// Mid-scanline effects and DMG compatibility mode
// ---------------------------------------------------------------------------

GB_TEST(ppu_mid_scanline_register_changes) {
    PpuFixture f;
    f.lcd_off();
    f.fill_tile(0, 0x0000, 0xFF, 0x00);  // tile 0: index 1
    f.fill_tile(0, 0x0010, 0x00, 0xFF);  // tile 1: index 2
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    f.ppu.write_reg(0x47, 0xE4);

    // Line starts with BGP identity -> index 1 = kCol1. At dot 112 (x = 20)
    // BGP changes to 0x1B, swapping colors 1 and 2 for the remaining pixels.
    f.ppu.write_reg(0x40, 0x00);
    f.ppu.write_reg(0x40, 0x91);
    f.ppu.tick(80);
    CHECK_EQ(f.ppu.mode(), 3);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(159, 0), kCol1);
    f.ppu.tick(32);
    CHECK_EQ(f.ppu.dot(), 112);
    f.ppu.write_reg(0x47, 0x1B);
    CHECK_EQ(f.ppu.pixel(19, 0), kCol1);  // already drawn
    CHECK_EQ(f.ppu.pixel(20, 0), kCol2);  // re-rendered from x = dot - 92
    CHECK_EQ(f.ppu.pixel(159, 0), kCol2);

    // A write within the 12-dot startup delay affects the whole line.
    f.ppu.write_reg(0x40, 0x00);
    f.ppu.write_reg(0x40, 0x91);
    f.ppu.write_reg(0x47, 0xE4);
    f.ppu.tick(80 + 4);  // dot 84 -> x = -8 -> clamp 0
    f.ppu.write_reg(0x47, 0x1B);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol2);
    CHECK_EQ(f.ppu.pixel(159, 0), kCol2);

    // Writes after mode 3 do not touch the finished line.
    f.ppu.write_reg(0x40, 0x00);
    f.ppu.write_reg(0x40, 0x91);
    f.ppu.write_reg(0x47, 0xE4);
    f.ppu.tick(80 + 172 + 10);  // mode 0 of line 0
    CHECK_EQ(f.ppu.mode(), 0);
    f.ppu.write_reg(0x47, 0x1B);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(159, 0), kCol1);

    // Mid-scanline SCX change: map cell 0 = tile 0, cell 1 = tile 1, ...
    PpuFixture s;
    s.lcd_off();
    s.fill_tile(0, 0x0000, 0xFF, 0x00);  // index 1
    s.fill_tile(0, 0x0010, 0x00, 0xFF);  // index 2
    for (int i = 0; i < 0x400; ++i) s.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    s.ppu.write_vram_bank(0, 0x1801, 1);  // cell 1 = tile 1
    s.ppu.write_reg(0x47, 0xE4);
    s.ppu.write_reg(0x43, 0x00);          // SCX = 0
    s.ppu.write_reg(0x40, 0x00);
    s.ppu.write_reg(0x40, 0x91);
    s.ppu.tick(80);
    CHECK_EQ(s.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(s.ppu.pixel(8, 0), kCol2);
    s.ppu.tick(24);  // dot 104 -> x = 12
    s.ppu.write_reg(0x43, 0x08);  // SCX = 8: x 12..15 now sample map cell 2 (tile 0)
    CHECK_EQ(s.ppu.pixel(11, 0), kCol2);  // already drawn cell 1
    CHECK_EQ(s.ppu.pixel(12, 0), kCol1);
    CHECK_EQ(s.ppu.pixel(15, 0), kCol1);

    // Window line counter is incremented once per scanline, even when a
    // mid-scanline register write re-renders part of the line.
    PpuFixture w;
    w.lcd_off();
    w.fill_tile(0, 0x0000, 0xFF, 0x00);
    for (int i = 0; i < 0x400; ++i) w.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    w.ppu.write_reg(0x47, 0xE4);
    w.ppu.write_reg(0x4A, 0x00);  // WY = 0
    w.ppu.write_reg(0x4B, 0x07);  // WX = 7 (window covers the whole line)
    w.render_line(0, 0xB1);       // LCD on, window on, tile data 0x8000
    CHECK_EQ(w.ppu.mode(), 3);
    CHECK_EQ(w.ppu.window_line(), 1);
    w.ppu.tick(24);               // dot 104, x = 12
    w.ppu.write_reg(0x47, 0x1B);
    CHECK_EQ(w.ppu.pixel(0, 0), kCol1);   // prefix unchanged
    CHECK_EQ(w.ppu.pixel(20, 0), kCol2);  // suffix re-rendered
    CHECK_EQ(w.ppu.window_line(), 1);     // no double increment
    w.ppu.tick(432);              // dot 104 -> line 1, dot 80 (mode 3)
    CHECK_EQ(w.ppu.line(), 1);
    CHECK_EQ(w.ppu.mode(), 3);
    CHECK_EQ(w.ppu.window_line(), 2);
}

GB_TEST(ppu_mid_scanline_lcdc_scy_lyc) {
    // --- SCY change mid-line: prefix old row, suffix new row ---
    PpuFixture s;
    s.lcd_off();
    // Tile 0: row 0 = index 1, every other row = index 2.
    for (int row = 0; row < 8; ++row) {
        s.ppu.write_vram_bank(0, uint16_t(row * 2), row == 0 ? 0xFF : 0x00);
        s.ppu.write_vram_bank(0, uint16_t(row * 2 + 1), row == 0 ? 0x00 : 0xFF);
    }
    for (int i = 0; i < 0x400; ++i) s.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    s.ppu.write_reg(0x47, 0xE4);
    s.ppu.write_reg(0x42, 0x00);  // SCY = 0
    s.ppu.write_reg(0x40, 0x00);
    s.ppu.write_reg(0x40, 0x91);
    s.ppu.tick(80);
    CHECK_EQ(s.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(s.ppu.pixel(159, 0), kCol1);
    s.ppu.tick(32);  // dot 112 -> x = 20
    s.ppu.write_reg(0x42, 0x01);  // SCY = 1 -> row 1 of the tile (index 2)
    CHECK_EQ(s.ppu.pixel(19, 0), kCol1);
    CHECK_EQ(s.ppu.pixel(20, 0), kCol2);
    CHECK_EQ(s.ppu.pixel(159, 0), kCol2);

    // --- LCDC BG-map select change mid-line (0x9800 -> 0x9C00) ---
    PpuFixture m;
    m.lcd_off();
    m.fill_tile(0, 0x0000, 0xFF, 0x00);  // tile 0: index 1
    m.fill_tile(0, 0x0010, 0x00, 0xFF);  // tile 1: index 2
    for (int i = 0; i < 0x400; ++i) {
        m.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);  // map 0x9800: tile 0
        m.ppu.write_vram_bank(0, uint16_t(0x1C00 + i), 1);  // map 0x9C00: tile 1
    }
    m.ppu.write_reg(0x47, 0xE4);
    m.ppu.write_reg(0x40, 0x00);
    m.ppu.write_reg(0x40, 0x91);  // BG map 0x9800
    m.ppu.tick(80);
    CHECK_EQ(m.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(m.ppu.pixel(159, 0), kCol1);
    m.ppu.tick(32);  // dot 112 -> x = 20
    m.ppu.write_reg(0x40, 0x99);  // LCDC bit 3 = 1: BG map 0x9C00
    CHECK_EQ(m.ppu.read_reg(0x40), 0x99);
    CHECK_EQ(m.ppu.pixel(19, 0), kCol1);
    CHECK_EQ(m.ppu.pixel(20, 0), kCol2);
    CHECK_EQ(m.ppu.pixel(159, 0), kCol2);

    // --- LCDC window enable change mid-line ---
    PpuFixture w;
    w.lcd_off();
    w.fill_tile(0, 0x0000, 0xFF, 0x00);  // tile 0: index 1
    w.fill_tile(0, 0x0010, 0x00, 0xFF);  // tile 1: index 2
    for (int i = 0; i < 0x400; ++i) {
        w.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);  // BG map 0x9800
        w.ppu.write_vram_bank(0, uint16_t(0x1C00 + i), 1);  // window map 0x9C00
    }
    w.ppu.write_reg(0x47, 0xE4);
    w.ppu.write_reg(0x4A, 0x00);  // WY = 0
    w.ppu.write_reg(0x4B, 0x07);  // WX = 7 (window can cover the whole line)
    w.ppu.write_reg(0x40, 0x00);
    w.ppu.write_reg(0x40, 0x91);  // LCD on, window off, BG map 0x9800
    w.ppu.tick(80);
    CHECK_EQ(w.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(w.ppu.pixel(159, 0), kCol1);
    w.ppu.tick(32);  // dot 112 -> x = 20
    // LCDC: LCD on, window map 0x9C00, window on, tile data 0x8000, BG on
    w.ppu.write_reg(0x40, 0xF1);
    CHECK_EQ(w.ppu.pixel(19, 0), kCol1);
    CHECK_EQ(w.ppu.pixel(20, 0), kCol2);
    CHECK_EQ(w.ppu.pixel(159, 0), kCol2);

    // --- LYC change mid-line: coincidence flag and STAT IRQ, no pixel effect ---
    PpuFixture l;
    l.lcd_off();
    l.fill_tile(0, 0x0000, 0xFF, 0x00);
    for (int i = 0; i < 0x400; ++i) l.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    l.ppu.write_reg(0x47, 0xE4);
    l.ppu.write_reg(0x40, 0x00);
    l.ppu.write_reg(0x40, 0x91);
    l.ppu.tick(456 * 10 + 80);  // line 10, mode 3
    CHECK_EQ(l.ppu.line(), 10);
    CHECK_EQ(l.ppu.mode(), 3);
    l.irq.clear();
    l.ppu.write_reg(0x41, 0x40);  // STAT: LYC=LY interrupt enable
    CHECK_EQ(l.irq.count, 0);
    CHECK_EQ(l.ppu.read_reg(0x41) & 0x04, 0x00);
    l.ppu.write_reg(0x45, 10);  // LYC = current line -> coincidence + STAT IRQ
    CHECK_EQ(l.ppu.read_reg(0x41) & 0x04, 0x04);
    CHECK_EQ(l.irq.count, 1);
    CHECK_EQ(l.irq.bits & (1u << kIrqStat), 1u << kIrqStat);
    CHECK_EQ(l.ppu.pixel(0, 10), kCol1);
    CHECK_EQ(l.ppu.pixel(159, 10), kCol1);
    l.ppu.write_reg(0x45, 11);  // coincidence cleared
    CHECK_EQ(l.ppu.read_reg(0x41) & 0x04, 0x00);
    CHECK_EQ(l.irq.count, 1);
    l.ppu.write_reg(0x45, 10);  // new rising edge -> another STAT IRQ
    CHECK_EQ(l.ppu.read_reg(0x41) & 0x04, 0x04);
    CHECK_EQ(l.irq.count, 2);
}

GB_TEST(ppu_dmg_compat_mode_rendering) {
    PpuFixture f(false, true);  // CGB hardware, DMG compatibility mode
    CHECK(f.ppu.compat());
    CHECK(!f.ppu.cgb());
    f.lcd_off();

    // VBK is disabled (only full CGB mode has VRAM banking)
    CHECK_EQ(f.ppu.read_reg(0x4F), 0xFF);
    f.ppu.write_reg(0x4F, 0x01);
    CHECK_EQ(f.ppu.read_reg(0x4F), 0xFF);
    f.ppu.write_vram(0x0000, 0x11);
    CHECK_EQ(f.ppu.read_vram_bank(0, 0x0000), 0x11);
    CHECK_EQ(f.ppu.read_vram_bank(1, 0x0000), 0x00);

    f.fill_tile(0, 0x0000, 0xFF, 0x00);  // tile 0: index 1
    f.fill_tile(0, 0x0010, 0x00, 0xFF);  // tile 1: index 2
    f.fill_tile(0, 0x0020, 0xFF, 0xFF);  // tile 2: index 3
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    f.ppu.write_vram_bank(0, 0x1801, 1);  // cell 1 = tile 1

    // CGB attribute map in VRAM bank 1 must be ignored in compat mode.
    f.ppu.write_vram_bank(1, 0x1800, 0xE0 | 0x08 | 0x01);  // flip+bank+palette 1
    f.ppu.write_vram_bank(1, 0x1801, 0x20 | 0x08 | 0x02);

    // BG palette 0: color 0 = black, 1 = red, 2 = green, 3 = blue
    f.ppu.write_reg(0x68, 0x80);
    const uint8_t bg_colors[8] = {0x00, 0x00, 0x1F, 0x00, 0xE0, 0x03, 0x00, 0x7C};
    for (uint8_t b : bg_colors) f.ppu.write_reg(0x69, b);
    // OBJ palette 0: color 3 = blue; OBJ palette 1: color 3 = yellow
    f.ppu.write_reg(0x6A, 0x80);
    for (uint8_t b : bg_colors) f.ppu.write_reg(0x6B, b);
    f.ppu.write_reg(0x6A, 0x88);  // palette 1
    const uint8_t obj1[8] = {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF, 0x03};
    for (uint8_t b : obj1) f.ppu.write_reg(0x6B, b);

    f.ppu.write_reg(0x47, 0xE4);  // BGP identity
    f.ppu.write_reg(0x48, 0xE4);  // OBP0 identity
    f.ppu.write_reg(0x49, 0xE4);  // OBP1 identity

    // Sprite 0 at screen (16, 16), tile 2 (index 3), OBP0 (attr bit 4 = 0)
    for (int i = 0; i < 0xA0; ++i) f.ppu.write_oam(uint16_t(i), 0);
    f.ppu.write_oam(0, 32);      // Y = 16 + 16
    f.ppu.write_oam(1, 24);      // X = 16 + 8
    f.ppu.write_oam(2, 2);       // tile 2
    f.ppu.write_oam(3, 0x00);    // OBP0
    f.render_line(0, 0x93);      // LCD on, BG + OBJ on

    // BGP indexes CGB BG palette 0; attributes (palette 1, flips) ignored.
    CHECK_EQ(f.ppu.pixel(0, 0), 0xFFFF0000u);  // tile 0 index 1 -> color 1 red
    CHECK_EQ(f.ppu.pixel(8, 0), 0xFF00FF00u);  // tile 1 index 2 -> color 2 green
    // Sprite (screen y = 16): OBP0 identity -> color 3 of OBJ palette 0 = blue
    f.render_line(16, 0x93);
    CHECK_EQ(f.ppu.pixel(16, 16), 0xFF0000FFu);

    // BGP 0x1B swaps colors 1 and 2
    f.ppu.write_reg(0x47, 0x1B);
    f.render_line(0, 0x93);
    CHECK_EQ(f.ppu.pixel(0, 0), 0xFF00FF00u);
    CHECK_EQ(f.ppu.pixel(8, 0), 0xFFFF0000u);

    // OAM attribute bit 4 selects OBJ palette 1; OBP1 still maps the shade.
    f.lcd_off();  // OAM is only writable while the LCD is off
    f.ppu.write_oam(3, 0x10);
    f.render_line(16, 0x93);
    CHECK_EQ(f.ppu.pixel(16, 16), 0xFFFFFF00u);  // yellow

    // Serialization keeps the compatibility flag.
    StateIO out;
    f.ppu.serialize(out);
    std::vector<uint8_t> blob = out.take();
    TestIrqSink irq;
    PPU restored(&irq);
    StateIO in = StateIO::reader(blob);
    restored.serialize(in);
    CHECK(in.ok());
    CHECK(restored.compat());
    CHECK(!restored.cgb());
    CHECK_EQ(restored.pixel(0, 0), f.ppu.pixel(0, 0));

    // Without a boot ROM the compat palettes start as DMG-like colors.
    PpuFixture seed(false, true);
    seed.lcd_off();
    seed.fill_tile(0, 0x0000, 0xFF, 0x00);  // index 1
    seed.fill_tile(0, 0x0010, 0x00, 0xFF);  // index 2
    for (int i = 0; i < 0x400; ++i) seed.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    seed.ppu.write_vram_bank(0, 0x1801, 1);
    seed.ppu.write_reg(0x47, 0xE4);
    seed.render_line(0, 0x91);
    CHECK_EQ(seed.ppu.pixel(0, 0), 0xFF8CAD08u);  // index 1 -> RGB555 shade 1
    CHECK_EQ(seed.ppu.pixel(8, 0), 0xFF316331u);  // index 2 -> RGB555 shade 2
}
