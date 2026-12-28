#include "polycore/gb/gameboy.hpp"

#include <cstdio>
#include <cstring>
#include <string>

namespace polycore::gb {

GameBoy::GameBoy()
    : cpu_(*this),
      ppu_(this),
      apu_(this),
      timer_(this),
      serial_(this),
      joypad_(this) {
    serial_.set_device(&printer_);
    init_io();
}

GameBoy::~GameBoy() { disconnect_infrared(); }

void GameBoy::init_io() {
    wram_.assign(0x8000, 0x00);
    reset();
}

void GameBoy::reset() {
    const bool cart_cgb = cart_.loaded() && cart_.supports_cgb();
    if (sgb_hardware_) hardware_cgb_ = false;
    else if (requested_hardware_ == 2) hardware_cgb_ = true;
    else if (requested_hardware_ == 1) hardware_cgb_ = false;
    else hardware_cgb_ = cart_cgb;
    // A DMG cartridge on CGB hardware runs in DMG compatibility mode: DMG
    // palettes index CGB palette RAM, CGB CPU features stay disabled.
    dmg_compat_ = hardware_cgb_ && !cart_cgb;
    cgb_ = hardware_cgb_ && !dmg_compat_;
    double_speed_ = false;
    key1_prepare_ = 0;
    key0_ = 0;
    stop_switching_ = false;
    stop_wake_irq_mask_ = 0;
    sgb_.reset();
    sgb_.set_vram_source(ppu_.vram_data());
    std::memset(sgb_display_, 0, sizeof(sgb_display_));
    std::memset(sgb_frame_, 0, sizeof(sgb_frame_));
    reset_round22_state();
    reset_round29_state();
    reset_round30_state();
    reset_round33_state();
    reset_round35_state();
    reset_round36_state();
    rp_ = 0;
    ir_in_light_ = (ir_peer_ && (ir_peer_->rp_ & 1) != 0);

    // Boot ROM mapping: CGB hardware uses the 2304-byte CGB boot ROM, DMG
    // hardware the 256-byte DMG boot ROM. Without one: post-boot state.
    boot_enabled_ = false;
    boot_cgb_active_ = false;
    if (hardware_cgb_) {
        if (!cgb_boot_.empty()) {
            boot_enabled_ = true;
            boot_cgb_active_ = true;
        }
    } else if (!dmg_boot_.empty()) {
        boot_enabled_ = true;
    }
    // Without a boot ROM SGB commands work only when the host explicitly
    // switched SGB mode on; the default machine stays plain DMG.
    if (sgb_hardware_ && !boot_enabled_) sgb_.enable_without_boot();

    wram_.assign(0x8000, 0x00);
    std::memset(hram_, 0, sizeof(hram_));
    wram_bank_ = 0;  // SVBK bits 0-2: 0 selects bank 1 (post-boot $F8)
    if_ = boot_enabled_ ? 0x00 : 0x01;
    ie_ = 0x00;

    // Post-boot DMA register reads $FF on DMG (Pan Docs / Mooneye boot_hwio).
    // Power-on also starts at $FF (the register is uninitialized on hardware;
    // FF is the documented handoff value and avoids an OAM DMA in the boot
    // ROM just to leave $FF in the register).
    dma_source_ = 0xFF;
    dma_index_ = 0;
    dma_remaining_ = 0;
    dma_delay_ = 0;
    dma_restarting_ = false;

    hdma_source_ = 0x0000;
    hdma_dest_ = 0x8000;
    hdma_blocks_ = 0x7F;
    hdma_active_ = 0;
    hdma_gdma_ = 0;
    hdma_busy_ = 0;
    hdma_start_delay_ = 0;
    hdma_block_pos_ = 0;
    hdma_pause_ = 0;
    hdma_dot_accum_ = 0;
    hdma_oam_phase_ = 0;
    cpu_step_active_ = false;
    stalling_cpu_ = false;
    tick_count_ = 0;

    ppu_.reset(cgb_, dmg_compat_, !boot_enabled_);
    ppu_.set_double_speed(false);
    refresh_opri_priority_unlocked();
    apu_.set_cgb(cgb_);
    apu_.set_div_apu_level(false);
    apu_.reset();
    if (!boot_enabled_) apu_.apply_post_boot_state();
    // CGB hardware (also in DMG compatibility mode) uses the Color timer
    // model: TAC disable sends no TIMA tick (Pan Docs Timer Obscure
    // Behaviour). Derived from hardware_cgb_, no save-state field needed.
    timer_.set_cgb(hardware_cgb_);
    timer_.reset(!boot_enabled_);
    printer_.reset();
    serial_.set_cgb(cgb_);
    serial_.set_double_speed(false);
    serial_.reset();
    // Post-boot SC is $7E on DMG hardware and $7F on CGB hardware (also in
    // DMG compatibility mode: bit 0 reads 1, bit 1 is the CGB fast-clock bit).
    if (!boot_enabled_ && hardware_cgb_) serial_.write_sc(0x03);
    joypad_.reset();
    sync_sgb_buttons();
    if (boot_enabled_) cpu_.power_on_reset();
    else cpu_.reset(cgb_, dmg_compat_);
    instruction_count_ = 0;
    fs_prev_ = uint8_t((timer_.system_counter() >> 12) & 1);
    rewind_reset_to_current();
}

bool GameBoy::load_rom(std::vector<uint8_t> rom, std::string* error) {
    if (!cart_.load(std::move(rom), error)) {
        rom_checksum_ = 0;
        return false;
    }
    rom_checksum_ = state_checksum(cart_.rom().data(), cart_.rom().size());
    if (requested_hardware_ == 1 && cart_.cgb_only()) {
        cart_.unload();
        rom_checksum_ = 0;
        reset();
        if (error) *error = "CGB-only ROM requires CGB hardware";
        return false;
    }
    reset();
    return true;
}

bool GameBoy::set_boot_rom(std::vector<uint8_t> data, std::string* error) {
    if (data.empty()) {
        clear_boot_rom();
        return true;
    }
    if (data.size() == 0x100) {
        dmg_boot_ = std::move(data);
        return true;
    }
    if (data.size() == 0x900) {
        cgb_boot_ = std::move(data);
        return true;
    }
    if (error) *error = "unsupported boot ROM size (expected 256 bytes DMG or 2304 bytes CGB)";
    return false;
}

void GameBoy::clear_boot_rom() {
    dmg_boot_.clear();
    cgb_boot_.clear();
    boot_enabled_ = false;
}

bool GameBoy::set_hardware_mode(int mode, std::string* error) {
    if (mode < 0 || mode > 2) {
        if (error) *error = "invalid hardware mode (expected 0 auto, 1 DMG or 2 CGB)";
        return false;
    }
    if (mode == 1 && cart_.loaded() && cart_.cgb_only()) {
        if (error) *error = "CGB-only ROM requires CGB hardware";
        return false;
    }
    requested_hardware_ = uint8_t(mode);
    if (mode != 0) sgb_hardware_ = false;  // explicit DMG/CGB choice
    if (cart_.loaded()) reset();
    return true;
}

bool GameBoy::set_sgb(bool enabled, std::string* error) {
    (void)error;
    sgb_hardware_ = enabled;
    if (enabled) requested_hardware_ = 1;  // SGB hardware is DMG-based
    if (cart_.loaded()) reset();
    return true;
}

bool GameBoy::connect_infrared(GameBoy& other) {
    if (this == &other) return false;
    if (!is_cgb() || !other.is_cgb()) return false;
    disconnect_infrared();
    other.disconnect_infrared();
    ir_peer_ = &other;
    other.ir_peer_ = this;
    ir_inflight_count_ = 0;
    other.ir_inflight_count_ = 0;
    ir_in_light_ = (other.rp_ & 1) != 0;
    other.ir_in_light_ = (rp_ & 1) != 0;
    return true;
}

void GameBoy::disconnect_infrared() {
    if (ir_peer_) {
        if (ir_peer_->ir_peer_ == this) {
            ir_peer_->ir_peer_ = nullptr;
            ir_peer_->ir_in_light_ = false;
            ir_peer_->ir_inflight_count_ = 0;
            ir_peer_->ir_enable_wait_ = 0;
            ir_peer_->ir_light_run_ = 0;
            ir_peer_->ir_faded_ = false;
        }
        ir_peer_ = nullptr;
    }
    ir_in_light_ = false;
    ir_inflight_count_ = 0;
    ir_enable_wait_ = 0;
    ir_light_run_ = 0;
    ir_faded_ = false;
}

bool GameBoy::connect_huc3_ir(GameBoy& other) {
    if (this == &other || !cart_.loaded() || !other.cart_.loaded()) return false;
    if (cart_.mapper() != Mapper::HuC3 || other.cart_.mapper() != Mapper::HuC3) return false;
    disconnect_huc3_ir();
    other.disconnect_huc3_ir();
    huc3_ir_peer_ = &other;
    other.huc3_ir_peer_ = this;
    cart_.set_huc3_ir_peer(&other.cart_);
    other.cart_.set_huc3_ir_peer(&cart_);
    return true;
}

void GameBoy::disconnect_huc3_ir() {
    if (huc3_ir_peer_) {
        if (huc3_ir_peer_->huc3_ir_peer_ == this) {
            huc3_ir_peer_->huc3_ir_peer_ = nullptr;
            huc3_ir_peer_->cart_.set_huc3_ir_peer(nullptr);
        }
        huc3_ir_peer_ = nullptr;
    }
    cart_.set_huc3_ir_peer(nullptr);
}

void GameBoy::reset_round22_state() {
    ir_enable_wait_ = 0;
    ir_light_run_ = 0;
    ir_faded_ = false;
    ir_inflight_count_ = 0;
    for (IrEdge& e : ir_inflight_) e = IrEdge{};
}

void GameBoy::queue_infrared_edge(GameBoy& receiver, uint8_t level) {
    IrEdge edge;
    edge.delay = ir_delay_;
    edge.level = level ? 1 : 0;
    if (receiver.ir_inflight_count_ < kIrMaxEdges) {
        receiver.ir_inflight_[receiver.ir_inflight_count_++] = edge;
    } else {
        // Queue full: keep the newest edge in the last slot.
        receiver.ir_inflight_[kIrMaxEdges - 1] = edge;
    }
}

void GameBoy::tick_infrared_dot() {
    // Deliver queued LED edges whose delay expired (in order).
    int i = 0;
    while (i < ir_inflight_count_) {
        IrEdge& e = ir_inflight_[i];
        if (e.delay > 0) {
            --e.delay;
            if (e.delay > 0) {
                ++i;
                continue;
            }
        }
        // An edge with delay N arrives exactly N base clocks after it was
        // sent (delay 0 = on the next base clock).
        ir_in_light_ = e.level != 0;
        for (int j = i; j + 1 < ir_inflight_count_; ++j) {
            ir_inflight_[j] = ir_inflight_[j + 1];
        }
        --ir_inflight_count_;
        ir_inflight_[ir_inflight_count_] = IrEdge{};
    }
    if (ir_enable_wait_ > 0) --ir_enable_wait_;
    if (ir_in_light_ && ir_enabled() && ir_enable_wait_ == 0) {
        if (!ir_faded_ && ++ir_light_run_ >= uint32_t(kIrFadeCycles)) ir_faded_ = true;
    } else if (!ir_in_light_) {
        ir_light_run_ = 0;
        ir_faded_ = false;
    }
}

int GameBoy::step_instruction() {
    // HDMA/GDMA only blocks the CPU when it actually needs the bus. The
    // instruction runs normally until its next memory access is stalled
    // (see stall_cpu_bus()); internal cycles can pass while DMA owns VRAM.
    if (!cpu_.halted && !cpu_.locked && !cpu_.stopped()) ++instruction_count_;
    const uint64_t before = tick_count_;
    if (trace_enabled_) {
        trace_.clear();
        trace_after_access_ = false;
    }
    cpu_step_active_ = true;
    cpu_.step();
    cpu_step_active_ = false;
    return int(uint32_t((tick_count_ - before) * 4u));
}

int GameBoy::run_frame() {
    if (rewind_entries_.empty() && cart_.loaded()) rewind_capture(0, 0);
    const size_t sample_start = apu_.samples().size();
    ppu_.clear_frame_complete();
    int total = 0;
    while (!ppu_.frame_complete()) {
        // A locked CPU (undefined opcode) is a fatal stop.
        if (cpu_.locked) break;
        // The frame ends at the start of VBlank. If the LCD is off, no frame
        // completes, so cap the frame length at one nominal frame duration
        // in real time: kCyclesPerFrame CPU T-cycles at normal speed, twice
        // that in CGB double speed (one M-cycle is 2 dots instead of 4).
        const int limit = kCyclesPerFrame * (double_speed_ ? 2 : 1);
        if (total >= limit) break;
        total += step_instruction();
    }
    if (ppu_.frame_complete() && sgb_hardware_ && sgb_.active()) apply_sgb_frame();
    ppu_.clear_frame_complete();

    // Round 42: stable per-frame hashes and one complete snapshot per frame.
    // frame_hash covers the 160x144 ARGB framebuffer, pcm_hash the stereo
    // int16 samples produced during this frame (samples already pending from
    // earlier frames stay untouched and are not hashed again).
    frame_hash_ = hash_bytes(ppu_.framebuffer(), size_t(160 * 144) * sizeof(uint32_t));
    const auto& samples = apu_.samples();
    const size_t from = sample_start <= samples.size() ? sample_start : samples.size();
    const size_t count = samples.size() - from;
    pcm_hash_ = hash_bytes(count ? samples.data() + from : nullptr, count * sizeof(int16_t));
    rewind_capture(frame_hash_, pcm_hash_);
    return total;
}

void GameBoy::apply_sgb_frame() {
    const int count = 160 * 144;
    uint32_t* fb = ppu_.framebuffer();
    // Prototype OBJ_TRN reads the lower character-line OAM snapshot once per frame.
    sgb_.latch_obj_oam();
    switch (sgb_.mask_mode()) {
        case 1:  // Freeze: hold the last displayed SGB picture.
            std::memcpy(fb, sgb_display_, sizeof(sgb_display_));
            break;
        case 2:  // Blank screen (black).
            for (int i = 0; i < count; ++i) fb[i] = 0xFF000000u;
            break;
        case 3: {  // Color 0 (colour 0 of the shared palette).
            const uint32_t c = sgb_.color0_argb();
            for (int i = 0; i < count; ++i) fb[i] = c;
            break;
        }
        default:  // SGB colourisation active.
            sgb_.compose_frame_with_objects(ppu_.sgb_shades(), sgb_display_);
            std::memcpy(fb, sgb_display_, sizeof(sgb_display_));
            break;
    }
    // Round 48: full 256x224 composition (GB window at 48,40 plus border).
    sgb_.compose_full_frame(sgb_display_, sgb_frame_);
}

void GameBoy::set_button(uint8_t mask, bool pressed) {
    uint8_t b = sgb_hardware_ ? sgb_.player_buttons(0) : joypad_.buttons();
    if (pressed) b = uint8_t(b | mask);
    else b = uint8_t(b & ~mask);
    if (sgb_hardware_) {
        sgb_.set_player_buttons(0, b);
        sync_sgb_buttons();
    } else {
        joypad_.set_buttons(b);
    }
}

void GameBoy::set_sgb_player_buttons(int player, uint8_t mask) {
    sgb_.set_player_buttons(player, mask);
    if (sgb_hardware_) sync_sgb_buttons();
}

void GameBoy::sync_sgb_buttons() {
    if (!sgb_hardware_) return;
    const int player = sgb_.multiplayer_players() > 1 ? sgb_.active_player() : 0;
    joypad_.set_buttons(sgb_.player_buttons(player));
}

// ---------------------------------------------------------------------------
// Memory map
// ---------------------------------------------------------------------------

uint8_t GameBoy::read_wram(uint16_t addr) {
    // Covers C000-DFFF and echo E000-FDFF (same 8 KiB window).
    const uint16_t off = uint16_t(addr & 0x1FFF);
    int bank = 1;
    if (cgb_ && off >= 0x1000) bank = (wram_bank_ & 7) ? (wram_bank_ & 7) : 1;
    if (off < 0x1000) bank = 0;
    return wram_[size_t(bank) * 0x1000 + (off & 0x0FFF)];
}

void GameBoy::write_wram(uint16_t addr, uint8_t value) {
    const uint16_t off = uint16_t(addr & 0x1FFF);
    int bank = 1;
    if (cgb_ && off >= 0x1000) bank = (wram_bank_ & 7) ? (wram_bank_ & 7) : 1;
    if (off < 0x1000) bank = 0;
    wram_[size_t(bank) * 0x1000 + (off & 0x0FFF)] = value;
}

uint8_t GameBoy::read_io(uint8_t reg) {
    if (reg == 0x00) {
        uint8_t value = joypad_.read();
        if (sgb_hardware_ && sgb_.active() && sgb_.multiplayer_players() > 1 &&
            (value & 0x30) == 0x30) {
            // Both groups deselected: low nibble returns the player ID
            // (P1 = $xF, P2 = $xE, P3 = $xD, P4 = $xC).
            value = uint8_t((value & 0xF0) | (0x0F - (sgb_.active_player() & 3)));
        }
        return value;
    }
    if (reg == 0x01) return serial_.read_sb();
    if (reg == 0x02) return serial_.read_sc();
    if (reg == 0x76 || reg == 0x77) return apu_.read_pcm(reg);
    if (reg >= 0x04 && reg <= 0x07) return timer_.read(uint8_t(reg - 0x04));
    if (reg == 0x0F) return uint8_t(0xE0 | (if_ & 0x1F));
    if (reg >= 0x10 && reg <= 0x3F) return apu_.read(reg);
    if (ppu_.owns_register(reg)) return ppu_.read_reg(reg);

    switch (reg) {
        case 0x46:
            return dma_source_;
        case 0x4C:  // KEY0 (CGB only, write-only on hardware): 0xFF
            return 0xFF;
        case 0x4D:  // KEY1 (CGB only)
            return cgb_ ? uint8_t(0x7E | (key1_prepare_ & 1) | (double_speed_ ? 0x80 : 0))
                        : 0xFF;
        case 0x55:  // HDMA5 (CGB only)
            return cgb_ ? hdma5_status() : 0xFF;
        case 0x56: {  // RP infrared (CGB only)
            if (!cgb_) return 0xFF;
            uint8_t v = uint8_t(0x3C | (rp_ & 0xC1));
            const bool readable = (rp_ & 0xC0) == 0xC0;
            if (!(readable && ir_signal_visible())) v |= 0x02;
            return v;
        }
        case 0x70:  // SVBK (CGB only)
            return cgb_ ? uint8_t(0xF8 | (wram_bank_ & 7)) : 0xFF;
        default:
            return 0xFF;
    }
}

uint8_t GameBoy::hdma5_status() const {
    if (hdma_active_) return uint8_t(hdma_blocks_ & 0x7F);  // bit 7 = 0: active
    return uint8_t(0x80 | (hdma_blocks_ & 0x7F));           // bit 7 = 1: inactive
}

void GameBoy::write_io(uint8_t reg, uint8_t value) {
    if (reg == 0x00) {
        const uint8_t old_joyp = joypad_.read();
        joypad_.write(value);
        if (sgb_hardware_) {
            sgb_.write_joyp(old_joyp, value, boot_enabled_);
            sync_sgb_buttons();
        }
        return;
    }
    if (reg == 0x01) {
        serial_.write_sb(value);
        return;
    }
    if (reg == 0x02) {
        serial_.write_sc(value);
        return;
    }
    if (reg == 0x76 || reg == 0x77) return;  // PCM12/PCM34 are read-only
    if (reg >= 0x04 && reg <= 0x07) {
        if (reg == 0x04) {
            // Writing DIV resets the 16-bit counter; if the DIV-APU bit was
            // high this creates a falling edge and clocks the frame sequencer
            // immediately (Pan Docs).
            const int fs_bit = double_speed_ ? 13 : 12;
            const bool old_fs = ((timer_.system_counter() >> fs_bit) & 1) != 0;
            timer_.write(0, value);
            const uint8_t fs_now = uint8_t((timer_.system_counter() >> fs_bit) & 1);
            if (old_fs && !fs_now) apu_.clock_frame_sequencer();
            fs_prev_ = fs_now;
        } else {
            timer_.write(uint8_t(reg - 0x04), value);
        }
        return;
    }
    if (reg == 0x0F) {
        if_ = uint8_t(value & 0x1F);
        return;
    }
    if (reg >= 0x10 && reg <= 0x3F) {
        if (reg == 0x26) {
            // Frame-sequencer delay depends on the DIV APU bit at power-on.
            const int fs_bit = double_speed_ ? 13 : 12;
            apu_.set_div_apu_level(((timer_.system_counter() >> fs_bit) & 1) != 0);
        }
        apu_.write(reg, value);
        return;
    }
    if (ppu_.owns_register(reg)) {
        ppu_.write_reg(reg, value);
        return;
    }

    switch (reg) {
        case 0x46: {  // OAM DMA: cancels an active transfer and starts a new one
            // Mooneye oam_dma_restart: a write during an active transfer does
            // not release the OAM/bus lock. M0 (the write cycle) and M1 stay
            // blocked; the new transfer starts at M2. A fresh start leaves
            // M1 accessible (oam_dma_start). Both take 160 transfer M-cycles.
            const bool was_active = oam_dma_active();
            dma_source_ = value;
            dma_index_ = 0;
            dma_remaining_ = 160;
            // A CPU write happens inside the current M-cycle, whose closing
            // tick is not yet the DMA setup cycle: keep one extra setup cycle
            // so a CPU-initiated transfer lasts 1 + 160 M-cycles after the
            // write instruction (same contract as the host write path).
            dma_delay_ = uint8_t(cpu_step_active_ ? 2 : 1);
            dma_restarting_ = was_active;
            hdma_oam_phase_ = 0;
            ppu_.set_oam_dma_active(oam_dma_active());
            break;
        }
        case 0x4C:  // KEY0 (CGB only): bit 3 selects PGB mode
            if (hardware_cgb_) {
                key0_ = value;
                // SameBoy memory.c GB_IO_OPRI: (KEY0 & 8) keeps OPRI writes
                // effective in PGB mode even after the boot ROM is unmapped.
                refresh_opri_priority_unlocked();
            }
            break;
        case 0x4D:  // KEY1
            if (cgb_) key1_prepare_ = uint8_t(value & 1);
            break;
        case 0x51:  // HDMA1: source high
            if (cgb_) hdma_source_ = uint16_t((value << 8) | (hdma_source_ & 0x00F0));
            break;
        case 0x52:  // HDMA2: source low (low 4 bits ignored)
            if (cgb_) hdma_source_ = uint16_t((hdma_source_ & 0xFF00) | (value & 0xF0));
            break;
        case 0x53:  // HDMA3: dest high (bits 5-7 ignored; VRAM range 8000-9F00)
            if (cgb_) {
                hdma_dest_ = uint16_t(0x8000 | ((value & 0x1F) << 8) |
                                      (hdma_dest_ & 0x00F0));
            }
            break;
        case 0x54:  // HDMA4: dest low (low 4 bits ignored)
            if (cgb_) hdma_dest_ = uint16_t((hdma_dest_ & 0x9F00) | (value & 0xF0));
            break;
        case 0x56: {  // RP infrared (CGB only)
            if (!cgb_) break;
            const bool was_enabled = (rp_ & 0xC0) == 0xC0;
            const uint8_t old_led = uint8_t(rp_ & 1);
            rp_ = uint8_t(value & 0xC1);
            const bool now_enabled = (rp_ & 0xC0) == 0xC0;
            // Settle delay when enabling while a carrier is already present
            // (re-enable under light). A first enable from reset before any
            // light arrives stays immediately readable for old software.
            if (now_enabled && !was_enabled && ir_in_light_) {
                ir_enable_wait_ = uint16_t(kIrEnableDelay);
            }
            if (!now_enabled) {
                ir_enable_wait_ = 0;
                ir_light_run_ = 0;
                ir_faded_ = false;
            }
            const uint8_t new_led = uint8_t(rp_ & 1);
            if (ir_peer_ && new_led != old_led) queue_infrared_edge(*ir_peer_, new_led);
            break;
        }
        case 0x55: {  // HDMA5
            if (!cgb_) break;
            if (hdma_active_) {
                if (value & 0x80) {
                    // Restart an active HBlank transfer with the new length.
                    // The CPU cannot write HDMA5 while GDMA pauses it.
                    if (hdma_gdma_) break;
                    hdma_blocks_ = uint8_t(value & 0x7F);
                    hdma_active_ = 1;
                    hdma_gdma_ = 0;
                    hdma_busy_ = 0;
                    hdma_start_delay_ = 0;
                    hdma_block_pos_ = 0;
                    hdma_pause_ = 0;
                    hdma_dot_accum_ = 0;
                    if (!ppu_.lcd_enabled() || ppu_.in_mode0_now()) start_hdma_block();
                    break;
                }
                // Cancel HDMA; remaining blocks stay in hdma_blocks_.
                hdma_active_ = 0;
                hdma_busy_ = 0;
                hdma_gdma_ = 0;
                hdma_start_delay_ = 0;
                hdma_block_pos_ = 0;
                hdma_pause_ = 0;
                break;
            }
            hdma_blocks_ = uint8_t(value & 0x7F);
            if (value & 0x80) {
                hdma_active_ = 1;
                hdma_gdma_ = 0;
                hdma_busy_ = 0;
                // Starting in HBlank or with LCD off starts one block now;
                // otherwise the first block starts at the next HBlank.
                if (!ppu_.lcd_enabled() || ppu_.in_mode0_now()) {
                    start_hdma_block();
                }
            } else {
                // General-purpose DMA: transfers all blocks continuously, one
                // 16-byte block per 8 base M-cycles. The CPU stays paused for
                // 8 base M-cycles per block (16 CPU M-cycles in double speed).
                hdma_active_ = 1;
                hdma_gdma_ = 1;
                hdma_busy_ = 0;
                const uint32_t blocks = uint32_t(hdma_blocks_) + 1;
                if (blocks > 1) {
                    hdma_pause_ = uint16_t(hdma_pause_ + (blocks - 1) * 8u *
                                                             (double_speed_ ? 2u : 1u));
                }
                start_hdma_block();
            }
            break;
        }
        case 0x70:  // SVBK: raw 3-bit value, 0 selects bank 1
            if (cgb_) wram_bank_ = uint8_t(value & 7);
            break;
        default:
            break;
    }
}

uint8_t GameBoy::read(uint16_t addr) {
    // The CPU is blocked only at actual bus accesses while HDMA/GDMA owns
    // VRAM; debugger/test bus reads outside a CPU step never stall.
    if (cpu_step_active_ && !stalling_cpu_) stall_cpu_bus();
    if (trace_enabled_ && cpu_step_active_ && !stalling_cpu_) {
        trace_.push_back(uint32_t(addr));
        trace_after_access_ = true;
    }
    // During OAM DMA the DMA-owned bus returns 0xFF to the CPU. On DMG a
    // non-VRAM source blocks all memory except HRAM and FF46; on CGB only
    // the source bus (cartridge, VRAM or WRAM) conflicts. OAM is always
    // blocked as the DMA destination.
    if (dma_bus_conflict(addr)) return 0xFF;
    return read_raw(addr);
}

void GameBoy::write(uint16_t addr, uint8_t value) {
    if (cpu_step_active_ && !stalling_cpu_) stall_cpu_bus();
    if (trace_enabled_ && cpu_step_active_ && !stalling_cpu_) {
        trace_.push_back((1u << 30) | (uint32_t(value) << 16) | uint32_t(addr));
        trace_after_access_ = true;
    }
    // Writes to a DMA-conflicting region are ignored.
    if (dma_bus_conflict(addr)) return;
    write_raw(addr, value);
}

uint8_t GameBoy::read_raw(uint16_t addr) {
    if (boot_enabled_) {
        if (addr < 0x0100) return active_boot_rom()[addr];
        if (boot_cgb_active_ && addr >= 0x0200 && addr < 0x0900) {
            return active_boot_rom()[addr];
        }
    }
    if (addr < 0x8000) return cart_.read(addr);
    if (addr < 0xA000) return ppu_.read_vram(addr);
    if (addr < 0xC000) return cart_.read_ram(addr);
    if (addr < 0xFE00) return read_wram(addr);
    if (addr < 0xFEA0) return ppu_.cpu_read_oam(uint16_t(addr - 0xFE00));
    if (addr < 0xFF00) return ppu_.read_extra_oam(uint16_t(addr - 0xFEA0));
    if (addr < 0xFF80) return read_io(uint8_t(addr & 0x7F));
    if (addr < 0xFFFF) return hram_[addr - 0xFF80];
    return ie_;
}

void GameBoy::write_raw(uint16_t addr, uint8_t value) {
    if (addr == 0xFF50) {
        // Any non-zero write unmaps the boot ROM permanently until reset.
        if (boot_enabled_ && value != 0) {
            boot_enabled_ = false;
            // Round 35: after the boot ROM is unmapped OPRI writes no longer
            // change the active object priority (unless PGB/KEY0 bit 3).
            refresh_opri_priority_unlocked();
        }
        return;
    }
    if (addr < 0x8000) {
        cart_.write_control(addr, value);
        return;
    }
    if (addr < 0xA000) {
        ppu_.write_vram(addr, value);
        return;
    }
    if (addr < 0xC000) {
        cart_.write_ram(addr, value);
        return;
    }
    if (addr < 0xFE00) {
        write_wram(addr, value);
        return;
    }
    if (addr < 0xFEA0) {
        ppu_.write_oam(uint16_t(addr - 0xFE00), value);
        return;
    }
    if (addr < 0xFF00) {
        ppu_.write_extra_oam(uint16_t(addr - 0xFEA0), value);
        return;
    }
    if (addr < 0xFF80) {
        write_io(uint8_t(addr & 0x7F), value);
        return;
    }
    if (addr < 0xFFFF) {
        hram_[addr - 0xFF80] = value;
        return;
    }
    ie_ = value;
}

// ---------------------------------------------------------------------------
// Timing
// ---------------------------------------------------------------------------

void GameBoy::tick_dma() {
    if (dma_delay_ != 0) {
        --dma_delay_;
        // The restart lock lasts only through the startup delay; once the
        // delay reaches zero the normal active state keeps the bus blocked.
        if (dma_delay_ == 0) dma_restarting_ = false;
        return;
    }
    if (dma_remaining_ == 0) return;
    const uint16_t src = uint16_t((uint16_t(dma_source_) << 8) | dma_index_);
    uint8_t byte;
    if (src < 0x8000) {
        byte = read_raw(src);  // DMA reads bypass the bus conflict
    } else if (src < 0xA000) {
        // Round 36 MODEL VALUE: an OAM DMA whose source is VRAM is its own
        // bus master and is not blocked by the PPU's mode-3 CPU VRAM lock
        // (Pan Docs only says OAM DMA out-prioritizes the PPU; SameBoy's
        // vram_read skips the block for VRAM-source DMA). Use the raw PPU
        // bank read so the byte comes from the selected VRAM bank.
        byte = ppu_.read_vram_bank(ppu_.vram_bank(), uint16_t(src - 0x8000));
    } else if (src < 0xE000) {
        byte = read_raw(src);
    } else if (hardware_cgb_) {
        // CGB: sources in E000-FFFF are not usable and read $FF.
        byte = 0xFF;
    } else {
        // DMG: E000-FFFF mirror down by $2000 into WRAM; HRAM and IO cannot
        // be used as an OAM DMA source.
        byte = read_wram(uint16_t(src - 0x2000));
    }
    ppu_.dma_write_oam(dma_index_, byte);
    ++dma_index_;
    --dma_remaining_;
}

void GameBoy::start_hdma_block() {
    if (!hdma_active_ || hdma_busy_) return;
    hdma_busy_ = 1;
    hdma_start_delay_ = 1;  // first byte moves after the current access/tick
    hdma_block_pos_ = 0;
    hdma_dot_accum_ = 0;
    hdma_pause_ = 0;
}

void GameBoy::stall_cpu_bus() {
    if (stalling_cpu_) return;
    stalling_cpu_ = true;
    while (hdma_bus_owned()) tick();
    stalling_cpu_ = false;
}

void GameBoy::finish_hdma_block() {
    hdma_block_pos_ = 0;
    if (hdma_blocks_ == 0) {
        hdma_active_ = 0;
        hdma_busy_ = 0;
        hdma_gdma_ = 0;
        hdma_blocks_ = 0x7F;
        return;
    }
    --hdma_blocks_;
    if (hdma_gdma_) {
        // General-purpose DMA continues immediately with the next block.
        hdma_busy_ = 1;
        hdma_start_delay_ = 0;
        hdma_block_pos_ = 0;
    } else {
        // HBlank DMA waits for the next HBlank.
        hdma_busy_ = 0;
    }
}

void GameBoy::abort_hdma() {
    hdma_active_ = 0;
    hdma_busy_ = 0;
    hdma_gdma_ = 0;
    hdma_blocks_ = 0x7F;
    hdma_start_delay_ = 0;
    hdma_block_pos_ = 0;
    hdma_pause_ = 0;
}

void GameBoy::transfer_hdma_byte() {
    if (!hdma_active_ || !hdma_busy_) return;
    const uint16_t src = hdma_source_;
    const uint8_t byte = read_raw(src);  // HDMA bypasses the OAM-DMA conflict
    // Round 33: HDMA/OAM alias is a MODEL VALUE after SameBoy, not an
    // independently documented or measured hardware behavior (no Pan Docs
    // description exists). SameBoy memory.c GB_hdma_run: while OAM DMA is
    // active and dma_cycles_modulo == 2 (or always in CGB double speed), the
    // HDMA byte is also written to OAM at the low byte of the HDMA source
    // address. SameBoy's write_oam(gb, uint8_t addr, ...) bypasses PPU mode
    // blocking and routes low bytes >= 0xA0 into extra-OAM storage on CGB
    // revisions 0-D (ignored on revision E and DMG), so the alias uses
    // PPU::hdma_alias_write. The phase and revision rules are pinned by tests.
    if (oam_dma_active() && (double_speed_ || hdma_oam_phase_ == 2)) {
        ppu_.hdma_alias_write(uint8_t(src & 0xFF), byte);
    }
    ppu_.write_vram_bank(ppu_.vram_bank(), uint16_t(hdma_dest_ & 0x1FFF), byte);
    hdma_source_ = uint16_t(hdma_source_ + 1);
    const uint32_t next_dest = uint32_t(hdma_dest_) + 1;
    hdma_dest_ = uint16_t(next_dest);
    ++hdma_block_pos_;
    if (next_dest > 0x9FFF) {
        abort_hdma();
        return;
    }
    if (hdma_block_pos_ >= 16) finish_hdma_block();
}

void GameBoy::tick_hdma_dot() {
    // HDMA moves one byte every two base-clock dots, i.e. at a fixed
    // phase relative to the PPU dot clock (16 bytes per 32 dots).
    if (!hdma_active_ || !hdma_busy_) {
        hdma_dot_accum_ = 0;
        return;
    }
    if (++hdma_dot_accum_ < 2) return;
    hdma_dot_accum_ = 0;
    transfer_hdma_byte();
}

void GameBoy::tick_hdma(int base_cycles) {
    // Kept for compatibility with direct test callers: emulate the per-tick
    // byte pacing when called explicitly outside tick().
    if (!hdma_active_ || !hdma_busy_) return;
    for (int d = 0; d < base_cycles; ++d) tick_hdma_dot();
}

void GameBoy::cpu_stop() {
    // A stale joypad edge from before STOP must not end the halt immediately.
    joypad_.take_wake_edge();
    stop_wake_irq_mask_ = 0;
    // Pan Docs STOP chart (stop_diagram.svg, Lior Halphon) / SameBoy
    // sm83_cpu.c stop():
    // 1. Button held and selected in JOYP? (low nibble != 0xF)
    //    - interrupt pending: 1-byte STOP, mode unchanged, DIV not reset,
    //      no speed switch; the next CPU check handles the pending request.
    //    - else: 2-byte STOP, HALT mode, DIV not reset, no speed switch;
    //      the CPU sleeps like HALT and wakes on an enabled interrupt.
    // 2. Otherwise a speed switch was requested via KEY1 bit 0?
    //    - no switch, no pending: 2-byte STOP mode, DIV reset, low-power halt
    //      that only a joypad line going low ends.
    //    - no switch, pending: 1-byte STOP mode (padding not fetched), DIV
    //      reset, still low-power halt until joypad ("zombie mode").
    //    - switch, no pending: 2-byte, DIV reset, speed flips, KEY1.0 clears
    //      and the HALT-like pause (32770 M-cycles MODEL VALUE, see
    //      kSpeedSwitchPauseMCycles) starts; an enabled interrupt ends it.
    //    - switch, pending, IME=1: 1-byte, no pause, DIV reset, speed flips,
    //      KEY1.0 clears; the interrupt is dispatched next.
    //    - switch, pending, IME=0: the chart says the CPU glitches
    //      non-deterministically; MODEL VALUE: SameBoy path (1-byte, no pause,
    //      DIV reset, speed flips, KEY1.0 clears, next opcode is the padding).
    const bool exit_by_joyp = (joypad_.read() & 0x0F) != 0x0F;
    const bool speed_switch = cgb_ && (key1_prepare_ & 1) && !exit_by_joyp;
    const bool interrupt_pending = pending_interrupts() != 0;
    if (exit_by_joyp) {
        stop_switching_ = false;
        if (interrupt_pending) {
            cpu_.stop_halt = false;
            cpu_.stop_wait = 0;
            cpu_.halted = false;
        } else {
            // HALT mode: peripherals keep running and the next enabled
            // interrupt wakes the CPU normally (HALT semantics).
            cpu_.stop_halt = false;
            cpu_.stop_wait = 0;
            cpu_.halted = true;
        }
        ppu_.leave_cpu_stop();
        return;
    }
    // STOP mode and speed-switch branches reset DIV. The reset can trigger
    // the TIMA falling-edge increment if the selected bit was high and clocks
    // the frame sequencer through the DIV-APU edge.
    const int fs_bit = double_speed_ ? 13 : 12;
    const bool old_fs = ((timer_.system_counter() >> fs_bit) & 1) != 0;
    timer_.write(0, 0);
    if (old_fs) apu_.clock_frame_sequencer();
    fs_prev_ = 0;
    if (speed_switch) {
        stop_switching_ = !interrupt_pending;
        double_speed_ = !double_speed_;
        serial_.set_double_speed(double_speed_);
        ppu_.set_double_speed(double_speed_);
        key1_prepare_ = 0;
        const int new_fs_bit = double_speed_ ? 13 : 12;
        fs_prev_ = uint8_t((timer_.system_counter() >> new_fs_bit) & 1);
        if (interrupt_pending) {
            // CGB STOP pending + IME=0 + KEY1.0=1 (MODEL VALUE, SameBoy
            // path): kStopPendingSpeedSwitchPauseMCycles = 0, no pause, the
            // padding byte stays as the next opcode (round 46, MODEL.md).
            cpu_.stop_wait = uint16_t(CPU::kStopPendingSpeedSwitchPauseMCycles);
            cpu_.stop_halt = false;
            cpu_.halted = false;
        } else {
            cpu_.begin_stop_wait(kSpeedSwitchPauseMCycles);
        }
    } else {
        stop_switching_ = false;
        cpu_.begin_stop_halt();
    }
    // Round 36: capture the frozen CGB video-memory locks at STOP entry
    // (Pan Docs CGB "STOP pause": mode 0/1 black, mode 2 BG without sprites,
    // mode 3 unaffected). DMG freezes the whole PPU in tick() instead.
    if (cpu_.stopped()) ppu_.enter_cpu_stop(hardware_cgb_);
    else ppu_.leave_cpu_stop();
}

void GameBoy::cpu_stop_wait_done() {
    ppu_.leave_cpu_stop();
    if (!stop_switching_) return;
    stop_switching_ = false;
    if (cgb_) {
        // The speed already flipped at STOP; the pause ends here and the CPU
        // resumes in the new speed. Timer/DIV are still 0 (frozen).
        const int fs_bit = double_speed_ ? 13 : 12;
        fs_prev_ = uint8_t((timer_.system_counter() >> fs_bit) & 1);
    }
}

bool GameBoy::stop_wake_requested() {
    // Low-power STOP is terminated only by one of P10-P13 going low, i.e. a
    // joypad falling edge / selected button line. Interrupts (serial, timer,
    // PPU, joypad IF) do not wake STOP on their own; they stay pending in IF
    // and are handled after the joypad wake (SameBoy stop mode, Pan Docs).
    if (joypad_.take_wake_edge()) {
        stop_wake_irq_mask_ = 0;
        ppu_.leave_cpu_stop();
        return true;
    }
    return false;
}

void GameBoy::tick() {
    if (trace_enabled_ && cpu_step_active_ && !stalling_cpu_) {
        if (trace_after_access_) {
            trace_after_access_ = false;
        } else {
            trace_.push_back(2u << 30);
        }
    }
    // Round 36: if STOP was left without going through the wake path (host
    // clearing the CPU stop flag), release the frozen CGB STOP locks too.
    if (!cpu_.stopped()) ppu_.leave_cpu_stop();
    // One CPU M-cycle. In normal speed this is 4 base clocks (4.194304 MHz);
    // in CGB double speed the CPU runs twice as fast while PPU and APU keep
    // running at base clock speed.
    const int base_cycles = double_speed_ ? 2 : 4;
    ++tick_count_;
    // Low-power STOP (stop_halt) freezes timer, DIV, frame sequencer and the
    // internal serial clock in both modes. The CGB speed-switch pause is a
    // HALT-style countdown after leaving STOP: timer, DIV, frame sequencer and
    // serial keep running there (SameBoy 0x20008 countdown, TCAGBD timer
    // measurement); the PPU/APU keep their base-clock cadence on CGB.
    const bool low_power_stop = cpu_.stop_halt;
    // DMG STOP low-power halt freezes the PPU and APU; on CGB the LCD keeps
    // running (with or without a speed switch) and only the CPU pauses.
    const bool dmg_stop_freeze = !hardware_cgb_ && cpu_.stop_halt;
    ppu_.set_oam_dma_active(oam_dma_active());

    if (serial_.has_pending_activity()) {
        // Round 40: low-power STOP halts the system clock and oscillator, so
        // an internal-clock serial transfer freezes; only the SIO external
        // clock keeps shifting (Nintendo GB Programming Manual p.23; SameBoy
        // timers_run returns while stopped, GB_serial_set_data_bit still
        // shifts). HALT and the speed-switch pause (stop_wait) run serial
        // normally.
        if (low_power_stop) serial_.tick_stopped(4);
        else serial_.tick(4);
    }

    // Base-clock cycle within this M-cycle at which a DIV-APU falling edge
    // occurs (0 = none). The frame sequencer edge is applied at that exact
    // point in the APU tick instead of at the start of the M-cycle.
    int fs_edge_pre = -1;
    if (!low_power_stop) {
        const uint16_t counter_before = timer_.system_counter();
        timer_.tick(4);
        const int fs_bit = double_speed_ ? 13 : 12;
        const uint8_t fs_now = uint8_t((timer_.system_counter() >> fs_bit) & 1);
        if (fs_prev_ && !fs_now) {
            int edge_tick = 0;
            for (int k = 1; k <= 4; ++k) {
                const uint8_t before = uint8_t(((uint16_t)(counter_before + k - 1) >> fs_bit) & 1);
                const uint8_t after = uint8_t(((uint16_t)(counter_before + k) >> fs_bit) & 1);
                if (before && !after) {
                    edge_tick = k;
                    break;
                }
            }
            if (edge_tick == 0) edge_tick = 4;
            // In double speed the timer advances 4 CPU clocks while the APU
            // advances 2 base-clock cycles per M-cycle.
            fs_edge_pre = double_speed_ ? (edge_tick + 1) / 2 : edge_tick;
            if (fs_edge_pre < 1) fs_edge_pre = 1;
            if (fs_edge_pre > base_cycles) fs_edge_pre = base_cycles;
        }
        fs_prev_ = fs_now;
    }

    // Startup delay: the M-cycle that performed the HDMA5 write (or saw the
    // mode 0 edge) only finishes the current access; bytes start next tick.
    bool skip_hdma = false;
    if (hdma_start_delay_ != 0) {
        --hdma_start_delay_;
        skip_hdma = true;
    }
    // Advance PPU and HDMA per base-clock dot so HDMA byte writes land on
    // their exact dot boundary and are visible to the pixel fetcher at once.
    // Time-based cartridge peripherals (camera capture, tilt, HuC3 IR) advance
    // every M-cycle. The printer's 30 Hz print cadence runs in base clocks.
    // Cartridge time-based peripherals run in base clocks: in double speed
    // one M-cycle is only 2 base clocks, so tick them every second M-cycle
    // (tick_count_ is incremented above; deterministic and phase-stable).
    if (!double_speed_ || (tick_count_ & 1u) == 0) cart_.tick();
    if (printer_.printing()) printer_.tick(base_cycles);
    const bool ir_active = cgb_ && (ir_peer_ != nullptr || ir_inflight_count_ > 0 ||
                                    ir_enable_wait_ != 0 || ir_in_light_ || ir_faded_ ||
                                    ir_light_run_ != 0);
    for (int d = 0; d < base_cycles; ++d) {
        if (!dmg_stop_freeze) ppu_.tick(1);
        // The IR receiver runs at the base-clock rate, independent of the
        // CPU speed mode.
        if (ir_active) tick_infrared_dot();
        if (oam_dma_active()) hdma_oam_phase_ = uint8_t((hdma_oam_phase_ + 1) & 3);
        else hdma_oam_phase_ = 0;
        // HBlank HDMA pauses while the CPU is halted or in low-power STOP
        // (Pan Docs; SameBoy GB_hdma_run runs only in CPU run mode).
        if (!skip_hdma && !((cpu_.halted || cpu_.stop_halt) && !hdma_gdma_)) {
            tick_hdma_dot();
        }
    }
    const bool mode0 = dmg_stop_freeze ? false : ppu_.take_mode0_event();
    if (mode0 && hdma_active_ && !hdma_gdma_ && !cpu_.halted && !cpu_.stop_halt) {
        start_hdma_block();
        // The HBlank edge was seen at the end of this M-cycle; the startup
        // M-cycle is already over, so transfer starts with the next tick.
        hdma_start_delay_ = 0;
        if (!skip_hdma) hdma_dot_accum_ = 0;
    }
    if (!dmg_stop_freeze) {
        const size_t audio_before = apu_.samples().size();
        if (fs_edge_pre >= 0) {
            apu_.tick(fs_edge_pre);
            apu_.clock_frame_sequencer();
            apu_.tick(base_cycles - fs_edge_pre);
        } else {
            apu_.tick(base_cycles);
        }
        sgb_.mix_audio(base_cycles, apu_.samples(), audio_before);
    }

    // OAM DMA transfers one byte per M-cycle, at the M-cycle boundary, and
    // is paused while the CPU is in HALT or STOP low-power mode.
    if (dma_remaining_ != 0 && !cpu_.halted && !cpu_.stopped()) tick_dma();
    ppu_.set_oam_dma_active(oam_dma_active());
}

// ---------------------------------------------------------------------------
// Save-states, battery RAM
// ---------------------------------------------------------------------------

uint32_t GameBoy::state_checksum(const uint8_t* data, size_t len) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < len; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
}

namespace {

constexpr uint8_t kStateRomTag[4] = {'R', 'O', 'M', '1'};

// New states end with "ROM1" + uint32 ROM hash right before the final
// 4-byte state checksum. Old v1-v5 blobs without the tag remain loadable as
// legacy conversions and leave only the trailing checksum.
bool has_rom_trailer(const std::vector<uint8_t>& blob) {
    return blob.size() >= 28 &&
           std::memcmp(blob.data() + blob.size() - 12, kStateRomTag, 4) == 0;
}

size_t state_trailing_bytes(const std::vector<uint8_t>& blob) {
    return has_rom_trailer(blob) ? 12 : 4;
}

}  // namespace

void GameBoy::serialize(StateIO& s, bool round12_v5, bool legacy_mbc5_rumble,
                        bool legacy_round16, bool legacy_round19) {
    cart_.serialize(s, legacy_mbc5_rumble);
    cpu_.serialize(s);
    ppu_.serialize(s, legacy_round16);
    if (round12_v5) {
        apu_.serialize_round12_v5(s);
    } else {
        apu_.serialize(s);
    }
    timer_.serialize(s);
    serial_.serialize(s);
    joypad_.serialize(s);

    s.vector(wram_);
    s.raw(hram_, sizeof(hram_));
    s.value(wram_bank_);
    s.value(if_);
    s.value(ie_);
    s.boolean(cgb_);
    s.boolean(hardware_cgb_);
    s.boolean(dmg_compat_);
    s.value(requested_hardware_);
    s.boolean(boot_enabled_);
    s.boolean(boot_cgb_active_);
    s.boolean(double_speed_);
    s.value(key1_prepare_);

    s.value(dma_source_);
    s.value(dma_index_);
    s.value(dma_remaining_);
    s.value(dma_delay_);

    s.value(hdma_source_);
    s.value(hdma_dest_);
    s.value(hdma_blocks_);
    s.value(hdma_active_);
    s.value(hdma_gdma_);
    s.value(hdma_busy_);
    s.value(hdma_start_delay_);
    s.value(hdma_block_pos_);
    s.value(hdma_pause_);
    s.value(hdma_dot_accum_);

    s.value(fs_prev_);

    // Round 8: SGB host state, STOP switch flag and GBC IR port.
    s.boolean(sgb_hardware_);
    sgb_.serialize(s, legacy_round16);
    s.raw(sgb_display_, sizeof(sgb_display_));
    s.boolean(stop_switching_);
    s.value(rp_);
    s.boolean(ir_in_light_);

    // Round 19: monotonic rumble output transition counter. Appended at the
    // end of the v5 body so older v5 blobs (shorter) stay loadable and the
    // fixed offsets used by the frontend graphics snapshot parser do not move.
    if (legacy_round19) {
        if (s.reading()) cart_.set_rumble_event_count(0);
    } else {
        uint32_t rumble_events = cart_.rumble_event_count();
        s.value(rumble_events);
        if (s.reading() && s.ok()) cart_.set_rumble_event_count(rumble_events);
    }

    // Round 23: versioned extension block ("GB23", version 1, payload
    // length) appended after the unchanged v5 body. Its payload is the old
    // GB22 payload plus ir_delay_ and the SGB OBJ OAM snapshot. GB22 v1 and
    // pre-round-22 v5 blobs are still accepted; the frontend's fixed v5
    // offsets and checksum layout keep working.
    if (s.reading()) {
        // Round 33: reset the GB27 v6-only Timer cycle-B byte before any
        // extension payload is read; serialize_round33 overwrites it for v6,
        // older extension blocks and pre-GB22 v5 states keep it at 0.
        timer_.reset_round33_state();
        reset_round35_state();
        reset_round36_state();
        reset_round43_state();
        // Round 45: v10 restores tick_count_; old states start from 0.
        tick_count_ = 0;
        sgb_.reset_round48_state();
        std::memset(sgb_frame_, 0, sizeof(sgb_frame_));
        // Round 50: v12 restores the MBC6 toggle phase and camera frame.
        cart_.reset_round50_state();
        const size_t rem = s.remaining();
        const size_t pos = s.position();
        const std::vector<uint8_t>& buf = s.data();
        const bool tag27 = rem >= 12 && buf.size() >= pos + 12 &&
                           std::memcmp(buf.data() + pos, "GB27", 4) == 0;
        const bool tag23 = rem >= 12 && buf.size() >= pos + 12 &&
                           std::memcmp(buf.data() + pos, "GB23", 4) == 0;
        const bool tag22 = rem >= 12 && buf.size() >= pos + 12 &&
                           std::memcmp(buf.data() + pos, "GB22", 4) == 0;
        if (tag27 || tag23 || tag22) {
            uint32_t tag = 0, ver = 0, len = 0;
            s.value(tag);
            s.value(ver);
            s.value(len);
            // Round 36 bumped GB27 to v8 (v7 payload + CGB STOP lock byte);
            // round 43 bumped it to v9 (v8 payload + OAM DMA restart flag);
            // round 45 bumps it to v10 (v9 payload + uint64 tick_count_);
            // round 48 to v11 (SGB state); round 50 to v12 (MBC6 toggle
            // phase + camera frame index). v1-v11, GB23 v1, GB22 v1 and
            // pre-extension v5 remain loadable.
            const bool ver_ok = tag27 ? (ver >= 1 && ver <= 12) : (ver == 1);
            if (!s.ok() || !ver_ok || len > s.remaining()) {
                s.fail();
                return;
            }
            std::vector<uint8_t> payload(len);
            if (len > 0) s.raw(payload.data(), len);
            if (!s.ok()) return;
            StateIO ext = StateIO::reader(std::move(payload));
            if (tag27) {
                if (ver >= 12) {
                    // GB27 v12 = v11 payload + MBC6 toggle/camera frame tail.
                    serialize_round50(ext);
                } else if (ver >= 11) {
                    // GB27 v11 = v10 payload + SGB receiver/palette/border state.
                    serialize_round48(ext);
                } else if (ver >= 10) {
                    // GB27 v10 = v9 payload + uint64 tick_count_.
                    serialize_round44(ext);
                } else if (ver == 9) {
                    // GB27 v9 = v8 payload + OAM DMA restart flag.
                    serialize_round43(ext);
                } else if (ver == 8) {
                    // GB27 v8 = v7 payload + CGB STOP lock byte.
                    serialize_round36(ext);
                    reset_round43_state();
                } else if (ver == 7) {
                    // GB27 v7 = v6 payload + OPRI priority latch + KEY0.
                    serialize_round35(ext);
                } else if (ver == 6) {
                    // GB27 v6 = v5 payload + Timer cycle-B byte; its OPRI
                    // register was applied immediately, so reset_round35_state
                    // restored the effective latch from opri_ above.
                    serialize_round33(ext);
                    ppu_.reset_round35_state();
                    key0_ = 0;
                } else if (ver == 5) {
                    // GB27 v5 has no Timer cycle-B byte (reset above).
                    serialize_round31(ext);
                } else if (ver == 4) {
                    serialize_round30(ext);
                    reset_round31_state();
                } else if (ver == 3) {
                    // GB27 v3 has no STOP wake-mask byte.
                    serialize_round29(ext);
                    reset_round30_state();
                    reset_round31_state();
                } else if (ver == 2) {
                    // GB27 v2 has no APU clock-phase/STOP mask bytes.
                    serialize_round28(ext);
                    reset_round29_state();
                    reset_round30_state();
                    reset_round31_state();
                } else {
                    // Old GB27 v1 states have no round-28/29/30/31 timing fields.
                    serialize_round27(ext);
                    reset_round28_state();
                    reset_round29_state();
                    reset_round30_state();
                    reset_round31_state();
                }
            } else if (tag23) {
                serialize_round23(ext);
                // Old GB23 states have no round-27/28/29/30/31 field tail.
                reset_round27_state();
                reset_round28_state();
                reset_round29_state();
                reset_round30_state();
                reset_round31_state();
                ppu_.reset_round35_state();
                key0_ = 0;
                reset_round43_state();
            } else {
                serialize_round22(ext);
                // Old GB22 states have no round-23/27/28/29/30/31 fields; do not
                // leak the previous machine's OAM snapshot into the state.
                sgb_.reset_round23_state();
                reset_round27_state();
                reset_round28_state();
                reset_round29_state();
                reset_round30_state();
                reset_round31_state();
                ppu_.reset_round35_state();
                key0_ = 0;
                reset_round43_state();
            }
            if (!ext.ok() || ext.remaining() != 0) {
                s.fail();
                return;
            }
        } else {
            // Pre-round-22 v5 state: reset all extension-only fields.
            cart_.reset_round22_state();
            reset_round22_state();
            sgb_.reset_round22_extensions();
            sgb_.reset_round23_state();
            reset_round27_state();
            reset_round28_state();
            reset_round29_state();
            reset_round30_state();
            reset_round31_state();
            ppu_.reset_round35_state();
            key0_ = 0;
            reset_round43_state();
        }
    } else {
        StateIO ext;
        serialize_round50(ext);
        std::vector<uint8_t> payload = ext.take();
        uint32_t tag = 0x37324247u;  // "GB27"
        uint32_t ver = 12;  // Round 50: MBC6 toggle + camera frame tail
        uint32_t len = uint32_t(payload.size());
        s.value(tag);
        s.value(ver);
        s.value(len);
        if (!payload.empty()) s.raw(payload.data(), payload.size());
    }
}

void GameBoy::serialize_round22(StateIO& s) {
    cart_.serialize_round22(s);
    sgb_.serialize_round22(s);
    s.value(ir_enable_wait_);
    s.value(ir_light_run_);
    s.boolean(ir_faded_);
    uint8_t count = uint8_t(ir_inflight_count_);
    s.value(count);
    if (s.reading()) {
        if (!s.ok() || count > kIrMaxEdges) {
            s.fail();
            return;
        }
        ir_inflight_count_ = count;
    }
    for (int i = 0; i < int(count); ++i) {
        s.value(ir_inflight_[i].delay);
        s.value(ir_inflight_[i].level);
        s.value(ir_inflight_[i].reserved);
    }
}

void GameBoy::serialize_round23(StateIO& s) {
    serialize_round22(s);
    s.value(ir_delay_);
    sgb_.serialize_round23(s);
}

void GameBoy::reset_round27_state() {
    cart_.reset_round27_state();
    printer_.reset_extension_state();
    serial_.restore_device_state(false, 0);
}

void GameBoy::serialize_round27(StateIO& s) {
    serialize_round23(s);
    cart_.serialize_round27(s);
    printer_.serialize(s);
    uint8_t pending = serial_.device_pending() ? 1 : 0;
    uint8_t in_byte = serial_.device_in_byte();
    s.value(pending);
    s.value(in_byte);
    if (s.reading() && s.ok()) {
        if (pending > 1) {
            s.fail();
            return;
        }
        serial_.restore_device_state(pending != 0, in_byte);
    }
}

void GameBoy::serialize_round28(StateIO& s) {
    serialize_round27(s);
    ppu_.serialize_round28(s);
    apu_.serialize_round28(s);
    s.value(hdma_oam_phase_);
}

void GameBoy::reset_round28_state() {
    ppu_.reset_round28_state();
    apu_.reset_round28_state();
    hdma_oam_phase_ = 0;
}

void GameBoy::serialize_round29(StateIO& s) {
    serialize_round28(s);
    apu_.serialize_round29(s);
}

void GameBoy::reset_round29_state() {
    apu_.reset_round29_state();
}

void GameBoy::serialize_round30(StateIO& s) {
    serialize_round29(s);
    // Pending STOP wake sources are part of the STOP model state (persisted
    // since v4 so a state saved inside a low-power STOP resumes exactly).
    s.value(stop_wake_irq_mask_);
}

void GameBoy::reset_round30_state() {
    stop_wake_irq_mask_ = 0;
}

void GameBoy::serialize_round31(StateIO& s) {
    serialize_round30(s);
    ppu_.serialize_round31(s);
}

void GameBoy::reset_round31_state() {
    ppu_.reset_round31_state();
}

void GameBoy::serialize_round33(StateIO& s) {
    serialize_round31(s);
    timer_.serialize_round33(s);
}

void GameBoy::reset_round33_state() {
    timer_.reset_round33_state();
}

void GameBoy::serialize_round35(StateIO& s) {
    serialize_round33(s);
    ppu_.serialize_round35(s);
    s.value(key0_);
}

void GameBoy::reset_round35_state() {
    ppu_.reset_round35_state();
    key0_ = 0;
}

void GameBoy::serialize_round36(StateIO& s) {
    serialize_round35(s);
    ppu_.serialize_round36(s);
}

void GameBoy::reset_round36_state() {
    ppu_.reset_round36_state();
}

void GameBoy::serialize_round43(StateIO& s) {
    serialize_round36(s);
    s.boolean(dma_restarting_);
}

void GameBoy::reset_round43_state() {
    dma_restarting_ = false;
}

void GameBoy::serialize_round44(StateIO& s) {
    serialize_round43(s);
    // Round 45: cartridge base-clock tick phase survives save/load so a
    // restored double-speed state has no 1-M-cycle tick offset.
    s.value(tick_count_);
}

void GameBoy::serialize_round48(StateIO& s) {
    serialize_round44(s);
    sgb_.serialize_round48(s);
}

void GameBoy::reset_round48_state() {
    sgb_.reset_round48_state();
    std::memset(sgb_frame_, 0, sizeof(sgb_frame_));
}

void GameBoy::serialize_round50(StateIO& s) {
    serialize_round48(s);
    cart_.serialize_round50(s);
}

void GameBoy::reset_round50_state() {
    cart_.reset_round50_state();
}

void GameBoy::deserialize_legacy(StateIO& s, int layout) {
    cart_.deserialize_legacy(s, layout);
    cpu_.deserialize_legacy(s, layout);
    ppu_.deserialize_legacy(s, layout);
    apu_.deserialize_legacy(s, layout);
    timer_.serialize(s);
    serial_.serialize(s);
    joypad_.deserialize_legacy(s, layout);

    s.vector(wram_);
    s.raw(hram_, sizeof(hram_));
    s.value(wram_bank_);
    s.value(if_);
    s.value(ie_);
    s.boolean(cgb_);
    if (layout == 1) {
        hardware_cgb_ = cgb_;
        dmg_compat_ = false;
        requested_hardware_ = cgb_ ? 2 : 1;
        boot_enabled_ = false;
        boot_cgb_active_ = false;
    } else {
        s.boolean(hardware_cgb_);
        s.boolean(dmg_compat_);
        s.value(requested_hardware_);
        s.boolean(boot_enabled_);
        s.boolean(boot_cgb_active_);
    }
    s.boolean(double_speed_);
    s.value(key1_prepare_);

    s.value(dma_source_);
    s.value(dma_index_);
    s.value(dma_remaining_);
    s.value(dma_delay_);

    s.value(hdma_source_);
    s.value(hdma_dest_);
    s.value(hdma_blocks_);
    s.value(hdma_active_);
    if (layout == 32 || layout == 33 || layout == 4) {
        s.value(hdma_gdma_);
        s.value(hdma_busy_);
        s.value(hdma_start_delay_);
        s.value(hdma_block_pos_);
    } else {
        hdma_gdma_ = 0;
        hdma_busy_ = 0;
        hdma_start_delay_ = 0;
        hdma_block_pos_ = 0;
    }
    if (layout == 1) {
        hdma_pause_ = 0;
        hdma_dot_accum_ = 0;
    } else {
        s.value(hdma_pause_);
        if (layout == 33 || layout == 4) {
            s.value(hdma_dot_accum_);
        } else {
            hdma_dot_accum_ = 0;
        }
    }
    s.value(fs_prev_);

    if (layout == 4) {
        s.boolean(sgb_hardware_);
        sgb_.serialize(s, true);
        s.raw(sgb_display_, sizeof(sgb_display_));
        s.boolean(stop_switching_);
        s.value(rp_);
        s.boolean(ir_in_light_);
    } else {
        sgb_hardware_ = false;
        sgb_.reset();
        std::memset(sgb_display_, 0, sizeof(sgb_display_));
        stop_switching_ = false;
        rp_ = 0;
        ir_in_light_ = false;
    }
    // v1-v4 layouts predate the rumble transition counter and round 22 state.
    cart_.set_rumble_event_count(0);
    ir_enable_wait_ = 0;
    ir_light_run_ = 0;
    ir_faded_ = false;
    ir_inflight_count_ = 0;
    for (IrEdge& e : ir_inflight_) e = IrEdge{};
    reset_round28_state();
    reset_round29_state();
    reset_round30_state();
    reset_round31_state();
    reset_round33_state();
    reset_round35_state();
    reset_round36_state();
    reset_round43_state();
}

std::vector<uint8_t> GameBoy::save_state() {
    StateIO s;
    uint32_t magic = kStateMagic;
    uint32_t version = kStateVersion;
    uint32_t rom_banks = uint32_t(cart_.rom_banks());
    uint32_t ram_size = uint32_t(cart_.ram().size());
    s.value(magic);
    s.value(version);
    s.value(rom_banks);
    s.value(ram_size);
    serialize(s);
    uint8_t rom_tag[4] = {'R', 'O', 'M', '1'};
    s.raw(rom_tag, sizeof(rom_tag));
    uint32_t rom_sum = rom_checksum_;
    s.value(rom_sum);
    const std::vector<uint8_t>& body = s.data();
    uint32_t sum = state_checksum(body.data(), body.size());
    s.value(sum);
    return s.take();
}

bool GameBoy::load_state(const std::vector<uint8_t>& data, std::string* error) {
    auto fail = [&](const std::string& msg) {
        if (error) *error = msg;
        return false;
    };
    if (data.size() < 24) return fail("save-state is too small");

    StateIO check = StateIO::reader(data);
    uint32_t magic = 0;
    uint32_t version = 0;
    uint32_t rom_banks = 0;
    uint32_t ram_size = 0;
    check.value(magic);
    check.value(version);
    check.value(rom_banks);
    check.value(ram_size);
    if (!check.ok() || magic != kStateMagic) return fail("not a PolyCore GB save-state");
    if (version == 0 || version > kStateVersion) {
        return fail("unsupported save-state version " + std::to_string(version) +
                    " (expected " + std::to_string(kStateVersion) + ")");
    }
    if (!cart_.loaded() || rom_banks != cart_.rom_banks() || ram_size != cart_.ram().size()) {
        return fail("save-state does not match the loaded cartridge");
    }

    // Verify the checksum before touching any machine state.
    const size_t body_len = data.size() - 4;
    uint32_t stored_sum = 0;
    std::memcpy(&stored_sum, data.data() + body_len, 4);
    if (state_checksum(data.data(), body_len) != stored_sum) {
        return fail("save-state checksum mismatch");
    }

    // States written by the current core carry the ROM hash in a trailer.
    // Reject a state from another ROM before any machine member is touched.
    if (has_rom_trailer(data)) {
        uint32_t stored_rom = 0;
        std::memcpy(&stored_rom, data.data() + data.size() - 8, 4);
        if (stored_rom != rom_checksum_) {
            char msg[160];
            std::snprintf(msg, sizeof(msg),
                          "save-state belongs to a different ROM (state checksum %08x, "
                          "current ROM checksum %08x)",
                          stored_rom, rom_checksum_);
            return fail(msg);
        }
    }

    auto apply_v5 = [&](const std::vector<uint8_t>& blob, bool round12_v5,
                        bool legacy_mbc5_rumble, bool legacy_round16,
                        bool legacy_round19) -> bool {
        StateIO s = StateIO::reader(blob);
        uint32_t m = 0, v = 0, rb = 0, rs = 0;
        s.value(m);
        s.value(v);
        s.value(rb);
        s.value(rs);
        serialize(s, round12_v5, legacy_mbc5_rumble, legacy_round16, legacy_round19);
        // A valid layout consumes the body exactly, leaving only the trailer
        // (new states) or the final checksum (legacy states). This also
        // rejects trailing garbage and distinguishes the known v5 layouts:
        // round-12 v5 is 40 bytes shorter (DAC fade block), the pre-round-15
        // MBC5-rumble layout lacks the explicit motor-state byte on MBC5
        // rumble cartridges, and pre-round-19 blobs lack the trailing rumble
        // transition counter.
        if (!s.ok() || wram_.size() != 0x8000 ||
            s.remaining() != state_trailing_bytes(blob)) {
            return false;
        }
        apu_.set_cgb(cgb_);
        serial_.set_cgb(cgb_);
        serial_.set_double_speed(double_speed_);
        ppu_.set_oam_dma_active(oam_dma_active());
        // Round 34: timer hardware model follows the restored hardware_cgb_
        // (available in v5 body and legacy layouts); no new state field.
        timer_.set_cgb(hardware_cgb_);
        return true;
    };
    auto boot_rom_missing = [&]() {
        return boot_enabled_ && (boot_cgb_active_ ? cgb_boot_.empty() : dmg_boot_.empty());
    };
    const bool rumble_before = cart_.rumble_active();
    auto finalize_restore = [&]() {
        // Round 34: timer hardware model follows the restored hardware_cgb_
        // (stored in the v5 body and all legacy layouts); no new state field.
        timer_.set_cgb(hardware_cgb_);
        // Round 44: STAT delay length follows the restored speed mode.
        ppu_.set_double_speed(double_speed_);
        serial_.set_double_speed(double_speed_);
        // Round 42: a public load replaces the machine state, so the rewind
        // history is cleared and seeded with the loaded state. An internal
        // load inside rewind_back/forward keeps the ring and its cursor.
        if (!rewind_restoring_) rewind_reset_to_current();
        // Round 35: the OPRI unlock condition is derived from boot_enabled_
        // (body) and KEY0 (v7 tail, 0 for legacy states).
        refresh_opri_priority_unlocked();
        // stop_wake_irq_mask_ is restored by the GB27 v4 tail; legacy paths
        // reset it through reset_round30_state().
        cart_.restore_rumble_state(rumble_before);
        // A restored IR receiver keeps its saved raw light level; if the
        // still-coupled peer's LED differs now, schedule one resync edge.
        if (ir_peer_ && ir_inflight_count_ == 0) {
            const bool peer_led = (ir_peer_->rp_ & 1) != 0;
            if (peer_led != ir_in_light_) ir_peer_->queue_infrared_edge(*this, peer_led ? 1 : 0);
        }
    };

    if (version == kStateVersion) {
        const std::vector<uint8_t> backup = save_state();
        struct V5Attempt { bool round12; bool legacy_mbc5; bool legacy_round16; bool legacy_round19; };
        V5Attempt attempts[16];
        for (int i = 0; i < 16; ++i) {
            attempts[i] = {(i & 1) != 0, (i & 2) != 0, (i & 4) != 0, (i & 8) != 0};
        }
        for (int i = 0; i < 16; ++i) {
            if (i > 0 && !apply_v5(backup, false, false, false, false)) return fail("corrupt save-state");
            if (!apply_v5(data, attempts[i].round12, attempts[i].legacy_mbc5,
                          attempts[i].legacy_round16, attempts[i].legacy_round19)) {
                continue;
            }
            if (boot_rom_missing()) {
                apply_v5(backup, false, false, false, false);
                boot_enabled_ = false;
                return fail("save-state requires the boot ROM that was active when saving");
            }
            finalize_restore();
            return true;
        }
        if (!apply_v5(backup, false, false, false, false)) return fail("corrupt save-state");
        return fail("corrupt save-state");
    }

    // Save-state versions 1-4: convert the old layouts into the current
    // v5 field layout. Version 3 had three layouts without a version bump;
    // try them by exact consumed size (round 7, round 6, rounds 3-5).
    int layouts[3] = {0, 0, 0};
    int layout_count = 0;
    if (version == 1) layouts[layout_count++] = 1;
    else if (version == 2) layouts[layout_count++] = 2;
    else if (version == 4) layouts[layout_count++] = 4;
    else {
        layouts[layout_count++] = 33;
        layouts[layout_count++] = 32;
        layouts[layout_count++] = 31;
    }

    const std::vector<uint8_t> backup = save_state();
    for (int i = 0; i < layout_count; ++i) {
        if (i > 0 && !apply_v5(backup, false, false, false, false)) return fail("corrupt save-state");
        StateIO s = StateIO::reader(data);
        uint32_t m = 0, v = 0, rb = 0, rs = 0;
        s.value(m);
        s.value(v);
        s.value(rb);
        s.value(rs);
        deserialize_legacy(s, layouts[i]);
        if (!s.ok() || wram_.size() != 0x8000 ||
            s.remaining() != state_trailing_bytes(data)) {
            continue;
        }
        if (boot_enabled_ && (boot_cgb_active_ ? cgb_boot_.empty() : dmg_boot_.empty())) {
            if (!apply_v5(backup, false, false, false, false)) return fail("corrupt save-state");
            boot_enabled_ = false;
            return fail("save-state requires the boot ROM that was active when saving");
        }
        apu_.set_cgb(cgb_);
        serial_.set_cgb(cgb_);
        serial_.set_double_speed(double_speed_);
        ppu_.set_oam_dma_active(oam_dma_active());
        finalize_restore();
        return true;
    }
    if (!apply_v5(backup, false, false, false, false)) return fail("corrupt save-state");
    return fail("corrupt save-state");
}

void GameBoy::connect_serial(GameBoy& other) {
    // Serial::kDefaultLinkDelay (8 T-cycles = 2 M-cycles) remains an
    // explicitly documented ESTIMATE (round 33): no source gives a measured
    // cable latency in T-cycles, so 8 T is a modelling choice, not a hardware
    // value (see Serial::kDefaultLinkDelay).
    if (!serial_cable_delay_explicit_) serial_.set_cable_delay(Serial::kDefaultLinkDelay);
    if (!other.serial_cable_delay_explicit_) {
        other.serial_.set_cable_delay(Serial::kDefaultLinkDelay);
    }
    serial_.connect(&other.serial_);
}

void GameBoy::connect_serial_ring(std::initializer_list<GameBoy*> devices) {
    std::vector<Serial*> ports;
    for (GameBoy* gb : devices) {
        if (!gb) continue;
        if (!gb->serial_cable_delay_explicit_) {
            gb->serial_.set_cable_delay(Serial::kDefaultLinkDelay);
        }
        ports.push_back(&gb->serial_);
    }
    Serial::connect_ring(ports);
}

std::vector<uint8_t> GameBoy::save_ram() { return cart_.export_save_ram(); }

bool GameBoy::load_save_ram(const std::vector<uint8_t>& data) {
    return cart_.import_save_ram(data);
}

// ---------------------------------------------------------------------------
// Round 42/43 rewind ring buffer (delta snapshots)
// ---------------------------------------------------------------------------

namespace {

constexpr size_t kRewindPage = GameBoy::kRewindPageSize;

// Round 46 LZ4-style block compression for keyframes and delta payloads
// (rewind delta format v2). The ring is host/core state and is not part of
// the save-state, so the GB27 v10 save-state layout is unchanged.
// Token byte: high nibble = literal length (0..15, 15 extends with 0xFF
// bytes), low nibble = match length - 4 (0..15, 15 extends the same way).
// A sequence is: token, literals, then (unless the block ends) 2-byte
// little-endian match offset (1..65535) followed by the match bytes copied
// with overlap. The last sequence has no offset. A match is at least 4
// bytes; worst-case expansion is ~1.5% on incompressible data.
inline uint32_t lz_hash4(const uint8_t* p) {
    uint32_t v = uint32_t(p[0]) | (uint32_t(p[1]) << 8) |
                 (uint32_t(p[2]) << 16) | (uint32_t(p[3]) << 24);
    return (v * 2654435761u) >> 18;  // 14-bit table index
}

void rle_compress(const std::vector<uint8_t>& in, std::vector<uint8_t>& out) {
    out.clear();
    const size_t n = in.size();
    out.reserve(n / 2 + 16);
    constexpr size_t kHashSize = 1u << 14;
    std::vector<int32_t> table(kHashSize, -1);
    auto put_length = [&](size_t extra) {
        while (extra >= 255) {
            out.push_back(255);
            extra -= 255;
        }
        out.push_back(uint8_t(extra));
    };
    auto emit_sequence = [&](size_t lit_start, size_t lit_len, size_t offset,
                             size_t match_len) {
        const size_t lit_nibble = lit_len < 15 ? lit_len : 15;
        const size_t match_code = match_len >= 4 ? match_len - 4 : 0;
        const size_t match_nibble = match_code < 15 ? match_code : 15;
        out.push_back(uint8_t((lit_nibble << 4) | match_nibble));
        if (lit_len >= 15) put_length(lit_len - 15);
        if (lit_len) {
            out.insert(out.end(), in.begin() + std::ptrdiff_t(lit_start),
                       in.begin() + std::ptrdiff_t(lit_start + lit_len));
        }
        out.push_back(uint8_t(offset & 0xFF));
        out.push_back(uint8_t((offset >> 8) & 0xFF));
        if (match_code >= 15) put_length(match_code - 15);
    };
    size_t anchor = 0;
    size_t pos = 0;
    while (pos + 4 <= n) {
        const uint32_t h = lz_hash4(in.data() + pos);
        const int32_t prev = table[h];
        table[h] = int32_t(pos);
        if (prev >= 0 && size_t(prev) < pos && pos - size_t(prev) <= 65535 &&
            std::memcmp(in.data() + size_t(prev), in.data() + pos, 4) == 0) {
            size_t match_len = 4;
            while (pos + match_len < n &&
                   in[size_t(prev) + match_len] == in[pos + match_len]) {
                ++match_len;
            }
            emit_sequence(anchor, pos - anchor, pos - size_t(prev), match_len);
            const size_t end = pos + match_len;
            for (size_t k = pos + 1; k + 4 <= end; ++k) {
                table[lz_hash4(in.data() + k)] = int32_t(k);
            }
            pos = end;
            anchor = end;
        } else {
            ++pos;
        }
    }
    // Final literal-only sequence (no offset).
    const size_t lit_len = n - anchor;
    const size_t lit_nibble = lit_len < 15 ? lit_len : 15;
    out.push_back(uint8_t(lit_nibble << 4));
    if (lit_len >= 15) put_length(lit_len - 15);
    if (lit_len) {
        out.insert(out.end(), in.begin() + std::ptrdiff_t(anchor), in.end());
    }
}

// Decodes an LZ block. Returns false on any truncated/invalid sequence, an
// offset outside the decoded output or when the output would exceed max_out.
bool rle_decompress(const uint8_t* data, size_t len, size_t max_out,
                    std::vector<uint8_t>& out) {
    out.clear();
    size_t i = 0;
    while (i < len) {
        const uint8_t token = data[i++];
        size_t lit_len = token >> 4;
        if (lit_len == 15) {
            size_t extra = 0;
            while (true) {
                if (i >= len) return false;
                const uint8_t b = data[i++];
                extra += b;
                if (b != 255) break;
                if (extra > max_out) return false;
            }
            lit_len += extra;
        }
        if (lit_len > len - i || lit_len > max_out - out.size()) return false;
        out.insert(out.end(), data + i, data + i + lit_len);
        i += lit_len;
        if (i >= len) break;  // final literal sequence
        if (len - i < 2) return false;
        const size_t offset = size_t(data[i]) | (size_t(data[i + 1]) << 8);
        i += 2;
        if (offset == 0 || offset > out.size()) return false;
        size_t match_len = size_t(token & 0x0F) + 4;
        if ((token & 0x0F) == 15) {
            size_t extra = 0;
            while (true) {
                if (i >= len) return false;
                const uint8_t b = data[i++];
                extra += b;
                if (b != 255) break;
                if (extra > max_out) return false;
            }
            match_len += extra;
        }
        if (match_len > max_out - out.size()) return false;
        size_t src = out.size() - offset;
        out.resize(out.size() + match_len);
        for (size_t k = 0; k < match_len; ++k) {
            out[out.size() - match_len + k] = out[src + k];
        }
    }
    return true;
}

size_t rewind_delta_raw_limit(size_t state_size) {
    const size_t pages = (state_size + kRewindPage - 1) / kRewindPage;
    return pages * (kRewindPage + 8);
}

void append_u32(std::vector<uint8_t>& out, uint32_t value) {
    const uint8_t bytes[4] = {uint8_t(value & 0xFF), uint8_t((value >> 8) & 0xFF),
                              uint8_t((value >> 16) & 0xFF), uint8_t((value >> 24) & 0xFF)};
    out.insert(out.end(), bytes, bytes + 4);
}

// Encodes the changed 256-byte pages of `next` relative to `prev` as runs:
// u32 first_page, u32 page_count, then page_count full 256-byte pages.
// The full snapshot size may change between entries (APU sample queue);
// pages beyond the shorter snapshot are compared against zero padding.
void encode_rewind_delta(const std::vector<uint8_t>& prev,
                         const std::vector<uint8_t>& next,
                         std::vector<uint8_t>& out) {
    out.clear();
    const size_t next_size = next.size();
    const size_t prev_size = prev.size();
    const size_t pages = (next_size + kRewindPage - 1) / kRewindPage;
    auto page_differs = [&](size_t page) {
        const size_t start = page * kRewindPage;
        if (start + kRewindPage <= next_size && start + kRewindPage <= prev_size) {
            return std::memcmp(next.data() + start, prev.data() + start, kRewindPage) != 0;
        }
        for (size_t i = 0; i < kRewindPage; ++i) {
            const size_t idx = start + i;
            const uint8_t a = idx < next_size ? next[idx] : 0;
            const uint8_t b = idx < prev_size ? prev[idx] : 0;
            if (a != b) return true;
        }
        return false;
    };
    size_t page = 0;
    while (page < pages) {
        if (!page_differs(page)) {
            ++page;
            continue;
        }
        size_t run = 1;
        while (page + run < pages && page_differs(page + run)) ++run;
        append_u32(out, uint32_t(page));
        append_u32(out, uint32_t(run));
        for (size_t p = page; p < page + run; ++p) {
            const size_t start = p * kRewindPage;
            const size_t available = start < next_size ? std::min(kRewindPage, next_size - start) : 0;
            if (available > 0) out.insert(out.end(), next.begin() + std::ptrdiff_t(start),
                                          next.begin() + std::ptrdiff_t(start + available));
            out.insert(out.end(), kRewindPage - available, uint8_t(0));
        }
        page += run;
    }
}

}  // namespace

uint64_t GameBoy::hash_bytes(const void* data, size_t len) {
    // FNV-1a 64-bit (offset basis 14695981039346656037, prime 1099511628211).
    const uint8_t* p = static_cast<const uint8_t*>(data);
    uint64_t h = 14695981039346656037ull;
    for (size_t i = 0; i < len; ++i) {
        h ^= p[i];
        h *= 1099511628211ull;
    }
    return h;
}

bool GameBoy::rewind_materialize_entry(int index, std::vector<uint8_t>& out) const {
    if (index < 0 || index >= int(rewind_entries_.size())) return false;
    int key = index;
    while (key >= 0 && !rewind_entries_[size_t(key)].is_keyframe) --key;
    if (key < 0) return false;
    const RewindEntry& first = rewind_entries_[size_t(key)];
    if (!rle_decompress(first.keyframe.data(), first.keyframe.size(), first.state_size, out) ||
        out.size() != first.state_size) {
        return false;
    }
    std::vector<uint8_t> raw;
    for (int i = key + 1; i <= index; ++i) {
        const RewindEntry& entry = rewind_entries_[size_t(i)];
        if (entry.is_keyframe) {
            if (!rle_decompress(entry.keyframe.data(), entry.keyframe.size(),
                                entry.state_size, out) ||
                out.size() != entry.state_size) {
                return false;
            }
            continue;
        }
        // Delta format v2: byte-RLE compressed page runs (u32 first_page,
        // u32 page_count, page_count 256-byte pages). A truncated or corrupt
        // delta stream fails cleanly here.
        if (!rle_decompress(entry.delta.data(), entry.delta.size(),
                            rewind_delta_raw_limit(entry.state_size), raw)) {
            return false;
        }
        // Resize first: shrinking keeps the prefix and drops the tail; growing
        // zero-fills the bytes beyond the previous snapshot (page padding).
        out.resize(entry.state_size);
        const std::vector<uint8_t>& delta = raw;
        size_t pos = 0;
        while (pos + 8 <= delta.size()) {
            uint32_t page = 0, run = 0;
            std::memcpy(&page, delta.data() + pos, 4);
            std::memcpy(&run, delta.data() + pos + 4, 4);
            pos += 8;
            const size_t payload = size_t(run) * kRewindPage;
            if (payload > delta.size() - pos) return false;
            for (uint32_t r = 0; r < run; ++r) {
                const size_t dst = (size_t(page) + r) * kRewindPage;
                if (dst >= out.size()) continue;
                const size_t count = std::min(kRewindPage, out.size() - dst);
                std::memcpy(out.data() + dst, delta.data() + pos + size_t(r) * kRewindPage, count);
            }
            pos += payload;
        }
        if (pos != delta.size()) return false;
    }
    return out.size() == rewind_entries_[size_t(index)].state_size;
}

void GameBoy::rewind_pop_front_promote() {
    if (rewind_entries_.empty()) return;
    if (rewind_entries_.size() >= 2) {
        // The new front must be a keyframe: materialize it from the old front
        // keyframe plus its own delta. The following entries stay valid
        // because their deltas are relative to this (unchanged) state.
        std::vector<uint8_t> full;
        if (rewind_materialize_entry(1, full)) {
            RewindEntry& next = rewind_entries_[1];
            rle_compress(full, next.keyframe);
            next.delta.clear();
            next.is_keyframe = true;
            next.state_size = full.size();
        }
    }
    rewind_entries_.pop_front();
}

void GameBoy::rewind_enforce_budget() {
    const int max_entries = rewind_capacity_ + 1;
    // Trim oldest entries first, but never drop the current state.
    while (int(rewind_entries_.size()) > max_entries && rewind_cursor_ > 0) {
        rewind_pop_front_promote();
        --rewind_cursor_;
    }
    // If the current state is the oldest entry, drop newest future entries.
    while (int(rewind_entries_.size()) > max_entries) {
        rewind_entries_.pop_back();
    }
    // Hard memory cap: evict the oldest entries (or future entries when the
    // cursor is at the oldest entry) until the ring fits the budget.
    while (rewind_entries_.size() > 1 && rewind_memory_bytes() > kRewindMaxMemoryBytes) {
        if (rewind_cursor_ > 0) {
            rewind_pop_front_promote();
            --rewind_cursor_;
        } else {
            rewind_entries_.pop_back();
        }
    }
}

void GameBoy::rewind_reset_to_current() {
    rewind_entries_.clear();
    rewind_last_state_ = std::vector<uint8_t>();
    rewind_cursor_ = -1;
    frame_hash_ = 0;
    pcm_hash_ = 0;
    // No cartridge loaded (constructor / power-on without ROM): nothing to
    // snapshot yet; run_frame()/load_rom() seed the ring once a ROM exists.
    if (!cart_.loaded()) return;
    rewind_capture(0, 0);
}

void GameBoy::rewind_capture(uint64_t frame_hash, uint64_t pcm_hash) {
    // Running a new frame after a rewind abandons the old future branch.
    if (rewind_cursor_ >= 0) {
        while (int(rewind_entries_.size()) > rewind_cursor_ + 1) {
            rewind_entries_.pop_back();
        }
    }
    std::vector<uint8_t> full = save_state();
    RewindEntry entry;
    entry.state_size = full.size();
    entry.state_hash = hash_bytes(full.data(), full.size());
    entry.frame_hash = frame_hash;
    entry.pcm_hash = pcm_hash;
    int delta_count = 0;
    for (auto it = rewind_entries_.rbegin(); it != rewind_entries_.rend(); ++it) {
        if (it->is_keyframe) break;
        ++delta_count;
    }
    const bool keyframe = rewind_entries_.empty() ||
                          delta_count + 1 >= kRewindKeyframeInterval;
    if (keyframe) {
        entry.is_keyframe = true;
        rle_compress(full, entry.keyframe);
    } else {
        std::vector<uint8_t> raw_delta;
        encode_rewind_delta(rewind_last_state_, full, raw_delta);
        rle_compress(raw_delta, entry.delta);
    }
    rewind_last_state_.assign(full.begin(), full.end());
    rewind_entries_.push_back(std::move(entry));
    rewind_cursor_ = int(rewind_entries_.size()) - 1;
    rewind_enforce_budget();
}

bool GameBoy::rewind_restore_entry(int index) {
    std::vector<uint8_t> full;
    if (!rewind_materialize_entry(index, full)) return false;
    rewind_restoring_ = true;
    std::string error;
    const bool ok = load_state(full, &error);
    rewind_restoring_ = false;
    if (!ok) return false;
    rewind_cursor_ = index;
    rewind_last_state_.assign(full.begin(), full.end());
    frame_hash_ = rewind_entries_[size_t(rewind_cursor_)].frame_hash;
    pcm_hash_ = rewind_entries_[size_t(rewind_cursor_)].pcm_hash;
    rewind_enforce_budget();
    return true;
}

int GameBoy::set_rewind_length(int frames) {
    if (frames < kRewindMinFrames) frames = kRewindMinFrames;
    if (frames > kRewindMaxFrames) frames = kRewindMaxFrames;
    rewind_capacity_ = frames;
    rewind_enforce_budget();
    return rewind_capacity_;
}

int GameBoy::rewind_back(int frames) {
    if (frames <= 0 || rewind_cursor_ <= 0) return 0;
    int target = rewind_cursor_ - frames;
    if (target < 0) target = 0;
    const int actual = rewind_cursor_ - target;
    if (actual <= 0 || !rewind_restore_entry(target)) return 0;
    return actual;
}

int GameBoy::rewind_forward(int frames) {
    if (frames <= 0 || rewind_cursor_ < 0) return 0;
    const int last = int(rewind_entries_.size()) - 1;
    if (rewind_cursor_ >= last) return 0;
    int target = rewind_cursor_ + frames;
    if (target > last) target = last;
    const int actual = target - rewind_cursor_;
    if (actual <= 0 || !rewind_restore_entry(target)) return 0;
    return actual;
}

size_t GameBoy::rewind_entry_delta_size(int index) const {
    if (index < 0 || index >= int(rewind_entries_.size())) return 0;
    const RewindEntry& entry = rewind_entries_[size_t(index)];
    return entry.is_keyframe ? 0 : entry.delta.size();
}

bool GameBoy::rewind_truncate_delta(int index, size_t keep_bytes) {
    if (index < 0 || index >= int(rewind_entries_.size())) return false;
    RewindEntry& entry = rewind_entries_[size_t(index)];
    if (entry.is_keyframe) return false;
    if (keep_bytes > entry.delta.size()) return false;
    entry.delta.resize(keep_bytes);
    return true;
}

size_t GameBoy::rewind_memory_bytes() const {
    if (rewind_entries_.empty()) return 0;
    // Payload bytes of keyframes and deltas, entry metadata and the full
    // snapshot kept as the delta base for the next capture.
    size_t total = rewind_last_state_.capacity();
    for (const RewindEntry& entry : rewind_entries_) {
        total += entry.keyframe.size() + entry.delta.size() + sizeof(RewindEntry);
    }
    return total;
}

uint64_t GameBoy::rewind_hash() const {
    if (rewind_cursor_ < 0 || rewind_cursor_ >= int(rewind_entries_.size())) return 0;
    return rewind_entries_[size_t(rewind_cursor_)].state_hash;
}

uint64_t GameBoy::rewind_frame_hash() const {
    if (rewind_cursor_ < 0 || rewind_cursor_ >= int(rewind_entries_.size())) return 0;
    return rewind_entries_[size_t(rewind_cursor_)].frame_hash;
}

uint64_t GameBoy::rewind_pcm_hash() const {
    if (rewind_cursor_ < 0 || rewind_cursor_ >= int(rewind_entries_.size())) return 0;
    return rewind_entries_[size_t(rewind_cursor_)].pcm_hash;
}

}  // namespace polycore::gb
