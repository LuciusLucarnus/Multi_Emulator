#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

#include "polycore/gb/state.hpp"

namespace polycore::gb {

enum class Mapper {
    RomOnly,
    MBC1,
    MBC2,
    MBC3,
    MBC5,
    MBC7,
    HuC1,
    HuC3,
    MMM01,
    TAMA5,
    Camera,
    MBC6,
    MBC30,
    Unsupported
};

struct CartridgeHeader {
    std::string title;
    uint8_t cgb_flag = 0;      // raw byte at 0x0143
    bool cgb_support = false;  // 0x80 (CGB enhanced) or 0xC0 (CGB only)
    bool cgb_only = false;     // 0xC0
    uint8_t cart_type = 0;     // 0x0147
    uint8_t rom_size_code = 0; // 0x0148
    uint8_t ram_size_code = 0; // 0x0149
    uint8_t version = 0;       // 0x014C
    uint8_t header_checksum = 0;
    bool checksum_ok = false;
    bool has_ram = false;
    bool has_battery = false;
    bool has_rtc = false;
    bool has_rumble = false;
};

// MBC3 real-time clock. Counts wall-clock seconds (injectable time source for
// tests), supports the halt bit, the 9-bit day counter and the day carry flag.
class Rtc {
public:
    static constexpr uint32_t kSecondsPerDay = 86400;
    static constexpr uint32_t kDays = 512;
    static constexpr uint32_t kCycleSeconds = kSecondsPerDay * kDays;

    Rtc();

    void reset();
    // Replaces the host clock (must return unix-like seconds). Empty = system clock.
    void set_time_source(std::function<uint32_t()> source);
    uint32_t host_now() const;

    void latch();                               // copy live time into the latched registers
    uint8_t read_register(uint8_t index) const; // 0..4 = S, M, H, DL, DH
    void write_register(uint8_t index, uint8_t value);

    uint32_t live_seconds(); // synced live RTC seconds since RTC epoch (for tests/debug)
    bool halted() const { return halt_ != 0; }
    bool carry() const { return carry_ != 0; }

    // Save-file persistence: export the current time and host timestamp, and
    // restore it later while adding the host time that passed in between.
    void persist_export(uint32_t& seconds, uint8_t& flags, uint32_t& saved_host);
    void persist_import(uint32_t seconds, uint8_t flags, uint32_t saved_host);

    void serialize(StateIO& s, bool live = true);

private:
    std::function<uint32_t()> source_;
    uint32_t base_host_ = 0;
    uint32_t seconds_ = 0;
    uint8_t halt_ = 0;
    uint8_t carry_ = 0;
    uint8_t latched_[5] = {0, 0, 0, 0, 0};

    void sync();
    void encode_latched();
};

// Cartridge: header parsing and the supported mappers:
//   ROM-only, MBC1 (+MBC1M detection), MBC2, MBC3 (+RTC), MBC5 (+rumble),
//   MBC6 (dual 8 KiB ROM/flash windows, 1 MiB flash with commands, 32 KiB RAM),
//   MBC7 (accelerometer, 93C56 EEPROM, rumble), HuC1 (MBC1 banking + IR stub),
//   HuC3 (banking + RTC/IR command registers), MMM01 (footer header, boot
//   mapping, unlock registers), TAMA5 (register/4-bit ports, RTC skeleton) and
//   the Game Boy Camera controller (registers + capture into SRAM bank 0).
class Cartridge {
public:
    static constexpr size_t kRtcTrailerSize = 16;  // "RTC1" trailer in .sav files
    static constexpr size_t kMbc7EepromSize = 256; // 128 x 16-bit words (93C56)
    static constexpr size_t kTama5MemorySize = 32;
    static constexpr size_t kMbc6FlashSize = 1u << 20;     // 2 x 512 KiB
    static constexpr size_t kMbc6HiddenSize = 256;
    static constexpr size_t kMbc6RamSize = 32 * 1024;      // 4 x 8 KiB
    static constexpr size_t kCameraWidth = 128;
    static constexpr size_t kCameraHeight = 112;
    static constexpr size_t kCameraOffset = 0x100;
    static constexpr size_t kCameraBytes = 14 * 16 * 16;  // 3584 bytes (2bpp tiles)
    static constexpr int kCameraSensorRegs = 8;
    static constexpr int kCameraSensorBitsPerReg = 11;
    static constexpr int kCameraSensorShiftBits = kCameraSensorRegs * kCameraSensorBitsPerReg;
    static constexpr uint16_t kTiltNeutral = 0x81D0;  // MBC7 0 g raw value
    static constexpr int kTiltCountsPerG = 0x70;      // Pan Docs: ~0x70 counts per 1 g
    static constexpr uint32_t kTiltDefaultRateQ16 = 32;  // 1/2048 raw unit per M-cycle

    Cartridge();

    // Loads a ROM image. On failure returns false and (optionally) sets `error`.
    bool load(std::vector<uint8_t> rom, std::string* error = nullptr);
    void unload();
    bool loaded() const { return loaded_; }

    const CartridgeHeader& header() const { return header_; }
    Mapper mapper() const { return mapper_; }
    bool supports_cgb() const { return header_.cgb_support; }
    bool cgb_only() const { return header_.cgb_only; }
    bool has_battery() const { return header_.has_battery; }
    bool has_rtc() const { return header_.has_rtc; }
    bool has_ram() const { return !ram_.empty(); }
    // MBC1 multicart wiring detected in a 1 MiB image: none, four 256 KiB
    // slots (MBC1M: bank1 bit 4 ignored, bank2 bits 4-5) or two 512 KiB
    // slots (headers at banks 0 and 0x20, standard 1 MiB MBC1 banking).
    enum class Mbc1Multicart { None, Four256K, Two512K };
    bool mbc1_multicart() const { return mbc1_multicart_ != Mbc1Multicart::None; }
    Mbc1Multicart mbc1_multicart_variant() const { return mbc1_multicart_; }
    // Header offset (0 for normal carts, footer block for MMM01 carts).
    size_t header_offset() const { return header_offset_; }

    // Replaces the host clock (unix-like seconds) for all RTC-bearing mappers.
    void set_time_source(std::function<uint32_t()> source);

    // Rumble motor state: MBC5 RAM bank bit 3, MBC7 0x4000 register bit 3.
    bool rumble_active() const {
        if (!header_.has_rumble) return false;
        if (mapper_ == Mapper::MBC5) return mbc5_rumble_;
        if (mapper_ == Mapper::MBC7) return mbc7_rumble_;
        return false;
    }
    // Called whenever the rumble output changes.
    void set_rumble_callback(std::function<void(bool)> callback) {
        rumble_callback_ = std::move(callback);
    }
    // Monotonic counter of real rumble output changes (MBC5/MBC7 plus motor
    // off on unload and output changes on save-state restore). Hosts can poll
    // it together with rumble_active() instead of using the callback; the
    // counter is part of the save-state.
    uint32_t rumble_event_count() const { return rumble_events_; }
    void set_rumble_event_count(uint32_t count) { rumble_events_ = count; }
    // Re-emits the current motor state (used after restoring a save-state so
    // the host motor output follows the restored machine).
    void announce_rumble_state() {
        if (rumble_callback_) rumble_callback_(rumble_active());
    }
    // Called after a successful save-state restore with the motor state from
    // before the restore: counts a real output change and announces the
    // restored state once.
    void restore_rumble_state(bool previous_active) {
        if (rumble_active() != previous_active) ++rumble_events_;
        announce_rumble_state();
    }

    // MBC7 accelerometer: host callback pulls the sensor values on latch (0xAA).
    // Without a callback the stored values (default neutral 0x81D0) are used.
    void set_accelerometer_callback(std::function<void(uint16_t&, uint16_t&)> callback) {
        accel_callback_ = std::move(callback);
    }
    void set_accelerometer_values(uint16_t x, uint16_t y);
    uint16_t mbc7_accel_x() const { return mbc7_x_; }
    uint16_t mbc7_accel_y() const { return mbc7_y_; }
    bool mbc7_latched() const { return mbc7_latched_; }

    // Round 22 tilt model (Kirby Tilt / MBC7): the host sets a target tilt in
    // raw axis units relative to the calibrated neutral; the axes slew towards
    // the target over time (Cartridge::tick, Q16 fixed point). Latching (0xAA)
    // turns a changed axis pair into a tilt event, like the rumble counter.
    // set_accelerometer_values() (legacy path) disables the model and uses the
    // raw values directly until the next tilt/calibration call.
    void set_tilt_target(int x_delta, int y_delta);
    // Documented scale helper: +/-1 g = +/-0x70 raw counts around neutral.
    // Positive x_mg raises the raw X value (towards the left), positive y_mg
    // raises the raw Y value (towards the top), following Pan Docs MBC7.
    void set_tilt_acceleration_mg(int32_t x_mg, int32_t y_mg);
    void set_tilt_neutral(uint16_t x, uint16_t y);
    void calibrate_tilt();  // current raw axis pair becomes the 0 g neutral
    void set_tilt_rate_q16(uint32_t rate_q16) { tilt_rate_q_ = rate_q16; }
    uint32_t tilt_rate_q16() const { return tilt_rate_q_; }
    int tilt_target_x() const { return tilt_target_x_; }
    int tilt_target_y() const { return tilt_target_y_; }
    int tilt_offset_x() const { return tilt_pos_q_x_ >> 16; }
    int tilt_offset_y() const { return tilt_pos_q_y_ >> 16; }
    uint16_t tilt_neutral_x() const { return tilt_neutral_x_; }
    uint16_t tilt_neutral_y() const { return tilt_neutral_y_; }
    uint16_t tilt_axis_x() const { return accel_x_; }
    uint16_t tilt_axis_y() const { return accel_y_; }
    bool tilt_model_active() const { return tilt_model_active_; }
    uint32_t tilt_event_count() const { return tilt_events_; }
    void set_tilt_event_count(uint32_t count) { tilt_events_ = count; }
    void set_tilt_callback(std::function<void(uint16_t, uint16_t)> callback) {
        tilt_callback_ = std::move(callback);
    }
    // Camera sensor model constants (round 48/50; documented in README and
    // MODEL.md). Noise: Raphael-Boichot sensor guide section 19.12 (2 mV RMS
    // read noise, inferred from the M64282FP noise specification); dark noise
    // adds a shot-noise-like sqrt(exposure) term (round 50 model value).
    // Threshold scale: 3.0 V over the 8-bit matrix byte (Pan Docs camera
    // exposure/threshold model, inferred). Dark current: 0.011 V/s * exposure
    // time (fit on camera 1, Sensor-Guide section 19.12). Vignetting: model
    // value, cos^4 optical falloff approximated by a radial factor that
    // reaches -1.94 dB at the corner (~-2.1 dB corner measurement).
    static constexpr double kCameraNoiseRmsVolts = 0.002;
    static constexpr double kCameraDarkNoiseRmsVoltsPerRootSec = 0.006;
    static constexpr double kCameraThresholdScaleVolts = 3.0;
    static constexpr double kCameraDarkCurrentVoltsPerSec = 0.011;
    static constexpr double kCameraVignetteStrength = 0.20;
    size_t eeprom_size() const { return kMbc7EepromSize; }
    uint8_t eeprom_byte(size_t index) const;
    bool mbc7_eeprom_ewen() const { return mbc7_ee_ewen_; }
    // 93LC56 self-timed write/erase busy cycle model (1 M-cycle per tick,
    // 1 M-cycle = 4 T = 4/4.194304 MHz = 0.9537 us).
    // Microchip 93LC56 (DS21794G) maximum timings: TWC 6 ms (AA/LC),
    // TEC 6 ms, TWL 15 ms (4.5-5.5 V) -> ceil(ms / 0.9537 us):
    // 6291 / 6291 / 15729 M-cycles.
    static constexpr uint32_t kMbc7EeWriteBusyMCycles = 6291;
    static constexpr uint32_t kMbc7EeEraseBusyMCycles = 6291;
    static constexpr uint32_t kMbc7EeEralBusyMCycles = 6291;
    static constexpr uint32_t kMbc7EeWralBusyMCycles = 15729;
    bool mbc7_eeprom_busy() const { return mbc7_ee_busy_ != 0; }
    uint32_t mbc7_eeprom_busy_mcycles() const { return mbc7_ee_busy_; }

    // HuC1 infrared stub (register window selected by writing low nibble 0xE).
    bool huc1_ir_mode() const { return huc1_ir_mode_; }
    bool huc1_ir_led() const { return huc1_ir_led_; }
    bool huc1_ir_light() const { return huc1_ir_light_; }
    void set_huc1_ir_light(bool light) { huc1_ir_light_ = light; }

    // HuC3 command/IR/RTC state.
    uint8_t huc3_mode() const { return huc3_mode_; }
    bool huc3_ir_mode() const { return huc3_mode_ == 0x0E; }
    bool huc3_ir_led() const { return huc3_ir_led_; }
    // Raw receiver level (peer LED / host light) and the timed receiver
    // output after warm-up and sustained-light fade.
    bool huc3_ir_light() const { return huc3_ir_light_; }
    bool huc3_ir_sensed_light() const {
        return huc3_mode_ == 0x0E && huc3_ir_warmup_ == 0 && !huc3_ir_faded_ &&
               huc3_ir_light_;
    }
    bool huc3_ir_faded() const { return huc3_ir_faded_; }
    uint32_t huc3_ir_warmup_remaining() const { return huc3_ir_warmup_; }
    // SameBoy-derived receiver conventions (not measured hardware values):
    // 32000 M-cycles warm-up after mode E entry, 23000..25048 M-cycles
    // sustained light until the receiver adapts (fades).
    static constexpr uint32_t kHuc3IrWarmupMCycles = 32000;
    static constexpr uint32_t kHuc3IrDecayMCycles = 25048;
    void set_huc3_ir_light(bool light) { huc3_ir_light_ = light; }
    // Couple two HuC3 carts: the peer's IR LED drives this cart's receiver
    // (own LED is not seen); nullptr restores host-controlled light.
    void set_huc3_ir_peer(Cartridge* peer) { huc3_ir_peer_ = peer; }
    bool huc3_ir_connected() const { return huc3_ir_peer_ != nullptr; }
    uint32_t huc3_ir_event_count() const { return huc3_ir_events_; }
    void set_huc3_ir_event_count(uint32_t count) { huc3_ir_events_ = count; }
    uint32_t huc3_rtc_minutes();
    uint32_t huc3_rtc_days();
    uint8_t huc3_register(uint8_t index) const { return huc3_regs_[index] & 0x0F; }

    bool mmm01_mapped() const { return mmm01_mapped_; }

    uint32_t tama5_rejections() const { return tama5_rejections_; }
    uint8_t tama5_last_rejected() const { return tama5_last_rejected_; }
    bool tama5_timer_enabled() const { return tama5_timer_enabled_; }
    bool tama5_alarm_enabled() const { return tama5_alarm_enabled_; }
    uint8_t tama5_rtc_nibble(int page, int reg) const;

    // MBC30: MBC3-compatible mapper with an 8-bit ROM bank register (256
    // banks / 4 MiB), 8 RAM banks (64 KiB addressable) and the same RTC
    // selectors 0x08-0x0C. Detected only for real MBC3+RAM headers (types
    // 0x10/0x12/0x13) whose complete image proves MBC30: RAM code 0x05
    // (64 KiB, e.g. Japanese Pokemon Crystal) or a declared ROM above 2 MiB
    // (e.g. 4 MiB). RAM code 0x04 is not an MBC30 size; it is only accepted
    // with a ROM that already proves MBC30 and then maps the lower 64 KiB.
    bool is_mbc30() const { return mapper_ == Mapper::MBC30; }

    // MBC6: dual ROM/flash windows, 32 KiB RAM and 1 MiB flash state.
    static constexpr uint8_t kMbc6ModeArray = 0;
    static constexpr uint8_t kMbc6ModeId = 1;
    static constexpr uint8_t kMbc6ModeStatus = 2;
    static constexpr uint8_t kMbc6ModeHiddenRead = 3;
    static constexpr uint8_t kMbc6ModeProgram = 4;
    static constexpr uint8_t kMbc6ModeHiddenProgram = 5;
    uint8_t mbc6_ram_bank_a() const { return mbc6_ram_a_; }
    uint8_t mbc6_ram_bank_b() const { return mbc6_ram_b_; }
    bool mbc6_flash_enabled() const { return mbc6_flash_enable_; }
    bool mbc6_flash_write_enabled() const { return mbc6_flash_write_enable_; }
    bool mbc6_sector0_protected() const { return mbc6_sector0_protected_; }
    uint8_t mbc6_flash_mode() const { return mbc6_flash_mode_; }
    uint8_t mbc6_rom_bank_a() const { return mbc6_bank_a_; }
    uint8_t mbc6_rom_bank_b() const { return mbc6_bank_b_; }
    bool mbc6_flash_selected_a() const { return mbc6_flash_a_; }
    bool mbc6_flash_selected_b() const { return mbc6_flash_b_; }
    const std::vector<uint8_t>& mbc6_flash() const { return mbc6_flash_; }
    const uint8_t* mbc6_hidden() const { return mbc6_hidden_; }
    // MBC6 flash self-timed operations (1 M-cycle per tick). The 6 ms
    // page/sector/hidden durations follow the measured ~6 ms longest
    // program/erase time (Nintendo Power notes / iceboy); chip erase uses a
    // conservative 50 ms estimate. Status bit7 is 0 while busy, bit4 reports
    // a write attempted during busy (model timeout flag).
    // MBC6 flash busy model values (no public datasheet for the Toshiba
    // TC58F585/587 mask-ROM controller timings; the Macronix MX29F008TC-14
    // command set is documented by Pan Docs/MAME but its timing table is not
    // public). Values are approximate 5 V NOR-flash class delays, see README.
    static constexpr uint32_t kMbc6PageProgramBusyMCycles = 6291;    // ~6 ms (128-byte page, model)
    static constexpr uint32_t kMbc6SectorEraseBusyMCycles = 52429;   // ~50 ms (model)
    static constexpr uint32_t kMbc6ChipEraseBusyMCycles = 524288;    // ~500 ms (model)
    static constexpr uint32_t kMbc6HiddenProgramBusyMCycles = 6291;  // ~6 ms (model)
    static constexpr uint32_t kMbc6HiddenEraseBusyMCycles = 6291;    // ~6 ms (model)
    bool mbc6_flash_busy() const { return mbc6_busy_ != 0; }
    uint32_t mbc6_flash_busy_mcycles() const { return mbc6_busy_; }
    bool mbc6_flash_timeout() const { return mbc6_timeout_; }
    uint8_t mbc6_flash_pending_op() const { return mbc6_pending_op_; }
    // Successive status reads during busy toggle DQ6 (and DQ2 for erase).
    uint8_t mbc6_flash_toggle_phase() const { return mbc6_toggle_; }

    // Game Boy Camera state.
    bool camera_regs_selected() const { return (ram_bank_ & 0x10) != 0; }
    bool camera_capture_active() const { return cam_busy_; }
    uint32_t camera_capture_remaining() const { return cam_remaining_; }
    uint32_t camera_capture_total() const { return cam_total_; }
    uint32_t camera_rejections() const { return cam_rejections_; }
    uint8_t camera_last_rejected() const { return cam_last_rejected_; }
    // Round 22 sensor interface: A000 bit 0 is the EXEC/trigger (capture
    // active), the 8 sensor registers are latched from A001-A005 plus the P/M/X
    // bits and shifted out serially (8 x 11 bits) during the first 176 M-cycles
    // of a fresh capture.
    uint8_t camera_sensor_register(int index) const {
        return (index >= 0 && index < kCameraSensorRegs) ? cam_sensor_[index] : 0;
    }
    uint8_t camera_sensor_bits_p() const { return cam_sensor_[4]; }
    uint8_t camera_sensor_bits_m() const { return cam_sensor_[5]; }
    uint8_t camera_sensor_bits_x() const { return cam_sensor_[6]; }
    int camera_shift_bits_shifted() const { return cam_shift_bits_; }
    int camera_sensor_serial_bit(int bit_index) const;  // 0..87, LSB first
    bool camera_matrix_configured() const;
    // Mock image callback: fills 128*112 pixel levels (0..3, row-major).
    void set_camera_image_callback(std::function<void(uint8_t*)> callback) {
        camera_image_callback_ = std::move(callback);
    }
    // Raw 8-bit sensor callback: fills 128*112 samples (0..255, row-major).
    // Precedence over the level callback; the threshold grid compares the
    // raw samples directly (after the documented cell order and invert bit).
    void set_camera_raw_callback(std::function<void(uint8_t*)> callback) {
        camera_raw_callback_ = std::move(callback);
    }
    bool camera_raw_callback_set() const { return static_cast<bool>(camera_raw_callback_); }
    // Round 24 scene callback: fills 128*112 scene illuminances in lux at the
    // sensor face (row-major). Takes precedence over the raw and level
    // callbacks and runs the documented M64282FP/MAC-GBD sensor model:
    // light response curves, exposure, gain, offset/Vref, edge kernel, dark
    // current, 2 mV rms Gaussian noise (inferred) and the 48 threshold bytes
    // with their comparator polarity. Unspecified values stay assumptions and
    // are marked in the README.
    void set_camera_scene_callback(std::function<void(float*)> callback) {
        camera_scene_callback_ = std::move(callback);
    }
    bool camera_scene_callback_set() const {
        return static_cast<bool>(camera_scene_callback_);
    }
    // Model helpers: light response of the M64282FP datasheet curves at
    // 20 dB (returns mV, input-referred /10 by the sensor model), and the
    // MAC-GBD dither matrix builder from four anchors (mode 0 flat, 1 4x4
    // Bayer ramp, 2 2x2 level blocks). Returns false on invalid arguments.
    static double camera_light_signal_mv(double lux, double exposure_seconds);
    static bool camera_build_dither_matrix(const uint8_t anchors[4], int mode,
                                           uint8_t out[48]);
    // Last scene-capture sensor voltage at pixel (x, y) in volts (debug/tests;
    // cleared on reset/unload).
    float camera_last_voltage(int x, int y) const;
    // Deterministic noise frame index (incremented after every scene capture,
    // serialized in the save-state; part of the per-frame noise seed).
    uint32_t camera_frame_index() const { return cam_frame_; }
    void set_camera_frame_index(uint32_t frame) { cam_frame_ = frame; }
    // Threshold matrix cell for pixel (x, y): rows of four, cell 4*(y%4)+(x%4).
    static constexpr int camera_matrix_cell(int x, int y) {
        return ((y & 3) << 2) | (x & 3);
    }

    uint8_t read(uint16_t addr) const;                 // 0x0000-0x7FFF
    uint8_t read_ram(uint16_t addr) const;             // 0xA000-0xBFFF
    void write_control(uint16_t addr, uint8_t value);  // 0x0000-0x7FFF
    void write_ram(uint16_t addr, uint8_t value);      // 0xA000-0xBFFF
    // Advances time-based peripherals (camera capture, one M-cycle per call).
    void tick();

    size_t rom_banks() const { return rom_banks_; }
    size_t ram_banks() const { return ram_banks_; }
    uint16_t rom_bank_low() const;   // bank mapped at 0x0000-0x3FFF
    uint16_t rom_bank_high() const;  // bank mapped at 0x4000-0x7FFF
    uint8_t ram_bank_selected() const;
    bool ram_enabled() const { return mapper_ == Mapper::HuC1 ? true : ram_enable_; }

    std::vector<uint8_t>& ram() { return ram_; }
    const std::vector<uint8_t>& ram() const { return ram_; }
    std::vector<uint8_t> eeprom_bytes() const;
    const std::vector<uint8_t>& rom() const { return rom_; }
    Rtc& rtc() { return rtc_; }
    const Rtc& rtc() const { return rtc_; }

    // Battery save file (.sav): cartridge RAM plus optional mapper-specific
    // data (MBC3/HuC3 RTC trailer, MBC7 EEPROM, TAMA5 32-byte memory).
    size_t save_ram_size() const;
    std::vector<uint8_t> export_save_ram();
    bool import_save_ram(const std::vector<uint8_t>& data);

    void serialize(StateIO& s, bool legacy_mbc5_rumble = false);
    // Round 22 extension payload (camera sensor/shift register, tilt model,
    // HuC3 IR event counter). Stored in GameBoy's versioned GB23 block (GB22
    // payload prefix) so the legacy v5 offsets used by the frontend do not move.
    void serialize_round22(StateIO& s);
    // Resets the round-22 extension fields to their defaults (legacy v5 load).
    void reset_round22_state();
    // Round 27 extension payload (MBC6/MBC7 busy engines, HuC3 IR timing),
    // stored in GameBoy's GB27 block after the unchanged GB23 payload.
    void serialize_round27(StateIO& s);
    void reset_round27_state();
    // Round 50 extension payload: MBC6 status toggle phase and camera noise
    // frame index, stored at the end of the GB27 extension (v12).
    void serialize_round50(StateIO& s);
    void reset_round50_state();
    // Loads state layouts from save-state versions 1-4 (layout coding, see
    // GameBoy::load_state): 1, 2, 31/32/33 (v3 variants), 4.
    void deserialize_legacy(StateIO& s, int layout);

private:
    bool loaded_ = false;
    Mbc1Multicart mbc1_multicart_ = Mbc1Multicart::None;
    Mapper mapper_ = Mapper::RomOnly;
    CartridgeHeader header_;
    size_t header_offset_ = 0;
    std::vector<uint8_t> rom_;
    std::vector<uint8_t> ram_;
    size_t rom_banks_ = 0;
    size_t ram_banks_ = 0;
    Rtc rtc_;

    // Mapper registers shared by MBC1/MBC2/MBC3/MBC5/HuC1/HuC3/MBC7/MMM01.
    bool ram_enable_ = false;
    uint8_t bank1_ = 1;
    uint8_t bank2_ = 0;
    uint8_t banking_mode_ = 0;
    uint16_t rom_bank_ = 1;
    uint8_t ram_bank_ = 0;
    bool mbc5_rumble_ = false;
    uint32_t rumble_events_ = 0;  // monotonic output transition counter
    uint8_t rtc_latch_prev_ = 0xFF;
    std::function<void(bool)> rumble_callback_;
    std::function<uint32_t()> time_source_;
    std::function<void(uint16_t&, uint16_t&)> accel_callback_;
    std::function<void(uint16_t, uint16_t)> tilt_callback_;
    std::function<void(uint8_t*)> camera_image_callback_;
    std::function<void(uint8_t*)> camera_raw_callback_;
    std::function<void(float*)> camera_scene_callback_;

    // MBC7 state.
    bool mbc7_enable1_ = false;
    bool mbc7_enable2_ = false;
    bool mbc7_latched_ = false;
    bool mbc7_rumble_ = false;
    uint16_t mbc7_x_ = 0x8000;
    uint16_t mbc7_y_ = 0x8000;
    uint16_t accel_x_ = 0x81D0;
    uint16_t accel_y_ = 0x81D0;
    uint8_t mbc7_eeprom_ = 0;   // CS/CLK/DI pin register (0xA080)
    uint16_t mbc7_ee_words_[128] = {};
    bool mbc7_ee_ewen_ = false;
    uint8_t mbc7_ee_state_ = 0;  // 0 idle, 1 command, 2 write word, 3 write all, 4 read
    uint64_t mbc7_ee_shift_ = 0;
    uint8_t mbc7_ee_bits_ = 0;
    uint8_t mbc7_ee_addr_ = 0;
    uint16_t mbc7_ee_do_ = 0;    // remaining read bits / 0
    bool mbc7_ee_do_bit_ = false;
    bool mbc7_ee_cs_ = false;
    bool mbc7_ee_clk_ = false;
    uint32_t mbc7_ee_busy_ = 0;       // remaining M-cycles of self-timed op
    uint8_t mbc7_ee_pending_op_ = 0;  // 0 none, 1 write, 2 erase, 3 eral, 4 wral
    uint8_t mbc7_ee_pending_addr_ = 0;
    uint16_t mbc7_ee_pending_word_ = 0;

    // Round 22 tilt sensor model state (Q16 raw-axis offsets).
    bool tilt_model_active_ = false;
    uint16_t tilt_neutral_x_ = kTiltNeutral;
    uint16_t tilt_neutral_y_ = kTiltNeutral;
    int32_t tilt_target_x_ = 0;
    int32_t tilt_target_y_ = 0;
    int32_t tilt_pos_q_x_ = 0;
    int32_t tilt_pos_q_y_ = 0;
    uint32_t tilt_rate_q_ = kTiltDefaultRateQ16;
    uint32_t tilt_events_ = 0;

    // HuC1 IR stub.
    bool huc1_ir_mode_ = false;
    bool huc1_ir_led_ = false;
    bool huc1_ir_light_ = false;

    // HuC3 RTC / command registers.
    uint8_t huc3_mode_ = 0;
    uint8_t huc3_cmd_ = 0;
    uint8_t huc3_arg_ = 0;
    uint8_t huc3_result_ = 0;
    uint8_t huc3_index_ = 0;
    uint8_t huc3_regs_[256] = {};
    uint32_t huc3_rtc_seconds_ = 0;
    uint32_t huc3_rtc_base_host_ = 0;
    bool huc3_ir_led_ = false;
    bool huc3_ir_light_ = false;
    Cartridge* huc3_ir_peer_ = nullptr;  // host wiring, not serialized
    uint32_t huc3_ir_events_ = 0;
    uint32_t huc3_ir_warmup_ = 0;  // M-cycles remaining after mode E entry
    uint32_t huc3_ir_run_ = 0;     // continuous bright M-cycles after warm-up
    bool huc3_ir_faded_ = false;

    // MMM01 registers.
    bool mmm01_mapped_ = false;
    uint8_t mmm01_ram_mask_ = 0;
    uint8_t mmm01_bank_low_ = 0;
    uint8_t mmm01_bank_mid_ = 0;
    uint8_t mmm01_ram_low_ = 0;
    uint8_t mmm01_ram_high_ = 0;
    uint8_t mmm01_bank_high_ = 0;
    uint8_t mmm01_we_disable_ = 0;
    uint8_t mmm01_mode_ = 0;
    uint8_t mmm01_mask_ = 0;
    uint8_t mmm01_mux_ = 0;

    // TAMA5 registers, 32-byte memory and RTC pages.
    uint8_t tama5_reg_ = 0;
    uint8_t tama5_data_in_low_ = 0;
    uint8_t tama5_data_in_high_ = 0;
    uint8_t tama5_cmd_high_ = 0;
    uint8_t tama5_out_low_ = 0;
    uint8_t tama5_out_high_ = 0;
    uint8_t tama5_bank_low_ = 1;
    uint8_t tama5_bank_high_ = 0;
    uint8_t tama5_mem_[kTama5MemorySize] = {};
    uint8_t tama5_rtc_pages_[3][13] = {};  // alarm (page 1), free RAM pages 2/3
    uint8_t tama5_rtc_regsel_ = 0;
    uint8_t tama5_rtc_value_ = 0;
    bool tama5_timer_enabled_ = true;
    bool tama5_alarm_enabled_ = false;
    uint32_t tama5_rtc_seconds_ = 0;     // unix-like seconds of the RTC calendar
    uint32_t tama5_rtc_base_host_ = 0;
    uint32_t tama5_rejections_ = 0;
    uint8_t tama5_last_rejected_ = 0;

    // MBC6 registers, flash state machine and memories.
    uint8_t mbc6_ram_a_ = 0;
    uint8_t mbc6_ram_b_ = 0;
    bool mbc6_flash_enable_ = false;
    bool mbc6_flash_write_enable_ = false;
    uint8_t mbc6_bank_a_ = 0;
    uint8_t mbc6_bank_b_ = 0;
    bool mbc6_flash_a_ = false;
    bool mbc6_flash_b_ = false;
    uint8_t mbc6_flash_mode_ = 0;
    uint8_t mbc6_flash_state_ = 0;
    bool mbc6_sector0_protected_ = false;
    uint32_t mbc6_prog_page_ = 0;
    uint8_t mbc6_prog_count_ = 0;
    uint8_t mbc6_prog_buf_[128] = {};
    bool mbc6_prog_mask_[128] = {};
    uint32_t mbc6_busy_ = 0;             // remaining M-cycles
    uint8_t mbc6_pending_op_ = 0;        // 0 none, 1 page, 2 sector, 3 chip, 4 hidden page, 5 hidden erase
    uint32_t mbc6_pending_offset_ = 0;
    bool mbc6_timeout_ = false;
    mutable uint8_t mbc6_toggle_ = 0;    // DQ6/DQ2 toggle phase for status reads
    std::vector<uint8_t> mbc6_flash_;
    uint8_t mbc6_hidden_[kMbc6HiddenSize] = {};

    // Game Boy Camera registers/capture.
    uint8_t cam_regs_[0x36] = {};
    uint8_t cam_latched_[0x36] = {};
    bool cam_busy_ = false;
    bool cam_paused_ = false;
    uint32_t cam_remaining_ = 0;
    uint32_t cam_total_ = 0;
    uint32_t cam_rejections_ = 0;
    uint8_t cam_last_rejected_ = 0;
    uint8_t cam_sensor_[kCameraSensorRegs] = {};
    int cam_shift_bits_ = 0;    // serial sensor bits shifted out (0..88)
    uint8_t cam_shift_clock_ = 0;  // M-cycles into the current sensor clock
    std::vector<float> cam_last_volts_;  // debug/tests, not serialized
    uint32_t cam_frame_ = 0;             // per-frame noise seed counter

    void reset_runtime();
    void update_rumble(bool before);
    uint32_t host_now() const;
    void sync_huc3_rtc();
    void execute_huc3_command();
    void sync_tama5_rtc();
    void tama5_write_timer_nibble(int index, uint8_t value);
    uint8_t tama5_read_timer_nibble(int index);
    void tama5_mcu_command(uint8_t command);
    void mbc7_ee_write_pins(uint8_t value);
    void mbc7_ee_clock(bool di);
    void mbc7_ee_reset();
    void mbc7_ee_reset_interface();
    void mbc7_ee_command(uint64_t bits);
    void camera_start_or_pause(uint8_t value);
    void camera_latch_sensor();
    void camera_render_pixel(const uint8_t* samples, size_t x, size_t y, bool raw_mode,
                             uint8_t& out_color) const;
    void render_camera_image();
    void render_camera_scene(const float* scene);
    void tick_tilt();
    uint8_t mbc6_read_window(uint16_t addr, bool window_b) const;
    void mbc6_write_flash(uint16_t addr, bool window_b, uint8_t value);
    void mbc6_flash_commit_program();
    void mbc6_flash_erase_sector(uint32_t flash_offset);
    void mbc6_flash_erase_chip();
    void mbc6_start_busy(uint8_t op, uint32_t pending_offset, uint32_t cycles);
    void mbc6_apply_pending();
    void mbc7_ee_start_busy(uint8_t op, uint8_t addr, uint16_t word, uint32_t cycles);
    void mbc7_ee_apply_pending();

    void parse_header();
    uint16_t map_low_bank() const;
    uint16_t map_high_bank() const;
    uint16_t mask_rom_bank(uint16_t bank) const;
    uint8_t read_ram_byte(uint8_t bank, uint16_t offset) const;
    void write_ram_byte(uint8_t bank, uint16_t offset, uint8_t value);
};

}  // namespace polycore::gb
