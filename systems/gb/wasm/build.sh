#!/usr/bin/env bash
# Builds the PolyCore Game Boy / Game Boy Color core to WebAssembly.
#
# Output (committed to the repository so the frontend needs no build step):
#   systems/gb/wasm/gb_core.mjs   ES module glue (default export: createGbCore)
#   systems/gb/wasm/gb_core.wasm  WebAssembly binary
#
# Needs Emscripten (em++) on PATH, or an emsdk checkout in $EMSDK / ~/emsdk:
#   git clone https://github.com/emscripten-core/emsdk.git ~/emsdk
#   ~/emsdk/emsdk install latest && ~/emsdk/emsdk activate latest
#   source ~/emsdk/emsdk_env.sh
#   systems/gb/wasm/build.sh
set -euo pipefail

cd "$(dirname "$0")/.."   # systems/gb

if ! command -v emcc >/dev/null 2>&1; then
  for env_script in "${EMSDK:-$HOME/emsdk}/emsdk_env.sh" "$HOME/emsdk/emsdk_env.sh"; do
    if [ -f "$env_script" ]; then
      # shellcheck disable=SC1090
      source "$env_script" >/dev/null 2>&1 || true
      break
    fi
  done
fi
if ! command -v emcc >/dev/null 2>&1; then
  echo "build.sh: em++ not found. Install Emscripten (emsdk) first, see the header of this script." >&2
  exit 1
fi

mkdir -p wasm

EXPORTS='_gb_create,_gb_destroy,_gb_set_callbacks,_gb_load_rom,_gb_reset,_gb_bus_read,_gb_bus_write'
EXPORTS+=',_gb_set_boot_rom,_gb_boot_rom_active,_gb_set_hardware_mode,_gb_is_hardware_cgb,_gb_is_dmg_compat'
EXPORTS+=',_gb_set_color_correction,_gb_color_correction'
EXPORTS+=',_gb_set_serial_callback,_gb_serial_send_byte,_gb_serial_connect,_gb_serial_disconnect'
EXPORTS+=',_gb_rumble_active,_gb_set_rumble_callback'
EXPORTS+=',_gb_set_sgb,_gb_sgb_hardware,_gb_sgb_active,_gb_sgb_palette,_gb_sgb_attribute'
EXPORTS+=',_gb_sgb_mask_mode,_gb_sgb_sound,_gb_sgb_command_count,_gb_sgb_last_command,_gb_mbc1_multicart,_gb_mbc1_multicart_variant'
EXPORTS+=',_gb_ir_connect,_gb_ir_disconnect'
EXPORTS+=',_gb_set_time_source'
EXPORTS+=',_gb_mbc7_accel_x,_gb_mbc7_accel_y,_gb_set_mbc7_accel,_gb_set_accelerometer_callback'
EXPORTS+=',_gb_mbc7_latched,_gb_mbc7_eeprom_size,_gb_mbc7_eeprom_byte,_gb_mbc7_eeprom_ewen'
EXPORTS+=',_gb_huc1_ir_mode,_gb_huc1_ir_led,_gb_huc1_ir_light,_gb_set_huc1_ir_light'
EXPORTS+=',_gb_huc3_ir_mode,_gb_huc3_ir_led,_gb_huc3_ir_light,_gb_set_huc3_ir_light'
EXPORTS+=',_gb_huc3_rtc_minutes,_gb_huc3_rtc_days,_gb_huc3_register'
EXPORTS+=',_gb_mmm01_mapped,_gb_mmm01_header_offset'
EXPORTS+=',_gb_tama5_rejections,_gb_tama5_last_rejected,_gb_tama5_rtc_nibble'
EXPORTS+=',_gb_camera_active,_gb_camera_remaining,_gb_camera_total'
EXPORTS+=',_gb_camera_rejections,_gb_camera_last_rejected,_gb_set_camera_image_callback'
EXPORTS+=',_gb_run_frame,_gb_run_frame_raw,_gb_step_instruction,_gb_set_buttons,_gb_is_loaded,_gb_is_cgb,_gb_last_error'
EXPORTS+=',_gb_save_state,_gb_load_state,_gb_get_save_ram_size,_gb_read_save_ram,_gb_write_save_ram'
EXPORTS+=',_gb_framebuffer,_gb_audio_data,_gb_audio_frames,_gb_clear_audio'
EXPORTS+=',_gb_frame_complete,_gb_clear_frame_complete,_gb_frame_budget,_gb_instruction_count,_gb_debug_u32'
EXPORTS+=',_malloc,_free'

em++ -std=c++17 -O2 -flto \
  -Iinclude \
  src/cpu.cpp src/timer.cpp src/serial.cpp src/joypad.cpp src/cartridge.cpp \
  src/ppu.cpp src/apu.cpp src/sgb.cpp src/gameboy.cpp src/gb_adapter.cpp \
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
