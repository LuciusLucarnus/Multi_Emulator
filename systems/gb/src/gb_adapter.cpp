// PolyCore GB adapter - glue between the C API in gb_adapter.hpp and the C++
// GameBoy class. See gb_adapter.hpp for the "plug point" notes.

#include "polycore/gb/gb_adapter.hpp"

#include <algorithm>
#include <cstdio>
#include <string>
#include <vector>

#include "polycore/gb/gameboy.hpp"

struct GbCore {
    polycore::gb::GameBoy gb;
    GbHostCallbacks callbacks{nullptr, nullptr, nullptr};
    std::string last_error;
    uint32_t debug[12] = {};
    void* serial_user = nullptr;
    GbSerialCallback serial_callback = nullptr;
    void* rumble_user = nullptr;
    GbRumbleCallback rumble_callback = nullptr;
    void* accel_user = nullptr;
    GbAccelerometerCallback accel_callback = nullptr;
    void* tilt_user = nullptr;
    GbTiltCallback tilt_callback = nullptr;
    void* camera_user = nullptr;
    GbCameraCallback camera_callback = nullptr;
    void* camera_raw_user = nullptr;
    GbCameraRawCallback camera_raw_callback = nullptr;
    void* camera_scene_user = nullptr;
    GbCameraSceneCallback camera_scene_callback = nullptr;
    void* time_user = nullptr;
    GbTimeCallback time_callback = nullptr;
    void* printer_user = nullptr;
    GbPrinterCallback printer_callback = nullptr;
    void* sgb_sound_user = nullptr;
    GbSgbSoundCallback sgb_sound_callback = nullptr;
};

namespace {

void gb_serial_trampoline(void* user, uint8_t sent, uint8_t received) {
    GbCore* core = static_cast<GbCore*>(user);
    if (core && core->serial_callback) {
        core->serial_callback(core->serial_user, sent, received);
    }
}

}  // namespace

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

#ifndef __EMSCRIPTEN__
int gb_load_rom_file(GbCore* core, const char* path) {
    if (!core || !path) return 0;
    std::FILE* f = std::fopen(path, "rb");
    if (!f) {
        core->last_error = "cannot open ROM file";
        return 0;
    }
    std::fseek(f, 0, SEEK_END);
    const long size = std::ftell(f);
    std::fseek(f, 0, SEEK_SET);
    std::vector<uint8_t> data(size > 0 ? size_t(size) : 0);
    const size_t got = data.empty() ? 0 : std::fread(data.data(), 1, data.size(), f);
    std::fclose(f);
    if (size < 0 || got != data.size()) {
        core->last_error = "cannot read ROM file";
        return 0;
    }
    return gb_load_rom(core, data.data(), data.size());
}
#endif

void gb_reset(GbCore* core) {
    if (!core) return;
    core->gb.reset();
}

int gb_set_boot_rom(GbCore* core, const uint8_t* data, size_t size) {
    if (!core || (!data && size != 0)) return 0;
    core->last_error.clear();
    std::vector<uint8_t> blob(data, data + size);
    std::string error;
    if (!core->gb.set_boot_rom(std::move(blob), &error)) {
        core->last_error = error;
        return 0;
    }
    return 1;
}

int gb_boot_rom_active(const GbCore* core) {
    return core && core->gb.boot_rom_active() ? 1 : 0;
}

int gb_set_hardware_mode(GbCore* core, int mode) {
    if (!core) return 0;
    core->last_error.clear();
    std::string error;
    if (!core->gb.set_hardware_mode(mode, &error)) {
        core->last_error = error;
        return 0;
    }
    return 1;
}

void gb_set_color_correction(GbCore* core, int enabled) {
    if (core) core->gb.set_color_correction(enabled != 0);
}

int gb_color_correction(const GbCore* core) {
    return core && core->gb.color_correction() ? 1 : 0;
}

void gb_set_serial_callback(GbCore* core, void* user, GbSerialCallback callback) {
    if (!core) return;
    core->serial_user = user;
    core->serial_callback = callback;
    polycore::gb::Serial::Callbacks cbs;
    cbs.user = core;
    cbs.on_transfer = callback ? gb_serial_trampoline : nullptr;
    core->gb.set_serial_callbacks(cbs);
}

int gb_serial_send_byte(GbCore* core, uint8_t value) {
    return core && core->gb.serial_send_byte(value) ? 1 : 0;
}

int gb_serial_connect(GbCore* core, GbCore* peer) {
    if (!core || !peer || core == peer) return 0;
    core->gb.connect_serial(peer->gb);
    return 1;
}

int gb_serial_connect_ring(GbCore* core, GbCore* const* peers, int count) {
    if (!core || !peers || count < 1 || count > 3) return 0;
    std::vector<polycore::gb::Serial*> ports;
    ports.reserve(size_t(count) + 1);
    ports.push_back(&core->gb.serial());
    for (int i = 0; i < count; ++i) {
        GbCore* peer = peers[i];
        if (!peer || peer == core) return 0;
        if (std::find(ports.begin(), ports.end(), &peer->gb.serial()) != ports.end()) return 0;
        ports.push_back(&peer->gb.serial());
    }
    polycore::gb::Serial::connect_ring(ports);
    return 1;
}

int gb_serial_disconnect(GbCore* core) {
    if (!core) return 0;
    core->gb.disconnect_serial();
    return 1;
}

int gb_set_serial_cable_delay(GbCore* core, int t_cycles) {
    if (!core) return 0;
    const int clamped = t_cycles < 0 ? 0 : (t_cycles > 65535 ? 65535 : t_cycles);
    core->gb.set_serial_cable_delay(clamped);
    return 1;
}

int gb_pcm(const GbCore* core, int reg) {
    if (!core || (reg != 0x76 && reg != 0x77)) return -1;
    return int(core->gb.apu().read_pcm(uint8_t(reg)));
}

int gb_rumble_active(const GbCore* core) {
    return core && core->gb.rumble_active() ? 1 : 0;
}

uint32_t gb_rumble_events(const GbCore* core) {
    return core ? core->gb.rumble_event_count() : 0u;
}

void gb_set_rumble_callback(GbCore* core, void* user, GbRumbleCallback callback) {
    if (!core) return;
    core->rumble_user = user;
    core->rumble_callback = callback;
    if (callback) {
        // The C callback gets the caller's user pointer, not the core pointer.
        core->gb.set_rumble_callback([core](bool active) {
            if (core->rumble_callback) core->rumble_callback(core->rumble_user, active ? 1 : 0);
        });
    } else {
        core->gb.set_rumble_callback(nullptr);
    }
}

int gb_set_sgb(GbCore* core, int enabled) {
    if (!core) return 0;
    core->last_error.clear();
    std::string error;
    if (!core->gb.set_sgb(enabled != 0, &error)) {
        core->last_error = error;
        return 0;
    }
    return 1;
}

int gb_sgb_hardware(const GbCore* core) {
    return core && core->gb.sgb_hardware() ? 1 : 0;
}

int gb_sgb_active(const GbCore* core) {
    return core && core->gb.sgb_active() ? 1 : 0;
}

int gb_sgb_palette(const GbCore* core, int palette, int color) {
    if (!core || palette < 0 || palette >= 4 || color < 0 || color >= 4) return -1;
    return int(core->gb.sgb().palette_color(palette, color));
}

int gb_sgb_attribute(const GbCore* core, int tile_x, int tile_y) {
    if (!core || tile_x < 0 || tile_x >= 20 || tile_y < 0 || tile_y >= 18) return -1;
    return int(core->gb.sgb().attribute_tile(tile_x, tile_y));
}

int gb_sgb_mask_mode(const GbCore* core) {
    return core ? int(core->gb.sgb().mask_mode()) : 0;
}

int gb_sgb_chr_mask(const GbCore* core) {
    return core ? int(core->gb.sgb().chr_transfer_mask()) : 0;
}

int gb_sgb_obj_chr_mask(const GbCore* core) {
    return core ? int(core->gb.sgb().obj_chr_transfer_mask()) : 0;
}

int gb_sgb_obj_chr_byte(const GbCore* core, int half, int index) {
    if (!core || half < 0 || half > 1 || index < 0 || index >= 4096) return -1;
    return int(core->gb.sgb().obj_chr_data_byte(half, index));
}

int gb_sgb_obj_oam_valid(const GbCore* core) {
    return core && core->gb.sgb().obj_oam_valid() ? 1 : 0;
}

int gb_sgb_obj_oam_x(const GbCore* core, int index) {
    return core ? core->gb.sgb().obj_oam_x(index) : 0;
}

int gb_sgb_obj_oam_y(const GbCore* core, int index) {
    return core ? core->gb.sgb().obj_oam_y(index) : 0;
}

int gb_sgb_obj_oam_tile(const GbCore* core, int index) {
    return core ? core->gb.sgb().obj_oam_tile(index) : 0;
}

int gb_sgb_obj_oam_attr(const GbCore* core, int index) {
    return core ? core->gb.sgb().obj_oam_attr(index) : 0;
}

int gb_sgb_obj_oam_large(const GbCore* core, int index) {
    return core && core->gb.sgb().obj_oam_large(index) ? 1 : 0;
}

int gb_sgb_obj_palette(const GbCore* core, int palette_slot, int color) {
    if (!core || palette_slot < 0 || palette_slot >= 4 || color < 0 || color >= 16) return -1;
    return int(core->gb.sgb().obj_palette_color(palette_slot, color));
}

uint32_t gb_sgb_obj_pixel(const GbCore* core, int x, int y) {
    return core ? core->gb.sgb().obj_pixel(x, y) : 0u;
}

int gb_sgb_icon_flags(const GbCore* core) {
    if (!core) return 0;
    const auto& s = core->gb.sgb();
    return (s.icon_builtin_palettes_disabled() ? 1 : 0) |
           (s.icon_controller_setup_disabled() ? 2 : 0) |
           (s.icon_commands_disabled() ? 4 : 0);
}

uint32_t gb_sgb_sound(const GbCore* core) {
    if (!core) return 0;
    const auto& s = core->gb.sgb();
    return uint32_t(s.sound_a()) | (uint32_t(s.sound_b()) << 8) |
           (uint32_t(s.sound_attr()) << 16) | (uint32_t(s.sound_music()) << 24);
}

uint32_t gb_sgb_command_count(const GbCore* core) {
    return core ? core->gb.sgb().accepted_commands() : 0;
}

int gb_sgb_last_command(const GbCore* core) {
    return core ? int(core->gb.sgb().last_command()) : 0;
}

void gb_set_sgb_sound_callback(GbCore* core, void* user, GbSgbSoundCallback callback) {
    if (!core) return;
    core->sgb_sound_user = user;
    core->sgb_sound_callback = callback;
    if (callback) {
        core->gb.sgb().set_sound_event_callback([core](const polycore::gb::Sgb::SoundEvent& e) {
            if (!core->sgb_sound_callback) return;
            const uint32_t packed = uint32_t(e.sound_a) | (uint32_t(e.sound_b) << 8) |
                                    (uint32_t(e.sound_attr) << 16) |
                                    (uint32_t(e.sound_music) << 24);
            core->sgb_sound_callback(core->sgb_sound_user, packed, e.sequence);
        });
    } else {
        core->gb.sgb().set_sound_event_callback(nullptr);
    }
}

uint32_t gb_sgb_sound_event_count(const GbCore* core) {
    return core ? core->gb.sgb().sound_event_count() : 0;
}

uint32_t gb_sgb_last_sound_event(const GbCore* core) {
    if (!core) return 0;
    const auto& e = core->gb.sgb().last_sound_event();
    return uint32_t(e.sound_a) | (uint32_t(e.sound_b) << 8) |
           (uint32_t(e.sound_attr) << 16) | (uint32_t(e.sound_music) << 24);
}

uint32_t gb_sgb_last_sound_event_sequence(const GbCore* core) {
    return core ? core->gb.sgb().last_sound_event().sequence : 0;
}

uint32_t gb_sgb_rejected_commands(const GbCore* core) {
    return core ? core->gb.sgb().rejected_commands() : 0;
}

int gb_sgb_last_error(const GbCore* core) {
    return core ? int(core->gb.sgb().last_error()) : 0;
}

const uint32_t* gb_sgb_full_framebuffer(const GbCore* core) {
    return core ? core->gb.sgb_full_framebuffer() : nullptr;
}

int gb_sgb_full_frame_width(const GbCore* core) {
    return core ? polycore::gb::GameBoy::kSgbFrameWidth : 0;
}

int gb_sgb_full_frame_height(const GbCore* core) {
    return core ? polycore::gb::GameBoy::kSgbFrameHeight : 0;
}

int gb_mbc1_multicart(const GbCore* core) {
    return core && core->gb.mbc1_multicart() ? 1 : 0;
}
// 0 = none, 2 = two 512 KiB banks, 4 = four 256 KiB MBC1M slots.
int gb_mbc1_multicart_variant(const GbCore* core) {
    if (!core) return 0;
    switch (core->gb.cartridge().mbc1_multicart_variant()) {
        case polycore::gb::Cartridge::Mbc1Multicart::Four256K: return 4;
        case polycore::gb::Cartridge::Mbc1Multicart::Two512K: return 2;
        default: return 0;
    }
}

void gb_set_time_source(GbCore* core, void* user, GbTimeCallback callback) {
    if (!core) return;
    core->time_user = user;
    core->time_callback = callback;
    if (callback) {
        core->gb.cartridge().set_time_source([core]() -> uint32_t {
            return core->time_callback ? core->time_callback(core->time_user) : 0u;
        });
    } else {
        core->gb.cartridge().set_time_source(nullptr);
    }
}

void gb_set_printer_connected(GbCore* core, int connected) {
    if (core) core->gb.set_printer_connected(connected != 0);
}

int gb_printer_connected(const GbCore* core) {
    return core && core->gb.printer_connected() ? 1 : 0;
}

void gb_set_printer_callback(GbCore* core, void* user, GbPrinterCallback callback) {
    if (!core) return;
    core->printer_user = user;
    core->printer_callback = callback;
    if (callback) {
        core->gb.printer().set_image_callback([core](const uint8_t* image, size_t size) {
            if (core->printer_callback) {
                core->printer_callback(core->printer_user, image,
                                       int(polycore::gb::Printer::kWidth),
                                       int(polycore::gb::Printer::kHeight));
            }
            (void)size;
        });
    } else {
        core->gb.printer().set_image_callback(nullptr);
    }
}

uint32_t gb_printer_events(const GbCore* core) {
    return core ? core->gb.printer().image_event_count() : 0u;
}

int gb_printer_status(const GbCore* core) {
    return core ? int(core->gb.printer().status()) : 0;
}

int gb_printer_busy(const GbCore* core) {
    return core && core->gb.printer().printing() ? 1 : 0;
}

int gb_printer_pending_bands(const GbCore* core) {
    return core ? core->gb.printer().pending_bands() : 0;
}

uint32_t gb_printer_packets(const GbCore* core) {
    return core ? core->gb.printer().packets_received() : 0u;
}

uint32_t gb_printer_packet_errors(const GbCore* core) {
    return core ? core->gb.printer().packet_errors() : 0u;
}

uint32_t gb_printer_checksum_errors(const GbCore* core) {
    return core ? core->gb.printer().checksum_errors() : 0u;
}

int gb_printer_width(const GbCore* core) {
    return core ? core->gb.printer().width() : 0;
}

int gb_printer_height(const GbCore* core) {
    return core ? core->gb.printer().height() : 0;
}

int gb_printer_image_size(const GbCore* core) {
    return core ? core->gb.printer().image_size() : 0;
}

int gb_printer_image_byte(const GbCore* core, int index) {
    if (!core || index < 0 || index >= core->gb.printer().image_size()) return -1;
    return int(core->gb.printer().image_byte(index));
}

int gb_printer_pixel(const GbCore* core, int x, int y) {
    return core ? core->gb.printer().pixel(x, y) : -1;
}

void gb_set_printer_faults(GbCore* core, int battery_low, int paper_jam, int other_error) {
    if (!core) return;
    core->gb.printer().set_battery_low(battery_low != 0);
    core->gb.printer().set_paper_jam(paper_jam != 0);
    core->gb.printer().set_other_error(other_error != 0);
}

int gb_mbc7_accel_x(const GbCore* core) {
    return core ? int(core->gb.cartridge().mbc7_accel_x()) : 0;
}

int gb_mbc7_accel_y(const GbCore* core) {
    return core ? int(core->gb.cartridge().mbc7_accel_y()) : 0;
}

void gb_set_mbc7_accel(GbCore* core, int x, int y) {
    if (!core) return;
    core->gb.cartridge().set_accelerometer_values(uint16_t(x & 0xFFFF), uint16_t(y & 0xFFFF));
}

void gb_set_accelerometer_callback(GbCore* core, void* user, GbAccelerometerCallback callback) {
    if (!core) return;
    core->accel_user = user;
    core->accel_callback = callback;
    if (callback) {
        core->gb.cartridge().set_accelerometer_callback([core](uint16_t& x, uint16_t& y) {
            uint16_t cx = x;
            uint16_t cy = y;
            if (core->accel_callback) core->accel_callback(core->accel_user, &cx, &cy);
            x = cx;
            y = cy;
        });
    } else {
        core->gb.cartridge().set_accelerometer_callback(nullptr);
    }
}

void gb_set_tilt_target(GbCore* core, int x_delta, int y_delta) {
    if (core) core->gb.cartridge().set_tilt_target(x_delta, y_delta);
}

void gb_set_tilt_acceleration_mg(GbCore* core, int x_mg, int y_mg) {
    if (core) core->gb.cartridge().set_tilt_acceleration_mg(x_mg, y_mg);
}

void gb_set_tilt_rate_q16(GbCore* core, uint32_t rate_q16) {
    if (core) core->gb.cartridge().set_tilt_rate_q16(rate_q16);
}

void gb_tilt_calibrate(GbCore* core) {
    if (core) core->gb.cartridge().calibrate_tilt();
}

int gb_tilt_axis_x(const GbCore* core) {
    return core ? int(core->gb.cartridge().tilt_axis_x()) : 0;
}

int gb_tilt_axis_y(const GbCore* core) {
    return core ? int(core->gb.cartridge().tilt_axis_y()) : 0;
}

int gb_tilt_offset_x(const GbCore* core) {
    return core ? core->gb.cartridge().tilt_offset_x() : 0;
}

int gb_tilt_offset_y(const GbCore* core) {
    return core ? core->gb.cartridge().tilt_offset_y() : 0;
}

uint32_t gb_tilt_events(const GbCore* core) {
    return core ? core->gb.cartridge().tilt_event_count() : 0u;
}

void gb_set_tilt_callback(GbCore* core, void* user, GbTiltCallback callback) {
    if (!core) return;
    core->tilt_user = user;
    core->tilt_callback = callback;
    if (callback) {
        core->gb.cartridge().set_tilt_callback([core](uint16_t x, uint16_t y) {
            if (core->tilt_callback) {
                core->tilt_callback(core->tilt_user, int(x), int(y));
            }
        });
    } else {
        core->gb.cartridge().set_tilt_callback(nullptr);
    }
}

int gb_mbc7_latched(const GbCore* core) {
    return core && core->gb.cartridge().mbc7_latched() ? 1 : 0;
}

int gb_mbc7_eeprom_size(const GbCore* core) {
    return core ? int(core->gb.cartridge().eeprom_size()) : 0;
}

int gb_mbc7_eeprom_byte(const GbCore* core, int index) {
    if (!core || index < 0 || size_t(index) >= core->gb.cartridge().eeprom_size()) return -1;
    return int(core->gb.cartridge().eeprom_byte(size_t(index)));
}

int gb_mbc7_eeprom_ewen(const GbCore* core) {
    return core && core->gb.cartridge().mbc7_eeprom_ewen() ? 1 : 0;
}

int gb_mbc7_eeprom_busy(const GbCore* core) {
    return core && core->gb.cartridge().mbc7_eeprom_busy() ? 1 : 0;
}

uint32_t gb_mbc7_eeprom_busy_mcycles(const GbCore* core) {
    return core ? core->gb.cartridge().mbc7_eeprom_busy_mcycles() : 0u;
}

int gb_huc1_ir_mode(const GbCore* core) {
    return core && core->gb.cartridge().huc1_ir_mode() ? 1 : 0;
}

int gb_huc1_ir_led(const GbCore* core) {
    return core && core->gb.cartridge().huc1_ir_led() ? 1 : 0;
}

int gb_huc1_ir_light(const GbCore* core) {
    return core && core->gb.cartridge().huc1_ir_light() ? 1 : 0;
}

void gb_set_huc1_ir_light(GbCore* core, int light) {
    if (core) core->gb.cartridge().set_huc1_ir_light(light != 0);
}

int gb_huc3_ir_mode(const GbCore* core) {
    return core && core->gb.cartridge().huc3_ir_mode() ? 1 : 0;
}

int gb_huc3_ir_led(const GbCore* core) {
    return core && core->gb.cartridge().huc3_ir_led() ? 1 : 0;
}

int gb_huc3_ir_light(const GbCore* core) {
    return core && core->gb.cartridge().huc3_ir_light() ? 1 : 0;
}

void gb_set_huc3_ir_light(GbCore* core, int light) {
    if (core) core->gb.cartridge().set_huc3_ir_light(light != 0);
}

uint32_t gb_huc3_rtc_minutes(GbCore* core) {
    return core ? core->gb.cartridge().huc3_rtc_minutes() : 0;
}

uint32_t gb_huc3_rtc_days(GbCore* core) {
    return core ? core->gb.cartridge().huc3_rtc_days() : 0;
}

int gb_huc3_register(const GbCore* core, int index) {
    if (!core || index < 0 || index > 255) return -1;
    return int(core->gb.cartridge().huc3_register(uint8_t(index)));
}

int gb_huc3_ir_sensed_light(const GbCore* core) {
    return core && core->gb.cartridge().huc3_ir_sensed_light() ? 1 : 0;
}

int gb_huc3_ir_faded(const GbCore* core) {
    return core && core->gb.cartridge().huc3_ir_faded() ? 1 : 0;
}

uint32_t gb_huc3_ir_warmup(const GbCore* core) {
    return core ? core->gb.cartridge().huc3_ir_warmup_remaining() : 0u;
}

int gb_huc3_ir_connect(GbCore* core, GbCore* peer) {
    if (!core || !peer || core == peer) return 0;
    return core->gb.connect_huc3_ir(peer->gb) ? 1 : 0;
}

int gb_huc3_ir_disconnect(GbCore* core) {
    if (!core) return 0;
    core->gb.disconnect_huc3_ir();
    return 1;
}

uint32_t gb_huc3_ir_events(const GbCore* core) {
    return core ? core->gb.cartridge().huc3_ir_event_count() : 0u;
}

int gb_mmm01_mapped(const GbCore* core) {
    return core && core->gb.cartridge().mmm01_mapped() ? 1 : 0;
}

int gb_mmm01_header_offset(const GbCore* core) {
    return core ? int(core->gb.cartridge().header_offset()) : 0;
}

int gb_mbc6_flash_busy(const GbCore* core) {
    return core && core->gb.cartridge().mbc6_flash_busy() ? 1 : 0;
}

uint32_t gb_mbc6_flash_busy_mcycles(const GbCore* core) {
    return core ? core->gb.cartridge().mbc6_flash_busy_mcycles() : 0u;
}

int gb_mbc6_flash_timeout(const GbCore* core) {
    return core && core->gb.cartridge().mbc6_flash_timeout() ? 1 : 0;
}

int gb_mbc6_flash_mode(const GbCore* core) {
    return core ? int(core->gb.cartridge().mbc6_flash_mode()) : 0;
}

int gb_mbc6_flash_pending_op(const GbCore* core) {
    return core ? int(core->gb.cartridge().mbc6_flash_pending_op()) : 0;
}

int gb_mbc6_flash_toggle_phase(const GbCore* core) {
    return core ? int(core->gb.cartridge().mbc6_flash_toggle_phase()) : 0;
}

int gb_rtc_present(const GbCore* core) {
    if (!core) return 0;
    const polycore::gb::Cartridge& cart = core->gb.cartridge();
    const polycore::gb::Mapper mapper = cart.mapper();
    return cart.has_rtc() && (mapper == polycore::gb::Mapper::MBC3 ||
                              mapper == polycore::gb::Mapper::MBC30) ? 1 : 0;
}

uint32_t gb_rtc_live_seconds(GbCore* core) {
    if (!core || !gb_rtc_present(core)) return 0u;
    return core->gb.cartridge().rtc().live_seconds();
}

int gb_rtc_register(const GbCore* core, int index) {
    if (!core || index < 0 || index > 4) return -1;
    return int(core->gb.cartridge().rtc().read_register(uint8_t(index)));
}

int gb_rtc_halted(const GbCore* core) {
    return core && gb_rtc_present(core) && core->gb.cartridge().rtc().halted() ? 1 : 0;
}

int gb_rtc_carry(const GbCore* core) {
    return core && gb_rtc_present(core) && core->gb.cartridge().rtc().carry() ? 1 : 0;
}

uint32_t gb_tama5_rejections(const GbCore* core) {
    return core ? core->gb.cartridge().tama5_rejections() : 0;
}

int gb_tama5_last_rejected(const GbCore* core) {
    return core ? int(core->gb.cartridge().tama5_last_rejected()) : 0;
}

int gb_tama5_rtc_nibble(const GbCore* core, int page, int reg) {
    if (!core || page < 0 || page > 3 || reg < 0 || reg > 12) return -1;
    return int(core->gb.cartridge().tama5_rtc_nibble(page, reg));
}

int gb_tama5_timer_enabled(const GbCore* core) {
    return core && core->gb.cartridge().tama5_timer_enabled() ? 1 : 0;
}

int gb_tama5_alarm_enabled(const GbCore* core) {
    return core && core->gb.cartridge().tama5_alarm_enabled() ? 1 : 0;
}

int gb_camera_active(const GbCore* core) {
    return core && core->gb.cartridge().camera_capture_active() ? 1 : 0;
}

uint32_t gb_camera_frame_index(const GbCore* core) {
    return core ? core->gb.cartridge().camera_frame_index() : 0u;
}

uint32_t gb_camera_remaining(const GbCore* core) {
    return core ? core->gb.cartridge().camera_capture_remaining() : 0u;
}

uint32_t gb_camera_total(const GbCore* core) {
    return core ? core->gb.cartridge().camera_capture_total() : 0u;
}

uint32_t gb_camera_rejections(const GbCore* core) {
    return core ? core->gb.cartridge().camera_rejections() : 0u;
}

int gb_camera_last_rejected(const GbCore* core) {
    return core ? int(core->gb.cartridge().camera_last_rejected()) : 0;
}

int gb_camera_sensor_register(const GbCore* core, int index) {
    if (!core || index < 0 || index >= polycore::gb::Cartridge::kCameraSensorRegs) return -1;
    return int(core->gb.cartridge().camera_sensor_register(index));
}

int gb_camera_sensor_bit(const GbCore* core, int bit_index) {
    if (!core || bit_index < 0 ||
        bit_index >= polycore::gb::Cartridge::kCameraSensorShiftBits) {
        return -1;
    }
    return core->gb.cartridge().camera_sensor_serial_bit(bit_index);
}

int gb_camera_shift_bits(const GbCore* core) {
    return core ? core->gb.cartridge().camera_shift_bits_shifted() : 0;
}

int gb_camera_matrix_configured(const GbCore* core) {
    return core && core->gb.cartridge().camera_matrix_configured() ? 1 : 0;
}

void gb_set_camera_image_callback(GbCore* core, void* user, GbCameraCallback callback) {
    if (!core) return;
    core->camera_user = user;
    core->camera_callback = callback;
    if (callback) {
        core->gb.cartridge().set_camera_image_callback([core](uint8_t* pixels) {
            if (core->camera_callback) {
                core->camera_callback(core->camera_user, pixels, 128, 112);
            }
        });
    } else {
        core->gb.cartridge().set_camera_image_callback(nullptr);
    }
}

void gb_set_camera_raw_callback(GbCore* core, void* user, GbCameraRawCallback callback) {
    if (!core) return;
    core->camera_raw_user = user;
    core->camera_raw_callback = callback;
    if (callback) {
        core->gb.cartridge().set_camera_raw_callback([core](uint8_t* samples) {
            if (core->camera_raw_callback) {
                core->camera_raw_callback(core->camera_raw_user, samples, 128, 112);
            }
        });
    } else {
        core->gb.cartridge().set_camera_raw_callback(nullptr);
    }
}

void gb_set_camera_scene_callback(GbCore* core, void* user, GbCameraSceneCallback callback) {
    if (!core) return;
    core->camera_scene_user = user;
    core->camera_scene_callback = callback;
    if (callback) {
        core->gb.cartridge().set_camera_scene_callback([core](float* lux) {
            if (core->camera_scene_callback) {
                core->camera_scene_callback(core->camera_scene_user, lux, 128, 112);
            }
        });
    } else {
        core->gb.cartridge().set_camera_scene_callback(nullptr);
    }
}

double gb_camera_light_signal_mv(double lux, double exposure_seconds) {
    return polycore::gb::Cartridge::camera_light_signal_mv(lux, exposure_seconds);
}

int gb_camera_build_dither_matrix(const uint8_t* anchors, int mode, uint8_t* out48) {
    return polycore::gb::Cartridge::camera_build_dither_matrix(anchors, mode, out48) ? 1 : 0;
}

int gb_ir_connect(GbCore* core, GbCore* peer) {
    if (!core || !peer || core == peer) return 0;
    if (!core->gb.connect_infrared(peer->gb)) return 0;
    return 1;
}

int gb_ir_disconnect(GbCore* core) {
    if (!core) return 0;
    core->gb.disconnect_infrared();
    return 1;
}

int gb_set_ir_delay(GbCore* core, int base_clocks) {
    if (!core) return 0;
    core->gb.set_infrared_delay(base_clocks);
    return 1;
}

int gb_ir_delay(const GbCore* core) {
    return core ? core->gb.infrared_delay() : 0;
}

int gb_ir_signal_visible(const GbCore* core) {
    return core && core->gb.ir_signal_visible() ? 1 : 0;
}

int gb_ir_faded(const GbCore* core) {
    return core && core->gb.ir_faded() ? 1 : 0;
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

int gb_run_frame_raw(GbCore* core) {
    return core ? core->gb.run_frame() : 0;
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

int gb_is_hardware_cgb(const GbCore* core) {
    return core && core->gb.hardware_cgb() ? 1 : 0;
}

int gb_is_dmg_compat(const GbCore* core) {
    return core && core->gb.dmg_compat() ? 1 : 0;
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

// ---------------------------------------------------------------------------
// Round 42 rewind ring buffer
// ---------------------------------------------------------------------------

int gb_rewind_set_length(GbCore* core, int frames) {
    return core ? core->gb.set_rewind_length(frames) : 0;
}

int gb_rewind_length(const GbCore* core) {
    return core ? core->gb.rewind_length() : 0;
}

int gb_rewind_back(GbCore* core, int frames) {
    return core ? core->gb.rewind_back(frames) : 0;
}

int gb_rewind_forward(GbCore* core, int frames) {
    return core ? core->gb.rewind_forward(frames) : 0;
}

int gb_rewind_position(const GbCore* core) {
    return core ? core->gb.rewind_position() : -1;
}

int gb_rewind_frames(const GbCore* core) {
    return core ? core->gb.rewind_frames() : 0;
}

int gb_rewind_back_frames(const GbCore* core) {
    return core ? core->gb.rewind_back_frames() : 0;
}

int gb_rewind_forward_frames(const GbCore* core) {
    return core ? core->gb.rewind_forward_frames() : 0;
}

size_t gb_rewind_memory(const GbCore* core) {
    return core ? core->gb.rewind_memory_bytes() : 0;
}

uint32_t gb_frame_hash_lo(const GbCore* core) {
    return core ? uint32_t(core->gb.frame_hash() & 0xffffffffull) : 0;
}

uint32_t gb_frame_hash_hi(const GbCore* core) {
    return core ? uint32_t(core->gb.frame_hash() >> 32) : 0;
}

uint32_t gb_pcm_hash_lo(const GbCore* core) {
    return core ? uint32_t(core->gb.pcm_hash() & 0xffffffffull) : 0;
}

uint32_t gb_pcm_hash_hi(const GbCore* core) {
    return core ? uint32_t(core->gb.pcm_hash() >> 32) : 0;
}

uint32_t gb_rewind_hash_lo(const GbCore* core) {
    return core ? uint32_t(core->gb.rewind_hash() & 0xffffffffull) : 0;
}

uint32_t gb_rewind_hash_hi(const GbCore* core) {
    return core ? uint32_t(core->gb.rewind_hash() >> 32) : 0;
}

uint32_t gb_rewind_frame_hash_lo(const GbCore* core) {
    return core ? uint32_t(core->gb.rewind_frame_hash() & 0xffffffffull) : 0;
}

uint32_t gb_rewind_frame_hash_hi(const GbCore* core) {
    return core ? uint32_t(core->gb.rewind_frame_hash() >> 32) : 0;
}

uint32_t gb_rewind_pcm_hash_lo(const GbCore* core) {
    return core ? uint32_t(core->gb.rewind_pcm_hash() & 0xffffffffull) : 0;
}

uint32_t gb_rewind_pcm_hash_hi(const GbCore* core) {
    return core ? uint32_t(core->gb.rewind_pcm_hash() >> 32) : 0;
}

size_t gb_get_save_ram_size(const GbCore* core) {
    return core ? core->gb.cartridge().save_ram_size() : 0;
}

size_t gb_read_save_ram(GbCore* core, uint8_t* out, size_t capacity) {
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

// ---------------------------------------------------------------------------
// Video / audio buffers
// ---------------------------------------------------------------------------

const uint32_t* gb_framebuffer(GbCore* core) {
    return core ? core->gb.framebuffer() : nullptr;
}

const int16_t* gb_audio_data(GbCore* core) {
    if (!core) return nullptr;
    const auto& samples = core->gb.audio_samples();
    return samples.empty() ? nullptr : samples.data();
}

size_t gb_audio_frames(GbCore* core) {
    return core ? core->gb.audio_samples().size() / 2 : 0;
}

void gb_clear_audio(GbCore* core) {
    if (core) core->gb.clear_audio_samples();
}

// ---------------------------------------------------------------------------
// Frame loop + debugger helpers
// ---------------------------------------------------------------------------

int gb_frame_complete(GbCore* core) {
    return core && core->gb.ppu().frame_complete() ? 1 : 0;
}

void gb_clear_frame_complete(GbCore* core) {
    if (core) core->gb.ppu().clear_frame_complete();
}

int gb_frame_budget(GbCore* core) {
    if (!core) return 0;
    const int lcd_on = core->gb.ppu().lcd_enabled() ? 1 : 0;
    return lcd_on ? polycore::gb::GameBoy::kCyclesPerFrame * 4
                  : polycore::gb::GameBoy::kCyclesPerFrame;
}

uint32_t gb_instruction_count(GbCore* core) {
    return core ? core->gb.instruction_count() : 0;
}

void gb_trace_enable(GbCore* core, int enabled) {
    if (core) core->gb.set_trace_enabled(enabled != 0);
}

uint32_t gb_trace_count(const GbCore* core) {
    return core ? uint32_t(core->gb.trace_size()) : 0;
}

uint32_t gb_trace_event(const GbCore* core, uint32_t index) {
    return core ? core->gb.trace_event(size_t(index)) : 0;
}

const uint32_t* gb_debug_u32(GbCore* core) {
    if (!core) return nullptr;
    namespace gb = polycore::gb;
    const gb::GameBoy& machine = core->gb;
    const gb::CPU& cpu = machine.cpu();
    const gb::PPU& ppu = machine.ppu();
    uint32_t* d = core->debug;
    d[0] = uint32_t(cpu.a) | (uint32_t(cpu.f) << 8) | (uint32_t(cpu.b) << 16) | (uint32_t(cpu.c) << 24);
    d[1] = uint32_t(cpu.d) | (uint32_t(cpu.e) << 8) | (uint32_t(cpu.h) << 16) | (uint32_t(cpu.l) << 24);
    d[2] = uint32_t(cpu.sp) | (uint32_t(cpu.pc) << 16);
    d[3] = (cpu.ime ? 0x01u : 0u) | (cpu.ei_pending ? 0x02u : 0u) |
           (cpu.halted ? 0x04u : 0u) | (cpu.halt_bug ? 0x08u : 0u) |
           (cpu.locked ? 0x10u : 0u) | (machine.is_cgb() ? 0x20u : 0u) |
           (machine.double_speed() ? 0x40u : 0u) | (ppu.lcd_enabled() ? 0x80u : 0u) |
           (ppu.frame_complete() ? 0x100u : 0u) |
           (machine.boot_rom_active() ? 0x200u : 0u) |
           (machine.dmg_compat() ? 0x400u : 0u) |
           (machine.hardware_cgb() ? 0x800u : 0u);
    d[4] = uint32_t(ppu.mode()) | (uint32_t(ppu.line()) << 8) | (uint32_t(ppu.dot()) << 16);
    uint32_t mapper_id = 5;  // unsupported
    switch (machine.mapper()) {
        case gb::Mapper::RomOnly: mapper_id = 0; break;
        case gb::Mapper::MBC1: mapper_id = 1; break;
        case gb::Mapper::MBC3: mapper_id = 2; break;
        case gb::Mapper::MBC5: mapper_id = 3; break;
        case gb::Mapper::MBC2: mapper_id = 4; break;
        case gb::Mapper::MBC7: mapper_id = 6; break;
        case gb::Mapper::HuC1: mapper_id = 7; break;
        case gb::Mapper::HuC3: mapper_id = 8; break;
        case gb::Mapper::MMM01: mapper_id = 9; break;
        case gb::Mapper::TAMA5: mapper_id = 10; break;
        case gb::Mapper::Camera: mapper_id = 11; break;
        case gb::Mapper::MBC6: mapper_id = 12; break;
        case gb::Mapper::MBC30: mapper_id = 13; break;
        case gb::Mapper::Unsupported: mapper_id = 5; break;
    }
    d[5] = mapper_id;
    d[6] = uint32_t(machine.cartridge().rom_banks());
    d[7] = uint32_t(machine.cartridge().ram().size());
    const gb::CartridgeHeader& h = machine.header();
    d[8] = uint32_t(h.cgb_flag) | (uint32_t(h.cart_type) << 8) |
           (h.has_battery ? (1u << 16) : 0u) | (h.has_rtc ? (1u << 17) : 0u) |
           (h.has_rumble ? (1u << 18) : 0u);
    d[9] = (machine.rumble_active() ? (1u << 0) : 0u) |
           (machine.sgb_hardware() ? (1u << 1) : 0u) |
           (machine.sgb_active() ? (1u << 2) : 0u) |
           (machine.mbc1_multicart() ? (1u << 3) : 0u) |
           ((cpu.stop_wait != 0) ? (1u << 4) : 0u) |
           (cpu.stop_halt ? (1u << 5) : 0u) |
           (machine.stop_switching() ? (1u << 6) : 0u) |
           ((machine.ir_rp() & 1) ? (1u << 7) : 0u) |
           (machine.ir_receiving_light() ? (1u << 8) : 0u) |
           (machine.mapper() == gb::Mapper::MBC7 ? (1u << 9) : 0u);
    const gb::Cartridge& cart = machine.cartridge();
    d[10] = (cart.huc1_ir_mode() ? (1u << 0) : 0u) |
            (cart.huc1_ir_led() ? (1u << 1) : 0u) |
            (cart.huc1_ir_light() ? (1u << 2) : 0u) |
            (cart.huc3_ir_mode() ? (1u << 3) : 0u) |
            (cart.huc3_ir_led() ? (1u << 4) : 0u) |
            (cart.huc3_ir_light() ? (1u << 5) : 0u) |
            (cart.mmm01_mapped() ? (1u << 6) : 0u) |
            (cart.mbc7_latched() ? (1u << 7) : 0u) |
            (cart.rumble_active() ? (1u << 8) : 0u) |
            (cart.camera_regs_selected() ? (1u << 9) : 0u) |
            (cart.camera_capture_active() ? (1u << 10) : 0u) |
            (cart.mbc7_eeprom_ewen() ? (1u << 11) : 0u) |
            (cart.mbc6_flash_enabled() ? (1u << 12) : 0u) |
            (cart.mbc6_flash_write_enabled() ? (1u << 13) : 0u) |
            (cart.mbc6_sector0_protected() ? (1u << 14) : 0u);
    d[11] = uint32_t(cart.mbc7_accel_x()) | (uint32_t(cart.mbc7_accel_y()) << 16);
    return d;
}

}  // extern "C"
