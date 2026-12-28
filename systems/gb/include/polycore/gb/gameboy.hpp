#pragma once

#include <cstdint>
#include <deque>
#include <string>
#include <vector>

#include "polycore/gb/apu.hpp"
#include "polycore/gb/cartridge.hpp"
#include "polycore/gb/cpu.hpp"
#include "polycore/gb/gb_bus.hpp"
#include "polycore/gb/joypad.hpp"
#include "polycore/gb/ppu.hpp"
#include "polycore/gb/printer.hpp"
#include "polycore/gb/serial.hpp"
#include "polycore/gb/sgb.hpp"
#include "polycore/gb/state.hpp"
#include "polycore/gb/timer.hpp"

namespace polycore::gb {

// Complete Game Boy / Game Boy Color machine. Starts in the post-boot state
// unless a user-supplied boot ROM is set (no boot ROM is bundled).
class GameBoy : public GBBus, public IrqSink {
public:
    static constexpr uint32_t kStateMagic = 0x31424750;  // "PGB1"
    // PGB1 body version stays 5 (the frontend parses the v5 body with fixed
    // offsets, including the 7-byte v5 Timer block). Round 36 added the CGB
    // STOP video-memory lock byte (v8, payload 14316); round 43 added the OAM
    // DMA restart flag as GB27 v9 (payload 14317 bytes); round 45 appends the
    // 64-bit tick_count_ base-clock tick phase as GB27 v10 (payload 14325
    // bytes). v1-v9, GB23, GB22 and pre-extension v5 remain loadable.
    static constexpr uint32_t kStateVersion = 5;
    static constexpr int kCyclesPerFrame = 70224;
    static constexpr int kBaseClockHz = 4194304;
    // Round 42/43 rewind ring: default 300 rewindable frames, configurable
    // 1..1800. The ring is core/host state and is not part of the save-state.
    static constexpr int kRewindDefaultFrames = 300;
    static constexpr int kRewindMinFrames = 1;
    static constexpr int kRewindMaxFrames = 1800;
    // Round 43 delta snapshots: changed 256-byte pages relative to the
    // previous entry, full keyframe every 64 entries, hard memory cap.
    // Round 46 adds PackBits-style byte RLE to keyframes and delta payloads
    // (delta format version 2; the ring is host/core state, not serialized in
    // the save-state, so the GB27 v10 layout stays unchanged).
    static constexpr size_t kRewindPageSize = 256;
    static constexpr int kRewindKeyframeInterval = 64;
    static constexpr int kRewindDeltaFormat = 2;
    static constexpr size_t kRewindMaxMemoryBytes = size_t(192) * 1024 * 1024;
    // CGB speed-switch pause: 32770 M-cycles counted at the NEW speed
    // (= 65540 base dots normal->double, 131080 base dots double->normal).
    //
    // MODEL VALUE, NOT AN INDEPENDENT HARDWARE MEASUREMENT (round 33):
    // SameBoy sm83_cpu.c stop() + timing.c sets
    // speed_switch_halt_countdown = 0x20008 CPU T-cycles = 131080 T = 32770
    // M-cycles; the Nintendo GB Programming Manual rounds the pause to ~16 ms
    // / ~32 ms (consistent). Pan Docs' STOP chart says "about 0x20000
    // T-cycles" (= 32768 M-cycles), while its KEY1 page claims 2050 M-cycles
    // (contradicts the STOP chart and manual, rejected); Gambatte's hardware
    // tests fit 0x20000 + 4 base clocks. No primary source gives an exact
    // measured M-cycle count, so 32770 stays the SameBoy-based model value.
    static constexpr uint16_t kSpeedSwitchPauseMCycles = 32770;

    GameBoy();
    ~GameBoy() override;
    GameBoy(const GameBoy&) = delete;
    GameBoy& operator=(const GameBoy&) = delete;

    // Loads a ROM image and resets the machine. Returns false on error.
    bool load_rom(std::vector<uint8_t> rom, std::string* error = nullptr);
    // Resets the machine. With a matching boot ROM set, the CPU starts at 0x0000
    // with power-on register/PPU/APU/timer state and the boot ROM mapped; without
    // one, the post-boot state is used.
    void reset();
    bool loaded() const { return cart_.loaded(); }

    // User-supplied boot ROM: 256 bytes (DMG) or 2304 bytes (CGB, mapped at
    // 0x0000-0x00FF and 0x0200-0x08FF). Empty clears all boot ROMs.
    bool set_boot_rom(std::vector<uint8_t> data, std::string* error = nullptr);
    void clear_boot_rom();
    bool has_boot_rom() const { return !dmg_boot_.empty() || !cgb_boot_.empty(); }
    bool boot_rom_active() const { return boot_enabled_; }

    // Optional GBC LCD colour correction (host setting, default off).
    void set_color_correction(bool enabled) { ppu_.set_color_correction(enabled); }
    bool color_correction() const { return ppu_.color_correction(); }

    // Internal VRAM DMA address registers (updated per byte and preserved
    // after completion/cancel; HDMA1-4 themselves are write-only).
    uint16_t hdma_source() const { return hdma_source_; }
    uint16_t hdma_dest() const { return hdma_dest_; }
    // True while an OAM DMA byte transfer owns the bus. During a fresh
    // startup delay the bus is still free (Mooneye oam_dma_start: M1 OAM is
    // readable); a restart during an active transfer keeps the bus blocked
    // through its delay (Mooneye oam_dma_restart: M0/M1 stay locked).
    bool oam_dma_active() const {
        return dma_remaining_ != 0 && (dma_delay_ == 0 || dma_restarting_);
    }

    // Hardware mode: 0 = auto (CGB if the cartridge supports CGB, else DMG),
    // 1 = DMG, 2 = CGB. A DMG cartridge on CGB hardware runs in DMG
    // compatibility mode. Returns false on invalid mode or a CGB-only
    // cartridge forced onto DMG hardware. Resets when a ROM is loaded.
    bool set_hardware_mode(int mode, std::string* error = nullptr);
    int hardware_mode() const { return requested_hardware_; }
    bool hardware_cgb() const { return hardware_cgb_; }
    bool dmg_compat() const { return dmg_compat_; }
    // CGB extra-OAM ($FEA0-$FEFF) silicon revision: PPU::kCgbRevision0ToC
    // (CPU CGB 0/A/B/C), kCgbRevisionD or kCgbRevisionE (default, also used
    // for AGB/AGS/GBP). Stored in GB27 v5; old states restore revision E.
    bool set_cgb_revision(int revision, std::string* error = nullptr) {
        if (revision < 0 || revision > PPU::kCgbRevisionE) {
            if (error) *error = "invalid CGB revision (expected 0 = 0/A/B/C, 1 = D, 2 = E/AGB/GBP)";
            return false;
        }
        ppu_.set_cgb_revision(uint8_t(revision));
        return true;
    }
    int cgb_revision() const { return ppu_.cgb_revision(); }

    // Super Game Boy hardware (DMG-based). With a DMG boot ROM, commands are
    // accepted after the valid header handshake. Without a boot ROM, SGB mode
    // is active only when the user explicitly enables it with set_sgb(true);
    // the default machine stays plain DMG.
    bool set_sgb(bool enabled, std::string* error = nullptr);
    bool sgb_hardware() const { return sgb_hardware_; }
    bool sgb_active() const { return sgb_hardware_ && sgb_.active(); }
    Sgb& sgb() { return sgb_; }
    const Sgb& sgb() const { return sgb_; }
    const uint32_t* sgb_full_framebuffer() const { return sgb_frame_; }
    static constexpr int kSgbFrameWidth = 256;
    static constexpr int kSgbFrameHeight = 224;
    // Multiplayer input: player 0..3 button masks (MLT_REQ).
    void set_sgb_player_buttons(int player, uint8_t mask);

    const CartridgeHeader& header() const { return cart_.header(); }
    Mapper mapper() const { return cart_.mapper(); }
    bool mbc1_multicart() const { return cart_.mbc1_multicart(); }
    bool rumble_active() const { return cart_.rumble_active(); }
    uint32_t rumble_event_count() const { return cart_.rumble_event_count(); }
    void set_rumble_callback(std::function<void(bool)> callback) {
        cart_.set_rumble_callback(std::move(callback));
    }
    bool is_cgb() const { return cgb_; }
    bool double_speed() const { return double_speed_; }
    // STOP state: speed-switch wait (32770 M-cycles in the new speed) or
    // low-power halt until a joypad falling edge / joypad interrupt.
    bool stop_waiting() const { return cpu_.stop_wait != 0; }
    bool stop_halted() const { return cpu_.stop_halt; }
    bool stop_switching() const { return stop_switching_; }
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
    // Game Boy Printer on the link port (host wiring, like the serial cable).
    Printer& printer() { return printer_; }
    const Printer& printer() const { return printer_; }
    void set_printer_connected(bool connected) { printer_.set_connected(connected); }
    bool printer_connected() const { return printer_.connected(); }
    Joypad& joypad() { return joypad_; }
    const Joypad& joypad() const { return joypad_; }

    // Runs one frame (until VBlank starts, or ~70224 T-cycles while the LCD is
    // off). Returns the number of T-cycles executed.
    int run_frame();
    // Executes one CPU instruction (debugger/tests). Returns T-cycles.
    int step_instruction();
    // Instructions executed since reset (idle HALT cycles are not counted).
    uint32_t instruction_count() const { return instruction_count_; }

    // Round 39 conformance bus trace: records the CPU bus events of the last
    // step_instruction() call while enabled (one uint32 per M-cycle:
    // bits 30-31 kind 0=read,1=write,2=internal; bits 16-23 data byte;
    // bits 0-15 address). Used by tools/conformance.mjs for bus-order ROMs.
    void set_trace_enabled(bool enabled) {
        trace_enabled_ = enabled;
        trace_.clear();
        trace_after_access_ = false;
    }
    bool trace_enabled() const { return trace_enabled_; }
    size_t trace_size() const { return trace_.size(); }
    uint32_t trace_event(size_t index) const {
        return index < trace_.size() ? trace_[index] : 0u;
    }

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
    // Host link interface: completion callback for each 8-bit transfer,
    // send_byte() clocks an active external-clock transfer with a partner
    // byte, connect_serial() couples two GameBoy instances bit-for-bit
    // (internal-clock master on one side, external-clock slave on the other).
    void set_serial_callbacks(Serial::Callbacks callbacks) { serial_.set_callbacks(callbacks); }
    bool serial_send_byte(uint8_t value) { return serial_.send_byte(value); }
    // A link uses Serial::kDefaultLinkDelay (8 T-cycles) on each side unless
    // set_serial_cable_delay() was called explicitly on that machine. The 8 T
    // default is an ESTIMATE, not a measured hardware value (round 33; see
    // Serial::kDefaultLinkDelay).
    void connect_serial(GameBoy& other);
    void disconnect_serial() { serial_.disconnect(); }
    // Couple 3-4 machines in a link ring (same order as connect_ring()).
    static void connect_serial_ring(std::initializer_list<GameBoy*> devices);
    void set_serial_cable_delay(int t_cycles) {
        serial_cable_delay_explicit_ = true;
        serial_.set_cable_delay(t_cycles);
    }
    int serial_cable_delay() const { return serial_.cable_delay(); }

    // GBC infrared port (FF56): couples two CGB instances in the same
    // process. LED edges are delivered to the peer at the base clock with an
    // optional propagation delay (bit-exact pulse widths), the receiver has
    // an enable settling time and a 3 ms signal fade. Returns false unless
    // both machines are full CGB instances.
    // Pan Docs (IR): after RP goes $00 -> $C0 the receiver needs "a few
    // hundred cycles in double-speed mode" before it reads reliably. 256
    // double-speed CPU cycles = 512 base clocks at 4.194304 MHz, so the
    // constant is documented as kIrEnableDelayDoubleSpeedCycles * 2. The CGB
    // hardware manual's software note (wait at least 50 ms) is a program
    // guideline and not a fixed receiver delay in the core.
    static constexpr int kIrEnableDelayDoubleSpeedCycles = 256;
    static constexpr int kIrEnableDelay = kIrEnableDelayDoubleSpeedCycles * 2;  // 512 base clocks
    // SameBoy's 3 ms fade (~12583 base clocks at 4.194304 MHz).
    static constexpr int kIrFadeCycles = 12583;
    bool connect_infrared(GameBoy& other);
    void disconnect_infrared();
    uint8_t ir_rp() const { return rp_; }
    bool ir_receiving_light() const { return ir_in_light_; }
    // Host wiring like the serial cable delay: base clocks between an LED
    // edge and its arrival at the peer (default 0).
    void set_infrared_delay(int base_clocks) {
        ir_delay_ = uint16_t(base_clocks < 0 ? 0 : (base_clocks > 65535 ? 65535 : base_clocks));
    }
    int infrared_delay() const { return ir_delay_; }
    bool ir_enabled() const { return (rp_ & 0xC0) == 0xC0; }
    bool ir_faded() const { return ir_faded_; }
    int ir_enable_remaining() const { return ir_enable_wait_; }
    bool ir_signal_visible() const {
        return ir_enabled() && ir_enable_wait_ == 0 && !ir_faded_ && ir_in_light_;
    }

    // Couple two HuC3 carts in the same process (IR LED of one drives the
    // receiver of the other; own LED is not seen). Returns false unless both
    // machines carry a HuC3 cartridge.
    bool connect_huc3_ir(GameBoy& other);
    void disconnect_huc3_ir();

    // Save-states (binary blob with magic, version, ROM checksum and
    // checksum). Every newly saved state carries the FNV-1a hash of the
    // complete cartridge ROM; states from another ROM are rejected.
    std::vector<uint8_t> save_state();
    bool load_state(const std::vector<uint8_t>& data, std::string* error = nullptr);
    uint32_t rom_checksum() const { return rom_checksum_; }
    // Round 45: absolute base-clock M-cycle counter (also serialized in v10).
    uint64_t tick_count() const { return tick_count_; }

    // Battery save file (.sav): cartridge RAM plus a 16-byte RTC trailer for
    // MBC3 RTC cartridges. The frontend persists the returned bytes.
    std::vector<uint8_t> save_ram();
    bool load_save_ram(const std::vector<uint8_t>& data);

    // Round 42/43 rewind ring buffer. Keeps up to length+1 states (the stored
    // length is the number of frames that can be rewound), stored as GB27 v10
    // delta snapshots: 256-byte memory pages that changed relative to the
    // previous entry, with a full keyframe every 64 entries. The front entry
    // is always a keyframe. The ring is capped at kRewindMaxMemoryBytes
    // (192 MiB); when the cap would be exceeded, the oldest frames are
    // evicted (rewind_frames() then reports the entries actually kept).
    // reset()/load_rom() and an external load_state() clear the history and
    // seed it with the current state; rewind_back/forward restore stored
    // snapshots without clearing the ring. Running a new frame after a rewind
    // discards the abandoned future. Each reconstructed snapshot is a full
    // save_state() blob (framebuffer, SGB display, VRAM/OAM, cartridge RAM,
    // APU sample queue, ...), hashed with FNV-1a 64. The ring is core/host
    // state and is not part of the save-state; the save-state layout is
    // GB27 v10 / 14325-byte extension payload.
    int set_rewind_length(int frames);  // clamps to 1..1800, returns effective length
    int rewind_length() const { return rewind_capacity_; }
    int rewind_back(int frames = 1);     // returns frames actually rewound
    int rewind_forward(int frames = 1);  // returns frames actually moved forward
    int rewind_position() const { return rewind_cursor_; }  // 0 oldest .. frames-1 newest, -1 empty
    int rewind_frames() const { return int(rewind_entries_.size()); }
    int rewind_back_frames() const { return rewind_cursor_ > 0 ? rewind_cursor_ : 0; }
    // Round 46: fault-injection helpers for the delta ring (tests/diagnostics).
    // rewind_entry_delta_size returns the stored delta payload size (0 for a
    // keyframe or invalid index); rewind_truncate_delta cuts a non-keyframe
    // delta to keep_bytes so the misuse test can prove a truncated delta is
    // rejected safely without changing the current machine state.
    size_t rewind_entry_delta_size(int index) const;
    bool rewind_truncate_delta(int index, size_t keep_bytes);
    int rewind_forward_frames() const {
        return rewind_cursor_ >= 0 ? int(rewind_entries_.size()) - 1 - rewind_cursor_ : 0;
    }
    // Bytes held by the ring: keyframe + delta payload bytes, sizeof(RewindEntry)
    // per entry and the full snapshot used as the next delta base. Deque block
    // overhead is not included; see README round 43.
    size_t rewind_memory_bytes() const;
    // FNV-1a 64 hashes. frame_hash: last completed frame's 160x144 ARGB
    // framebuffer; pcm_hash: last completed frame's new stereo int16 samples;
    // rewind_hash: complete snapshot of the current ring entry;
    // rewind_frame_hash/rewind_pcm_hash: stored per-frame hashes of the
    // current ring entry (0 for the initial seed).
    uint64_t frame_hash() const { return frame_hash_; }
    uint64_t pcm_hash() const { return pcm_hash_; }
    uint64_t rewind_hash() const;
    uint64_t rewind_frame_hash() const;
    uint64_t rewind_pcm_hash() const;

    // GBBus
    uint8_t read(uint16_t addr) override;
    void write(uint16_t addr, uint8_t value) override;
    void tick() override;
    uint8_t pending_interrupts() const override { return uint8_t(ie_ & if_ & 0x1F); }
    uint8_t interrupt_enable() const override { return ie_; }
    uint8_t interrupt_flag() const override { return uint8_t(if_ & 0x1F); }
    uint8_t halt_wake_delay_mcycles() const override {
        return uint8_t(hardware_cgb_ ? CPU::kHaltWakeExtraMCyclesCgb
                                     : CPU::kHaltWakeExtraMCyclesDmg);
    }
    void acknowledge_interrupt(uint8_t bit) override { if_ = uint8_t(if_ & ~(1u << bit)); }
    void cpu_stop() override;
    void cpu_stop_wait_done() override;
    bool stop_wake_requested() override;
    uint8_t stop_wake_irq_mask() const { return stop_wake_irq_mask_; }

    // IrqSink
    void request_irq(uint8_t bit) override {
        const uint8_t mask = uint8_t(1u << (bit & 7));
        const bool was_set = (if_ & mask) != 0;
        if_ = uint8_t(if_ | mask);
        // Low-power STOP is ended only by a joypad edge (Pan Docs STOP chart,
        // SameBoy stop mode). Serial/PPU/timer requests set IF and are
        // serviced after wake, but never terminate STOP themselves.
        (void)was_set;
    }

private:
    Cartridge cart_;
    CPU cpu_;
    PPU ppu_;
    APU apu_;
    Timer timer_;
    Serial serial_;
    Printer printer_;
    bool serial_cable_delay_explicit_ = false;
    Joypad joypad_;
    Sgb sgb_;
    GameBoy* ir_peer_ = nullptr;

    std::vector<uint8_t> wram_;  // 8 banks x 4 KiB
    uint8_t hram_[127] = {};
    uint8_t wram_bank_ = 1;  // effective SVBK bank (1..7)
    uint8_t if_ = 0x01;      // post-boot: VBlank flag set (0xE1)
    uint8_t ie_ = 0x00;
    bool cgb_ = false;
    bool hardware_cgb_ = false;
    bool dmg_compat_ = false;
    uint8_t requested_hardware_ = 0;  // 0 auto, 1 DMG, 2 CGB
    bool double_speed_ = false;
    uint8_t key1_prepare_ = 0;
    // FF4C KEY0 (CGB only): bit 3 selects PGB mode, which keeps OPRI writes
    // effective after the boot ROM is unmapped (SameBoy memory.c condition).
    uint8_t key0_ = 0;
    bool stop_switching_ = false;
    // Legacy GB27 v4 byte kept in the serialized layout (no version bump in
    // round 37). It is always 0 now: low-power STOP wakes only on joypad, so
    // no interrupt request is recorded here. Old states still load the byte
    // but it has no effect.
    uint8_t stop_wake_irq_mask_ = 0;
    bool sgb_hardware_ = false;
    uint32_t rom_checksum_ = 0;  // FNV-1a of the loaded cartridge ROM
    uint32_t sgb_display_[160 * 144] = {};
    // Round 48: full 256x224 SGB composition (GB window + border).
    uint32_t sgb_frame_[256 * 224] = {};
    uint8_t rp_ = 0;          // FF56 bits 0 and 6-7
    bool ir_in_light_ = false;  // latched peer LED level at the receiver
    uint16_t ir_delay_ = 0;      // host wiring propagation delay (base clocks)
    uint16_t ir_enable_wait_ = 0;  // receiver settling after 00->C0
    uint32_t ir_light_run_ = 0;    // continuous light duration in base clocks
    bool ir_faded_ = false;        // receiver adapted to sustained light
    struct IrEdge {
        uint16_t delay = 0;
        uint8_t level = 0;
        uint8_t reserved = 0;
    };
    static constexpr int kIrMaxEdges = 32;
    IrEdge ir_inflight_[kIrMaxEdges] = {};
    int ir_inflight_count_ = 0;
    GameBoy* huc3_ir_peer_ = nullptr;

    // Boot ROM: dmg_boot_ = 0x100 bytes, cgb_boot_ = 0x900 bytes
    std::vector<uint8_t> dmg_boot_;
    std::vector<uint8_t> cgb_boot_;
    bool boot_enabled_ = false;
    bool boot_cgb_active_ = false;

    // OAM DMA
    uint8_t dma_source_ = 0;
    uint8_t dma_index_ = 0;
    uint8_t dma_remaining_ = 0;
    uint8_t dma_delay_ = 0;
    // Round 43: true when the pending startup delay belongs to a restart
    // during an active transfer, so the OAM/bus lock stays asserted through
    // the delay (serialized in GB27 v9).
    bool dma_restarting_ = false;

    // VRAM DMA (CGB)
    uint16_t hdma_source_ = 0;
    uint16_t hdma_dest_ = 0;
    uint8_t hdma_blocks_ = 0x7F;  // remaining blocks - 1 (0x7F -> reads 0xFF)
    uint8_t hdma_active_ = 0;
    uint8_t hdma_gdma_ = 0;       // general-purpose transfer (all blocks)
    uint8_t hdma_busy_ = 0;       // a 16-byte block is being transferred
    uint8_t hdma_start_delay_ = 0;  // transfer starts after the current access
    uint8_t hdma_block_pos_ = 0;  // bytes transferred in the current block
    uint16_t hdma_pause_ = 0;     // legacy pause counter (kept at 0)
    uint8_t hdma_dot_accum_ = 0;  // base-clock dots into the current byte
    // Dot phase (mod 4) of a running OAM DMA; used for the HDMA/OAM-DMA
    // conflict side write (SameBoy memory.c GB_hdma_run: write_oam when
    // dma_cycles_modulo == 2, or on every byte in CGB double speed).
    // MODEL VALUE after SameBoy; no Pan Docs or independent hardware source
    // documents this HDMA alias (round 33).
    uint8_t hdma_oam_phase_ = 0;

    uint32_t instruction_count_ = 0;
    // Round 45: absolute base-clock M-cycle counter; also drives the
    // base-clock phase of cartridge time peripherals in double speed and is
    // serialized in GB27 v10 (old v1-v9 states restore it as 0).
    uint64_t tick_count_ = 0;
    bool cpu_step_active_ = false;
    bool stalling_cpu_ = false;
    bool trace_enabled_ = false;
    bool trace_after_access_ = false;
    std::vector<uint32_t> trace_;

    // APU frame-sequencer edge detector
    uint8_t fs_prev_ = 0;

    // Round 42/43 rewind ring state (not serialized).
    struct RewindEntry {
        std::vector<uint8_t> keyframe;  // full snapshot for keyframe entries
        std::vector<uint8_t> delta;     // page runs relative to previous entry
        size_t state_size = 0;          // reconstructed full snapshot size
        uint64_t state_hash = 0;
        uint64_t frame_hash = 0;
        uint64_t pcm_hash = 0;
        bool is_keyframe = false;
    };
    std::deque<RewindEntry> rewind_entries_;
    std::vector<uint8_t> rewind_last_state_;  // full state at the cursor (delta base)
    int rewind_capacity_ = kRewindDefaultFrames;
    int rewind_cursor_ = -1;
    bool rewind_restoring_ = false;
    uint64_t frame_hash_ = 0;
    uint64_t pcm_hash_ = 0;
    static uint64_t hash_bytes(const void* data, size_t len);
    void rewind_reset_to_current();
    void rewind_capture(uint64_t frame_hash, uint64_t pcm_hash);
    bool rewind_restore_entry(int index);
    bool rewind_materialize_entry(int index, std::vector<uint8_t>& out) const;
    void rewind_pop_front_promote();
    void rewind_enforce_budget();

    void init_io();
    const std::vector<uint8_t>& active_boot_rom() const {
        return boot_cgb_active_ ? cgb_boot_ : dmg_boot_;
    }
    bool dma_bus_conflict(uint16_t addr) const {
        if (!oam_dma_active()) return false;
        // The destination OAM area and the extra-OAM area ($FEA0-$FEFF) are
        // blocked while bytes move (Pan Docs: OAM inaccessible during DMA).
        if (addr >= 0xFE00 && addr < 0xFF00) return true;
        const uint8_t src = dma_source_;
        if (hardware_cgb_) {
            // CGB: cartridge, WRAM and VRAM are separate buses. Only the bus
            // the DMA reads from conflicts (plus OAM above).
            if (src < 0x80 || (src >= 0xA0 && src <= 0xBF)) {
                return addr < 0x8000 || (addr >= 0xA000 && addr < 0xC000);
            }
            if (src >= 0x80 && src <= 0x9F) {
                return addr >= 0x8000 && addr < 0xA000;
            }
            // WRAM source (C000-DFFF, including the echo region / invalid
            // FE-FF source pages handled as WRAM): block WRAM and echo RAM.
            return addr >= 0xC000 && addr < 0xFE00;
        }
        // DMG: a VRAM-sourced DMA only owns the VRAM bus. All other sources
        // block the whole external/WRAM/VRAM/IO map; only HRAM and the FF46
        // register itself (readback/restart) stay accessible.
        if (src >= 0x80 && src <= 0x9F) {
            return addr >= 0x8000 && addr < 0xA000;
        }
        if (addr == 0xFF46) return false;
        return !(addr >= 0xFF80 && addr <= 0xFFFE);
    }
    uint8_t read_raw(uint16_t addr);
    void write_raw(uint16_t addr, uint8_t value);
    uint8_t read_wram(uint16_t addr);
    void write_wram(uint16_t addr, uint8_t value);
    uint8_t read_io(uint8_t reg);
    void write_io(uint8_t reg, uint8_t value);
    void tick_dma();
    bool hdma_bus_owned() const {
        return hdma_active_ != 0 && hdma_busy_ != 0 && hdma_start_delay_ == 0;
    }
    void stall_cpu_bus();
    void tick_hdma_dot();
    void transfer_hdma_byte();
    void start_hdma_block();
    void tick_hdma(int base_cycles);
    void finish_hdma_block();
    void abort_hdma();
    uint8_t hdma5_status() const;
    void apply_sgb_frame();
    void sync_sgb_buttons();
    void reset_round22_state();
    void serialize_round22(StateIO& s);
    void serialize_round23(StateIO& s);
    void serialize_round27(StateIO& s);
    void reset_round27_state();
    void serialize_round28(StateIO& s);
    void reset_round28_state();
    void serialize_round29(StateIO& s);
    void reset_round29_state();
    void serialize_round30(StateIO& s);
    void reset_round30_state();
    void serialize_round31(StateIO& s);
    void reset_round31_state();
    void serialize_round33(StateIO& s);
    void reset_round33_state();
    void serialize_round35(StateIO& s);
    void reset_round35_state();
    void serialize_round36(StateIO& s);
    void reset_round36_state();
    void serialize_round43(StateIO& s);
    void reset_round43_state();
    void serialize_round44(StateIO& s);
    void serialize_round48(StateIO& s);
    void reset_round48_state();
    void serialize_round50(StateIO& s);
    void reset_round50_state();
    void refresh_opri_priority_unlocked() {
        ppu_.set_opri_priority_unlocked(boot_enabled_ || (cgb_ && (key0_ & 0x08) != 0));
    }
    void tick_infrared_dot();
    void queue_infrared_edge(GameBoy& receiver, uint8_t level);
    void serialize(StateIO& s, bool round12_v5 = false, bool legacy_mbc5_rumble = false,
                   bool legacy_round16 = false, bool legacy_round19 = false);
    // Reads the whole body of an old save-state layout (v1-v4) into the
    // current machine members. Layouts: 1, 2, 31/32/33 (v3 variants), 4.
    void deserialize_legacy(StateIO& s, int layout);
    static uint32_t state_checksum(const uint8_t* data, size_t len);
};

}  // namespace polycore::gb
