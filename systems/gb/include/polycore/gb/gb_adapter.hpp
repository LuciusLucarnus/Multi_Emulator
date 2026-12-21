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

/* ---- bus access (shared core bridge / debugger) ---- */
uint8_t gb_bus_read(GbCore* core, uint16_t addr);
void gb_bus_write(GbCore* core, uint16_t addr, uint8_t value);

/* ---- execution ---- */
/* Runs one frame, fires the frame/audio callbacks and returns T-cycles. */
int gb_run_frame(GbCore* core);
/* Executes one CPU instruction and returns T-cycles. */
int gb_step_instruction(GbCore* core);
/* Button mask: see include/polycore/gb/joypad.hpp (bit0 Right ... bit7 Start). */
void gb_set_buttons(GbCore* core, uint8_t button_mask);

/* ---- info ---- */
int gb_is_loaded(const GbCore* core);
int gb_is_cgb(const GbCore* core);
const char* gb_last_error(const GbCore* core);

/* ---- save-states ---- */
/* Returns the required size. If out != NULL and capacity >= size, writes it. */
size_t gb_save_state(GbCore* core, uint8_t* out, size_t capacity);
/* Returns 1 on success. */
int gb_load_state(GbCore* core, const uint8_t* data, size_t size);

/* ---- battery-backed cartridge RAM ---- */
size_t gb_get_save_ram_size(const GbCore* core);
size_t gb_read_save_ram(const GbCore* core, uint8_t* out, size_t capacity);
int gb_write_save_ram(GbCore* core, const uint8_t* data, size_t size);

#ifdef __cplusplus
}
#endif

#endif /* POLYCORE_GB_ADAPTER_H */
