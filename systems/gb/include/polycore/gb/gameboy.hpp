#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "polycore/gb/apu.hpp"
#include "polycore/gb/cartridge.hpp"
#include "polycore/gb/cpu.hpp"
#include "polycore/gb/gb_bus.hpp"
#include "polycore/gb/joypad.hpp"
#include "polycore/gb/ppu.hpp"
#include "polycore/gb/serial.hpp"
#include "polycore/gb/state.hpp"
#include "polycore/gb/timer.hpp"

namespace polycore::gb {

// Complete Game Boy / Game Boy Color machine (starts in the post-boot state,
// no boot ROM is bundled or needed).
class GameBoy : public GBBus, public IrqSink {
public:
    static constexpr uint32_t kStateMagic = 0x31424750;  // "PGB1"
    static constexpr uint32_t kStateVersion = 1;
    static constexpr int kCyclesPerFrame = 70224;
    static constexpr int kBaseClockHz = 4194304;

    GameBoy();
    ~GameBoy() override = default;
    GameBoy(const GameBoy&) = delete;
    GameBoy& operator=(const GameBoy&) = delete;

    // Loads a ROM image and resets the machine. Returns false on error.
    bool load_rom(std::vector<uint8_t> rom, std::string* error = nullptr);
    // Resets CPU/PPU/APU/timers/RAM to the post-boot state for the loaded cart.
    void reset();
    bool loaded() const { return cart_.loaded(); }

    const CartridgeHeader& header() const { return cart_.header(); }
    Mapper mapper() const { return cart_.mapper(); }
    bool is_cgb() const { return cgb_; }
    bool double_speed() const { return double_speed_; }
    Cartridge& cartridge() { return cart_; }
    const Cartridge& cartridge() const { return cart_; }
    CPU& cpu() { return cpu_; }
    const CPU& cpu() const { return cpu_; }
    PPU& ppu() { return ppu_; }
    const PPU& ppu() const { return ppu_; }
    APU& apu() { return apu_; }
    const APU& apu() const { return apu_; }
    Timer& timer() { return timer_; }
    const Timer& timer() const { return timer_; }
    Serial& serial() { return serial_; }
    const Serial& serial() const { return serial_; }
    Joypad& joypad() { return joypad_; }
    const Joypad& joypad() const { return joypad_; }

    // Runs one frame (until VBlank starts, or ~70224 T-cycles while the LCD is
    // off). Returns the number of T-cycles executed.
    int run_frame();
    // Executes one CPU instruction (debugger/tests). Returns T-cycles.
    int step_instruction();
    // Instructions executed since reset (idle HALT cycles are not counted).
    uint32_t instruction_count() const { return instruction_count_; }

    // Joypad input (masks in joypad.hpp).
    void set_buttons(uint8_t mask) { joypad_.set_buttons(mask); }
    void set_button(uint8_t mask, bool pressed);

    // Framebuffer: 160x144 pixels in 0xAARRGGBB.
    const uint32_t* framebuffer() const { return ppu_.framebuffer(); }
    bool lcd_enabled() const { return ppu_.lcd_enabled(); }
    // Audio: interleaved stereo int16 samples at 44100 Hz (L, R).
    std::vector<int16_t>& audio_samples() { return apu_.samples(); }
    const std::vector<int16_t>& audio_samples() const { return apu_.samples(); }
    void clear_audio_samples() { apu_.clear_samples(); }
    // Bytes shifted out through the serial port (for test ROMs / debugger).
    const std::vector<uint8_t>& serial_log() const { return serial_.log(); }
    void clear_serial_log() { serial_.clear_log(); }

    // Save-states (binary blob with magic, version and checksum).
    std::vector<uint8_t> save_state();
    bool load_state(const std::vector<uint8_t>& data, std::string* error = nullptr);

    // Battery-backed cartridge RAM (the frontend persists the bytes).
    std::vector<uint8_t> save_ram() const { return cart_.ram(); }
    bool load_save_ram(const std::vector<uint8_t>& data);

    // GBBus
    uint8_t read(uint16_t addr) override;
    void write(uint16_t addr, uint8_t value) override;
    void tick() override;
    uint8_t pending_interrupts() const override { return uint8_t(ie_ & if_ & 0x1F); }
    void acknowledge_interrupt(uint8_t bit) override { if_ = uint8_t(if_ & ~(1u << bit)); }
    void cpu_stop() override;

    // IrqSink
    void request_irq(uint8_t bit) override { if_ = uint8_t(if_ | (1u << (bit & 7))); }

private:
    Cartridge cart_;
    CPU cpu_;
    PPU ppu_;
    APU apu_;
    Timer timer_;
    Serial serial_;
    Joypad joypad_;

    std::vector<uint8_t> wram_;  // 8 banks x 4 KiB
    uint8_t hram_[127] = {};
    uint8_t wram_bank_ = 1;  // effective SVBK bank (1..7)
    uint8_t if_ = 0x01;      // post-boot: VBlank flag set (0xE1)
    uint8_t ie_ = 0x00;
    bool cgb_ = false;
    bool double_speed_ = false;
    uint8_t key1_prepare_ = 0;

    // OAM DMA
    uint8_t dma_source_ = 0;
    uint8_t dma_index_ = 0;
    uint8_t dma_remaining_ = 0;
    uint8_t dma_delay_ = 0;

    // VRAM DMA (CGB)
    uint16_t hdma_source_ = 0;
    uint16_t hdma_dest_ = 0;
    uint8_t hdma_blocks_ = 0x7F;  // remaining blocks - 1 (0x7F -> reads 0xFF)
    uint8_t hdma_active_ = 0;

    uint32_t instruction_count_ = 0;

    // APU frame-sequencer edge detector
    uint8_t fs_prev_ = 0;

    void init_io();
    uint8_t read_wram(uint16_t addr);
    void write_wram(uint16_t addr, uint8_t value);
    uint8_t read_io(uint8_t reg);
    void write_io(uint8_t reg, uint8_t value);
    void tick_dma();
    void hdma_copy_block();
    uint8_t hdma5_status() const;
    void serialize(StateIO& s);
    static uint32_t state_checksum(const uint8_t* data, size_t len);
};

}  // namespace polycore::gb
