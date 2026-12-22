// Round 14/15 adapter checks: native WASM/C API exports for serial rings,
// cable delay and the CGB PCM12/PCM34 taps (gb_adapter.hpp).
#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/gb_adapter.hpp"
#include "test_framework.hpp"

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

bool load_rom(GbCore* core, const std::vector<uint8_t>& rom) {
    return core && !rom.empty() && gb_load_rom(core, rom.data(), rom.size()) != 0;
}

void run_slice(GbCore* core, int cycles) {
    int total = 0;
    int guard = 0;
    while (total < cycles) {
        const int step = gb_step_instruction(core);
        if (step <= 0) break;
        total += step;
        if (++guard > 200000) break;
    }
}

uint8_t bus_read(GbCore* core, uint16_t address) {
    return gb_bus_read(core, address);
}

}  // namespace

GB_TEST(round15_adapter_serial_ring_delay_and_pcm_exports) {
    // ---- CGB PCM12/PCM34 export (FF76/FF77 direct taps) ----
    {
        const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
        const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
        CHECK(!cgb_rom.empty() && !dmg_rom.empty());
        if (!cgb_rom.empty() && !dmg_rom.empty()) {
            GbCore* cgb = gb_create();
            GbCore* dmg = gb_create();
            CHECK(load_rom(cgb, cgb_rom));
            CHECK(load_rom(dmg, dmg_rom));
            // Power on APU, CH1 off, CH2 50% duty at volume 15 -> PCM12 = 0xF0.
            gb_bus_write(cgb, 0xff26, 0x80);
            gb_bus_write(cgb, 0xff12, 0x00);
            gb_bus_write(cgb, 0xff24, 0x77);
            gb_bus_write(cgb, 0xff25, 0xff);
            gb_bus_write(cgb, 0xff16, 0x80);
            gb_bus_write(cgb, 0xff17, 0xf0);
            gb_bus_write(cgb, 0xff18, 0x00);
            gb_bus_write(cgb, 0xff19, 0x86);
            gb_bus_write(cgb, 0xff76, 0x12);  // read-only: ignored
            CHECK_EQ(gb_pcm(cgb, 0x76), 0xf0);
            CHECK_EQ(gb_pcm(cgb, 0x76), int(gb_bus_read(cgb, 0xff76)));
            CHECK_EQ(gb_pcm(cgb, 0x77), int(gb_bus_read(cgb, 0xff77)));
            CHECK_EQ(gb_pcm(dmg, 0x76), 0xff);
            CHECK_EQ(gb_pcm(dmg, 0x77), 0xff);
            CHECK_EQ(gb_pcm(cgb, 0x75), -1);
            CHECK_EQ(gb_pcm(nullptr, 0x76), -1);
            gb_destroy(cgb);
            gb_destroy(dmg);
        }
    }

    // ---- native serial ring + cable delay exports ----
    const std::vector<uint8_t> master_rom = read_file(rom_dir() + "/serial_link_master.gb");
    const std::vector<uint8_t> slave_rom = read_file(rom_dir() + "/serial_link_slave.gb");
    CHECK(!master_rom.empty() && !slave_rom.empty());
    if (master_rom.empty() || slave_rom.empty()) return;

    GbCore* main = gb_create();
    GbCore* p1 = gb_create();
    GbCore* p2 = gb_create();
    GbCore* extra = gb_create();
    CHECK(load_rom(main, master_rom));
    CHECK(load_rom(p1, slave_rom));
    CHECK(load_rom(p2, slave_rom));
    CHECK(load_rom(extra, slave_rom));

    CHECK_EQ(gb_set_serial_cable_delay(nullptr, 64), 0);
    CHECK_EQ(gb_set_serial_cable_delay(main, -5), 1);  // clamped to 0
    CHECK_EQ(gb_set_serial_cable_delay(main, 128), 1);

    GbCore* peers[3] = {p1, p2, extra};
    CHECK_EQ(gb_serial_connect_ring(nullptr, peers, 2), 0);
    CHECK_EQ(gb_serial_connect_ring(main, nullptr, 2), 0);
    CHECK_EQ(gb_serial_connect_ring(main, peers, 0), 0);
    CHECK_EQ(gb_serial_connect_ring(main, peers, 4), 0);
    GbCore* dup[2] = {p1, p1};
    CHECK_EQ(gb_serial_connect_ring(main, dup, 2), 0);
    GbCore* self[1] = {main};
    CHECK_EQ(gb_serial_connect_ring(main, self, 1), 0);
    GbCore* bad[2] = {p1, nullptr};
    CHECK_EQ(gb_serial_connect_ring(main, bad, 2), 0);
    CHECK_EQ(gb_serial_connect_ring(main, peers, 2), 1);

    // Run 10 frames in 256-T slices (partners first, then the clock master),
    // with a 128-T cable delay configured through the C API.
    for (int frame = 0; frame < 12; ++frame) {
        for (int t = 0; t < 70224; t += 256) {
            const int slice = std::min(256, 70224 - t);
            run_slice(p2, slice);
            run_slice(p1, slice);
            run_slice(main, slice);
        }
    }
    CHECK_EQ(bus_read(main, 0xc010), 0x5a);
    CHECK_EQ(bus_read(p1, 0xc010), 0x5a);
    CHECK_EQ(bus_read(p2, 0xc010), 0xee);
    CHECK_EQ(bus_read(main, 0xc000), 0xa1);
    CHECK_EQ(bus_read(main, 0xc001), 0xa2);
    CHECK_EQ(bus_read(p1, 0xc000), 0x31);
    CHECK_EQ(bus_read(p1, 0xc001), 0x32);
    CHECK_EQ(bus_read(p2, 0xc000), 0xa1);
    CHECK_EQ(bus_read(p2, 0xc001), 0xa2);

    CHECK_EQ(gb_serial_disconnect(main), 1);
    CHECK_EQ(gb_serial_disconnect(nullptr), 0);
    gb_destroy(extra);
    gb_destroy(p2);
    gb_destroy(p1);
    gb_destroy(main);
}
