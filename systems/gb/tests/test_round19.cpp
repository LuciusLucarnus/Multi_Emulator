// Round 19: exact HDMA/GDMA timing (HBlank free cycles, GDMA CPU stop,
// mid-run HDMA5 aborts/restarts, double speed), CGB VRAM-bank-1 attributes,
// palettes and BG/OBJ priority edge cases, MBC5 rumble event counter +
// save-state field, and legacy v5 / foreign-ROM save-state handling.
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/gb_adapter.hpp"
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

uint32_t fnv1a(const uint8_t* data, size_t len) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < len; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
}

// Minimal CGB ROM: JP 0x0100 at the entry point, so the CPU idles harmlessly
// while host tests drive HDMA/GDMA and the PPU tick by tick.
std::vector<uint8_t> idle_cgb_rom() {
    std::vector<uint8_t> rom(32768, 0xFF);
    rom[0x100] = 0x00;  // NOP
    rom[0x101] = 0xC3;  // JP 0x0100
    rom[0x102] = 0x00;
    rom[0x103] = 0x01;
    const char title[] = "ROUND19IDLE";
    for (size_t i = 0; i < sizeof(title) - 1; ++i) rom[0x134 + i] = uint8_t(title[i]);
    rom[0x143] = 0x80;
    rom[0x147] = 0x00;
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    return rom;
}

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

void run_until_serial(GameBoy& gb, size_t count, int max_frames = 30) {
    for (int i = 0; i < max_frames && gb.serial_log().size() < count; ++i) {
        gb.run_frame();
    }
}

// Advance ticks until the PPU reaches mode 0 on the given line (HBlank start).
void advance_to_mode0(GameBoy& gb, int line) {
    for (int guard = 0; guard < 5000; ++guard) {
        if (gb.ppu().line() == line && gb.ppu().mode() == 0) return;
        gb.tick();
    }
    CHECK_MSG(false, "PPU never reached the requested HBlank");
}

// Advance to the exact start of the next HBlank (mode 0, dot 252).
void advance_to_next_hblank(GameBoy& gb) {
    for (int guard = 0; guard < 5000; ++guard) {
        gb.tick();
        if (gb.ppu().mode() == 0 && gb.ppu().dot() == 252) return;
    }
    CHECK_MSG(false, "PPU never reached a fresh HBlank");
}

void write_hdma_regs(GameBoy& gb, uint16_t source, uint16_t dest) {
    gb.write(0xFF51, uint8_t(source >> 8));
    gb.write(0xFF52, uint8_t(source & 0xF0));
    gb.write(0xFF53, uint8_t(dest >> 8));
    gb.write(0xFF54, uint8_t(dest & 0xF0));
}

void fill_wram(GameBoy& gb, uint16_t base, int count, uint8_t first) {
    for (int i = 0; i < count; ++i) gb.write(uint16_t(base + i), uint8_t(first + i));
}

void fill_vram(GameBoy& gb, uint16_t vram_off, int count, uint8_t value) {
    for (int i = 0; i < count; ++i) {
        gb.ppu().write_vram_bank(0, uint16_t(vram_off + i), value);
    }
}

uint32_t cgb_color(uint16_t color) {
    const uint32_t r = color & 0x1F;
    const uint32_t g = (color >> 5) & 0x1F;
    const uint32_t b = (color >> 10) & 0x1F;
    const uint32_t r8 = (r << 3) | (r >> 2);
    const uint32_t g8 = (g << 3) | (g >> 2);
    const uint32_t b8 = (b << 3) | (b >> 2);
    return 0xFF000000u | (r8 << 16) | (g8 << 8) | b8;
}

uint32_t pixel(const GameBoy& gb, int x, int y) {
    return gb.framebuffer()[y * 160 + x];
}

// Load a round-19 CGB test ROM, wait for its serial marker and render three
// complete frames so the fixed picture is on screen (the first frame after
// LCD-on is blanked by the PPU).
bool load_and_render(GameBoy& gb, const std::string& name, const std::string& marker,
                     std::string* error) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/" + name);
    if (rom.empty()) {
        if (error) *error = "missing " + name + " (run `make roms` first)";
        return false;
    }
    if (!gb.load_rom(rom, error)) return false;
    run_until_serial(gb, marker.size());
    if (serial_string(gb) != marker) {
        if (error) *error = "serial mismatch: " + serial_string(gb);
        return false;
    }
    for (int i = 0; i < 3; ++i) gb.run_frame();
    if (gb.read(0xC010) != 0x5A) {
        if (error) *error = "0xC010 completion marker missing";
        return false;
    }
    return true;
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. HDMA/GDMA timing
// ---------------------------------------------------------------------------

// Normal speed: each 16-byte block takes exactly 8 M-cycles (32 base dots,
// 2 bytes per M-cycle) in HBlank mode. The block completes inside the 204-dot
// HBlank, the CPU executes freely for the rest of the HBlank, and the next
// block only starts at the next HBlank edge.
GB_TEST(round19_hdma_hblank_block_time_and_free_cycles) {
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(idle_cgb_rom(), &error), error);
    CHECK(gb.is_cgb());
    CHECK_EQ(gb.ppu().mode(), 2);
    fill_wram(gb, 0xC000, 32, 0x40);
    fill_vram(gb, 0x1800, 32, 0xEE);
    write_hdma_regs(gb, 0xC000, 0x9800);
    gb.write(0xFF55, 0x81);  // HBlank DMA, 2 blocks
    CHECK_EQ(int(gb.read(0xFF55)), 0x01);  // active, 2 blocks in progress
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0xEE);  // waits for HBlank

    advance_to_mode0(gb, 0);
    CHECK_EQ(gb.ppu().line(), 0);
    CHECK_EQ(gb.ppu().mode(), 0);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0xEE);  // starts next tick

    // Bytes advance 2 per M-cycle: after 7 ticks 14 bytes are copied.
    for (int k = 1; k <= 7; ++k) {
        gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + 2 * k - 2))),
                 0x40 + 2 * k - 2);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + 2 * k - 1))),
                 0x40 + 2 * k - 1);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + 2 * k))), 0xEE);
        CHECK_EQ(gb.ppu().mode(), 0);
    }
    CHECK_EQ(int(gb.read(0xFF55)), 0x01);  // first block not finished yet
    gb.tick();  // 8th M-cycle: 16 bytes copied, block done
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x180F)), 0x4F);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1810)), 0xEE);
    CHECK_EQ(int(gb.read(0xFF55)), 0x00);  // active, 1 block remaining
    CHECK_EQ(gb.ppu().mode(), 0);          // still inside the same HBlank
    CHECK_EQ(gb.ppu().line(), 0);

    // Free cycles: the CPU steps normally while the PPU is still in HBlank
    // and the second HDMA block waits for the next scanline.
    const uint32_t ic_before = gb.instruction_count();
    for (int i = 0; i < 5; ++i) {
        const int cycles = gb.step_instruction();
        CHECK(cycles > 0 && cycles < 40);  // plain JP, no 32-T HDMA stall
    }
    CHECK_EQ(gb.instruction_count(), ic_before + 5);
    CHECK_EQ(gb.ppu().mode(), 0);
    CHECK_EQ(gb.ppu().line(), 0);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1810)), 0xEE);

    advance_to_mode0(gb, 1);
    CHECK_EQ(gb.ppu().line(), 1);
    CHECK_EQ(gb.ppu().mode(), 0);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1810)), 0xEE);
    for (int k = 1; k <= 8; ++k) {
        gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1810 + 2 * k - 2))),
                 0x50 + 2 * k - 2);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1810 + 2 * k - 1))),
                 0x50 + 2 * k - 1);
        CHECK_EQ(gb.ppu().mode(), 0);
    }
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x181F)), 0x5F);
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);  // finished
    CHECK_EQ(int(gb.hdma_source()), 0xC020);
    CHECK_EQ(int(gb.hdma_dest()), 0x9820);
    CHECK_EQ(gb.ppu().mode(), 0);
}

// Normal speed GDMA: each 16-byte block takes 8 M-cycles (progressive 2 bytes
// per tick), and the CPU is paused at its bus access for the whole transfer.
GB_TEST(round19_gdma_block_time_and_cpu_stop) {
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(idle_cgb_rom(), &error), error);
    fill_wram(gb, 0xC000, 32, 0x10);
    fill_vram(gb, 0x1800, 32, 0xCC);
    write_hdma_regs(gb, 0xC000, 0x9800);
    gb.write(0xFF55, 0x01);  // GDMA, 2 blocks
    CHECK_EQ(int(gb.read(0xFF55)), 0x01);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0xCC);  // starts after access
    gb.tick();  // startup tick: still no bytes
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0xCC);
    CHECK_EQ(int(gb.read(0xFF55)), 0x01);
    for (int k = 1; k <= 8; ++k) {
        gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + 2 * k - 2))),
                 0x10 + 2 * k - 2);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + 2 * k - 1))),
                 0x10 + 2 * k - 1);
        if (k < 8) CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + 2 * k))), 0xCC);
    }
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x180F)), 0x1F);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1810)), 0xCC);  // block 2 just started
    CHECK_EQ(int(gb.read(0xFF55)), 0x00);  // active, second block pending
    for (int k = 1; k <= 8; ++k) {
        gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1810 + 2 * k - 2))),
                 0x20 + 2 * k - 2);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1810 + 2 * k - 1))),
                 0x20 + 2 * k - 1);
    }
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x181F)), 0x2F);
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    CHECK_EQ(int(gb.hdma_source()), 0xC020);
    CHECK_EQ(int(gb.hdma_dest()), 0x9820);

    // CPU stop: a 2-block GDMA stalls the first bus access for 16 M-cycles
    // (64 T-cycles) before the idle JP instruction completes.
    GameBoy cpu;
    CHECK_MSG(cpu.load_rom(idle_cgb_rom(), &error), error);
    fill_wram(cpu, 0xC000, 32, 0x80);
    fill_vram(cpu, 0x1800, 32, 0xEE);
    write_hdma_regs(cpu, 0xC000, 0x9800);
    cpu.write(0xFF55, 0x01);
    cpu.tick();  // startup tick
    CHECK_EQ(int(cpu.ppu().read_vram_bank(0, 0x1800)), 0xEE);
    const uint16_t pc_before = cpu.cpu().pc;
    const uint32_t ic_before = cpu.instruction_count();
    const int cycles = cpu.step_instruction();
    CHECK(cycles >= 64 + 4 && cycles <= 64 + 24);
    CHECK_EQ(int(cpu.ppu().read_vram_bank(0, 0x1800)), 0x80);
    CHECK_EQ(int(cpu.ppu().read_vram_bank(0, 0x181F)), 0x9F);
    CHECK_EQ(int(cpu.read(0xFF55)), 0xFF);
    CHECK(cpu.cpu().pc != pc_before);
    CHECK_EQ(cpu.instruction_count(), ic_before + 1);
    CHECK(cpu.step_instruction() > 0);
    CHECK_EQ(cpu.instruction_count(), ic_before + 2);
}

// Mid-run HDMA5 writes on an HBlank transfer: bit 7 = 0 aborts the block in
// flight and keeps the remaining block count plus current source/destination;
// later HBlanks do nothing. A bit 7 = 1 write restarts from there.
GB_TEST(round19_hdma_abort_mid_run_and_restart) {
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(idle_cgb_rom(), &error), error);
    fill_wram(gb, 0xC000, 64, 0x40);
    fill_vram(gb, 0x1800, 64, 0xEE);
    write_hdma_regs(gb, 0xC000, 0x9800);
    gb.write(0xFF55, 0x82);  // 3 blocks
    CHECK_EQ(int(gb.read(0xFF55)), 0x02);

    advance_to_mode0(gb, 0);
    for (int k = 0; k < 8; ++k) gb.tick();  // block 1 complete: 0x9800..0x980F
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x180F)), 0x4F);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1810)), 0xEE);
    CHECK_EQ(int(gb.read(0xFF55)), 0x01);  // active, 2 blocks left

    advance_to_mode0(gb, 1);
    gb.tick();  // 2 bytes into block 2
    gb.tick();  // 4 bytes into block 2
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1810)), 0x50);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1811)), 0x51);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1812)), 0x52);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1813)), 0x53);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1814)), 0xEE);
    CHECK_EQ(int(gb.hdma_source()), 0xC014);
    CHECK_EQ(int(gb.hdma_dest()), 0x9814);

    gb.write(0xFF55, 0x00);  // abort mid-block
    CHECK_EQ(int(gb.read(0xFF55)), 0x81);  // inactive, 1 block left
    CHECK_EQ(int(gb.hdma_source()), 0xC014);
    CHECK_EQ(int(gb.hdma_dest()), 0x9814);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1814)), 0xEE);

    // Several further HBlanks do not resume the aborted transfer.
    for (int i = 0; i < 600; ++i) gb.tick();
    CHECK_EQ(int(gb.read(0xFF55)), 0x81);
    CHECK_EQ(int(gb.hdma_source()), 0xC014);
    CHECK_EQ(int(gb.hdma_dest()), 0x9814);
    for (int i = 0; i < 64; ++i) {
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + i))),
                 i < 0x14 ? 0x40 + i : 0xEE);
    }

    // Restart from the current address in the next HBlank with bit 7 = 1.
    advance_to_next_hblank(gb);
    CHECK_EQ(gb.ppu().mode(), 0);
    gb.write(0xFF55, 0x81);  // restart, 2 blocks
    CHECK_EQ(int(gb.read(0xFF55)), 0x01);
    gb.tick();  // startup tick for an immediate mode-0 start
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1814)), 0xEE);
    for (int k = 1; k <= 8; ++k) {
        gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1814 + 2 * k - 2))),
                 0x54 + 2 * k - 2);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1814 + 2 * k - 1))),
                 0x54 + 2 * k - 1);
    }
    CHECK_EQ(int(gb.read(0xFF55)), 0x00);
    CHECK_EQ(int(gb.hdma_source()), 0xC024);
    CHECK_EQ(int(gb.hdma_dest()), 0x9824);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1823)), 0x63);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1824)), 0xEE);

    // Second restarted block at the following HBlank.
    for (int guard = 0; guard < 1000 && gb.read(0xFF55) != 0xFF; ++guard) gb.tick();
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x9824 - 0x8000)), 0x64);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x982F - 0x8000)), 0x6F);
    CHECK_EQ(int(gb.hdma_source()), 0xC034);
    CHECK_EQ(int(gb.hdma_dest()), 0x9834);
    // Bytes from before the abort are untouched.
    for (int i = 0; i < 20; ++i) {
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + i))), 0x40 + i);
    }
}

// A bit 7 = 1 write during an active block restarts immediately with the new
// length, continuing from the current source/destination pointer.
GB_TEST(round19_hdma_restart_mid_run_bit7_set) {
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(idle_cgb_rom(), &error), error);
    fill_wram(gb, 0xC000, 64, 0x40);
    fill_vram(gb, 0x1800, 64, 0xEE);
    write_hdma_regs(gb, 0xC000, 0x9800);
    gb.write(0xFF55, 0x81);  // 2 blocks
    advance_to_mode0(gb, 0);
    for (int k = 0; k < 8; ++k) gb.tick();
    CHECK_EQ(int(gb.read(0xFF55)), 0x00);  // block 1 done, active
    CHECK_EQ(int(gb.hdma_source()), 0xC010);
    CHECK_EQ(int(gb.hdma_dest()), 0x9810);

    advance_to_mode0(gb, 1);
    gb.tick();  // 2 bytes of block 2: source -> 0xC012, dest -> 0x9812
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1810)), 0x50);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1811)), 0x51);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1812)), 0xEE);
    CHECK_EQ(int(gb.hdma_source()), 0xC012);
    CHECK_EQ(int(gb.hdma_dest()), 0x9812);

    gb.write(0xFF55, 0x81);  // bit 7 = 1: restart with 2 blocks from here
    CHECK_EQ(int(gb.read(0xFF55)), 0x01);
    CHECK_EQ(int(gb.hdma_source()), 0xC012);
    CHECK_EQ(int(gb.hdma_dest()), 0x9812);
    gb.tick();  // startup tick
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1812)), 0xEE);
    for (int k = 1; k <= 8; ++k) {
        gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1812 + 2 * k - 2))),
                 0x52 + 2 * k - 2);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1812 + 2 * k - 1))),
                 0x52 + 2 * k - 1);
    }
    CHECK_EQ(int(gb.read(0xFF55)), 0x00);
    CHECK_EQ(int(gb.hdma_source()), 0xC022);
    CHECK_EQ(int(gb.hdma_dest()), 0x9822);
    for (int guard = 0; guard < 1000 && gb.read(0xFF55) != 0xFF; ++guard) gb.tick();
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x9822 - 0x8000)), 0x62);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x9831 - 0x8000)), 0x71);
    CHECK_EQ(int(gb.hdma_source()), 0xC032);
    CHECK_EQ(int(gb.hdma_dest()), 0x9832);
    // Already copied bytes remain intact.
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0x40);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1811)), 0x51);
}

// Double speed: PPU and HDMA stay on the base clock while each CPU M-cycle is
// only 2 base dots. One 16-byte block takes 16 CPU M-cycles (32 base dots),
// transferring 1 byte per tick; HBlank/GDMA block timing and mid-run aborts
// behave the same in wall-clock dots, with the CPU pause doubled in CPU cycles.
GB_TEST(round19_double_speed_hdma_and_gdma_timing) {
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(idle_cgb_rom(), &error), error);
    gb.ppu().write_reg(0x40, 0x00);  // LCD off for the speed switch
    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    finish_stop_wait(gb);
    CHECK(gb.double_speed());
    gb.ppu().write_reg(0x40, 0x91);  // LCD on: line 0, mode 2, dot 0
    CHECK_EQ(gb.ppu().line(), 0);
    CHECK_EQ(gb.ppu().mode(), 2);
    CHECK_EQ(gb.ppu().dot(), 0);

    fill_wram(gb, 0xC000, 48, 0x40);
    fill_vram(gb, 0x1800, 64, 0xEE);
    write_hdma_regs(gb, 0xC000, 0x9800);
    gb.write(0xFF55, 0x82);  // HBlank DMA, 3 blocks
    CHECK_EQ(int(gb.read(0xFF55)), 0x02);
    // 252 dots to mode 0 at 2 dots per double-speed tick = 126 ticks.
    for (int i = 0; i < 126; ++i) gb.tick();
    CHECK_EQ(gb.ppu().line(), 0);
    CHECK_EQ(gb.ppu().mode(), 0);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0xEE);  // starts next tick

    // 1 byte per tick: 15 ticks leave byte 16 untouched, tick 16 finishes.
    for (int k = 1; k <= 15; ++k) {
        gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + k - 1))), 0x40 + k - 1);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1800 + k))), 0xEE);
        CHECK_EQ(gb.ppu().mode(), 0);
    }
    gb.tick();
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x180F)), 0x4F);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1810)), 0xEE);
    CHECK_EQ(int(gb.read(0xFF55)), 0x01);  // active, second block pending
    CHECK_EQ(gb.ppu().mode(), 0);

    // Abort in the middle of block 2 (4 ticks = 4 bytes = 8 dots).
    advance_to_mode0(gb, 1);
    for (int k = 0; k < 4; ++k) gb.tick();
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1813)), 0x53);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1814)), 0xEE);
    CHECK_EQ(int(gb.hdma_source()), 0xC014);
    CHECK_EQ(int(gb.hdma_dest()), 0x9814);
    gb.write(0xFF55, 0x00);
    CHECK_EQ(int(gb.read(0xFF55)), 0x81);
    CHECK_EQ(int(gb.hdma_source()), 0xC014);
    CHECK_EQ(int(gb.hdma_dest()), 0x9814);
    for (int i = 0; i < 300; ++i) gb.tick();  // cross several double-speed lines
    CHECK_EQ(int(gb.read(0xFF55)), 0x81);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1814)), 0xEE);

    // Restart with 1 block in a fresh HBlank: startup tick, then 16 ticks.
    advance_to_next_hblank(gb);
    gb.write(0xFF55, 0x80);
    CHECK_EQ(int(gb.read(0xFF55)), 0x00);
    gb.tick();  // startup tick
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1814)), 0xEE);
    for (int k = 1; k <= 15; ++k) {
        gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1814 + k - 1))), 0x54 + k - 1);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t(0x1814 + k))), 0xEE);
    }
    gb.tick();
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1823)), 0x63);
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    CHECK_EQ(int(gb.hdma_source()), 0xC024);
    CHECK_EQ(int(gb.hdma_dest()), 0x9824);

    // GDMA in double speed: 1 byte per tick, 16 ticks per block; a 2-block
    // GDMA stalls the CPU for 32 M-cycles (128 T) at its first bus access.
    GameBoy gd;
    CHECK_MSG(gd.load_rom(idle_cgb_rom(), &error), error);
    gd.ppu().write_reg(0x40, 0x00);
    gd.write(0xFF4D, 0x01);
    gd.cpu_stop();
    finish_stop_wait(gd);
    CHECK(gd.double_speed());
    fill_wram(gd, 0xC000, 16, 0x90);
    fill_vram(gd, 0x1800, 16, 0xCC);
    write_hdma_regs(gd, 0xC000, 0x9800);
    gd.write(0xFF55, 0x00);  // GDMA, 1 block
    CHECK_EQ(int(gd.read(0xFF55)), 0x00);
    gd.tick();  // startup tick
    CHECK_EQ(int(gd.ppu().read_vram_bank(0, 0x1800)), 0xCC);
    for (int k = 1; k <= 15; ++k) {
        gd.tick();
        CHECK_EQ(int(gd.ppu().read_vram_bank(0, uint16_t(0x1800 + k - 1))), 0x90 + k - 1);
        CHECK_EQ(int(gd.ppu().read_vram_bank(0, uint16_t(0x1800 + k))), 0xCC);
    }
    gd.tick();
    CHECK_EQ(int(gd.ppu().read_vram_bank(0, 0x180F)), 0x9F);
    CHECK_EQ(int(gd.read(0xFF55)), 0xFF);
    CHECK_EQ(int(gd.hdma_source()), 0xC010);
    CHECK_EQ(int(gd.hdma_dest()), 0x9810);

    fill_wram(gd, 0xC100, 32, 0x80);
    fill_vram(gd, 0x1800, 32, 0xEE);
    write_hdma_regs(gd, 0xC100, 0x9800);
    gd.write(0xFF55, 0x01);  // GDMA, 2 blocks
    gd.tick();  // startup tick
    CHECK_EQ(int(gd.ppu().read_vram_bank(0, 0x1800)), 0xEE);
    const uint16_t pc_before = gd.cpu().pc;
    const uint32_t ic_before = gd.instruction_count();
    const int cycles = gd.step_instruction();
    CHECK(cycles >= 128 + 4 && cycles <= 128 + 24);
    CHECK_EQ(int(gd.ppu().read_vram_bank(0, 0x1800)), 0x80);
    CHECK_EQ(int(gd.ppu().read_vram_bank(0, 0x181F)), 0x9F);
    CHECK_EQ(int(gd.read(0xFF55)), 0xFF);
    CHECK(gd.cpu().pc != pc_before);
    CHECK_EQ(gd.instruction_count(), ic_before + 1);
}

// ---------------------------------------------------------------------------
// 2. CGB attributes, palettes and BG/OBJ priority (fixed-picture test ROMs)
// ---------------------------------------------------------------------------

GB_TEST(round19_cgb_attr_rom_pixels) {
    GameBoy gb;
    std::string error;
    CHECK_MSG(load_and_render(gb, "cgb_attr_test.gb", "CATOK", &error), error);
    CHECK(gb.is_cgb());
    CHECK_EQ(gb.ppu().lcdc() & 0x01, 0x01);

    const uint32_t black = cgb_color(0x0000);
    const uint32_t red = cgb_color(0x001F);
    const uint32_t green = cgb_color(0x03E0);
    const uint32_t blue = cgb_color(0x7C00);
    const uint32_t yellow = cgb_color(0x03FF);
    const uint32_t cyan = cgb_color(0x7FE0);
    const uint32_t magenta = cgb_color(0x7C1F);
    const uint32_t white = cgb_color(0x7FFF);

    // Cell 0: no attribute (BG palette 0, bank 0, L-shaped tile 1).
    CHECK_EQ(pixel(gb, 0, 0), red);
    CHECK_EQ(pixel(gb, 3, 0), red);
    CHECK_EQ(pixel(gb, 0, 3), green);
    CHECK_EQ(pixel(gb, 3, 3), blue);
    // Cell 1: attribute 0x01 selects BG palette 1 (yellow/cyan/magenta).
    CHECK_EQ(pixel(gb, 8, 0), yellow);
    CHECK_EQ(pixel(gb, 8, 3), cyan);
    CHECK_EQ(pixel(gb, 11, 3), magenta);
    // Cell 2: attribute 0x20 flips horizontally.
    CHECK_EQ(pixel(gb, 16, 0), red);
    CHECK_EQ(pixel(gb, 16, 3), blue);
    CHECK_EQ(pixel(gb, 23, 3), green);
    // Cell 3: attribute 0x40 flips vertically.
    CHECK_EQ(pixel(gb, 24, 0), green);
    CHECK_EQ(pixel(gb, 25, 0), blue);
    CHECK_EQ(pixel(gb, 24, 7), red);
    // Cell 4: attribute 0x09 uses bank 1 tile data (solid colour 2) and
    // palette 1 (colour 2 = cyan).
    CHECK_EQ(pixel(gb, 32, 0), cyan);
    CHECK_EQ(pixel(gb, 39, 7), cyan);
    // Cell 5: BG priority (0x80) hides the OBJ at x=40..47 over BG colours.
    CHECK_EQ(pixel(gb, 40, 0), red);
    CHECK_EQ(pixel(gb, 40, 3), green);
    CHECK_EQ(pixel(gb, 45, 3), blue);
    // Cell 6: no BG priority, the OBJ (white) wins over the BG tile.
    CHECK_EQ(pixel(gb, 48, 0), white);
    CHECK_EQ(pixel(gb, 55, 7), white);
    // Untouched map cells show BG palette 0 colour 0 (black).
    CHECK_EQ(pixel(gb, 56, 0), black);
    CHECK_EQ(pixel(gb, 159, 143), black);
}

GB_TEST(round19_cgb_palette_rom_pixels) {
    GameBoy gb;
    std::string error;
    CHECK_MSG(load_and_render(gb, "cgb_palette_test.gb", "CPALOK", &error), error);

    const uint16_t bg_colors[8][4] = {
        {0x0000, 0x001F, 0x03E0, 0x7C00},
        {0x03FF, 0x7FE0, 0x7C1F, 0x7FFF},
        {0x0010, 0x0020, 0x0100, 0x0200},
        {0x4000, 0x4010, 0x4200, 0x4210},
        {0x0400, 0x0420, 0x0820, 0x0C20},
        {0x1000, 0x1020, 0x1040, 0x1080},
        {0x2000, 0x2100, 0x2200, 0x2400},
        {0x5000, 0x501F, 0x53E0, 0x57E0},
    };
    const uint16_t obj_colors[8][4] = {
        {0x0000, 0x001F, 0x03E0, 0x7C00},
        {0x0000, 0x03FF, 0x7FE0, 0x7C1F},
        {0x0000, 0x7FFF, 0x0010, 0x0020},
        {0x0000, 0x0100, 0x0200, 0x4000},
        {0x0000, 0x4010, 0x4200, 0x4210},
        {0x0000, 0x0400, 0x0420, 0x0820},
        {0x0000, 0x0C20, 0x1000, 0x1020},
        {0x0000, 0x1040, 0x1080, 0x2000},
    };

    // All 8 BG palettes as 2-pixel-wide stripes per colour index in row 0.
    for (int p = 0; p < 8; ++p) {
        for (int k = 0; k < 4; ++k) {
            CHECK_EQ(pixel(gb, p * 8 + 3, k * 2 + 1), cgb_color(bg_colors[p][k]));
        }
    }
    CHECK_EQ(pixel(gb, 7, 1), cgb_color(bg_colors[0][0]));
    CHECK_EQ(pixel(gb, 8, 1), cgb_color(bg_colors[1][0]));

    // All 8 OBJ palettes as sprites at X = 0, 16, ..., 112, Y = 80..87.
    for (int p = 0; p < 8; ++p) {
        CHECK_EQ(pixel(gb, p * 16, 80), cgb_color(obj_colors[p][1]));
        CHECK_EQ(pixel(gb, p * 16, 82), cgb_color(obj_colors[p][2]));
        CHECK_EQ(pixel(gb, p * 16, 84), cgb_color(obj_colors[p][3]));
        CHECK_EQ(pixel(gb, p * 16 + 7, 84), cgb_color(obj_colors[p][3]));
        // Gaps between the 8-pixel sprites show the black background.
        if (p < 7) CHECK_EQ(pixel(gb, p * 16 + 8, 80), cgb_color(0x0000));
    }
    CHECK_EQ(pixel(gb, 120, 84), cgb_color(0x0000));
    CHECK_EQ(pixel(gb, 0, 100), cgb_color(0x0000));
    CHECK_EQ(pixel(gb, 159, 143), cgb_color(0x0000));
}

GB_TEST(round19_cgb_priority_rom_pixels) {
    GameBoy gb;
    std::string error;
    CHECK_MSG(load_and_render(gb, "cgb_priority_test.gb", "CPRI93", &error), error);
    CHECK_EQ(gb.ppu().lcdc() & 0x01, 0x01);

    const uint32_t black = cgb_color(0x0000);
    const uint32_t red = cgb_color(0x001F);     // BG palette 0 colour 1
    const uint32_t white = cgb_color(0x7FFF);   // OBJ palette 0 colour 1
    const uint32_t yellow = cgb_color(0x03FF);  // OBJ palette 1 colour 1

    // Row 0: BG/OBJ priority matrix over solid red cells.
    CHECK_EQ(pixel(gb, 0, 3), white);   // cell 0: BG prio 0, OBJ prio 0 -> OBJ
    CHECK_EQ(pixel(gb, 7, 3), white);
    CHECK_EQ(pixel(gb, 8, 3), red);     // cell 1: BG prio 1, OBJ prio 0 -> BG
    CHECK_EQ(pixel(gb, 15, 3), red);
    CHECK_EQ(pixel(gb, 16, 3), red);    // cell 2: BG prio 0, OBJ prio 1 -> BG
    CHECK_EQ(pixel(gb, 24, 3), red);    // cell 3: both priority -> BG
    // Cell 4: BG colour index 0 with priority set still loses to the OBJ.
    CHECK_EQ(pixel(gb, 32, 3), white);
    CHECK_EQ(pixel(gb, 39, 3), white);
    // OAM masking pair over black BG cells: OAM index 5 (x=48..55, white)
    // masks OAM index 6 (x=44..51, yellow) where they overlap (x=48..51).
    CHECK_EQ(pixel(gb, 44, 3), yellow);
    CHECK_EQ(pixel(gb, 47, 3), yellow);
    CHECK_EQ(pixel(gb, 48, 3), white);
    CHECK_EQ(pixel(gb, 51, 3), white);
    CHECK_EQ(pixel(gb, 52, 3), white);
    CHECK_EQ(pixel(gb, 55, 3), white);
    // Cell 7 is plain red BG without a sprite; cell 8 is black.
    CHECK_EQ(pixel(gb, 56, 3), red);
    CHECK_EQ(pixel(gb, 63, 3), red);
    CHECK_EQ(pixel(gb, 64, 3), black);

    // Row 2: BG visible; OAM index order pair: index 7 (x=56..63, white)
    // masks index 8 (x=50..57, yellow) on their overlap x=56..57.
    CHECK_EQ(pixel(gb, 0, 19), red);
    CHECK_EQ(pixel(gb, 49, 19), red);
    CHECK_EQ(pixel(gb, 50, 19), yellow);
    CHECK_EQ(pixel(gb, 55, 19), yellow);
    CHECK_EQ(pixel(gb, 56, 19), white);
    CHECK_EQ(pixel(gb, 57, 19), white);
    CHECK_EQ(pixel(gb, 58, 19), white);
    CHECK_EQ(pixel(gb, 63, 19), white);
    CHECK_EQ(pixel(gb, 64, 19), black);
}

GB_TEST(round19_cgb_priority_lcdc0_rom_pixels) {
    GameBoy gb;
    std::string error;
    CHECK_MSG(load_and_render(gb, "cgb_priority_lcdc0_test.gb", "CPRI92", &error), error);
    CHECK_EQ(gb.ppu().lcdc() & 0x01, 0x00);

    const uint32_t black = cgb_color(0x0000);
    const uint32_t red = cgb_color(0x001F);
    const uint32_t white = cgb_color(0x7FFF);
    const uint32_t yellow = cgb_color(0x03FF);

    // LCDC.0 = 0: both BG and OBJ priority bits are ignored; all sprites draw
    // above the BG, but the BG itself is still rendered (red cells stay red
    // where no sprite covers them).
    CHECK_EQ(pixel(gb, 0, 3), white);
    CHECK_EQ(pixel(gb, 8, 3), white);   // cell 1: OBJ wins despite BG prio
    CHECK_EQ(pixel(gb, 16, 3), white);  // cell 2: OBJ wins despite OBJ prio
    CHECK_EQ(pixel(gb, 24, 3), white);
    CHECK_EQ(pixel(gb, 32, 3), white);
    CHECK_EQ(pixel(gb, 44, 3), yellow);
    CHECK_EQ(pixel(gb, 48, 3), white);
    CHECK_EQ(pixel(gb, 52, 3), white);
    CHECK_EQ(pixel(gb, 55, 3), white);
    CHECK_EQ(pixel(gb, 56, 3), red);    // BG still visible
    CHECK_EQ(pixel(gb, 63, 3), red);
    CHECK_EQ(pixel(gb, 64, 3), black);
    CHECK_EQ(pixel(gb, 0, 19), red);
    CHECK_EQ(pixel(gb, 49, 19), red);
    CHECK_EQ(pixel(gb, 50, 19), yellow);
    CHECK_EQ(pixel(gb, 56, 19), white);
    CHECK_EQ(pixel(gb, 63, 19), white);
    CHECK_EQ(pixel(gb, 64, 19), black);
}

// ---------------------------------------------------------------------------
// 3. MBC5 rumble output: event counter, callbacks, unload, C API
// ---------------------------------------------------------------------------

GB_TEST(round19_mbc5_rumble_event_counter_events_and_unload) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/rumble_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (rumble_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.header().has_rumble);
    CHECK_EQ(gb.rumble_event_count(), 0u);
    CHECK(!gb.rumble_active());

    std::vector<bool> motor;
    gb.set_rumble_callback([&motor](bool on) { motor.push_back(on); });
    gb.write(0x0000, 0x0A);  // RAM enable
    gb.write(0x4000, 0x0B);  // RAM bank 3 + rumble on
    CHECK(gb.rumble_active());
    CHECK_EQ(gb.rumble_event_count(), 1u);
    CHECK_EQ(motor.size(), size_t(1));
    CHECK(motor[0]);

    // Writing the same output level again is not an event.
    gb.write(0x4000, 0x0B);
    CHECK_EQ(gb.rumble_event_count(), 1u);
    CHECK_EQ(motor.size(), size_t(1));

    gb.write(0x4000, 0x03);  // motor off, bank 3
    CHECK(!gb.rumble_active());
    CHECK_EQ(gb.rumble_event_count(), 2u);
    CHECK_EQ(motor.size(), size_t(2));
    CHECK(!motor[1]);

    gb.write(0x4000, 0x0B);  // motor on again
    CHECK(gb.rumble_active());
    CHECK_EQ(gb.rumble_event_count(), 3u);
    CHECK_EQ(motor.size(), size_t(3));
    CHECK(motor[2]);

    // Loading another ROM drops the cartridge: the motor stops and counts as
    // a real output change; the monotonic counter stays with the core.
    GameBoy unload;
    CHECK_MSG(unload.load_rom(rom, &error), error);
    std::vector<bool> unload_motor;
    unload.set_rumble_callback([&unload_motor](bool on) { unload_motor.push_back(on); });
    unload.write(0x4000, 0x0B);
    CHECK(unload.rumble_active());
    CHECK_EQ(unload.rumble_event_count(), 1u);
    CHECK_MSG(unload.load_rom(idle_cgb_rom(), &error), error);
    CHECK(!unload.rumble_active());
    CHECK_EQ(unload.rumble_event_count(), 2u);
    CHECK_EQ(unload_motor.size(), size_t(2));
    CHECK(unload_motor[0]);
    CHECK(!unload_motor[1]);
}

GB_TEST(round19_rumble_c_api_event_counter) {
    struct Log {
        int calls = 0;
        bool last = false;
    } log;
    auto callback = [](void* user, int active) {
        Log* l = static_cast<Log*>(user);
        ++l->calls;
        l->last = active != 0;
    };
    CHECK_EQ(gb_rumble_events(nullptr), 0u);
    GbCore* core = gb_create();
    CHECK(core != nullptr);
    if (!core) return;
    const std::string path = rom_dir() + "/rumble_test.gb";
    CHECK_EQ(gb_load_rom_file(core, path.c_str()), 1);
    CHECK_EQ(gb_rumble_events(core), 0u);
    CHECK_EQ(gb_rumble_active(core), 0);
    gb_set_rumble_callback(core, &log, callback);
    gb_bus_write(core, 0x4000, 0x0B);
    CHECK_EQ(gb_rumble_active(core), 1);
    CHECK_EQ(gb_rumble_events(core), 1u);
    CHECK_EQ(log.calls, 1);
    CHECK(log.last);
    gb_bus_write(core, 0x4000, 0x0B);
    CHECK_EQ(gb_rumble_events(core), 1u);
    CHECK_EQ(log.calls, 1);
    gb_bus_write(core, 0x4000, 0x03);
    CHECK_EQ(gb_rumble_active(core), 0);
    CHECK_EQ(gb_rumble_events(core), 2u);
    CHECK_EQ(log.calls, 2);
    CHECK(!log.last);
    gb_bus_write(core, 0x4000, 0x0B);
    CHECK_EQ(gb_rumble_events(core), 3u);
    CHECK_EQ(log.calls, 3);

    const size_t size = gb_save_state(core, nullptr, 0);
    CHECK(size > 0);
    std::vector<uint8_t> state(size);
    CHECK_EQ(gb_save_state(core, state.data(), state.size()), size);
    gb_bus_write(core, 0x4000, 0x03);  // motor off after saving
    CHECK_EQ(gb_rumble_events(core), 4u);
    CHECK_EQ(log.calls, 4);
    CHECK_EQ(gb_load_state(core, state.data(), state.size()), 1);
    // Restored counter (3) plus one real off -> on transition.
    CHECK_EQ(gb_rumble_active(core), 1);
    CHECK_EQ(gb_rumble_events(core), 4u);
    CHECK_EQ(log.calls, 5);
    CHECK(log.last);
    gb_set_rumble_callback(core, nullptr, nullptr);
    gb_destroy(core);
}

// ---------------------------------------------------------------------------
// 4. Save-state: versioning, legacy v5 without the rumble field, ROM checksum
// ---------------------------------------------------------------------------

GB_TEST(round19_save_state_rumble_field_version_and_legacy) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/rumble_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (rumble_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    std::vector<bool> motor;
    gb.set_rumble_callback([&motor](bool on) { motor.push_back(on); });
    gb.write(0x0000, 0x0A);
    gb.write(0x4000, 0x0B);  // motor on (event 1)
    gb.write(0x4000, 0x03);  // motor off (event 2)
    gb.write(0x4000, 0x0B);  // motor on (event 3)
    gb.write(0xC123, 0x77);
    CHECK_EQ(gb.rumble_event_count(), 3u);

    const std::vector<uint8_t> blob_on = gb.save_state();
    CHECK(blob_on.size() > 24);
    uint32_t version = 0;
    std::memcpy(&version, blob_on.data() + 4, 4);
    CHECK_EQ(version, 5u);  // the v5 layout is extended, not renumbered

    gb.write(0x4000, 0x03);  // motor off (event 4)
    CHECK_EQ(gb.rumble_event_count(), 4u);
    motor.clear();
    CHECK_MSG(gb.load_state(blob_on, &error), error);
    CHECK(gb.rumble_active());
    // Restored counter 3 plus one real off -> on transition.
    CHECK_EQ(gb.rumble_event_count(), 4u);
    CHECK_EQ(motor.size(), size_t(1));
    CHECK(motor[0]);
    CHECK_EQ(int(gb.read(0xC123)), 0x77);

    // Restoring the same state while the output already matches restores the
    // counter unchanged (the callback still announces the current level).
    const std::vector<uint8_t> blob_same = gb.save_state();
    CHECK_EQ(blob_same.size(), blob_on.size());
    motor.clear();
    CHECK_MSG(gb.load_state(blob_same, &error), error);
    CHECK(gb.rumble_active());
    CHECK_EQ(gb.rumble_event_count(), 4u);
    CHECK_EQ(motor.size(), size_t(1));
    CHECK(motor[0]);

    // Build the true pre-round-19 v5 layout: drop the round-22/23 extension
    // block ("GB22"/"GB23"/"GB27") attached to the end of the body, then drop the
    // 4-byte rumble counter and recompute the trailing state checksum.
    std::vector<uint8_t> legacy = blob_same;
    size_t ext_total = 0;
    {
        const size_t trailer = 12;
        const size_t end = legacy.size() - trailer;
        size_t start = 0;
        bool found = false;
        for (size_t i = end - 12;; --i) {
            if (std::memcmp(legacy.data() + i, "GB22", 4) == 0 ||
                std::memcmp(legacy.data() + i, "GB23", 4) == 0 ||
                std::memcmp(legacy.data() + i, "GB27", 4) == 0) {
                uint32_t ver = 0, len = 0;
                std::memcpy(&ver, legacy.data() + i + 4, 4);
                std::memcpy(&len, legacy.data() + i + 8, 4);
                if (ver >= 1 && ver <= 12 && i + 12 + size_t(len) == end) {
                    start = i;
                    found = true;
                    break;
                }
            }
            if (i <= 16) break;
        }
        CHECK(found);
        if (found) {
            ext_total = end - start;
            legacy.erase(legacy.begin() + std::ptrdiff_t(start),
                         legacy.begin() + std::ptrdiff_t(end));
        }
    }
    legacy.erase(legacy.end() - 16, legacy.end() - 12);
    CHECK_EQ(legacy.size() + 4 + ext_total, blob_same.size());
    const uint32_t sum = fnv1a(legacy.data(), legacy.size() - 4);
    for (int i = 0; i < 4; ++i) {
        legacy[legacy.size() - 4 + size_t(i)] = uint8_t((sum >> (i * 8)) & 0xFF);
    }

    GameBoy old_gb;
    CHECK_MSG(old_gb.load_rom(rom, &error), error);
    std::vector<bool> old_motor;
    old_gb.set_rumble_callback([&old_motor](bool on) { old_motor.push_back(on); });
    CHECK_MSG(old_gb.load_state(legacy, &error), error);
    CHECK(old_gb.rumble_active());
    // Old states start at 0, then the real off -> on restore adds one event.
    CHECK_EQ(old_gb.rumble_event_count(), 1u);
    CHECK_EQ(old_motor.size(), size_t(1));
    CHECK(old_motor[0]);
    CHECK_EQ(int(old_gb.read(0xC123)), 0x77);

    // Loading the legacy state again while the motor is already on keeps the
    // counter at 0: the output does not change.
    old_motor.clear();
    CHECK_MSG(old_gb.load_state(legacy, &error), error);
    CHECK(old_gb.rumble_active());
    CHECK_EQ(old_gb.rumble_event_count(), 0u);
    CHECK_EQ(old_motor.size(), size_t(1));
    CHECK(old_motor[0]);

    // ROM checksum trailer still rejects a state from a different ROM of the
    // same size before touching machine state.
    std::vector<uint8_t> other_rom = rom;
    other_rom[0x7FFF] ^= 0xFF;
    GameBoy other;
    CHECK_MSG(other.load_rom(other_rom, &error), error);
    std::string foreign_error;
    CHECK(!other.load_state(blob_same, &foreign_error));
    CHECK(foreign_error.find("different ROM") != std::string::npos);

    // Trailing garbage is still rejected (no accidental layout match).
    std::vector<uint8_t> bad = blob_same;
    bad.insert(bad.end() - 4, 0x00);
    const uint32_t bad_sum = fnv1a(bad.data(), bad.size() - 4);
    for (int i = 0; i < 4; ++i) {
        bad[bad.size() - 4 + size_t(i)] = uint8_t((bad_sum >> (i * 8)) & 0xFF);
    }
    std::string bad_error;
    CHECK(!gb.load_state(bad, &bad_error));
}
