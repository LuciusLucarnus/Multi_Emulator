#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <initializer_list>
#include <string>
#include <vector>

#include "polycore/gb/cartridge.hpp"
#include "polycore/gb/cpu.hpp"
#include "polycore/gb/gameboy.hpp"
#include "test_bus.hpp"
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

void run_until_serial(GameBoy& gb, const std::string& marker, int max_frames = 20) {
    for (int i = 0; i < max_frames; ++i) {
        if (serial_string(gb).find(marker) != std::string::npos) break;
        gb.run_frame();
    }
}

uint32_t fnv1a(const uint8_t* data, size_t len) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < len; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
}

std::vector<uint8_t> make_cart_rom(size_t size, uint8_t cart_type, uint8_t rom_code,
                                   uint8_t ram_code, const std::string& title) {
    std::vector<uint8_t> rom(size, 0xFF);
    if (size >= 0x150) {
        rom[0x100] = 0x00;
        rom[0x101] = 0xC3;
        rom[0x102] = 0x50;
        rom[0x103] = 0x01;
        for (int i = 0; i < 16; ++i) rom[0x134 + i] = 0;
        for (size_t i = 0; i < title.size() && i < 15; ++i) {
            rom[0x134 + i] = static_cast<uint8_t>(title[i]);
        }
        rom[0x147] = cart_type;
        rom[0x148] = rom_code;
        rom[0x149] = ram_code;
        uint8_t sum = 0;
        for (size_t a = 0x134; a <= 0x14C; ++a) sum = static_cast<uint8_t>(sum - rom[a] - 1);
        rom[0x14D] = sum;
    }
    return rom;
}

struct PpuFixture {
    TestIrqSink irq;
    PPU ppu{&irq};

    explicit PpuFixture(bool cgb = false, bool compat = false) {
        ppu.reset(cgb, compat);
        irq.clear();
    }
};

// Tile 1 = all pixels colour 1; tile 0 and tile 0xFF stay transparent/zero.
// One sprite at OAM[0] covers screen x 0..7 on lines 0..7.
void configure_sprite_scene(PpuFixture& f) {
    f.ppu.write_reg(0x40, 0x00);  // LCD off
    for (int i = 0; i < 40; ++i) {
        f.ppu.write_oam(uint16_t(i * 4 + 0), 0);
        f.ppu.write_oam(uint16_t(i * 4 + 1), 0);
        f.ppu.write_oam(uint16_t(i * 4 + 2), 0);
        f.ppu.write_oam(uint16_t(i * 4 + 3), 0);
    }
    f.ppu.write_oam(0, 16);
    f.ppu.write_oam(1, 8);
    f.ppu.write_oam(2, 1);
    f.ppu.write_oam(3, 0);
    for (int i = 0; i < 16; ++i) {
        f.ppu.write_vram(uint16_t(0x8010 + i), 0);  // clear tile 1
        f.ppu.write_vram(uint16_t(0x8000 + i), 0);
        f.ppu.write_vram(uint16_t(0x8000 + 0xFF * 16 + i), 0);
    }
    for (int row = 0; row < 8; ++row) {
        f.ppu.write_vram(uint16_t(0x8010 + row * 2), 0xFF);  // low plane
        f.ppu.write_vram(uint16_t(0x8010 + row * 2 + 1), 0x00);
    }
    f.ppu.write_reg(0x47, 0xE4);
    f.ppu.write_reg(0x48, 0xE4);
    f.ppu.write_reg(0x49, 0xE4);
    f.ppu.write_reg(0x40, 0x93);  // LCD on, BG + OBJ on, 8000 tile data
    f.irq.clear();
}

// Loads dmg_basic, turns the LCD off, writes `code` to WRAM at `pc` and puts
// the CPU into a clean post-boot register state.
struct GbCpuFixture {
    GameBoy gb;

    bool load(const std::vector<uint8_t>& rom, std::initializer_list<uint8_t> code,
              uint16_t pc = 0xC000) {
        std::string err;
        if (!gb.load_rom(rom, &err)) return false;
        gb.ppu().write_reg(0x40, 0x00);
        gb.write(0xFF00, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        uint16_t a = pc;
        for (uint8_t b : code) gb.write(a++, b);
        CPU& c = gb.cpu();
        c.pc = pc;
        c.sp = 0xFFFE;
        c.a = 0;
        c.ime = false;
        c.ei_pending = false;
        c.halted = false;
        c.halt_bug = false;
        c.stop_halt = false;
        c.stop_wait = 0;
        return true;
    }
};

// Bus that records the exact M-cycle tick of the stack writes and the IF
// acknowledge during interrupt dispatch.
struct LatencyBus : TestBus {
    int write_ticks[2] = {-1, -1};
    int writes = 0;
    int ack_tick = -1;

    void write(uint16_t addr, uint8_t value) override {
        if (writes < 2) write_ticks[writes] = ticks;
        ++writes;
        TestBus::write(addr, value);
    }
    void acknowledge_interrupt(uint8_t bit) override {
        ack_tick = ticks;
        TestBus::acknowledge_interrupt(bit);
    }
};

}  // namespace

// ---------------------------------------------------------------------------
// 1) OAM DMA: exact duration, bus conflicts, restart, PPU and HDMA interaction
// ---------------------------------------------------------------------------

GB_TEST(round15_oam_dma_exact_duration_host_and_cpu) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    // Host-triggered write: 1 startup M-cycle + 160 transfer M-cycles = 161.
    {
        GameBoy gb;
        std::string err;
        CHECK(gb.load_rom(rom, &err));
        gb.ppu().write_reg(0x40, 0x00);
        for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xC200 + i), uint8_t(0x40 + i));
        for (int i = 0; i < 160; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);

        gb.write(0xFF46, 0xC2);
        CHECK(!gb.oam_dma_active());
        CHECK_EQ(int(gb.read(0x8000)), 0x00);  // LCD off: VRAM is directly readable
        gb.write(0x8000, 0x11);
        CHECK_EQ(int(gb.read(0x8000)), 0x11);  // bus free during startup delay
        gb.tick();                             // startup cycle
        CHECK(gb.oam_dma_active());
        CHECK(gb.ppu().oam_dma_active());
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0xEE);
        gb.tick();  // byte 0
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0x40);
        CHECK_EQ(int(gb.ppu().read_oam(1)), 0xEE);
        for (int i = 0; i < 158; ++i) gb.tick();
        CHECK(gb.oam_dma_active());  // 160 ticks after the write: last byte pending
        CHECK_EQ(int(gb.ppu().read_oam(158)), 0x40 + 158);
        CHECK_EQ(int(gb.ppu().read_oam(159)), 0xEE);
        gb.tick();  // 161st tick: byte 159
        CHECK(!gb.oam_dma_active());
        CHECK(!gb.ppu().oam_dma_active());
        CHECK_EQ(int(gb.ppu().read_oam(159)), 0x40 + 159);
        for (int i = 0; i < 160; ++i) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), 0x40 + i);
        }
    }

    // CPU-triggered LDH ($FF46),A: after the instruction there is 1 setup
    // M-cycle and then 160 transfer M-cycles (161 NOP steps).
    {
        GameBoy gb;
        std::string err;
        CHECK(gb.load_rom(rom, &err));
        gb.ppu().write_reg(0x40, 0x00);
        for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xC200 + i), uint8_t(0x10 + i));
        for (int i = 0; i < 160; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        // FF80: LDH ($46),A ; LD B,40 ; loop: DEC B ; JR NZ,loop ; JR $
        const uint8_t hram_code[] = {0xE0, 0x46, 0x06, 0x28, 0x05, 0x20, 0xFD, 0x18, 0xFE};
        for (int i = 0; i < 9; ++i) gb.write(uint16_t(0xFF80 + i), hram_code[i]);
        gb.write(0xFF00, 0x30);
        CPU& c = gb.cpu();
        c.pc = 0xFF80;
        c.sp = 0xFFFE;
        c.a = 0xC2;
        c.ime = false;
        c.ei_pending = false;
        c.halted = false;
        c.halt_bug = false;
        c.stop_halt = false;
        c.stop_wait = 0;

        CHECK_EQ(gb.step_instruction(), 12);  // LDH (a8),A = 3 M-cycles
        CHECK(!gb.oam_dma_active());          // setup cycle still pending
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0xEE);
        // LD B,40 lasts 2 M-cycles: setup + byte 0.
        CHECK_EQ(gb.step_instruction(), 8);
        CHECK(gb.oam_dma_active());
        CHECK(gb.ppu().oam_dma_active());
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0x10);
        CHECK_EQ(int(gb.ppu().read_oam(1)), 0xEE);
        int cycles_after_ldh = 8;
        // 39 taken iterations x (DEC B 1 M + JR NZ 3 M) = 156 M-cycles.
        for (int i = 0; i < 39; ++i) {
            CHECK_EQ(gb.step_instruction(), 4);
            CHECK_EQ(gb.step_instruction(), 12);
            CHECK(gb.oam_dma_active());
            cycles_after_ldh += 16;
        }
        CHECK_EQ(cycles_after_ldh, (2 + 156) * 4);
        CHECK_EQ(int(gb.ppu().read_oam(156)), 0x10 + 156);
        CHECK_EQ(int(gb.ppu().read_oam(157)), 0xEE);
        CHECK_EQ(gb.step_instruction(), 4);  // final DEC B: byte 157
        CHECK(gb.oam_dma_active());
        CHECK_EQ(int(gb.ppu().read_oam(157)), 0x10 + 157);
        CHECK_EQ(int(gb.ppu().read_oam(158)), 0xEE);
        cycles_after_ldh += 4;
        CHECK_EQ(gb.step_instruction(), 8);  // final JR NZ not taken: bytes 158,159
        CHECK(!gb.oam_dma_active());
        CHECK(!gb.ppu().oam_dma_active());
        cycles_after_ldh += 8;
        CHECK_EQ(cycles_after_ldh, (1 + 160) * 4);  // 1 setup + 160 transfer M-cycles
        CHECK_EQ(int(gb.ppu().read_oam(158)), 0x10 + 158);
        CHECK_EQ(int(gb.ppu().read_oam(159)), 0x10 + 159);
        CHECK_EQ(int(gb.read(0xFF46)), 0xC2);
    }
}

GB_TEST(round15_oam_dma_restart_cancel) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GameBoy gb;
    std::string err;
    CHECK(gb.load_rom(rom, &err));
    gb.ppu().write_reg(0x40, 0x00);
    for (int i = 0; i < 160; ++i) {
        gb.write(uint16_t(0xC200 + i), uint8_t(0x10 + i));
        gb.write(uint16_t(0xC300 + i), uint8_t(0x80 + i));
    }
    gb.write(0xFF46, 0xC2);
    gb.tick();  // startup
    for (int i = 0; i < 10; ++i) gb.tick();
    CHECK(gb.oam_dma_active());
    CHECK_EQ(int(gb.ppu().read_oam(0)), 0x10);
    CHECK_EQ(int(gb.ppu().read_oam(9)), 0x19);
    CHECK_EQ(int(gb.ppu().read_oam(10)), 0x00);

    // Writing FF46 during the active transfer is allowed on DMG and cancels
    // the old source, starting a new 1 setup + 160 M-cycle transfer. Mooneye
    // oam_dma_restart: the OAM/bus lock stays asserted during the setup cycle
    // after a restart (only a fresh start leaves M1 accessible).
    gb.write(0xFF46, 0xC3);
    CHECK(gb.oam_dma_active());
    CHECK(gb.ppu().oam_dma_active());
    CHECK_EQ(int(gb.read(0xFF46)), 0xC3);
    CHECK_EQ(int(gb.read(0x8000)), 0xFF);  // bus still blocked during restart setup
    gb.tick();  // new startup cycle: still restarting, still locked
    CHECK(gb.oam_dma_active());
    CHECK(gb.ppu().oam_dma_active());
    CHECK_EQ(int(gb.read(0xFE00)), 0xFF);  // OAM locked through the warmup
    CHECK_EQ(int(gb.ppu().read_oam(0)), 0x10);  // old partial data still there
    gb.tick();  // new source byte 0
    CHECK_EQ(int(gb.ppu().read_oam(0)), 0x80);
    // The old transfer must not resume or interleave: all 160 bytes come from C3.
    for (int i = 0; i < 159; ++i) gb.tick();
    CHECK(!gb.oam_dma_active());
    for (int i = 0; i < 160; ++i) {
        CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), uint8_t(0x80 + i));
    }
}

GB_TEST(round15_oam_dma_bus_conflict_cgb_and_ppu_visibility) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    // CGB bus separation: WRAM source blocks WRAM/OAM, leaves ROM/VRAM/IO.
    {
        GameBoy gb;
        std::string err;
        CHECK(gb.load_rom(rom, &err));
        CHECK(gb.is_cgb());
        gb.ppu().write_reg(0x40, 0x00);
        for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xC200 + i), uint8_t(i));
        gb.write(0x8000, 0x00);
        gb.write(0xFF47, 0xE4);
        gb.write(0xFF46, 0xC2);
        gb.tick();
        CHECK(gb.oam_dma_active());
        CHECK_EQ(int(gb.read(0xC200)), 0xFF);  // WRAM bus conflict
        gb.write(0xC201, 0xAA);                // dropped
        CHECK_EQ(int(gb.read(0xC201)), 0xFF);
        CHECK_EQ(int(gb.read(0x0100)), int(rom[0x0100]));  // ROM accessible
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);              // OAM destination blocked
        gb.write(0x8000, 0x5A);                            // VRAM accessible
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);
        gb.write(0xFF47, 0x1B);                            // IO accessible
        CHECK_EQ(int(gb.read(0xFF47)), 0x1B);
        gb.write(0xFF80, 0x77);                            // HRAM accessible
        CHECK_EQ(int(gb.read(0xFF80)), 0x77);
        CHECK_EQ(int(gb.read(0xFF46)), 0xC2);
        for (int i = 0; i < 160; ++i) gb.tick();
        CHECK(!gb.oam_dma_active());
        for (int i = 0; i < 160; ++i) CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), i);
        CHECK_EQ(int(gb.read(0xC201)), 0x01);  // dropped write never landed
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);
    }

    // CGB VRAM source: only VRAM/OAM conflict, cartridge/WRAM/IO remain usable.
    {
        GameBoy gb;
        std::string err;
        CHECK(gb.load_rom(rom, &err));
        gb.ppu().write_reg(0x40, 0x00);
        for (int i = 0; i < 160; ++i) gb.write(uint16_t(0x8000 + i), uint8_t(0x30 + i));
        gb.write(0xC300, 0x66);
        gb.write(0xFF46, 0x80);
        gb.tick();
        CHECK_EQ(int(gb.read(0x8000)), 0xFF);
        gb.write(0x8001, 0xAA);
        CHECK_EQ(int(gb.read(0x8001)), 0xFF);
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);
        CHECK_EQ(int(gb.read(0x0100)), int(rom[0x0100]));
        CHECK_EQ(int(gb.read(0xC300)), 0x66);
        gb.write(0xC300, 0x77);
        CHECK_EQ(int(gb.read(0xC300)), 0x77);
        for (int i = 0; i < 160; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0x30);
        CHECK_EQ(int(gb.ppu().read_oam(159)), 0xCF);
        CHECK_EQ(int(gb.read(0x8001)), 0x31);  // source unchanged
    }

    // CGB cartridge ROM source: ROM/OAM conflict, WRAM/VRAM/IO accessible.
    {
        GameBoy gb;
        std::string err;
        CHECK(gb.load_rom(rom, &err));
        gb.ppu().write_reg(0x40, 0x00);
        gb.write(0xC300, 0x44);
        gb.write(0xFF46, 0x00);
        gb.tick();
        CHECK_EQ(int(gb.read(0x0000)), 0xFF);
        CHECK_EQ(int(gb.read(0x0100)), 0xFF);
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);
        CHECK_EQ(int(gb.read(0xC300)), 0x44);
        CHECK_EQ(int(gb.read(0x8000)), 0x00);  // VRAM zero still readable
        for (int i = 0; i < 160; ++i) gb.tick();
        for (int i = 0; i < 160; ++i) CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), int(rom[i]));
    }

    // PPU view of OAM DMA: mode 2 skips all sprites, mode 3 corrupts sprites
    // already selected during mode 2 (tile/attr read as 0xFF).
    {
        PpuFixture f;
        configure_sprite_scene(f);
        f.ppu.tick(456);
        CHECK(f.ppu.pixel(0, 0) != f.ppu.pixel(8, 0));  // visible sprite
    }
    {
        PpuFixture f;
        configure_sprite_scene(f);
        f.ppu.set_oam_dma_active(true);
        f.ppu.tick(100);
        CHECK_EQ(f.ppu.mode(), 3);
        CHECK_EQ(f.ppu.line_sprite_count(), 0);
        f.ppu.set_oam_dma_active(false);
        f.ppu.tick(356);  // finish line 0, enter line 1
        f.ppu.tick(100);
        CHECK_EQ(f.ppu.line(), 1);
        CHECK_EQ(f.ppu.line_sprite_count(), 1);
        f.ppu.tick(356);
        CHECK(f.ppu.pixel(0, 1) != f.ppu.pixel(8, 1));
        CHECK(f.ppu.pixel(0, 0) == f.ppu.pixel(8, 0));  // line 0 hidden
    }
    {
        PpuFixture f;
        configure_sprite_scene(f);
        f.ppu.tick(80);  // mode 2 finished, sprite selected
        CHECK_EQ(f.ppu.mode(), 3);
        CHECK_EQ(f.ppu.line_sprite_count(), 1);
        f.ppu.set_oam_dma_active(true);  // DMA starts during mode 3
        f.ppu.tick(20);
        CHECK_EQ(f.ppu.sprite_fetch_count(), 1);
        CHECK_EQ(f.ppu.last_sprite_fetch_oam(), 0);
        f.ppu.set_oam_dma_active(false);
        f.ppu.tick(356);
        CHECK(f.ppu.pixel(0, 0) == f.ppu.pixel(8, 0));  // corrupted tile transparent
    }
}

GB_TEST(round15_oam_dma_mid_hblank_ppu_hiding) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GameBoy gb;
    std::string err;
    CHECK(gb.load_rom(rom, &err));
    gb.ppu().write_reg(0x40, 0x00);
    for (int i = 0; i < 40; ++i) {
        gb.ppu().write_oam(uint16_t(i * 4 + 0), 0);
        gb.ppu().write_oam(uint16_t(i * 4 + 1), 0);
        gb.ppu().write_oam(uint16_t(i * 4 + 2), 0);
        gb.ppu().write_oam(uint16_t(i * 4 + 3), 0);
    }
    gb.ppu().write_oam(0, 16);
    gb.ppu().write_oam(1, 8);
    gb.ppu().write_oam(2, 1);
    gb.ppu().write_oam(3, 0);
    for (int i = 0; i < 16; ++i) gb.ppu().write_vram(uint16_t(0x8010 + i), 0);
    for (int row = 0; row < 8; ++row) {
        gb.ppu().write_vram(uint16_t(0x8010 + row * 2), 0xFF);
        gb.ppu().write_vram(uint16_t(0x8010 + row * 2 + 1), 0x00);
    }
    gb.ppu().write_reg(0x47, 0xE4);
    gb.ppu().write_reg(0x48, 0xE4);
    gb.ppu().write_reg(0x49, 0xE4);
    // OAM DMA source: entry 0 is the same visible sprite, everything else off.
    std::vector<uint8_t> src(160, 0);
    src[0] = 16;
    src[1] = 8;
    src[2] = 1;
    src[3] = 0;
    for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xC200 + i), src[i]);
    gb.ppu().write_reg(0x40, 0x93);

    int guard = 0;
    while (!(gb.ppu().line() == 1 && gb.ppu().mode() == 0 && gb.ppu().dot() >= 280) &&
           guard++ < 5000) {
        gb.tick();
    }
    CHECK_EQ(gb.ppu().line(), 1);
    CHECK_EQ(gb.ppu().mode(), 0);
    CHECK(gb.ppu().dot() >= 280);
    const int start_line = gb.ppu().line();
    const int start_dot = gb.ppu().dot();

    gb.write(0xFF46, 0xC2);  // start mid-HBlank
    CHECK(!gb.oam_dma_active());
    gb.tick();  // setup M-cycle
    CHECK(gb.oam_dma_active());
    CHECK(gb.ppu().oam_dma_active());
    int ticks = 1;
    int line2_sprites = -1;
    while (gb.oam_dma_active() && ticks < 400) {
        gb.tick();
        ++ticks;
        if (gb.ppu().line() == 2 && gb.ppu().mode() == 3 && line2_sprites < 0) {
            line2_sprites = gb.ppu().line_sprite_count();
        }
    }
    CHECK_EQ(ticks, 161);
    CHECK_EQ(line2_sprites, 0);  // mode 2 on line 2 ran during active DMA
    const int abs_after = start_line * 456 + start_dot + 161 * 4;
    CHECK_EQ(gb.ppu().line(), abs_after / 456);
    CHECK_EQ(gb.ppu().dot(), abs_after % 456);

    // Line 3 scanned OAM entry 0 while the DMA still owned OAM (or just after
    // the scan slot): it stayed hidden. Line 4 (fully after completion) shows it.
    guard = 0;
    while (!(gb.ppu().line() == 3 && gb.ppu().mode() == 3) && guard++ < 1000) gb.tick();
    CHECK_EQ(gb.ppu().line(), 3);
    CHECK_EQ(gb.ppu().mode(), 3);
    CHECK_EQ(gb.ppu().line_sprite_count(), 0);
    guard = 0;
    while (!(gb.ppu().line() == 4 && gb.ppu().mode() == 3) && guard++ < 1000) gb.tick();
    CHECK_EQ(gb.ppu().line(), 4);
    CHECK_EQ(gb.ppu().line_sprite_count(), 1);
    while (gb.ppu().line() == 4) gb.tick();
    CHECK(gb.ppu().pixel(0, 4) != gb.ppu().pixel(8, 4));
    gb.ppu().write_reg(0x40, 0x00);  // LCD off for raw OAM readback
    CHECK_EQ(int(gb.ppu().read_oam(0)), 16);
    CHECK_EQ(int(gb.ppu().read_oam(2)), 1);
}

GB_TEST(round15_oam_dma_concurrent_with_hdma) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GameBoy gb;
    std::string err;
    CHECK(gb.load_rom(rom, &err));
    CHECK(gb.is_cgb());
    gb.ppu().write_reg(0x40, 0x00);
    for (int i = 0; i < 32; ++i) gb.write(uint16_t(0xC000 + i), uint8_t(0x30 + i));
    for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xC200 + i), uint8_t(i));
    for (int i = 0; i < 160; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);

    // Arm HBlank HDMA for 2 blocks with the LCD off: block 1 starts now and
    // block 2 waits for HBlank after the LCD is turned on.
    gb.write(0xFF51, 0xC0);
    gb.write(0xFF52, 0x00);
    gb.write(0xFF53, 0x98);
    gb.write(0xFF54, 0x00);
    gb.write(0xFF55, 0x81);
    CHECK_EQ(int(gb.read(0xFF55)), 0x01);  // active, 1 block remaining
    gb.write(0xFF46, 0xC2);                // OAM DMA while HDMA block 1 runs
    gb.tick();                              // OAM setup; HDMA startup skip
    CHECK(gb.oam_dma_active());
    for (int i = 0; i < 8; ++i) gb.tick();
    // After 9 ticks total: HDMA block 1 is done (9810 waits), OAM has 8 bytes.
    CHECK_EQ(int(gb.read(0xFF55)), 0x00);
    for (int i = 0; i < 16; ++i) CHECK_EQ(int(gb.read(0x9800 + i)), 0x30 + i);
    CHECK_EQ(int(gb.ppu().read_oam(7)), 7);
    // HDMA/OAM-DMA conflict (SameBoy memory.c): the HDMA byte from source
    // 0xC008 (0x38) is also written to OAM at source low byte 0x08 on the
    // matching dot phase, before OAM DMA itself reaches index 8.
    CHECK_EQ(int(gb.ppu().read_oam(8)), 0x38);
    for (int i = 0; i < 152; ++i) gb.tick();
    CHECK(!gb.oam_dma_active());
    for (int i = 0; i < 160; ++i) CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), i);
    CHECK_EQ(int(gb.read(0xFF55)), 0x00);  // block 2 still armed
    for (int i = 16; i < 32; ++i) CHECK_EQ(int(gb.read(0x9800 + i)), 0x00);

    gb.write(0xFF40, 0x91);  // LCD on -> HBlank triggers block 2
    int guard = 0;
    while ((gb.read(0xFF55) & 0x80) == 0 && guard++ < 5000) gb.tick();
    CHECK((gb.read(0xFF55) & 0x80) != 0);
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    for (int i = 16; i < 32; ++i) CHECK_EQ(int(gb.read(0x9800 + i)), 0x30 + i);
}

// ---------------------------------------------------------------------------
// 2) CPU edge cases: HALT bug, STOP, interrupt latency, EI delay, duplicate IRQ
// ---------------------------------------------------------------------------

GB_TEST(round15_cpu_halt_bug_with_open_ie_system) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    // IME=0, IE=0x04 open and IF=0x04 pending: HALT does not sleep and the
    // following INC A executes twice. No interrupt is acknowledged.
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0x76, 0x3C, 0x3C}));  // HALT; INC A; INC A
        f.gb.write(0xFFFF, 0x04);
        f.gb.write(0xFF0F, 0x04);
        f.gb.cpu().a = 0x01;
        CHECK_EQ(f.gb.step_instruction(), 4);
        CHECK(!f.gb.cpu().halted);
        CHECK(f.gb.cpu().halt_bug);
        CHECK(!f.gb.cpu().ime);
        CHECK_EQ(f.gb.cpu().pc, 0xC001);
        CHECK_EQ(f.gb.step_instruction(), 4);
        CHECK_EQ(int(f.gb.cpu().a), 0x02);
        CHECK_EQ(f.gb.cpu().pc, 0xC001);
        CHECK(!f.gb.cpu().halt_bug);
        CHECK_EQ(f.gb.step_instruction(), 4);
        CHECK_EQ(int(f.gb.cpu().a), 0x03);
        CHECK_EQ(f.gb.cpu().pc, 0xC002);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x04);
    }

    // Same registers but IF=0: HALT really sleeps, IO writes wake it normally
    // (without PC duplication) and the pending bit stays unacknowledged.
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0x76, 0x3C}));
        f.gb.write(0xFFFF, 0x04);
        f.gb.write(0xFF0F, 0x00);
        f.gb.cpu().a = 0x01;
        CHECK_EQ(f.gb.step_instruction(), 4);
        CHECK(f.gb.cpu().halted);
        CHECK(!f.gb.cpu().halt_bug);
        CHECK_EQ(f.gb.cpu().pc, 0xC001);
        CHECK_EQ(f.gb.step_instruction(), 4);  // remains halted
        f.gb.write(0xFF0F, 0x04);              // timer flag rises
        CHECK_EQ(f.gb.step_instruction(), 4);  // wake and execute INC A in one step
        CHECK(!f.gb.cpu().halted);
        CHECK_EQ(f.gb.cpu().pc, 0xC002);
        CHECK_EQ(int(f.gb.cpu().a), 0x02);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x04);
    }
}

GB_TEST(round15_cpu_stop_behaviour) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GbCpuFixture f;
    CHECK(f.load(rom, {0x10, 0x00, 0x3C}));  // STOP 0; INC A
    f.gb.write(0xFFFF, 0x05);                // VBlank + timer enabled
    f.gb.write(0xFF0F, 0x00);
    f.gb.cpu().ime = true;
    f.gb.cpu().a = 0x07;

    // A stale joypad edge from before STOP must be consumed by STOP.
    f.gb.write(0xFF00, 0x00);
    f.gb.set_buttons(buttons::kA);
    f.gb.set_buttons(0);
    f.gb.write(0xFF0F, 0x00);  // clear the edge's IF; the stale wake flag remains
    CHECK_EQ(f.gb.step_instruction(), 8);  // STOP opcode + padding
    CHECK(f.gb.stop_halted());
    CHECK(!f.gb.stop_switching());
    CHECK_EQ(f.gb.cpu().pc, 0xC002);
    CHECK_EQ(int(f.gb.timer().system_counter()), 0);  // STOP resets DIV

    // Timer and divider stay frozen; pending interrupts with IME=1 do not
    // wake or dispatch while STOP is active.
    f.gb.write(0xFF0F, 0x05);
    const uint32_t instr_before = f.gb.instruction_count();
    for (int i = 0; i < 20; ++i) {
        CHECK_EQ(f.gb.step_instruction(), 4);
        CHECK(f.gb.stop_halted());
        CHECK_EQ(f.gb.cpu().pc, 0xC002);
        CHECK_EQ(int(f.gb.timer().system_counter()), 0);
        CHECK_EQ(int(f.gb.cpu().a), 0x07);
    }
    CHECK_EQ(f.gb.instruction_count(), instr_before);
    CHECK_EQ(int(f.gb.read(0xFF0F) & 0x05), 0x05);

    // Only a fresh joypad edge wakes STOP; the interrupt is then serviced.
    f.gb.write(0xFF0F, 0x00);
    f.gb.write(0xFFFF, 0x10);
    f.gb.set_buttons(buttons::kA);
    CHECK_EQ(int(f.gb.read(0xFF0F) & 0x10), 0x10);
    CHECK_EQ(f.gb.step_instruction(), 4);  // wake-up step
    CHECK(!f.gb.stop_halted());
    CHECK_EQ(f.gb.cpu().pc, 0xC002);
    CHECK_EQ(f.gb.step_instruction(), 20);  // joypad interrupt dispatch
    CHECK_EQ(f.gb.cpu().pc, 0x0060);
    CHECK_EQ(int(f.gb.read(0xFF0F) & 0x10), 0x00);
    CHECK_EQ(int(f.gb.read(0xFFFD)), 0xC0);  // pushed return address C002
    CHECK_EQ(int(f.gb.read(0xFFFC)), 0x02);
    CHECK_EQ(int(f.gb.cpu().a), 0x07);       // INC A not reached yet
}

GB_TEST(round15_cpu_interrupt_latency_five_mcycles) {
    LatencyBus bus;
    CPU cpu{bus};
    cpu.reset(false);
    cpu.ime = true;
    cpu.pc = 0x1234;
    cpu.sp = 0xD000;
    bus.pending = 0x08;  // serial
    const int cycles = cpu.step();
    CHECK_EQ(cycles, 20);
    CHECK_EQ(bus.ticks, 5);
    CHECK_EQ(bus.ack_tick, 5);  // IF bit cleared at the end of the 5th M-cycle
    CHECK_EQ(bus.write_ticks[0], 2);  // high byte push during M-cycle 3
    CHECK_EQ(bus.write_ticks[1], 3);  // low byte push during M-cycle 4
    CHECK_EQ(bus.writes, 2);
    CHECK_EQ(cpu.pc, 0x0058);
    CHECK_EQ(cpu.sp, 0xCFFE);
    CHECK_EQ(int(bus.mem[0xCFFE]), 0x34);
    CHECK_EQ(int(bus.mem[0xCFFF]), 0x12);
    CHECK(!cpu.ime);
    CHECK_EQ(bus.pending, 0x00);
    CHECK_EQ(int(bus.acked), 0x08);

    // Same 20 T-cycles / 5 M-cycles in the full machine: timer counter moves
    // by exactly 20 T-cycles and IF is acknowledged only once.
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GbCpuFixture f;
    CHECK(f.load(rom, {0x00}));  // NOP at C000
    f.gb.write(0xFFFF, 0x04);
    f.gb.write(0xFF0F, 0x04);
    f.gb.cpu().ime = true;
    const uint16_t timer_before = f.gb.timer().system_counter();
    CHECK_EQ(f.gb.step_instruction(), 20);
    CHECK_EQ(f.gb.cpu().pc, 0x0050);
    CHECK_EQ(int(uint16_t(f.gb.timer().system_counter() - timer_before)), 20);
    CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x00);
    CHECK_EQ(int(f.gb.read(0xFFFF) & 0x04), 0x04);  // IE stays set
}

GB_TEST(round15_cpu_ei_delayed_irq_and_ei_halt) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    // EI ; NOP ; NOP with pending timer: EI and NOP execute, then the IRQ is
    // taken before the second NOP (return address = 0xC002).
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0xFB, 0x00, 0x00}));
        f.gb.write(0xFFFF, 0x04);
        f.gb.write(0xFF0F, 0x04);
        CHECK_EQ(f.gb.step_instruction(), 4);
        CHECK(!f.gb.cpu().ime);
        CHECK(f.gb.cpu().ei_pending);
        CHECK_EQ(f.gb.cpu().pc, 0xC001);
        CHECK_EQ(f.gb.step_instruction(), 4);
        CHECK(f.gb.cpu().ime);
        CHECK(!f.gb.cpu().ei_pending);
        CHECK_EQ(f.gb.cpu().pc, 0xC002);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x04);  // not yet acked
        const uint16_t timer_before = f.gb.timer().system_counter();
        CHECK_EQ(f.gb.step_instruction(), 20);
        CHECK_EQ(f.gb.cpu().pc, 0x0050);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x00);
        CHECK_EQ(int(f.gb.read(0xFFFD)), 0xC0);
        CHECK_EQ(int(f.gb.read(0xFFFC)), 0x02);
        CHECK_EQ(int(uint16_t(f.gb.timer().system_counter() - timer_before)), 20);
        CHECK(!f.gb.cpu().ime);
    }

    // EI ; DI cancels the delayed enable and skips the interrupt.
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0xFB, 0xF3, 0x3C}));
        f.gb.write(0xFFFF, 0x04);
        f.gb.write(0xFF0F, 0x04);
        CHECK_EQ(f.gb.step_instruction(), 4);  // EI
        CHECK_EQ(f.gb.step_instruction(), 4);  // DI
        CHECK(!f.gb.cpu().ime);
        CHECK(!f.gb.cpu().ei_pending);
        CHECK_EQ(f.gb.step_instruction(), 4);  // INC A runs
        CHECK_EQ(f.gb.cpu().pc, 0xC003);
        CHECK_EQ(int(f.gb.cpu().a), 0x01);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x04);
    }

    // EI ; HALT with a pending interrupt: the interrupt is serviced at once
    // and returns to the HALT (no HALT bug, no sleep).
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0xFB, 0x76, 0x3C}));
        f.gb.write(0xFFFF, 0x04);
        f.gb.write(0xFF0F, 0x04);
        CHECK_EQ(f.gb.step_instruction(), 4);  // EI
        CHECK_EQ(f.gb.step_instruction(), 4);  // HALT fetch
        CHECK(!f.gb.cpu().halted);
        CHECK(!f.gb.cpu().halt_bug);
        CHECK(f.gb.cpu().ime);
        CHECK_EQ(f.gb.cpu().pc, 0xC001);
        CHECK_EQ(f.gb.step_instruction(), 20);  // IRQ serviced
        CHECK_EQ(f.gb.cpu().pc, 0x0050);
        CHECK_EQ(int(f.gb.read(0xFFFD)), 0xC0);
        CHECK_EQ(int(f.gb.read(0xFFFC)), 0x01);  // returns to HALT
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x00);
        CHECK(!f.gb.cpu().ime);
    }
}

GB_TEST(round15_duplicate_irq_on_one_edge) {
    // Joypad edge unit check: pressing all 8 buttons at once is one edge/IRQ;
    // holding them produces no further requests.
    {
        TestIrqSink irq;
        Joypad j(&irq);
        j.write(0x00);
        irq.clear();
        j.set_buttons(0xFF);
        CHECK_EQ(int(j.read()), 0xC0);
        CHECK_EQ(irq.count, 1);
        CHECK_EQ(int(irq.bits), 1 << 4);
        CHECK(j.take_wake_edge());
        j.set_buttons(0xFF);
        j.set_buttons(0x0F);
        j.set_buttons(0xFF);
        CHECK_EQ(irq.count, 1);
        CHECK(!j.take_wake_edge());
    }

    // System check: one joypad IF request per falling edge; the CPU services
    // it once, and the held buttons cannot raise a second interrupt.
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GbCpuFixture f;
    CHECK(f.load(rom, {0x00}));  // NOP at C000
    f.gb.write(0xFFFF, 0x10);
    f.gb.write(0xFF0F, 0x00);
    f.gb.cpu().ime = true;
    f.gb.set_buttons(0xFF);  // all directions + buttons on one edge
    CHECK_EQ(int(f.gb.read(0xFF0F) & 0x1F), 0x10);
    CHECK_EQ(f.gb.step_instruction(), 20);
    CHECK_EQ(f.gb.cpu().pc, 0x0060);
    CHECK_EQ(int(f.gb.read(0xFF0F) & 0x1F), 0x00);
    CHECK(!f.gb.cpu().ime);

    // Re-arm execution in WRAM; held buttons must not request again.
    f.gb.cpu().pc = 0xC000;
    CHECK_EQ(f.gb.step_instruction(), 4);
    CHECK_EQ(int(f.gb.read(0xFF0F) & 0x1F), 0x00);
    f.gb.set_buttons(0xFF);  // no release, no new falling edge
    CHECK_EQ(int(f.gb.read(0xFF0F) & 0x1F), 0x00);

    // Release and press again: one new edge, one new IF request.
    f.gb.set_buttons(0x00);
    CHECK_EQ(int(f.gb.read(0xFF0F) & 0x1F), 0x00);
    f.gb.set_buttons(0xFF);
    CHECK_EQ(int(f.gb.read(0xFF0F) & 0x1F), 0x10);
    f.gb.cpu().ime = true;
    f.gb.cpu().pc = 0xC000;
    CHECK_EQ(f.gb.step_instruction(), 20);
    CHECK_EQ(f.gb.cpu().pc, 0x0060);
    CHECK_EQ(int(f.gb.read(0xFF0F) & 0x1F), 0x00);
}

// ---------------------------------------------------------------------------
// 3) Joypad: P1 write logic, all inputs at once, disconnected cable
// ---------------------------------------------------------------------------

GB_TEST(round15_joypad_p1_write_all_inputs_and_disconnected) {
    TestIrqSink irq;
    Joypad j(&irq);
    j.reset();
    CHECK_EQ(int(j.read()), 0xCF);  // both groups selected, all lines high
    CHECK_EQ(irq.count, 0);

    // Bits 4/5 latch active-low; bits 0-3 and 6-7 are ignored on write.
    j.write(0xFF);
    CHECK_EQ(int(j.read()), 0xFF);
    j.write(0x20);  // directions selected, action deselected
    CHECK_EQ(int(j.read()), 0xEF);
    j.write(0x10);  // actions selected, directions deselected
    CHECK_EQ(int(j.read()), 0xDF);
    j.write(0x4F);  // upper ignored bits + low nibble ones + both selected
    CHECK_EQ(int(j.read()), 0xCF);
    CHECK_EQ(irq.count, 0);

    // Disconnected cable: no button can pull a line low; changing the select
    // bits never creates an IRQ or a wake edge.
    for (uint8_t sel : {0x00, 0x10, 0x20, 0x30}) {
        j.write(sel);
        CHECK_EQ(int(j.read()), int(0xC0 | sel | 0x0F));
        CHECK_EQ(irq.count, 0);
        CHECK(!j.take_wake_edge());
    }

    // All four directions at once on the direction group -> one IRQ, P1=$E0.
    j.write(0x20);
    irq.clear();
    j.set_buttons(buttons::kRight | buttons::kLeft | buttons::kUp | buttons::kDown);
    CHECK_EQ(int(j.read()), 0xE0);
    CHECK_EQ(irq.count, 1);
    CHECK_EQ(int(irq.bits), 0x10);
    CHECK(j.take_wake_edge());
    // All four action buttons at once on the action group -> one IRQ, P1=$D0.
    j.set_buttons(0);
    irq.clear();
    j.write(0x10);
    j.set_buttons(buttons::kA | buttons::kB | buttons::kSelect | buttons::kStart);
    CHECK_EQ(int(j.read()), 0xD0);
    CHECK_EQ(irq.count, 1);
    CHECK_EQ(int(irq.bits), 0x10);

    // Both groups selected: all 8 at once -> P1=$C0, still exactly one IRQ.
    j.set_buttons(0);
    irq.clear();
    j.write(0x00);
    j.set_buttons(0xFF);
    CHECK_EQ(int(j.read()), 0xC0);
    CHECK_EQ(irq.count, 1);
    j.set_buttons(0xFF);
    CHECK_EQ(irq.count, 1);

    // Individual direction and action mapping.
    j.set_buttons(0);
    j.write(0x20);
    j.set_buttons(buttons::kRight);
    CHECK_EQ(int(j.read() & 0x0F), 0x0E);
    j.set_buttons(buttons::kLeft);
    CHECK_EQ(int(j.read() & 0x0F), 0x0D);
    j.set_buttons(buttons::kUp);
    CHECK_EQ(int(j.read() & 0x0F), 0x0B);
    j.set_buttons(buttons::kDown);
    CHECK_EQ(int(j.read() & 0x0F), 0x07);
    j.set_buttons(0);
    j.write(0x10);
    j.set_buttons(buttons::kA);
    CHECK_EQ(int(j.read() & 0x0F), 0x0E);
    j.set_buttons(buttons::kB);
    CHECK_EQ(int(j.read() & 0x0F), 0x0D);
    j.set_buttons(buttons::kSelect);
    CHECK_EQ(int(j.read() & 0x0F), 0x0B);
    j.set_buttons(buttons::kStart);
    CHECK_EQ(int(j.read() & 0x0F), 0x07);

    // Releasing all lines raises P1 and does not request an IRQ.
    j.take_wake_edge();  // consume the edges from the mapping presses
    j.set_buttons(0);
    irq.clear();
    CHECK_EQ(int(j.read()), 0xDF);
    CHECK_EQ(irq.count, 0);
    CHECK(!j.take_wake_edge());

    // Joypad state roundtrip keeps select, buttons and pending wake edge.
    j.write(0x00);
    j.set_buttons(buttons::kA | buttons::kDown);
    StateIO out;
    j.serialize(out);
    Joypad restored(&irq);
    StateIO in = StateIO::reader(out.take());
    restored.serialize(in);
    CHECK(in.ok());
    CHECK_EQ(int(restored.read()), int(j.read()));
    CHECK_EQ(int(restored.buttons()), int(j.buttons()));
    CHECK(restored.take_wake_edge());
}

// ---------------------------------------------------------------------------
// 4) MBC3 RTC: latch edge, halt, day 511 overflow, save-state running clock
// ---------------------------------------------------------------------------

GB_TEST(round15_rtc_latch_edge_halt_overflow_and_state) {
    const std::vector<uint8_t> rtc_rom =
        make_cart_rom(65536, 0x10, 0x01, 0x02, "MBC3RTC15");
    uint32_t fake_now = 1700000000u;
    Cartridge cart;
    std::string err;
    CHECK(cart.load(rtc_rom, &err));
    CHECK(cart.has_rtc());
    cart.rtc().set_time_source([&fake_now]() { return fake_now; });
    cart.rtc().reset();
    cart.write_control(0x0000, 0x0A);
    auto select = [&](uint8_t reg) { cart.write_control(0x4000, reg); };
    auto latch = [&]() {
        cart.write_control(0x6000, 0x00);
        cart.write_control(0x6000, 0x01);
    };
    auto read_rtc = [&](uint8_t reg) {
        select(reg);
        return cart.read_ram(0xA000);
    };

    // Latch triggers on the 0->1 edge of bit 0 only; higher bits and a
    // repeated 1 value do not latch.
    cart.write_control(0x6000, 0x02);  // bit 0 = 0
    fake_now += 5;
    cart.write_control(0x6000, 0x03);  // bit 0 0 -> 1: latch
    CHECK_EQ(int(read_rtc(0x08)), 5);
    fake_now += 7;
    cart.write_control(0x6000, 0x01);  // bit 0 already 1: no latch
    CHECK_EQ(int(read_rtc(0x08)), 5);
    cart.write_control(0x6000, 0x40);  // bit 0 = 0
    fake_now += 3;
    cart.write_control(0x6000, 0x41);  // bit 0 0 -> 1: latch (bit 6 ignored)
    CHECK_EQ(int(read_rtc(0x08)), 15);

    // Halt bit freezes the clock; saving/loading a halted RTC keeps it frozen.
    select(0x0C);
    cart.write_ram(0xA000, 0x40);  // halt
    CHECK(cart.rtc().halted());
    const uint32_t halted_seconds = cart.rtc().live_seconds();
    fake_now += 5000;
    CHECK_EQ(cart.rtc().live_seconds(), halted_seconds);
    latch();
    CHECK_EQ(int(read_rtc(0x08)), 15);
    CHECK_EQ(int(read_rtc(0x0C) & 0x40), 0x40);

    StateIO halt_out;
    cart.serialize(halt_out);
    const std::vector<uint8_t> halt_blob = halt_out.take();
    Cartridge restored;
    CHECK(restored.load(rtc_rom, &err));
    restored.rtc().set_time_source([&fake_now]() { return fake_now; });
    fake_now += 10000;  // time between save and load must not count
    StateIO halt_in = StateIO::reader(halt_blob);
    restored.serialize(halt_in);
    CHECK(halt_in.ok());
    CHECK(restored.rtc().halted());
    CHECK_EQ(restored.rtc().live_seconds(), halted_seconds);
    restored.write_control(0x0000, 0x0A);
    restored.write_control(0x4000, 0x0C);
    restored.write_ram(0xA000, 0x00);  // unhalt
    CHECK(!restored.rtc().halted());
    fake_now += 7;
    CHECK_EQ(restored.rtc().live_seconds(), halted_seconds + 7);

    // Day 511 wrap sets carry and wraps to day 0.
    cart.write_control(0x0000, 0x0A);
    select(0x08);
    cart.write_ram(0xA000, 0x00);
    select(0x09);
    cart.write_ram(0xA000, 0x00);
    select(0x0A);
    cart.write_ram(0xA000, 0x00);
    select(0x0B);
    cart.write_ram(0xA000, 0xFF);  // day low = 255
    select(0x0C);
    cart.write_ram(0xA000, 0x01);  // day bit 8 = 1 -> day 511, unhalted
    fake_now += 86400;             // exactly one day -> overflow past 511
    CHECK_EQ(int(cart.rtc().live_seconds()), 0);
    CHECK(cart.rtc().carry());
    latch();
    CHECK_EQ(int(read_rtc(0x08)), 0);
    CHECK_EQ(int(read_rtc(0x0B)), 0x00);
    CHECK_EQ(int(read_rtc(0x0C)), 0x80);  // day 0 + carry set

    // Clearing carry stays clear across a non-overflow step.
    select(0x0C);
    cart.write_ram(0xA000, 0x00);
    CHECK(!cart.rtc().carry());
    fake_now += 3600;
    latch();
    CHECK_EQ(int(read_rtc(0x0A)), 1);
    CHECK_EQ(int(read_rtc(0x0C)), 0x00);

    // 511 days + 2 days folds modulo 512 to day 1 and sets carry again.
    select(0x08);
    cart.write_ram(0xA000, 0x00);
    select(0x09);
    cart.write_ram(0xA000, 0x00);
    select(0x0A);
    cart.write_ram(0xA000, 0x00);
    select(0x0B);
    cart.write_ram(0xA000, 0xFF);
    select(0x0C);
    cart.write_ram(0xA000, 0x01);
    fake_now += 2u * 86400u;
    CHECK_EQ(int(cart.rtc().live_seconds()), 86400);
    CHECK(cart.rtc().carry());
    latch();
    CHECK_EQ(int(read_rtc(0x0B)), 1);
    CHECK_EQ(int(read_rtc(0x0C)), 0x80);

    // Running clock saved without a prior latch: serialize captures elapsed
    // host time, load restarts the count from load time, time between save
    // and load is not added.
    {
        const std::vector<uint8_t> rom =
            make_cart_rom(65536, 0x10, 0x01, 0x02, "MBC3RUN");
        uint32_t now = 1800000000u;
        Cartridge c;
        CHECK(c.load(rom, &err));
        c.rtc().set_time_source([&now]() { return now; });
        c.rtc().reset();
        now += 12345;  // running, never latched/read
        StateIO out;
        c.serialize(out);
        const std::vector<uint8_t> blob = out.take();
        CHECK_EQ(int(c.rtc().live_seconds()), 12345);
        now += 9999;  // elapsed between save and load: ignored

        Cartridge r;
        CHECK(r.load(rom, &err));
        r.rtc().set_time_source([&now]() { return now; });
        StateIO in = StateIO::reader(blob);
        r.serialize(in);
        CHECK(in.ok());
        CHECK_EQ(int(r.rtc().live_seconds()), 12345);
        now += 60;
        CHECK_EQ(int(r.rtc().live_seconds()), 12405);
        // Latching after load produces 3:26:45 (12405 s).
        r.write_control(0x0000, 0x0A);
        r.write_control(0x6000, 0x00);
        r.write_control(0x6000, 0x01);
        r.write_control(0x4000, 0x08);
        CHECK_EQ(int(r.read_ram(0xA000)), 45);
        r.write_control(0x4000, 0x09);
        CHECK_EQ(int(r.read_ram(0xA000)), 26);
        r.write_control(0x4000, 0x0A);
        CHECK_EQ(int(r.read_ram(0xA000)), 3);
    }
}

GB_TEST(round15_rtc_running_clock_system_save_state) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc3_rtc_test.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    uint32_t now = 1700000000u;
    GameBoy gb;
    std::string err;
    CHECK(gb.load_rom(rom, &err));
    CHECK(gb.cartridge().has_rtc());
    gb.cartridge().rtc().set_time_source([&now]() { return now; });
    gb.cartridge().rtc().reset();
    now += 3661;  // 1h 1m 1s running, no latch/read before saving
    const std::vector<uint8_t> blob = gb.save_state();
    CHECK(!blob.empty());
    CHECK_EQ(int(gb.cartridge().rtc().live_seconds()), 3661);
    now += 50000;  // host time between save and load

    GameBoy gb2;
    CHECK(gb2.load_rom(rom, &err));
    gb2.cartridge().rtc().set_time_source([&now]() { return now; });
    gb2.cartridge().rtc().reset();
    std::string load_err;
    CHECK(gb2.load_state(blob, &load_err));
    CHECK_EQ(int(gb2.cartridge().rtc().live_seconds()), 3661);
    now += 59;
    CHECK_EQ(int(gb2.cartridge().rtc().live_seconds()), 3720);
    gb2.cartridge().write_control(0x0000, 0x0A);
    gb2.cartridge().write_control(0x6000, 0x00);
    gb2.cartridge().write_control(0x6000, 0x01);
    gb2.cartridge().write_control(0x4000, 0x08);
    CHECK_EQ(int(gb2.cartridge().read_ram(0xA000)), 0);
    gb2.cartridge().write_control(0x4000, 0x09);
    CHECK_EQ(int(gb2.cartridge().read_ram(0xA000)), 2);
    gb2.cartridge().write_control(0x4000, 0x0A);
    CHECK_EQ(int(gb2.cartridge().read_ram(0xA000)), 1);
}

// ---------------------------------------------------------------------------
// 5) MBC5 rumble: dedicated motor state in save-states + legacy v5 fallback
// ---------------------------------------------------------------------------

GB_TEST(round15_mbc5_rumble_state_callback_and_legacy) {
    const std::vector<uint8_t> rom =
        make_cart_rom(131072, 0x1E, 0x02, 0x05, "MBC5RUM15");  // 64 KiB RAM
    const std::vector<uint8_t> plain =
        make_cart_rom(131072, 0x1B, 0x02, 0x05, "MBC5PLAIN");
    GameBoy gb;
    std::string err;
    CHECK(gb.load_rom(rom, &err));
    CHECK(gb.header().has_rumble);
    std::vector<bool> motor;
    gb.set_rumble_callback([&motor](bool on) { motor.push_back(on); });

    gb.write(0x0000, 0x0A);
    gb.write(0x4000, 0x03);  // RAM bank 3, motor off
    gb.write(0xA000, 0x3C);
    gb.write(0x4000, 0x0B);  // RAM bank 3, motor on
    CHECK(gb.rumble_active());
    CHECK_EQ(int(gb.cartridge().ram_bank_selected()), 3);
    CHECK_EQ(motor.size(), size_t(1));
    CHECK(motor[0]);
    CHECK_EQ(int(gb.read(0xA000)), 0x3C);
    gb.write(0xC123, 0x77);  // WRAM marker in the full blob

    const std::vector<uint8_t> blob_on = gb.save_state();
    CHECK(!blob_on.empty());
    gb.write(0x4000, 0x00);  // motor off, bank 0
    CHECK(!gb.rumble_active());
    CHECK(motor.size() >= 2 && !motor.back());

    // Restoring the motor-on state re-announces the motor output and restores
    // the dedicated motor field plus the RAM bank.
    motor.clear();
    std::string load_err;
    CHECK(gb.load_state(blob_on, &load_err));
    CHECK(gb.rumble_active());
    CHECK_EQ(int(gb.cartridge().ram_bank_selected()), 3);
    CHECK_EQ(motor.size(), size_t(1));
    CHECK(motor[0]);
    gb.write(0x4000, 0x00);
    CHECK_EQ(int(gb.read(0xA000)), 0x00);  // bank 0 was never written
    CHECK_EQ(motor.size(), size_t(2));
    CHECK(!motor[1]);

    // Saving with the motor off restores "off" and announces false once.
    const std::vector<uint8_t> blob_off = gb.save_state();
    gb.write(0x4000, 0x0B);
    CHECK(gb.rumble_active());
    motor.clear();
    CHECK(gb.load_state(blob_off, &load_err));
    CHECK(!gb.rumble_active());
    CHECK_EQ(motor.size(), size_t(1));
    CHECK(!motor[0]);
    CHECK_EQ(int(gb.cartridge().ram_bank_selected()), 0);

    // New v5 cartridge block appends one explicit motor byte for MBC5 rumble;
    // plain MBC5 keeps the old size.
    gb.write(0x4000, 0x0B);
    gb.write(0xC123, 0x77);
    StateIO new_out;
    gb.cartridge().serialize(new_out, false);
    StateIO leg_out;
    gb.cartridge().serialize(leg_out, true);
    const std::vector<uint8_t> new_cart = new_out.take();
    const std::vector<uint8_t> leg_cart = leg_out.take();
    CHECK_EQ(new_cart.size(), leg_cart.size() + 1);

    GameBoy plain_gb;
    CHECK(plain_gb.load_rom(plain, &err));
    StateIO plain_new;
    plain_gb.cartridge().serialize(plain_new, false);
    StateIO plain_leg;
    plain_gb.cartridge().serialize(plain_leg, true);
    CHECK_EQ(plain_new.size(), plain_leg.size());
    bool plain_cb = false;
    plain_gb.set_rumble_callback([&plain_cb](bool on) { plain_cb = on; });
    plain_gb.write(0x4000, 0x0B);
    CHECK(!plain_gb.rumble_active());
    CHECK_EQ(int(plain_gb.cartridge().ram_bank_selected()), 11);
    CHECK(!plain_cb);

    // Build a legacy v5 full blob: header + old cartridge block + the rest of
    // the body, then recompute the trailing FNV-1a checksum.
    const std::vector<uint8_t> full_new = gb.save_state();
    CHECK(full_new.size() > 24);
    std::vector<uint8_t> old_blob;
    old_blob.insert(old_blob.end(), full_new.begin(), full_new.begin() + 16);
    old_blob.insert(old_blob.end(), leg_cart.begin(), leg_cart.end());
    old_blob.insert(old_blob.end(), full_new.begin() + 16 + new_cart.size(),
                    full_new.end() - 4);
    const uint32_t sum = fnv1a(old_blob.data(), old_blob.size());
    for (int i = 0; i < 4; ++i) {
        old_blob.push_back(uint8_t((sum >> (i * 8)) & 0xFF));
    }
    CHECK_EQ(old_blob.size() + 1, full_new.size());

    GameBoy legacy_gb;
    CHECK(legacy_gb.load_rom(rom, &err));
    std::vector<bool> legacy_motor;
    legacy_gb.set_rumble_callback([&legacy_motor](bool on) { legacy_motor.push_back(on); });
    std::string legacy_err;
    CHECK(legacy_gb.load_state(old_blob, &legacy_err));
    CHECK(legacy_gb.rumble_active());  // derived from old RAM-bank bit 3
    CHECK_EQ(int(legacy_gb.cartridge().ram_bank_selected()), 3);
    CHECK_EQ(legacy_motor.size(), size_t(1));
    CHECK(legacy_motor[0]);
    CHECK_EQ(int(legacy_gb.read(0xC123)), 0x77);
    CHECK_EQ(int(legacy_gb.read(0xA000)), 0x3C);
}

// ---------------------------------------------------------------------------
// 6) New round-15 test ROMs
// ---------------------------------------------------------------------------

GB_TEST(round15_new_roms_system) {
    // DMG DMA corners: restart mid-transfer + VRAM-sourced DMA bus rules.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/dma_corners_test.gb");
        CHECK(!rom.empty());
        if (!rom.empty()) {
            GameBoy gb;
            std::string err;
            CHECK(gb.load_rom(rom, &err));
            run_until_serial(gb, "DMA2OK", 20);
            CHECK_MSG(serial_string(gb).find("DMA2OK") != std::string::npos, serial_string(gb));
            CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        }
    }
    // CGB DMA corners: OAM DMA concurrently with HBlank HDMA + CGB bus rules.
    {
        const std::vector<uint8_t> rom =
            read_file(rom_dir() + "/cgb_dma_corners_test.gb");
        CHECK(!rom.empty());
        if (!rom.empty()) {
            GameBoy gb;
            std::string err;
            CHECK(gb.load_rom(rom, &err));
            CHECK(gb.is_cgb());
            run_until_serial(gb, "CGBDOK", 20);
            CHECK_MSG(serial_string(gb).find("CGBDOK") != std::string::npos,
                      serial_string(gb));
            CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        }
    }
    // Joypad corners ROM: waits for all 8 buttons at once; partial input does
    // not pass, all 8 at once produces P1=$C0 and exactly one edge.
    {
        const std::vector<uint8_t> rom =
            read_file(rom_dir() + "/joypad_corners_test.gb");
        CHECK(!rom.empty());
        if (!rom.empty()) {
            GameBoy gb;
            std::string err;
            CHECK(gb.load_rom(rom, &err));
            gb.run_frame();
            CHECK(serial_string(gb).empty());  // disconnected checks passed, waiting
            gb.set_buttons(buttons::kA);
            gb.run_frame();
            CHECK(serial_string(gb).empty());  // not all 8 yet
            gb.set_buttons(0xFF);
            run_until_serial(gb, "JOY2OK", 5);
            CHECK_MSG(serial_string(gb).find("JOY2OK") != std::string::npos,
                      serial_string(gb));
            CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        }
    }
}
