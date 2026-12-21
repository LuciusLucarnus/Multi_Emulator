#pragma once

#include <cstdint>

#include "polycore/gb/gb_bus.hpp"
#include "polycore/gb/state.hpp"

namespace polycore::gb {

// Game Boy PPU (DMG and CGB):
//  - background, window, sprites (8x8 / 8x16, flips, priority)
//  - DMG palettes (BGP/OBP0/OBP1) and CGB palette RAM (BCPS/BCPD, OCPS/OCPD)
//  - CGB VRAM banking (VBK), BG/OBJ attribute maps, CGB priority rules
//  - PPU modes 0-3, LY/LYC coincidence, STAT interrupt (edge triggered)
//  - VRAM / OAM / palette access restrictions during modes 2 and 3
//
// Framebuffer: 160x144 pixels, one uint32_t per pixel in 0xAARRGGBB format.
// The scanline renderer runs when mode 3 starts and is re-run for the pixels
// not yet drawn when a pixel-affecting register is written during mode 3
// (approximate mid-scanline effects: fixed 12-dot startup, 172-dot mode 3).
// In DMG compatibility mode on CGB hardware (compat = true), BGP/OBP0/OBP1
// index into the CGB palette RAM (BG palette 0, OBJ palettes 0/1).
class PPU {
public:
    static constexpr int kWidth = 160;
    static constexpr int kHeight = 144;
    static constexpr int kCyclesPerLine = 456;
    static constexpr int kMode2End = 80;   // OAM scan -> drawing
    static constexpr int kMode3End = 252;  // drawing -> HBlank

    explicit PPU(IrqSink* irq = nullptr);

    void set_irq_sink(IrqSink* irq) { irq_ = irq; }

    // cgb selects full CGB behaviour, compat selects DMG compatibility mode on
    // CGB hardware (CGB palette RAM used through BGP/OBP, attributes ignored).
    // post_boot = false starts from the power-on state (LCD off) for boot ROMs.
    // Call reset() after changing the mode.
    void reset(bool cgb, bool compat = false, bool post_boot = true);
    bool cgb() const { return cgb_; }
    bool compat() const { return compat_; }
    // DMG palette: 4 colors in 0x00RRGGBB format (index 0..3).
    void set_dmg_palette(uint32_t color0, uint32_t color1, uint32_t color2, uint32_t color3);

    // Advance the PPU by `dots` base-clock dots (4.194304 MHz).
    void tick(int dots);

    // Register access; `reg` is the offset from 0xFF00:
    // 0x40-0x45, 0x47-0x4B, 0x4F (VBK), 0x68-0x6C (CGB palette / OPRI).
    bool owns_register(uint8_t reg) const;
    uint8_t read_reg(uint8_t reg);
    void write_reg(uint8_t reg, uint8_t value);

    uint8_t read_vram(uint16_t addr);
    void write_vram(uint16_t addr, uint8_t value);
    uint8_t read_vram_bank(uint8_t bank, uint16_t offset) const;
    void write_vram_bank(uint8_t bank, uint16_t offset, uint8_t value);

    uint8_t read_oam(uint16_t addr);
    void write_oam(uint16_t addr, uint8_t value);
    void dma_write_oam(uint16_t addr, uint8_t value);  // bypasses mode restrictions

    bool lcd_enabled() const { return (lcdc_ & 0x80) != 0; }
    uint8_t mode() const { return mode_; }
    int line() const { return line_; }
    int dot() const { return dot_; }
    uint8_t window_line() const { return window_line_; }
    uint8_t lcdc() const { return lcdc_; }

    const uint32_t* framebuffer() const { return framebuffer_; }
    uint32_t pixel(int x, int y) const { return framebuffer_[y * kWidth + x]; }

    bool frame_complete() const { return frame_complete_ != 0; }
    void clear_frame_complete() { frame_complete_ = 0; }

    // True once after mode 0 (HBlank) was entered; used to drive HDMA.
    bool take_mode0_event() {
        const bool v = mode0_event_ != 0;
        mode0_event_ = 0;
        return v;
    }
    bool in_mode0_now() const { return lcd_enabled() && line_ < kHeight && mode_ == 0; }

    uint8_t vram_bank() const { return vbk_; }

    void serialize(StateIO& s);

private:
    IrqSink* irq_;
    bool cgb_ = false;
    bool compat_ = false;

    // Registers
    uint8_t lcdc_ = 0;
    uint8_t stat_ = 0;  // interrupt enable bits 3-6 only
    uint8_t scy_ = 0;
    uint8_t scx_ = 0;
    uint8_t lyc_ = 0;
    uint8_t bgp_ = 0xFC;
    uint8_t obp0_ = 0xFF;
    uint8_t obp1_ = 0xFF;
    uint8_t wy_ = 0;
    uint8_t wx_ = 0;
    uint8_t vbk_ = 0;
    uint8_t bcps_ = 0;  // bit 7 auto-increment, bits 0-5 index
    uint8_t ocps_ = 0;
    uint8_t opri_ = 0;

    // Timing state
    uint8_t line_ = 0;
    int16_t dot_ = 0;
    uint8_t mode_ = 0;
    uint8_t stat_line_ = 0;
    uint8_t window_line_ = 0;
    uint8_t render_win_line_ = 0;  // window line used for the current scanline
    uint8_t frame_complete_ = 0;
    uint8_t mode0_event_ = 0;

    // Memories
    uint8_t vram_[2][0x2000] = {};
    uint8_t oam_[0xA0] = {};
    uint8_t bg_cram_[64] = {};
    uint8_t obj_cram_[64] = {};
    uint32_t framebuffer_[kWidth * kHeight] = {};
    uint32_t dmg_colors_[4] = {0xFF9BBC0F, 0xFF8BAC0F, 0xFF306230, 0xFF0F380F};

    void start_lcd();
    void stop_lcd();
    void advance_line();
    void set_mode(uint8_t mode);
    bool stat_irq_line() const;
    void update_stat_irq();
    void render_range(int x0, int x1, bool increment_window);
    void maybe_rerender_midline();
    void init_compat_palettes();
    uint32_t cram_color(const uint8_t* cram, uint8_t palette, uint8_t index) const;
    uint32_t dmg_color(uint8_t index) const;
    static uint32_t rgb555_to_rgb(uint16_t color);
};

}  // namespace polycore::gb
