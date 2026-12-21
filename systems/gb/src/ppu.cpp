#include "polycore/gb/ppu.hpp"

#include <algorithm>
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
    scan_count_ = 0;
    scan_index_ = 0;
    line_count_ = 0;
    fetch_count_ = 0;
    fetch_pos_ = 0;
    sprite_fetch_count_ = 0;
    last_sprite_fetch_oam_ = 0xFF;
    bg_fetcher_step_ = 0;
    bg_fetcher_phase_ = 0;
    window_started_ = 0;
    window_line_counted_ = 0;
    pixel_x_ = 0;
    first_pixel_dot_ = int16_t(kMode2End + 12);
    stall_dots_ = 0;
    mode3_length_ = 172;
    stat_write_value_ = 0;
    stat_write_ticks_ = 0;
    std::memset(scan_sprites_, 0, sizeof(scan_sprites_));
    std::memset(line_oam_, 0, sizeof(line_oam_));
    std::memset(line_oam_index_, 0, sizeof(line_oam_index_));
    std::memset(fetch_order_, 0, sizeof(fetch_order_));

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
    switch (reg) {
        case 0x40: {
            const bool was_on = lcd_enabled();
            lcdc_ = value;
            const bool now_on = lcd_enabled();
            if (!was_on && now_on) start_lcd();
            else if (was_on && !now_on) stop_lcd();
            break;
        }
        case 0x41: {
            // Finish a pending spurious-write cycle first.
            if (stat_write_ticks_ != 0) {
                stat_write_ticks_ = 0;
                stat_ = stat_write_value_;
            }
            const uint8_t new_val = uint8_t(value & 0x78);
            // DMG (monochrome hardware): writing STAT during OAM scan,
            // HBlank, VBlank or LY=LYC behaves as if $FF was written for
            // one M-cycle (all sources enabled), then the real value.
            // CGB hardware in DMG compatibility mode lacks this quirk.
            const bool dmg_hardware = !cgb_ && !compat_;
            const bool quirk = dmg_hardware && lcd_enabled() &&
                               (mode_ == 2 || mode_ == 0 || mode_ == 1 || line_ == lyc_);
            if (quirk && new_val != 0x78) {
                stat_ = 0x78;
                stat_write_value_ = new_val;
                stat_write_ticks_ = 4;
                update_stat_irq();
            } else {
                stat_ = new_val;
                update_stat_irq();
            }
            break;
        }
        case 0x42:
            scy_ = value;
            break;
        case 0x43:
            scx_ = value;
            break;
        case 0x44:
            // Writing LY resets the internal line counter and returns to mode 2.
            if (lcd_enabled()) {
                line_ = 0;
                dot_ = 0;
                window_line_ = 0;
                render_win_line_ = 0;
                reset_oam_scan();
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
            break;
        case 0x48:
            obp0_ = value;
            break;
        case 0x49:
            obp1_ = value;
            break;
        case 0x4A:
            wy_ = value;
            break;
        case 0x4B:
            wx_ = value;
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
            break;
        }
        case 0x6C:
            if (cgb_) opri_ = uint8_t(value & 1);
            break;
        default:
            break;
    }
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

void PPU::reset_oam_scan() {
    scan_count_ = 0;
    scan_index_ = 0;
    line_count_ = 0;
    fetch_count_ = 0;
    fetch_pos_ = 0;
    sprite_fetch_count_ = 0;
    last_sprite_fetch_oam_ = 0xFF;
    bg_fetcher_step_ = 0;
    bg_fetcher_phase_ = 0;
    window_started_ = 0;
    window_line_counted_ = 0;
    pixel_x_ = 0;
    first_pixel_dot_ = int16_t(kMode2End + 12);
    stall_dots_ = 0;
    mode3_length_ = 172;
}

void PPU::start_lcd() {
    line_ = 0;
    dot_ = 0;
    window_line_ = 0;
    render_win_line_ = 0;
    reset_oam_scan();
    mode_ = 2;
    update_stat_irq();
}

void PPU::stop_lcd() {
    line_ = 0;
    dot_ = 0;
    window_line_ = 0;
    render_win_line_ = 0;
    reset_oam_scan();
    mode_ = 0;
    stat_line_ = 0;
    mode0_event_ = 0;
    stat_write_ticks_ = 0;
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

void PPU::advance_stat_write(int dots) {
    if (stat_write_ticks_ == 0 || dots <= 0) return;
    if (dots >= stat_write_ticks_) {
        stat_write_ticks_ = 0;
        stat_ = stat_write_value_;
        update_stat_irq();
    } else {
        stat_write_ticks_ = uint8_t(stat_write_ticks_ - dots);
    }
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
        reset_oam_scan();
        set_mode(1);
        frame_complete_ = 1;
        if (irq_) irq_->request_irq(kIrqVBlank);
    } else if (line_ < kHeight) {
        ++line_;
        reset_oam_scan();
        set_mode(2);
    } else {
        ++line_;
        if (line_ > 153) {
            line_ = 0;
            reset_oam_scan();
            set_mode(2);
        }
        // Lines 144..153 stay in mode 1.
    }
}

void PPU::scan_oam_to(int target_dot) {
    while (scan_index_ < 40 && int(scan_index_) * 2 + 2 <= target_dot) {
        const int i = scan_index_++;
        if (scan_count_ >= 10) continue;
        const int top = int(oam_[i * 4]) - 16;
        const int h = (lcdc_ & 0x04) ? 16 : 8;
        if (line_ >= top && line_ < top + h) {
            scan_sprites_[scan_count_++] = uint8_t(i);
        }
    }
}

void PPU::begin_mode3() {
    scan_oam_to(kMode2End);
    line_count_ = scan_count_;
    for (int s = 0; s < int(line_count_); ++s) {
        const int idx = scan_sprites_[s];
        line_oam_index_[s] = uint8_t(idx);
        for (int b = 0; b < 4; ++b) line_oam_[s][b] = oam_[idx * 4 + b];
    }
    // Fetch order: sorted by X coordinate, ties by earlier OAM entry.
    // Sprites completely off the right edge (X >= 168 -> screen x >= 160)
    // are still in secondary OAM but do not cause a fetch stall.
    fetch_count_ = 0;
    for (int s = 0; s < int(line_count_); ++s) {
        const int sx = int(line_oam_[s][1]) - 8;
        if (sx >= kWidth) continue;
        int pos = fetch_count_++;
        while (pos > 0) {
            const int prev = fetch_order_[pos - 1];
            const int psx = int(line_oam_[prev][1]) - 8;
            if (psx < sx || (psx == sx && line_oam_index_[prev] <= line_oam_index_[s])) break;
            fetch_order_[pos] = uint8_t(prev);
            --pos;
        }
        fetch_order_[pos] = uint8_t(s);
    }
    fetch_pos_ = 0;
    sprite_fetch_count_ = 0;
    last_sprite_fetch_oam_ = 0xFF;
    window_started_ = 0;
    window_line_counted_ = 0;
    render_win_line_ = window_line_;
    pixel_x_ = 0;
    stall_dots_ = 0;
    bg_fetcher_step_ = 0;
    bg_fetcher_phase_ = 0;
    first_pixel_dot_ = int16_t(kMode2End + 12 + (scx_ & 7));
    mode3_length_ = int16_t(160 + 12 + (scx_ & 7));
    set_mode(3);
}

void PPU::step_mode3_dot() {
    ++dot_;
    // Background fetcher: every fetch step lasts two dots. Steps cycle through
    // Get Tile -> Get Data Low -> Get Data High -> Sleep/Push.
    bg_fetcher_phase_ ^= 1;
    if (bg_fetcher_phase_ == 0) bg_fetcher_step_ = uint8_t((bg_fetcher_step_ + 1) & 3);

    if (stall_dots_ > 0) {
        --stall_dots_;
        if (stall_dots_ > 0) return;
        // Stall finishes on this dot: fall through and emit/check again.
    }
    if (pixel_x_ >= kWidth) {
        mode3_length_ = int16_t(dot_ - kMode2End);
        set_mode(0);
        mode0_event_ = 1;
        return;
    }
    const int target = int(first_pixel_dot_) + int(pixel_x_);
    if (int(dot_) <= target) return;

    // Window start: once per scanline, costs a 6-dot fetch penalty.
    if (!window_started_ && (lcdc_ & 0x20) != 0 && line_ >= int(wy_) &&
        (int(pixel_x_) + 7) >= int(wx_)) {
        window_started_ = 1;
        if (!window_line_counted_) {
            window_line_counted_ = 1;
            window_line_ = uint8_t(window_line_ + 1);
        }
        stall_dots_ = 6;
        return;
    }

    // Sprite fetches: sorted by X, 6-dot penalty each (up to 10 per line).
    if ((lcdc_ & 0x02) != 0) {
        while (fetch_pos_ < fetch_count_) {
            const int s = fetch_order_[fetch_pos_];
            const int sx = int(line_oam_[s][1]) - 8;
            if (sx > int(pixel_x_)) break;
            last_sprite_fetch_oam_ = line_oam_index_[s];
            ++sprite_fetch_count_;
            ++fetch_pos_;
            stall_dots_ = 6;
            return;
        }
    }

    framebuffer_[size_t(line_) * kWidth + pixel_x_] = render_pixel(pixel_x_);
    ++pixel_x_;
    if (pixel_x_ >= kWidth) {
        mode3_length_ = int16_t(dot_ - kMode2End);
        set_mode(0);
        mode0_event_ = 1;
    }
}

void PPU::tick(int dots) {
    if (!lcd_enabled() || dots <= 0) return;
    int remaining = dots;
    while (remaining > 0) {
        if (line_ >= kHeight) {
            // VBlank lines 144..153: mode 1, fixed 456 dots each.
            int step = kCyclesPerLine - int(dot_);
            if (step > remaining) step = remaining;
            if (step <= 0) step = remaining;
            dot_ = int16_t(dot_ + step);
            remaining -= step;
            advance_stat_write(step);
            if (dot_ >= kCyclesPerLine) {
                dot_ = int16_t(dot_ - kCyclesPerLine);
                advance_line();
            }
            continue;
        }
        if (dot_ < kMode2End) {
            // Mode 2: OAM scan, 2 dots per OAM entry, 80 dots total.
            int step = kMode2End - int(dot_);
            if (step > remaining) step = remaining;
            const int target = int(dot_) + step;
            dot_ = int16_t(target);
            remaining -= step;
            scan_oam_to(target);
            advance_stat_write(step);
            if (dot_ >= kMode2End) begin_mode3();
            continue;
        }
        if (mode_ == 3) {
            step_mode3_dot();
            --remaining;
            advance_stat_write(1);
            continue;
        }
        // HBlank: rest of the scanline after variable-length mode 3.
        int step = kCyclesPerLine - int(dot_);
        if (step > remaining) step = remaining;
        if (step <= 0) step = remaining;
        dot_ = int16_t(dot_ + step);
        remaining -= step;
        advance_stat_write(step);
        if (dot_ >= kCyclesPerLine) {
            dot_ = int16_t(dot_ - kCyclesPerLine);
            advance_line();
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

uint32_t PPU::render_pixel(int x) const {
    const int y = line_;
    const bool lcdc0 = (lcdc_ & 0x01) != 0;
    const bool window_enable = (lcdc_ & 0x20) != 0;
    const bool tile_data_8000 = (lcdc_ & 0x10) != 0;
    const uint16_t bg_map_base = (lcdc_ & 0x08) ? 0x1C00 : 0x1800;
    const uint16_t win_map_base = (lcdc_ & 0x40) ? 0x1C00 : 0x1800;

    uint8_t bg_index = 0;
    uint8_t bg_prio = 0;
    uint32_t bg_color = 0xFFFFFFFFu;
    const bool bg_draw = cgb_ ? true : lcdc0;

    if (bg_draw) {
        const bool is_window = window_enable && y >= int(wy_) && window_started_ != 0;
        int map_x;
        int map_y;
        uint16_t map_base;
        if (is_window) {
            map_x = x + 7 - int(wx_);
            map_y = int(render_win_line_);
            map_base = win_map_base;
        } else {
            map_x = (x + int(scx_)) & 0xFF;
            map_y = (y + int(scy_)) & 0xFF;
            map_base = bg_map_base;
        }
        const int tile_x = map_x & 7;
        const uint16_t map_addr =
            uint16_t(map_base + ((map_y >> 3) & 31) * 32 + ((map_x >> 3) & 31));
        const uint8_t tile_index = vram_[0][map_addr & 0x1FFF];
        const uint8_t attr = cgb_ ? vram_[1][map_addr & 0x1FFF] : 0;
        const uint8_t bank = cgb_ ? uint8_t((attr >> 3) & 1) : 0;
        const uint8_t palette = cgb_ ? uint8_t(attr & 7) : 0;
        const bool hflip = cgb_ && (attr & 0x20);
        const bool vflip = cgb_ && (attr & 0x40);
        int row = map_y & 7;
        if (vflip) row = 7 - row;
        const uint16_t data_addr = tile_data_8000
                                       ? uint16_t(uint16_t(tile_index) * 16)
                                       : uint16_t(0x1000 + int16_t(int8_t(tile_index)) * 16);
        const uint16_t row_addr = uint16_t((data_addr + row * 2) & 0x1FFF);
        const uint8_t lo = vram_[bank][row_addr];
        const uint8_t hi = vram_[bank][uint16_t((row_addr + 1) & 0x1FFF)];
        const int bit = hflip ? tile_x : 7 - tile_x;
        const uint8_t ci = uint8_t((((hi >> bit) & 1) << 1) | ((lo >> bit) & 1));
        bg_index = ci;
        if (cgb_) {
            bg_prio = (attr & 0x80) ? 1 : 0;
            bg_color = cram_color(bg_cram_, palette, ci);
        } else if (compat_) {
            const uint8_t shade = uint8_t((bgp_ >> (ci * 2)) & 3);
            bg_color = cram_color(bg_cram_, 0, shade);
        } else {
            bg_color = dmg_color(uint8_t((bgp_ >> (ci * 2)) & 3));
        }
    }

    uint32_t out = bg_color;
    if ((lcdc_ & 0x02) == 0) return out;

    const int sprite_height = (lcdc_ & 0x04) ? 16 : 8;
    bool has_winner = false;
    int winner_sx = 0;
    bool winner_priority = false;
    uint32_t winner_color = 0;

    for (int s = 0; s < int(line_count_); ++s) {
        const uint8_t* o = line_oam_[s];
        const int sy = int(o[0]) - 16;
        const int sx = int(o[1]) - 8;
        if (y < sy || y >= sy + sprite_height) continue;
        if (x < sx || x >= sx + 8) continue;
        const int px = x - sx;
        const uint8_t tile = o[2];
        const uint8_t attr = o[3];
        int row = y - sy;
        if (attr & 0x40) row = sprite_height - 1 - row;
        uint8_t tile_index = tile;
        if (sprite_height == 16) {
            tile_index = uint8_t((tile & 0xFE) | (row >= 8 ? 1 : 0));
        }
        row &= 7;
        const uint8_t bank = cgb_ ? uint8_t((attr >> 3) & 1) : 0;
        const uint16_t row_addr = uint16_t((uint16_t(tile_index) * 16 + row * 2) & 0x1FFF);
        const uint8_t lo = vram_[bank][row_addr];
        const uint8_t hi = vram_[bank][uint16_t((row_addr + 1) & 0x1FFF)];
        const bool hflip = (attr & 0x20) != 0;
        const int bit = hflip ? px : 7 - px;
        const uint8_t ci = uint8_t((((hi >> bit) & 1) << 1) | ((lo >> bit) & 1));
        if (ci == 0) continue;  // transparent

        // OBJ-vs-OBJ priority: CGB earlier OAM entry wins (line_oam_ is in
        // OAM order); DMG smaller X wins, ties go to the earlier OAM entry.
        if (has_winner) {
            if (cgb_) continue;
            if (!(sx < winner_sx)) continue;
        }
        has_winner = true;
        winner_sx = sx;
        winner_priority = (attr & 0x80) != 0;
        const uint8_t palette = cgb_ ? uint8_t(attr & 7) : uint8_t((attr >> 4) & 1);
        const uint8_t obp = palette ? obp1_ : obp0_;
        if (cgb_) {
            winner_color = cram_color(obj_cram_, palette, ci);
        } else if (compat_) {
            const uint8_t shade = uint8_t((obp >> (ci * 2)) & 3);
            winner_color = cram_color(obj_cram_, palette, shade);
        } else {
            winner_color = dmg_color(uint8_t((obp >> (ci * 2)) & 3));
        }
    }

    if (has_winner) {
        bool obj_on_top;
        if (cgb_) {
            if (bg_index == 0) {
                obj_on_top = true;
            } else if (!lcdc0) {
                obj_on_top = true;
            } else {
                obj_on_top = (!winner_priority && bg_prio == 0);
            }
        } else {
            if (bg_index == 0) {
                obj_on_top = true;
            } else {
                obj_on_top = !winner_priority;
            }
        }
        if (obj_on_top) out = winner_color;
    }
    return out;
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

    s.value(scan_count_);
    s.value(scan_index_);
    s.raw(scan_sprites_, sizeof(scan_sprites_));
    s.value(line_count_);
    s.raw(line_oam_, sizeof(line_oam_));
    s.raw(line_oam_index_, sizeof(line_oam_index_));
    s.raw(fetch_order_, sizeof(fetch_order_));
    s.value(fetch_count_);
    s.value(fetch_pos_);
    s.value(sprite_fetch_count_);
    s.value(last_sprite_fetch_oam_);
    s.value(bg_fetcher_step_);
    s.value(bg_fetcher_phase_);
    s.value(window_started_);
    s.value(window_line_counted_);
    s.value(pixel_x_);
    s.value(first_pixel_dot_);
    s.value(stall_dots_);
    s.value(mode3_length_);
    s.value(stat_write_value_);
    s.value(stat_write_ticks_);

    s.raw(vram_, sizeof(vram_));
    s.raw(oam_, sizeof(oam_));
    s.raw(bg_cram_, sizeof(bg_cram_));
    s.raw(obj_cram_, sizeof(obj_cram_));
    s.raw(framebuffer_, sizeof(framebuffer_));
    s.raw(dmg_colors_, sizeof(dmg_colors_));
}

}  // namespace polycore::gb
