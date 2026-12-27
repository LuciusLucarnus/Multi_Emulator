#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "test_framework.hpp"
#include "polycore/gb/cartridge.hpp"
#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/gb_adapter.hpp"
#include "polycore/gb/sgb.hpp"

using namespace polycore::gb;

namespace {

std::string rom_dir() {
    const char* env = std::getenv("GB_TEST_ROM_DIR");
    return env ? std::string(env) : std::string("build/roms");
}

std::vector<uint8_t> read_file(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return {};
    return std::vector<uint8_t>((std::istreambuf_iterator<char>(in)),
                                std::istreambuf_iterator<char>());
}

std::string serial_string(const GameBoy& gb) {
    return std::string(gb.serial_log().begin(), gb.serial_log().end());
}

bool serial_contains(const GameBoy& gb, const std::string& text) {
    return serial_string(gb).find(text) != std::string::npos;
}

void run_until_serial(GameBoy& gb, const std::string& text, int max_frames = 32) {
    int guard = 0;
    while (guard++ < max_frames && !serial_contains(gb, text)) gb.run_frame();
}

std::vector<uint8_t> synthetic_rom(size_t size, uint8_t type, uint8_t rom_code,
                                   uint8_t ram_code) {
    std::vector<uint8_t> rom(size, 0);
    if (size < 0x150) return rom;
    const char* title = "POLYCORE R24";
    std::memcpy(rom.data() + 0x134, title, std::strlen(title));
    rom[0x147] = type;
    rom[0x148] = rom_code;
    rom[0x149] = ram_code;
    uint8_t sum = 0;
    for (uint16_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
    rom[0x14D] = sum;
    return rom;
}

void sgb_send_command(Sgb& sgb, uint8_t cmd, const std::vector<uint8_t>& payload) {
    sgb.enable_without_boot();
    const int packets = std::max(1, (int(payload.size()) + 1 + 15) / 16);
    const int total = packets * 16;
    std::vector<uint8_t> bytes(size_t(total), 0);
    bytes[0] = uint8_t((cmd << 3) | packets);
    for (size_t i = 0; i < payload.size(); ++i) bytes[1 + i] = payload[i];
    uint8_t old = 0x30;
    auto wr = [&](uint8_t v) {
        sgb.write_joyp(old, v, false);
        old = v;
    };
    wr(0x00);
    wr(0x30);
    for (int pkt = 0; pkt < packets; ++pkt) {
        for (int k = 0; k < 16; ++k) {
            const uint8_t b = bytes[size_t(pkt * 16 + k)];
            for (int bit = 0; bit < 8; ++bit) {
                wr((b >> bit) & 1 ? 0x10 : 0x20);
                wr(0x30);
            }
        }
        wr(0x20);
        wr(0x30);
        if (pkt + 1 < packets) {
            wr(0x00);
            wr(0x30);
        }
    }
}

struct SceneCtx {
    int calls = 0;
    float lux = 3.0f;
};

void scene_cb(void* user, float* lux, int width, int height) {
    SceneCtx* ctx = static_cast<SceneCtx*>(user);
    if (ctx) ++ctx->calls;
    const float value = ctx ? ctx->lux : 0.0f;
    for (int i = 0; i < width * height; ++i) lux[i] = value;
}

// Reconstructs the 2bpp tile RAM from the scene capture voltages and the
// threshold matrix bytes written by camera_scene_round24_test.gb.
std::vector<uint8_t> expected_scene_tiles(const Cartridge& cart,
                                          const uint8_t matrix[48]) {
    std::vector<uint8_t> out(Cartridge::kCameraBytes, 0);
    for (int y = 0; y < int(Cartridge::kCameraHeight); ++y) {
        for (int x = 0; x < int(Cartridge::kCameraWidth); ++x) {
            const double v = cart.camera_last_voltage(x, y);
            const int cell = Cartridge::camera_matrix_cell(x, y);
            const double th0 = matrix[cell * 3] * (3.0 / 255.0);
            const double th1 = matrix[cell * 3 + 1] * (3.0 / 255.0);
            const double th2 = matrix[cell * 3 + 2] * (3.0 / 255.0);
            const int val = v < th0 ? 3 : (v < th1 ? 2 : (v < th2 ? 1 : 0));
            const int ty = y / 8, tx = x / 8;
            const size_t base = size_t((ty * 16 + tx) * 16 + (y % 8) * 2);
            const uint8_t bit = uint8_t(0x80u >> (x % 8));
            if (val & 1) out[base] = uint8_t(out[base] | bit);
            if (val & 2) out[base + 1] = uint8_t(out[base + 1] | bit);
        }
    }
    return out;
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. Camera sensor model, noise, exposure, dither matrix and thresholds
// ---------------------------------------------------------------------------

GB_TEST(round24_camera_sensor_model) {
    const std::vector<uint8_t> rom =
        read_file(rom_dir() + "/camera_scene_round24_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (camera_scene_round24_test.gb missing)");
    if (rom.empty()) return;

    // Datasheet curve helper: zero in darkness, positive with light and
    // saturating at the plateau (2200 mV at 20 dB for short exposures).
    CHECK_EQ(Cartridge::camera_light_signal_mv(0.0, 0.125), 0.0);
    const double dim = Cartridge::camera_light_signal_mv(1.0, 0.125);
    const double bright_mv = Cartridge::camera_light_signal_mv(3.0, 0.125);
    CHECK(dim > 0.0 && bright_mv > dim);
    CHECK(bright_mv <= 2200.0 + 1e-6);
    CHECK(Cartridge::camera_light_signal_mv(100000.0, 0.125) <= 2200.0 + 1e-6);
    CHECK(Cartridge::camera_light_signal_mv(100000.0, 0.125) > 1500.0);

    // Dither matrix builder: anchor formula, Bayer, block and flat modes.
    const uint8_t anchors[4] = {0x80, 0x90, 0xA0, 0xC0};
    uint8_t matrix[48] = {};
    uint8_t expected[48] = {};
    CHECK(Cartridge::camera_build_dither_matrix(anchors, 1, matrix));
    // Cell 0 (r=0) -> anchors a,b,c; cell 1 (r=12): 0x80+12, 0x90+12, 0xA0+24.
    CHECK_EQ(int(matrix[0]), 0x80);
    CHECK_EQ(int(matrix[1]), 0x90);
    CHECK_EQ(int(matrix[2]), 0xA0);
    CHECK_EQ(int(matrix[3]), 0x8C);
    CHECK_EQ(int(matrix[4]), 0x9C);
    CHECK_EQ(int(matrix[5]), 0xB8);
    // Bayer cell 5 = level 4: 0x84, 0x94, 0xA8.
    CHECK_EQ(int(matrix[5 * 3]), 0x84);
    CHECK_EQ(int(matrix[5 * 3 + 1]), 0x94);
    CHECK_EQ(int(matrix[5 * 3 + 2]), 0xA8);
    CHECK(Cartridge::camera_build_dither_matrix(anchors, 0, expected));
    for (int cell = 0; cell < 16; ++cell) {
        CHECK_EQ(int(expected[cell * 3]), 0x80);
        CHECK_EQ(int(expected[cell * 3 + 1]), 0x90);
        CHECK_EQ(int(expected[cell * 3 + 2]), 0xA0);
    }
    CHECK(Cartridge::camera_build_dither_matrix(anchors, 2, expected));
    // 2x2 block mode: cell 2 (level 12) and cell 8 (level 8).
    CHECK_EQ(int(expected[2 * 3]), 0x8C);
    CHECK_EQ(int(expected[2 * 3 + 2]), 0xB8);
    CHECK_EQ(int(expected[8 * 3]), 0x88);
    CHECK_EQ(int(expected[8 * 3 + 1]), 0x98);
    CHECK_EQ(int(expected[8 * 3 + 2]), 0xB0);
    CHECK(!Cartridge::camera_build_dither_matrix(anchors, 3, matrix));

    // End-to-end ROM capture with the scene callback (takes precedence over
    // the raw and legacy callbacks).
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::Camera);
    gb.cartridge().set_camera_raw_callback([](uint8_t* samples) {
        std::fill(samples, samples + 128 * 112, uint8_t(0));
    });
    gb.cartridge().set_camera_scene_callback([](float* lux) {
        std::fill(lux, lux + 128 * 112, 2.4f);
    });
    CHECK(gb.cartridge().camera_scene_callback_set());
    run_until_serial(gb, "CAM24OK", 32);
    CHECK_MSG(serial_contains(gb, "CAM24OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK(gb.cartridge().camera_matrix_configured());

    // Every voltage is in [0, 4] V and the 2bpp tiles follow the documented
    // comparator polarity for the dither matrix and the cell order.
    std::vector<uint8_t> tiles(Cartridge::kCameraBytes, 0);
    for (size_t i = 0; i < tiles.size(); ++i) {
        tiles[i] = gb.cartridge().read_ram(uint16_t(0xA100 + i));
    }
    const std::vector<uint8_t> expected_tiles =
        expected_scene_tiles(gb.cartridge(), matrix);
    CHECK(tiles == expected_tiles);
    float vmin = 5.0f, vmax = -1.0f;
    for (int y = 0; y < 112; ++y) {
        for (int x = 0; x < 128; ++x) {
            const float v = gb.cartridge().camera_last_voltage(x, y);
            CHECK(v >= 0.0f && v <= 4.0f);
            vmin = std::min(vmin, v);
            vmax = std::max(vmax, v);
        }
    }
    // Uniform scene: voltage is near 1.8 V and the 2 mV noise gives a small
    // deterministic spread across pixels.
    CHECK(vmin > 1.65f && vmax < 1.90f);
    CHECK(vmax - vmin > 0.001f);
    // The Bayer matrix dithers this mid-grey into at least two levels.
    int distinct[4] = {0, 0, 0, 0};
    // Centre 4x4 block: vignetting (round 48) leaves the centre at full gain.
    for (int y = 54; y < 58; ++y) {
        for (int x = 62; x < 66; ++x) {
            const int cell = Cartridge::camera_matrix_cell(x, y);
            const float v = gb.cartridge().camera_last_voltage(x, y);
            const double th0 = matrix[cell * 3] * (3.0 / 255.0);
            const double th1 = matrix[cell * 3 + 1] * (3.0 / 255.0);
            const double th2 = matrix[cell * 3 + 2] * (3.0 / 255.0);
            const int val = v < th0 ? 3 : (v < th1 ? 2 : (v < th2 ? 1 : 0));
            ++distinct[val];
        }
    }
    CHECK(distinct[1] > 0 && distinct[2] > 0);

    // Same registers + scene produce identical RAM (deterministic noise).
    GameBoy gb2;
    CHECK_MSG(gb2.load_rom(rom, &error), error);
    gb2.cartridge().set_camera_scene_callback([](float* lux) {
        std::fill(lux, lux + 128 * 112, 2.4f);
    });
    run_until_serial(gb2, "CAM24OK", 32);
    CHECK(serial_contains(gb2, "CAM24OK"));
    std::vector<uint8_t> tiles2(Cartridge::kCameraBytes, 0);
    for (size_t i = 0; i < tiles2.size(); ++i) {
        tiles2[i] = gb2.cartridge().read_ram(uint16_t(0xA100 + i));
    }
    CHECK(tiles == tiles2);

    // Direct model checks: exposure scaling, exposure-dependent gain, invert
    // bit, dark current and edge kernel.
    auto capture_volt = [&](float lux, uint16_t exposure, uint8_t reg1, uint8_t reg4,
                            uint8_t reg5, double* mean_out) {
        Cartridge cam;
        std::string e;
        if (!cam.load(rom, &e)) return false;
        cam.write_control(0x4000, 0x10);
        for (int cell = 0; cell < 16; ++cell) {
            cam.write_ram(uint16_t(0xA006 + cell * 3), 0x80);
            cam.write_ram(uint16_t(0xA007 + cell * 3), 0x90);
            cam.write_ram(uint16_t(0xA008 + cell * 3), 0xA0);
        }
        cam.write_ram(0xA001, reg1);
        cam.write_ram(0xA002, uint8_t(exposure >> 8));
        cam.write_ram(0xA003, uint8_t(exposure & 0xFF));
        cam.write_ram(0xA004, reg4);
        cam.write_ram(0xA005, reg5);
        cam.set_camera_scene_callback([lux](float* scene) {
            std::fill(scene, scene + 128 * 112, lux);
        });
        cam.write_ram(0xA000, 0x03);
        for (uint32_t i = 0; i < 32446u + 16u * exposure; ++i) cam.tick();
        double sum = 0.0;
        for (int y = 0; y < 112; ++y) {
            for (int x = 0; x < 128; ++x) sum += cam.camera_last_voltage(x, y);
        }
        if (mean_out) *mean_out = sum / double(128 * 112);
        return true;
    };
    double dark = 0.0, dim_exp_short = 0.0, dim_exp_long = 0.0, bright_mean = 0.0;
    // reg1 0xE4: N=1, 2-D edge, gain 4 (20 dB); reg4 0x03: V=1.5 V, no invert.
    CHECK(capture_volt(0.0f, 0x0010, 0xE4, 0x03, 0x80, &dark));
    CHECK(capture_volt(3.0f, 0x0010, 0xE4, 0x03, 0x80, &dim_exp_short));
    CHECK(capture_volt(3.0f, 0x2000, 0xE4, 0x03, 0x80, &dim_exp_long));
    CHECK(capture_volt(3.0f, 0x2000, 0xE4, 0x03, 0x80, &bright_mean));  // repeat
    CHECK(dim_exp_long > dim_exp_short + 0.2);
    CHECK(dim_exp_long > dark + 0.2);
    CHECK(std::fabs(bright_mean - dim_exp_long) < 1e-9);
    double inverted = 0.0;
    CHECK(capture_volt(3.0f, 0x2000, 0xE4, 0x0B, 0x80, &inverted));  // invert bit
    CHECK(inverted < dim_exp_long - 0.2);
    CHECK(inverted > 0.0);
    double extraction = 0.0, plain = 0.0;
    // E3=1 (edge extraction) is bit 7 of A004: 0x83 = E=8, V=3, no invert.
    CHECK(capture_volt(3.0f, 0x2000, 0xE4, 0x83, 0x80, &extraction));
    CHECK(capture_volt(3.0f, 0x2000, 0xE4, 0x03, 0x80, &plain));
    CHECK(extraction < plain - 0.2);

    // Scene callback through the C API.
    {
        GbCore* core = gb_create();
        CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
        SceneCtx ctx;
        ctx.lux = 3.0f;
        gb_set_camera_scene_callback(core, &ctx, scene_cb);
        int guard = 0;
        while (guard++ < 32 && gb_bus_read(core, 0xC010) != 0x5A) gb_run_frame_raw(core);
        CHECK_EQ(int(gb_bus_read(core, 0xC010)), 0x5A);
        CHECK(ctx.calls >= 1);
        uint8_t c_matrix[48] = {};
        CHECK_EQ(gb_camera_build_dither_matrix(anchors, 1, c_matrix), 1);
        CHECK(std::memcmp(c_matrix, matrix, sizeof(matrix)) == 0);
        CHECK_EQ(gb_camera_build_dither_matrix(anchors, 4, c_matrix), 0);
        CHECK(std::fabs(gb_camera_light_signal_mv(3.0, 0.125) -
                        Cartridge::camera_light_signal_mv(3.0, 0.125)) < 1e-9);
        gb_set_camera_scene_callback(core, nullptr, nullptr);
        gb_destroy(core);
    }
}

// ---------------------------------------------------------------------------
// 2. SGB scanline limits: 34 slivers, depth/priority and X=256
// ---------------------------------------------------------------------------

GB_TEST(round24_sgb_obj_scanline_limits) {
    // Direct SGB test: OBJ CHR halves, palettes, OAM snapshot.
    Sgb sgb;
    sgb.reset();
    sgb.enable_without_boot();
    std::vector<uint8_t> vram(4096, 0);
    // OBJ tiles (4bpp): tile 0 = colour 1 (low bit 0), tile 1 = colour 4
    // (high bit 0). Each row has two bytes per bit-plane pair; set only the
    // first byte of each pair so the colour index is 1 / 4, not 3 / 12.
    for (int row = 0; row < 8; ++row) vram[row * 2] = 0xFF;           // tile 0, low plane bit 0
    for (int row = 0; row < 8; ++row) vram[32 + 16 + row * 2] = 0xFF; // tile 1, high plane bit 0
    // System palette pattern so each palette slot has a distinct colour.
    for (size_t i = 0; i < vram.size(); ++i) {
        if (i >= 0x100) vram[i] = uint8_t((i * 7 + 3) & 0xFF);
    }
    sgb.set_vram_source(vram.data());
    sgb_send_command(sgb, 0x0B, {0});   // PAL_TRN
    sgb_send_command(sgb, 0x13, {2});   // OBJ CHR half 0
    sgb_send_command(sgb, 0x13, {3});   // OBJ CHR half 1
    sgb_send_command(sgb, 0x18, {3, 0xFF, 0x01, 0x0A, 0x00, 0xFE, 0x01, 0x02, 0x00});
    CHECK_EQ(int(sgb.obj_trn_palette_id(0)), 511);
    CHECK_EQ(int(sgb.obj_trn_palette_id(1)), 10);

    auto set_oam = [&](int i, int x, int y, int tile, uint8_t attr, bool large) {
        const int base = 0x0F90 + 4 * i;
        vram[size_t(base + 0)] = uint8_t(x & 0xFF);
        vram[size_t(base + 1)] = uint8_t(y);
        vram[size_t(base + 2)] = uint8_t(tile);
        vram[size_t(base + 3)] = attr;
        const int msb = 0x0FF0 + i / 4;
        uint8_t shift = uint8_t(2 * (i & 3));
        if ((x >> 8) & 1) vram[size_t(msb)] = uint8_t(vram[size_t(msb)] | (1u << shift));
        if (large) vram[size_t(msb)] = uint8_t(vram[size_t(msb)] | (1u << (shift + 1)));
    };
    auto clear_oam = [&]() {
        for (int i = 0; i < 24; ++i) {
            const int base = 0x0F90 + 4 * i;
            vram[size_t(base + 0)] = 0;
            vram[size_t(base + 1)] = 0xF0;  // offscreen
            vram[size_t(base + 2)] = 0;
            vram[size_t(base + 3)] = 0;
        }
        for (int i = 0; i < 6; ++i) vram[size_t(0x0FF0 + i)] = 0;
    };
    auto color = [&](int palette_slot, int c) {
        return Sgb::sgb_color_to_argb(sgb.obj_palette_color(palette_slot, c));
    };
    const uint32_t sprite0_color = color(0, 1);  // attr 0x38: priority 3, palette 4
    const uint32_t sprite0_right_color = color(0, 4);  // tile 1 in slot 0
    const uint32_t sprite1_color = color(1, 4);  // attr 0x3A: priority 3, palette 5

    // Priority depth: only bits 5-4 == 3 are drawn above the GB picture;
    // priorities 0-2 are transparent but still exist in OAM.
    clear_oam();
    set_oam(0, 20, 10, 0, 0x18, false);  // priority 1, palette 4
    set_oam(1, 20, 20, 0, 0x38, false);  // priority 3, palette 4
    sgb.latch_obj_oam();
    CHECK_EQ(sgb.obj_pixel(20, 10), 0u);
    CHECK_EQ(sgb.obj_pixel(20, 20), sprite0_color);

    // Lowest OAM index wins overlapping pixels.
    clear_oam();
    set_oam(0, 20, 10, 0, 0x38, false);  // tile 0 colour 1, palette 4
    set_oam(1, 20, 10, 1, 0x3A, false);  // tile 1 colour 4, palette 5
    sgb.latch_obj_oam();
    CHECK_EQ(sgb.obj_pixel(20, 10), sprite0_color);
    CHECK_EQ(sgb.obj_pixel(27, 17), sprite0_color);
    CHECK_EQ(sgb.obj_pixel(28, 10), 0u);

    // X=256 is hidden; its sliver still takes part in evaluation.
    clear_oam();
    set_oam(0, 0, 10, 0, 0x38, false);
    set_oam(1, 256, 10, 0, 0x38, false);
    sgb.latch_obj_oam();
    CHECK_EQ(sgb.obj_pixel(0, 10), sprite0_color);
    CHECK_EQ(sgb.obj_pixel(0, 18), 0u);
    // A 16x16 sprite at X=504: its first sliver (504) is offscreen and
    // skipped without a slot, the second (0, 9-bit wrap) shows on the left.
    clear_oam();
    set_oam(0, 504, 10, 0, 0x38, true);
    sgb.latch_obj_oam();
    CHECK_EQ(sgb.obj_pixel(0, 10), sprite0_right_color);
    CHECK_EQ(sgb.obj_pixel(7, 10), sprite0_right_color);
    CHECK_EQ(sgb.obj_pixel(8, 10), 0u);

    // 17 16x16 sprites on one line need 34 slivers: all fit and sprite 0
    // (lowest index) wins. 18 16x16 sprites need 36 slivers: evaluated in
    // reverse OAM order, the first 34 slivers are sprites 17..1, so sprite 0
    // drops off and sprite 1 (lowest kept index) wins.
    clear_oam();
    for (int i = 0; i < 17; ++i) {
        set_oam(i, 0, 10, i == 0 ? 0 : 1, i == 0 ? 0x38 : 0x3A, true);
    }
    sgb.latch_obj_oam();
    CHECK_EQ(sgb.obj_pixel(0, 10), sprite0_color);
    CHECK_EQ(sgb.obj_pixel(15, 10), sprite0_right_color);
    set_oam(17, 0, 10, 1, 0x3A, true);
    sgb.latch_obj_oam();
    CHECK_EQ(sgb.obj_pixel(0, 10), sprite1_color);

    // X=256 sprite at the highest index consumes one slot, leaving 33 for
    // sprites 16..0: sprite 0 keeps its first sliver (x=0..7) but loses its
    // second sliver (x=8..15), so sprite 1 wins there.
    clear_oam();
    for (int i = 0; i < 17; ++i) {
        set_oam(i, 0, 10, i == 0 ? 0 : 1, i == 0 ? 0x38 : 0x3A, true);
    }
    set_oam(17, 256, 10, 0, 0x38, false);
    sgb.latch_obj_oam();
    CHECK_EQ(sgb.obj_pixel(0, 10), sprite0_color);
    CHECK_EQ(sgb.obj_pixel(8, 10), sprite1_color);

    // Position beyond the right edge (X in 257..504) is rejected before the
    // sliver stage and does not consume a slot.
    clear_oam();
    for (int i = 0; i < 17; ++i) {
        set_oam(i, 0, 10, i == 0 ? 0 : 1, i == 0 ? 0x38 : 0x3A, true);
    }
    set_oam(17, 300, 10, 0, 0x38, false);
    sgb.latch_obj_oam();
    CHECK_EQ(sgb.obj_pixel(0, 10), sprite0_color);

    // Y wraps at 256: an 8x8 sprite at Y=252 appears on lines 0..3.
    clear_oam();
    set_oam(0, 10, 252, 0, 0x38, false);
    sgb.latch_obj_oam();
    CHECK_EQ(sgb.obj_pixel(10, 0), sprite0_color);
    CHECK_EQ(sgb.obj_pixel(10, 3), sprite0_color);
    CHECK_EQ(sgb.obj_pixel(10, 4), 0u);

    // 8-pixel slivers also feed compose_frame_with_objects per scanline.
    clear_oam();
    set_oam(0, 20, 10, 0, 0x38, false);
    sgb.latch_obj_oam();
    std::vector<uint8_t> shades(160 * 144, 0);
    std::vector<uint32_t> bg(160 * 144, 0);
    std::vector<uint32_t> out(160 * 144, 0);
    sgb.compose_frame(shades.data(), bg.data());
    sgb.compose_frame_with_objects(shades.data(), out.data());
    CHECK_EQ(out[10 * 160 + 20], sprite0_color);
    CHECK_EQ(out[10 * 160 + 28], bg[10 * 160 + 28]);
}

// ---------------------------------------------------------------------------
// 3. MBC30 detection heuristic and boundary ROMs
// ---------------------------------------------------------------------------

GB_TEST(round24_mbc30_heuristics) {
    const std::vector<uint8_t> mbc30 = read_file(rom_dir() + "/mbc30_test.gb");
    const std::vector<uint8_t> crystal = read_file(rom_dir() + "/mbc30_crystal_test.gb");
    const std::vector<uint8_t> guard = read_file(rom_dir() + "/mbc3_guard_test.gb");
    CHECK_MSG(!mbc30.empty() && !crystal.empty() && !guard.empty(),
              "run `make roms` first (round-24 MBC30 ROMs missing)");
    if (mbc30.empty() || crystal.empty() || guard.empty()) return;
    std::string error;

    // 2 MiB + RAM code 0x05 (Japanese Crystal layout): MBC30 from RAM code.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(crystal, &error), error);
        CHECK(gb.mapper() == Mapper::MBC30);
        CHECK(gb.cartridge().is_mbc30());
        CHECK_EQ(gb.cartridge().rom_banks(), 128u);
        CHECK_EQ(gb.cartridge().ram_banks(), 8u);
        CHECK_EQ(gb.cartridge().ram().size(), 64u * 1024u);
        CHECK(gb.cartridge().header().has_rtc);
        run_until_serial(gb, "MB30COK", 8);
        CHECK_MSG(serial_contains(gb, "MB30COK"), serial_string(gb));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    }

    // 2 MiB + MBC3+RAM header + RAM code 0x03 (32 KiB): stays MBC3, keeps
    // the 7-bit bank register and 4 RAM banks.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(guard, &error), error);
        CHECK(gb.mapper() == Mapper::MBC3);
        CHECK(!gb.cartridge().is_mbc30());
        CHECK_EQ(gb.cartridge().rom_banks(), 128u);
        CHECK_EQ(gb.cartridge().ram_banks(), 4u);
        CHECK_EQ(gb.cartridge().ram().size(), 32u * 1024u);
        run_until_serial(gb, "MB30GOK", 8);
        CHECK_MSG(serial_contains(gb, "MB30GOK"), serial_string(gb));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    }

    // Synthetic boundary cases.
    Cartridge cart;
    // 2 MiB MBC3+RAM with RAM code 0x04 (128 KiB) is not MBC30: rejects.
    auto ram128 = synthetic_rom(2u * 1024u * 1024u, 0x12, 0x06, 0x04);
    CHECK(!cart.load(ram128, &error));
    CHECK(error.find("exceeds MBC3 maximum") != std::string::npos);

    // Short file with a bogus 4 MiB header and RAM code 0x05: not MBC30.
    auto bogus = synthetic_rom(32u * 1024u, 0x10, 0x07, 0x05);
    CHECK(!cart.load(bogus, &error));
    CHECK(error.find("MBC3 maximum") != std::string::npos);

    // Tiny 32 KiB MBC3+RAM cart with 64 KiB RAM code: the Pan Docs /
    // SameBoy marker (64 KiB RAM is impossible on MBC3) classifies it as
    // MBC30 regardless of ROM size; it loads with 8 RAM banks.
    auto tiny_ram = synthetic_rom(32u * 1024u, 0x13, 0x00, 0x05);
    CHECK_MSG(cart.load(tiny_ram, &error), error);
    CHECK(cart.mapper() == Mapper::MBC30);
    CHECK_EQ(cart.ram().size(), 64u * 1024u);
    CHECK_EQ(cart.ram_banks(), 8u);

    // MBC3+RAM (type 0x12) with 64 KiB RAM and 2 MiB ROM is MBC30 too.
    auto crystal_type12 = synthetic_rom(2u * 1024u * 1024u, 0x12, 0x06, 0x05);
    CHECK_MSG(cart.load(crystal_type12, &error), error);
    CHECK(cart.mapper() == Mapper::MBC30);
    CHECK_EQ(cart.ram().size(), 64u * 1024u);
    CHECK(!cart.header().has_rtc);

    // MBC3 no-RAM header with 64 KiB RAM code and 2 MiB image: stays MBC3.
    auto no_ram = synthetic_rom(2u * 1024u * 1024u, 0x11, 0x06, 0x05);
    CHECK_MSG(cart.load(no_ram, &error), error);
    CHECK(cart.mapper() == Mapper::MBC3);
    CHECK_EQ(cart.ram().size(), 0u);

    // 4 MiB ROM with 32 KiB RAM (RAM code 0x03): MBC30 from size, 4 banks.
    auto big32 = synthetic_rom(4u * 1024u * 1024u, 0x10, 0x07, 0x03);
    CHECK_MSG(cart.load(big32, &error), error);
    CHECK(cart.mapper() == Mapper::MBC30);
    CHECK_EQ(cart.ram().size(), 32u * 1024u);
    CHECK_EQ(cart.ram_banks(), 4u);

    // 4 MiB ROM with 128 KiB declaration: classified as MBC30 by ROM size,
    // but RAM code 0x04 is not a valid MBC3/MBC30 size and is rejected
    // instead of being truncated to 64 KiB.
    auto big128 = synthetic_rom(4u * 1024u * 1024u, 0x10, 0x07, 0x04);
    CHECK(!cart.load(big128, &error));
    CHECK(error.find("exceeds MBC30 maximum") != std::string::npos);

    // A 4 MiB overdump carrying a <=2 MiB MBC3 header and 32 KiB RAM has no
    // MBC30 marker: it stays MBC3 and fails the 2 MiB ROM limit.
    auto overdump = synthetic_rom(4u * 1024u * 1024u, 0x10, 0x06, 0x03);
    CHECK(!cart.load(overdump, &error));
    CHECK(error.find("MBC3 maximum") != std::string::npos);

}

// ---------------------------------------------------------------------------
// 4. GBC IR settle constant
// ---------------------------------------------------------------------------

GB_TEST(round24_ir_settle_constant) {
    // Pan Docs: "a few hundred cycles in double-speed mode"; 256 double-speed
    // CPU cycles = 512 base clocks at 4.194304 MHz.
    CHECK_EQ(GameBoy::kIrEnableDelayDoubleSpeedCycles, 256);
    CHECK_EQ(GameBoy::kIrEnableDelay, 512);
    CHECK_EQ(GameBoy::kIrEnableDelay, GameBoy::kIrEnableDelayDoubleSpeedCycles * 2);
    CHECK_EQ(GameBoy::kIrFadeCycles, 12583);
}
