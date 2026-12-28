# PolyCore Game Boy / Game Boy Color core
# Targets: all (tests + runner), test, runner, roms, wasm, test-roms-repo, clean

CXX ?= g++
CXXFLAGS ?= -std=c++17 -O2 -Wall -Wextra -Wpedantic
CXXFLAGS += -Iinclude -MMD -MP

BUILD_DIR ?= build

CORE_SRC := src/cpu.cpp src/cpu_cycles.cpp src/timer.cpp src/serial.cpp src/joypad.cpp src/cartridge.cpp \
            src/ppu.cpp src/apu.cpp src/sgb.cpp src/gameboy.cpp src/gb_adapter.cpp src/printer.cpp
CORE_OBJ := $(patsubst src/%.cpp,$(BUILD_DIR)/obj/%.o,$(CORE_SRC))

TEST_SRC := $(wildcard tests/test_*.cpp)
TEST_OBJ := $(patsubst tests/%.cpp,$(BUILD_DIR)/obj/tests/%.o,$(TEST_SRC))
TEST_BIN := $(BUILD_DIR)/gb_tests

RUNNER_BIN := $(BUILD_DIR)/gb_runner

ROM_DIR := $(BUILD_DIR)/roms
ROM_STAMP := $(ROM_DIR)/.stamp
ROM_SCRIPT := tools/make_test_roms.py
CONFORMANCE_SCRIPT := tools/make_conformance_roms.py

.PHONY: all test roms runner wasm test-roms-repo clean

all: test runner

$(BUILD_DIR)/obj/%.o: src/%.cpp
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -c $< -o $@

$(BUILD_DIR)/obj/tests/%.o: tests/%.cpp
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -Itests -c $< -o $@

$(BUILD_DIR)/obj/tools/%.o: tools/%.cpp
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -c $< -o $@

$(TEST_BIN): $(CORE_OBJ) $(TEST_OBJ)
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) $^ -o $@

$(RUNNER_BIN): $(BUILD_DIR)/obj/tools/gb_runner.o $(CORE_OBJ)
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) $^ -o $@

roms: $(ROM_STAMP)

$(ROM_STAMP): $(ROM_SCRIPT) $(CONFORMANCE_SCRIPT)
	@mkdir -p $(ROM_DIR)
	python3 $(ROM_SCRIPT) $(ROM_DIR)
	python3 $(CONFORMANCE_SCRIPT) $(ROM_DIR)
	@touch $@

test: $(TEST_BIN) roms
	GB_TEST_ROM_DIR=$(ROM_DIR) $(TEST_BIN)

runner: $(RUNNER_BIN)

# Rebuilds the WebAssembly artifacts in systems/gb/wasm/ (committed; needs emcc).
wasm:
	bash wasm/build.sh

# Refreshes the test ROM copies committed under tests/roms/gb/ for the JS
# adapter tests and the browser test page.
# The frontend catalog is fixed at 83 GB ROMs in round 26, so the new
# round-26 ROM stays in build/roms only and is skipped for the repo copy.
test-roms-repo: $(ROM_SCRIPT)
	python3 $(ROM_SCRIPT) ../../tests/roms/gb --skip apu_round26_test.gb --skip printer_test.gb --skip printer_rle_test.gb --skip ir_burst_master.gb --skip ir_burst_slave.gb --skip mbc6_round27_test.gb --skip mbc7_round27_test.gb --skip mmm01_lock27_test.gb --skip huc3_round27_test.gb --skip ppu_mode3_scroll_test.gb --skip apu_trigger_phase_test.gb --skip lcd_off_round29_test.gb --skip subdot_bus_round30_test.gb --skip oam_dma_extra_round30_test.gb --skip stop_round30_test.gb --skip stop_round30_cgb_test.gb --skip lcd_off_edge_round30_test.gb --skip lcd_first_line_round31_test.gb --skip subdot_bus_round31_test.gb --skip extra_oam_cgb_round31_test.gb --skip extra_oam_dmg_round31_test.gb --skip speed_switch_pause_round31_test.gb --skip win_line_counter_round35_test.gb --skip win_wy_check_round35_test.gb --skip win_wx_range_round35_test.gb --skip win_mode3_enable_round35_test.gb --skip win_midline_start_round35_test.gb --skip win_edge_round35_test.gb --skip win_scx_penalty_round35_test.gb --skip win_lcd_toggle_round35_test.gb --skip win_double_speed_round35_test.gb --skip win_retrigger_round36_test.gb --skip win_wx_rewrite_round36_test.gb --skip win_wx0_scx_round36_test.gb --skip halt_ppu_round36_test.gb --skip stop_cgb_vblank_round36_test.gb --skip stop_cgb_mode3_round36_test.gb --skip stop_dmg_freeze_round36_test.gb --skip win_dma_round36_test.gb --skip win_oam_dma_round36_test.gb --skip cpu_cycles_round37_test.gb --skip cpu_irq_round37_test.gb --skip halt_bug_round37_test.gb --skip ei_halt_round37_test.gb --skip stop_wake_round37_test.gb --skip stop_joyp_round37_test.gb --skip speed_switch_round37_test.gb --skip illegal_lock_round37_test.gb --skip boot_round37_test.gb --skip boot_rom_round37.bin --skip apu_round38_frame_test.gb --skip apu_round38_envelope_test.gb --skip apu_round38_sweep_test.gb --skip apu_round38_length_test.gb --skip apu_round38_wave_cgb_test.gb --skip apu_round38_wave_dmg_test.gb --skip apu_round38_power_test.gb --skip apu_round38_zombie_noise_test.gb --skip link_double_round40_master.gb --skip link_double_round40_slave.gb --skip link_sc_round40_test.gb --skip link_stop_round40_master.gb --skip link_stop_round40_slave.gb --skip stat_midline_round44_test.gb --skip apu_round44_frame_test.gb --skip apu_round44_wave_dc_test.gb --skip mbc5_rumble_large_round44_test.gb --skip apu_round47_dmg_test.gb --skip apu_round47_cgb_test.gb --skip sgb_round48_test.gb --skip cgb_round49_timing_test.gb

clean:
	rm -rf $(BUILD_DIR)

-include $(CORE_OBJ:.o=.d) $(TEST_OBJ:.o=.d) $(BUILD_DIR)/obj/tools/gb_runner.d
