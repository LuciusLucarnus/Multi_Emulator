#include "polycore/gb/ppu.hpp"

#include <algorithm>
#include <cstring>

namespace polycore::gb {

namespace {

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

void PPU::blank_framebuffer() {
    for (int i = 0; i < kWidth * kHeight; ++i) framebuffer_[i] = 0xFFFFFFFFu;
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
    // Pan Docs post-boot BCPS/OCPS: $C0 read (auto-increment set, index 0).
    bcps_ = post_boot ? 0x80 : 0;
    ocps_ = post_boot ? 0x80 : 0;
    opri_ = 0;
    opri_priority_ = 0;
    opri_priority_unlocked_ = !post_boot;
    stop_locks_ = kStopLockNone;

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
    oam_dma_active_ = false;
    bg_fetcher_step_ = 0;
    bg_fetcher_timer_ = 2;
    bg_fetch_window_ = 0;
    bg_fetch_offset_ = 0;
    win_fetch_offset_ = 0;
    bg_fetch_tile_ = 0;
    bg_fetch_attr_ = 0;
    bg_fetch_bank_ = 0;
    bg_fetch_lo_ = 0;
    bg_fetch_hi_ = 0;
    bg_fetch_row_addr_ = 0;
    window_started_ = 0;
    window_line_counted_ = 0;
    wy_triggered_ = 0;
    window_wx_pending_ = 0;
    bg_glitch_pixel_pending_ = 0;
    pixel_x_ = 0;
    first_pixel_dot_ = int16_t(kMode2End + kMode3StartupDots);
    stall_dots_ = 0;
    mode3_length_ = kMode3BaseDots;
    lcd_first_frame_ = 0;
    lcd_off_glitch_ = 0;
    lcd_off_held_ = 0;
    dmg_render_glitch_ = 0;
    dmg_off_midframe_ = 0;
    lcd_off_dots_ = 0;
    bg_fifo_head_ = 0;
    bg_fifo_count_ = 0;
    bg_discard_ = 0;
    obj_fifo_count_ = 0;
    sprite_pending_valid_ = 0;
    sprite_pending_sx_ = 0;
    stat_write_value_ = 0;
    stat_write_ticks_ = 0;
    double_speed_ = false;
    stat_irq_delay_ = 0;
    stat_irq_delay_active_ = 0;
    lyc_match_ = (lcd_enabled() && effective_ly() == lyc_) ? 1 : 0;
    for (auto& p : bg_fifo_) p = BgPixel{};
    for (auto& p : obj_fifo_) p = ObjPixel{};
    for (auto& p : sprite_pending_) p = ObjPixel{};
    std::memset(scan_sprites_, 0, sizeof(scan_sprites_));
    std::memset(line_oam_, 0, sizeof(line_oam_));
    std::memset(line_oam_index_, 0, sizeof(line_oam_index_));
    std::memset(fetch_order_, 0, sizeof(fetch_order_));

    std::memset(vram_, 0, sizeof(vram_));
    std::memset(oam_, 0, sizeof(oam_));
    std::memset(extra_oam_, 0, sizeof(extra_oam_));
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

int PPU::effective_ly() const {
    if (!lcd_enabled()) return 0;
    // LY reports 0 a few dots into line 153 on DMG-family PPUs.
    if (line_ == 153 && dot_ >= 4) return 0;
    return line_;
}

uint8_t PPU::read_reg(uint8_t reg) {
    switch (reg) {
        case 0x40:
            return lcdc_;
        case 0x41: {
            // First line after LCD on (DMG hardware, Mooneye lcdon_timing-GS):
            // the scan runs internally, but STAT reads mode 0 until mode 3.
            const uint8_t visible_mode = first_line_scan() ? uint8_t(0) : mode_;
            const uint8_t mode_bits = lcd_enabled() ? uint8_t(visible_mode & 0x03) : uint8_t(0);
            const uint8_t coincide = lyc_match_ ? 0x04 : 0x00;
            return uint8_t(0x80 | (stat_ & 0x78) | coincide | mode_bits);
        }
        case 0x42:
            return scy_;
        case 0x43:
            return scx_;
        case 0x44:
            return uint8_t(effective_ly() & 0xFF);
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
            // Pan Docs: VBK always reads $FE in Non-CGB mode on CGB hardware.
            return cgb_ ? uint8_t(0xFE | (vbk_ & 1)) : (compat_ ? 0xFE : 0xFF);
        case 0x68:
            // BGPI/BCPS is CGB-only and always reads $FF in Non-CGB mode.
            return cgb_ ? uint8_t(0x40 | bcps_) : 0xFF;
        case 0x69:
            // BGPD keeps working in DMG compatibility mode (without
            // auto-increment); plain DMG hardware has no palette RAM.
            if (!(cgb_ || compat_)) return 0xFF;
            if (lcd_enabled() && mode_ == 3) return 0xFF;
            return bg_cram_[bcps_ & 0x3F];
        case 0x6A:
            return cgb_ ? uint8_t(0x40 | ocps_) : 0xFF;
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
            const bool old_window = (lcdc_ & 0x20) != 0;
            lcdc_ = value;
            if (cgb_ && old_window && (lcdc_ & 0x20) == 0) {
                // Pan Docs "Window": on GBC, clearing the Window enable bit
                // resets the Y condition; it can be set again by a later
                // WY==LY scanline match in the same frame.
                wy_triggered_ = 0;
            }
            if (old_window && (lcdc_ & 0x20) == 0 && lcd_enabled() &&
                mode_ == 3) {
                // Round 36: clearing LCDC.5 during mode 3 returns the
                // remaining fetches to BG. The pixel pipeline keeps its
                // remaining window FIFO pixels; a later WX rewrite can
                // restart the window on the same scanline (on DMG where
                // the Y condition stays latched), advancing the window row
                // again and paying the 6-dot penalty at the exact dot.
                window_started_ = 0;
                window_wx_pending_ = 0;
                bg_glitch_pixel_pending_ = 0;
                window_line_counted_ = 0;
            }
            const bool now_on = lcd_enabled();
            if (!was_on && now_on) {
                start_lcd();
            } else if (was_on && !now_on) {
                const bool dmg_hardware = !cgb_ && !compat_;
                const bool mid_frame = line_ < kHeight;
                // On DMG, disabling the LCD mid-frame leaves the visible
                // partial/glitched picture on screen for one frame (70224
                // dots); the rest of the screen is blank. CGB holds the last
                // picture for one frame as well, but the missing scanlines
                // are white and there is no DMG glitch state.
                if (mid_frame) {
                    for (int y = line_ + 1; y < kHeight; ++y) {
                        for (int x = 0; x < kWidth; ++x) {
                            framebuffer_[size_t(y) * kWidth + x] = 0xFFFFFFFFu;
                        }
                    }
                } else {
                    blank_framebuffer();
                }
                stop_lcd();
                lcd_off_held_ = 1;
                lcd_off_glitch_ = (mid_frame && dmg_hardware) ? 1 : 0;
                dmg_off_midframe_ = (mid_frame && dmg_hardware) ? 1 : 0;
                lcd_off_dots_ = 0;
            }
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
                               (mode_ == 2 || mode_ == 0 || mode_ == 1 ||
                                lyc_match_ != 0);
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
                wy_triggered_ = 0;
                latch_wy_condition();
                mode_ = 2;
                refresh_lyc_match();
                update_stat_irq();
            }
            break;
        case 0x45:
            lyc_ = value;
            // The comparison clock stops while the LCD is off: STAT bit 2 is
            // retained and LYC writes only take effect once the LCD is on.
            if (lcd_enabled()) {
                refresh_lyc_match();
                update_stat_irq();
            }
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
        case 0x4B: {
            const uint8_t old_wx = wx_;
            wx_ = value;
            if (lcd_enabled() && mode_ == 3 && window_started_ && value != old_wx) {
                window_wx_pending_ = 1;
            }
            break;
        }
        case 0x4F:
            if (cgb_) vbk_ = uint8_t(value & 1);
            break;
        case 0x68:
            // Writes still set the index on CGB hardware in DMG compatibility
            // mode; the read-back is $FF and auto-increment is disabled.
            if (cgb_ || compat_) bcps_ = uint8_t(value & 0xBF);
            break;
        case 0x69: {
            const bool blocked = lcd_enabled() && mode_ == 3;
            if (!blocked && (cgb_ || compat_)) bg_cram_[bcps_ & 0x3F] = value;
            // Auto-increment happens after every write, even if the write was
            // blocked, but only in full CGB mode.
            if (cgb_ && (bcps_ & 0x80)) {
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
            if (cgb_ && (ocps_ & 0x80)) {
                ocps_ = uint8_t((ocps_ & 0x80) | ((ocps_ + 1) & 0x3F));
            }
            break;
        }
        case 0x6C:
            write_opri(value, opri_priority_unlocked_);
            break;
        default:
            break;
    }
}

void PPU::write_opri(uint8_t value, bool priority_unlocked) {
    if (!cgb_) return;  // Non-CGB mode: OPRI reads $FF and ignores writes
    opri_ = uint8_t(value & 1);
    if (priority_unlocked) {
        // SameBoy memory.c GB_IO_OPRI: the object priority mode changes only
        // while the boot ROM is mapped or PGB mode is selected; after boot
        // unmapping (normal cartridges) the write changes only the readable
        // register, not the active priority latch.
        opri_priority_ = opri_;
    }
}

uint8_t PPU::read_vram_bank(uint8_t bank, uint16_t offset) const {
    return vram_[bank & 1][offset & 0x1FFF];
}

uint8_t PPU::ppu_read_vram(uint8_t bank, uint16_t addr) const {
    // Round 36 CGB STOP model: Pan Docs says the frozen video-memory lock
    // prevents PPU reads (mode 0/1 STOP: black output). Return $FF to the
    // fetcher; mix_pixel forces black while the palette lock is active.
    if (ppu_vram_blocked_by_stop()) return 0xFF;
    return vram_[bank & 1][addr & 0x1FFF];
}

void PPU::write_vram_bank(uint8_t bank, uint16_t offset, uint8_t value) {
    vram_[bank & 1][offset & 0x1FFF] = value;
}

uint8_t PPU::read_vram(uint16_t addr) {
    // Round 33 decision on blocked reads: Pan Docs "Accessing VRAM and OAM"
    // says reads during blocked periods return undefined data, typically $FF.
    // This model returns $FF for VRAM reads in mode 3. SameBoy's read_vram
    // additionally has display_state == 22 bank-dependent results (its comments
    // say "TODO: verify", model/instance specific); those variants are
    // rejected (see PPU::read_vram / test_round33).
    if (lcd_enabled() && mode_ == 3) return 0xFF;
    const uint8_t bank = cgb_ ? uint8_t(vbk_ & 1) : 0;
    return vram_[bank][addr & 0x1FFF];
}

void PPU::write_vram(uint16_t addr, uint8_t value) {
    if (lcd_enabled() && mode_ == 3) return;
    const uint8_t bank = cgb_ ? uint8_t(vbk_ & 1) : 0;
    vram_[bank][addr & 0x1FFF] = value;
}

void PPU::corrupt_oam_row(bool read) {
    if (!oam_bug_enabled_) return;
    if (cgb_ || compat_ || !lcd_enabled() || mode_ != 2) return;
    // Round 33 decision: Pan Docs "OAM Corruption Bug" governs this model.
    // During mode 2 OAM is 20 rows of 8 bytes and the PPU reads one row per
    // M-cycle (4 dots). A blocked CPU access to OAM or to $FEA0-$FEFF
    // corrupts the row scanned in that M-cycle (rows 0 and 1 / objects 0 and 1
    // are immune). Pan Docs write corruption: word0 = ((a ^ c) & (b ^ c)) ^ c,
    // last three words copied from the preceding row. Pan Docs read
    // corruption: word0 = b | (a & c), last three words copied from the
    // preceding row, where a = current row word0, b = preceding row word0 and
    // c = preceding row word2 (byte 4-5). Mode 3 and the hidden first-line
    // scan do not corrupt (Mooneye lcdon_timing-GS).
    //
    // Points closed in round 33 (with the rejected SameBoy alternatives):
    // - base[-4]: SameBoy memory.c GB_trigger_oam_bug_read (standard branch)
    //   writes "base[-4] = base[0] = bitwise_glitch_read(base[0], base[-4],
    //   base[-2])", so it also rewrites the preceding row's first word (and
    //   copies all 8 bytes of it). Pan Docs only specifies the current row;
    //   it mentions preceding-row modification only in the separate "read
    //   during increase/decrease" special case. Pan Docs is the governing
    //   source here, so the preceding row stays untouched; the base[-4] write
    //   is rejected as an undocumented SameBoy implementation detail. Whether
    //   DMG silicon really writes base[-4] was not measured in this round.
    // - Read variants: SameBoy selects secondary read corruption when
    //   (row_bytes & 0x18) == 0x10, tertiary/quaternary formulas for
    //   (row_bytes & 0x18) == 0x00 (quaternary for row 0x40), copies row 0x80
    //   to row 0 and row 0x40 to row 0 on MGB, and marks many of these
    //   "instance specific". Pan Docs documents a single read formula; we
    //   apply it to every row 1..19. All SameBoy row variants are rejected.
    // - 0xA0 sentinel: SameBoy sets accessed_oam_row = (oam_search_index & ~1)
    //   * 4 + 8, which reaches 0xA0 for the last sprite pair and has special
    //   0xA0 branches in read_high_memory/write_high_memory ("Probably
    //   instance specific"). Pan Docs specifies 20 rows, one per M-cycle, so
    //   the last M-cycle scans row 19. Our row = dot / 4 clamped to 0..19
    //   applies the normal formula to row 19 in dots 76..79; 0xA0 is a
    //   SameBoy-internal end marker and is rejected. The exact last-M-cycle
    //   boundary remains a Pan-Docs model value.
    // - Blocked read value: Pan Docs says undefined data, typically $FF;
    //   PPU::cpu_read_oam and PPU::read_extra_oam return that $FF after the
    //   mode-2 corruption, and PPU::read_vram returns $FF in mode 3. SameBoy's
    //   display_state == 22 VRAM read variants (TODO: verify) are rejected.
    int row = int(dot_) / 4;
    row = std::max(0, std::min(19, row));
    if (row == 0) return;  // objects 0 and 1 are never corrupted
    const int base = row * 8;
    const int prev = base - 8;
    auto rd16 = [&](int off) {
        return uint16_t(uint16_t(oam_[off]) | (uint16_t(oam_[off + 1]) << 8));
    };
    auto wr16 = [&](int off, uint16_t v) {
        oam_[off] = uint8_t(v & 0xFF);
        oam_[off + 1] = uint8_t(v >> 8);
    };
    const uint16_t a = rd16(base);
    const uint16_t b = rd16(prev);
    const uint16_t c = rd16(prev + 4);
    const uint16_t value = read ? uint16_t(b | (a & c))
                                : uint16_t(((a ^ c) & (b ^ c)) ^ c);
    wr16(base, value);
    for (int i = 2; i < 8; ++i) oam_[base + i] = oam_[prev + i];
}

uint8_t PPU::read_oam(uint16_t addr) {
    const uint16_t offset = uint16_t(addr & 0xFF);
    if (offset >= 0xA0) return 0x00;
    if (lcd_enabled() && (mode_ == 2 || mode_ == 3)) return 0xFF;
    return oam_[offset];
}

uint8_t PPU::cpu_read_oam(uint16_t addr) {
    const uint16_t offset = uint16_t(addr & 0xFF);
    // First line after LCD on: OAM stays readable through the hidden scan;
    // blocking begins only in mode 3 (Mooneye lcdon_timing-GS, SameBoy).
    // Blocked mode-2 read on DMG: Pan Docs read corruption of the scanned row,
    // then undefined/typical $FF (round 33). SameBoy's row-dependent read
    // variants (secondary/tertiary/quaternary, 0x80 copy, 0xA0 path) are
    // rejected; see corrupt_oam_row.
    if (lcd_enabled() && mode_ == 2 && !first_line_scan()) {
        if (!cgb_ && !compat_) corrupt_oam_row(true);
        return 0xFF;
    }
    if (lcd_enabled() && mode_ == 3) return 0xFF;
    if (offset >= 0xA0) return 0x00;
    return oam_[offset];
}

void PPU::write_oam(uint16_t addr, uint8_t value) {
    const uint16_t offset = uint16_t(addr & 0xFF);
    if (offset >= 0xA0) return;
    if (lcd_enabled() && (mode_ == 3 || (mode_ == 2 && !first_line_scan()))) {
        if (mode_ == 2 && !cgb_ && !compat_) corrupt_oam_row(false);
        return;
    }
    oam_[offset] = value;
}

void PPU::dma_write_oam(uint16_t addr, uint8_t value) {
    const uint16_t offset = uint16_t(addr & 0xFF);
    if (offset < 0xA0) oam_[offset] = value;
}

uint8_t PPU::extra_oam_addr(uint8_t addr) const {
    // Callers pass an absolute low byte in $A0-$FF. Preserve the upper bits
    // (including bit 6, e.g. $C0-$FF) and only apply the revision fold.
    if (cgb_revision_ == kCgbRevisionD) {
        // CGB-D: $FEA0-$FEBF are 32 distinct bytes; $FEC0-$FEFF mirror
        // $FEF0-$FEFF.
        if (addr >= 0xC0) addr |= 0xF0;
    } else {
        // CGB 0/A/B/C: bits 3 and 4 of the low address byte are ignored, so
        // $FEA0-$FEBF, $FEC0-$FEDF and $FEE0-$FEFF each provide 8 bytes.
        addr = uint8_t(addr & ~0x18);
    }
    return addr;
}

uint8_t PPU::read_extra_oam(uint16_t offset) {
    if (lcd_enabled() &&
        (mode_ == 3 || (mode_ == 2 && !first_line_scan()))) {
        // Pan Docs: reads from $FEA0-$FEFF during mode 2 trigger the same DMG
        // OAM read corruption as $FE00-$FE9F (SameBoy memory.c
        // read_high_memory -> GB_trigger_oam_bug_read). Mode 3 is blocked
        // without corruption.
        if (mode_ == 2 && !cgb_ && !compat_) corrupt_oam_row(true);
        return 0xFF;
    }
    if (!(cgb_ || compat_)) return 0x00;
    uint8_t addr = uint8_t(0xA0 + (offset & 0x7F));
    if (cgb_revision_ == kCgbRevisionE) {
        // CGB-E/AGB/AGS/GBP (Pan Docs, SameBoy memory.c): high nibble of the
        // low address byte twice ($FEAx -> $AA, $FEB8 -> $BB, $FEFF -> $FF).
        return uint8_t((addr & 0xF0) | (addr >> 4));
    }
    const uint8_t canon = extra_oam_addr(addr);
    return extra_oam_[size_t(canon - 0xA0) & 0x7F];
}

void PPU::write_extra_oam(uint16_t offset, uint8_t value) {
    if (lcd_enabled() &&
        (mode_ == 3 || (mode_ == 2 && !first_line_scan()))) {
        // Pan Docs / SameBoy write_high_memory: a blocked write to the
        // extra-OAM range in mode 2 triggers the DMG OAM write corruption of
        // the scanned row (mode 3 does not). CGB/compat never corrupt.
        if (mode_ == 2 && !cgb_ && !compat_) corrupt_oam_row(false);
        return;
    }
    if (!(cgb_ || compat_)) return;
    if (cgb_revision_ == kCgbRevisionE) return;  // no storage on E/AGB/GBP
    const uint8_t addr = extra_oam_addr(uint8_t(0xA0 + (offset & 0x7F)));
    extra_oam_[size_t(addr - 0xA0) & 0x7F] = value;
}

void PPU::hdma_alias_write(uint8_t addr, uint8_t value) {
    // Round 33: SameBoy-dependent MODEL VALUE (no independent source).
    // SameBoy memory.c GB_hdma_run -> write_oam(gb, uint8_t)
    // (gb->hdma_current_src): < 0xA0 writes OAM directly (bypasses PPU mode
    // blocking); CGB revision D uses extra-OAM with addr |= 0xF0 for >= 0xC0;
    // CGB 0/A/B/C uses addr &= ~0x18; revision E/AGB/GBP and DMG ignore the
    // alias. Pinned in test_round33 (positive and negative phases).
    if (addr < 0xA0) {
        oam_[addr] = value;
        return;
    }
    if (!(cgb_ || compat_)) return;
    if (cgb_revision_ == kCgbRevisionE) return;
    const uint8_t canon = extra_oam_addr(addr);
    extra_oam_[size_t(canon - 0xA0) & 0x7F] = value;
}

void PPU::serialize_round31(StateIO& s) {
    s.value(cgb_revision_);
    s.raw(extra_oam_, sizeof(extra_oam_));
}

void PPU::reset_round31_state() {
    cgb_revision_ = kCgbRevisionE;
    std::memset(extra_oam_, 0, sizeof(extra_oam_));
}

void PPU::serialize_round35(StateIO& s) {
    s.value(opri_priority_);
}

void PPU::serialize_round36(StateIO& s) {
    s.value(stop_locks_);
}

void PPU::reset_round36_state() {
    stop_locks_ = kStopLockNone;
}

void PPU::enter_cpu_stop(bool cgb_hardware) {
    stop_locks_ = kStopLockNone;
    if (!cgb_hardware || !lcd_enabled()) return;
    if (mode_ <= 1) {
        // Pan Docs CGB STOP pause in HBlank/VBlank: the PPU cannot access
        // any video memory and produces black pixels. Clear the partial
        // mode-2 scan/fetch selection so no stale sprites survive.
        stop_locks_ = kStopLockAllBlocked;
        scan_count_ = 0;
        scan_index_ = 40;
        line_count_ = 0;
        fetch_count_ = 0;
    } else if (mode_ == 2) {
        // Pan Docs: mode 2 STOP keeps VRAM usable but blocks OAM, so the
        // background/window draws and no sprites are selected.
        stop_locks_ = kStopLockOamBlocked;
        scan_count_ = 0;
        scan_index_ = 40;
        line_count_ = 0;
        fetch_count_ = 0;
    } else {
        // Pan Docs: STOP entered in mode 3 leaves rendering unaffected.
        stop_locks_ = kStopLockUnaffected;
    }
}

void PPU::leave_cpu_stop() {
    stop_locks_ = kStopLockNone;
}

void PPU::reset_round35_state() {
    // Old states (v1-v6, GB23/GB22/v5) predate the separate effective OPRI
    // latch: they used the register value immediately, so restore it from
    // the OPRI register in the PGB1 body.
    opri_priority_ = opri_;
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
    bg_fetcher_timer_ = 2;
    bg_fetch_window_ = 0;
    bg_fetch_offset_ = 0;
    win_fetch_offset_ = 0;
    window_started_ = 0;
    window_line_counted_ = 0;
    window_wx_pending_ = 0;
    bg_glitch_pixel_pending_ = 0;
    pixel_x_ = 0;
    first_pixel_dot_ = int16_t(kMode2End + kMode3StartupDots);
    stall_dots_ = 0;
    mode3_length_ = kMode3BaseDots;
    bg_fifo_head_ = 0;
    bg_fifo_count_ = 0;
    bg_discard_ = 0;
    obj_fifo_count_ = 0;
    sprite_pending_valid_ = 0;
    std::memset(line_oam_, 0, sizeof(line_oam_));
    std::memset(line_oam_index_, 0, sizeof(line_oam_index_));
    for (auto& p : obj_fifo_) p = ObjPixel{};
}

void PPU::latch_wy_condition() {
    // Round 35: WY is compared with LY only while the window line counter is
    // still 0 (the window has not rendered a row in this frame yet). Once
    // the Y condition is latched it stays true until VBlank/LCD off (Pan
    // Docs "Window": remains true for subsequent scanlines).
    if (window_line_ == 0 && line_ < kHeight && wy_ == uint8_t(line_)) {
        wy_triggered_ = 1;
    }
}

void PPU::start_lcd() {
    stop_locks_ = kStopLockNone;
    line_ = 0;
    dot_ = 0;
    window_line_ = 0;
    render_win_line_ = 0;
    reset_oam_scan();
    wy_triggered_ = 0;
    latch_wy_condition();
    refresh_lyc_match();
    stat_irq_delay_ = 0;
    stat_irq_delay_active_ = 0;
    frame_complete_ = 0;
    mode0_event_ = 0;
    mode_ = 2;
    lcd_first_frame_ = 1;
    lcd_off_held_ = 0;
    lcd_off_glitch_ = 0;
    lcd_off_dots_ = 0;
    dmg_render_glitch_ = dmg_off_midframe_;
    dmg_off_midframe_ = 0;
    // First frame after LCD-on starts from a clean picture: no pixels from
    // before the LCD-off survive in the panel or the pipeline.
    blank_framebuffer();
    update_stat_irq();
}

void PPU::stop_lcd() {
    // Round 36 model value: an LCD off during STOP releases the frozen
    // video-memory locks; an LCD on during STOP starts without re-capturing
    // them (the CPU cannot write LCDC while it is stopped).
    stop_locks_ = kStopLockNone;
    line_ = 0;
    dot_ = 0;
    window_line_ = 0;
    render_win_line_ = 0;
    wy_triggered_ = 0;
    window_wx_pending_ = 0;
    bg_glitch_pixel_pending_ = 0;
    reset_oam_scan();
    mode_ = 0;
    stat_line_ = 0;
    mode0_event_ = 0;
    stat_write_ticks_ = 0;
    stat_irq_delay_ = 0;
    stat_irq_delay_active_ = 0;
    // lyc_match_ is intentionally kept: the comparison clock is stopped
    // while the LCD is off (Mooneye stat_lyc_onoff).
    update_stat_irq();
}

bool PPU::stat_irq_line() const {
    if (!lcd_enabled()) return false;
    // The first line after LCD on has no visible mode 2 STAT phase and does
    // not raise a mode 2 interrupt (Mooneye lcdon_timing-GS).
    if (first_line_scan()) return (stat_ & 0x40) && lyc_match_;  // LYC only
    if (mode_ == 0 && (stat_ & 0x08)) return true;   // HBlank
    if (mode_ == 1 && (stat_ & 0x10)) return true;   // VBlank
    if (mode_ == 2 && (stat_ & 0x20)) return true;   // OAM scan
    if ((stat_ & 0x40) && lyc_match_) return true;  // LYC=LY
    return false;
}

void PPU::refresh_lyc_match() {
    if (!lcd_enabled()) return;
    lyc_match_ = (effective_ly() == lyc_) ? 1 : 0;
}

void PPU::update_stat_irq(bool delay_mode_edge) {
    const bool now = stat_irq_line();
    if (now && !stat_line_) {
        const bool lyc_active = (stat_ & 0x40) && lyc_match_;
        if (delay_mode_edge && !lyc_active) {
            // Automatic mode edges reach IF one CPU M-cycle late (4 base
            // dots at normal speed, 2 base dots in CGB double speed). The
            // STAT line level itself changes immediately, so STAT blocking
            // between consecutive modes still works.
            stat_irq_delay_active_ = 1;
            stat_irq_delay_ = double_speed_ ? 2 : 4;
        } else {
            stat_irq_delay_active_ = 0;
            stat_irq_delay_ = 0;
            if (irq_) irq_->request_irq(kIrqStat);
        }
    }
    if (!now) {
        stat_irq_delay_active_ = 0;
        stat_irq_delay_ = 0;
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

void PPU::advance_stat_delay(int dots) {
    if (!stat_irq_delay_active_ || dots <= 0) return;
    if (dots >= stat_irq_delay_) {
        stat_irq_delay_ = 0;
        stat_irq_delay_active_ = 0;
        if (stat_irq_line() && irq_) irq_->request_irq(kIrqStat);
    } else {
        stat_irq_delay_ = uint8_t(stat_irq_delay_ - dots);
    }
}

void PPU::set_mode(uint8_t mode) {
    const bool changed = mode_ != mode;
    mode_ = mode;
    update_stat_irq(changed);
}

void PPU::advance_line() {
    if (line_ == kHeight - 1) {
        // Line 143 finished: enter VBlank.
        line_ = kHeight;
        window_line_ = 0;
        render_win_line_ = 0;
        wy_triggered_ = 0;
        reset_oam_scan();
        refresh_lyc_match();
        set_mode(1);
        if (lcd_first_frame_) {
            // The display stays blank during the first frame after LCD on.
            blank_framebuffer();
            lcd_first_frame_ = 0;
        } else if (dmg_render_glitch_) {
            dmg_render_glitch_ = 0;
        }
        frame_complete_ = 1;
        if (irq_) irq_->request_irq(kIrqVBlank);
    } else if (line_ < kHeight) {
        ++line_;
        reset_oam_scan();
        refresh_lyc_match();
        latch_wy_condition();
        set_mode(2);
    } else {
        ++line_;
        if (line_ > 153) {
            line_ = 0;
            reset_oam_scan();
            refresh_lyc_match();
            latch_wy_condition();
            set_mode(2);
        } else {
            // VBlank lines 145-153 also compare LY with LYC (e.g. LYC=153,
            // LYC entries during VBlank and the LYC=0 match on line 153).
            refresh_lyc_match();
            update_stat_irq();
        }
    }
}

void PPU::scan_oam_to(int target_dot) {
    const int h = (lcdc_ & 0x04) ? 16 : 8;
    while (scan_index_ < 40 && int(scan_index_) * 2 + 2 <= target_dot) {
        const int i = scan_index_++;
        if (scan_count_ >= 10) continue;
        // Pan Docs "OAM" Selection priority: scan OAM sequentially from
        // $FE00 to $FE9F and select the first (up to) 10 objects whose Y range
        // matches this line, using Y only. Therefore X=0 and X>=168 are hidden
        // later but still take a slot, while Y=0 (and Y>=160) never matches
        // line 0 / visible lines and does not count. Selection order is OAM
        // order (not X order), independent of OPRI.
        // Pan Docs "Accessing VRAM and OAM" + "OAM DMA Transfer": while an
        // OAM DMA is active, DMA out-prioritizes the PPU and OAM reads return
        // $FF, so mode 2 sees every object as off-screen and hides all sprites
        // on the line. CPU OAM writes during this scan are blocked instead
        // (PPU::write_oam), so they cannot change the selection.
        if (oam_dma_active_ || ppu_oam_blocked_by_stop()) continue;
        const int top = int(oam_[i * 4]) - 16;
        if (line_ >= top && line_ < top + h) {
            const int slot = scan_count_++;
            scan_sprites_[slot] = uint8_t(i);
            line_oam_index_[slot] = uint8_t(i);
            // Secondary OAM latches all four bytes at the scan slot; later
            // CPU/DMA edits to OAM do not change the line's sprite data.
            for (int b = 0; b < 4; ++b) {
                line_oam_[slot][b] = oam_[i * 4 + b];
            }
        }
    }
}

void PPU::init_bg_fetcher(bool window) {
    bg_fetcher_step_ = 0;
    bg_fetcher_timer_ = 2;
    bg_fetch_window_ = window ? 1 : 0;
    bg_fetch_tile_ = 0;
    bg_fetch_attr_ = 0;
    bg_fetch_bank_ = 0;
    bg_fetch_lo_ = 0;
    bg_fetch_hi_ = 0;
    bg_fetch_row_addr_ = 0;
    if (window) win_fetch_offset_ = 0;
}

void PPU::begin_mode3() {
    scan_oam_to(kMode2End);
    line_count_ = scan_count_;
    // Fetch order: sorted by X coordinate, ties by earlier OAM entry (Pan
    // Docs "OAM" / SameBoy Core/display.c sprite fetch sorting). This fetch
    // order is independent of the drawing priority selected by OPRI; the
    // object FIFO resolves the winner pixel by pixel in push_sprite_pending.
    // Sprites completely off the right edge (X >= 168 -> screen x >= 160)
    // are still in secondary OAM (line_count_) but do not cause a fetch stall.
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
    window_wx_pending_ = 0;
    bg_glitch_pixel_pending_ = 0;
    render_win_line_ = window_line_;
    pixel_x_ = 0;
    stall_dots_ = 0;
    bg_discard_ = uint8_t(scx_ & 7);
    bg_fetch_offset_ = 0;
    win_fetch_offset_ = 0;
    init_bg_fetcher(false);
    bg_fifo_head_ = 0;
    bg_fifo_count_ = 0;
    obj_fifo_count_ = 0;
    sprite_pending_valid_ = 0;
    first_pixel_dot_ = int16_t(kMode2End + kMode3StartupDots +
                                 int(scx_ & 7) * kScxFinePenaltyDots);
    mode3_length_ = int16_t(kMode3BaseDots + int(scx_ & 7) * kScxFinePenaltyDots);
    // Pan Docs "Window": on monochrome systems WX=166 does not show one
    // right-edge pixel; the window spans the entire screen but is offset
    // vertically by one scanline. Line WY stays BG; from LY=WY+1 the full
    // width window begins at the current window row 0, and subsequent lines
    // continue down the window map. (Model for the documented bug; CGB keeps
    // the normal single-pixel WX=166 behaviour below.)
    if (dmg_silicon() && wx_ == 166 && wy_triggered_ && (lcdc_ & 0x20) != 0 &&
        line_ > int(wy_) && window_line_ < 255) {
        window_started_ = 1;
        window_line_counted_ = 1;
        render_win_line_ = window_line_;
        window_line_ = uint8_t(window_line_ + 1);
        bg_discard_ = 0;
        bg_fifo_head_ = 0;
        bg_fifo_count_ = 0;
        bg_fetch_offset_ = 0;
        init_bg_fetcher(true);
        stall_dots_ = 6;
        first_pixel_dot_ = int16_t(kMode2End + kMode3StartupDots +
                                  int(scx_ & 7) * kScxFinePenaltyDots + 6);
    }
    set_mode(3);
}

void PPU::fetch_bg_tile_start() {
    uint16_t map_base;
    int map_x;
    int map_y;
    const bool window_fetch =
        bg_fetch_window_ && window_started_ && (lcdc_ & 0x20) != 0;
    if (bg_fetch_window_ && !window_fetch) {
        // Round 36: LCDC.5 was cleared during an in-flight window tile.
        // The next tile fetched after that tile returns to BG at the pixel
        // the FIFO will deliver next (tile-aligned map offset).
        bg_fetch_window_ = 0;
        const int next_pixel = int(pixel_x_) + int(bg_fifo_count_);
        const int tile_pixel = (int(scx_) + next_pixel) & ~7;
        bg_fetch_offset_ = uint16_t((tile_pixel - (int(scx_) & 0xF8)) & 0xFF);
    }
    if (window_fetch) {
        map_x = int(win_fetch_offset_ & 0xFF);
        map_y = int(render_win_line_);
        map_base = (lcdc_ & 0x40) ? 0x1C00 : 0x1800;
    } else {
        map_x = int(((scx_ & 0xF8) + bg_fetch_offset_) & 0xFF);
        map_y = int((line_ + scy_) & 0xFF);
        map_base = (lcdc_ & 0x08) ? 0x1C00 : 0x1800;
    }
    const uint16_t map_addr =
        uint16_t(map_base + ((map_y >> 3) & 31) * 32 + ((map_x >> 3) & 31));
    bg_fetch_tile_ = ppu_read_vram(0, map_addr);
    bg_fetch_attr_ = cgb_ ? ppu_read_vram(1, map_addr) : 0;
    bg_fetch_bank_ = cgb_ ? uint8_t((bg_fetch_attr_ >> 3) & 1) : 0;
    const bool vflip = cgb_ && (bg_fetch_attr_ & 0x40);
    int row = map_y & 7;
    if (vflip) row = 7 - row;
    const bool tile_data_8000 = (lcdc_ & 0x10) != 0;
    const uint16_t data_addr = tile_data_8000
                                   ? uint16_t(uint16_t(bg_fetch_tile_) * 16)
                                   : uint16_t(0x1000 + int16_t(int8_t(bg_fetch_tile_)) * 16);
    bg_fetch_row_addr_ = uint16_t((data_addr + row * 2) & 0x1FFF);
}

bool PPU::try_push_bg_tile() {
    if (bg_fifo_count_ > kFifoSize - 8) return false;
    const bool hflip = cgb_ && (bg_fetch_attr_ & 0x20);
    const uint8_t palette = cgb_ ? uint8_t(bg_fetch_attr_ & 7) : 0;
    const uint8_t priority = cgb_ ? uint8_t((bg_fetch_attr_ & 0x80) ? 1 : 0) : 0;
    for (int i = 0; i < 8; ++i) {
        const int bit = hflip ? i : (7 - i);
        const uint8_t ci = uint8_t((((bg_fetch_hi_ >> bit) & 1) << 1) |
                                   ((bg_fetch_lo_ >> bit) & 1));
        const int idx = (int(bg_fifo_head_) + int(bg_fifo_count_)) % kFifoSize;
        bg_fifo_[idx] = BgPixel{ci, palette, priority};
        ++bg_fifo_count_;
    }
    if (bg_fetch_window_) {
        win_fetch_offset_ = uint16_t(win_fetch_offset_ + 8);
    } else {
        bg_fetch_offset_ = uint16_t(bg_fetch_offset_ + 8);
    }
    return true;
}

void PPU::advance_bg_fetcher() {
    if (bg_fetcher_step_ <= 2) {
        if (bg_fetcher_timer_ > 0) --bg_fetcher_timer_;
        if (bg_fetcher_timer_ == 0) {
            if (bg_fetcher_step_ == 0) fetch_bg_tile_start();
            else if (bg_fetcher_step_ == 1) {
                bg_fetch_lo_ = ppu_read_vram(bg_fetch_bank_, bg_fetch_row_addr_);
            } else if (bg_fetcher_step_ == 2) {
                bg_fetch_hi_ = ppu_read_vram(
                    bg_fetch_bank_, uint16_t((bg_fetch_row_addr_ + 1) & 0x1FFF));
            }
            ++bg_fetcher_step_;
            bg_fetcher_timer_ = 2;
            if (bg_fetcher_step_ == 3) {
                // Sleep/Push: try to push right away, then every dot until
                // the FIFO has room for another 8-pixel tile.
                bg_fetcher_step_ = try_push_bg_tile() ? 0 : 4;
                bg_fetcher_timer_ = 2;
            }
        }
    } else {
        if (try_push_bg_tile()) {
            bg_fetcher_step_ = 0;
            bg_fetcher_timer_ = 2;
        } else {
            bg_fetcher_step_ = 4;
        }
    }
}

void PPU::pop_bg() {
    if (bg_fifo_count_ <= 0) return;
    bg_fifo_head_ = int16_t((bg_fifo_head_ + 1) % kFifoSize);
    --bg_fifo_count_;
}

void PPU::start_sprite_fetch(int slot) {
    const uint8_t* o = line_oam_[slot];
    const int sprite_height = (lcdc_ & 0x04) ? 16 : 8;
    const int sy = int(o[0]) - 16;
    int row = line_ - sy;
    // OAM DMA makes the mode-3 OAM reads return $FF: sprites already found
    // in mode 2 keep their position, but tile index and attributes corrupt.
    const bool oam_blocked = oam_dma_active_ || ppu_oam_blocked_by_stop();
    const uint8_t attr = oam_blocked ? 0xFF : o[3];
    if (attr & 0x40) row = sprite_height - 1 - row;
    uint8_t tile_index = oam_blocked ? 0xFF : o[2];
    if (sprite_height == 16) {
        tile_index = uint8_t((tile_index & 0xFE) | (row >= 8 ? 1 : 0));
    }
    row &= 7;
    const uint8_t bank = cgb_ ? uint8_t((attr >> 3) & 1) : 0;
    const uint16_t row_addr = uint16_t((uint16_t(tile_index) * 16 + row * 2) & 0x1FFF);
    const uint8_t lo = ppu_read_vram(bank, row_addr);
    const uint8_t hi = ppu_read_vram(bank, uint16_t((row_addr + 1) & 0x1FFF));
    const bool hflip = (attr & 0x20) != 0;
    // Screen x = OAM X - 8, range -8..159 for fetched sprites (X=0..167).
    // Keep the one-byte serialized representation for PGB1/GB27
    // compatibility, but decode it as unsigned-modulo-256 in push_sprite_pending
    // so right-edge sprites (sx 128..159) are not sign-extended. The old
    // int8_t decode hid all sprites with X >= 136 (sx >= 128).
    const int sx = int(o[1]) - 8;
    const uint8_t palette = cgb_ ? uint8_t(attr & 7) : uint8_t((attr >> 4) & 1);
    const uint8_t priority = (attr & 0x80) ? 1 : 0;
    for (int px = 0; px < 8; ++px) {
        const int bit = hflip ? px : (7 - px);
        const uint8_t ci = uint8_t((((hi >> bit) & 1) << 1) |
                                   ((lo >> bit) & 1));
        ObjPixel& p = sprite_pending_[px];
        p.valid = ci != 0 ? 1 : 0;
        p.color = ci;
        p.palette = palette;
        p.priority = priority;
        p.oam_index = line_oam_index_[slot];
        p.sx = int8_t(uint8_t(sx & 0xFF));
    }
    sprite_pending_sx_ = int8_t(uint8_t(sx & 0xFF));
    sprite_pending_valid_ = 1;
}

void PPU::push_sprite_pending() {
    if (!sprite_pending_valid_) return;
    // Decode the one-byte serialized screen-x modulo 256 back to its valid
    // range -8..159 (bytes 160..255 mean negative values -96..-1; only
    // 248..255 occur for fetched sprites X=0..7).
    auto decode_sx = [](int8_t raw) {
        const int u = int(uint8_t(raw));
        return u >= 160 ? u - 256 : u;
    };
    const int pending_sx = decode_sx(sprite_pending_sx_);
    for (int px = 0; px < 8; ++px) {
        const ObjPixel& p = sprite_pending_[px];
        if (!p.valid) continue;
        const int screen_x = pending_sx + px;
        if (screen_x < pixel_x_) continue;
        const int idx = screen_x - int(pixel_x_);
        if (idx < 0 || idx >= kFifoSize) continue;
        bool cur_valid = false;
        if (idx >= obj_fifo_count_) {
            for (int k = obj_fifo_count_; k <= idx; ++k) obj_fifo_[k] = ObjPixel{};
            obj_fifo_count_ = int16_t(idx + 1);
        } else {
            cur_valid = obj_fifo_[idx].valid != 0;
        }
        ObjPixel& cur = obj_fifo_[idx];
        bool replace = !cur_valid;
        if (cur_valid) {
            // Pan Docs "OAM" Drawing priority: Non-CGB (DMG and CGB DMG
            // compatibility mode) gives priority to the smaller X coordinate,
            // with ties resolved by the earlier OAM entry. CGB mode resolves
            // objects by OAM index only. FF6C OPRI bit 0 (CGB mode only;
            // Pan Docs "GBC Enhancements", SameBoy memory.c GB_IO_OPRI and
            // display.c overlay): 0 = CGB OAM-index priority (reset value),
            // 1 = DMG-style X-then-OAM priority. OPRI is applied while pixels
            // merge into the OBJ FIFO, so it also affects sprites selected
            // earlier in mode 2; BG priority is applied later in mix_pixel
            // using the winning object's attribute (masking rule, Pan Docs).
            const bool dmg_priority = !cgb_ || (opri_priority_ & 1) != 0;
            if (dmg_priority) {
                const int p_sx = decode_sx(p.sx);
                const int cur_sx = decode_sx(cur.sx);
                replace = (p_sx < cur_sx) ||
                          (p_sx == cur_sx && p.oam_index < cur.oam_index);
            } else {
                replace = p.oam_index < cur.oam_index;
            }
        }
        if (replace) cur = p;
    }
    sprite_pending_valid_ = 0;
}

void PPU::pop_obj() {
    if (obj_fifo_count_ > 0) {
        for (int i = 0; i + 1 < obj_fifo_count_; ++i) obj_fifo_[i] = obj_fifo_[i + 1];
        --obj_fifo_count_;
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

uint32_t PPU::correct_color(uint32_t argb) const {
    const uint32_t r = (argb >> 16) & 0xFF;
    const uint32_t g = (argb >> 8) & 0xFF;
    const uint32_t b = argb & 0xFF;
    const uint32_t nr = (26 * r + 4 * g + 2 * b) >> 5;
    const uint32_t ng = (24 * g + 8 * b) >> 5;
    const uint32_t nb = (16 * g + 16 * b) >> 5;
    return 0xFF000000u | (nr << 16) | (ng << 8) | nb;
}

uint32_t PPU::mix_pixel(const BgPixel& bg, const ObjPixel& obj, uint8_t* shade_out) const {
    if (ppu_palette_blocked_by_stop()) {
        // CGB STOP in mode 0/1: frozen video-memory locks make the PPU
        // unable to fetch palette/VRAM data; Pan Docs describes black output.
        if (shade_out) *shade_out = 0;
        return 0xFF000000u;
    }
    const bool lcdc0 = (lcdc_ & 0x01) != 0;
    const bool bg_draw = cgb_ ? true : lcdc0;
    const uint8_t bg_index = bg_draw ? bg.color : 0;
    uint8_t shade = 0;
    uint32_t out = 0xFFFFFFFFu;
    if (bg_draw) {
        if (cgb_) {
            out = cram_color(bg_cram_, bg.palette, bg.color);
        } else if (compat_) {
            shade = uint8_t((bgp_ >> (bg.color * 2)) & 3);
            out = cram_color(bg_cram_, 0, shade);
        } else {
            shade = uint8_t((bgp_ >> (bg.color * 2)) & 3);
            out = dmg_color(shade);
        }
    }
    if ((lcdc_ & 0x02) == 0 || !obj.valid) {
        if (shade_out) *shade_out = shade;
        if (color_correction_ && (cgb_ || compat_)) out = correct_color(out);
        return out;
    }
    uint8_t obp = obj.palette ? obp1_ : obp0_;
    if (cgb_) obp = 0;  // unused
    uint8_t obj_shade = 0;
    uint32_t obj_color;
    if (cgb_) {
        obj_color = cram_color(obj_cram_, obj.palette, obj.color);
    } else if (compat_) {
        obj_shade = uint8_t((obp >> (obj.color * 2)) & 3);
        obj_color = cram_color(obj_cram_, obj.palette, obj_shade);
    } else {
        obj_shade = uint8_t((obp >> (obj.color * 2)) & 3);
        obj_color = dmg_color(obj_shade);
    }
    bool obj_on_top;
    if (cgb_) {
        if (bg_index == 0) {
            obj_on_top = true;
        } else if (!lcdc0) {
            obj_on_top = true;
        } else {
            obj_on_top = (!obj.priority && bg.priority == 0);
        }
    } else {
        if (bg_index == 0) {
            obj_on_top = true;
        } else {
            obj_on_top = !obj.priority;
        }
    }
    if (obj_on_top) shade = obj_shade;
    if (shade_out) *shade_out = shade;
    uint32_t result = obj_on_top ? obj_color : out;
    if (color_correction_ && (cgb_ || compat_)) result = correct_color(result);
    return result;
}

void PPU::step_mode3_dot() {
    ++dot_;
    advance_bg_fetcher();

    // Discard the lower SCX bits from the first FIFO tile.
    while (bg_discard_ > 0 && bg_fifo_count_ > 0) {
        pop_bg();
        --bg_discard_;
    }

    if (stall_dots_ > 0) {
        --stall_dots_;
        if (stall_dots_ > 0) return;
        // A pending sprite row enters the OBJ FIFO when its 6-dot fetch ends.
        if (sprite_pending_valid_) push_sprite_pending();
    }
    if (pixel_x_ >= kWidth) {
        mode3_length_ = int16_t(dot_ - kMode2End);
        set_mode(0);
        mode0_event_ = 1;
        return;
    }
    const int target = int(first_pixel_dot_) + int(pixel_x_);
    if (int(dot_) <= target) return;

    // Window start at X = WX-7 for WX 7..166 (WX=167+ never reaches the
    // counter). WX 0..6 starts before the left edge; WX 1..6 is shifted left
    // by 7-WX columns (discarded from the first window tile). WX=0 is
    // switched in before the initial SCX fine-scroll adjustment (Pan Docs
    // "Window"): with SCX%8==0 it covers the line at x=0, otherwise the
    // first SCX%8 window columns are discarded (shifted left by SCX%8).
    // On DMG silicon WX=166 is handled as the full-screen one-line-offset
    // bug in begin_mode3 and must not also trigger a single pixel here.
    const bool dmg_wx166 = dmg_silicon() && wx_ == 166;
    const bool wx_at_trigger =
        !dmg_wx166 &&
        ((wx_ > 0 && wx_ <= 166 && int(pixel_x_) + 7 == int(wx_)) ||
         (pixel_x_ == 0 && wx_ <= 6));
    if (!window_started_ && (lcdc_ & 0x20) != 0 && wy_triggered_ && wx_at_trigger) {
        // Round 36: window activation advances the window line counter at
        // the trigger dot (not at the first emitted pixel), so a second
        // activation on the same line (LCDC.5 cleared and set again before
        // a new WX) consumes the next window map row.
        window_started_ = 1;
        window_line_counted_ = 1;
        render_win_line_ = window_line_;
        window_line_ = uint8_t(window_line_ + 1);
        bg_fifo_head_ = 0;
        bg_fifo_count_ = 0;
        bg_fetch_offset_ = 0;
        init_bg_fetcher(true);
        // Pan Docs: the window costs 6 dots, except WX=0 with SCX%8 > 0,
        // where the first tile's discard overlaps one dot (-1 dot). The
        // overlap advances the window fetcher once at window start.
        stall_dots_ = 6;
        bg_discard_ = 0;
        if (wx_ == 0) {
            const uint8_t fine = uint8_t(scx_ & 7);
            if (fine != 0) {
                bg_discard_ = fine;
                stall_dots_ = 5;
            }
        } else if (wx_ < 7) {
            bg_discard_ = uint8_t(7 - wx_);
        }
        if (bg_discard_ > 0) {
            // Left-shifted window start (WX 1..6, or WX=0 with fine SCX):
            // prefetch two window tiles into the FIFO during the fixed
            // window penalty so discarding the off-screen columns does not
            // add an extra FIFO-underrun stall (Pan Docs: 6-dot penalty).
            for (int i = 0; i < kWindowPrefillSteps; ++i) advance_bg_fetcher();
        }
        return;
    }

    // Mid-scanline WX change after the window started: when the new WX
    // reaches its trigger position, hardware inserts one BG colour-0 pixel
    // (lowest priority) without popping the BG FIFO, shifting the rest of
    // the line one pixel to the right. The OBJ FIFO is popped normally.
    if (window_started_ && window_wx_pending_ && wx_at_trigger) {
        bg_glitch_pixel_pending_ = 1;
        window_wx_pending_ = 0;
    }

    // Sprite fetches: sorted by X (ties by OAM index), 6-dot fetch penalty.
    if ((lcdc_ & 0x02) != 0) {
        while (fetch_pos_ < fetch_count_) {
            const int s = fetch_order_[fetch_pos_];
            const int sx = int(line_oam_[s][1]) - 8;
            if (sx > int(pixel_x_)) break;
            last_sprite_fetch_oam_ = line_oam_index_[s];
            ++sprite_fetch_count_;
            ++fetch_pos_;
            start_sprite_fetch(s);
            stall_dots_ = 6;
            return;
        }
    }

    if (bg_fifo_count_ == 0) return;
    BgPixel bg;
    if (bg_glitch_pixel_pending_) {
        bg_glitch_pixel_pending_ = 0;
        bg = BgPixel{0, 0, 0};
    } else {
        bg = bg_fifo_[bg_fifo_head_];
        pop_bg();
    }
    ObjPixel obj;
    if (obj_fifo_count_ > 0) {
        obj = obj_fifo_[0];
        pop_obj();
    } else {
        obj = ObjPixel{};
    }
    uint8_t shade = 0;
    uint32_t out = mix_pixel(bg, obj, &shade);
    if (dmg_render_glitch_ && !lcd_first_frame_ && (line_ & 1)) {
        // DMG mid-frame LCD-off glitch frame: alternating black scanlines.
        out = 0xFF000000u;
    }
    framebuffer_[size_t(line_) * kWidth + pixel_x_] = out;
    sgb_shade_[size_t(line_) * kWidth + pixel_x_] = shade;
    ++pixel_x_;
    if (pixel_x_ >= kWidth) {
        mode3_length_ = int16_t(dot_ - kMode2End);
        set_mode(0);
        mode0_event_ = 1;
    }
}

void PPU::tick(int dots) {
    if (dots <= 0) return;
    if (!lcd_enabled()) {
        // While off the display holds the glitch/last picture for one frame,
        // then turns white. LY stays 0 and no PPU timing advances.
        lcd_off_dots_ += dots;
        if (lcd_off_held_ && lcd_off_dots_ >= 154 * 456) {  // 70224 base dots
            blank_framebuffer();
            lcd_off_held_ = 0;
            lcd_off_glitch_ = 0;
        }
        return;
    }
    int remaining = dots;
    while (remaining > 0) {
        if (line_ >= kHeight) {
            // VBlank lines 144..153: mode 1, fixed 456 dots each.
            int step = kCyclesPerLine - int(dot_);
            if (step > remaining) step = remaining;
            if (step <= 0) step = remaining;
            const int old_dot = int(dot_);
            dot_ = int16_t(dot_ + step);
            remaining -= step;
            advance_stat_write(step);
            advance_stat_delay(step);
            if (line_ == 153 && old_dot < 4 && int(dot_) >= 4) {
                refresh_lyc_match();
                update_stat_irq();
            }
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
            advance_stat_delay(step);
            if (dot_ >= kMode2End) begin_mode3();
            continue;
        }
        if (mode_ == 3) {
            // Advance an already-pending STAT delay before the dot step; a
            // mode-0 edge scheduled by this dot must not consume its own dot.
            advance_stat_delay(1);
            step_mode3_dot();
            --remaining;
            advance_stat_write(1);
            continue;
        }
        // HBlank: rest of the scanline after variable-length mode 3. On the
        // first line after LCD on the DMG scanline is 454 dots (2 dots
        // shorter HBlank; Mooneye lcdon_timing-GS, DMG-CPU-B netlist spec).
        const int line_len = line_length();
        int step = line_len - int(dot_);
        if (step > remaining) step = remaining;
        if (step <= 0) step = remaining;
        dot_ = int16_t(dot_ + step);
        remaining -= step;
        advance_stat_write(step);
        advance_stat_delay(step);
        if (dot_ >= line_len) {
            dot_ = int16_t(dot_ - line_len);
            advance_line();
        }
    }
}

void PPU::serialize(StateIO& s, bool legacy_round16) {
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
    s.value(window_started_);
    s.value(window_line_counted_);
    s.value(pixel_x_);
    s.value(first_pixel_dot_);
    s.value(stall_dots_);
    s.value(mode3_length_);
    s.value(stat_write_value_);
    s.value(stat_write_ticks_);

    // Pixel FIFO, fetcher latches and LCD quirk state (appended in round 7).
    s.value(bg_fifo_head_);
    s.value(bg_fifo_count_);
    s.value(bg_discard_);
    s.raw(bg_fifo_, sizeof(bg_fifo_));
    s.value(obj_fifo_count_);
    s.raw(obj_fifo_, sizeof(obj_fifo_));
    s.value(sprite_pending_valid_);
    s.value(sprite_pending_sx_);
    s.raw(sprite_pending_, sizeof(sprite_pending_));
    s.value(bg_fetcher_timer_);
    s.value(bg_fetch_window_);
    s.value(bg_fetch_offset_);
    s.value(win_fetch_offset_);
    s.value(bg_fetch_tile_);
    s.value(bg_fetch_attr_);
    s.value(bg_fetch_bank_);
    s.value(bg_fetch_lo_);
    s.value(bg_fetch_hi_);
    s.value(bg_fetch_row_addr_);
    s.value(lcd_first_frame_);
    s.value(lcd_off_glitch_);
    s.value(lcd_off_held_);
    s.value(dmg_render_glitch_);
    s.value(dmg_off_midframe_);
    s.value(lcd_off_dots_);

    s.raw(vram_, sizeof(vram_));
    s.raw(oam_, sizeof(oam_));
    s.raw(bg_cram_, sizeof(bg_cram_));
    s.raw(obj_cram_, sizeof(obj_cram_));
    s.raw(framebuffer_, sizeof(framebuffer_));
    s.raw(sgb_shade_, sizeof(sgb_shade_));
    s.raw(dmg_colors_, sizeof(dmg_colors_));

    // Round 16: latched WY condition and WX-glitch pixel pipeline state.
    if (legacy_round16) {
        if (s.reading()) {
            wy_triggered_ = (line_ < kHeight && line_ >= int(wy_)) ? 1 : 0;
            window_wx_pending_ = 0;
            bg_glitch_pixel_pending_ = 0;
        }
    } else {
        s.value(wy_triggered_);
        s.value(window_wx_pending_);
        s.value(bg_glitch_pixel_pending_);
    }
}

void PPU::serialize_round28(StateIO& s) {
    s.value(lyc_match_);
    s.value(stat_irq_delay_);
    s.value(stat_irq_delay_active_);
}

void PPU::reset_round28_state() {
    lyc_match_ = (lcd_enabled() && effective_ly() == lyc_) ? 1 : 0;
    stat_irq_delay_ = 0;
    stat_irq_delay_active_ = 0;
}

void PPU::deserialize_legacy(StateIO& s, int layout) {
    const bool has_scan = (layout == 32 || layout == 33 || layout == 4);
    const bool has_fifo = (layout == 33 || layout == 4);
    s.boolean(cgb_);
    if (layout == 1) {
        compat_ = false;
    } else {
        s.boolean(compat_);
    }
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
    if (layout == 1) {
        render_win_line_ = window_line_;
    } else {
        s.value(render_win_line_);
    }
    s.value(frame_complete_);
    s.value(mode0_event_);

    if (has_scan) {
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
        if (layout == 32) {
            uint8_t old_phase = 0;
            s.value(old_phase);  // removed in round 7 (dot parity in fetch step)
        }
        s.value(window_started_);
        s.value(window_line_counted_);
        s.value(pixel_x_);
        s.value(first_pixel_dot_);
        s.value(stall_dots_);
        s.value(mode3_length_);
        s.value(stat_write_value_);
        s.value(stat_write_ticks_);
    } else {
        scan_count_ = 0;
        scan_index_ = 0;
        std::memset(scan_sprites_, 0, sizeof(scan_sprites_));
        line_count_ = 0;
        std::memset(line_oam_, 0, sizeof(line_oam_));
        std::memset(line_oam_index_, 0, sizeof(line_oam_index_));
        std::memset(fetch_order_, 0, sizeof(fetch_order_));
        fetch_count_ = 0;
        fetch_pos_ = 0;
        sprite_fetch_count_ = 0;
        last_sprite_fetch_oam_ = 0xFF;
        bg_fetcher_step_ = 0;
        window_started_ = 0;
        window_line_counted_ = 0;
        pixel_x_ = 0;
        first_pixel_dot_ = int16_t(kMode2End + kMode3StartupDots);
        stall_dots_ = 0;
        mode3_length_ = kMode3BaseDots;
        stat_write_value_ = 0;
        stat_write_ticks_ = 0;
    }

    if (has_fifo) {
        s.value(bg_fifo_head_);
        s.value(bg_fifo_count_);
        s.value(bg_discard_);
        s.raw(bg_fifo_, sizeof(bg_fifo_));
        s.value(obj_fifo_count_);
        s.raw(obj_fifo_, sizeof(obj_fifo_));
        s.value(sprite_pending_valid_);
        s.value(sprite_pending_sx_);
        s.raw(sprite_pending_, sizeof(sprite_pending_));
        s.value(bg_fetcher_timer_);
        s.value(bg_fetch_window_);
        s.value(bg_fetch_offset_);
        s.value(win_fetch_offset_);
        s.value(bg_fetch_tile_);
        s.value(bg_fetch_attr_);
        s.value(bg_fetch_bank_);
        s.value(bg_fetch_lo_);
        s.value(bg_fetch_hi_);
        s.value(bg_fetch_row_addr_);
        s.value(lcd_first_frame_);
        s.value(lcd_off_glitch_);
        s.value(lcd_off_held_);
        s.value(dmg_render_glitch_);
        s.value(dmg_off_midframe_);
        s.value(lcd_off_dots_);
    } else {
        bg_fifo_head_ = 0;
        bg_fifo_count_ = 0;
        bg_discard_ = 0;
        std::memset(bg_fifo_, 0, sizeof(bg_fifo_));
        obj_fifo_count_ = 0;
        std::memset(obj_fifo_, 0, sizeof(obj_fifo_));
        sprite_pending_valid_ = 0;
        sprite_pending_sx_ = 0;
        std::memset(sprite_pending_, 0, sizeof(sprite_pending_));
        bg_fetcher_timer_ = 2;
        bg_fetch_window_ = 0;
        bg_fetch_offset_ = 0;
        win_fetch_offset_ = 0;
        bg_fetch_tile_ = 0;
        bg_fetch_attr_ = 0;
        bg_fetch_bank_ = 0;
        bg_fetch_lo_ = 0;
        bg_fetch_hi_ = 0;
        bg_fetch_row_addr_ = 0;
        lcd_first_frame_ = 0;
        lcd_off_glitch_ = 0;
        lcd_off_held_ = 0;
        dmg_render_glitch_ = 0;
        dmg_off_midframe_ = 0;
        lcd_off_dots_ = 0;
    }

    s.raw(vram_, sizeof(vram_));
    s.raw(oam_, sizeof(oam_));
    s.raw(bg_cram_, sizeof(bg_cram_));
    s.raw(obj_cram_, sizeof(obj_cram_));
    s.raw(framebuffer_, sizeof(framebuffer_));
    if (layout == 4) {
        s.raw(sgb_shade_, sizeof(sgb_shade_));
    } else {
        std::memset(sgb_shade_, 0, sizeof(sgb_shade_));
    }
    s.raw(dmg_colors_, sizeof(dmg_colors_));
    wy_triggered_ = (line_ < kHeight && line_ >= int(wy_)) ? 1 : 0;
    window_wx_pending_ = 0;
    bg_glitch_pixel_pending_ = 0;
}

}  // namespace polycore::gb
