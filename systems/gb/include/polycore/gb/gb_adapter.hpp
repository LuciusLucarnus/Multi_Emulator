/* ============================================================================
 * PolyCore GB adapter  (ADAPTER LAYER - plug point for the common PolyCore core)
 * ----------------------------------------------------------------------------
 * The shared PolyCore core/ did not exist when this Game Boy core was written.
 * This file defines the small interface the GB core needs from the host:
 *
 *   - bus read/write  : gb_bus_read() / gb_bus_write()
 *   - frame callback  : GbHostCallbacks.on_frame (pixels + audio)
 *   - audio callback  : GbHostCallbacks.on_audio
 *   - save-state      : gb_save_state() / gb_load_state()
 *
 * It is a stable C API (no C++ types in the interface), so the common core,
 * the debugger and the frontend can bind it directly. When the shared core
 * lands, replace the glue in src/gb_adapter.cpp with thin forwards to the
 * common bus/frame/save-state interfaces; the emulation code below
 * (CPU, PPU, APU, timer, cartridge) does not need to change.
 * ========================================================================== */

#ifndef POLYCORE_GB_ADAPTER_H
#define POLYCORE_GB_ADAPTER_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct GbCore GbCore;

/* Frame callback.
 *   pixels        : 160x144 pixels, 0xAARRGGBB (never NULL)
 *   audio         : interleaved stereo int16 samples (L, R), 44100 Hz
 *   audio_frames  : number of stereo frames (samples / 2); audio may be NULL
 */
typedef void (*GbFrameCallback)(void* user, const uint32_t* pixels, int width, int height,
                                const int16_t* audio, size_t audio_frames);

/* Optional audio callback, called before the frame callback. */
typedef void (*GbAudioCallback)(void* user, const int16_t* samples, size_t stereo_frames);

typedef struct GbHostCallbacks {
    void* user;
    GbFrameCallback on_frame;
    GbAudioCallback on_audio;
} GbHostCallbacks;

/* Serial link completion callback: called for every finished 8-bit transfer
 * with the byte shifted out (sent) and the byte shifted in (received). */
typedef void (*GbSerialCallback)(void* user, uint8_t sent, uint8_t received);

/* SGB SOUND packet event callback (round 48): packed = A | B<<8 | attr<<16 |
 * music<<24, sequence starts at 1 and increments per valid SOUND packet. */
typedef void (*GbSgbSoundCallback)(void* user, uint32_t packed, uint32_t sequence);

/* Rumble motor callback: called when the haptic output changes (MBC5/MBC7). */
typedef void (*GbRumbleCallback)(void* user, int active);

/* MBC7 accelerometer pull callback: called on latch (0xAA), fills raw 16-bit
 * X/Y register values (nominal neutral 0x81D0). */
typedef void (*GbAccelerometerCallback)(void* user, uint16_t* x, uint16_t* y);

/* MBC7 tilt event callback: called when a latch (0xAA) sees changed axes.
 * Values are the raw 16-bit axis readings that were latched. */
typedef void (*GbTiltCallback)(void* user, int x, int y);

/* Game Boy Camera mock image callback: fills width*height pixel levels 0..3
 * (row-major; 128x112). */
typedef void (*GbCameraCallback)(void* user, uint8_t* pixels, int width, int height);
/* Raw Game Boy Camera sensor callback: fills width*height 8-bit samples 0..255
 * (row-major; 128x112). It takes precedence over the level callback. */
typedef void (*GbCameraRawCallback)(void* user, uint8_t* samples, int width, int height);
/* Scene callback (round 24): fills width*height scene illuminances in lux at
 * the sensor face (row-major; 128x112). Takes precedence over the raw and
 * level callbacks and runs the M64282FP/MAC-GBD sensor model. */
typedef void (*GbCameraSceneCallback)(void* user, float* lux, int width, int height);

/* Host clock callback: returns unix-like seconds for cart RTCs. */
typedef uint32_t (*GbTimeCallback)(void* user);

/* Game Boy Printer image callback: called once per queued print job with
 * the complete 160x144 2bpp tile image (20x18 tiles, 16 bytes/tile; bit 1
 * of each colour is in the second byte of the row). The pointer is valid
 * during the callback; use gb_printer_image_byte() afterwards. */
typedef void (*GbPrinterCallback)(void* user, const uint8_t* image, int width, int height);

/* ---- lifecycle ---- */
GbCore* gb_create(void);
void gb_destroy(GbCore* core);
void gb_set_callbacks(GbCore* core, GbHostCallbacks callbacks);
/* Loads a ROM image from memory. Returns 1 on success, 0 on error
 * (see gb_last_error()). */
int gb_load_rom(GbCore* core, const uint8_t* rom, size_t size);
/* Convenience: loads a ROM file from disk. Returns 1 on success. */
int gb_load_rom_file(GbCore* core, const char* path);
void gb_reset(GbCore* core);
/* User-supplied boot ROM: size 256 (DMG) or 2304 (CGB) bytes; size 0 clears.
 * Takes effect on the next reset/load. Returns 1 on success. */
int gb_set_boot_rom(GbCore* core, const uint8_t* data, size_t size);
int gb_boot_rom_active(const GbCore* core);
/* Hardware mode: 0 auto, 1 DMG, 2 CGB. Returns 1 on success; resets when a
 * ROM is loaded. */
int gb_set_hardware_mode(GbCore* core, int mode);
/* Optional GBC LCD colour correction (0 = off [default], non-zero = on).
 * Host setting, not part of the save-state; affects CGB and CGB DMG-compat
 * rendering only. */
void gb_set_color_correction(GbCore* core, int enabled);
int gb_color_correction(const GbCore* core);

/* ---- serial link (host interface) ---- */
/* Completion callback for 8-bit serial transfers; pass NULL to clear. */
void gb_set_serial_callback(GbCore* core, void* user, GbSerialCallback callback);
/* Deliver a partner byte to a core waiting in external-clock mode (clocks
 * all 8 bits and completes the transfer). Returns 1 if a transfer completed. */
int gb_serial_send_byte(GbCore* core, uint8_t value);
/* Couple two cores bit-for-bit (internal-clock side clocks the peer's
 * external-clock transfer, full duplex). Returns 1 on success. */
int gb_serial_connect(GbCore* core, GbCore* peer);
/* Couple 2-4 cores in a ring: core is port 0, peers[] are ports 1..count
 * (count 1..3). Each port sends to the next and receives from the previous.
 * Returns 1 on success, 0 on invalid arguments. */
int gb_serial_connect_ring(GbCore* core, GbCore* const* peers, int count);
int gb_serial_disconnect(GbCore* core);
/* Cable delay in T-cycles (clamped to 0..65535). Returns 1 on success. */
int gb_set_serial_cable_delay(GbCore* core, int t_cycles);

/* ---- CGB PCM12/PCM34 digital taps (FF76/FF77) ---- */
/* Returns the PCM byte 0..255 for reg 0x76 or 0x77 (DMG reads 0xFF),
 * or -1 for a NULL core / unsupported register. */
int gb_pcm(const GbCore* core, int reg);

/* ---- rumble haptics (MBC5/MBC7 rumble carts) ---- */
/* Rumble output getter and change callback; pass NULL to clear. */
int gb_rumble_active(const GbCore* core);
void gb_set_rumble_callback(GbCore* core, void* user, GbRumbleCallback callback);
/* Monotonic count of real motor output changes (guest writes, motor off on
 * cartridge unload, output changes on save-state restore). Poll this together
 * with gb_rumble_active() if no callback is wired; part of the save-state. */
uint32_t gb_rumble_events(const GbCore* core);

/* ---- Super Game Boy ---- */
/* Enables SGB hardware (DMG-based). Without a boot ROM, enabling accepts
 * commands directly; with a user-supplied DMG boot ROM commands require a
 * valid header handshake. No SGB firmware is bundled. Returns 1 on success. */
int gb_set_sgb(GbCore* core, int enabled);
int gb_sgb_hardware(const GbCore* core);
int gb_sgb_active(const GbCore* core);
/* Palette colour as raw SNES BGR555, or -1 on invalid indices. */
int gb_sgb_palette(const GbCore* core, int palette, int color);
/* Tile attribute palette (0-3) at tile coordinates, or -1 when out of range. */
int gb_sgb_attribute(const GbCore* core, int tile_x, int tile_y);
int gb_sgb_mask_mode(const GbCore* core);
int gb_sgb_chr_mask(const GbCore* core);
int gb_sgb_obj_chr_mask(const GbCore* core);
int gb_sgb_obj_chr_byte(const GbCore* core, int half, int index);
int gb_sgb_obj_oam_valid(const GbCore* core);
int gb_sgb_obj_oam_x(const GbCore* core, int index);
int gb_sgb_obj_oam_y(const GbCore* core, int index);
int gb_sgb_obj_oam_tile(const GbCore* core, int index);
int gb_sgb_obj_oam_attr(const GbCore* core, int index);
int gb_sgb_obj_oam_large(const GbCore* core, int index);
int gb_sgb_obj_palette(const GbCore* core, int palette_slot, int color);
/* Topmost OBJ pixel as 0xAARRGGBB, or 0 when transparent. */
uint32_t gb_sgb_obj_pixel(const GbCore* core, int x, int y);
int gb_sgb_icon_flags(const GbCore* core);
/* Packed SOUND registers: A | B<<8 | attributes<<16 | music<<24.
 * Active SGB sound units are mixed into the audio output. */
uint32_t gb_sgb_sound(const GbCore* core);
uint32_t gb_sgb_command_count(const GbCore* core);
int gb_sgb_last_command(const GbCore* core);
/* Round 48: SOUND packet events (host-facing event, no SNES sound chip). */
void gb_set_sgb_sound_callback(GbCore* core, void* user, GbSgbSoundCallback callback);
uint32_t gb_sgb_sound_event_count(const GbCore* core);
uint32_t gb_sgb_last_sound_event(const GbCore* core);
uint32_t gb_sgb_last_sound_event_sequence(const GbCore* core);
/* Malformed packet accounting (0 = none, see Sgb::Error enum). */
uint32_t gb_sgb_rejected_commands(const GbCore* core);
int gb_sgb_last_error(const GbCore* core);
/* Full 256x224 SGB framebuffer (0xAARRGGBB), owned by the core. */
const uint32_t* gb_sgb_full_framebuffer(const GbCore* core);
int gb_sgb_full_frame_width(const GbCore* core);
int gb_sgb_full_frame_height(const GbCore* core);

/* ---- cartridge helpers ---- */
/* True when the loaded 1 MiB MBC1 image passed the multicart checks. */
int gb_mbc1_multicart(const GbCore* core);
/* 0 = none, 2 = two 512 KiB banks, 4 = four 256 KiB MBC1M slots. */
int gb_mbc1_multicart_variant(const GbCore* core);

/* ---- host clock for cartridge RTCs (MBC3, HuC3, TAMA5) ---- */
/* Pass NULL to restore the system clock. */
void gb_set_time_source(GbCore* core, void* user, GbTimeCallback callback);

/* ---- Game Boy Printer (round 27, link-port device) ---- */
/* Connect/disconnect the printer on the serial link port (host wiring). */
void gb_set_printer_connected(GbCore* core, int connected);
int gb_printer_connected(const GbCore* core);
/* Image-data event callback (like the rumble callback); pass NULL to clear. */
void gb_set_printer_callback(GbCore* core, void* user, GbPrinterCallback callback);
uint32_t gb_printer_events(const GbCore* core);
int gb_printer_status(const GbCore* core);
int gb_printer_busy(const GbCore* core);
int gb_printer_pending_bands(const GbCore* core);
uint32_t gb_printer_packets(const GbCore* core);
uint32_t gb_printer_packet_errors(const GbCore* core);
uint32_t gb_printer_checksum_errors(const GbCore* core);
int gb_printer_width(const GbCore* core);
int gb_printer_height(const GbCore* core);
int gb_printer_image_size(const GbCore* core);
/* 2bpp image byte (0..5759) or -1 when out of range. */
int gb_printer_image_byte(const GbCore* core, int index);
/* 2-bit pixel colour (0..3) at (x, y), or -1 when out of range. */
int gb_printer_pixel(const GbCore* core, int x, int y);
/* Host-side printer fault inputs for the status byte. */
void gb_set_printer_faults(GbCore* core, int battery_low, int paper_jam, int other_error);

/* ---- MBC7 accelerometer, EEPROM and latch state ---- */
int gb_mbc7_accel_x(const GbCore* core);
int gb_mbc7_accel_y(const GbCore* core);
void gb_set_mbc7_accel(GbCore* core, int x, int y);
void gb_set_accelerometer_callback(GbCore* core, void* user, GbAccelerometerCallback callback);
int gb_mbc7_latched(const GbCore* core);
int gb_mbc7_eeprom_size(const GbCore* core);
/* EEPROM byte view (256 bytes, little-endian 16-bit words); -1 if invalid. */
int gb_mbc7_eeprom_byte(const GbCore* core, int index);
int gb_mbc7_eeprom_ewen(const GbCore* core);
int gb_mbc7_eeprom_busy(const GbCore* core);
uint32_t gb_mbc7_eeprom_busy_mcycles(const GbCore* core);
/* Tilt model: target raw axis delta relative to the calibrated neutral; the
 * axes slew there over time (default rate 1/2048 raw unit per M-cycle).
 * calibrate makes the current axis pair the new 0 g neutral. */
void gb_set_tilt_target(GbCore* core, int x_delta, int y_delta);
/* Documented MBC7 scale helper: 1 g = 0x70 counts around neutral 0x81D0.
 * Positive X is left, positive Y is top (sign matches Pan Docs). */
void gb_set_tilt_acceleration_mg(GbCore* core, int x_mg, int y_mg);
void gb_set_tilt_rate_q16(GbCore* core, uint32_t rate_q16);
void gb_tilt_calibrate(GbCore* core);
int gb_tilt_axis_x(const GbCore* core);
int gb_tilt_axis_y(const GbCore* core);
int gb_tilt_offset_x(const GbCore* core);
int gb_tilt_offset_y(const GbCore* core);
uint32_t gb_tilt_events(const GbCore* core);
void gb_set_tilt_callback(GbCore* core, void* user, GbTiltCallback callback);

/* ---- HuC1 infrared stub ---- */
int gb_huc1_ir_mode(const GbCore* core);
int gb_huc1_ir_led(const GbCore* core);
int gb_huc1_ir_light(const GbCore* core);
void gb_set_huc1_ir_light(GbCore* core, int light);

/* ---- HuC3 command/RTC/IR state ---- */
int gb_huc3_ir_mode(const GbCore* core);
int gb_huc3_ir_led(const GbCore* core);
int gb_huc3_ir_light(const GbCore* core);
void gb_set_huc3_ir_light(GbCore* core, int light);
uint32_t gb_huc3_rtc_minutes(GbCore* core);
uint32_t gb_huc3_rtc_days(GbCore* core);
int gb_huc3_register(const GbCore* core, int index);
int gb_huc3_ir_sensed_light(const GbCore* core);
int gb_huc3_ir_faded(const GbCore* core);
uint32_t gb_huc3_ir_warmup(const GbCore* core);
/* Couples two HuC3 cores: each cart's IR LED drives the other's receiver. */
int gb_huc3_ir_connect(GbCore* core, GbCore* peer);
int gb_huc3_ir_disconnect(GbCore* core);
uint32_t gb_huc3_ir_events(const GbCore* core);

/* ---- MBC3 real-time clock (live clock + latched register shadow) ---- */
/* Present only for MBC3/MBC30 cartridges with the RTC flag. */
int gb_rtc_present(const GbCore* core);
/* Synced live RTC seconds since the RTC epoch (0 for non-RTC carts). */
uint32_t gb_rtc_live_seconds(GbCore* core);
/* Latched register 0..4 (S, M, H, DL, DH), or -1 for invalid index. */
int gb_rtc_register(const GbCore* core, int index);
int gb_rtc_halted(const GbCore* core);
int gb_rtc_carry(const GbCore* core);

/* ---- MMM01, TAMA5 ---- */
int gb_mmm01_mapped(const GbCore* core);
int gb_mmm01_header_offset(const GbCore* core);
int gb_mbc6_flash_busy(const GbCore* core);
uint32_t gb_mbc6_flash_busy_mcycles(const GbCore* core);
int gb_mbc6_flash_timeout(const GbCore* core);
/* Round 50: flash mode (0 array .. 5 hidden program), pending op (0 none,
 * 1 page, 2 sector, 3 chip, 4 hidden page, 5 hidden erase) and status-read
 * toggle phase (0/1; DQ6, plus DQ2 for erase). */
int gb_mbc6_flash_mode(const GbCore* core);
int gb_mbc6_flash_pending_op(const GbCore* core);
int gb_mbc6_flash_toggle_phase(const GbCore* core);
uint32_t gb_tama5_rejections(const GbCore* core);
int gb_tama5_last_rejected(const GbCore* core);
int gb_tama5_rtc_nibble(const GbCore* core, int page, int reg);
int gb_tama5_timer_enabled(const GbCore* core);
int gb_tama5_alarm_enabled(const GbCore* core);

/* ---- Game Boy Camera ---- */
int gb_camera_active(const GbCore* core);
uint32_t gb_camera_frame_index(const GbCore* core);
uint32_t gb_camera_remaining(const GbCore* core);
uint32_t gb_camera_total(const GbCore* core);
uint32_t gb_camera_rejections(const GbCore* core);
int gb_camera_last_rejected(const GbCore* core);
/* Sensor interface: 8 latched 11-bit parameter registers (index 0..7),
 * serial bit view (0..87, LSB first) and shift-out progress. */
int gb_camera_sensor_register(const GbCore* core, int index);
int gb_camera_sensor_bit(const GbCore* core, int bit_index);
int gb_camera_shift_bits(const GbCore* core);
int gb_camera_matrix_configured(const GbCore* core);
void gb_set_camera_image_callback(GbCore* core, void* user, GbCameraCallback callback);
void gb_set_camera_raw_callback(GbCore* core, void* user, GbCameraRawCallback callback);
void gb_set_camera_scene_callback(GbCore* core, void* user, GbCameraSceneCallback callback);
/* Sensor model helpers: light response in mV at 20 dB, and dither matrix from
 * four anchors (mode 0 flat, 1 Bayer 4x4, 2 2x2 blocks). Returns 1 on ok. */
double gb_camera_light_signal_mv(double lux, double exposure_seconds);
int gb_camera_build_dither_matrix(const uint8_t* anchors, int mode, uint8_t* out48);

/* ---- GBC infrared port (FF56) ---- */
/* Couples two full CGB cores in the same process. Returns 1 on success. */
int gb_ir_connect(GbCore* core, GbCore* peer);
int gb_ir_disconnect(GbCore* core);
/* LED edge propagation delay in base clocks (0..65535, default 0). */
int gb_set_ir_delay(GbCore* core, int base_clocks);
int gb_ir_delay(const GbCore* core);
int gb_ir_signal_visible(const GbCore* core);
int gb_ir_faded(const GbCore* core);

/* ---- bus access (shared core bridge / debugger) ---- */
uint8_t gb_bus_read(GbCore* core, uint16_t addr);
void gb_bus_write(GbCore* core, uint16_t addr, uint8_t value);

/* ---- execution ---- */
/* Runs one frame, fires the frame/audio callbacks and returns T-cycles. */
int gb_run_frame(GbCore* core);
/* Runs one frame without callbacks, keeps the generated audio samples for
 * gb_audio_data()/gb_audio_frames() (used by the WASM/JS adapter). */
int gb_run_frame_raw(GbCore* core);
/* Executes one CPU instruction and returns T-cycles. */
int gb_step_instruction(GbCore* core);
/* Button mask: see include/polycore/gb/joypad.hpp (bit0 Right ... bit7 Start). */
void gb_set_buttons(GbCore* core, uint8_t button_mask);

/* ---- info ---- */
int gb_is_loaded(const GbCore* core);
int gb_is_cgb(const GbCore* core);       /* full CGB mode (not DMG compat) */
int gb_is_hardware_cgb(const GbCore* core);
int gb_is_dmg_compat(const GbCore* core);
const char* gb_last_error(const GbCore* core);

/* ---- save-states ---- */
/* Returns the required size. If out != NULL and capacity >= size, writes it. */
size_t gb_save_state(GbCore* core, uint8_t* out, size_t capacity);
/* Returns 1 on success. */
int gb_load_state(GbCore* core, const uint8_t* data, size_t size);

/* ---- round 42/43 rewind ring buffer ---- */
/* Rewind length: default 300 frames, clamped to 1..1800. The ring stores
 * up to length+1 states (current state included) as GB27 v10 delta snapshots
 * (256-byte pages, keyframe every 64 entries, hard cap 192 MiB; oldest
 * entries are evicted when the cap would be exceeded).
 * gb_rewind_set_length returns the effective length (0 for a NULL core). */
int gb_rewind_set_length(GbCore* core, int frames);
int gb_rewind_length(const GbCore* core);
/* Step back/forward through stored snapshots; returns frames moved. Running
 * a new frame after a rewind discards the abandoned future history. */
int gb_rewind_back(GbCore* core, int frames);
int gb_rewind_forward(GbCore* core, int frames);
/* Current ring position (0 = oldest, frames-1 = newest, -1 = empty). */
int gb_rewind_position(const GbCore* core);
/* Stored snapshot count, rewindable frames behind and forward frames ahead. */
int gb_rewind_frames(const GbCore* core);
int gb_rewind_back_frames(const GbCore* core);
int gb_rewind_forward_frames(const GbCore* core);
/* Bytes held by the ring (snapshot bytes + per-entry overhead). */
size_t gb_rewind_memory(const GbCore* core);
/* FNV-1a 64-bit hashes as low/high 32-bit halves (WASM-safe).
 * gb_frame_hash: last frame's 160x144 ARGB framebuffer.
 * gb_pcm_hash: last frame's new stereo int16 audio samples.
 * gb_rewind_hash: complete snapshot hash of the current ring entry.
 * gb_rewind_frame_hash/gb_rewind_pcm_hash: stored video/PCM hashes of the
 * current ring entry (0 for the initial seed). */
uint32_t gb_frame_hash_lo(const GbCore* core);
uint32_t gb_frame_hash_hi(const GbCore* core);
uint32_t gb_pcm_hash_lo(const GbCore* core);
uint32_t gb_pcm_hash_hi(const GbCore* core);
uint32_t gb_rewind_hash_lo(const GbCore* core);
uint32_t gb_rewind_hash_hi(const GbCore* core);
uint32_t gb_rewind_frame_hash_lo(const GbCore* core);
uint32_t gb_rewind_frame_hash_hi(const GbCore* core);
uint32_t gb_rewind_pcm_hash_lo(const GbCore* core);
uint32_t gb_rewind_pcm_hash_hi(const GbCore* core);

/* ---- battery-backed cartridge save RAM (.sav, incl. MBC3 RTC trailer) ---- */
size_t gb_get_save_ram_size(const GbCore* core);
/* Non-const: exporting syncs the MBC3 RTC into the trailer. */
size_t gb_read_save_ram(GbCore* core, uint8_t* out, size_t capacity);
int gb_write_save_ram(GbCore* core, const uint8_t* data, size_t size);

/* ---- video / audio buffers (WASM/JS bridge) ---- */
/* 160x144 pixels, 0xAARRGGBB, valid until the core is destroyed. */
const uint32_t* gb_framebuffer(GbCore* core);
/* Interleaved stereo int16 samples (L, R) at 44100 Hz (the APU's only output
 * rate), pending since the last gb_clear_audio(); valid until the next APU
 * tick that grows the buffer. */
const int16_t* gb_audio_data(GbCore* core);
size_t gb_audio_frames(GbCore* core);  /* stereo frames = int16 samples / 2 */
void gb_clear_audio(GbCore* core);

/* ---- frame loop + debugger helpers ---- */
/* True once the PPU reached VBlank; cleared by gb_run_frame() or explicitly. */
int gb_frame_complete(GbCore* core);
void gb_clear_frame_complete(GbCore* core);
/* Cycle cap for the current LCD/tempo state (same rule as gb_run_frame()). */
int gb_frame_budget(GbCore* core);
uint32_t gb_instruction_count(GbCore* core);
/* Packed debug words, 12 uint32 values in this order:
 *   [0] A | F<<8 | B<<16 | C<<24
 *   [1] D | E<<8 | H<<16 | L<<24
 *   [2] SP | PC<<16
 *   [3] status bits: 0x01 IME, 0x02 EI pending, 0x04 HALTed, 0x08 HALT bug,
 *       0x10 locked (fatal), 0x20 CGB mode, 0x40 double speed, 0x80 LCD on,
 *       0x100 frame complete, 0x200 boot ROM mapped, 0x400 DMG compatibility
 *       mode (CGB hardware), 0x800 CGB hardware
 *   [4] PPU mode | line<<8 | dot<<16
 *   [5] mapper: 0 ROM-only, 1 MBC1, 2 MBC3, 3 MBC5, 4 MBC2, 5 unsupported,
 *       6 MBC7, 7 HuC1, 8 HuC3, 9 MMM01, 10 TAMA5, 11 Game Boy Camera,
 *       12 MBC6, 13 MBC30
 *   [6] ROM banks, [7] RAM size in bytes (raw cart RAM, without RTC trailer),
 *   [8] header: CGB flag | cart type<<8 | battery<<16 | RTC<<17 | rumble<<18
 *   [9] round-8 flags: bit0 rumble output, bit1 SGB hardware, bit2 SGB active,
 *       bit3 MBC1 multicart, bit4 STOP speed-switch wait, bit5 STOP low-power
 *       halt, bit6 STOP speed switch pending, bit7 IR LED on, bit8 IR receiver
 *       sees light, bit9 MBC7 mapper
 *   [10] round-9 flags: bit0 HuC1 IR mode, bit1 HuC1 LED, bit2 HuC1 light,
 *       bit3 HuC3 IR mode, bit4 HuC3 LED, bit5 HuC3 light, bit6 MMM01 mapped,
 *       bit7 MBC7 latched, bit8 MBC7 rumble, bit9 camera regs selected,
 *       bit10 camera busy, bit11 MBC7 EEPROM write-enabled, bit12 MBC6
 *       flash enabled, bit13 MBC6 flash write enabled, bit14 MBC6 sector 0
 *       protected
 *   [11] MBC7 accelerometer latched X | latched Y<<16
 * The buffer lives inside GbCore and is valid until the core is destroyed. */
const uint32_t* gb_debug_u32(GbCore* core);

/* ---- round 39 conformance bus trace ---- */
/* Records the CPU bus events of the last gb_step_instruction() call:
 * bits 30-31 kind (0 read, 1 write, 2 internal), bits 16-23 data byte
 * (writes), bits 0-15 address. Enabling clears the buffer. */
void gb_trace_enable(GbCore* core, int enabled);
uint32_t gb_trace_count(const GbCore* core);
uint32_t gb_trace_event(const GbCore* core, uint32_t index);

#ifdef __cplusplus
}
#endif

#endif /* POLYCORE_GB_ADAPTER_H */
