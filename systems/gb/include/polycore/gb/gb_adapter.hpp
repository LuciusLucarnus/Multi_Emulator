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

/* ---- serial link (host interface) ---- */
/* Completion callback for 8-bit serial transfers; pass NULL to clear. */
void gb_set_serial_callback(GbCore* core, void* user, GbSerialCallback callback);
/* Deliver a partner byte to a core waiting in external-clock mode (clocks
 * all 8 bits and completes the transfer). Returns 1 if a transfer completed. */
int gb_serial_send_byte(GbCore* core, uint8_t value);
/* Couple two cores bit-for-bit (internal-clock side clocks the peer's
 * external-clock transfer, full duplex). Returns 1 on success. */
int gb_serial_connect(GbCore* core, GbCore* peer);
int gb_serial_disconnect(GbCore* core);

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
/* Packed debug words, 10 uint32 values in this order:
 *   [0] A | F<<8 | B<<16 | C<<24
 *   [1] D | E<<8 | H<<16 | L<<24
 *   [2] SP | PC<<16
 *   [3] status bits: 0x01 IME, 0x02 EI pending, 0x04 HALTed, 0x08 HALT bug,
 *       0x10 locked (fatal), 0x20 CGB mode, 0x40 double speed, 0x80 LCD on,
 *       0x100 frame complete, 0x200 boot ROM mapped, 0x400 DMG compatibility
 *       mode (CGB hardware), 0x800 CGB hardware
 *   [4] PPU mode | line<<8 | dot<<16
 *   [5] mapper: 0 ROM-only, 1 MBC1, 2 MBC3, 3 MBC5, 4 MBC2, 5 unsupported
 *   [6] ROM banks, [7] RAM size in bytes (raw cart RAM, without RTC trailer),
 *   [8] header: CGB flag | cart type<<8 | battery<<16 | RTC<<17 | rumble<<18
 *   [9] reserved (0)
 * The buffer lives inside GbCore and is valid until the core is destroyed. */
const uint32_t* gb_debug_u32(GbCore* core);

#ifdef __cplusplus
}
#endif

#endif /* POLYCORE_GB_ADAPTER_H */
