#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <utility>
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

void run_until_serial(GameBoy& gb, const std::string& text, int max_frames = 16) {
    int guard = 0;
    while (guard++ < max_frames && !serial_contains(gb, text)) gb.run_frame();
}

uint32_t fnv1a(const uint8_t* data, size_t n) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < n; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
}

void put_u32(std::vector<uint8_t>& out, uint32_t value) {
    for (int i = 0; i < 4; ++i) out.push_back(uint8_t((value >> (i * 8)) & 0xFF));
}

void refresh_checksum(std::vector<uint8_t>& blob) {
    if (blob.size() < 4) return;
    const uint32_t sum = fnv1a(blob.data(), blob.size() - 4);
    for (int i = 0; i < 4; ++i) {
        blob[blob.size() - 4 + size_t(i)] = uint8_t((sum >> (i * 8)) & 0xFF);
    }
}

bool find_extension(const std::vector<uint8_t>& blob, size_t& start, uint32_t& length,
                    bool& is_round23, bool* is_round27 = nullptr) {
    if (blob.size() < 16 + 12 + 12) return false;
    const size_t end = blob.size() - 12;  // start of the ROM1 trailer
    for (size_t i = end - 12;; --i) {
        const bool tag22 = std::memcmp(blob.data() + i, "GB22", 4) == 0;
        const bool tag23 = std::memcmp(blob.data() + i, "GB23", 4) == 0;
        const bool tag27 = std::memcmp(blob.data() + i, "GB27", 4) == 0;
        if (tag22 || tag23 || tag27) {
            uint32_t ver = 0, len = 0;
            std::memcpy(&ver, blob.data() + i + 4, 4);
            std::memcpy(&len, blob.data() + i + 8, 4);
            if (ver >= 1 && ver <= 12 && i + 12 + size_t(len) == end) {
                start = i;
                length = len;
                is_round23 = tag23 || tag27;
                if (is_round27) *is_round27 = tag27;
                return true;
            }
        }
        if (i <= 16) break;
    }
    return false;
}

// Removes the round-22/23 extension and recomputes the trailing checksum.
bool strip_extension(std::vector<uint8_t>& blob) {
    size_t start = 0;
    uint32_t len = 0;
    bool is23 = false;
    if (!find_extension(blob, start, len, is23)) return false;
    const size_t end = blob.size() - 12;
    blob.erase(blob.begin() + std::ptrdiff_t(start), blob.begin() + std::ptrdiff_t(end));
    refresh_checksum(blob);
    return true;
}

// Converts a GB23 state to the legacy GB22 layout (drops the 105 round-23 bytes).
std::vector<uint8_t> make_gb22_state(const std::vector<uint8_t>& blob) {
    size_t start = 0;
    uint32_t len = 0;
    bool is23 = false;
    bool is27 = false;
    if (!find_extension(blob, start, len, is23, &is27) || !is23) return {};
    // Round-27 tail plus round-28 (6), round-29 (1), round-30 (1), round-31
    // (97), round-33 (1), round-35 (2), round-36 (1) and round-43 (1) tail bytes.
    const uint32_t round27_tail = is27 ? 5965u : 0u;
    uint32_t ver = 0;
    std::memcpy(&ver, blob.data() + start + 4, 4);
    const uint32_t round48_tail = ver >= 11 ? 12809u : 0u;
    const uint32_t round50_tail = ver >= 12 ? 5u : 0u;
    // Round-45 tick_count_ field (8 bytes) sits after all older tail bytes.
    const uint32_t round45_tail = 8u;
    if (len < round50_tail + round48_tail + round27_tail + 105u + round45_tail) return {};
    const uint32_t old_len = len - round50_tail - round48_tail - round27_tail - 105u - round45_tail;
    const size_t end = blob.size() - 12;
    std::vector<uint8_t> out;
    out.insert(out.end(), blob.begin(), blob.begin() + std::ptrdiff_t(start));
    const char tag[4] = {'G', 'B', '2', '2'};
    out.insert(out.end(), tag, tag + 4);
    put_u32(out, 1);
    put_u32(out, old_len);
    const size_t payload = start + 12;
    out.insert(out.end(), blob.begin() + std::ptrdiff_t(payload),
               blob.begin() + std::ptrdiff_t(payload + old_len));
    out.insert(out.end(), blob.begin() + std::ptrdiff_t(end),
               blob.begin() + std::ptrdiff_t(blob.size() - 4));
    for (int i = 0; i < 4; ++i) out.push_back(0);
    refresh_checksum(out);
    return out;
}

// Expected camera tile RAM for the raw sensor pattern raw[y*128+x] = (x*5+y*11)&0xFF.
std::vector<uint8_t> expected_camera_tiles(const std::vector<uint8_t>& raw,
                                           const int thresholds[16][3]) {
    std::vector<uint8_t> out(14 * 16 * 16, 0);
    for (int y = 0; y < 112; ++y) {
        for (int x = 0; x < 128; ++x) {
            const int cu = y & 3;  // explicit Pan Docs order: 4*(y%4)+(x%4)
            const int cv = x & 3;
            const int cell = 4 * cu + cv;
            const int sample = raw[size_t(y * 128 + x)];
            const int r0 = thresholds[cell][0];
            const int r1 = thresholds[cell][1];
            const int r2 = thresholds[cell][2];
            int color = 3;
            if (sample < r0) color = 0;
            else if (sample < r1) color = 1;
            else if (sample < r2) color = 2;
            const int px = 3 - color;
            const int ty = y / 8, tx = x / 8;
            const int tile = ty * 16 + tx;
            const int row = y % 8;
            const uint8_t bit = uint8_t(0x80u >> (x % 8));
            const size_t base = size_t(tile) * 16 + size_t(row) * 2;
            if (px & 1) out[base] = uint8_t(out[base] | bit);
            if (px & 2) out[base + 1] = uint8_t(out[base + 1] | bit);
        }
    }
    return out;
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

// Expected system palette entry for the sequential byte fill in the SGB ROM.
uint16_t sys_color_from_pattern(int sys_id, int color) {
    const size_t e = size_t(sys_id & 0x1FF) * 4 + size_t(color);
    const uint16_t lo = uint8_t((2 * e) & 0xFF);
    const uint16_t hi = uint8_t((2 * e + 1) & 0xFF);
    return uint16_t((lo | (hi << 8)) & 0x7FFF);
}

struct RawCameraCtx {
    int calls = 0;
};

void raw_camera_cb(void* user, uint8_t* samples, int width, int height) {
    RawCameraCtx* ctx = static_cast<RawCameraCtx*>(user);
    if (ctx) ++ctx->calls;
    for (int y = 0; y < height; ++y) {
        for (int x = 0; x < width; ++x) {
            samples[y * width + x] = uint8_t((x * 5 + y * 11) & 0xFF);
        }
    }
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. Game Boy Camera grid
// ---------------------------------------------------------------------------

GB_TEST(round23_camera_grid_collection) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/camera_grid_round23_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (camera_grid_round23_test.gb missing)");
    if (rom.empty()) return;

    // Pan Docs order: cell = 4*(y%4) + (x%4), 3 thresholds per cell.
    CHECK_EQ(Cartridge::camera_matrix_cell(0, 0), 0);
    CHECK_EQ(Cartridge::camera_matrix_cell(3, 0), 3);
    CHECK_EQ(Cartridge::camera_matrix_cell(0, 1), 4);
    CHECK_EQ(Cartridge::camera_matrix_cell(2, 2), 10);
    CHECK_EQ(Cartridge::camera_matrix_cell(15, 7), 15);

    int thresholds[16][3];
    for (int cell = 0; cell < 16; ++cell) {
        thresholds[cell][0] = 0x20 + cell * 4;
        thresholds[cell][1] = 0x60 + cell * 2;
        thresholds[cell][2] = 0xA0 + cell;
    }
    std::vector<uint8_t> raw(128 * 112, 0);
    for (int y = 0; y < 112; ++y) {
        for (int x = 0; x < 128; ++x) raw[size_t(y * 128 + x)] = uint8_t((x * 5 + y * 11) & 0xFF);
    }
    const std::vector<uint8_t> expected = expected_camera_tiles(raw, thresholds);

    // End-to-end ROM capture with the raw callback. The legacy 0..3 callback is
    // also installed with a different image and must lose to the raw path.
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::Camera);
    gb.cartridge().set_camera_image_callback([](uint8_t* pixels) {
        std::fill(pixels, pixels + 128 * 112, uint8_t(3));
    });
    gb.cartridge().set_camera_raw_callback([&raw](uint8_t* samples) {
        std::memcpy(samples, raw.data(), raw.size());
    });
    CHECK(gb.cartridge().camera_raw_callback_set());
    run_until_serial(gb, "CAM23OK", 16);
    CHECK_MSG(serial_contains(gb, "CAM23OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK(gb.cartridge().camera_matrix_configured());
    int mismatches = 0;
    for (size_t i = 0; i < expected.size(); ++i) {
        const int value = int(gb.cartridge().read_ram(uint16_t(0xA100 + i)));
        if (value != expected[i]) ++mismatches;
    }
    CHECK_EQ(mismatches, 0);
    CHECK_EQ(int(gb.cartridge().read_ram(0xA100)), int(expected[0]));

    // Comparators are strict "sample < threshold": test all boundaries on a
    // uniform matrix (100/160/200), with the legacy callback set to level 3.
    auto capture_first_tile = [&](int sample, bool invert) {
        std::pair<int, int> result{-1, -1};
        Cartridge cam;
        if (!cam.load(rom, &error)) return result;
        cam.write_control(0x4000, 0x10);
        for (int cell = 0; cell < 16; ++cell) {
            cam.write_ram(uint16_t(0xA006 + cell * 3), 100);
            cam.write_ram(uint16_t(0xA007 + cell * 3), 160);
            cam.write_ram(uint16_t(0xA008 + cell * 3), 200);
        }
        cam.write_ram(0xA001, 0x80);
        cam.write_ram(0xA002, 0x00);
        cam.write_ram(0xA003, 0x00);
        cam.write_ram(0xA005, 0x5A);
        if (invert) cam.write_ram(0xA004, 0x08);
        cam.set_camera_image_callback([](uint8_t* pixels) {
            std::fill(pixels, pixels + 128 * 112, uint8_t(3));
        });
        cam.set_camera_raw_callback([sample](uint8_t* samples) {
            std::fill(samples, samples + 128 * 112, uint8_t(sample));
        });
        cam.write_ram(0xA000, 0x03);
        for (uint32_t i = 0; i < 32446u; ++i) cam.tick();
        result.first = int(cam.ram()[Cartridge::kCameraOffset]);
        result.second = int(cam.ram()[Cartridge::kCameraOffset + 1]);
        return result;
    };

    // sample <100 -> level 3 -> out colour 3 (both bits set); 100..159 -> 2;
    // 160..199 -> 1; >=200 -> 0.
    CHECK(capture_first_tile(0, false) == std::make_pair(0xFF, 0xFF));
    CHECK(capture_first_tile(99, false) == std::make_pair(0xFF, 0xFF));
    CHECK(capture_first_tile(100, false) == std::make_pair(0x00, 0xFF));
    CHECK(capture_first_tile(159, false) == std::make_pair(0x00, 0xFF));
    CHECK(capture_first_tile(160, false) == std::make_pair(0xFF, 0x00));
    CHECK(capture_first_tile(199, false) == std::make_pair(0xFF, 0x00));
    CHECK(capture_first_tile(200, false) == std::make_pair(0x00, 0x00));
    CHECK(capture_first_tile(255, false) == std::make_pair(0x00, 0x00));
    // Invert bit (A004 bit 3) flips the sample before the comparators.
    CHECK(capture_first_tile(20, true) == std::make_pair(0x00, 0x00));
    CHECK(capture_first_tile(235, true) == std::make_pair(0xFF, 0xFF));

    // Raw path always goes through the matrix, even when all thresholds are 0;
    // the legacy level callback keeps the direct 0..3 -> 2bpp contract.
    Cartridge raw_zero;
    CHECK_MSG(raw_zero.load(rom, &error), error);
    raw_zero.write_control(0x4000, 0x10);
    raw_zero.write_ram(0xA001, 0x80);
    raw_zero.write_ram(0xA002, 0x00);
    raw_zero.write_ram(0xA003, 0x00);
    raw_zero.write_ram(0xA005, 0x5A);
    raw_zero.set_camera_image_callback([](uint8_t* pixels) {
        std::fill(pixels, pixels + 128 * 112, uint8_t(3));
    });
    raw_zero.set_camera_raw_callback([](uint8_t* samples) {
        std::fill(samples, samples + 128 * 112, uint8_t(0));
    });
    CHECK(!raw_zero.camera_matrix_configured());
    raw_zero.write_ram(0xA000, 0x03);
    for (uint32_t i = 0; i < 32446u; ++i) raw_zero.tick();
    CHECK_EQ(int(raw_zero.ram()[Cartridge::kCameraOffset]), 0x00);
    CHECK_EQ(int(raw_zero.ram()[Cartridge::kCameraOffset + 1]), 0x00);

    Cartridge legacy_zero;
    CHECK_MSG(legacy_zero.load(rom, &error), error);
    legacy_zero.write_control(0x4000, 0x10);
    legacy_zero.write_ram(0xA001, 0x80);
    legacy_zero.write_ram(0xA002, 0x00);
    legacy_zero.write_ram(0xA003, 0x00);
    legacy_zero.write_ram(0xA005, 0x5A);
    legacy_zero.set_camera_image_callback([](uint8_t* pixels) {
        std::fill(pixels, pixels + 128 * 112, uint8_t(3));
    });
    CHECK(!legacy_zero.camera_raw_callback_set());
    legacy_zero.write_ram(0xA000, 0x03);
    for (uint32_t i = 0; i < 32446u; ++i) legacy_zero.tick();
    CHECK_EQ(int(legacy_zero.ram()[Cartridge::kCameraOffset]), 0xFF);
    CHECK_EQ(int(legacy_zero.ram()[Cartridge::kCameraOffset + 1]), 0xFF);
}

// ---------------------------------------------------------------------------
// 2. MBC7 tilt model
// ---------------------------------------------------------------------------

GB_TEST(round23_tilt_collection) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/tilt_round23_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (tilt_round23_test.gb missing)");
    if (rom.empty()) return;

    std::string error;
    Cartridge tilt;
    CHECK_MSG(tilt.load(rom, &error), error);
    CHECK_EQ(Cartridge::kTiltNeutral, 0x81D0);
    CHECK_EQ(Cartridge::kTiltCountsPerG, 0x70);
    tilt.write_control(0x0000, 0x0A);
    tilt.write_control(0x4000, 0x40);
    tilt.set_tilt_rate_q16(0x00010000);

    // 1 g = 0x70 counts around neutral; +X is up/left, +Y is up.
    tilt.set_tilt_acceleration_mg(1000, -1000);
    CHECK_EQ(tilt.tilt_target_x(), 0x70);
    CHECK_EQ(tilt.tilt_target_y(), -0x70);
    for (int i = 0; i < 0x70; ++i) tilt.tick();
    CHECK_EQ(int(tilt.tilt_axis_x()), 0x8240);
    CHECK_EQ(int(tilt.tilt_axis_y()), 0x8160);
    CHECK_EQ(tilt.tilt_offset_x(), 0x70);
    CHECK_EQ(tilt.tilt_offset_y(), -0x70);

    tilt.set_tilt_acceleration_mg(-500, 500);
    CHECK_EQ(tilt.tilt_target_x(), -56);
    CHECK_EQ(tilt.tilt_target_y(), 56);
    for (int i = 0; i < 0x120; ++i) tilt.tick();
    CHECK_EQ(int(tilt.tilt_axis_x()), 0x81D0 - 56);
    CHECK_EQ(int(tilt.tilt_axis_y()), 0x81D0 + 56);

    // Rounding is symmetric: 0.448 -> 0, 0.56 -> 1, negative mirrored.
    tilt.set_tilt_acceleration_mg(4, -4);
    CHECK_EQ(tilt.tilt_target_x(), 0);
    CHECK_EQ(tilt.tilt_target_y(), 0);
    tilt.set_tilt_acceleration_mg(5, -5);
    CHECK_EQ(tilt.tilt_target_x(), 1);
    CHECK_EQ(tilt.tilt_target_y(), -1);
    tilt.set_tilt_acceleration_mg(-5, 5);
    CHECK_EQ(tilt.tilt_target_x(), -1);
    CHECK_EQ(tilt.tilt_target_y(), 1);
    tilt.set_tilt_acceleration_mg(1000000, -1000000);
    CHECK_EQ(tilt.tilt_target_x(), 0x7FFF);
    CHECK_EQ(tilt.tilt_target_y(), -0x7FFF);

    // Latch protocol: 0x55 clears to 0x8000, 0xAA latches once, repeats are
    // ignored until the next clear.
    tilt.set_tilt_neutral(0x81D0, 0x81D0);
    tilt.set_tilt_acceleration_mg(1000, -1000);
    for (int i = 0; i < 0x80; ++i) tilt.tick();
    std::vector<std::pair<int, int>> events;
    tilt.set_tilt_callback([&events](uint16_t x, uint16_t y) {
        events.emplace_back(int(x), int(y));
    });
    tilt.write_ram(0xA000, 0x55);
    CHECK_EQ(int(tilt.read_ram(0xA020)), 0x00);
    CHECK_EQ(int(tilt.read_ram(0xA030)), 0x80);
    CHECK_EQ(int(tilt.read_ram(0xA040)), 0x00);
    CHECK_EQ(int(tilt.read_ram(0xA050)), 0x80);
    tilt.write_ram(0xA010, 0xAA);
    CHECK_EQ(int(tilt.read_ram(0xA020)), 0x40);
    CHECK_EQ(int(tilt.read_ram(0xA030)), 0x82);
    CHECK_EQ(int(tilt.read_ram(0xA040)), 0x60);
    CHECK_EQ(int(tilt.read_ram(0xA050)), 0x81);
    CHECK_EQ(tilt.tilt_event_count(), 1u);
    CHECK_EQ(events.size(), size_t(1));
    tilt.write_ram(0xA010, 0xAA);  // ignored without clear
    CHECK_EQ(tilt.tilt_event_count(), 1u);
    CHECK_EQ(events.size(), size_t(1));

    tilt.set_tilt_acceleration_mg(-1000, 1000);
    for (int i = 0; i < 0x100; ++i) tilt.tick();
    CHECK_EQ(int(tilt.tilt_axis_x()), 0x8160);
    CHECK_EQ(int(tilt.tilt_axis_y()), 0x8240);
    tilt.write_ram(0xA010, 0xAA);
    CHECK_EQ(int(tilt.read_ram(0xA020)), 0x40);
    CHECK_EQ(int(tilt.read_ram(0xA030)), 0x82);
    CHECK_EQ(tilt.tilt_event_count(), 1u);
    tilt.write_ram(0xA000, 0x55);
    tilt.write_ram(0xA010, 0xAA);
    CHECK_EQ(int(tilt.read_ram(0xA020)), 0x60);
    CHECK_EQ(int(tilt.read_ram(0xA030)), 0x81);
    CHECK_EQ(int(tilt.read_ram(0xA040)), 0x40);
    CHECK_EQ(int(tilt.read_ram(0xA050)), 0x82);
    CHECK_EQ(tilt.tilt_event_count(), 2u);
    CHECK_EQ(events.size(), size_t(2));
    if (events.size() == 2) {
        CHECK_EQ(events[0].first, 0x8240);
        CHECK_EQ(events[0].second, 0x8160);
        CHECK_EQ(events[1].first, 0x8160);
        CHECK_EQ(events[1].second, 0x8240);
    }

    // End-to-end ROM: first latch at +1g/-1g, then Start releases the ignored
    // relatches and the clear+relatch at -1g/+1g.
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    std::vector<std::pair<int, int>> rom_events;
    gb.cartridge().set_tilt_callback([&rom_events](uint16_t x, uint16_t y) {
        rom_events.emplace_back(int(x), int(y));
    });
    gb.cartridge().set_tilt_rate_q16(0x00010000);
    gb.cartridge().set_tilt_acceleration_mg(1000, -1000);
    for (int i = 0; i < 0x80; ++i) gb.cartridge().tick();
    run_until_serial(gb, "TILT23A", 16);
    CHECK_MSG(serial_contains(gb, "TILT23A"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC000)), 0x40);
    CHECK_EQ(int(gb.read(0xC001)), 0x82);
    CHECK_EQ(int(gb.read(0xC002)), 0x60);
    CHECK_EQ(int(gb.read(0xC003)), 0x81);

    gb.cartridge().set_tilt_acceleration_mg(-1000, 1000);
    for (int i = 0; i < 0x100; ++i) gb.cartridge().tick();
    gb.set_buttons(0x80);  // Start releases the second half of the ROM
    run_until_serial(gb, "TILT23OK", 20);
    gb.set_buttons(0);
    CHECK_MSG(serial_contains(gb, "TILT23OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    // C004-C00B: two latches without clear keep the old pair.
    for (int i = 0; i < 2; ++i) {
        const uint16_t base = uint16_t(0xC004 + i * 4);
        CHECK_EQ(int(gb.read(base + 0)), 0x40);
        CHECK_EQ(int(gb.read(base + 1)), 0x82);
        CHECK_EQ(int(gb.read(base + 2)), 0x60);
        CHECK_EQ(int(gb.read(base + 3)), 0x81);
    }
    // C00C-C00F: clear + latch picks up the new pair.
    CHECK_EQ(int(gb.read(0xC00C)), 0x60);
    CHECK_EQ(int(gb.read(0xC00D)), 0x81);
    CHECK_EQ(int(gb.read(0xC00E)), 0x40);
    CHECK_EQ(int(gb.read(0xC00F)), 0x82);
    CHECK_EQ(gb.cartridge().tilt_event_count(), 2u);
    CHECK_EQ(rom_events.size(), size_t(2));
    if (rom_events.size() == 2) {
        CHECK_EQ(rom_events[0].first, 0x8240);
        CHECK_EQ(rom_events[0].second, 0x8160);
        CHECK_EQ(rom_events[1].first, 0x8160);
        CHECK_EQ(rom_events[1].second, 0x8240);
    }
}

// ---------------------------------------------------------------------------
// 3. HuC3 IR mode E
// ---------------------------------------------------------------------------

GB_TEST(round23_huc3_ir_collection) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/huc3_ir_round23_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (huc3_ir_round23_test.gb missing)");
    if (rom.empty()) return;

    std::string error;
    Cartridge cart;
    CHECK_MSG(cart.load(rom, &error), error);
    auto mode = [&cart](uint8_t v) { cart.write_control(0x0000, v); };
    auto mailbox = [&](uint8_t v) {
        mode(0x0B);
        cart.write_ram(0xA000, v);
    };
    auto execute = [&]() {
        mode(0x0D);
        cart.write_ram(0xA000, 0xFE);
    };

    // Default command 0 / result 0: bit 7 high, bits 2-6 zero, bit 1 zero.
    mode(0x0E);
    for (int i = 0; i < 32000; ++i) cart.tick();
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x80);
    cart.set_huc3_ir_light(true);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x81);
    CHECK_EQ(int(cart.read_ram(0xA000) & 0x02), 0);
    cart.set_huc3_ir_light(false);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x80);

    // Command 0x62 status: mode C = 0x80 | (6<<4) | 1 = 0xE1; mode E drops
    // result bits 0-1, so dark = 0xE0 and light = 0xE1.
    mailbox(0x62);
    execute();
    mode(0x0C);
    const int mode_c = int(cart.read_ram(0xA000));
    CHECK_EQ(mode_c, 0xE1);
    mode(0x0E);
    for (int i = 0; i < 32000; ++i) cart.tick();
    const int dark = int(cart.read_ram(0xA000));
    CHECK_EQ(dark, 0xE0);
    CHECK_EQ(dark & 0x7C, mode_c & 0x7C);
    CHECK_EQ(dark & 0x02, 0);
    cart.set_huc3_ir_light(true);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xE1);
    CHECK_EQ(int(cart.read_ram(0xA000)) & 0x7C, mode_c & 0x7C);
    cart.set_huc3_ir_light(false);

    // Result bits 2-3 are shared, result bits 0-1 are not: write register 0 =
    // 0x0F and read it back (command 1). Mode C = 0x9F, mode E dark = 0x9C.
    mailbox(0x3F);  // command 3: write register, arg 0xF, index increments 0->1
    execute();
    mailbox(0x40);  // command 4: index low nibble = 0
    execute();
    mailbox(0x10);  // command 1: read register, index increments
    execute();
    mode(0x0C);
    const int mode_c_f = int(cart.read_ram(0xA000));
    CHECK_EQ(mode_c_f, 0x9F);
    mode(0x0E);
    for (int i = 0; i < 32000; ++i) cart.tick();
    const int mode_e_f = int(cart.read_ram(0xA000));
    CHECK_EQ(mode_e_f, 0x9C);
    CHECK_EQ(mode_e_f & 0x7C, mode_c_f & 0x7C);
    CHECK_EQ(mode_e_f & 0x02, 0);
    cart.set_huc3_ir_light(true);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x9D);
    CHECK_EQ(int(cart.read_ram(0xA000)) & 0x7C, mode_c_f & 0x7C);

    // Coupled carts: the peer's LED sets bit 0 but does not touch bits 2-6;
    // own LED remains invisible.
    Cartridge a, b;
    CHECK_MSG(a.load(rom, &error), error);
    CHECK_MSG(b.load(rom, &error), error);
    a.set_huc3_ir_peer(&b);
    b.set_huc3_ir_peer(&a);
    a.write_control(0x0000, 0x0E);
    b.write_control(0x0000, 0x0E);
    for (int i = 0; i < 32000; ++i) { a.tick(); b.tick(); }
    a.write_ram(0xA000, 0x01);  // A LED on
    a.tick();
    b.tick();
    CHECK(a.huc3_ir_led());
    CHECK(b.huc3_ir_light());
    CHECK(!a.huc3_ir_light());
    CHECK_EQ(int(b.read_ram(0xA000)), 0x81);
    CHECK_EQ(int(a.read_ram(0xA000)), 0x80);
    CHECK_EQ(b.huc3_ir_event_count(), 1u);
    b.write_ram(0xA000, 0x01);  // B LED on
    a.tick();
    b.tick();
    CHECK(a.huc3_ir_light());
    CHECK_EQ(int(a.read_ram(0xA000)), 0x81);
    b.write_ram(0xA000, 0x00);  // B LED off
    a.tick();
    b.tick();
    CHECK(!a.huc3_ir_light());
    CHECK_EQ(int(a.read_ram(0xA000)), 0x80);
    CHECK_EQ(a.huc3_ir_event_count(), 2u);
    a.set_huc3_ir_peer(nullptr);
    b.set_huc3_ir_peer(nullptr);

    // Two coupled cores run the ROM handshake in lockstep.
    GameBoy master, slave;
    CHECK_MSG(master.load_rom(rom, &error), error);
    CHECK_MSG(slave.load_rom(rom, &error), error);
    CHECK(master.connect_huc3_ir(slave));
    master.set_buttons(0x80);  // Start selects the master role
    uint64_t master_cycles = 0;
    uint64_t slave_cycles = 0;
    int guard = 0;
    while (guard++ < 2000000) {
        if (serial_contains(master, "HUC23OK") && serial_contains(slave, "HUC23OK")) break;
        if (master_cycles <= slave_cycles) master_cycles += uint64_t(master.step_instruction());
        else slave_cycles += uint64_t(slave.step_instruction());
    }
    CHECK_MSG(serial_contains(master, "HUC23OK"), serial_string(master));
    CHECK_MSG(serial_contains(slave, "HUC23OK"), serial_string(slave));
    CHECK_EQ(int(master.read(0xC010)), 0x5A);
    CHECK_EQ(int(slave.read(0xC010)), 0x5A);
    CHECK_EQ(int(master.read(0xA000)), 0xE0);
    CHECK_EQ(int(slave.read(0xA000)), 0xE0);
    CHECK_EQ(master.cartridge().huc3_ir_event_count(), 2u);
    CHECK_EQ(slave.cartridge().huc3_ir_event_count(), 2u);
    CHECK(!master.cartridge().huc3_ir_led());
    CHECK(!slave.cartridge().huc3_ir_led());
    CHECK(!master.cartridge().huc3_ir_light());
    CHECK(!slave.cartridge().huc3_ir_light());
    master.disconnect_huc3_ir();
}

// ---------------------------------------------------------------------------
// 4. SGB OBJ_OAM / OBJ_TRN prototype behaviour
// ---------------------------------------------------------------------------

GB_TEST(round23_sgb_obj_collection) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/sgb_obj_round23_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (sgb_obj_round23_test.gb missing)");
    if (rom.empty()) return;

    // Direct packet test: OBJ_TRN keeps only control bits 0-1, ignores palette
    // ids unless bit 1 (change colours) is set, and wraps ids at 511.
    Sgb sgb;
    sgb.reset();
    sgb.enable_without_boot();
    sgb_send_command(sgb, 0x18, {0xFF, 0x11, 0x01, 0x22, 0x02, 0x33, 0x03, 0x44, 0x04});
    CHECK(sgb.obj_trn_enabled());
    CHECK(sgb.obj_trn_change_colors());
    CHECK_EQ(int(sgb.obj_trn_palette_id(0)), 0x111);
    CHECK_EQ(int(sgb.obj_trn_palette_id(1)), 0x022);
    CHECK_EQ(int(sgb.obj_trn_palette_id(2)), 0x133);
    CHECK_EQ(int(sgb.obj_trn_palette_id(3)), 0x044);
    sgb_send_command(sgb, 0x18, {0x01, 0x01, 0x00, 0x02, 0x00, 0x03, 0x00, 0x04, 0x00});
    CHECK(sgb.obj_trn_enabled());
    CHECK(!sgb.obj_trn_change_colors());
    CHECK_EQ(int(sgb.obj_trn_palette_id(0)), 0x111);
    CHECK_EQ(int(sgb.obj_trn_palette_id(3)), 0x044);
    sgb_send_command(sgb, 0x18, {0x00});
    CHECK(!sgb.obj_trn_enabled());
    CHECK(!sgb.obj_trn_change_colors());

    // PAL_TRN copies all 512 system palettes from VRAM 0x8000-0x8FFF.
    std::vector<uint8_t> pal_vram(4096, 0);
    for (size_t i = 0; i < pal_vram.size(); ++i) pal_vram[i] = uint8_t(i & 0xFF);
    sgb.set_vram_source(pal_vram.data());
    sgb_send_command(sgb, 0x0B, {0});
    CHECK_EQ(sgb.palette_transfer_count(), 1u);
    CHECK_EQ(int(sgb.system_palette_color(0, 1)), int(sys_color_from_pattern(0, 1)));

    // OAM snapshot from VRAM 0x8F90-0x8FF5: 9-bit X, Y without +1, size and
    // valid flag; disabling OBJ_TRN invalidates the snapshot on the next latch.
    std::vector<uint8_t> vram(4096, 0);
    vram[0xFA0] = 0x34;
    vram[0xFA1] = 0x30;
    vram[0xFA2] = 0x02;
    vram[0xFA3] = 0xFE;
    vram[0xFF1] = 0x03;  // object 4: X MSB bit 0, 16x16 bit 1
    sgb.set_vram_source(vram.data());
    sgb_send_command(sgb, 0x18, {0x01});
    CHECK(sgb.obj_trn_enabled());
    CHECK(!sgb.obj_oam_valid());
    sgb.latch_obj_oam();
    CHECK(sgb.obj_oam_valid());
    CHECK_EQ(sgb.obj_oam_x(4), 0x134);
    CHECK_EQ(sgb.obj_oam_y(4), 0x30);
    CHECK(sgb.obj_oam_large(4));
    sgb_send_command(sgb, 0x18, {0x00});
    CHECK(!sgb.obj_oam_valid());

    // End-to-end ROM: PAL_TRN source pattern, OBJ CHR halves, OAM and OBJ_TRN.
    GameBoy gb;
    CHECK(gb.set_sgb(true));
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    int guard = 0;
    while (guard++ < 24 && !serial_contains(gb, "SGB23OK")) gb.run_frame();
    CHECK_MSG(serial_contains(gb, "SGB23OK"), serial_string(gb));
    gb.run_frame();
    gb.run_frame();
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_EQ(gb.sgb().palette_transfer_count(), 1u);
    CHECK_EQ(gb.sgb().chr_transfer_count(), 2u);
    CHECK_EQ(int(gb.sgb().chr_transfer_mask()), 0);
    CHECK_EQ(int(gb.sgb().obj_chr_transfer_mask()), 3);
    CHECK_EQ(int(gb.sgb().obj_chr_data_byte(0, 0x0000)), 0x80);
    CHECK_EQ(int(gb.sgb().obj_chr_data_byte(0, 0x0010)), 0x80);
    CHECK_EQ(int(gb.sgb().obj_chr_data_byte(0, 0x0040)), 0x80);
    CHECK_EQ(int(gb.sgb().obj_chr_data_byte(1, 0x0000)), 0x80);
    CHECK_EQ(int(gb.sgb().obj_chr_data_byte(1, 0x0010)), 0x80);
    CHECK(gb.sgb().obj_trn_enabled());
    CHECK(gb.sgb().obj_trn_change_colors());
    CHECK_EQ(int(gb.sgb().obj_trn_palette_id(0)), 511);
    CHECK_EQ(int(gb.sgb().obj_trn_palette_id(1)), 10);
    CHECK_EQ(int(gb.sgb().obj_trn_palette_id(2)), 510);
    CHECK_EQ(int(gb.sgb().obj_trn_palette_id(3)), 2);
    CHECK(gb.sgb().obj_oam_valid());
    CHECK_EQ(gb.sgb().obj_oam_x(0), 20);
    CHECK_EQ(gb.sgb().obj_oam_y(0), 30);
    CHECK_EQ(gb.sgb().obj_oam_tile(0), 0);
    CHECK_EQ(gb.sgb().obj_oam_attr(0), 0x38);
    CHECK(!gb.sgb().obj_oam_large(0));
    CHECK_EQ(gb.sgb().obj_oam_x(1), 60);
    CHECK_EQ(gb.sgb().obj_oam_y(1), 50);
    CHECK_EQ(gb.sgb().obj_oam_tile(1), 2);
    CHECK_EQ(gb.sgb().obj_oam_attr(1), 0xFE);
    CHECK(gb.sgb().obj_oam_large(1));

    // 16-colour OBJ palettes: 4 system palettes each, wrap at 511.
    CHECK_EQ(int(gb.sgb().obj_palette_color(0, 5)), int(sys_color_from_pattern(0, 1)));
    CHECK_EQ(int(gb.sgb().obj_palette_color(0, 15)), int(sys_color_from_pattern(2, 3)));
    CHECK_EQ(int(gb.sgb().obj_palette_color(1, 4)), int(sys_color_from_pattern(11, 0)));
    CHECK_EQ(int(gb.sgb().obj_palette_color(2, 0)), int(sys_color_from_pattern(510, 0)));
    const uint32_t obj0_argb =
        Sgb::sgb_color_to_argb(uint16_t(sys_color_from_pattern(0, 1)));
    const uint32_t obj1_argb =
        Sgb::sgb_color_to_argb(uint16_t(sys_color_from_pattern(2, 1)));
    CHECK_EQ(gb.sgb().obj_pixel(20, 30), obj0_argb);
    CHECK_EQ(gb.sgb().obj_pixel(21, 30), 0u);
    CHECK_EQ(gb.sgb().obj_pixel(60, 50), 0u);  // flipped tile is transparent there
    CHECK_EQ(gb.sgb().obj_pixel(75, 65), obj1_argb);
    CHECK_EQ(gb.sgb().obj_pixel(25, 35), 0u);

    const uint8_t* shades = gb.ppu().sgb_shades();
    auto bg_expected = [&](int x, int y) {
        const uint8_t attr = gb.sgb().attribute_pixel(x, y);
        const uint8_t shade = uint8_t(shades[y * 160 + x] & 3);
        return Sgb::sgb_color_to_argb(gb.sgb().palette_color(attr, shade));
    };
    CHECK_EQ(gb.framebuffer()[30 * 160 + 20], obj0_argb);
    CHECK_EQ(gb.framebuffer()[65 * 160 + 75], obj1_argb);
    CHECK_EQ(gb.framebuffer()[50 * 160 + 60], bg_expected(60, 50));
    CHECK_EQ(gb.framebuffer()[100 * 160 + 100], bg_expected(100, 100));
    std::vector<uint32_t> composed(160 * 144, 0);
    gb.sgb().compose_frame_with_objects(shades, composed.data());
    CHECK_EQ(composed[30 * 160 + 20], obj0_argb);
    CHECK_EQ(composed[65 * 160 + 75], obj1_argb);
    CHECK_EQ(composed[50 * 160 + 60], bg_expected(60, 50));

    // The OAM snapshot is re-read from VRAM every frame.
    gb.write(0x8F90, 21);
    gb.run_frame();
    gb.run_frame();
    CHECK_EQ(gb.sgb().obj_oam_x(0), 21);
}

// ---------------------------------------------------------------------------
// 5. GB23 save-state, legacy GB22/v5 compatibility
// ---------------------------------------------------------------------------

GB_TEST(round23_save_state_gb23_and_legacy) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/sgb_obj_round23_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (sgb_obj_round23_test.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    CHECK(gb.set_sgb(true));
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    run_until_serial(gb, "SGB23OK", 24);
    CHECK_MSG(serial_contains(gb, "SGB23OK"), serial_string(gb));
    gb.run_frame();
    gb.run_frame();
    CHECK(gb.sgb().obj_oam_valid());
    gb.set_infrared_delay(0x1234);
    const std::vector<uint8_t> blob = gb.save_state();

    size_t start = 0;
    uint32_t len = 0;
    bool is23 = false;
    CHECK(find_extension(blob, start, len, is23));
    CHECK(is23);
    CHECK_EQ(len, 27139u);
    CHECK(std::memcmp(blob.data() + start, "GB27", 4) == 0);
    CHECK_EQ(int(blob[start + 4]), 12);
    const size_t p = start + 12;
    CHECK_EQ(int(blob[p + 8247]), 0x34);  // ir_delay_ little-endian 0x1234
    CHECK_EQ(int(blob[p + 8248]), 0x12);
    const size_t oam = p + 8249;
    CHECK_EQ(int(blob[oam + 0]), 20);
    CHECK_EQ(int(blob[oam + 1]), 30);
    CHECK_EQ(int(blob[oam + 2]), 0);
    CHECK_EQ(int(blob[oam + 3]), 0x38);
    CHECK_EQ(int(blob[oam + 4]), 60);
    CHECK_EQ(int(blob[oam + 5]), 50);
    CHECK_EQ(int(blob[oam + 6]), 2);
    CHECK_EQ(int(blob[oam + 7]), 0xFE);
    CHECK_EQ(int(blob[oam + 96]), 0x08);
    CHECK_EQ(int(blob[oam + 96 + 6]), 1);

    // GB23 roundtrip restores OAM, palettes and ir_delay_ byte-identically.
    GameBoy copy;
    CHECK(copy.set_sgb(true));
    CHECK_MSG(copy.load_rom(rom, &error), error);
    copy.set_infrared_delay(7);
    CHECK_MSG(copy.load_state(blob, &error), error);
    CHECK_EQ(copy.infrared_delay(), 0x1234);
    CHECK(copy.save_state() == blob);
    CHECK(copy.sgb().obj_oam_valid());
    CHECK_EQ(copy.sgb().obj_oam_x(0), 20);
    CHECK_EQ(copy.sgb().obj_oam_x(1), 60);
    CHECK(copy.sgb().obj_oam_large(1));
    CHECK_EQ(copy.sgb().obj_pixel(20, 30),
             Sgb::sgb_color_to_argb(uint16_t(sys_color_from_pattern(0, 1))));
    CHECK_EQ(copy.sgb().obj_pixel(75, 65),
             Sgb::sgb_color_to_argb(uint16_t(sys_color_from_pattern(2, 1))));
    CHECK_EQ(int(copy.sgb().obj_trn_palette_id(0)), 511);
    CHECK_EQ(int(copy.sgb().obj_trn_palette_id(2)), 510);

    // GB22 legacy: old payload fields survive, new OAM is reset, ir_delay_ is
    // left at the host configuration (it was never part of GB22).
    const std::vector<uint8_t> legacy22 = make_gb22_state(blob);
    CHECK(!legacy22.empty());
    GameBoy old22;
    CHECK(old22.set_sgb(true));
    CHECK_MSG(old22.load_rom(rom, &error), error);
    run_until_serial(old22, "SGB23OK", 24);
    old22.run_frame();
    old22.run_frame();
    CHECK(old22.sgb().obj_oam_valid());
    old22.set_infrared_delay(7);
    CHECK_MSG(old22.load_state(legacy22, &error), error);
    CHECK_EQ(old22.infrared_delay(), 7);
    CHECK(!old22.sgb().obj_oam_valid());
    CHECK_EQ(old22.sgb().obj_oam_x(0), 0);
    CHECK_EQ(old22.sgb().obj_pixel(20, 30), 0u);
    CHECK(old22.sgb().obj_trn_enabled());
    CHECK(old22.sgb().obj_trn_change_colors());
    CHECK_EQ(int(old22.sgb().obj_trn_palette_id(0)), 511);
    CHECK_EQ(int(old22.sgb().obj_trn_palette_id(1)), 10);
    CHECK_EQ(int(old22.sgb().obj_trn_palette_id(2)), 510);
    CHECK_EQ(int(old22.sgb().obj_trn_palette_id(3)), 2);
    CHECK_EQ(int(old22.sgb().obj_chr_transfer_mask()), 3);
    CHECK_EQ(int(old22.sgb().obj_chr_data_byte(0, 0)), 0x80);
    CHECK_EQ(int(old22.sgb().system_palette_color(0, 1)), int(sys_color_from_pattern(0, 1)));

    // Pre-round-22 v5 state (no extension block): base v5 fields stay, all
    // round-22/23 extension-only fields are cleared.
    std::vector<uint8_t> v5 = legacy22;
    CHECK(strip_extension(v5));
    GameBoy old5;
    CHECK(old5.set_sgb(true));
    CHECK_MSG(old5.load_rom(rom, &error), error);
    run_until_serial(old5, "SGB23OK", 24);
    old5.run_frame();
    old5.run_frame();
    CHECK(old5.sgb().obj_oam_valid());
    CHECK_EQ(int(old5.sgb().obj_chr_transfer_mask()), 3);
    old5.set_infrared_delay(55);
    CHECK_MSG(old5.load_state(v5, &error), error);
    CHECK_EQ(old5.infrared_delay(), 55);
    CHECK(!old5.sgb().obj_oam_valid());
    CHECK_EQ(old5.sgb().obj_pixel(20, 30), 0u);
    CHECK_EQ(int(old5.sgb().obj_chr_transfer_mask()), 0);
    CHECK_EQ(int(old5.sgb().obj_chr_data_byte(0, 0)), 0);
    CHECK_EQ(int(old5.sgb().obj_chr_data_byte(1, 0)), 0);
    CHECK(old5.sgb().obj_trn_enabled());
    CHECK(old5.sgb().obj_trn_change_colors());
    CHECK_EQ(int(old5.sgb().obj_trn_palette_id(0)), 511);
    CHECK_EQ(int(old5.sgb().system_palette_color(0, 1)), int(sys_color_from_pattern(0, 1)));
    const std::vector<uint8_t> resaved5 = old5.save_state();
    bool resaved23 = false;
    CHECK(find_extension(resaved5, start, len, resaved23));
    CHECK(resaved23);
    CHECK_EQ(resaved5[start + 12 + 8249 + 96 + 6], 0);

    // Old v5 load clears the round-22 cartridge state as well.
    const std::vector<uint8_t> tilt_rom = read_file(rom_dir() + "/tilt_round23_test.gb");
    CHECK_MSG(!tilt_rom.empty(), "run `make roms` first (tilt_round23_test.gb missing)");
    if (!tilt_rom.empty()) {
        GameBoy tilt_gb;
        CHECK_MSG(tilt_gb.load_rom(tilt_rom, &error), error);
        run_until_serial(tilt_gb, "TILT23A", 16);
        tilt_gb.cartridge().set_tilt_target(0x123, -0x45);
        for (int i = 0; i < 10; ++i) tilt_gb.cartridge().tick();
        CHECK(tilt_gb.cartridge().tilt_model_active());
        std::vector<uint8_t> tilt_blob = tilt_gb.save_state();
        std::vector<uint8_t> tilt_v5 = tilt_blob;
        CHECK(strip_extension(tilt_v5));
        GameBoy tilt_old;
        CHECK_MSG(tilt_old.load_rom(tilt_rom, &error), error);
        run_until_serial(tilt_old, "TILT23A", 16);
        tilt_old.set_infrared_delay(77);
        tilt_old.cartridge().set_tilt_target(999, 999);
        for (int i = 0; i < 10; ++i) tilt_old.cartridge().tick();
        CHECK(tilt_old.cartridge().tilt_model_active());
        CHECK_MSG(tilt_old.load_state(tilt_v5, &error), error);
        CHECK_EQ(tilt_old.infrared_delay(), 77);
        CHECK(!tilt_old.cartridge().tilt_model_active());
        CHECK_EQ(tilt_old.cartridge().tilt_target_x(), 0);
        CHECK_EQ(tilt_old.cartridge().tilt_target_y(), 0);
        CHECK_EQ(tilt_old.cartridge().tilt_offset_x(), 0);
        CHECK_EQ(tilt_old.cartridge().tilt_offset_y(), 0);
        CHECK_EQ(tilt_old.cartridge().tilt_event_count(), 0u);
        CHECK_EQ(int(tilt_old.cartridge().tilt_neutral_x()), 0x81D0);
    }

    // Unknown extension tag is rejected as corrupt, not silently ignored.
    std::vector<uint8_t> bad = blob;
    std::memcpy(bad.data() + start, "GBXX", 4);
    refresh_checksum(bad);
    GameBoy bad_gb;
    CHECK(bad_gb.set_sgb(true));
    CHECK_MSG(bad_gb.load_rom(rom, &error), error);
    error.clear();
    CHECK(!bad_gb.load_state(bad, &error));
    CHECK(error.find("corrupt save-state") != std::string::npos);
}

// ---------------------------------------------------------------------------
// 6. C API additions
// ---------------------------------------------------------------------------

GB_TEST(round23_c_api_extensions) {
    const std::vector<uint8_t> cam_rom = read_file(rom_dir() + "/camera_grid_round23_test.gb");
    const std::vector<uint8_t> tilt_rom = read_file(rom_dir() + "/tilt_round23_test.gb");
    const std::vector<uint8_t> sgb_rom = read_file(rom_dir() + "/sgb_obj_round23_test.gb");
    CHECK_MSG(!cam_rom.empty() && !tilt_rom.empty() && !sgb_rom.empty(),
              "run `make roms` first (round-23 ROMs missing)");
    if (cam_rom.empty() || tilt_rom.empty() || sgb_rom.empty()) return;

    // Camera raw callback through the C API.
    {
        GbCore* core = gb_create();
        CHECK_EQ(gb_load_rom(core, cam_rom.data(), cam_rom.size()), 1);
        RawCameraCtx ctx;
        gb_set_camera_raw_callback(core, &ctx, raw_camera_cb);
        int guard = 0;
        while (guard++ < 24 && gb_bus_read(core, 0xC010) != 0x5A) gb_run_frame_raw(core);
        CHECK_EQ(int(gb_bus_read(core, 0xC010)), 0x5A);
        CHECK(ctx.calls >= 1);
        CHECK_EQ(gb_camera_matrix_configured(core), 1);
        int thresholds[16][3];
        for (int cell = 0; cell < 16; ++cell) {
            thresholds[cell][0] = 0x20 + cell * 4;
            thresholds[cell][1] = 0x60 + cell * 2;
            thresholds[cell][2] = 0xA0 + cell;
        }
        std::vector<uint8_t> raw(128 * 112, 0);
        for (int y = 0; y < 112; ++y) {
            for (int x = 0; x < 128; ++x) {
                raw[size_t(y * 128 + x)] = uint8_t((x * 5 + y * 11) & 0xFF);
            }
        }
        const std::vector<uint8_t> expected = expected_camera_tiles(raw, thresholds);
        int mismatches = 0;
        for (size_t i = 0; i < expected.size(); ++i) {
            if (gb_bus_read(core, uint16_t(0xA100 + i)) != expected[i]) ++mismatches;
        }
        CHECK_EQ(mismatches, 0);
        gb_set_camera_raw_callback(core, nullptr, nullptr);
        gb_destroy(core);
    }

    // Tilt acceleration in milli-g through the C API.
    {
        GbCore* core = gb_create();
        CHECK_EQ(gb_load_rom(core, tilt_rom.data(), tilt_rom.size()), 1);
        gb_set_tilt_rate_q16(core, 0x00010000);
        gb_set_tilt_acceleration_mg(core, 1000, -1000);
        gb_run_frame_raw(core);
        CHECK_EQ(gb_tilt_offset_x(core), 0x70);
        CHECK_EQ(gb_tilt_offset_y(core), -0x70);
        CHECK_EQ(gb_tilt_axis_x(core), 0x8240);
        CHECK_EQ(gb_tilt_axis_y(core), 0x8160);
        gb_destroy(core);
    }

    // SGB OBJ OAM, palette and pixel access through the C API.
    {
        GbCore* core = gb_create();
        CHECK_EQ(gb_set_sgb(core, 1), 1);
        CHECK_EQ(gb_load_rom(core, sgb_rom.data(), sgb_rom.size()), 1);
        int guard = 0;
        while (guard++ < 24 && gb_bus_read(core, 0xC010) != 0x5A) gb_run_frame_raw(core);
        gb_run_frame_raw(core);
        gb_run_frame_raw(core);
        CHECK_EQ(int(gb_bus_read(core, 0xC010)), 0x5A);
        CHECK_EQ(gb_sgb_obj_oam_valid(core), 1);
        CHECK_EQ(gb_sgb_obj_oam_x(core, 0), 20);
        CHECK_EQ(gb_sgb_obj_oam_y(core, 0), 30);
        CHECK_EQ(gb_sgb_obj_oam_tile(core, 1), 2);
        CHECK_EQ(gb_sgb_obj_oam_attr(core, 1), 0xFE);
        CHECK_EQ(gb_sgb_obj_oam_large(core, 1), 1);
        const int pal = gb_sgb_obj_palette(core, 0, 5);
        CHECK_EQ(pal, int(sys_color_from_pattern(0, 1)));
        CHECK_EQ(gb_sgb_obj_pixel(core, 20, 30),
                 Sgb::sgb_color_to_argb(uint16_t(sys_color_from_pattern(0, 1))));
        CHECK_EQ(gb_sgb_obj_pixel(core, 75, 65),
                 Sgb::sgb_color_to_argb(uint16_t(sys_color_from_pattern(2, 1))));
        gb_destroy(core);
    }
}
