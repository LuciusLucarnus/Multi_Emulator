#include "polycore/gb/ppu.hpp"

#include <cstring>

namespace polycore::gb {

namespace {

// Precomputed sprite pixel for the current scanline.
struct SpritePixel {
    uint8_t valid = 0;
    uint8_t index = 0xFF;  // OAM index of the winning sprite
    int x = 0;             // sprite X (may be negative)
    uint32_t color = 0;
    uint8_t priority = 0;  // OBJ attribute bit 7
};

// First pixel is drawn 12 dots after mode 3 starts (fixed startup delay).
constexpr int kPixelStartDot = PPU::kMode2End + 12;

// RGB555 approximations of the four DMG palette colors, used to seed CGB
// palette RAM for DMG compatibility mode without a boot ROM.
constexpr uint16_t kDmgCompatPalette[4] = {0x06F3, 0x06B1, 0x1986, 0x04E1};

void write_cram_word(uint8_t* cram, int entry, uint16_t color) {
    cram[entry * 2] = static_cast<uint8_t>(color & 0xFF);
    cram[entry * 2 + 1] = static_cast<uint8_t>((color >> 8) & 0x7F);
}

}  // namespace

PPU::PPU(IrqSink* irq) : irq_(irq) {
    reset(false);
}

void PPU::set_dmg_palette(uint32_t color0, uint32_t color1, uint32_t color2, uint32_t color3) {
    dmg_colors_[0] = color0 | 0xFF000000u;
    dmg_colors_[1] = color1 | 0xFF000000u;
    dmg_colors_[2] = color2 | 0xFF000000u;
    dmg_colors_[3] = color3 | 0xFF000000u;
}

void PPU::reset(bool cgb, bool compat, bool post_boot) {
    cgb_ = cgb;
    compat_ = compat && !cgb;
    if (post_boot) {
        lcdc_ = 0x91;  // post-boot: LCD on, BG on, data 0x8000, map 0x9800
        bgp_ = 0xFC;
        obp0_ = 0xFF;
        obp1_ = 0xFF;
        mode_ = 2;
    } else {
        // Power-on state before the boot ROM runs: LCD off, palettes clear.
        lcdc_ = 0x00;
        bgp_ = 0x00;
        obp0_ = 0x00;
        obp1_ = 0x00;
        mode_ = 0;
    }
    stat_ = 0;
    scy_ = 0;
    scx_ = 0;
    lyc_ = 0;
    wy_ = 0;
    wx_ = 0;
    vbk_ = 0;
    bcps_ = 0;
    ocps_ = 0;
    opri_ = 0;

    line_ = 0;
    dot_ = 0;
    stat_line_ = 0;
    window_line_ = 0;
    render_win_line_ = 0;
    frame_complete_ = 0;
    mode0_event_ = 0;

    std::memset(vram_, 0, sizeof(vram_));
    std::memset(oam_, 0, sizeof(oam_));
    // CGB boot leaves BG palette memory white (RGB555 0x7FFF).
    if (post_boot) {
        std::memset(bg_cram_, 0xFF, sizeof(bg_cram_));
        std::memset(obj_cram_, 0x00, sizeof(obj_cram_));
    } else {
        std::memset(bg_cram_, 0x00, sizeof(bg_cram_));
        std::memset(obj_cram_, 0x00, sizeof(obj_cram_));
    }
    if (compat_) init_compat_palettes();
    std::memset(framebuffer_, 0, sizeof(framebuffer_));

    update_stat_irq();
}

void PPU::init_compat_palettes() {
    // Seed BG palette 0 and OBJ palettes 0/1 with readable DMG-like colors so a
    // DMG cartridge looks right on CGB hardware even without a boot ROM; a CGB
    // boot ROM can overwrite them freely.
    for (int i = 0; i < 4; ++i) {
        write_cram_word(bg_cram_, i, kDmgCompatPalette[i]);
        write_cram_word(obj_cram_, i, kDmgCompatPalette[i]);
        write_cram_word(obj_cram_, 8 + i, kDmgCompatPalette[i]);
    }
}

bool PPU::owns_register(uint8_t reg) const {
    if (reg >= 0x40 && reg <= 0x45) return true;
    if (reg >= 0x47 && reg <= 0x4B) return true;
    if (reg == 0x4F) return true;  // VBK
    if (reg >= 0x68 && reg <= 0x6C) return true;
    return false;
}

uint8_t PPU::read_reg(uint8_t reg) {
    switch (reg) {
        case 0x40:
            return lcdc_;
        case 0x41: {
            const uint8_t mode_bits = lcd_enabled() ? uint8_t(mode_ & 0x03) : uint8_t(0);
            const uint8_t coincide = (line_ == lyc_) ? 0x04 : 0x00;
            return uint8_t(0x80 | (stat_ & 0x78) | coincide | mode_bits);
        }
        case 0x42:
            return scy_;
        case 0x43:
            return scx_;
        case 0x44:
            return lcd_enabled() ? line_ : 0;
        case 0x45:
            return lyc_;
        case 0x47:
            return bgp_;
        case 0x48:
            return obp0_;
        case 0x49:
            return obp1_;
        case 0x4A:
            return wy_;
        case 0x4B:
            return wx_;
        case 0x4F:
            return cgb_ ? uint8_t(0xFE | (vbk_ & 1)) : 0xFF;
        case 0x68:
            return (cgb_ || compat_) ? uint8_t(0x40 | bcps_) : 0xFF;
        case 0x69:
            if (!(cgb_ || compat_)) return 0xFF;
            if (lcd_enabled() && mode_ == 3) return 0xFF;
            return bg_cram_[bcps_ & 0x3F];
        case 0x6A:
            return (cgb_ || compat_) ? uint8_t(0x40 | ocps_) : 0xFF;
        case 0x6B:
            if (!(cgb_ || compat_)) return 0xFF;
            if (lcd_enabled() && mode_ == 3) return 0xFF;
            return obj_cram_[ocps_ & 0x3F];
        case 0x6C:
            return cgb_ ? opri_ : 0xFF;
        default:
            return 0xFF;
    }
}

void PPU::write_reg(uint8_t reg, uint8_t value) {
    bool affects_pixels = false;
    switch (reg) {
        case 0x40: {
            const bool was_on = lcd_enabled();
            lcdc_ = value;
            const bool now_on = lcd_enabled();
            if (!was_on && now_on) start_lcd();
            else if (was_on && !now_on) stop_lcd();
            affects_pixels = true;
            break;
        }
        case 0x41:
            stat_ = uint8_t(value & 0x78);
            update_stat_irq();
            break;
        case 0x42:
            scy_ = value;
            affects_pixels = true;
            break;
        case 0x43:
            scx_ = value;
            affects_pixels = true;
            break;
        case 0x44:
            // Writing LY resets the internal line counter.
            if (lcd_enabled()) {
                line_ = 0;
                dot_ = 0;
                mode_ = 2;
                update_stat_irq();
            }
            break;
        case 0x45:
            lyc_ = value;
            update_stat_irq();
            break;
        case 0x47:
            bgp_ = value;
            affects_pixels = true;
            break;
        case 0x48:
            obp0_ = value;
            affects_pixels = true;
            break;
        case 0x49:
            obp1_ = value;
            affects_pixels = true;
            break;
        case 0x4A:
            wy_ = value;
            affects_pixels = true;
            break;
        case 0x4B:
            wx_ = value;
            affects_pixels = true;
            break;
        case 0x4F:
            if (cgb_) vbk_ = uint8_t(value & 1);
            break;
        case 0x68:
            if (cgb_ || compat_) bcps_ = uint8_t(value & 0xBF);
            break;
        case 0x69: {
            const bool blocked = lcd_enabled() && mode_ == 3;
            if (!blocked && (cgb_ || compat_)) bg_cram_[bcps_ & 0x3F] = value;
            // Auto-increment happens after every write, even if the write was
            // blocked; it is only active on CGB hardware.
            if ((cgb_ || compat_) && (bcps_ & 0x80)) {
                bcps_ = uint8_t((bcps_ & 0x80) | ((bcps_ + 1) & 0x3F));
            }
            affects_pixels = true;
            break;
        }
        case 0x6A:
            if (cgb_ || compat_) ocps_ = uint8_t(value & 0xBF);
            break;
        case 0x6B: {
            const bool blocked = lcd_enabled() && mode_ == 3;
            if (!blocked && (cgb_ || compat_)) obj_cram_[ocps_ & 0x3F] = value;
            if ((cgb_ || compat_) && (ocps_ & 0x80)) {
                ocps_ = uint8_t((ocps_ & 0x80) | ((ocps_ + 1) & 0x3F));
            }
            affects_pixels = true;
            break;
        }
        case 0x6C:
            if (cgb_) opri_ = uint8_t(value & 1);
            break;
        default:
            break;
    }
    if (affects_pixels) maybe_rerender_midline();
}

uint8_t PPU::read_vram_bank(uint8_t bank, uint16_t offset) const {
    return vram_[bank & 1][offset & 0x1FFF];
}

void PPU::write_vram_bank(uint8_t bank, uint16_t offset, uint8_t value) {
    vram_[bank & 1][offset & 0x1FFF] = value;
}

uint8_t PPU::read_vram(uint16_t addr) {
    if (lcd_enabled() && mode_ == 3) return 0xFF;
    const uint8_t bank = cgb_ ? uint8_t(vbk_ & 1) : 0;
    return vram_[bank][addr & 0x1FFF];
}

void PPU::write_vram(uint16_t addr, uint8_t value) {
    if (lcd_enabled() && mode_ == 3) return;
    const uint8_t bank = cgb_ ? uint8_t(vbk_ & 1) : 0;
    vram_[bank][addr & 0x1FFF] = value;
}

uint8_t PPU::read_oam(uint16_t addr) {
    const uint16_t offset = uint16_t(addr & 0xFF);
    if (offset >= 0xA0) return 0x00;
    if (lcd_enabled() && (mode_ == 2 || mode_ == 3)) return 0xFF;
    return oam_[offset];
}

void PPU::write_oam(uint16_t addr, uint8_t value) {
    const uint16_t offset = uint16_t(addr & 0xFF);
    if (offset >= 0xA0) return;
    if (lcd_enabled() && (mode_ == 2 || mode_ == 3)) return;
    oam_[offset] = value;
}

void PPU::dma_write_oam(uint16_t addr, uint8_t value) {
    const uint16_t offset = uint16_t(addr & 0xFF);
    if (offset < 0xA0) oam_[offset] = value;
}

void PPU::start_lcd() {
    line_ = 0;
    dot_ = 0;
    window_line_ = 0;
    render_win_line_ = 0;
    mode_ = 2;
    update_stat_irq();
}

void PPU::stop_lcd() {
    line_ = 0;
    dot_ = 0;
    window_line_ = 0;
    render_win_line_ = 0;
    mode_ = 0;
    stat_line_ = 0;
    mode0_event_ = 0;
}

bool PPU::stat_irq_line() const {
    if (!lcd_enabled()) return false;
    if (mode_ == 0 && (stat_ & 0x08)) return true;   // HBlank
    if (mode_ == 1 && (stat_ & 0x10)) return true;   // VBlank
    if (mode_ == 2 && (stat_ & 0x20)) return true;   // OAM scan
    if ((stat_ & 0x40) && line_ == lyc_) return true;  // LYC=LY
    return false;
}

void PPU::update_stat_irq() {
    const bool now = stat_irq_line();
    if (now && !stat_line_) {
        if (irq_) irq_->request_irq(kIrqStat);
    }
    stat_line_ = now ? 1 : 0;
}

void PPU::set_mode(uint8_t mode) {
    mode_ = mode;
    update_stat_irq();
}

void PPU::advance_line() {
    if (line_ == kHeight - 1) {
        // Line 143 finished: enter VBlank.
        line_ = kHeight;
        window_line_ = 0;
        render_win_line_ = 0;
        set_mode(1);
        frame_complete_ = 1;
        if (irq_) irq_->request_irq(kIrqVBlank);
    } else if (line_ < kHeight) {
        ++line_;
        set_mode(2);
    } else {
        ++line_;
        if (line_ > 153) {
            line_ = 0;
            set_mode(2);
        }
        // Lines 144..153 stay in mode 1.
    }
}

void PPU::tick(int dots) {
    if (!lcd_enabled() || dots <= 0) return;
    // Fast path: advance within the current mode when no boundary (mode 2/3/
    // HBlank edge or end of scanline) is reached. Most calls from the CPU hit
    // this path, so the general dot-by-mode loop below runs rarely.
    const int next_dot = int(dot_) + dots;
    if (line_ < kHeight) {
        if (dot_ < kMode2End) {
            if (next_dot < kMode2End) {
                dot_ = int16_t(next_dot);
                return;
            }
        } else if (dot_ < kMode3End) {
            if (next_dot < kMode3End) {
                dot_ = int16_t(next_dot);
                return;
            }
        } else if (next_dot < kCyclesPerLine) {
            dot_ = int16_t(next_dot);
            return;
        }
    } else if (next_dot < kCyclesPerLine) {
        dot_ = int16_t(next_dot);
        return;
    }
    int remaining = dots;
    while (remaining > 0) {
        int limit;
        if (line_ >= kHeight) {
            limit = kCyclesPerLine;
        } else if (dot_ < kMode2End) {
            limit = kMode2End;
        } else if (dot_ < kMode3End) {
            limit = kMode3End;
        } else {
            limit = kCyclesPerLine;
        }
        int step = limit - dot_;
        if (step > remaining) step = remaining;
        if (step <= 0) step = remaining;  // safety, should not happen
        dot_ = int16_t(dot_ + step);
        remaining -= step;

        if (dot_ >= kCyclesPerLine) {
            dot_ = int16_t(dot_ - kCyclesPerLine);
            advance_line();
        } else if (dot_ == kMode2End && line_ < kHeight) {
            set_mode(3);
            render_range(0, kWidth, true);
        } else if (dot_ == kMode3End && line_ < kHeight) {
            set_mode(0);
            mode0_event_ = 1;
        }
    }
}

uint32_t PPU::dmg_color(uint8_t index) const {
    return dmg_colors_[index & 3];
}

uint32_t PPU::rgb555_to_rgb(uint16_t color) {
    const uint32_t r = color & 0x1F;
    const uint32_t g = (color >> 5) & 0x1F;
    const uint32_t b = (color >> 10) & 0x1F;
    const uint32_t r8 = (r << 3) | (r >> 2);
    const uint32_t g8 = (g << 3) | (g >> 2);
    const uint32_t b8 = (b << 3) | (b >> 2);
    return 0xFF000000u | (r8 << 16) | (g8 << 8) | b8;
}

uint32_t PPU::cram_color(const uint8_t* cram, uint8_t palette, uint8_t index) const {
    const int off = int(palette) * 8 + int(index) * 2;
    const uint16_t color = uint16_t(cram[off] | (cram[off + 1] << 8)) & 0x7FFF;
    return rgb555_to_rgb(color);
}

void PPU::maybe_rerender_midline() {
    if (!lcd_enabled() || line_ >= kHeight || mode_ != 3) return;
    int x = int(dot_) - kPixelStartDot;
    if (x >= kWidth) return;
    if (x < 0) x = 0;
    render_range(x, kWidth, false);
}

void PPU::render_range(int x0, int x1, bool increment_window) {
    if (line_ >= kHeight) return;
    const int y = line_;
    uint32_t* out = &framebuffer_[y * kWidth];

    const bool lcdc0 = (lcdc_ & 0x01) != 0;
    const bool window_enable = (lcdc_ & 0x20) != 0;
    const bool tile_data_8000 = (lcdc_ & 0x10) != 0;
    const uint16_t bg_map_base = (lcdc_ & 0x08) ? 0x1C00 : 0x1800;
    const uint16_t win_map_base = (lcdc_ & 0x40) ? 0x1C00 : 0x1800;
    const uint8_t win_line = increment_window ? window_line_ : render_win_line_;

    uint8_t bg_index[kWidth] = {};
    uint8_t bg_prio[kWidth] = {};
    uint32_t bg_color[kWidth] = {};

    const bool bg_draw = cgb_ ? true : lcdc0;
    const bool window_active = window_enable && (y >= wy_);
    bool window_rendered = false;

    for (int x = 0; x < kWidth; ++x) {
        if (!bg_draw) {
            // DMG with LCDC.0 = 0: BG/window blank white; sprites are always on top.
            bg_index[x] = 0;
            bg_prio[x] = 0;
            bg_color[x] = 0xFFFFFFFF;
            continue;
        }
        bool is_window = false;
        int map_x = 0;
        int map_y = 0;
        if (window_active && (x + 7) >= wx_) {
            is_window = true;
            window_rendered = true;
            map_x = x + 7 - wx_;
            map_y = win_line;
        } else {
            map_x = (x + scx_) & 0xFF;
            map_y = (y + scy_) & 0xFF;
        }
        const int tile_x = map_x & 7;
        const uint16_t map_base = is_window ? win_map_base : bg_map_base;
        const uint16_t map_addr =
            uint16_t(map_base + ((map_y >> 3) & 31) * 32 + ((map_x >> 3) & 31));
        const uint8_t tile_index = vram_[0][map_addr];
        // CGB attribute map only in full CGB mode; DMG compatibility ignores it.
        const uint8_t attr = cgb_ ? vram_[1][map_addr] : 0;
        const uint8_t bank = cgb_ ? uint8_t((attr >> 3) & 1) : 0;
        const uint8_t palette = cgb_ ? uint8_t(attr & 7) : 0;
        const bool hflip = cgb_ && (attr & 0x20);
        const bool vflip = cgb_ && (attr & 0x40);
        int row = map_y & 7;
        if (vflip) row = 7 - row;
        const uint16_t data_addr = tile_data_8000
                                       ? uint16_t(uint16_t(tile_index) * 16)
                                       : uint16_t(0x1000 + int16_t(int8_t(tile_index)) * 16);
        const uint16_t row_addr = uint16_t(data_addr + row * 2);
        const uint8_t lo = vram_[bank][row_addr];
        const uint8_t hi = vram_[bank][row_addr + 1];
        const int bit = hflip ? tile_x : 7 - tile_x;
        const uint8_t ci = uint8_t((((hi >> bit) & 1) << 1) | ((lo >> bit) & 1));
        bg_index[x] = ci;
        if (cgb_) {
            bg_prio[x] = (attr & 0x80) ? 1 : 0;
            bg_color[x] = cram_color(bg_cram_, palette, ci);
        } else if (compat_) {
            // DMG compatibility on CGB hardware: BGP indexes CGB palette 0.
            const uint8_t shade = uint8_t((bgp_ >> (ci * 2)) & 3);
            bg_color[x] = cram_color(bg_cram_, 0, shade);
        } else {
            bg_color[x] = dmg_color(uint8_t((bgp_ >> (ci * 2)) & 3));
        }
    }

    if (increment_window) {
        render_win_line_ = win_line;
        if (window_rendered) window_line_ = uint8_t(window_line_ + 1);
    }

    for (int x = x0; x < x1; ++x) out[x] = bg_color[x];

    // ---- Sprites ----
    if ((lcdc_ & 0x02) == 0) return;

    const int sprite_height = (lcdc_ & 0x04) ? 16 : 8;
    int selected[10];
    int selected_count = 0;
    for (int i = 0; i < 40 && selected_count < 10; ++i) {
        const int top = int(oam_[i * 4]) - 16;
        if (y >= top && y < top + sprite_height) {
            selected[selected_count++] = i;
        }
    }
    if (selected_count == 0) return;

    SpritePixel sprites[kWidth];
    for (int s = 0; s < selected_count; ++s) {
        const int i = selected[s];
        const int sy = int(oam_[i * 4]) - 16;
        const int sx = int(oam_[i * 4 + 1]) - 8;
        const uint8_t tile = oam_[i * 4 + 2];
        const uint8_t attr = oam_[i * 4 + 3];
        int row = y - sy;
        if (attr & 0x40) row = sprite_height - 1 - row;
        uint8_t tile_index = tile;
        if (sprite_height == 16) {
            tile_index = uint8_t((tile & 0xFE) | (row >= 8 ? 1 : 0));
        }
        row &= 7;
        const uint8_t bank = cgb_ ? uint8_t((attr >> 3) & 1) : 0;
        const uint16_t row_addr = uint16_t(uint16_t(tile_index) * 16 + row * 2);
        const uint8_t lo = vram_[bank][row_addr];
        const uint8_t hi = vram_[bank][row_addr + 1];
        const bool hflip = (attr & 0x20) != 0;
        const bool priority = (attr & 0x80) != 0;
        const uint8_t palette = cgb_ ? uint8_t(attr & 7) : uint8_t((attr >> 4) & 1);
        const uint8_t obp = palette ? obp1_ : obp0_;

        for (int px = 0; px < 8; ++px) {
            const int x = sx + px;
            if (x < 0 || x >= kWidth) continue;
            const int bit = hflip ? px : 7 - px;
            const uint8_t ci = uint8_t((((hi >> bit) & 1) << 1) | ((lo >> bit) & 1));
            if (ci == 0) continue;  // transparent

            // OBJ-vs-OBJ priority:
            //  CGB: earlier OAM entry wins (we iterate in OAM order).
            //  DMG: smaller X wins; ties go to the earlier OAM entry.
            SpritePixel& slot = sprites[x];
            if (slot.valid) {
                if (cgb_) continue;
                if (!(sx < slot.x)) continue;
            }
            slot.valid = 1;
            slot.index = uint8_t(i);
            slot.x = sx;
            slot.priority = priority ? 1 : 0;
            if (cgb_) {
                slot.color = cram_color(obj_cram_, palette, ci);
            } else if (compat_) {
                // DMG compatibility: OBP0/OBP1 index CGB OBJ palettes 0/1.
                const uint8_t shade = uint8_t((obp >> (ci * 2)) & 3);
                slot.color = cram_color(obj_cram_, palette, shade);
            } else {
                slot.color = dmg_color(uint8_t((obp >> (ci * 2)) & 3));
            }
        }
    }

    for (int x = x0; x < x1; ++x) {
        const SpritePixel& sp = sprites[x];
        if (!sp.valid) continue;
        bool obj_on_top;
        if (cgb_) {
            if (bg_index[x] == 0) {
                obj_on_top = true;
            } else if (!lcdc0) {
                obj_on_top = true;  // LCDC.0 = 0: OBJ always above BG on CGB
            } else {
                obj_on_top = (sp.priority == 0 && bg_prio[x] == 0);
            }
        } else {
            if (bg_index[x] == 0) {
                obj_on_top = true;
            } else {
                obj_on_top = (sp.priority == 0);
            }
        }
        if (obj_on_top) out[x] = sp.color;
    }
}

void PPU::serialize(StateIO& s) {
    s.boolean(cgb_);
    s.boolean(compat_);
    s.value(lcdc_);
    s.value(stat_);
    s.value(scy_);
    s.value(scx_);
    s.value(lyc_);
    s.value(bgp_);
    s.value(obp0_);
    s.value(obp1_);
    s.value(wy_);
    s.value(wx_);
    s.value(vbk_);
    s.value(bcps_);
    s.value(ocps_);
    s.value(opri_);

    s.value(line_);
    s.value(dot_);
    s.value(mode_);
    s.value(stat_line_);
    s.value(window_line_);
    s.value(render_win_line_);
    s.value(frame_complete_);
    s.value(mode0_event_);

    s.raw(vram_, sizeof(vram_));
    s.raw(oam_, sizeof(oam_));
    s.raw(bg_cram_, sizeof(bg_cram_));
    s.raw(obj_cram_, sizeof(obj_cram_));
    s.raw(framebuffer_, sizeof(framebuffer_));
    s.raw(dmg_colors_, sizeof(dmg_colors_));
}

}  // namespace polycore::gb
