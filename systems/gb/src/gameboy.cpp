#include "polycore/gb/gameboy.hpp"

#include <cstring>

namespace polycore::gb {

GameBoy::GameBoy()
    : cpu_(*this),
      ppu_(this),
      apu_(this),
      timer_(this),
      serial_(this),
      joypad_(this) {
    init_io();
}

void GameBoy::init_io() {
    wram_.assign(0x8000, 0x00);
    reset();
}

void GameBoy::reset() {
    cgb_ = cart_.loaded() && cart_.supports_cgb();
    double_speed_ = false;
    key1_prepare_ = 0;

    wram_.assign(0x8000, 0x00);
    std::memset(hram_, 0, sizeof(hram_));
    wram_bank_ = 1;
    if_ = 0x01;
    ie_ = 0x00;

    dma_source_ = 0;
    dma_index_ = 0;
    dma_remaining_ = 0;
    dma_delay_ = 0;

    hdma_source_ = 0;
    hdma_dest_ = 0;
    hdma_blocks_ = 0x7F;
    hdma_active_ = 0;

    ppu_.reset(cgb_);
    apu_.set_cgb(cgb_);
    apu_.reset();
    apu_.write(0x26, 0x80);  // post-boot: APU powered on
    timer_.reset();
    serial_.set_cgb(cgb_);
    serial_.reset();
    joypad_.reset();
    cpu_.reset(cgb_);
    instruction_count_ = 0;
    fs_prev_ = uint8_t((timer_.system_counter() >> 12) & 1);
}

bool GameBoy::load_rom(std::vector<uint8_t> rom, std::string* error) {
    if (!cart_.load(std::move(rom), error)) return false;
    reset();
    return true;
}

int GameBoy::step_instruction() {
    if (!cpu_.halted && !cpu_.locked) ++instruction_count_;
    return cpu_.step();
}

int GameBoy::run_frame() {
    ppu_.clear_frame_complete();
    int total = 0;
    while (!ppu_.frame_complete()) {
        // A locked CPU (undefined opcode) is a fatal stop.
        if (cpu_.locked) break;
        // The frame ends at the start of VBlank. If the LCD is off, no frame
        // completes, so cap the frame length at one nominal frame duration
        // (4x that in CGB double speed, where one M-cycle is 2 dots).
        const int limit = ppu_.lcd_enabled() ? kCyclesPerFrame * 4 : kCyclesPerFrame;
        if (total >= limit) break;
        total += step_instruction();
    }
    ppu_.clear_frame_complete();
    return total;
}

void GameBoy::set_button(uint8_t mask, bool pressed) {
    uint8_t b = joypad_.buttons();
    if (pressed) b = uint8_t(b | mask);
    else b = uint8_t(b & ~mask);
    joypad_.set_buttons(b);
}

// ---------------------------------------------------------------------------
// Memory map
// ---------------------------------------------------------------------------

uint8_t GameBoy::read_wram(uint16_t addr) {
    // Covers C000-DFFF and echo E000-FDFF (same 8 KiB window).
    const uint16_t off = uint16_t(addr & 0x1FFF);
    const int bank = (off < 0x1000) ? 0 : (cgb_ ? (wram_bank_ & 7) : 1);
    return wram_[size_t(bank) * 0x1000 + (off & 0x0FFF)];
}

void GameBoy::write_wram(uint16_t addr, uint8_t value) {
    const uint16_t off = uint16_t(addr & 0x1FFF);
    const int bank = (off < 0x1000) ? 0 : (cgb_ ? (wram_bank_ & 7) : 1);
    wram_[size_t(bank) * 0x1000 + (off & 0x0FFF)] = value;
}

uint8_t GameBoy::read_io(uint8_t reg) {
    if (reg == 0x00) return joypad_.read();
    if (reg == 0x01) return serial_.read_sb();
    if (reg == 0x02) return serial_.read_sc();
    if (reg >= 0x04 && reg <= 0x07) return timer_.read(uint8_t(reg - 0x04));
    if (reg == 0x0F) return uint8_t(0xE0 | (if_ & 0x1F));
    if (reg >= 0x10 && reg <= 0x3F) return apu_.read(reg);
    if (ppu_.owns_register(reg)) return ppu_.read_reg(reg);

    switch (reg) {
        case 0x46:
            return dma_source_;
        case 0x4C:  // KEY1 (CGB only)
            return cgb_ ? uint8_t(0x7E | (key1_prepare_ & 1) | (double_speed_ ? 0x80 : 0))
                        : 0xFF;
        case 0x55:  // HDMA5 (CGB only)
            return cgb_ ? hdma5_status() : 0xFF;
        case 0x56:  // RP infrared (CGB only): idle
            return cgb_ ? 0x3E : 0xFF;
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
        joypad_.write(value);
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
    if (reg >= 0x04 && reg <= 0x07) {
        timer_.write(uint8_t(reg - 0x04), value);
        return;
    }
    if (reg == 0x0F) {
        if_ = uint8_t(value & 0x1F);
        return;
    }
    if (reg >= 0x10 && reg <= 0x3F) {
        apu_.write(reg, value);
        return;
    }
    if (ppu_.owns_register(reg)) {
        ppu_.write_reg(reg, value);
        return;
    }

    switch (reg) {
        case 0x46:  // OAM DMA
            dma_source_ = value;
            dma_index_ = 0;
            dma_remaining_ = 160;
            dma_delay_ = 1;
            break;
        case 0x4C:  // KEY1
            if (cgb_) key1_prepare_ = uint8_t(value & 1);
            break;
        case 0x51:  // HDMA1: source high
            if (cgb_) hdma_source_ = uint16_t((value << 8) | (hdma_source_ & 0x00F0));
            break;
        case 0x52:  // HDMA2: source low (low 4 bits ignored)
            if (cgb_) hdma_source_ = uint16_t((hdma_source_ & 0xFF00) | (value & 0xF0));
            break;
        case 0x53:  // HDMA3: dest high (bits 5-7 ignored)
            if (cgb_) hdma_dest_ = uint16_t(((value & 0x1F) << 8) | (hdma_dest_ & 0x00F0));
            break;
        case 0x54:  // HDMA4: dest low (low 4 bits ignored)
            if (cgb_) hdma_dest_ = uint16_t((hdma_dest_ & 0x1F00) | (value & 0xF0));
            break;
        case 0x55: {  // HDMA5
            if (!cgb_) break;
            if (hdma_active_) {
                if (value & 0x80) break;  // already active: ignore start
                hdma_active_ = 0;         // cancel; remaining stays in hdma_blocks_
                break;
            }
            hdma_blocks_ = uint8_t(value & 0x7F);
            if (value & 0x80) {
                hdma_active_ = 1;
                // Starting in HBlank or with LCD off copies one block at once.
                if (!ppu_.lcd_enabled() || ppu_.in_mode0_now()) {
                    hdma_copy_block();
                }
            } else {
                // General-purpose DMA: copy everything now.
                hdma_active_ = 1;
                while (hdma_active_) hdma_copy_block();
            }
            break;
        }
        case 0x70:  // SVBK
            if (cgb_) {
                wram_bank_ = uint8_t(value & 7);
                if (wram_bank_ == 0) wram_bank_ = 1;
            }
            break;
        default:
            break;
    }
}

uint8_t GameBoy::read(uint16_t addr) {
    if (addr < 0x8000) return cart_.read(addr);
    if (addr < 0xA000) return ppu_.read_vram(addr);
    if (addr < 0xC000) return cart_.read_ram(addr);
    if (addr < 0xFE00) return read_wram(addr);
    if (addr < 0xFEA0) return ppu_.read_oam(uint16_t(addr - 0xFE00));
    if (addr < 0xFF00) return 0x00;  // unusable OAM area
    if (addr < 0xFF80) return read_io(uint8_t(addr & 0x7F));
    if (addr < 0xFFFF) return hram_[addr - 0xFF80];
    return ie_;
}

void GameBoy::write(uint16_t addr, uint8_t value) {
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
    if (addr < 0xFF00) return;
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
        return;
    }
    if (dma_remaining_ == 0) return;
    const uint16_t src = uint16_t((uint16_t(dma_source_) << 8) | dma_index_);
    const uint8_t byte = read(src);
    ppu_.dma_write_oam(dma_index_, byte);
    ++dma_index_;
    --dma_remaining_;
}

void GameBoy::hdma_copy_block() {
    // Copies 16 bytes to VRAM (bank selected by VBK at copy time).
    for (int i = 0; i < 16; ++i) {
        const uint16_t src = hdma_source_;
        const uint8_t byte = read(src);
        ppu_.write_vram_bank(ppu_.vram_bank(), uint16_t(hdma_dest_ & 0x1FFF), byte);
        hdma_source_ = uint16_t(hdma_source_ + 1);
        const uint32_t next_dest = uint32_t(hdma_dest_) + 1;
        hdma_dest_ = uint16_t(next_dest);
        if (next_dest > 0x9FFF) {
            // Destination overflowed VRAM: abort.
            hdma_active_ = 0;
            hdma_blocks_ = 0x7F;
            return;
        }
    }
    if (hdma_blocks_ == 0) {
        hdma_active_ = 0;
        hdma_blocks_ = 0x7F;
    } else {
        --hdma_blocks_;
    }
}

void GameBoy::cpu_stop() {
    if (!cgb_) return;  // DMG STOP low-power mode is treated as a NOP
    if (key1_prepare_ & 1) {
        double_speed_ = !double_speed_;
        key1_prepare_ = 0;
        timer_.write(0, 0);  // DIV reset on speed switch
        const int fs_bit = double_speed_ ? 13 : 12;
        fs_prev_ = uint8_t((timer_.system_counter() >> fs_bit) & 1);
    }
}

void GameBoy::tick() {
    // One CPU M-cycle. In normal speed this is 4 base clocks (4.194304 MHz);
    // in CGB double speed the CPU runs twice as fast while PPU and APU keep
    // running at base clock speed.
    const int base_cycles = double_speed_ ? 2 : 4;

    serial_.tick(4);

    timer_.tick(4);
    const int fs_bit = double_speed_ ? 13 : 12;
    const uint8_t fs_now = uint8_t((timer_.system_counter() >> fs_bit) & 1);
    if (fs_prev_ && !fs_now) {
        apu_.clock_frame_sequencer();
    }
    fs_prev_ = fs_now;

    ppu_.tick(base_cycles);
    if (ppu_.take_mode0_event() && hdma_active_) {
        hdma_copy_block();
    }
    apu_.tick(base_cycles);

    tick_dma();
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

void GameBoy::serialize(StateIO& s) {
    cart_.serialize(s);
    cpu_.serialize(s);
    ppu_.serialize(s);
    apu_.serialize(s);
    timer_.serialize(s);
    serial_.serialize(s);
    joypad_.serialize(s);

    s.vector(wram_);
    s.raw(hram_, sizeof(hram_));
    s.value(wram_bank_);
    s.value(if_);
    s.value(ie_);
    s.boolean(cgb_);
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

    s.value(fs_prev_);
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
    const std::vector<uint8_t>& body = s.data();
    uint32_t sum = state_checksum(body.data(), body.size());
    s.value(sum);
    return s.take();
}

bool GameBoy::load_state(const std::vector<uint8_t>& data, std::string* error) {
    auto fail = [&](const char* msg) {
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
    if (version != kStateVersion) return fail("unsupported save-state version");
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

    StateIO s = StateIO::reader(data);
    s.value(magic);
    s.value(version);
    s.value(rom_banks);
    s.value(ram_size);
    serialize(s);
    if (!s.ok()) return fail("corrupt save-state");
    if (wram_.size() != 0x8000) return fail("corrupt save-state");

    apu_.set_cgb(cgb_);
    serial_.set_cgb(cgb_);
    return true;
}

bool GameBoy::load_save_ram(const std::vector<uint8_t>& data) {
    if (!cart_.loaded() || data.size() != cart_.ram().size()) return false;
    cart_.ram() = data;
    return true;
}

}  // namespace polycore::gb
