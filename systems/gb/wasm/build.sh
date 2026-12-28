#!/usr/bin/env bash
# Builds the PolyCore Game Boy / Game Boy Color core to WebAssembly.
#
# Output (committed to the repository so the frontend needs no build step):
#   systems/gb/wasm/gb_core.mjs   ES module glue (default export: createGbCore)
#   systems/gb/wasm/gb_core.wasm  WebAssembly binary
#
# Emscripten is taken from PATH, $EMSDK or ~/emsdk when already installed.
# Otherwise the script bootstraps a pinned emsdk into a per-user cache
# (default: ${XDG_CACHE_HOME:-$HOME/.cache}/polycore-emsdk) and activates the
# pinned SDK version:
#   EMSDK_VERSION=3.1.74 (override with the EMSDK_VERSION env var)
#   EMSDK_COMMIT=<pinned emsdk checkout> (override with EMSDK_COMMIT)
#   POLYCORE_EMSDK_DIR=<cache dir> (override with POLYCORE_EMSDK_DIR)
# Needs git, python3, curl/wget and network access only for the first run.
set -euo pipefail

cd "$(dirname "$0")/.."   # systems/gb

EMSDK_VERSION="${EMSDK_VERSION:-3.1.74}"
EMSDK_COMMIT="${EMSDK_COMMIT:-8a318c8b9a41a21936328f0fdff3498d46b7b518}"
EMSDK_CACHE="${POLYCORE_EMSDK_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/polycore-emsdk}"

if ! command -v emcc >/dev/null 2>&1; then
  for env_script in \
    "${EMSDK:-$HOME/emsdk}/emsdk_env.sh" \
    "$HOME/emsdk/emsdk_env.sh" \
    "$EMSDK_CACHE/emsdk_env.sh"; do
    if [ -f "$env_script" ]; then
      # shellcheck disable=SC1090
      source "$env_script" >/dev/null 2>&1 || true
      break
    fi
  done
fi

if ! command -v emcc >/dev/null 2>&1; then
  echo "build.sh: Emscripten not found; bootstrapping emsdk $EMSDK_VERSION in $EMSDK_CACHE" >&2
  if [ ! -d "$EMSDK_CACHE/.git" ]; then
    git clone https://github.com/emscripten-core/emsdk.git "$EMSDK_CACHE" >&2
  fi
  if [ -n "$EMSDK_COMMIT" ]; then
    if ! git -C "$EMSDK_CACHE" cat-file -e "$EMSDK_COMMIT^{commit}" 2>/dev/null; then
      git -C "$EMSDK_CACHE" fetch --depth=1 origin "$EMSDK_COMMIT" >&2 || true
    fi
    if git -C "$EMSDK_CACHE" cat-file -e "$EMSDK_COMMIT^{commit}" 2>/dev/null; then
      git -C "$EMSDK_CACHE" checkout --detach "$EMSDK_COMMIT" >&2
    fi
  fi
  "$EMSDK_CACHE/emsdk" install "$EMSDK_VERSION" >&2
  "$EMSDK_CACHE/emsdk" activate "$EMSDK_VERSION" >&2
  # shellcheck disable=SC1091
  source "$EMSDK_CACHE/emsdk_env.sh" >/dev/null 2>&1 || true
fi

if ! command -v emcc >/dev/null 2>&1; then
  echo "build.sh: em++ still not found after Emscripten bootstrap." >&2
  exit 1
fi

mkdir -p wasm

EXPORTS='_gb_create,_gb_destroy,_gb_set_callbacks,_gb_load_rom,_gb_reset,_gb_bus_read,_gb_bus_write'
EXPORTS+=',_gb_set_boot_rom,_gb_boot_rom_active,_gb_set_hardware_mode,_gb_is_hardware_cgb,_gb_is_dmg_compat'
EXPORTS+=',_gb_set_color_correction,_gb_color_correction'
EXPORTS+=',_gb_set_serial_callback,_gb_serial_send_byte,_gb_serial_connect,_gb_serial_connect_ring,_gb_serial_disconnect,_gb_set_serial_cable_delay,_gb_pcm'
EXPORTS+=',_gb_rumble_active,_gb_set_rumble_callback,_gb_rumble_events'
EXPORTS+=',_gb_set_printer_connected,_gb_printer_connected,_gb_set_printer_callback,_gb_printer_events'
EXPORTS+=',_gb_printer_status,_gb_printer_busy,_gb_printer_pending_bands,_gb_printer_packets,_gb_printer_packet_errors,_gb_printer_checksum_errors'
EXPORTS+=',_gb_printer_width,_gb_printer_height,_gb_printer_image_size,_gb_printer_image_byte,_gb_printer_pixel,_gb_set_printer_faults'
EXPORTS+=',_gb_set_sgb,_gb_sgb_hardware,_gb_sgb_active,_gb_sgb_palette,_gb_sgb_attribute'
EXPORTS+=',_gb_sgb_mask_mode,_gb_sgb_sound,_gb_sgb_command_count,_gb_sgb_last_command,_gb_mbc1_multicart,_gb_mbc1_multicart_variant'
EXPORTS+=',_gb_set_sgb_sound_callback,_gb_sgb_sound_event_count,_gb_sgb_last_sound_event,_gb_sgb_last_sound_event_sequence,_gb_sgb_rejected_commands,_gb_sgb_last_error,_gb_sgb_full_framebuffer,_gb_sgb_full_frame_width,_gb_sgb_full_frame_height'
EXPORTS+=',_gb_sgb_obj_oam_valid,_gb_sgb_obj_oam_x,_gb_sgb_obj_oam_y,_gb_sgb_obj_oam_tile,_gb_sgb_obj_oam_attr,_gb_sgb_obj_oam_large,_gb_sgb_obj_palette,_gb_sgb_obj_pixel'
EXPORTS+=',_gb_ir_connect,_gb_ir_disconnect'
EXPORTS+=',_gb_set_time_source'
EXPORTS+=',_gb_mbc7_accel_x,_gb_mbc7_accel_y,_gb_set_mbc7_accel,_gb_set_accelerometer_callback,_gb_set_tilt_acceleration_mg'
EXPORTS+=',_gb_mbc7_latched,_gb_mbc7_eeprom_size,_gb_mbc7_eeprom_byte,_gb_mbc7_eeprom_ewen,_gb_mbc7_eeprom_busy,_gb_mbc7_eeprom_busy_mcycles'
EXPORTS+=',_gb_huc1_ir_mode,_gb_huc1_ir_led,_gb_huc1_ir_light,_gb_set_huc1_ir_light'
EXPORTS+=',_gb_huc3_ir_mode,_gb_huc3_ir_led,_gb_huc3_ir_light,_gb_set_huc3_ir_light'
EXPORTS+=',_gb_huc3_rtc_minutes,_gb_huc3_rtc_days,_gb_huc3_register,_gb_huc3_ir_sensed_light,_gb_huc3_ir_faded,_gb_huc3_ir_warmup'
EXPORTS+=',_gb_mmm01_mapped,_gb_mmm01_header_offset,_gb_mbc6_flash_busy,_gb_mbc6_flash_busy_mcycles,_gb_mbc6_flash_timeout'
EXPORTS+=',_gb_mbc6_flash_mode,_gb_mbc6_flash_pending_op,_gb_mbc6_flash_toggle_phase'
EXPORTS+=',_gb_rtc_present,_gb_rtc_live_seconds,_gb_rtc_register,_gb_rtc_halted,_gb_rtc_carry'
EXPORTS+=',_gb_tama5_rejections,_gb_tama5_last_rejected,_gb_tama5_rtc_nibble'
EXPORTS+=',_gb_camera_active,_gb_camera_frame_index,_gb_camera_remaining,_gb_camera_total'
EXPORTS+=',_gb_camera_rejections,_gb_camera_last_rejected,_gb_set_camera_image_callback,_gb_set_camera_raw_callback,_gb_set_camera_scene_callback'
EXPORTS+=',_gb_camera_light_signal_mv,_gb_camera_build_dither_matrix'
EXPORTS+=',_gb_run_frame,_gb_run_frame_raw,_gb_step_instruction,_gb_set_buttons,_gb_is_loaded,_gb_is_cgb,_gb_last_error'
EXPORTS+=',_gb_save_state,_gb_load_state,_gb_get_save_ram_size,_gb_read_save_ram,_gb_write_save_ram'
EXPORTS+=',_gb_framebuffer,_gb_audio_data,_gb_audio_frames,_gb_clear_audio'
EXPORTS+=',_gb_rewind_set_length,_gb_rewind_length,_gb_rewind_back,_gb_rewind_forward,_gb_rewind_position'
EXPORTS+=',_gb_rewind_frames,_gb_rewind_back_frames,_gb_rewind_forward_frames,_gb_rewind_memory'
EXPORTS+=',_gb_frame_hash_lo,_gb_frame_hash_hi,_gb_pcm_hash_lo,_gb_pcm_hash_hi'
EXPORTS+=',_gb_rewind_hash_lo,_gb_rewind_hash_hi,_gb_rewind_frame_hash_lo,_gb_rewind_frame_hash_hi,_gb_rewind_pcm_hash_lo,_gb_rewind_pcm_hash_hi'
EXPORTS+=',_gb_frame_complete,_gb_clear_frame_complete,_gb_frame_budget,_gb_instruction_count,_gb_debug_u32'
EXPORTS+=',_gb_trace_enable,_gb_trace_count,_gb_trace_event'
EXPORTS+=',_malloc,_free'

em++ -std=c++17 -O2 -flto \
  -Iinclude \
  src/cpu.cpp src/cpu_cycles.cpp src/timer.cpp src/serial.cpp src/joypad.cpp src/cartridge.cpp \
  src/ppu.cpp src/apu.cpp src/sgb.cpp src/gameboy.cpp src/gb_adapter.cpp src/printer.cpp \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createGbCore \
  -sENVIRONMENT=web,node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=16777216 -sSTACK_SIZE=1048576 \
  -sFILESYSTEM=0 \
  -sALLOW_TABLE_GROWTH=1 \
  -sEXPORTED_FUNCTIONS="$EXPORTS" \
  -sEXPORTED_RUNTIME_METHODS='HEAPU8,HEAPU16,HEAPU32,UTF8ToString,addFunction,removeFunction' \
  -o wasm/gb_core.mjs

echo "built wasm/gb_core.mjs and wasm/gb_core.wasm"
ls -l wasm/gb_core.mjs wasm/gb_core.wasm
