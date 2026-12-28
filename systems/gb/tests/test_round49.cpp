// Round 49: close open model values with sources, pin CGB speed-switch wait
// cycles, HDMA/GDMA block timing in both speeds, OAM-DMA CPU read conflicts,
// SGB rendered images per command, and compressed rewind over 200 steps.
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
#include "polycore/gb/sgb.hpp"
#include "test_framework.hpp"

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

std::vector<uint8_t> make_rom(bool cgb) {
    std::vector<uint8_t> rom(32768, 0);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    const char* title = "POLYCORE R49";
    for (size_t i = 0; i < 12; ++i) rom[0x134 + i] = uint8_t(title[i]);
    rom[0x143] = cgb ? 0x80 : 0x00;
    rom[0x147] = 0x00;
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    rom[0x150] = 0x18;
    rom[0x151] = 0xFE;
    uint8_t sum = 0;
    for (int a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[size_t(a)] - 1);
    rom[0x14D] = sum;
    return rom;
}

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

void enter_double_speed(GameBoy& gb) {
    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    finish_stop_wait(gb);
}

int ppu_pos(const GameBoy& gb) {
    return int(gb.ppu().line()) * 456 + int(gb.ppu().dot());
}

std::vector<uint8_t> pal_payload(uint16_t c0, const uint16_t a[3],
                                 const uint16_t b[3]) {
    std::vector<uint8_t> p(15, 0);
    p[0] = uint8_t(c0 & 0xFF);
    p[1] = uint8_t(c0 >> 8);
    for (int i = 0; i < 3; ++i) {
        p[2 + i * 2] = uint8_t(a[i] & 0xFF);
        p[3 + i * 2] = uint8_t(a[i] >> 8);
        p[8 + i * 2] = uint8_t(b[i] & 0xFF);
        p[9 + i * 2] = uint8_t(b[i] >> 8);
    }
    return p;
}

struct SgbWire {
    Sgb sgb;
    SgbWire() { sgb.enable_without_boot(); }
    void joyp(uint8_t old, uint8_t v) { sgb.write_joyp(old, v, false); }
    void reset_pulse() { joyp(0x30, 0x00); joyp(0x00, 0x30); }
    void send_byte(uint8_t b) {
        for (int i = 0; i < 8; ++i) {
            const uint8_t sel = ((b >> i) & 1) ? 0x10 : 0x20;
            joyp(0x30, sel);
            joyp(sel, 0x30);
        }
    }
    void send(uint8_t cmd, const std::vector<uint8_t>& payload, int packets = 0) {
        if (packets == 0) packets = int((payload.size() + 1 + 15) / 16);
        if (packets < 1) packets = 1;
        std::vector<uint8_t> bytes(size_t(packets) * 16, 0);
        bytes[0] = uint8_t((cmd << 3) | (packets & 7));
        for (size_t i = 0; i < payload.size() && i + 1 < bytes.size(); ++i) {
            bytes[i + 1] = payload[i];
        }
        reset_pulse();
        for (int p = 0; p < packets; ++p) {
            if (p > 0) reset_pulse();
            for (int i = 0; i < 16; ++i) send_byte(bytes[size_t(p) * 16 + size_t(i)]);
            joyp(0x30, 0x20);
            joyp(0x20, 0x30);
        }
    }
};

void p1(GameBoy& gb, uint8_t v) { gb.write(0xFF00, v); }

std::vector<uint8_t> sgb_cmd(uint8_t cmd, const std::vector<uint8_t>& payload) {
    std::vector<uint8_t> out(16, 0);
    out[0] = uint8_t((cmd << 3) | 1);
    for (size_t i = 0; i < payload.size() && i + 1 < out.size(); ++i) {
        out[1 + i] = payload[i];
    }
    return out;
}

void sgb_send(GameBoy& gb, const std::vector<uint8_t>& bytes) {
    for (size_t off = 0; off + 16 <= bytes.size(); off += 16) {
        p1(gb, 0x00);
        p1(gb, 0x30);
        for (int i = 0; i < 16; ++i) {
            const uint8_t b = bytes[off + size_t(i)];
            for (int bit = 0; bit < 8; ++bit) {
                p1(gb, ((b >> bit) & 1) ? 0x10 : 0x20);
                p1(gb, 0x30);
            }
        }
        p1(gb, 0x20);
        p1(gb, 0x30);
    }
}

uint32_t argb(uint16_t bgr555) { return Sgb::sgb_color_to_argb(bgr555); }

std::vector<uint8_t> make_shades() {
    std::vector<uint8_t> shades(160 * 144);
    for (int y = 0; y < 144; ++y) {
        for (int x = 0; x < 160; ++x) {
            shades[size_t(y * 160 + x)] = uint8_t(1 + ((x / 8 + y / 8) & 1));
        }
    }
    return shades;
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. Open model values pinned against their documented sources
// ---------------------------------------------------------------------------
GB_TEST(round49_open_model_values_pinned) {
    // Camera dark current: Raphael-Boichot sensor guide §19.12 (fit on camera
    // 1 bus recordings, kd = 0.011 V/s), marked as assumption/fit in MODEL.md.
    CHECK_EQ(Cartridge::kCameraDarkCurrentVoltsPerSec, 0.011);
    CHECK_EQ(Cartridge::kCameraNoiseRmsVolts, 0.002);
    CHECK_EQ(Cartridge::kCameraThresholdScaleVolts, 3.0);
    CHECK_EQ(Cartridge::kCameraVignetteStrength, 0.20);
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/camera_scene_round24_test.gb");
        CHECK_MSG(!rom.empty(), "camera_scene_round24_test.gb missing");
        if (!rom.empty()) {
            auto capture = [&](uint16_t exposure, double& mean_out) {
                Cartridge cam;
                std::string e;
                CHECK_MSG(cam.load(rom, &e), e);
                cam.write_control(0x4000, 0x10);
                for (int cell = 0; cell < 16; ++cell) {
                    cam.write_ram(uint16_t(0xA006 + cell * 3), 0x80);
                    cam.write_ram(uint16_t(0xA007 + cell * 3), 0x90);
                    cam.write_ram(uint16_t(0xA008 + cell * 3), 0xA0);
                }
                cam.write_ram(0xA001, 0xE4);  // 2-D edge, gain 4 (10x)
                cam.write_ram(0xA002, uint8_t(exposure >> 8));
                cam.write_ram(0xA003, uint8_t(exposure & 0xFF));
                cam.write_ram(0xA004, 0x03);  // V = 1.5 V, no edge, no invert
                cam.write_ram(0xA005, 0x80);  // Z = 10, O = 0
                cam.set_camera_scene_callback([](float* scene) {
                    std::fill(scene, scene + 128 * 112, 0.0f);  // dark
                });
                cam.write_ram(0xA000, 0x03);
                for (uint32_t i = 0; i < 32446u + 16u * exposure; ++i) cam.tick();
                double sum = 0.0;
                for (int y = 0; y < 112; ++y)
                    for (int x = 0; x < 128; ++x) sum += cam.camera_last_voltage(x, y);
                mean_out = sum / double(128 * 112);
            };
            const uint16_t e1 = 0x0010, e2 = 0x2000;
            double d1 = 0.0, d2 = 0.0;
            capture(e1, d1);
            capture(e2, d2);
            const double t1 = double(e1) * 16.0 / 1048576.0;
            const double t2 = double(e2) * 16.0 / 1048576.0;
            const double expected = 10.0 * Cartridge::kCameraDarkCurrentVoltsPerSec * (t2 - t1);
            CHECK(d2 - d1 > expected - 0.005);
            CHECK(d2 - d1 < expected + 0.005);
        }
    }

    // MBC6 flash busy values remain named model values (no public timing
    // datasheet; Pan Docs MBC6 command flow only). Pinned exactly.
    CHECK_EQ(Cartridge::kMbc6PageProgramBusyMCycles, 6291u);
    CHECK_EQ(Cartridge::kMbc6SectorEraseBusyMCycles, 52429u);
    CHECK_EQ(Cartridge::kMbc6ChipEraseBusyMCycles, 524288u);
    CHECK_EQ(Cartridge::kMbc6HiddenProgramBusyMCycles, 6291u);
    CHECK_EQ(Cartridge::kMbc6HiddenEraseBusyMCycles, 6291u);

    // SGB SOUND event fields follow Pan Docs SGB Command $08: byte 1 = A,
    // 2 = B, 3 = attributes, 4 = music score; no SNES sound chip (boundary).
    SgbWire w;
    std::vector<Sgb::SoundEvent> events;
    w.sgb.set_sound_event_callback([&](const Sgb::SoundEvent& e) { events.push_back(e); });
    w.send(0x08, {0xA1, 0xB2, 0xC3, 0xD4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0});
    w.send(0x08, {0x01, 0x02, 0x03, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0});
    CHECK_EQ(w.sgb.sound_event_count(), 2u);
    CHECK_EQ(events.size(), size_t(2));
    CHECK_EQ(int(events[0].sound_a), 0xA1);
    CHECK_EQ(int(events[0].sound_b), 0xB2);
    CHECK_EQ(int(events[0].sound_attr), 0xC3);
    CHECK_EQ(int(events[0].sound_music), 0xD4);
    CHECK_EQ(events[0].sequence, 1u);
    CHECK_EQ(int(events[1].sound_a), 0x01);
    CHECK_EQ(events[1].sequence, 2u);
}

// ---------------------------------------------------------------------------
// 2. CGB speed switch wait cycles, HDMA timing, OAM DMA bus conflicts
// ---------------------------------------------------------------------------
GB_TEST(round49_key1_speed_switch_wait_cycles) {
    const std::vector<uint8_t> rom = make_rom(true);
    GameBoy gb;
    std::string err;
    CHECK_MSG(gb.load_rom(rom, &err), err);
    CHECK(gb.is_cgb());
    gb.write(0xFFFF, 0x00);
    gb.write(0xFF0F, 0x00);

    // Normal -> double: 32770 M-cycles counted at the NEW speed (2 base dots
    // each) = 65540 base dots; KEY1 bit 7 set, bit 0 clear, DIV reset.
    gb.write(0xFF4D, 0x01);
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x01);
    const int pos0 = ppu_pos(gb);
    gb.cpu_stop();
    CHECK(gb.double_speed());
    CHECK(gb.stop_waiting());
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);
    CHECK_EQ(int(gb.read(0xFF04)), 0);
    int steps = 0;
    while (gb.stop_waiting() && steps < 40000) {
        CHECK_EQ(gb.step_instruction(), 4);
        ++steps;
    }
    CHECK_EQ(steps, 32770);
    CHECK_EQ((ppu_pos(gb) - pos0 + 70224) % 70224, (32770 * 2) % 70224);

    // Double -> normal: 32770 M-cycles at the NEW (normal) speed = 131080 dots.
    gb.write(0xFF4D, 0x01);
    const int pos1 = ppu_pos(gb);
    gb.cpu_stop();
    CHECK(!gb.double_speed());
    CHECK(gb.stop_waiting());
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x00);
    steps = 0;
    while (gb.stop_waiting() && steps < 40000) {
        CHECK_EQ(gb.step_instruction(), 4);
        ++steps;
    }
    CHECK_EQ(steps, 32770);
    CHECK_EQ((ppu_pos(gb) - pos1 + 70224) % 70224, (32770 * 4) % 70224);
}

GB_TEST(round49_hdma_block_timing_both_speeds) {
    const std::vector<uint8_t> rom = make_rom(true);
    std::string err;

    // GDMA: one 16-byte block = 8 base M-cycles = 32 base dots. At normal
    // speed that is 8 ticks (2 bytes/tick); at double speed 16 ticks
    // (1 byte/tick). Two blocks: 16 / 32 ticks.
    for (int ds = 0; ds < 2; ++ds) {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &err), err);
        if (ds) enter_double_speed(gb);
        CHECK_EQ(gb.double_speed(), ds == 1);
        gb.write(0xFF40, 0x00);  // LCD off
        for (int i = 0; i < 32; ++i) gb.write(uint16_t(0xC000 + i), uint8_t(0x10 + i));
        for (int i = 0; i < 32; ++i) gb.ppu().write_vram_bank(0, uint16_t(0x1800 + i), 0xEE);
        gb.write(0xFF51, 0xC0);
        gb.write(0xFF52, 0x00);
        gb.write(0xFF53, 0x98);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF55, 0x01);  // GDMA, 2 blocks
        gb.tick();               // startup tick
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0xEE);
        const int per = ds ? 1 : 2;
        const int block_ticks = ds ? 16 : 8;
        const int total_ticks = block_ticks * 2;
        for (int t = 1; t <= total_ticks; ++t) {
            gb.tick();
            const int copied = std::min(32, t * per);
            CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + copied - 1))),
                     int(0x10 + copied - 1));
            if (copied < 32) {
                CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + copied))), 0xEE);
            }
            if (t == block_ticks) {
                CHECK_EQ(int(gb.read(0xFF55)), 0x00);  // block 1 done, 1 left
            } else if (t < total_ticks) {
                CHECK((gb.read(0xFF55) & 0x80) == 0);
            }
        }
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        for (int i = 0; i < 32; ++i)
            CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + i))),
                     uint8_t(0x10 + i));
    }

    // HBlank HDMA: one block per HBlank; block length is 8 M-cycles normal
    // and 16 M-cycles double (32 base dots both); the next block waits for
    // the next line's HBlank.
    for (int ds = 0; ds < 2; ++ds) {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &err), err);
        if (ds) enter_double_speed(gb);
        for (int i = 0; i < 32; ++i) gb.write(uint16_t(0xC000 + i), uint8_t(0x40 + i));
        for (int i = 0; i < 32; ++i) gb.ppu().write_vram_bank(0, uint16_t(0x1800 + i), 0xEE);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF41, 0x00);
        gb.ppu().write_reg(0x40, 0x91);  // LCD on, line 0 mode 2
        gb.write(0xFF51, 0xC0);
        gb.write(0xFF52, 0x00);
        gb.write(0xFF53, 0x98);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF55, 0x81);  // HBlank, 2 blocks
        int guard = 0;
        while (!(gb.ppu().line() == 0 && gb.ppu().mode() == 0) && guard++ < 2000) gb.tick();
        CHECK_EQ(gb.ppu().line(), 0);
        CHECK_EQ(int(gb.ppu().mode()), 0);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0xEE);
        const int per = ds ? 1 : 2;
        const int block_ticks = ds ? 16 : 8;
        for (int t = 1; t <= block_ticks; ++t) {
            gb.tick();
            const int copied = t * per;
            CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + copied - 1))),
                     int(0x40 + copied - 1));
            if (copied < 16)
                CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + copied))), 0xEE);
        }
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x180F)), 0x4F);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1810)), 0xEE);
        CHECK_EQ(int(gb.read(0xFF55)), 0x00);  // active, 1 block left
        CHECK_EQ(gb.ppu().line(), 0);
        for (int i = 0; i < 5; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1810)), 0xEE);
        guard = 0;
        while (!(gb.ppu().line() == 1 && gb.ppu().mode() == 0) && guard++ < 2000) gb.tick();
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(int(gb.ppu().mode()), 0);
        for (int t = 1; t <= block_ticks; ++t) gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1810)), 0x50);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x181F)), 0x5F);
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    }
}

GB_TEST(round49_oam_dma_cpu_read_conflicts) {
    // CPU instruction reads during an active OAM DMA: conflicting regions
    // return 0xFF; HRAM stays readable. CGB only blocks the source bus
    // (WRAM here), DMG blocks everything except HRAM and FF46.
    for (int mode = 0; mode < 2; ++mode) {
        const bool cgb = mode == 1;
        const std::vector<uint8_t> rom = make_rom(cgb);
        GameBoy gb;
        std::string err;
        CHECK_MSG(gb.load_rom(rom, &err), err);
        gb.write(0xFF40, 0x00);  // LCD off
        for (int i = 0; i < 0xA0; ++i) gb.write(uint16_t(0xC200 + i), uint8_t(0x40 + i));
        // HRAM program at 0xFF80:
        //   LD A,(0xC200) ; LDH (90),A   (expect FF)
        //   LD A,(0x0100) ; LDH (91),A   (FF DMG, ROM byte CGB)
        //   LD A,77h      ; LDH (92),A
        //   LD A,(0xFF92) ; LDH (93),A   (HRAM readable -> 77)
        //   JR -2
        const uint8_t code[] = {
            0xFA, 0x00, 0xC2, 0xE0, 0xF0,
            0xFA, 0x00, 0x01, 0xE0, 0xF1,
            0x3E, 0x77, 0xE0, 0xF2,
            0xFA, 0xF2, 0xFF, 0xE0, 0xF3,
            0x18, 0xFE};
        gb.write(0xFF40, 0x00);
        for (size_t i = 0; i < sizeof(code); ++i) gb.write(uint16_t(0xFF80 + i), code[i]);
        CPU& c = gb.cpu();
        c.pc = 0xFF80;
        c.sp = 0xFFFE;
        c.ime = false;
        c.halted = false;
        c.stop_halt = false;
        c.stop_wait = 0;
        gb.write(0xFF46, 0xC2);
        gb.tick();  // startup M-cycle -> DMA active
        CHECK(gb.oam_dma_active());
        for (int i = 0; i < 8; ++i) {
            CHECK(gb.step_instruction() > 0);
            CHECK(gb.oam_dma_active());
        }
        CHECK_EQ(int(gb.read(0xFFF0)), 0xFF);              // WRAM read blocked
        CHECK_EQ(int(gb.read(0xFFF1)), cgb ? int(rom[0x100]) : 0xFF);  // ROM
        CHECK_EQ(int(gb.read(0xFFF2)), 0x77);
        CHECK_EQ(int(gb.read(0xFFF3)), 0x77);              // HRAM read allowed
        int guard = 0;
        while (gb.oam_dma_active() && guard++ < 400) gb.tick();
        CHECK(!gb.oam_dma_active());
        for (int i = 0; i < 0xA0; ++i)
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), uint8_t(0x40 + i));
    }
}

GB_TEST(round49_cgb_timing_rom_known_hardware_timing) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_round49_timing_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (cgb_round49_timing_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.is_cgb());
    int guard = 0;
    while (!serial_contains(gb, "CGB49OK") && !serial_contains(gb, "CGB49NO") &&
           guard++ < 60) {
        gb.run_frame();
    }
    CHECK_MSG(serial_contains(gb, "CGB49OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    // CPU loop counts over one frame: double speed clearly faster.
    const int normal_count = int(gb.read(0xC020)) | (int(gb.read(0xC021)) << 8);
    const int double_count = int(gb.read(0xC022)) | (int(gb.read(0xC023)) << 8);
    CHECK(double_count > normal_count);
    // OAM DMA: CPU read during DMA returned 0xFF; HRAM stayed readable;
    // OAM received the WRAM source byte.
    CHECK_EQ(int(gb.read(0xC005)), 0xFF);
    CHECK_EQ(int(gb.read(0xC006)), 0x77);
    CHECK_EQ(int(gb.read(0xC004)), 0x40);
    // Speed switch landed at the documented LY window (65540 base dots).
    CHECK(gb.double_speed());
    const int ly = int(gb.read(0xC002));
    CHECK(ly >= 147 && ly <= 151);
    // HBlank HDMA completed both blocks into VRAM (checked inside the ROM).
    CHECK((gb.read(0xFF55) & 0x80) != 0);
}

// ---------------------------------------------------------------------------
// 3. SGB rendered short test picture per command + border + MASK_EN
// ---------------------------------------------------------------------------
GB_TEST(round49_sgb_rendered_picture_per_command) {
    const std::vector<uint8_t> shades = make_shades();
    std::vector<uint32_t> out(160 * 144, 0);
    auto render = [&](Sgb& sgb) {
        sgb.compose_frame(shades.data(), out.data());
    };
    auto check_picture = [&](Sgb& sgb, const char* what) {
        render(sgb);
        for (int y : {4, 28, 60, 100, 140}) {
            for (int x : {4, 36, 100, 156}) {
                const uint8_t a = sgb.attribute_tile(x / 8, y / 8);
                const uint8_t s = shades[size_t(y * 160 + x)];
                const uint32_t expect = argb(sgb.palette_color(a, s));
                CHECK_MSG(out[size_t(y * 160 + x)] == expect, what);
            }
        }
    };

    SgbWire w;
    const uint16_t p0[3] = {0x0011, 0x0012, 0x0013};
    const uint16_t p1[3] = {0x0021, 0x0022, 0x0023};
    const uint16_t p2[3] = {0x0031, 0x0032, 0x0033};
    const uint16_t p3[3] = {0x0041, 0x0042, 0x0043};
    w.send(0x00, pal_payload(0x0001, p0, p1));  // PAL01
    w.send(0x01, pal_payload(0x0001, p2, p3));  // PAL23
    for (int p = 0; p < 4; ++p) {
        for (int c = 1; c < 4; ++c) {
            CHECK_EQ(int(w.sgb.palette_color(p, c)), int((p + 1) * 0x10 + c));
        }
    }

    // ATTR_BLK: inside=1, middle/border=2, outside=3 rectangle tiles 2..5 x 2..4.
    w.send(0x06, {0, 0});  // reset all attributes to 0
    w.send(0x04, {1, 0x07, uint8_t(1 | (2 << 2) | (3 << 4)), 2, 2, 5, 4, 0, 0, 0, 0, 0, 0, 0, 0});
    CHECK_EQ(int(w.sgb.attribute_tile(3, 3)), 1);
    CHECK_EQ(int(w.sgb.attribute_tile(2, 3)), 2);
    CHECK_EQ(int(w.sgb.attribute_tile(0, 0)), 3);
    check_picture(w.sgb, "ATTR_BLK render");
    // explicit pixel colour: tile (3,3) uses palette 1, shade from pattern.
    render(w.sgb);
    {
        const int x = 28, y = 28;
        const uint8_t s = shades[size_t(y * 160 + x)];
        CHECK_EQ(int(out[size_t(y * 160 + x)]), int(argb(w.sgb.palette_color(1, s))));
    }

    // ATTR_LIN horizontal line 4 -> palette 2.
    w.send(0x06, {0, 0});
    w.send(0x05, {1, uint8_t(0x80 | (2 << 5) | 4)});
    CHECK_EQ(int(w.sgb.attribute_tile(10, 3)), 0);
    CHECK_EQ(int(w.sgb.attribute_tile(10, 4)), 2);
    CHECK_EQ(int(w.sgb.attribute_tile(10, 5)), 0);
    check_picture(w.sgb, "ATTR_LIN render");

    // ATTR_DIV horizontal line 6: high region (>6) = 3, line = 2, low (<6) = 1.
    w.send(0x06, {0, 0});
    w.send(0x06, {uint8_t(0x40 | (3 << 4) | (2 << 2) | 1), 6});
    CHECK_EQ(int(w.sgb.attribute_tile(10, 5)), 2);
    CHECK_EQ(int(w.sgb.attribute_tile(10, 6)), 3);
    CHECK_EQ(int(w.sgb.attribute_tile(10, 7)), 1);
    check_picture(w.sgb, "ATTR_DIV render");

    // MASK_EN rendering in GameBoy: 0 colour, 1 freeze, 2 black, 3 colour 0.
    {
        GameBoy gb;
        CHECK(gb.set_sgb(true));
        const std::vector<uint8_t> rom = make_rom(false);
        std::string err;
        CHECK_MSG(gb.load_rom(rom, &err), err);
        gb.write(0xFFFF, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFF40, 0x00);
        for (int row = 0; row < 8; ++row) {
            gb.ppu().write_vram_bank(0, uint16_t(row * 2), 0xFF);
            gb.ppu().write_vram_bank(0, uint16_t(row * 2 + 1), 0xFF);
        }
        for (int i = 0; i < 1024; ++i) gb.ppu().write_vram_bank(0, uint16_t(0x1800 + i), 0);
        gb.write(0xFF47, 0xE4);
        gb.write(0xFF40, 0x91);
        // PAL01 palette 0: color0=0x0001, color1=0x0011, color2=0x0012, color3=0x0013.
        sgb_send(gb, sgb_cmd(0x00, pal_payload(0x0001, p0, p1)));
        gb.run_frame();
        const uint8_t shade0 = gb.ppu().sgb_shades()[0];
        const uint32_t colour = argb(gb.sgb().palette_color(0, shade0));
        CHECK_EQ(int(gb.framebuffer()[0]), int(colour));
        CHECK_EQ(int(gb.framebuffer()[160 * 144 - 1]), int(colour));

        // Freeze holds the picture even after a palette change.
        sgb_send(gb, sgb_cmd(0x17, {1}));
        CHECK_EQ(int(gb.sgb().mask_mode()), 1);
        sgb_send(gb, sgb_cmd(0x00, pal_payload(0x0002, p2, p3)));
        gb.run_frame();
        CHECK_EQ(int(gb.framebuffer()[0]), int(colour));

        // Blank black.
        sgb_send(gb, sgb_cmd(0x17, {2}));
        gb.run_frame();
        CHECK_EQ(int(gb.framebuffer()[0]), int(0xFF000000u));
        CHECK_EQ(int(gb.framebuffer()[160 * 144 - 1]), int(0xFF000000u));

        // Blank color 0 (current shared palette colour 0).
        sgb_send(gb, sgb_cmd(0x17, {3}));
        gb.run_frame();
        const uint32_t c0 = argb(gb.sgb().palette_color(0, 0));
        CHECK_EQ(int(gb.framebuffer()[0]), int(c0));
        CHECK_EQ(int(gb.framebuffer()[160 * 144 - 1]), int(c0));

        // Unmask back to colour mode with the new palette.
        sgb_send(gb, sgb_cmd(0x17, {0}));
        gb.run_frame();
        CHECK_EQ(int(gb.framebuffer()[0]),
                 int(argb(gb.sgb().palette_color(0, shade0))));
    }
}

// ---------------------------------------------------------------------------
// 4. Rewind: 200 backward steps byte-identical, compressed footprint
// ---------------------------------------------------------------------------
GB_TEST(round49_rewind_200_steps_byte_identical_and_compressed) {
    const std::vector<uint8_t> rom = make_rom(false);
    std::string err;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &err), err);
    CHECK_EQ(gb.set_rewind_length(300), 300);
    const std::vector<uint8_t> seed = gb.save_state();
    const size_t full_size = seed.size();

    std::vector<std::vector<uint8_t>> states;
    states.reserve(201);
    states.push_back(seed);
    for (int i = 0; i < 200; ++i) {
        uint32_t x = uint32_t(i) * 2654435761u + 0x1234567u;
        for (int j = 0; j < 16; ++j) {
            x = x * 1664525u + 1013904223u;
            gb.write(uint16_t(0x8000 + j), uint8_t(x >> 24));
        }
        gb.write(0xFF47, uint8_t(i * 53 + 0xE4));
        gb.write(0xFF42, uint8_t(i));
        gb.clear_audio_samples();
        gb.run_frame();
        states.push_back(gb.save_state());
    }
    CHECK_EQ(gb.rewind_frames(), 201);
    CHECK_EQ(gb.rewind_position(), 200);
    const size_t ring_bytes = gb.rewind_memory_bytes();
    const size_t full_bytes = size_t(200) * full_size;
    CHECK(ring_bytes < full_bytes / 4);
    std::printf("[round49] rewind 200 frames: full=%zu ring=%zu per_frame=%.1f (full_frame=%zu)\n",
                full_bytes, ring_bytes, double(ring_bytes) / 200.0, full_size);

    // 200 individual backward steps: every state is byte-identical.
    for (int i = 200; i > 0; --i) {
        CHECK_EQ(gb.rewind_back(1), 1);
        CHECK_EQ(gb.rewind_position(), i - 1);
        CHECK(gb.save_state() == states[size_t(i - 1)]);
    }
    CHECK_EQ(gb.rewind_back_frames(), 0);
    // Forward again: byte-identical newest state.
    CHECK_EQ(gb.rewind_forward(200), 200);
    CHECK_EQ(gb.rewind_position(), 200);
    CHECK(gb.save_state() == states[200]);
}
