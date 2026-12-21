// PolyCore GB adapter - glue between the C API in gb_adapter.hpp and the C++
// GameBoy class. See gb_adapter.hpp for the "plug point" notes.

#include "polycore/gb/gb_adapter.hpp"

#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/gameboy.hpp"

struct GbCore {
    polycore::gb::GameBoy gb;
    GbHostCallbacks callbacks{nullptr, nullptr, nullptr};
    std::string last_error;
};

extern "C" {

GbCore* gb_create(void) {
    return new GbCore();
}

void gb_destroy(GbCore* core) {
    delete core;
}

void gb_set_callbacks(GbCore* core, GbHostCallbacks callbacks) {
    if (!core) return;
    core->callbacks = callbacks;
}

int gb_load_rom(GbCore* core, const uint8_t* rom, size_t size) {
    if (!core) return 0;
    core->last_error.clear();
    if (!rom && size != 0) {
        core->last_error = "null ROM pointer";
        return 0;
    }
    std::vector<uint8_t> data(rom, rom + size);
    std::string error;
    if (!core->gb.load_rom(std::move(data), &error)) {
        core->last_error = error;
        return 0;
    }
    return 1;
}

int gb_load_rom_file(GbCore* core, const char* path) {
    if (!core || !path) return 0;
    std::ifstream in(path, std::ios::binary);
    if (!in) {
        core->last_error = "cannot open ROM file";
        return 0;
    }
    std::vector<uint8_t> data((std::istreambuf_iterator<char>(in)),
                              std::istreambuf_iterator<char>());
    return gb_load_rom(core, data.data(), data.size());
}

void gb_reset(GbCore* core) {
    if (!core) return;
    core->gb.reset();
}

uint8_t gb_bus_read(GbCore* core, uint16_t addr) {
    return core ? core->gb.read(addr) : 0xFF;
}

void gb_bus_write(GbCore* core, uint16_t addr, uint8_t value) {
    if (core) core->gb.write(addr, value);
}

int gb_run_frame(GbCore* core) {
    if (!core) return 0;
    const int cycles = core->gb.run_frame();
    auto& samples = core->gb.audio_samples();
    const size_t frames = samples.size() / 2;
    if (core->callbacks.on_audio) {
        core->callbacks.on_audio(core->callbacks.user, samples.data(), frames);
    }
    if (core->callbacks.on_frame) {
        core->callbacks.on_frame(core->callbacks.user, core->gb.framebuffer(), 160, 144,
                                 samples.empty() ? nullptr : samples.data(), frames);
    }
    samples.clear();
    return cycles;
}

int gb_step_instruction(GbCore* core) {
    return core ? core->gb.step_instruction() : 0;
}

void gb_set_buttons(GbCore* core, uint8_t button_mask) {
    if (core) core->gb.set_buttons(button_mask);
}

int gb_is_loaded(const GbCore* core) {
    return core && core->gb.loaded() ? 1 : 0;
}

int gb_is_cgb(const GbCore* core) {
    return core && core->gb.is_cgb() ? 1 : 0;
}

const char* gb_last_error(const GbCore* core) {
    return core ? core->last_error.c_str() : "";
}

size_t gb_save_state(GbCore* core, uint8_t* out, size_t capacity) {
    if (!core) return 0;
    const std::vector<uint8_t> data = core->gb.save_state();
    if (out && capacity >= data.size()) {
        std::copy(data.begin(), data.end(), out);
    }
    return data.size();
}

int gb_load_state(GbCore* core, const uint8_t* data, size_t size) {
    if (!core || !data) return 0;
    std::vector<uint8_t> blob(data, data + size);
    std::string error;
    if (!core->gb.load_state(blob, &error)) {
        core->last_error = error;
        return 0;
    }
    return 1;
}

size_t gb_get_save_ram_size(const GbCore* core) {
    return core ? core->gb.save_ram().size() : 0;
}

size_t gb_read_save_ram(const GbCore* core, uint8_t* out, size_t capacity) {
    if (!core) return 0;
    const std::vector<uint8_t> ram = core->gb.save_ram();
    if (out && capacity >= ram.size()) {
        std::copy(ram.begin(), ram.end(), out);
    }
    return ram.size();
}

int gb_write_save_ram(GbCore* core, const uint8_t* data, size_t size) {
    if (!core || (!data && size != 0)) return 0;
    std::vector<uint8_t> ram(data, data + size);
    return core->gb.load_save_ram(ram) ? 1 : 0;
}

}  // extern "C"
