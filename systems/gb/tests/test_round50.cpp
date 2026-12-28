// Round 50: MBC6 flash busy/status/toggle-bit timing, Pocket Camera dark
// current/noise with a deterministic per-frame seed, MBC3 RTC hardening and
// save-state completeness (GB27 v12 = v11 + MBC6 toggle + camera frame).
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/cartridge.hpp"
#include "polycore/gb/gameboy.hpp"
#include "test_framework.hpp"

using namespace polycore::gb;

namespace {

std::vector<uint8_t> make_rom(size_t size, uint8_t cart_type, uint8_t rom_code,
                              uint8_t ram_code, const std::string& title) {
    std::vector<uint8_t> rom(size, 0xFF);
    if (size >= 0x150) {
        rom[0x100] = 0x00;
        rom[0x101] = 0xC3;
        rom[0x102] = 0x50;
        rom[0x103] = 0x01;
        for (size_t i = 0; i < title.size() && i < 15; ++i) {
            rom[0x134 + i] = static_cast<uint8_t>(title[i]);
        }
        rom[0x147] = cart_type;
        rom[0x148] = rom_code;
        rom[0x149] = ram_code;
        uint8_t sum = 0;
        for (uint16_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
        rom[0x14D] = sum;
    }
    return rom;
}

std::vector<uint8_t> mbc6_rom() {
    return make_rom(1u << 20, 0x20, 0x05, 0x03, "MBC6 R50");
}

std::vector<uint8_t> mbc3_rtc_rom() {
    return make_rom(32768, 0x10, 0x00, 0x02, "RTC50");
}

std::vector<uint8_t> camera_rom() {
    return make_rom(32768, 0xFC, 0x00, 0x04, "CAM50");
}

void mbc6_setup_flash(Cartridge& c, uint8_t bank_a, uint8_t bank_b) {
    c.write_control(0x0C00, 0x01);  // flash enabled
    c.write_control(0x2800, 0x08);  // window A = flash
    c.write_control(0x3800, 0x08);  // window B = flash
    c.write_control(0x2000, bank_a);
    c.write_control(0x3000, bank_b);
}

void mbc6_unlock(Cartridge& c, uint8_t value) {
    auto sel = [&](uint8_t bank) { c.write_control(0x2000, bank); };
    sel(0x02); c.write_control(0x5555, 0xAA);
    sel(0x01); c.write_control(0x4AAA, 0x55);
    sel(0x02); c.write_control(0x5555, value);
}

void mbc6_erase_command(Cartridge& c, uint8_t command, uint16_t addr, uint8_t bank) {
    auto sel = [&](uint8_t b) { c.write_control(0x2000, b); };
    sel(0x02); c.write_control(0x5555, 0xAA);
    sel(0x01); c.write_control(0x4AAA, 0x55);
    sel(0x02); c.write_control(0x5555, 0x80);
    sel(0x02); c.write_control(0x5555, 0xAA);
    sel(0x01); c.write_control(0x4AAA, 0x55);
    sel(bank); c.write_control(addr, command);
}

// Programs one 128-byte page in window A; the extra write after the 128 bytes
// commits the page (the extra byte itself is not part of the page mask).
void mbc6_program(Cartridge& c, uint8_t value, uint8_t bank) {
    mbc6_unlock(c, 0xA0);
    c.write_control(0x2000, bank);
    for (int i = 0; i < 128; ++i) c.write_control(uint16_t(0x4000 + i), value);
    c.write_control(0x407F, 0x00);
}

uint32_t fnv1a32(const uint8_t* data, size_t n) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < n; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
}

void reseal(std::vector<uint8_t>& blob) {
    if (blob.size() < 4) return;
    const uint32_t sum = fnv1a32(blob.data(), blob.size() - 4);
    for (int i = 0; i < 4; ++i) {
        blob[blob.size() - 4 + size_t(i)] = uint8_t((sum >> (i * 8)) & 0xFF);
    }
}

bool find_gb27(const std::vector<uint8_t>& blob, size_t& start, uint32_t& len,
               uint32_t& ver) {
    if (blob.size() < 40) return false;
    const size_t end = blob.size() - 12;
    for (size_t i = end - 12;; --i) {
        if (std::memcmp(blob.data() + i, "GB27", 4) == 0) {
            uint32_t v = 0, l = 0;
            std::memcpy(&v, blob.data() + i + 4, 4);
            std::memcpy(&l, blob.data() + i + 8, 4);
            if (v >= 1 && v <= 12 && i + 12 + size_t(l) == end) {
                start = i;
                len = l;
                ver = v;
                return true;
            }
        }
        if (i <= 16) break;
    }
    return false;
}

void mbc3_select(Cartridge& c, uint8_t reg) { c.write_control(0x4000, reg); }
void mbc3_latch(Cartridge& c) {
    c.write_control(0x6000, 0x00);
    c.write_control(0x6000, 0x01);
}
uint8_t mbc3_read(Cartridge& c, uint8_t reg) {
    mbc3_select(c, reg);
    return c.read_ram(0xA000);
}
void mbc3_write(Cartridge& c, uint8_t reg, uint8_t value) {
    mbc3_select(c, reg);
    c.write_ram(0xA000, value);
}

struct DarkStats {
    double mean = 0.0;
    double stdev = 0.0;
    std::vector<float> volts;
    std::vector<uint8_t> tiles;
};

void write_camera_base_regs(Cartridge& cam, uint16_t exposure) {
    cam.write_control(0x4000, 0x10);  // camera register window
    for (int cell = 0; cell < 16; ++cell) {
        cam.write_ram(uint16_t(0xA006 + cell * 3), 0x80);
        cam.write_ram(uint16_t(0xA007 + cell * 3), 0x90);
        cam.write_ram(uint16_t(0xA008 + cell * 3), 0xA0);
    }
    // reg1 0xE4 = N=1, 2-D edge, gain 4 (20 dB); reg4 0x03 = V=1.5 V,
    // no invert; reg5 0x80 = z=2, offset 0.
    cam.write_ram(0xA001, 0xE4);
    cam.write_ram(0xA002, uint8_t(exposure >> 8));
    cam.write_ram(0xA003, uint8_t(exposure & 0xFF));
    cam.write_ram(0xA004, 0x03);
    cam.write_ram(0xA005, 0x80);
}

void finish_camera_capture(Cartridge& cam, uint16_t exposure) {
    const uint32_t total = 32446u + 16u * exposure;
    for (uint32_t i = 0; i < total; ++i) cam.tick();
}

DarkStats capture_dark(Cartridge& cam, uint16_t exposure) {
    write_camera_base_regs(cam, exposure);
    cam.set_camera_scene_callback([](float* scene) {
        std::fill(scene, scene + 128 * 112, 0.0f);
    });
    cam.write_ram(0xA000, 0x03);
    finish_camera_capture(cam, exposure);
    DarkStats out;
    out.volts.resize(128 * 112);
    double sum = 0.0;
    for (int y = 0; y < 112; ++y) {
        for (int x = 0; x < 128; ++x) {
            const float v = cam.camera_last_voltage(x, y);
            out.volts[size_t(y * 128 + x)] = v;
            sum += v;
        }
    }
    out.mean = sum / double(128 * 112);
    double var = 0.0;
    for (float v : out.volts) {
        const double d = double(v) - out.mean;
        var += d * d;
    }
    out.stdev = std::sqrt(var / double(128 * 112));
    out.tiles.resize(Cartridge::kCameraBytes);
    for (size_t i = 0; i < out.tiles.size(); ++i) {
        out.tiles[i] = cam.read_ram(uint16_t(0xA100 + i));
    }
    return out;
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. MBC6 flash: self-timed program/erase, busy status, DQ6/DQ2 toggle and
//    rejected commands while busy.
// ---------------------------------------------------------------------------
GB_TEST(round50_mbc6_flash_busy_status_toggle_step_by_step) {
    std::string error;
    const std::vector<uint8_t> rom = mbc6_rom();
    Cartridge c;
    CHECK_MSG(c.load(rom, &error), error);
    mbc6_setup_flash(c, 0x10, 0x10);
    CHECK_EQ(int(c.read(0x4000)), 0xFF);

    // Step 1: start a 128-byte page program. The flash content stays erased
    // until the busy counter reaches zero.
    mbc6_program(c, 0x55, 0x10);
    CHECK(c.mbc6_flash_busy());
    CHECK_EQ(c.mbc6_flash_busy_mcycles(), Cartridge::kMbc6PageProgramBusyMCycles);
    CHECK_EQ(int(c.mbc6_flash_pending_op()), 1);
    CHECK_EQ(int(c.mbc6_flash_mode()), Cartridge::kMbc6ModeStatus);
    CHECK_EQ(int(c.mbc6_flash_toggle_phase()), 0);
    CHECK_EQ(int(c.mbc6_flash()[0x20000]), 0xFF);

    // Step 2: status reads while busy. Bit 7 is 0; DQ6 toggles on every
    // status read (first read -> 1, second -> 0); page program has no DQ2.
    const uint8_t s1 = c.read(0x4000);
    CHECK_EQ(int(s1), 0x40);
    CHECK_EQ(int(c.mbc6_flash_toggle_phase()), 1);
    const uint8_t s2 = c.read(0x4000);
    CHECK_EQ(int(s2), 0x00);
    CHECK_EQ(int(c.mbc6_flash_toggle_phase()), 0);
    const uint8_t s3 = c.read(0x4000);
    CHECK_EQ(int(s3), 0x40);
    CHECK_EQ(int(c.mbc6_flash_toggle_phase()), 1);
    CHECK_EQ(int(c.mbc6_flash_busy_mcycles()), Cartridge::kMbc6PageProgramBusyMCycles);

    // Step 3: one tick before completion the operation is still pending and
    // the flash is still erased.
    for (uint32_t i = 0; i < Cartridge::kMbc6PageProgramBusyMCycles - 1; ++i) c.tick();
    CHECK(c.mbc6_flash_busy());
    CHECK_EQ(c.mbc6_flash_busy_mcycles(), 1u);
    CHECK_EQ(int(c.mbc6_flash_pending_op()), 1);
    CHECK_EQ(int(c.mbc6_flash()[0x20000]), 0xFF);

    // Step 4: a command while busy is rejected (including 0xF0), leaves the
    // pending operation and timer unchanged and sets the timeout status bit.
    const uint32_t remaining_before = c.mbc6_flash_busy_mcycles();
    c.write_control(0x2000, 0x11);  // even mapper bank changes still work
    c.write_control(0x4000, 0xF0);  // flash write during busy: rejected
    CHECK(c.mbc6_flash_timeout());
    CHECK(c.mbc6_flash_busy());
    CHECK_EQ(c.mbc6_flash_busy_mcycles(), remaining_before);
    CHECK_EQ(int(c.mbc6_flash_pending_op()), 1);
    CHECK_EQ(int(c.mbc6_flash_mode()), Cartridge::kMbc6ModeStatus);
    CHECK_EQ(int(c.mbc6_flash()[0x20000]), 0xFF);
    c.write_control(0x2000, 0x10);
    const uint8_t busy_timeout = c.read(0x4000);
    CHECK_EQ(int(busy_timeout & 0x10), 0x10);  // timeout visible while busy
    CHECK_EQ(int(busy_timeout & 0x80), 0);

    // Step 5: the last tick completes the operation and applies it.
    c.tick();
    CHECK(!c.mbc6_flash_busy());
    CHECK_EQ(c.mbc6_flash_busy_mcycles(), 0u);
    CHECK_EQ(int(c.mbc6_flash_pending_op()), 0);
    CHECK_EQ(int(c.mbc6_flash()[0x20000]), 0x55);
    CHECK_EQ(int(c.mbc6_flash()[0x2007F]), 0x55);
    CHECK_EQ(int(c.mbc6_flash()[0x20080]), 0xFF);

    // Step 6: ready status has bit 7 set and no toggle bits; reading it does
    // not change the toggle phase.
    const uint8_t phase_after = c.mbc6_flash_toggle_phase();
    for (int i = 0; i < 3; ++i) {
        CHECK_EQ(int(c.read(0x4000)), 0x90);  // ready + timeout
        CHECK_EQ(int(c.mbc6_flash_toggle_phase()), int(phase_after));
    }

    // Step 7: 0xF0 exits status mode and clears the timeout flag; array reads
    // then return the programmed data.
    c.write_control(0x4000, 0xF0);
    CHECK(!c.mbc6_flash_timeout());
    CHECK_EQ(int(c.mbc6_flash_mode()), Cartridge::kMbc6ModeArray);
    CHECK_EQ(int(c.read(0x4000)), 0x55);
    CHECK_EQ(int(c.read(0x407F)), 0x55);
    CHECK_EQ(int(c.read(0x4080)), 0xFF);

    // Step 8: a complete erase unlock sequence during a running operation is
    // ignored as well; it does not replace the pending page program.
    mbc6_program(c, 0xAA, 0x30);  // page at flash offset 0x60000 (sector 3)
    CHECK(c.mbc6_flash_busy());
    mbc6_erase_command(c, 0x30, 0x4000, 0x10);
    CHECK(c.mbc6_flash_busy());
    CHECK(c.mbc6_flash_timeout());
    CHECK_EQ(int(c.mbc6_flash_pending_op()), 1);
    CHECK_EQ(c.mbc6_flash_busy_mcycles(), Cartridge::kMbc6PageProgramBusyMCycles);
    CHECK_EQ(int(c.mbc6_flash_mode()), Cartridge::kMbc6ModeStatus);
    CHECK_EQ(int(c.mbc6_flash()[0x60000]), 0xFF);
    for (uint32_t i = 0; i < Cartridge::kMbc6PageProgramBusyMCycles; ++i) c.tick();
    CHECK(!c.mbc6_flash_busy());
    CHECK_EQ(int(c.mbc6_flash()[0x60000]), 0xAA);
    CHECK_EQ(int(c.mbc6_flash()[0x20000]), 0x55);  // sector 1 not erased
    c.write_control(0x4000, 0xF0);
    CHECK(!c.mbc6_flash_timeout());
    CHECK_EQ(int(c.mbc6_flash_mode()), Cartridge::kMbc6ModeArray);
    c.write_control(0x2000, 0x30);
    CHECK_EQ(int(c.read(0x4000)), 0xAA);

    // Step 9: sector erase (sector 1 at flash offset 0x20000). Both DQ6 and
    // DQ2 toggle while the erase is busy; the erase is deferred until the
    // last tick.
    mbc6_erase_command(c, 0x30, 0x4000, 0x10);
    CHECK(c.mbc6_flash_busy());
    CHECK_EQ(c.mbc6_flash_busy_mcycles(), Cartridge::kMbc6SectorEraseBusyMCycles);
    CHECK_EQ(int(c.mbc6_flash_pending_op()), 2);
    CHECK_EQ(int(c.mbc6_flash_mode()), Cartridge::kMbc6ModeStatus);
    CHECK_EQ(int(c.mbc6_flash_toggle_phase()), 0);
    CHECK_EQ(int(c.read(0x4000)), 0x44);  // DQ6 + DQ2 phase 1
    CHECK_EQ(int(c.mbc6_flash_toggle_phase()), 1);
    CHECK_EQ(int(c.read(0x4000)), 0x00);  // phase 0
    CHECK_EQ(int(c.read(0x4000)), 0x44);  // phase 1 again
    for (uint32_t i = 0; i < Cartridge::kMbc6SectorEraseBusyMCycles - 1; ++i) {
        c.tick();
    }
    CHECK(c.mbc6_flash_busy());
    CHECK_EQ(c.mbc6_flash_busy_mcycles(), 1u);
    CHECK_EQ(int(c.mbc6_flash()[0x20000]), 0x55);
    CHECK_EQ(int(c.mbc6_flash()[0x60000]), 0xAA);
    c.tick();
    CHECK(!c.mbc6_flash_busy());
    CHECK_EQ(int(c.mbc6_flash_pending_op()), 0);
    CHECK_EQ(int(c.mbc6_flash()[0x20000]), 0xFF);
    CHECK_EQ(int(c.mbc6_flash()[0x2007F]), 0xFF);
    CHECK_EQ(int(c.mbc6_flash()[0x60000]), 0xAA);  // other sector kept
    CHECK_EQ(int(c.read(0x4000)), 0x80);  // ready, toggle bits gone
    c.write_control(0x4000, 0xF0);

    // Step 10: chip erase covers all sectors and takes the chip-erase time.
    mbc6_program(c, 0x3C, 0x20);  // page at flash offset 0x40000
    for (uint32_t i = 0; i < Cartridge::kMbc6PageProgramBusyMCycles; ++i) c.tick();
    CHECK(!c.mbc6_flash_busy());
    c.write_control(0x4000, 0xF0);
    CHECK_EQ(int(c.mbc6_flash()[0x40000]), 0x3C);
    mbc6_erase_command(c, 0x10, 0x5555, 0x02);
    CHECK(c.mbc6_flash_busy());
    CHECK_EQ(c.mbc6_flash_busy_mcycles(), Cartridge::kMbc6ChipEraseBusyMCycles);
    CHECK_EQ(int(c.mbc6_flash_pending_op()), 3);
    CHECK_EQ(int(c.mbc6_flash_mode()), Cartridge::kMbc6ModeStatus);
    CHECK_EQ(int(c.read(0x4000)), 0x44);  // DQ6 + DQ2 while chip erase busy
    CHECK_EQ(int(c.read(0x4000)), 0x00);
    for (uint32_t i = 0; i < Cartridge::kMbc6ChipEraseBusyMCycles - 1; ++i) c.tick();
    CHECK(c.mbc6_flash_busy());
    CHECK_EQ(c.mbc6_flash_busy_mcycles(), 1u);
    CHECK_EQ(int(c.mbc6_flash()[0x40000]), 0x3C);
    CHECK_EQ(int(c.mbc6_flash()[0x60000]), 0xAA);
    c.tick();
    CHECK(!c.mbc6_flash_busy());
    CHECK_EQ(int(c.mbc6_flash_pending_op()), 0);
    CHECK_EQ(int(c.mbc6_flash()[0x40000]), 0xFF);
    CHECK_EQ(int(c.mbc6_flash()[0x60000]), 0xFF);
    CHECK_EQ(int(c.read(0x4000)), 0x80);  // ready, no toggle bits
    c.write_control(0x4000, 0xF0);
    c.write_control(0x2000, 0x20);
    CHECK_EQ(int(c.read(0x4000)), 0xFF);
}

// ---------------------------------------------------------------------------
// 2. Pocket Camera dark current/noise model and deterministic frame seed.
// ---------------------------------------------------------------------------
GB_TEST(round50_camera_dark_noise_model) {
    std::string error;
    const std::vector<uint8_t> rom = camera_rom();
    Cartridge cam;
    CHECK_MSG(cam.load(rom, &error), error);
    CHECK_EQ(cam.camera_frame_index(), 0u);
    const uint16_t short_exp = 0x0010;
    const uint16_t long_exp = 0xFFFF;
    const double short_t = double(short_exp) * 16.0 / 1048576.0;
    const double long_t = double(long_exp) * 16.0 / 1048576.0;

    const DarkStats short_dark = capture_dark(cam, short_exp);
    CHECK_EQ(cam.camera_frame_index(), 1u);
    const DarkStats long_dark = capture_dark(cam, long_exp);
    CHECK_EQ(cam.camera_frame_index(), 2u);

    // Expected mean: Vref 1.5 V - 0.028 V - gain 10 * dark level w 0.017 V
    // (2-D edge, alpha 0.5) plus kd * t dark current.
    // The uniform 2-D edge kernel is zero, so the gain-10 dark current term
    // adds 10 * kd * t to the fixed dark level.
    const double base = 1.5 - 0.028 - 10.0 * 0.017;
    const double expected_short_mean = base + 10.0 * 0.011 * short_t;
    const double expected_long_mean = base + 10.0 * 0.011 * long_t;
    CHECK(std::fabs(short_dark.mean - expected_short_mean) < 0.01);
    CHECK(std::fabs(long_dark.mean - expected_long_mean) < 0.01);
    CHECK(long_dark.mean > short_dark.mean + 0.05);  // dark current with exposure

    // Noise sigma = sqrt(read_noise^2 + dark_noise^2 * t); the 2 mV read
    // noise dominates short exposures, the sqrt(t) dark noise grows with t.
    const double sigma_short = std::sqrt(0.002 * 0.002 +
                                         0.006 * 0.006 * short_t);
    const double sigma_long = std::sqrt(0.002 * 0.002 +
                                        0.006 * 0.006 * long_t);
    CHECK(short_dark.stdev > 0.001);
    CHECK(short_dark.stdev < 0.004);
    CHECK(std::fabs(short_dark.stdev - sigma_short) < 0.0008);
    CHECK(long_dark.stdev > short_dark.stdev * 1.3);
    CHECK(long_dark.stdev > 0.004);
    CHECK(long_dark.stdev < 0.010);
    CHECK(std::fabs(long_dark.stdev - sigma_long) < 0.0015);

    // Same seed/frame and registers: two fresh cartridges are bit-identical.
    Cartridge cam_a, cam_b;
    CHECK_MSG(cam_a.load(rom, &error), error);
    CHECK_MSG(cam_b.load(rom, &error), error);
    const DarkStats a = capture_dark(cam_a, long_exp);
    const DarkStats b = capture_dark(cam_b, long_exp);
    CHECK(a.volts == b.volts);
    CHECK(a.tiles == b.tiles);
    CHECK_EQ(cam_a.camera_frame_index(), 1u);
    CHECK_EQ(cam_b.camera_frame_index(), 1u);

    // The next frame uses the incremented frame index -> different noise.
    const DarkStats a_frame2 = capture_dark(cam_a, long_exp);
    CHECK_EQ(cam_a.camera_frame_index(), 2u);
    CHECK(a_frame2.volts != a.volts);
    CHECK(std::fabs(a_frame2.mean - a.mean) < 0.002);  // same dark statistics

    // Explicit frame index controls the seed: frame 0 reproduces frame 0,
    // frame 7 is identical on two independent cartridges.
    cam_a.set_camera_frame_index(0);
    const DarkStats a_reseeded0 = capture_dark(cam_a, long_exp);
    CHECK(a_reseeded0.volts == a.volts);
    CHECK_EQ(cam_a.camera_frame_index(), 1u);
    cam_a.set_camera_frame_index(7);
    cam_b.set_camera_frame_index(7);
    const DarkStats a7 = capture_dark(cam_a, long_exp);
    const DarkStats b7 = capture_dark(cam_b, long_exp);
    CHECK(a7.volts == b7.volts);
    CHECK(a7.volts != a.volts);
    CHECK_EQ(cam_a.camera_frame_index(), 8u);
}

// ---------------------------------------------------------------------------
// 3. MBC3 RTC: halt bit, carries S->M->H->day, day 511 overflow, read/write
//    all five registers, latch shadow and save-state resume/halt behaviour.
// ---------------------------------------------------------------------------
GB_TEST(round50_mbc3_rtc_hardening) {
    std::string error;
    const std::vector<uint8_t> rom = mbc3_rtc_rom();
    uint32_t fake_now = 1700000000u;
    Cartridge c;
    CHECK_MSG(c.load(rom, &error), error);
    CHECK(c.has_rtc());
    c.set_time_source([&fake_now]() { return fake_now; });
    c.rtc().reset();
    c.write_control(0x0000, 0x0A);  // RAM/RTC enabled

    // Seconds carry 59 -> 60 and minute carry 59:59 -> 1:00:00.
    mbc3_write(c, 0x08, 59);
    mbc3_write(c, 0x09, 0);
    mbc3_write(c, 0x0A, 0);
    mbc3_write(c, 0x0B, 0);
    mbc3_write(c, 0x0C, 0);
    mbc3_latch(c);
    CHECK_EQ(int(mbc3_read(c, 0x08)), 59);
    ++fake_now;
    CHECK_EQ(int(mbc3_read(c, 0x08)), 59);  // latched shadow until next latch
    mbc3_latch(c);
    CHECK_EQ(int(mbc3_read(c, 0x08)), 0);
    CHECK_EQ(int(mbc3_read(c, 0x09)), 1);

    mbc3_write(c, 0x08, 59);
    mbc3_write(c, 0x09, 59);
    mbc3_write(c, 0x0A, 0);
    mbc3_latch(c);
    ++fake_now;
    mbc3_latch(c);
    CHECK_EQ(int(mbc3_read(c, 0x08)), 0);
    CHECK_EQ(int(mbc3_read(c, 0x09)), 0);
    CHECK_EQ(int(mbc3_read(c, 0x0A)), 1);

    // Hours carry 23:59:59 -> day 1, 00:00:00.
    mbc3_write(c, 0x08, 59);
    mbc3_write(c, 0x09, 59);
    mbc3_write(c, 0x0A, 23);
    mbc3_write(c, 0x0B, 0);
    mbc3_write(c, 0x0C, 0);
    mbc3_latch(c);
    ++fake_now;
    mbc3_latch(c);
    CHECK_EQ(int(mbc3_read(c, 0x08)), 0);
    CHECK_EQ(int(mbc3_read(c, 0x09)), 0);
    CHECK_EQ(int(mbc3_read(c, 0x0A)), 0);
    CHECK_EQ(int(mbc3_read(c, 0x0B)), 1);
    CHECK_EQ(int(mbc3_read(c, 0x0C)), 0);

    // Day 511 overflow: DL = 0xFF, DH bit 0 = 1, then one second past
    // 23:59:59 wraps to day 0 and sets the carry bit (bit 7).
    mbc3_write(c, 0x08, 59);
    mbc3_write(c, 0x09, 59);
    mbc3_write(c, 0x0A, 23);
    mbc3_write(c, 0x0B, 0xFF);
    mbc3_write(c, 0x0C, 0x01);
    mbc3_latch(c);
    CHECK_EQ(int(mbc3_read(c, 0x0B)), 0xFF);
    CHECK_EQ(int(mbc3_read(c, 0x0C)), 0x01);
    ++fake_now;
    mbc3_latch(c);
    CHECK_EQ(int(mbc3_read(c, 0x08)), 0);
    CHECK_EQ(int(mbc3_read(c, 0x09)), 0);
    CHECK_EQ(int(mbc3_read(c, 0x0A)), 0);
    CHECK_EQ(int(mbc3_read(c, 0x0B)), 0);
    CHECK_EQ(int(mbc3_read(c, 0x0C)), 0x80);
    CHECK(c.rtc().carry());
    // Writing DH clears carry and sets/clears day bit 8.
    mbc3_write(c, 0x0C, 0x00);
    CHECK(!c.rtc().carry());
    mbc3_latch(c);
    CHECK_EQ(int(mbc3_read(c, 0x0C)), 0x00);

    // Halt freezes the clock; host time during halt is not counted later.
    mbc3_write(c, 0x08, 3);
    mbc3_write(c, 0x09, 2);
    mbc3_write(c, 0x0A, 1);
    mbc3_write(c, 0x0B, 4);
    mbc3_write(c, 0x0C, 0x40);  // halt, day 4
    CHECK(c.rtc().halted());
    mbc3_latch(c);
    fake_now += 3600;
    mbc3_latch(c);
    CHECK_EQ(int(mbc3_read(c, 0x08)), 3);
    CHECK_EQ(int(mbc3_read(c, 0x09)), 2);
    CHECK_EQ(int(mbc3_read(c, 0x0A)), 1);
    CHECK_EQ(int(mbc3_read(c, 0x0B)), 4);
    CHECK_EQ(int(mbc3_read(c, 0x0C)), 0x40);
    mbc3_write(c, 0x0C, 0x00);  // unhalt
    CHECK(!c.rtc().halted());
    fake_now += 10;
    mbc3_latch(c);
    CHECK_EQ(int(mbc3_read(c, 0x08)), 13);
    CHECK_EQ(int(mbc3_read(c, 0x0A)), 1);
    CHECK_EQ(int(mbc3_read(c, 0x0B)), 4);

    // Write and read back all five registers; writes only update the live
    // clock and appear in the latched shadow after a new latch edge.
    mbc3_write(c, 0x08, 5);
    mbc3_write(c, 0x09, 6);
    mbc3_write(c, 0x0A, 7);
    mbc3_write(c, 0x0B, 0x34);
    mbc3_write(c, 0x0C, 0x01);  // day 0x134, unhalted, carry clear
    CHECK_EQ(int(mbc3_read(c, 0x08)), 13);  // previous latch shadow
    mbc3_latch(c);
    CHECK_EQ(int(mbc3_read(c, 0x08)), 5);
    CHECK_EQ(int(mbc3_read(c, 0x09)), 6);
    CHECK_EQ(int(mbc3_read(c, 0x0A)), 7);
    CHECK_EQ(int(mbc3_read(c, 0x0B)), 0x34);
    CHECK_EQ(int(mbc3_read(c, 0x0C)), 0x01);
    CHECK_EQ(c.rtc().live_seconds(),
             (uint32_t(0x134) * 86400u) + 7u * 3600u + 6u * 60u + 5u);
    // Reserved bits are masked: high bits are ignored on all five registers.
    mbc3_write(c, 0x08, 0x85);  // 5
    mbc3_write(c, 0x09, 0xC6);  // 6
    mbc3_write(c, 0x0A, 0xE7);  // 7
    mbc3_write(c, 0x0B, 0x55);  // full 8-bit day low byte
    mbc3_write(c, 0x0C, 0xC1);  // day bit 8 + halt + carry
    mbc3_latch(c);
    CHECK_EQ(int(mbc3_read(c, 0x08)), 5);
    CHECK_EQ(int(mbc3_read(c, 0x09)), 6);
    CHECK_EQ(int(mbc3_read(c, 0x0A)), 7);
    CHECK_EQ(int(mbc3_read(c, 0x0B)), 0x55);
    CHECK_EQ(int(mbc3_read(c, 0x0C)), 0xC1);
    mbc3_write(c, 0x0C, 0x00);

    // Save-state while running: host time between save and load is ignored;
    // the clock continues from the saved time after loading.
    uint32_t now_orig = 500000000u;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.cartridge().set_time_source([&now_orig]() { return now_orig; });
    gb.cartridge().rtc().reset();
    gb.cartridge().write_control(0x0000, 0x0A);
    auto gb_select = [&](uint8_t reg) { gb.cartridge().write_control(0x4000, reg); };
    auto gb_write_rtc = [&](uint8_t reg, uint8_t value) {
        gb_select(reg);
        gb.cartridge().write_ram(0xA000, value);
    };
    auto gb_latch = [&]() {
        gb.cartridge().write_control(0x6000, 0x00);
        gb.cartridge().write_control(0x6000, 0x01);
    };
    auto gb_read_rtc = [&](uint8_t reg) {
        gb_select(reg);
        return gb.cartridge().read_ram(0xA000);
    };
    gb_write_rtc(0x08, 10);
    gb_write_rtc(0x09, 20);
    gb_write_rtc(0x0A, 3);
    gb_write_rtc(0x0B, 9);
    gb_write_rtc(0x0C, 0x00);
    const uint32_t saved_live = gb.cartridge().rtc().live_seconds();
    CHECK_EQ(saved_live, 9u * 86400u + 3u * 3600u + 20u * 60u + 10u);
    const std::vector<uint8_t> running_blob = gb.save_state();
    now_orig += 10000;  // time passes before the state is loaded again

    uint32_t now_new = 900000000u;
    GameBoy restored;
    CHECK_MSG(restored.load_rom(rom, &error), error);
    restored.cartridge().set_time_source([&now_new]() { return now_new; });
    CHECK_MSG(restored.load_state(running_blob, &error), error);
    CHECK_EQ(restored.cartridge().rtc().live_seconds(), saved_live);
    restored.cartridge().write_control(0x0000, 0x0A);
    auto rs = [&](uint8_t reg) { restored.cartridge().write_control(0x4000, reg); };
    auto rl = [&]() {
        restored.cartridge().write_control(0x6000, 0x00);
        restored.cartridge().write_control(0x6000, 0x01);
    };
    auto rr = [&](uint8_t reg) {
        rs(reg);
        return restored.cartridge().read_ram(0xA000);
    };
    now_new += 5;  // only time after the load counts
    rl();
    CHECK_EQ(int(rr(0x08)), 15);
    CHECK_EQ(int(rr(0x09)), 20);
    CHECK_EQ(int(rr(0x0A)), 3);
    CHECK_EQ(int(rr(0x0B)), 9);

    // Save-state while halted: the clock stays frozen after load, ignores the
    // host gap and resumes only after the halt bit is cleared.
    gb_write_rtc(0x08, 3);
    gb_write_rtc(0x09, 2);
    gb_write_rtc(0x0A, 1);
    gb_write_rtc(0x0B, 4);
    gb_write_rtc(0x0C, 0x40);
    const uint32_t halt_live = gb.cartridge().rtc().live_seconds();
    const std::vector<uint8_t> halted_blob = gb.save_state();
    now_orig += 50000;
    uint32_t now_halt = 1200000000u;
    GameBoy halt_copy;
    CHECK_MSG(halt_copy.load_rom(rom, &error), error);
    halt_copy.cartridge().set_time_source([&now_halt]() { return now_halt; });
    CHECK_MSG(halt_copy.load_state(halted_blob, &error), error);
    CHECK(halt_copy.cartridge().rtc().halted());
    now_halt += 12345;
    CHECK_EQ(halt_copy.cartridge().rtc().live_seconds(), halt_live);
    halt_copy.cartridge().write_control(0x0000, 0x0A);
    auto hs = [&](uint8_t reg) { halt_copy.cartridge().write_control(0x4000, reg); };
    auto hl = [&]() {
        halt_copy.cartridge().write_control(0x6000, 0x00);
        halt_copy.cartridge().write_control(0x6000, 0x01);
    };
    auto hr = [&](uint8_t reg) {
        hs(reg);
        return halt_copy.cartridge().read_ram(0xA000);
    };
    hl();
    CHECK_EQ(int(hr(0x08)), 3);
    CHECK_EQ(int(hr(0x09)), 2);
    CHECK_EQ(int(hr(0x0A)), 1);
    CHECK_EQ(int(hr(0x0B)), 4);
    CHECK_EQ(int(hr(0x0C)), 0x40);
    hs(0x0C);
    halt_copy.cartridge().write_ram(0xA000, 0x00);  // unhalt
    now_halt += 3;
    hl();
    CHECK_EQ(int(hr(0x08)), 6);
    CHECK_EQ(int(hr(0x0C)), 0x00);
}

// ---------------------------------------------------------------------------
// 4. Save-state completeness: GB27 v12 tail (MBC6 toggle + camera frame),
//    round-trip of MBC6/camera/RTC state and v11 legacy defaults.
// ---------------------------------------------------------------------------
GB_TEST(round50_save_state_new_fields_and_legacy) {
    std::string error;
    const std::vector<uint8_t> mrom = mbc6_rom();
    GameBoy gb;
    CHECK_MSG(gb.load_rom(mrom, &error), error);
    Cartridge& c = gb.cartridge();
    mbc6_setup_flash(c, 0x10, 0x10);
    mbc6_program(c, 0x55, 0x10);
    CHECK(c.mbc6_flash_busy());
    CHECK_EQ(int(c.read(0x4000)), 0x40);  // toggle phase -> 1
    c.write_control(0x4000, 0xF0);        // rejected: timeout set, still busy
    CHECK(c.mbc6_flash_busy());
    CHECK(c.mbc6_flash_timeout());
    CHECK_EQ(int(c.mbc6_flash_toggle_phase()), 1);
    const std::vector<uint8_t> state = gb.save_state();
    size_t start = 0;
    uint32_t len = 0, ver = 0;
    CHECK(find_gb27(state, start, len, ver));
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
    const size_t payload = start + 12;
    const size_t tail = payload + len - 5;
    CHECK_EQ(int(state[tail + 0]), 1);  // MBC6 toggle phase
    uint32_t stored_frame = 0;
    std::memcpy(&stored_frame, state.data() + tail + 1, 4);
    CHECK_EQ(stored_frame, 0u);  // MBC6 cartridge: camera frame counter 0

    // Dirty the live machine, then load the state into a fresh GameBoy.
    for (uint32_t i = 0; i < Cartridge::kMbc6PageProgramBusyMCycles; ++i) c.tick();
    c.write_control(0x4000, 0xF0);
    c.set_camera_frame_index(9);
    GameBoy restored;
    CHECK_MSG(restored.load_rom(mrom, &error), error);
    CHECK_MSG(restored.load_state(state, &error), error);
    Cartridge& rc = restored.cartridge();
    CHECK(rc.mbc6_flash_busy());
    CHECK_EQ(rc.mbc6_flash_busy_mcycles(), Cartridge::kMbc6PageProgramBusyMCycles);
    CHECK_EQ(int(rc.mbc6_flash_pending_op()), 1);
    CHECK(rc.mbc6_flash_timeout());
    CHECK_EQ(int(rc.mbc6_flash_mode()), Cartridge::kMbc6ModeStatus);
    CHECK_EQ(int(rc.mbc6_flash_toggle_phase()), 1);
    CHECK(rc.mbc6_flash_enabled());
    CHECK(rc.mbc6_flash_selected_a());
    CHECK_EQ(int(rc.mbc6_rom_bank_a()), 0x10);
    CHECK_EQ(rc.camera_frame_index(), 0u);  // reset from dirty value 9
    CHECK_EQ(int(rc.mbc6_flash()[0x20000]), 0xFF);  // still deferred
    // Toggle phase resumes from the saved 1: next read toggles to 0 (no DQ6).
    CHECK_EQ(int(rc.read(0x4000)), 0x10);  // timeout bit, DQ6 = 0
    CHECK_EQ(int(rc.read(0x4000)), 0x50);  // DQ6 = 1
    for (uint32_t i = 0; i < Cartridge::kMbc6PageProgramBusyMCycles; ++i) rc.tick();
    CHECK(!rc.mbc6_flash_busy());
    CHECK_EQ(int(rc.mbc6_flash()[0x20000]), 0x55);

    // Legacy v11 (no round-50 tail) loads and resets the two new fields.
    std::vector<uint8_t> v11 = state;
    v11.erase(v11.begin() + std::ptrdiff_t(tail),
              v11.begin() + std::ptrdiff_t(tail + 5));
    v11[start + 4] = 11;
    for (int i = 5; i < 8; ++i) v11[start + size_t(i)] = 0;
    const uint32_t len11 = 27134u;
    for (int i = 8; i < 12; ++i) {
        v11[start + size_t(i)] = uint8_t((len11 >> ((i - 8) * 8)) & 0xFF);
    }
    reseal(v11);
    GameBoy legacy;
    CHECK_MSG(legacy.load_rom(mrom, &error), error);
    CHECK_MSG(legacy.load_state(state, &error), error);  // dirty toggle 1 / frame 0
    legacy.cartridge().set_camera_frame_index(5);
    CHECK_EQ(int(legacy.cartridge().mbc6_flash_toggle_phase()), 1);
    CHECK_MSG(legacy.load_state(v11, &error), error);
    CHECK_EQ(int(legacy.cartridge().mbc6_flash_toggle_phase()), 0);
    CHECK_EQ(legacy.cartridge().camera_frame_index(), 0u);
    // Loading v11 must still restore the pre-round-50 MBC6 busy state.
    CHECK(legacy.cartridge().mbc6_flash_busy());
    CHECK_EQ(legacy.cartridge().mbc6_flash_busy_mcycles(),
             Cartridge::kMbc6PageProgramBusyMCycles);
    CHECK(legacy.cartridge().mbc6_flash_timeout());

    // Camera state: frame counter and sensor/latched registers round-trip.
    const std::vector<uint8_t> crom = camera_rom();
    GameBoy camgb;
    CHECK_MSG(camgb.load_rom(crom, &error), error);
    Cartridge& cc = camgb.cartridge();
    write_camera_base_regs(cc, 0x0010);
    cc.set_camera_scene_callback([](float* scene) {
        std::fill(scene, scene + 128 * 112, 0.0f);
    });
    cc.write_ram(0xA000, 0x03);
    finish_camera_capture(cc, 0x0010);
    CHECK_EQ(cc.camera_frame_index(), 1u);
    std::vector<float> first_volts(128 * 112);
    for (int y = 0; y < 112; ++y) {
        for (int x = 0; x < 128; ++x) {
            first_volts[size_t(y * 128 + x)] = cc.camera_last_voltage(x, y);
        }
    }
    const std::vector<uint8_t> cam_state = camgb.save_state();
    CHECK(find_gb27(cam_state, start, len, ver));
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
    const size_t cam_tail = start + 12 + len - 5;
    CHECK_EQ(int(cam_state[cam_tail + 0]), 0);  // MBC6 toggle phase unused
    std::memcpy(&stored_frame, cam_state.data() + cam_tail + 1, 4);
    CHECK_EQ(stored_frame, 1u);

    GameBoy camcopy;
    CHECK_MSG(camcopy.load_rom(crom, &error), error);
    CHECK_MSG(camcopy.load_state(cam_state, &error), error);
    CHECK_EQ(camcopy.cartridge().camera_frame_index(), 1u);
    CHECK_EQ(int(camcopy.cartridge().camera_sensor_register(1)), 0xE4);
    CHECK_EQ(int(camcopy.cartridge().camera_sensor_bits_p()), 0x01);
    CHECK_EQ(int(camcopy.cartridge().camera_capture_total()), 32446u + 16u * 0x0010);
    camcopy.cartridge().set_camera_scene_callback([](float* scene) {
        std::fill(scene, scene + 128 * 112, 0.0f);
    });
    // Both machines capture frame 2: identical seed, identical sensor data.
    write_camera_base_regs(cc, 0x0400);
    write_camera_base_regs(camcopy.cartridge(), 0x0400);
    cc.write_ram(0xA000, 0x03);
    camcopy.cartridge().write_ram(0xA000, 0x03);
    finish_camera_capture(cc, 0x0400);
    finish_camera_capture(camcopy.cartridge(), 0x0400);
    CHECK_EQ(cc.camera_frame_index(), 2u);
    CHECK_EQ(camcopy.cartridge().camera_frame_index(), 2u);
    for (int y = 0; y < 112; ++y) {
        for (int x = 0; x < 128; ++x) {
            CHECK_EQ(camcopy.cartridge().camera_last_voltage(x, y),
                     cc.camera_last_voltage(x, y));
        }
    }
    CHECK(cc.camera_last_voltage(64, 56) != first_volts[size_t(56 * 128 + 64)]);

    // Legacy v11 camera state resets the frame counter to 0, so its next
    // capture uses the frame-0 seed again (first_volts).
    std::vector<uint8_t> cam_v11 = cam_state;
    const size_t cam_tail2 = start + 12 + 27139 - 5;
    cam_v11.erase(cam_v11.begin() + std::ptrdiff_t(cam_tail2),
                  cam_v11.begin() + std::ptrdiff_t(cam_tail2 + 5));
    cam_v11[start + 4] = 11;
    for (int i = 5; i < 8; ++i) cam_v11[start + size_t(i)] = 0;
    for (int i = 8; i < 12; ++i) {
        cam_v11[start + size_t(i)] = uint8_t((27134u >> ((i - 8) * 8)) & 0xFF);
    }
    reseal(cam_v11);
    GameBoy camlegacy;
    CHECK_MSG(camlegacy.load_rom(crom, &error), error);
    CHECK_MSG(camlegacy.load_state(cam_state, &error), error);
    CHECK_EQ(camlegacy.cartridge().camera_frame_index(), 1u);
    CHECK_MSG(camlegacy.load_state(cam_v11, &error), error);
    CHECK_EQ(camlegacy.cartridge().camera_frame_index(), 0u);
    camlegacy.cartridge().set_camera_scene_callback([](float* scene) {
        std::fill(scene, scene + 128 * 112, 0.0f);
    });
    write_camera_base_regs(camlegacy.cartridge(), 0x0010);
    camlegacy.cartridge().write_ram(0xA000, 0x03);
    finish_camera_capture(camlegacy.cartridge(), 0x0010);
    CHECK_EQ(camlegacy.cartridge().camera_frame_index(), 1u);
    for (int y = 0; y < 112; ++y) {
        for (int x = 0; x < 128; ++x) {
            CHECK_EQ(camlegacy.cartridge().camera_last_voltage(x, y),
                     first_volts[size_t(y * 128 + x)]);
        }
    }
}
