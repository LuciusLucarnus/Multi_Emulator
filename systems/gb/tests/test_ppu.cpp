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

    // Re-enables the LCD (LCDC = lcdc) at line 0, dot 0, enters mode 3 on
    // `line` and ticks through the dot-by-dot pixel pipeline until HBlank, so
    // pixel(x, line) contains the finished scanline.
    void render_line(int line, uint8_t lcdc = 0x91) {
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
    // Bits 3-6 are writable; bits 0-2 and bit 7 are read-only. On DMG a
    // STAT write during OAM scan/HBlank/VBlank/LY=LYC temporarily behaves
    // like 0x78 for one M-cycle (4 dots), so wait 4 dots before reading back.
    f.ppu.write_reg(0x41, 0xFF);
    CHECK_EQ(f.ppu.read_reg(0x41), 0xFE);  // 0x80 | 0x78 | coincidence | mode 2
    f.ppu.write_reg(0x41, 0x00);
    f.ppu.tick(4);
    CHECK_EQ(f.ppu.read_reg(0x41), 0x86);
    f.ppu.write_reg(0x41, 0x48);
    f.ppu.tick(4);
    CHECK_EQ(f.ppu.read_reg(0x41), 0xCE);
    f.ppu.write_reg(0x41, 0x00);
    f.ppu.tick(4);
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

    // STAT mode 1 interrupt on VBlank: the automatic mode edge reaches IF
    // one M-cycle (4 dots) late.
    PpuFixture g;
    g.ppu.write_reg(0x41, 0x10);
    g.irq.clear();
    g.ppu.tick(456 * 144);
    CHECK_EQ(g.irq.bits & (1u << kIrqStat), 0);
    g.ppu.tick(3);
    CHECK_EQ(g.irq.bits & (1u << kIrqStat), 0);
    g.ppu.tick(1);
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
        f.ppu.tick(172);  // mode 0 starts, mode IRQ is delayed 4 dots
        CHECK_EQ(f.irq.count, 0);
        f.ppu.tick(3);
        CHECK_EQ(f.irq.count, 0);
        f.ppu.tick(1);
        CHECK_EQ(f.irq.count, 1);
        CHECK_EQ(f.ppu.mode(), 0);
        f.ppu.tick(456 - 4);  // next line's mode 0 starts
        CHECK_EQ(f.ppu.mode(), 0);
        CHECK_EQ(f.irq.count, 1);
        f.ppu.tick(4);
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
        f.ppu.tick(456);  // line 2, mode 2 again (delayed 4 dots)
        CHECK_EQ(f.ppu.mode(), 2);
        CHECK_EQ(f.irq.count, 0);
        f.ppu.tick(4);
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

    CHECK_EQ(f.ppu.read_reg(0x68), 0xC0);  // post-boot BCPS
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

    // Line starts with BGP identity -> index 1 = kCol1. Pixels stream out
    // one per dot; at dot 112 (x = 20) pixels 0..19 are already emitted.
    // A BGP write there affects the not-yet-emitted pixels 20..159.
    f.ppu.write_reg(0x40, 0x00);
    f.ppu.write_reg(0x40, 0x91);
    f.ppu.tick(80);
    CHECK_EQ(f.ppu.mode(), 3);
    CHECK_EQ(f.ppu.pixel_cursor(), 0);  // nothing emitted during startup
    f.ppu.tick(32);
    CHECK_EQ(f.ppu.dot(), 112);
    CHECK_EQ(f.ppu.pixel_cursor(), 20);
    CHECK_EQ(f.ppu.pixel(19, 0), kCol1);  // already emitted
    f.ppu.write_reg(0x47, 0x1B);
    f.ppu.tick(160);  // finish mode 3 and enter HBlank
    CHECK_EQ(f.ppu.mode(), 0);
    CHECK_EQ(f.ppu.pixel(19, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(20, 0), kCol2);
    CHECK_EQ(f.ppu.pixel(159, 0), kCol2);

    // A write within the 12-dot startup delay affects the whole line.
    f.ppu.write_reg(0x40, 0x00);
    f.ppu.write_reg(0x40, 0x91);
    f.ppu.write_reg(0x47, 0xE4);
    f.ppu.tick(80 + 4);  // dot 84 -> startup, no pixel emitted yet
    CHECK_EQ(f.ppu.pixel_cursor(), 0);
    f.ppu.write_reg(0x47, 0x1B);
    f.ppu.tick(200);  // finish line
    CHECK_EQ(f.ppu.pixel(0, 0), kCol2);
    CHECK_EQ(f.ppu.pixel(159, 0), kCol2);

    // Writes after mode 3 do not touch the finished line.
    f.ppu.write_reg(0x40, 0x00);
    f.ppu.write_reg(0x40, 0x91);
    f.ppu.write_reg(0x47, 0xE4);
    f.ppu.tick(80 + 172 + 10);  // mode 0 of line 0
    CHECK_EQ(f.ppu.mode(), 0);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(159, 0), kCol1);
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
    s.ppu.write_vram_bank(0, 0x1805, 1);  // cell 5 = tile 1 (for SCX=8 later)
    s.ppu.write_reg(0x47, 0xE4);
    s.ppu.write_reg(0x43, 0x00);          // SCX = 0
    s.ppu.write_reg(0x40, 0x00);
    s.ppu.write_reg(0x40, 0x91);
    s.ppu.tick(80);
    s.ppu.tick(24);  // dot 104 -> pixels 0..11 emitted
    CHECK_EQ(s.ppu.pixel_cursor(), 12);
    CHECK_EQ(s.ppu.pixel(11, 0), kCol2);  // already emitted cell 1
    s.ppu.write_reg(0x43, 0x08);  // SCX = 8 mid-line
    s.ppu.tick(160);  // finish line
    CHECK_EQ(s.ppu.pixel(11, 0), kCol2);
    // The tile around x=12..15 was already fetched into the FIFO before the
    // write, so it keeps the old SCX=0 content (map cell 1 -> tile 1).
    CHECK_EQ(s.ppu.pixel(12, 0), kCol2);
    CHECK_EQ(s.ppu.pixel(15, 0), kCol2);
    // The next tile fetch after the write uses SCX=8 and lands on cell 5.
    CHECK_EQ(s.ppu.pixel(32, 0), kCol2);
    CHECK_EQ(s.ppu.pixel(39, 0), kCol2);

    // Window starts once per scanline with a 6-dot fetch penalty and its
    // line counter increments once when it actually starts.
    PpuFixture w;
    w.lcd_off();
    w.fill_tile(0, 0x0000, 0xFF, 0x00);
    for (int i = 0; i < 0x400; ++i) w.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    w.ppu.write_reg(0x47, 0xE4);
    w.ppu.write_reg(0x4A, 0x00);  // WY = 0
    w.ppu.write_reg(0x4B, 0x07);  // WX = 7 (window covers the whole line)
    w.ppu.write_reg(0x40, 0x00);
    w.ppu.write_reg(0x40, 0xB1);  // LCD on, window on, tile data 0x8000
    w.ppu.tick(80);
    CHECK_EQ(w.ppu.mode(), 3);
    CHECK_EQ(w.ppu.window_line(), 0);  // window not fetched yet
    w.ppu.tick(38);  // dot 118: window stall consumed, pixels 0..19 emitted
    CHECK_EQ(w.ppu.dot(), 118);
    CHECK_EQ(w.ppu.window_started(), true);
    CHECK_EQ(w.ppu.window_line(), 1);
    CHECK_EQ(w.ppu.pixel_cursor(), 20);
    CHECK_EQ(w.ppu.pixel(19, 0), kCol1);
    w.ppu.write_reg(0x47, 0x1B);
    w.ppu.tick(160);  // finish line (window mode 3 ends at dot 258)
    CHECK_EQ(w.ppu.pixel(19, 0), kCol1);
    CHECK_EQ(w.ppu.pixel(20, 0), kCol2);
    CHECK_EQ(w.ppu.pixel(159, 0), kCol2);
    CHECK_EQ(w.ppu.window_line(), 1);  // no double increment
    CHECK_EQ(w.ppu.mode3_length(), 178);  // 172 + 6-dot window penalty
    w.ppu.tick(456 - 278 + 80);  // dot 278 -> line 1, dot 80 (mode 3)
    CHECK_EQ(w.ppu.line(), 1);
    CHECK_EQ(w.ppu.mode(), 3);
    CHECK_EQ(w.ppu.window_line(), 1);
    w.ppu.tick(180);  // finish line 1 window scanline
    CHECK_EQ(w.ppu.mode(), 0);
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
    s.ppu.tick(32);  // dot 112 -> pixels 0..19 emitted
    CHECK_EQ(s.ppu.pixel_cursor(), 20);
    CHECK_EQ(s.ppu.pixel(19, 0), kCol1);
    s.ppu.write_reg(0x42, 0x01);  // SCY = 1 -> row 1 of the tile (index 2)
    s.ppu.tick(160);  // finish line
    CHECK_EQ(s.ppu.pixel(19, 0), kCol1);
    // Pixels fetched into the 16-entry FIFO before the write keep the old
    // row; the next fetched tile (x=40 onward) uses SCY=1.
    CHECK_EQ(s.ppu.pixel(20, 0), kCol1);
    CHECK_EQ(s.ppu.pixel(39, 0), kCol1);
    CHECK_EQ(s.ppu.pixel(40, 0), kCol2);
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
    m.ppu.tick(32);  // dot 112 -> pixels 0..19 emitted
    CHECK_EQ(m.ppu.pixel(19, 0), kCol1);
    m.ppu.write_reg(0x40, 0x99);  // LCDC bit 3 = 1: BG map 0x9C00
    CHECK_EQ(m.ppu.read_reg(0x40), 0x99);
    m.ppu.tick(160);  // finish line
    CHECK_EQ(m.ppu.pixel(19, 0), kCol1);
    CHECK_EQ(m.ppu.pixel(20, 0), kCol1);  // prefetched from the old map
    CHECK_EQ(m.ppu.pixel(39, 0), kCol1);
    CHECK_EQ(m.ppu.pixel(40, 0), kCol2);  // next fetch uses 0x9C00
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
    w.ppu.write_reg(0x4B, 0x1B);  // WX = 27 -> trigger at x = 20
    w.ppu.write_reg(0x40, 0x00);
    w.ppu.write_reg(0x40, 0x91);  // LCD on, window off, BG map 0x9800
    w.ppu.tick(80);
    w.ppu.tick(32);  // dot 112 -> pixels 0..19 emitted
    CHECK_EQ(w.ppu.pixel_cursor(), 20);
    CHECK_EQ(w.ppu.pixel(19, 0), kCol1);
    // LCDC: LCD on, window map 0x9C00, window on, tile data 0x8000, BG on.
    // Enabling mid-line starts the window only when the WX trigger point
    // (x = WX - 7 = 20) is reached.
    w.ppu.write_reg(0x40, 0xF1);
    w.ppu.tick(7);  // window fetch trigger + 6-dot penalty, then pixel 20
    CHECK_EQ(w.ppu.window_started(), true);
    CHECK_EQ(w.ppu.pixel_cursor(), 21);
    w.ppu.tick(160);  // finish line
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
    l.ppu.write_reg(0x41, 0x40);  // STAT: LYC=LY interrupt enable (mode 3, line!=lyc)
    CHECK_EQ(l.irq.count, 0);
    CHECK_EQ(l.ppu.read_reg(0x41) & 0x04, 0x00);
    l.ppu.write_reg(0x45, 10);  // LYC = current line -> coincidence + STAT IRQ
    CHECK_EQ(l.ppu.read_reg(0x41) & 0x04, 0x04);
    CHECK_EQ(l.irq.count, 1);
    CHECK_EQ(l.irq.bits & (1u << kIrqStat), 1u << kIrqStat);
    l.ppu.write_reg(0x45, 11);  // coincidence cleared
    CHECK_EQ(l.ppu.read_reg(0x41) & 0x04, 0x00);
    CHECK_EQ(l.irq.count, 1);
    l.ppu.write_reg(0x45, 10);  // new rising edge -> another STAT IRQ
    CHECK_EQ(l.ppu.read_reg(0x41) & 0x04, 0x04);
    CHECK_EQ(l.irq.count, 2);
    l.ppu.tick(180);  // finish line 10
    CHECK_EQ(l.ppu.mode(), 0);
    CHECK_EQ(l.ppu.pixel(0, 10), kCol1);
    CHECK_EQ(l.ppu.pixel(159, 10), kCol1);
}

GB_TEST(ppu_mode3_fetch_and_timing) {
    // --- Background fetcher advances every 2 dots; SCX%8 delays the pipeline ---
    PpuFixture f;
    f.lcd_off();
    f.fill_tile(0, 0x0000, 0xFF, 0x00);  // tile 0: index 1
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    f.ppu.write_reg(0x47, 0xE4);
    f.ppu.write_reg(0x43, 0x05);  // SCX = 5 -> 5-dot penalty
    f.ppu.write_reg(0x40, 0x00);
    f.ppu.write_reg(0x40, 0x91);
    f.ppu.tick(80);
    CHECK_EQ(f.ppu.mode(), 3);
    CHECK_EQ(f.ppu.fetcher_step(), 0);
    f.ppu.tick(1);
    CHECK_EQ(f.ppu.fetcher_step(), 0);
    f.ppu.tick(1);
    CHECK_EQ(f.ppu.fetcher_step(), 1);  // Get Data Low
    f.ppu.tick(2);
    CHECK_EQ(f.ppu.fetcher_step(), 2);  // Get Data High
    f.ppu.tick(2);
    CHECK_EQ(f.ppu.fetcher_step(), 0);  // Sleep/Push pushed the first tile
    CHECK_EQ(f.ppu.bg_fifo_count(), 3);  // 8-pixel tile minus the 5 discarded SCX pixels
    f.ppu.tick(2);
    CHECK_EQ(f.ppu.fetcher_step(), 1);  // next tile: Get Data Low

    // First pixel is emitted at dot 80 + 12 + SCX%8 + 1 = 98.
    // We are at dot 88 now; tick to dot 97 -> still no pixel.
    f.ppu.tick(9);
    CHECK_EQ(f.ppu.dot(), 97);
    CHECK_EQ(f.ppu.pixel_cursor(), 0);
    f.ppu.tick(1);
    CHECK_EQ(f.ppu.dot(), 98);
    CHECK_EQ(f.ppu.pixel_cursor(), 1);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
    // Mode 3 length = 172 + 5 = 177 dots; ends at dot 257.
    f.ppu.tick(158);  // dot 256: last pixel emitted, still mode 3
    CHECK_EQ(f.ppu.dot(), 256);
    CHECK_EQ(f.ppu.mode(), 3);
    CHECK_EQ(f.ppu.pixel_cursor(), 159);
    f.ppu.tick(1);
    CHECK_EQ(f.ppu.dot(), 257);
    CHECK_EQ(f.ppu.mode(), 0);
    CHECK_EQ(f.ppu.mode3_length(), 177);
    CHECK_EQ(f.ppu.pixel_cursor(), 160);

    // --- Sprite fetch order: sorted by X, ties by earlier OAM index ---
    PpuFixture s;
    s.lcd_off();
    s.fill_tile(0, 0x0000, 0xFF, 0x00);
    s.fill_tile(0, 0x0020, 0x00, 0xFF);
    for (int i = 0; i < 0x400; ++i) s.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    s.ppu.write_reg(0x47, 0xE4);
    s.ppu.write_reg(0x48, 0xE4);
    s.ppu.write_reg(0x49, 0xE4);
    for (int i = 0; i < 40; ++i) {
        s.ppu.write_oam(uint16_t(i * 4), 0);  // hidden
        s.ppu.write_oam(uint16_t(i * 4 + 1), 0);
        s.ppu.write_oam(uint16_t(i * 4 + 2), 2);
        s.ppu.write_oam(uint16_t(i * 4 + 3), 0);
    }
    // OAM 5 at X=48 (screen 40), OAM 2 and 0 at X=24 (screen 16, tie).
    auto put = [&](int i, uint8_t y, uint8_t x) {
        s.ppu.dma_write_oam(uint16_t(i * 4 + 0), y);
        s.ppu.dma_write_oam(uint16_t(i * 4 + 1), x);
        s.ppu.dma_write_oam(uint16_t(i * 4 + 2), 2);
        s.ppu.dma_write_oam(uint16_t(i * 4 + 3), 0);
    };
    put(5, 16, 48);
    put(2, 16, 24);
    put(0, 16, 24);
    s.ppu.write_reg(0x40, 0x00);
    s.ppu.write_reg(0x40, 0x93);  // LCD + BG + OBJ 8x8
    s.ppu.tick(80);
    CHECK_EQ(s.ppu.mode(), 3);
    CHECK_EQ(s.ppu.line_sprite_count(), 3);
    int order[3] = {-1, -1, -1};
    int seen = 0;
    for (int guard = 0; guard < 300 && s.ppu.sprite_fetch_count() < 3; ++guard) {
        s.ppu.tick(1);
        if (s.ppu.sprite_fetch_count() > seen) {
            seen = s.ppu.sprite_fetch_count();
            order[seen - 1] = s.ppu.last_sprite_fetch_oam();
        }
    }
    CHECK_EQ(order[0], 0);  // smaller X, tie -> earlier OAM
    CHECK_EQ(order[1], 2);
    CHECK_EQ(order[2], 5);
    for (int guard = 0; guard < 300 && s.ppu.mode() == 3; ++guard) s.ppu.tick(1);
    CHECK_EQ(s.ppu.mode(), 0);
    CHECK_EQ(s.ppu.mode3_length(), 172 + 3 * 6);  // 6-dot fetch penalty per sprite
    CHECK_EQ(s.ppu.sprite_fetch_count(), 3);

    // --- Mode 2 OAM scan: entry modified after its 2-dot slot is latched ---
    PpuFixture o;
    o.lcd_off();
    for (int i = 0; i < 40; ++i) {
        o.ppu.write_oam(uint16_t(i * 4 + 0), 0);
        o.ppu.write_oam(uint16_t(i * 4 + 1), 0);
        o.ppu.write_oam(uint16_t(i * 4 + 2), 0);
        o.ppu.write_oam(uint16_t(i * 4 + 3), 0);
    }
    auto put_o = [&](int i, uint8_t y, uint8_t x) {
        o.ppu.write_oam(uint16_t(i * 4 + 0), y);
        o.ppu.write_oam(uint16_t(i * 4 + 1), x);
    };
    put_o(0, 16, 8);
    put_o(1, 16, 16);
    put_o(2, 16, 24);
    o.ppu.write_reg(0x40, 0x00);
    o.ppu.write_reg(0x40, 0x93);  // LCD on: line 0 mode 2 starts at dot 0
    o.ppu.tick(2);  // entry 0 has been checked, entry 1 has not
    o.ppu.dma_write_oam(0 * 4 + 0, 0);   // hide entry 0 after its scan slot
    o.ppu.dma_write_oam(1 * 4 + 0, 0);   // hide entry 1 before its scan slot
    o.ppu.tick(78);
    CHECK_EQ(o.ppu.mode(), 3);
    CHECK_EQ(o.ppu.line_sprite_count(), 2);  // entries 0 (latched) and 2 only
}

GB_TEST(ppu_stat_quirks) {
    // --- DMG spurious STAT interrupt when writing STAT in mode 2 ---
    PpuFixture dmg;
    CHECK_EQ(dmg.ppu.mode(), 2);
    dmg.irq.clear();
    dmg.ppu.write_reg(0x41, 0x00);  // no enables, but mode 2 is active
    CHECK_EQ(dmg.irq.count, 1);     // as if 0x78 was written for one M-cycle
    CHECK(dmg.ppu.stat_write_pending());
    CHECK_EQ(dmg.ppu.read_reg(0x41) & 0x78, 0x78);
    dmg.ppu.tick(3);
    CHECK(dmg.ppu.stat_write_pending());
    dmg.ppu.tick(1);
    CHECK(!dmg.ppu.stat_write_pending());
    CHECK_EQ(dmg.ppu.read_reg(0x41) & 0x78, 0x00);
    CHECK_EQ(dmg.irq.count, 1);  // restore lowered the line, no new edge

    // --- DMG spurious write in HBlank ---
    PpuFixture hblank;
    hblank.ppu.tick(80 + 172);  // dot 252: mode 0 on line 0
    CHECK_EQ(hblank.ppu.mode(), 0);
    hblank.irq.clear();
    hblank.ppu.write_reg(0x41, 0x00);
    CHECK_EQ(hblank.irq.count, 1);
    hblank.ppu.tick(4);
    CHECK_EQ(hblank.irq.count, 1);

    // --- No spurious interrupt in mode 3 unless LY=LYC ---
    PpuFixture mode3;
    mode3.ppu.tick(456 + 80);  // line 1, mode 3, LYC=0
    CHECK_EQ(mode3.ppu.line(), 1);
    CHECK_EQ(mode3.ppu.mode(), 3);
    mode3.irq.clear();
    mode3.ppu.write_reg(0x41, 0x00);
    CHECK_EQ(mode3.irq.count, 0);
    CHECK(!mode3.ppu.stat_write_pending());
    // LY=LYC qualifies: disable LYC in STAT, make coincidence true, then a
    // STAT write of 0 behaves as 0x78 and pulses the LYC source.
    mode3.ppu.write_reg(0x41, 0x00);
    mode3.ppu.write_reg(0x45, 1);
    mode3.irq.clear();
    mode3.ppu.write_reg(0x41, 0x00);
    CHECK_EQ(mode3.irq.count, 1);
    mode3.ppu.tick(4);

    // --- CGB (full and DMG compatibility mode) has no such quirk ---
    PpuFixture cgb(true);
    cgb.irq.clear();
    cgb.ppu.write_reg(0x41, 0x00);
    CHECK_EQ(cgb.irq.count, 0);
    CHECK(!cgb.ppu.stat_write_pending());
    PpuFixture compat(false, true);
    compat.irq.clear();
    compat.ppu.write_reg(0x41, 0x00);
    CHECK_EQ(compat.irq.count, 0);
    CHECK(!compat.ppu.stat_write_pending());

    // --- STAT blocking: mode 2 edge is blocked while HBlank keeps line high ---
    PpuFixture block;
    block.ppu.write_reg(0x41, 0x28);  // mode 0 + mode 2 enables
    block.ppu.tick(4);               // let the spurious write pulse settle
    block.irq.clear();
    block.ppu.tick(456);             // line 0 HBlank -> line 1 mode 2
    CHECK_EQ(block.ppu.line(), 1);
    CHECK_EQ(block.ppu.mode(), 2);
    CHECK_EQ(block.irq.count, 1);    // HBlank edge only, mode 2 blocked
    block.ppu.tick(80 + 172);        // line 1 HBlank: mode 2 dropped in mode 3
    CHECK_EQ(block.ppu.mode(), 0);
    CHECK_EQ(block.irq.count, 2);

    // --- LYC write to the same current value does not create a new edge ---
    PpuFixture lyc;
    lyc.ppu.write_reg(0x45, 0);
    lyc.ppu.write_reg(0x41, 0x40);
    lyc.ppu.tick(4);
    lyc.irq.clear();
    CHECK_EQ(lyc.ppu.read_reg(0x41) & 0x04, 0x04);
    lyc.ppu.write_reg(0x45, 0);
    CHECK_EQ(lyc.irq.count, 0);
    CHECK_EQ(lyc.ppu.read_reg(0x41) & 0x04, 0x04);
}

GB_TEST(ppu_dmg_compat_mode_rendering) {
    PpuFixture f(false, true);  // CGB hardware, DMG compatibility mode
    CHECK(f.ppu.compat());
    CHECK(!f.ppu.cgb());
    f.lcd_off();

    // VBK reads $FE in Non-CGB mode (Pan Docs); VRAM banking is disabled
    CHECK_EQ(f.ppu.read_reg(0x4F), 0xFE);
    f.ppu.write_reg(0x4F, 0x01);
    CHECK_EQ(f.ppu.read_reg(0x4F), 0xFE);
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

    // BG palette 0: color 0 = black, 1 = red, 2 = green, 3 = blue.
    // BCPS/OCPS read $FF and auto-increment is disabled in compat mode, so
    // the index is set before every data byte.
    CHECK_EQ(f.ppu.read_reg(0x68), 0xFF);
    CHECK_EQ(f.ppu.read_reg(0x6A), 0xFF);
    const uint8_t bg_colors[8] = {0x00, 0x00, 0x1F, 0x00, 0xE0, 0x03, 0x00, 0x7C};
    for (int i = 0; i < 8; ++i) {
        f.ppu.write_reg(0x68, uint8_t(0x80 | i));
        f.ppu.write_reg(0x69, bg_colors[i]);
    }
    // OBJ palette 0: color 3 = blue; OBJ palette 1: color 3 = yellow
    const uint8_t obj1[8] = {0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xFF, 0x03};
    for (int i = 0; i < 8; ++i) {
        f.ppu.write_reg(0x6A, uint8_t(0x80 | i));
        f.ppu.write_reg(0x6B, bg_colors[i]);
    }
    for (int i = 0; i < 8; ++i) {
        f.ppu.write_reg(0x6A, uint8_t(0x88 | i));
        f.ppu.write_reg(0x6B, obj1[i]);
    }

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

// ---------------------------------------------------------------------------
// Round 7: pixel FIFO latches, OAM bug, STAT/LCD quirks
// ---------------------------------------------------------------------------

GB_TEST(ppu_fifo_data_latch_and_window_edge) {
    // --- 8-pixel tile push with a data latch: after the first tile has been
    // fetched and pushed, changing VRAM only affects later fetches. ---
    PpuFixture f;
    f.lcd_off();
    f.fill_tile(0, 0x0000, 0xFF, 0x00);  // tile 0: index 1
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    f.ppu.write_reg(0x47, 0xE4);
    f.ppu.write_reg(0x40, 0x91);
    f.ppu.tick(80);
    CHECK_EQ(f.ppu.mode(), 3);
    CHECK_EQ(f.ppu.bg_fifo_count(), 0);
    f.ppu.tick(6);  // dot 86: first tile fetched and pushed into the FIFO
    CHECK_EQ(f.ppu.bg_fifo_count(), 8);
    f.fill_tile(0, 0x0000, 0xFF, 0xFF);  // tile 0 now index 3
    f.ppu.tick(180);
    CHECK_EQ(f.ppu.mode(), 0);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);   // already latched in the FIFO
    CHECK_EQ(f.ppu.pixel(7, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(8, 0), kCol3);   // fetched after the change
    CHECK_EQ(f.ppu.pixel(15, 0), kCol3);
    CHECK_EQ(f.ppu.pixel(159, 0), kCol3);

    // --- Mixed BG/OBJ FIFO and per-dot mixing: sprite at x=3..10 over BG. ---
    PpuFixture m;
    m.lcd_off();
    m.fill_tile(0, 0x0000, 0xFF, 0x00);  // tile 0 index 1
    m.fill_tile(0, 0x0010, 0x00, 0xFF);  // tile 1 index 2
    m.fill_tile(0, 0x0020, 0xFF, 0xFF);  // tile 2 index 3
    for (int i = 0; i < 0x400; ++i) m.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    for (int i = 0; i < 40; ++i) {
        m.ppu.write_oam(uint16_t(i * 4), 0);
        m.ppu.write_oam(uint16_t(i * 4 + 1), 0);
        m.ppu.write_oam(uint16_t(i * 4 + 2), 0);
        m.ppu.write_oam(uint16_t(i * 4 + 3), 0);
    }
    // Left sprite at screen x=0 (OAM X=8), right sprite at x=4 (X=12):
    // overlap x=4..7 -> DMG smaller X (left) wins; right shows at x=8..11.
    m.ppu.write_oam(0, 16); m.ppu.write_oam(1, 8);  m.ppu.write_oam(2, 2); m.ppu.write_oam(3, 0);
    m.ppu.write_oam(4, 16); m.ppu.write_oam(5, 12); m.ppu.write_oam(6, 1); m.ppu.write_oam(7, 0);
    m.ppu.write_reg(0x47, 0xE4);
    m.ppu.write_reg(0x48, 0xE4);
    m.ppu.write_reg(0x40, 0x93);
    m.ppu.tick(80);
    m.ppu.tick(300);
    CHECK_EQ(m.ppu.mode(), 0);
    CHECK_EQ(m.ppu.pixel(0, 0), kCol3);   // left sprite tile 2
    CHECK_EQ(m.ppu.pixel(3, 0), kCol3);
    CHECK_EQ(m.ppu.pixel(4, 0), kCol3);   // overlap: smaller X wins
    CHECK_EQ(m.ppu.pixel(7, 0), kCol3);
    CHECK_EQ(m.ppu.pixel(8, 0), kCol2);   // right sprite tile 1
    CHECK_EQ(m.ppu.pixel(11, 0), kCol2);
    CHECK_EQ(m.ppu.pixel(12, 0), kCol1);  // BG again

    // --- Window line only increments after a visible window pixel. ---
    PpuFixture w;
    w.lcd_off();
    w.fill_tile(0, 0x0000, 0xFF, 0x00);
    for (int i = 0; i < 0x400; ++i) w.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    w.ppu.write_reg(0x47, 0xE4);
    w.ppu.write_reg(0x4A, 0x00);  // WY=0
    w.ppu.write_reg(0x4B, 200);   // WX=200: never visible
    w.ppu.write_reg(0x40, 0x00);
    w.ppu.write_reg(0x40, 0xB1);  // LCD on, window on
    w.ppu.tick(80 + 300);  // line 0 finished, window never started
    CHECK_EQ(w.ppu.line(), 0);
    CHECK(!w.ppu.window_started());
    CHECK_EQ(w.ppu.window_line(), 0);
    w.ppu.tick(456 - 380 + 80 + 300);  // line 1 finished with WX=200
    CHECK_EQ(w.ppu.window_line(), 0);

    // WX=167 is off-screen for x=159 (159+7 < 167): never starts.
    PpuFixture off;
    off.lcd_off();
    off.fill_tile(0, 0x0000, 0xFF, 0x00);
    for (int i = 0; i < 0x400; ++i) off.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    off.ppu.write_reg(0x47, 0xE4);
    off.ppu.write_reg(0x4A, 0x00);
    off.ppu.write_reg(0x4B, 167);
    off.ppu.write_reg(0x40, 0x00);
    off.ppu.write_reg(0x40, 0xB1);
    off.ppu.tick(80 + 300);
    CHECK(!off.ppu.window_started());
    CHECK_EQ(off.ppu.window_line(), 0);

    // DMG WX=166 bug (round 35): line 0 stays BG, line 1 starts the
    // full-width window shifted down by one scanline (window row 0). CGB
    // normal single right-edge pixel is covered in test_round35.
    PpuFixture edge;
    edge.lcd_off();
    edge.fill_tile(0, 0x0000, 0xFF, 0x00);  // BG tile 0: index 1
    edge.fill_tile(0, 0x0010, 0x00, 0xFF);  // window tile 1: index 2
    for (int i = 0; i < 0x400; ++i) edge.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    for (int i = 0; i < 0x400; ++i) edge.ppu.write_vram_bank(0, uint16_t(0x1C00 + i), 1);
    edge.ppu.write_reg(0x47, 0xE4);
    edge.ppu.write_reg(0x4A, 0x00);
    edge.ppu.write_reg(0x4B, 166);
    edge.ppu.write_reg(0x40, 0x00);
    edge.ppu.write_reg(0x40, 0xF1);  // LCD on, window on, window map 0x9C00
    edge.ppu.tick(80 + 300);
    CHECK_EQ(edge.ppu.line(), 0);
    CHECK(!edge.ppu.window_started());
    CHECK_EQ(edge.ppu.window_line(), 0);
    CHECK_EQ(edge.ppu.pixel(0, 0), kCol1);
    int guard = 0;
    while (!(edge.ppu.line() == 1 && edge.ppu.mode() == 0) && guard++ < 1000) edge.ppu.tick(1);
    CHECK_EQ(edge.ppu.line(), 1);
    CHECK_EQ(edge.ppu.pixel(0, 1), kCol2);
    CHECK_EQ(edge.ppu.pixel(159, 1), kCol2);
    CHECK_EQ(edge.ppu.window_line(), 1);
    CHECK_EQ(edge.ppu.mode3_length(), 178);  // 172 + 6-dot window penalty
}

GB_TEST(ppu_oam_corruption_and_stat_quirks) {
    // --- DMG write corruption: row is 8 bytes (4 words), one row per
    // M-cycle (4 dots). Row 0 (objects 0 and 1) is exempt. ---
    auto fill_oam = [](PpuFixture& f) {
        for (int i = 0; i < 160; ++i) f.ppu.write_oam(uint16_t(i), uint8_t(i));
    };
    PpuFixture f;
    f.lcd_off();
    fill_oam(f);
    // The first line after LCD on runs a hidden mode 2 scan (OAM accessible,
    // 454 dots on DMG); use line 1 for the regular mode-2 OAM corruption.
    f.ppu.write_reg(0x40, 0x91);
    f.ppu.tick(454);  // line 1 dot 0, visible mode 2
    f.ppu.write_oam(0x0000, 0xAA);  // row 0 write: ignored and not corrupting
    f.ppu.tick(4);  // dot 4: PPU scans row 1
    // OAM is locked in mode 2; the write corrupts row 1 instead of storing.
    f.ppu.write_oam(0x0010, 0xAA);
    f.lcd_off();  // inspect OAM with the LCD off
    const uint16_t a = uint16_t(0x10 | (0x11 << 8));  // row 1 first word
    const uint16_t b = uint16_t(0x08 | (0x09 << 8));  // row 0 first word
    const uint16_t c = uint16_t(0x04 | (0x05 << 8));  // row 0 third word
    const uint16_t expected = uint16_t(((a ^ c) & (b ^ c)) ^ c);
    CHECK_EQ(int(f.ppu.read_oam(0x0000)), 0x00);  // row 0 untouched
    CHECK_EQ(int(f.ppu.read_oam(0x0007)), 0x07);
    CHECK_EQ(int(f.ppu.read_oam(0x0008)), int(expected & 0xFF));
    CHECK_EQ(int(f.ppu.read_oam(0x0009)), int(expected >> 8));
    for (int i = 2; i < 8; ++i) CHECK_EQ(int(f.ppu.read_oam(uint16_t(0x08 + i))), i);
    CHECK_EQ(int(f.ppu.read_oam(0x0010)), 0x10);  // write value was not stored
    CHECK_EQ(int(f.ppu.read_oam(0x0011)), 0x11);

    // Mode 3 write is ignored without corrupting OAM.
    PpuFixture m3;
    m3.lcd_off();
    fill_oam(m3);
    m3.ppu.write_reg(0x40, 0x91);
    m3.ppu.tick(454 + 80 + 1);  // line 1 mode 3
    CHECK_EQ(m3.ppu.mode(), 3);
    m3.ppu.write_oam(0x0018, 0xBB);
    m3.lcd_off();
    CHECK_EQ(int(m3.ppu.read_oam(0x0018)), 0x18);

    // --- DMG read corruption uses b | (a & c). ---
    PpuFixture r;
    r.lcd_off();
    for (int i = 0; i < 160; ++i) r.ppu.write_oam(uint16_t(i), uint8_t(i));
    r.ppu.write_reg(0x40, 0x91);
    r.ppu.tick(454 + 8);  // line 1 dot 8: row 2
    CHECK_EQ(int(r.ppu.cpu_read_oam(0x0010)), 0xFF);  // read is still blocked
    r.lcd_off();
    const uint16_t ra = uint16_t(0x10 | (0x11 << 8));  // row 2 first word
    const uint16_t rb = uint16_t(0x08 | (0x09 << 8));  // row 1 first word
    const uint16_t rc = uint16_t(0x0C | (0x0D << 8));  // row 1 third word
    const uint16_t rexp = uint16_t(rb | (ra & rc));
    CHECK_EQ(int(r.ppu.read_oam(0x0000)), 0x00);
    CHECK_EQ(int(r.ppu.read_oam(0x0008)), 0x08);  // row 1 untouched
    CHECK_EQ(int(r.ppu.read_oam(0x0010)), int(rexp & 0xFF));
    CHECK_EQ(int(r.ppu.read_oam(0x0011)), int(rexp >> 8));
    for (int i = 2; i < 8; ++i) CHECK_EQ(int(r.ppu.read_oam(uint16_t(0x10 + i))), int(r.ppu.read_oam(uint16_t(0x08 + i))));

    // --- CGB and CGB DMG-compat hardware: no OAM corruption. ---
    for (int mode = 0; mode < 2; ++mode) {
        PpuFixture c(mode == 0, mode == 1);
        c.lcd_off();
        for (int i = 0; i < 160; ++i) c.ppu.write_oam(uint16_t(i), uint8_t(i));
        c.ppu.write_reg(0x40, 0x91);
        c.ppu.tick(456 + 8);  // line 1 dot 8 (CGB first line model 456 dots)
        c.ppu.write_oam(0x0010, 0xAA);
        CHECK_EQ(int(c.ppu.cpu_read_oam(0x0010)), 0xFF);
        c.lcd_off();
        for (int i = 0; i < 160; ++i) CHECK_EQ(int(c.ppu.read_oam(uint16_t(i))), i);
    }

    // --- VRAM blocked in mode 3 (reads 0xFF, writes dropped); OAM free in
    // mode 0/off and blocked in modes 2/3. ---
    PpuFixture v;
    v.lcd_off();
    v.ppu.write_vram(0x8000, 0x12);
    v.ppu.write_reg(0x40, 0x91);
    v.ppu.tick(8);  // mode 2: VRAM accessible
    CHECK_EQ(int(v.ppu.read_vram(0x8000)), 0x12);
    v.ppu.write_vram(0x8000, 0x34);
    CHECK_EQ(int(v.ppu.read_vram(0x8000)), 0x34);
    v.ppu.tick(80 - 8);  // mode 3
    CHECK_EQ(int(v.ppu.read_vram(0x8000)), 0xFF);
    v.ppu.write_vram(0x8000, 0x56);
    v.lcd_off();
    CHECK_EQ(int(v.ppu.read_vram(0x8000)), 0x34);

    // --- STAT write quirk also applies while the OAM STAT source is
    // enabled: it behaves as 0x78 for four dots, then restores the value. ---
    PpuFixture q;
    q.lcd_off();
    q.ppu.write_reg(0x40, 0x91);
    q.ppu.tick(454);  // line 1 mode 2 (the first line hides mode 2)
    q.ppu.write_reg(0x41, 0x20);  // enable OAM interrupt
    q.ppu.tick(4);
    q.irq.clear();
    CHECK_EQ(int(q.ppu.read_reg(0x41) & 0x78), 0x20);
    q.ppu.write_reg(0x41, 0x00);  // line is already high from mode 2
    CHECK(q.ppu.stat_write_pending());
    CHECK_EQ(q.irq.count, 0);  // no new edge while line stays high
    CHECK_EQ(int(q.ppu.read_reg(0x41) & 0x78), 0x78);
    q.ppu.tick(3);
    CHECK(q.ppu.stat_write_pending());
    CHECK_EQ(int(q.ppu.read_reg(0x41) & 0x78), 0x78);
    q.ppu.tick(1);
    CHECK(!q.ppu.stat_write_pending());
    CHECK_EQ(int(q.ppu.read_reg(0x41) & 0x78), 0x00);
    CHECK_EQ(q.irq.count, 0);

    // LYC write reevaluates coincidence immediately (edge only once).
    PpuFixture l;
    l.ppu.write_reg(0x45, 5);
    l.ppu.write_reg(0x41, 0x40);
    l.ppu.tick(4);
    l.ppu.write_reg(0x41, 0x40);
    l.ppu.tick(4);
    l.irq.clear();
    CHECK_EQ(int(l.ppu.read_reg(0x41) & 0x04), 0x00);
    l.ppu.write_reg(0x45, 0);  // LY=0 -> coincidence true now
    CHECK_EQ(int(l.ppu.read_reg(0x41) & 0x04), 0x04);
    CHECK_EQ(l.irq.count, 1);
    l.ppu.write_reg(0x45, 0);  // same value: no new edge
    CHECK_EQ(l.irq.count, 1);
}

GB_TEST(ppu_lcd_on_off_and_glitches) {
    // --- First frame after LCD enable stays blank; the next frame draws. ---
    PpuFixture f;
    f.lcd_off();
    f.fill_tile(0, 0x0000, 0xFF, 0x00);
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    f.ppu.write_reg(0x47, 0xE4);
    f.ppu.write_reg(0x40, 0x91);
    CHECK(f.ppu.lcd_first_frame());
    CHECK_EQ(f.ppu.mode(), 2);
    CHECK_EQ(f.ppu.line(), 0);
    f.ppu.tick(456 * 144);  // first frame enters VBlank
    CHECK(f.ppu.frame_complete());
    CHECK(!f.ppu.lcd_first_frame());
    CHECK_EQ(f.ppu.pixel(0, 0), kWhite);
    CHECK_EQ(f.ppu.pixel(159, 143), kWhite);
    f.ppu.clear_frame_complete();
    f.ppu.tick(456 * 10 + 80 + 176);  // line 0 of the second frame
    CHECK_EQ(f.ppu.mode(), 0);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(159, 0), kCol1);

    // --- DMG mid-frame LCD off: mode 0, LY 0, STAT reset, VRAM/OAM free, a
    // one-frame glitch picture (70224 dots), then white. ---
    PpuFixture d;
    d.lcd_off();
    d.fill_tile(0, 0x0000, 0xFF, 0x00);
    for (int i = 0; i < 0x400; ++i) d.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    d.ppu.write_reg(0x47, 0xE4);
    d.ppu.write_reg(0x40, 0x91);
    d.ppu.tick(456 + 80 + 20);  // line 1, mode 3, partially drawn
    CHECK_EQ(d.ppu.line(), 1);
    CHECK_EQ(d.ppu.mode(), 3);
    d.ppu.write_reg(0x40, 0x00);
    CHECK_EQ(d.ppu.line(), 0);
    CHECK_EQ(d.ppu.dot(), 0);
    CHECK_EQ(d.ppu.mode(), 0);
    CHECK_EQ(int(d.ppu.read_reg(0x41) & 0x03), 0);
    CHECK_EQ(int(d.ppu.read_reg(0x44)), 0);
    CHECK(d.ppu.lcd_off_glitch_active());
    CHECK(d.ppu.lcd_off_held());
    CHECK_EQ(d.ppu.pixel(159, 143), kWhite);  // undrawn lines blanked
    d.ppu.tick(50000);
    CHECK_EQ(d.ppu.line(), 0);  // no PPU timing while off
    CHECK_EQ(d.ppu.mode(), 0);
    CHECK(!d.ppu.frame_complete());
    CHECK(d.ppu.lcd_off_glitch_active());  // still within the one-frame window
    // VRAM and OAM are free while the LCD is off.
    d.ppu.write_vram(0x8100, 0x77);
    CHECK_EQ(int(d.ppu.read_vram(0x8100)), 0x77);
    d.ppu.write_oam(0x0003, 0x42);
    CHECK_EQ(int(d.ppu.read_oam(0x0003)), 0x42);
    d.ppu.tick(70224 - 50000);
    CHECK(!d.ppu.lcd_off_glitch_active());
    CHECK(!d.ppu.lcd_off_held());
    CHECK_EQ(d.ppu.pixel(0, 0), kWhite);
    CHECK_EQ(d.ppu.pixel(159, 143), kWhite);

    // Re-enabling: first frame blank again, DMG glitch state armed for the
    // next rendered frame.
    d.ppu.write_reg(0x40, 0x91);
    CHECK(d.ppu.lcd_first_frame());
    CHECK(d.ppu.dmg_glitch_frame());
    d.ppu.tick(456 * 144);
    CHECK(!d.ppu.lcd_first_frame());
    CHECK(d.ppu.dmg_glitch_frame());
    CHECK_EQ(d.ppu.pixel(0, 0), kWhite);
    d.ppu.clear_frame_complete();
    d.ppu.tick(456 * 10 + 80 + 176);  // second frame line 0
    CHECK_EQ(d.ppu.pixel(0, 0), kCol1);
    d.ppu.tick(200 + 80 + 176);  // line 1 of the glitch frame: blacked out
    CHECK_EQ(d.ppu.pixel(0, 1), 0xFF000000u);

    // --- CGB (and compat) have no DMG glitch flag, hold the last picture for
    // one frame while off, then blank. ---
    for (int mode = 0; mode < 2; ++mode) {
        PpuFixture c(mode == 0, mode == 1);
        c.lcd_off();
        c.fill_tile(0, 0x0000, 0xFF, 0x00);
        for (int i = 0; i < 0x400; ++i) c.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
        c.ppu.write_reg(0x47, 0xE4);
        c.ppu.write_reg(0x40, 0x91);
        c.ppu.tick(456 + 80 + 20);  // line 1 partially drawn
        c.ppu.write_reg(0x40, 0x00);
        CHECK(!c.ppu.lcd_off_glitch_active());
        CHECK(c.ppu.lcd_off_held());
        c.ppu.tick(70223);
        CHECK(c.ppu.lcd_off_held());
        c.ppu.tick(1);
        CHECK(!c.ppu.lcd_off_held());
        CHECK_EQ(c.ppu.pixel(0, 0), kWhite);
    }

    // --- LY reads 0 from dot 4 of line 153; LYC=0 coincidence is set there. ---
    PpuFixture v;
    v.ppu.write_reg(0x45, 0);
    v.ppu.write_reg(0x41, 0x40);
    v.ppu.tick(4);  // settle the STAT write quirk
    v.ppu.tick(456 * 153 - 4);
    CHECK_EQ(v.ppu.line(), 153);
    CHECK_EQ(int(v.ppu.read_reg(0x44)), 153);
    CHECK_EQ(int(v.ppu.read_reg(0x41) & 0x04), 0x00);
    v.ppu.tick(4);
    CHECK_EQ(int(v.ppu.read_reg(0x44)), 0);
    CHECK_EQ(int(v.ppu.read_reg(0x41) & 0x04), 0x04);
}
