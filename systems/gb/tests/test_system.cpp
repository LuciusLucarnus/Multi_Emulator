#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "test_bus.hpp"
#include "test_framework.hpp"
#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/gb_adapter.hpp"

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

bool serial_contains(const GameBoy& gb, char c) {
    for (uint8_t b : gb.serial_log()) {
        if (b == static_cast<uint8_t>(c)) return true;
    }
    return false;
}

void run_until_serial(GameBoy& gb, size_t count, int max_frames = 30) {
    for (int i = 0; i < max_frames && gb.serial_log().size() < count; ++i) {
        gb.run_frame();
    }
}

// Runs the CPU through the CGB STOP speed-switch wait time (32770 M-cycles).
void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

uint32_t pixel(const GameBoy& gb, int x, int y) {
    return gb.framebuffer()[y * 160 + x];
}

// Minimal original test boot ROMs (no Nintendo code):
// DMG 256 bytes: writes 0x42 to HRAM[0], sets A = 1, jumps to the final
// "LDH (0x50),A" at 0x00FE which disables the boot ROM and falls into 0x0100.
std::vector<uint8_t> make_test_dmg_boot() {
    std::vector<uint8_t> boot(0x100, 0x00);
    const uint8_t init[] = {
        0x3E, 0x42,        // LD A,0x42
        0xE0, 0x80,        // LDH (0x80),A
        0x3E, 0x01,        // LD A,0x01
        0xC3, 0xFE, 0x00,  // JP 0x00FE
    };
    for (size_t i = 0; i < sizeof(init); ++i) boot[i] = init[i];
    boot[0xFE] = 0xE0;  // LDH (0x50),A
    boot[0xFF] = 0x50;
    return boot;
}

// Original 256-byte DMG test boot ROM that really runs from 0x0000-0x00FF:
// it clears the LCD, writes two BG tiles and a map entry through VRAM, sets
// BGP/OBP/SCX/SCY, turns the LCD on, waits until LY >= 2, then jumps to the
// high half of the boot ROM (0x00D0), writes HRAM[0] = 0x5A and disables the
// boot ROM through 0xFF50 at 0x00FE/0x00FF while A = 1. No Nintendo code.
std::vector<uint8_t> make_scroll_boot() {
    std::vector<uint8_t> boot(0x100, 0x00);
    const uint8_t code[] = {
        0xF3,                    // DI
        0x31, 0xFE, 0xFF,        // LD SP,0xFFFE
        0xAF, 0xE0, 0x40,        // XOR A; LDH (0x40),A (LCD off)
        0x21, 0x00, 0x80,        // LD HL,0x8000 (tile 0: index 1)
        0x06, 0x08,              // LD B,8
        0x3E, 0xFF, 0x22,        //   LD A,0xFF; LD (HL+),A
        0xAF, 0x22,              //   XOR A; LD (HL+),A
        0x05, 0x20, 0xF8,        //   DEC B; JR NZ,-8
        0x21, 0x10, 0x80,        // LD HL,0x8010 (tile 1: index 2)
        0x06, 0x08,              // LD B,8
        0xAF, 0x22,              //   XOR A; LD (HL+),A
        0x3E, 0xFF, 0x22,        //   LD A,0xFF; LD (HL+),A
        0x05, 0x20, 0xF8,        //   DEC B; JR NZ,-8
        0x3E, 0x01, 0xEA, 0x21, 0x98,  // LD A,1; LD (0x9821),A (map row 1)
        0x3E, 0xE4, 0xE0, 0x47,  // LD A,0xE4; LDH (0x47),A (BGP)
        0xE0, 0x48, 0xE0, 0x49,  // LDH (0x48),A; LDH (0x49),A (OBP0/1)
        0x3E, 0x08, 0xE0, 0x43,  // LD A,8; LDH (0x43),A (SCX = 8)
        0xE0, 0x42,              // LDH (0x42),A (SCY = 8)
        0x3E, 0x91, 0xE0, 0x40,  // LD A,0x91; LDH (0x40),A (LCD on, BG on)
        0xF0, 0x44,              // wait: LDH A,(0x44) (LY)
        0xFE, 0x02,              // CP 2
        0x38, 0xFA,              // JR C,wait (-6)
        0xC3, 0xD0, 0x00,        // JP 0x00D0
    };
    for (size_t i = 0; i < sizeof(code); ++i) boot[i] = code[i];
    const uint8_t tail[] = {
        0x3E, 0x5A, 0xE0, 0x80,  // LD A,0x5A; LDH (0x80),A (HRAM marker)
        0x3E, 0x01,              // LD A,1
        0xC3, 0xFE, 0x00,        // JP 0x00FE
    };
    for (size_t i = 0; i < sizeof(tail); ++i) boot[0xD0 + i] = tail[i];
    boot[0xFE] = 0xE0;  // LDH (0x50),A -> disables the boot ROM
    boot[0xFF] = 0x50;
    return boot;
}

// Minimal original CGB test boot ROM (2304 bytes): jumps to 0x0200, writes BG
// palette 0 (black/red/green/blue), stores 0x5A in WRAM[0], optionally writes
// KEY0 = 0x04 (DMG compatibility), then disables the boot ROM via 0x00FE.
std::vector<uint8_t> make_test_cgb_boot(bool dmg_compat_key0) {
    std::vector<uint8_t> boot(0x900, 0x00);
    boot[0] = 0xC3;  // JP 0x0200
    boot[1] = 0x00;
    boot[2] = 0x02;
    // BCPS is written before every byte so this works in both CGB mode and
    // DMG compatibility mode (where palette auto-increment is disabled).
    std::vector<uint8_t> p = {
        0x3E, 0x80, 0xE0, 0x68, 0xAF, 0xE0, 0x69,  // color 0 lo = 0x00
        0x3E, 0x81, 0xE0, 0x68, 0xAF, 0xE0, 0x69,  // color 0 hi = 0x00
        0x3E, 0x82, 0xE0, 0x68, 0x3E, 0x1F, 0xE0, 0x69,  // color 1 lo = 0x1F
        0x3E, 0x83, 0xE0, 0x68, 0xAF, 0xE0, 0x69,  // color 1 hi = 0x00 (red)
        0x3E, 0x84, 0xE0, 0x68, 0x3E, 0xE0, 0xE0, 0x69,  // color 2 lo = 0xE0
        0x3E, 0x85, 0xE0, 0x68, 0x3E, 0x03, 0xE0, 0x69,  // color 2 hi = 0x03 (green)
        0x3E, 0x86, 0xE0, 0x68, 0xAF, 0xE0, 0x69,  // color 3 lo = 0x00
        0x3E, 0x87, 0xE0, 0x68, 0x3E, 0x7C, 0xE0, 0x69,  // color 3 hi = 0x7C (blue)
        0x3E, 0x5A, 0xEA, 0x00, 0xC0,        // LD A,0x5A; LD (0xC000),A
    };
    if (dmg_compat_key0) {
        const uint8_t key0[] = {0x3E, 0x04, 0xE0, 0x4C};  // KEY0 = 0x04
        p.insert(p.end(), key0, key0 + sizeof(key0));
    }
    const uint8_t tail[] = {0x3E, 0x01, 0xC3, 0xFE, 0x00};  // LD A,1; JP 0x00FE
    p.insert(p.end(), tail, tail + sizeof(tail));
    for (size_t i = 0; i < p.size(); ++i) boot[0x200 + i] = p[i];
    boot[0xFE] = 0xE0;  // LDH (0x50),A (mapped at 0x0000-0x00FF)
    boot[0xFF] = 0x50;
    return boot;
}

struct SerialEvents {
    int count = 0;
    uint8_t sent[16] = {};
    uint8_t received[16] = {};
};

void serial_events_cb(void* user, uint8_t sent, uint8_t received) {
    SerialEvents* ev = static_cast<SerialEvents*>(user);
    if (ev->count < 16) {
        ev->sent[ev->count] = sent;
        ev->received[ev->count] = received;
    }
    ev->count++;
}

}  // namespace

// ---------------------------------------------------------------------------
// Test ROM: DMG basic (ROM-only, background + sprite + serial + joypad)
// ---------------------------------------------------------------------------

GB_TEST(system_dmg_basic_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (dmg_basic.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.loaded());
    CHECK(!gb.is_cgb());
    CHECK(gb.mapper() == Mapper::RomOnly);
    CHECK(gb.header().checksum_ok);
    CHECK_EQ(gb.header().title, std::string("POLYCORE DMG"));
    CHECK(!gb.header().cgb_support);

    // Post-boot state
    CHECK_EQ(int(gb.cpu().a), 0x01);
    CHECK_EQ(int(gb.cpu().f), 0xB0);
    CHECK_EQ(int(gb.cpu().pc), 0x0100);
    CHECK_EQ(int(gb.read(0xFF04)), 0xAB);  // DIV
    CHECK_EQ(int(gb.read(0xFFFF)), 0x00);  // IE
    CHECK_EQ(int(gb.read(0xFF0F)), 0xE1);  // IF: VBlank pending
    gb.write(0xFF0F, 0x00);

    run_until_serial(gb, 4);
    CHECK_EQ(serial_string(gb), std::string("GBOK"));
    CHECK(gb.lcd_enabled());

    // Render a few frames so the LCD has drawn the full screen
    for (int i = 0; i < 3; ++i) gb.run_frame();

    const uint32_t col0 = 0xFF9BBC0Fu;
    const uint32_t col1 = 0xFF8BAC0Fu;
    const uint32_t col2 = 0xFF306230u;
    const uint32_t col3 = 0xFF0F380Fu;

    // BG: top-left 8x8 tile = tile 1 (index 2 -> color 2); rest = tile 0 (index 1 -> color 1)
    CHECK_EQ(pixel(gb, 0, 0), col2);
    CHECK_EQ(pixel(gb, 7, 7), col2);
    CHECK_EQ(pixel(gb, 8, 0), col1);
    CHECK_EQ(pixel(gb, 8, 8), col1);
    CHECK_EQ(pixel(gb, 159, 143), col1);
    // Sprite 0 at screen (16, 16), tile 2 = index 3 -> color 3 (OBP0 0xE4)
    CHECK_EQ(pixel(gb, 16, 16), col3);
    CHECK_EQ(pixel(gb, 23, 23), col3);
    CHECK_EQ(pixel(gb, 16, 15), col1);
    CHECK_EQ(pixel(gb, 24, 16), col1);
    CHECK_EQ(pixel(gb, 16, 24), col1);
    (void)col0;

    // Press A: the ROM inverts BGP (0x1B) and sends 'A' over serial.
    gb.clear_serial_log();
    gb.set_buttons(buttons::kA);
    for (int i = 0; i < 4; ++i) gb.run_frame();
    CHECK(serial_contains(gb, 'A'));
    CHECK_EQ(pixel(gb, 8, 0), col2);  // BGP 0x1B: index 1 -> color 2
    CHECK_EQ(pixel(gb, 0, 0), col1);  // index 2 -> color 1

    // Release A, press B: BGP restored (0xE4) and 'B' sent.
    gb.clear_serial_log();
    gb.set_buttons(buttons::kB);
    for (int i = 0; i < 4; ++i) gb.run_frame();
    CHECK(serial_contains(gb, 'B'));
    CHECK_EQ(pixel(gb, 8, 0), col1);
    CHECK_EQ(pixel(gb, 0, 0), col2);

    // No buttons: the ROM stops sending. Let any transfer in flight finish,
    // then the log must stay empty.
    gb.set_buttons(0);
    for (int i = 0; i < 2; ++i) gb.run_frame();
    gb.clear_serial_log();
    for (int i = 0; i < 3; ++i) gb.run_frame();
    CHECK_EQ(gb.serial_log().size(), size_t(0));

    // Run-frame length is roughly one frame (70224 T-cycles)
    const int cycles = gb.run_frame();
    CHECK(cycles > 60000);
    CHECK(cycles <= 70224 + 40);

    // Audio samples are produced every frame (silence here, but 44.1 kHz rate)
    gb.clear_audio_samples();
    gb.run_frame();
    const size_t frames = gb.audio_samples().size() / 2;
    CHECK(frames > 720);
    CHECK(frames < 760);
}

// ---------------------------------------------------------------------------
// Test ROM: CGB basic (palettes + attribute map + CGB flag detection)
// ---------------------------------------------------------------------------

GB_TEST(system_cgb_basic_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (cgb_basic.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.is_cgb());
    CHECK(gb.header().cgb_support);
    CHECK(!gb.header().cgb_only);
    CHECK(gb.mapper() == Mapper::RomOnly);
    CHECK_EQ(gb.header().title, std::string("POLYCORE CGB"));

    // CGB post-boot register values
    CHECK_EQ(int(gb.cpu().a), 0x11);
    CHECK_EQ(int(gb.cpu().f), 0x80);
    CHECK_EQ(int(gb.cpu().bc()), 0x0000);
    CHECK_EQ(int(gb.cpu().de()), 0xFF56);
    CHECK_EQ(int(gb.cpu().hl()), 0x000D);

    run_until_serial(gb, 5);
    CHECK_EQ(serial_string(gb), std::string("CGBOK"));
    for (int i = 0; i < 3; ++i) gb.run_frame();

    // BG palette 0 color 1 = red (0x001F) for cells without attribute;
    // attribute map selects palette 1 (green, 0x03E0) for cell 1 (x=8..15).
    CHECK_EQ(pixel(gb, 0, 0), 0xFFFF0000u);
    CHECK_EQ(pixel(gb, 7, 7), 0xFFFF0000u);
    CHECK_EQ(pixel(gb, 8, 0), 0xFF00FF00u);
    CHECK_EQ(pixel(gb, 15, 0), 0xFF00FF00u);
    CHECK_EQ(pixel(gb, 16, 0), 0xFFFF0000u);
    CHECK_EQ(pixel(gb, 159, 143), 0xFFFF0000u);

    // Double speed switch via KEY1 (FF4D) + STOP: the speed flips at STOP,
    // the CPU waits 32770 M-cycles at the new speed (65540 base dots) and
    // DIV is reset.
    gb.write(0xFF4D, 0x01);
    CHECK_EQ(int(gb.read(0xFF4D) & 0x01), 0x01);
    gb.cpu_stop();
    CHECK(gb.stop_waiting());
    CHECK(gb.double_speed());
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);  // new speed, prepare cleared
    finish_stop_wait(gb);
    CHECK(!gb.stop_waiting());
    CHECK(gb.double_speed());
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);
    // The 65540 wait dots cover 143 lines + 332 dots (nearly one full frame),
    // so the rest of the frame before the next VBlank boundary is short.
    auto dots_to_vblank = [](const GameBoy& m) {
        const int line = int(m.ppu().line());
        const int dot = int(m.ppu().dot());
        if (line >= 144) return (154 - line) * 456 - dot + 144 * 456;
        return (144 - line) * 456 - dot;
    };
    const int double_dots = dots_to_vblank(gb);
    CHECK(double_dots > 0 && double_dots < 70224);
    const int double_cycles = gb.run_frame();
    CHECK(double_cycles >= double_dots * 2);
    CHECK(double_cycles < double_dots * 2 + 64);
    // A STOP without a KEY1 prepare enters the low-power halt instead of
    // switching speed.
    gb.cpu_stop();
    CHECK(gb.stop_halted());
    CHECK(gb.double_speed());
    // Switch back: speed flips to normal at STOP, pause 32770 * 4 = 131080 dots.
    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    CHECK(gb.stop_waiting());
    CHECK(!gb.double_speed());
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x00);
    finish_stop_wait(gb);
    CHECK(!gb.stop_waiting());
    CHECK(!gb.double_speed());
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x00);
    const int normal_dots = dots_to_vblank(gb);
    CHECK(normal_dots > 0 && normal_dots < 70224);
    const int normal_cycles = gb.run_frame();
    CHECK(normal_cycles >= normal_dots);
    CHECK(normal_cycles < normal_dots + 32);

    // DMA: GDMA copies source bytes into VRAM (bank selected by VBK)
    gb.ppu().write_reg(0x40, 0x00);  // LCD off
    for (int i = 0; i < 16; ++i) gb.write(uint16_t(0xC000 + i), uint8_t(0xA0 + i));
    gb.write(0xFF51, 0xC0);  // source high
    gb.write(0xFF52, 0x00);  // source low
    gb.write(0xFF53, 0x98);  // dest high (0x9800)
    gb.write(0xFF54, 0x00);  // dest low
    gb.write(0xFF4F, 0x00);  // VBK = 0
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    gb.write(0xFF55, 0x00);  // GDMA, 1 block of 16 bytes
    CHECK_EQ(int(gb.read(0xFF55)), 0x00);  // active, copy starts after access
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0x00);
    gb.tick();  // startup tick: still no bytes copied
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0x00);
    {
        const uint16_t pc_before = gb.cpu().pc;
        const uint32_t ic_before = gb.instruction_count();
        const int cycles = gb.step_instruction();
        // CPU stalls only at the opcode fetch until the 8 M-cycles of GDMA
        // finish, then the fetched instruction completes in the same step.
        CHECK(cycles >= 32 + 4 && cycles <= 32 + 24);
        (void)pc_before;
        CHECK_EQ(gb.instruction_count(), ic_before + 1);
    }
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);  // completed
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0xA0);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x180F)), 0xAF);

    // GDMA to VRAM bank 1
    gb.write(0xFF4F, 0x01);
    gb.write(0xFF51, 0xC0);
    gb.write(0xFF52, 0x00);
    gb.write(0xFF53, 0x98);
    gb.write(0xFF54, 0x10);
    gb.write(0xFF55, 0x00);
    gb.tick();
    CHECK(gb.step_instruction() >= 32 + 4);
    CHECK_EQ(int(gb.ppu().read_vram_bank(1, 0x1810)), 0xA0);
  }

// ---------------------------------------------------------------------------
// Test ROMs: round 6 accuracy points (PPU timing/STAT, APU quirks, DMA/HDMA)
// ---------------------------------------------------------------------------

GB_TEST(system_ppu_timing_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/ppu_timing_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (ppu_timing_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    run_until_serial(gb, 5);
    CHECK_EQ(serial_string(gb), std::string("PPUOK"));
    // run_until_serial runs to the end of the first frame; the LYC handler
    // fired on scanline 10 of that frame, so lines 0-9 show the pre-handler
    // state and lines 10+ the changed SCX/window state.

    const uint32_t col1 = 0xFF8BAC0Fu;
    const uint32_t col2 = 0xFF306230u;
    const uint32_t col3 = 0xFF0F380Fu;
    // Before the LYC handler: unscrolled BG (cell 0 = tile 0, cell 1 = tile 1).
    CHECK_EQ(pixel(gb, 0, 7), col1);
    CHECK_EQ(pixel(gb, 8, 7), col2);
    CHECK_EQ(pixel(gb, 80, 7), col1);  // window still off
    // After the LYC handler switched SCX=8 and enabled the window (map 0x9C00
    // = tile 2): BG is shifted by 8, window starts at x=80 with tile 2.
    CHECK_EQ(pixel(gb, 0, 11), col2);
    CHECK_EQ(pixel(gb, 8, 11), col1);
    CHECK_EQ(pixel(gb, 80, 11), col3);
    CHECK_EQ(pixel(gb, 159, 11), col3);
    // DMG sprite priority: smaller X wins in the overlap x=40..43 (sprite 1),
    // sprite 0 remains visible at x=44..47.
    CHECK_EQ(pixel(gb, 37, 17), col2);  // sprite 1 only
    CHECK_EQ(pixel(gb, 41, 17), col2);  // overlap: smaller X (sprite 1)
    CHECK_EQ(pixel(gb, 45, 17), col3);  // sprite 0 only
}

GB_TEST(system_ppu_stat_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/ppu_stat_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (ppu_stat_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    run_until_serial(gb, 6);
    CHECK_EQ(serial_string(gb), std::string("STATOK"));
}

GB_TEST(system_apu_quirks_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/apu_quirks_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (apu_quirks_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    run_until_serial(gb, 6);
    CHECK_EQ(serial_string(gb), std::string("APU2OK"));
}

GB_TEST(system_oam_dma_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/oam_dma_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (oam_dma_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    run_until_serial(gb, 5);
    CHECK_EQ(serial_string(gb), std::string("DMAOK"));
}

GB_TEST(system_hdma_gdma_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/hdma_gdma_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (hdma_gdma_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.is_cgb());
    run_until_serial(gb, 6, 15);
    CHECK_EQ(serial_string(gb), std::string("HDMAOK"));
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0x30);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x181F)), 0x4F);
    CHECK_EQ(int(gb.ppu().read_vram_bank(1, 0x1810)), 0x30);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1810)), 0x40);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1900)), 0x30);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x191F)), 0x4F);
}

// ---------------------------------------------------------------------------
// Test ROMs: MBC1 / MBC3 / MBC5 banking
// ---------------------------------------------------------------------------

GB_TEST(system_mbc1_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc1_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc1_test.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::MBC1);
    CHECK(gb.header().has_battery);
    CHECK(gb.cartridge().has_ram());
    CHECK_EQ(gb.cartridge().ram().size(), size_t(8192));
    CHECK_EQ(gb.cartridge().rom_banks(), size_t(4));

    run_until_serial(gb, 6);
    CHECK_EQ(serial_string(gb), std::string("MBC1OK"));
    CHECK_EQ(int(gb.cartridge().ram()[0]), 0x5A);

    // Save RAM helpers
    const std::vector<uint8_t> ram = gb.save_ram();
    CHECK_EQ(ram.size(), size_t(8192));
    CHECK_EQ(int(ram[0]), 0x5A);
    std::vector<uint8_t> modified = ram;
    modified[0] = 0x77;
    CHECK(gb.load_save_ram(modified));
    CHECK_EQ(int(gb.cartridge().ram()[0]), 0x77);
    CHECK(!gb.load_save_ram(std::vector<uint8_t>(10, 0)));
}

GB_TEST(system_mbc3_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc3_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc3_test.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::MBC3);
    CHECK(!gb.header().has_rtc);
    CHECK(gb.header().has_battery);
    CHECK_EQ(gb.cartridge().rom_banks(), size_t(8));
    CHECK_EQ(gb.cartridge().ram().size(), size_t(32768));

    run_until_serial(gb, 6);
    CHECK_EQ(serial_string(gb), std::string("MBC3OK"));
    CHECK_EQ(int(gb.cartridge().ram()[0x2000]), 0x11);
    CHECK_EQ(int(gb.cartridge().ram()[0x4000]), 0x22);
}

GB_TEST(system_mbc5_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc5_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc5_test.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::MBC5);
    CHECK(gb.header().has_battery);
    CHECK_EQ(gb.cartridge().rom_banks(), size_t(32));
    CHECK_EQ(gb.cartridge().ram().size(), size_t(32768));

    run_until_serial(gb, 6);
    CHECK_EQ(serial_string(gb), std::string("MBC5OK"));
    CHECK_EQ(int(gb.cartridge().ram()[2 * 0x2000]), 0x77);
    CHECK_EQ(int(gb.cartridge().ram()[3 * 0x2000]), 0x88);
}

GB_TEST(system_mbc5_large_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc5_large_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc5_large_test.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::MBC5);
    CHECK(gb.header().has_battery);
    CHECK_EQ(gb.cartridge().rom_banks(), size_t(512));
    CHECK_EQ(gb.cartridge().rom().size(), size_t(8) * 1024 * 1024);
    CHECK_EQ(gb.cartridge().ram().size(), size_t(128 * 1024));
    CHECK_EQ(gb.cartridge().ram_banks(), size_t(16));

    run_until_serial(gb, 7);
    CHECK_EQ(serial_string(gb), std::string("MBC5LOK"));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_EQ(int(gb.cartridge().ram()[0]), 0x11);
    CHECK_EQ(int(gb.cartridge().ram()[5 * 0x2000]), 0x55);
    CHECK_EQ(int(gb.cartridge().ram()[15 * 0x2000]), 0x15);
}

GB_TEST(system_double_speed_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/double_speed_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (double_speed_test.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.is_cgb());
    CHECK(gb.header().cgb_support);
    CHECK(gb.mapper() == Mapper::RomOnly);

    run_until_serial(gb, 7, 15);
    CHECK_EQ(serial_string(gb), std::string("SPEEDOK"));
    CHECK(gb.double_speed());
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    const uint32_t normal = uint32_t(gb.read(0xC000)) | (uint32_t(gb.read(0xC001)) << 8);
    const uint32_t dual = uint32_t(gb.read(0xC002)) | (uint32_t(gb.read(0xC003)) << 8);
    CHECK(normal > 1200 && normal < 2200);
    CHECK(dual > normal * 17 / 10 && dual < normal * 23 / 10);
    CHECK_EQ(int(gb.read(0xC004) & 0x81), 0x80);
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);
}

GB_TEST(system_double_speed_timing) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    // Timer/DIV run on the CPU clock: per CPU M-cycle the counter advances 4,
    // but in double speed the PPU only advances 2 dots per M-cycle, so the
    // timer rate per PPU dot doubles.
    GameBoy probe;
    std::string error;
    CHECK(probe.load_rom(rom, &error));
    probe.reset();  // PPU line 0 dot 0, normal speed, DIV post-boot value
    const uint16_t t0 = probe.timer().system_counter();
    for (int i = 0; i < 10; ++i) probe.tick();
    CHECK_EQ(probe.ppu().dot(), 40);
    CHECK_EQ(int(uint16_t(probe.timer().system_counter() - t0)), 40);

    probe.write(0xFF4D, 0x01);
    probe.write(0xFF04, 0x42);  // DIV write resets the counter
    CHECK_EQ(probe.timer().system_counter(), 0);
    probe.write(0xFF04, 0x42);  // keep it at 0; the wait must freeze it
    probe.cpu_stop();
    CHECK(probe.stop_waiting());
    CHECK(probe.double_speed());
    CHECK_EQ(probe.timer().system_counter(), 0);
    finish_stop_wait(probe);
    CHECK(probe.double_speed());
    CHECK_EQ(probe.timer().system_counter(), 8);  // timer runs during the wait
    CHECK_EQ(int(probe.read(0xFF04)), 0);
    const uint16_t t1 = probe.timer().system_counter();
    for (int i = 0; i < 10; ++i) probe.tick();
    // The PPU kept running during the 32770 double-speed wait M-cycles
    // (65540 dots), then the 10 double-speed ticks add 20 dots:
    // (40 + 65540 + 20) % 456 = 392.
    CHECK_EQ(probe.ppu().dot(), 392);
    CHECK_EQ(int(uint16_t(probe.timer().system_counter() - t1)), 40);

    // Full frames on a tight "JR -2" loop: CPU cycles and instruction count
    // roughly double, while APU sample count (base-clock time) and the PPU
    // frame length stay the same.
    std::vector<uint8_t> spin = rom;
    spin[0x100] = 0xC3;  // JP 0x0150
    spin[0x101] = 0x50;
    spin[0x102] = 0x01;
    spin[0x150] = 0x18;  // JR -2 (busy loop)
    spin[0x151] = 0xFE;
    GameBoy gb;
    CHECK(gb.load_rom(spin, &error));
    gb.run_frame();  // warm up to the VBlank boundary
    gb.clear_audio_samples();
    const uint16_t c0 = gb.timer().system_counter();
    const uint32_t ins_before = gb.instruction_count();
    const int cycles_normal = gb.run_frame();
    const uint16_t c1 = gb.timer().system_counter();
    const uint32_t ins_normal = gb.instruction_count() - ins_before;
    const size_t audio_normal = gb.audio_samples().size() / 2;
    CHECK(cycles_normal > 70000 && cycles_normal < 70600);
    CHECK_EQ(int(uint16_t(c1 - c0)), cycles_normal & 0xFFFF);
    CHECK(audio_normal > 700 && audio_normal < 780);

    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    CHECK(gb.stop_waiting());
    finish_stop_wait(gb);
    CHECK(gb.double_speed());
    CHECK(gb.read(0xFF4D) & 0x80);
    CHECK(!(gb.read(0xFF4D) & 0x01));
    gb.run_frame();  // warm up to the VBlank boundary in double speed
    gb.clear_audio_samples();
    const uint32_t ins0 = gb.instruction_count();
    const uint16_t c2 = gb.timer().system_counter();
    const int cycles_double = gb.run_frame();
    const uint16_t c3 = gb.timer().system_counter();
    const uint32_t ins_double = gb.instruction_count() - ins0;
    const size_t audio_double = gb.audio_samples().size() / 2;
    CHECK(cycles_double > cycles_normal * 19 / 10 && cycles_double < cycles_normal * 21 / 10);
    CHECK(ins_double > ins_normal * 19 / 10 && ins_double < ins_normal * 21 / 10);
    CHECK_EQ(int(uint16_t(c3 - c2)), cycles_double & 0xFFFF);
    CHECK(audio_double > audio_normal * 95 / 100 && audio_double < audio_normal * 105 / 100);

    // Serial internal clock (8192 Hz): one byte takes 4096 base clocks
    // (4096 PPU dots) at normal speed and 2048 dots in double speed, so the
    // same PPU-dot interval transfers twice as many bytes.
    auto count_transfers = [](GameBoy& m, int dots_to_run) {
        int done = 0;
        int dots = 0;
        const int dots_per_tick = m.double_speed() ? 2 : 4;
        m.write(0xFF01, 0x55);
        m.write(0xFF02, 0x81);
        while (dots < dots_to_run) {
            m.tick();
            dots += dots_per_tick;
            if (!m.serial().transferring()) {
                ++done;
                if (dots < dots_to_run) {
                    m.write(0xFF01, 0x55);
                    m.write(0xFF02, 0x81);
                }
            }
        }
        return done;
    };
    GameBoy serial_normal;
    CHECK(serial_normal.load_rom(rom, &error));
    serial_normal.reset();
    const int normal_transfers = count_transfers(serial_normal, 32768);
    CHECK_EQ(normal_transfers, 8);
    GameBoy serial_double;
    CHECK(serial_double.load_rom(rom, &error));
    serial_double.reset();
    serial_double.write(0xFF4D, 0x01);
    serial_double.cpu_stop();
    finish_stop_wait(serial_double);
    CHECK(serial_double.double_speed());
    const int double_transfers = count_transfers(serial_double, 32768);
    CHECK_EQ(double_transfers, 16);
}

// ---------------------------------------------------------------------------
// Save-states
// ---------------------------------------------------------------------------

GB_TEST(system_save_state_roundtrip) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK(gb.load_rom(rom, &error));
    for (int i = 0; i < 6; ++i) gb.run_frame();
    CHECK_EQ(serial_string(gb), std::string("GBOK"));

    const std::vector<uint8_t> state = gb.save_state();
    CHECK(state.size() > 100000);  // includes VRAM, framebuffer, WRAM

    std::vector<uint32_t> fb_before(gb.framebuffer(), gb.framebuffer() + 160 * 144);
    const uint16_t pc_before = gb.cpu().pc;
    const uint32_t px_before = pixel(gb, 8, 0);

    // Change the machine state: press A, run frames
    gb.set_buttons(buttons::kA);
    for (int i = 0; i < 4; ++i) gb.run_frame();
    CHECK(serial_contains(gb, 'A'));
    CHECK(pixel(gb, 8, 0) != px_before);

    // Restore
    CHECK_MSG(gb.load_state(state, &error), error);
    CHECK(gb.cpu().pc == pc_before);
    CHECK_EQ(pixel(gb, 8, 0), px_before);
    CHECK_EQ(std::memcmp(gb.framebuffer(), fb_before.data(), fb_before.size() * 4), 0);
    CHECK_EQ(gb.serial_log().size(), size_t(0));  // log is not part of the state

    // Saving again right after loading yields identical bytes
    CHECK(gb.save_state() == state);

    // Continue from the restored state with no buttons pressed
    gb.set_buttons(0);
    for (int i = 0; i < 3; ++i) gb.run_frame();
    CHECK_EQ(pixel(gb, 8, 0), px_before);

    // --- rejection cases; the live state must not change ---
    const std::vector<uint8_t> live = gb.save_state();

    // corrupted byte -> checksum mismatch
    std::vector<uint8_t> corrupt = state;
    corrupt[state.size() / 2] ^= 0x01;
    error.clear();
    CHECK(!gb.load_state(corrupt, &error));
    CHECK(error.find("checksum") != std::string::npos);
    CHECK(gb.save_state() == live);

    // truncated
    std::vector<uint8_t> truncated(state.begin(), state.begin() + 100);
    CHECK(!gb.load_state(truncated, &error));
    CHECK(gb.save_state() == live);

    // tiny buffer / bad magic
    CHECK(!gb.load_state(std::vector<uint8_t>{1, 2, 3}, &error));
    std::vector<uint8_t> bad_magic = state;
    bad_magic[0] ^= 0xFF;
    CHECK(!gb.load_state(bad_magic, &error));
    CHECK(gb.save_state() == live);

    // unsupported version
    std::vector<uint8_t> bad_version = state;
    bad_version[4] = 99;
    error.clear();
    CHECK(!gb.load_state(bad_version, &error));
    CHECK(error.find("version") != std::string::npos);
    CHECK(gb.save_state() == live);

    // state from another cartridge (different RAM size / mapper data)
    const std::vector<uint8_t> mbc1 = read_file(rom_dir() + "/mbc1_test.gb");
    GameBoy other;
    CHECK(other.load_rom(mbc1, &error));
    error.clear();
    CHECK(!other.load_state(state, &error));
    CHECK(error.find("cartridge") != std::string::npos);
    gb.clear_serial_log();
    gb.clear_audio_samples();
}

GB_TEST(system_save_state_ticks_and_interrupts) {
    // Hand-built tiny ROM: enable VBlank interrupt, halt loop, increment A in
    // the VBlank handler, and toggle a WRAM byte on timer interrupts.
    // 0x0150: DI; setup; EI; loop: HALT; JR loop
    // 0x0040 (VBlank): INC A; LD (0xC000),A; RETI
    std::vector<uint8_t> rom(32768, 0xFF);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    const uint8_t header[] = {0x50, 0x43, 0x54, 0x45, 0x53, 0x54, 0};  // "PCTEST"
    for (int i = 0; i < 6; ++i) rom[0x134 + i] = header[i];
    rom[0x147] = 0x00;
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    uint8_t sum = 0;
    for (int a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
    rom[0x14D] = sum;

    // VBlank handler at 0x0040: INC A (0x3C); LD (0xC000),A (0xEA 00 C0); RETI (0xD9)
    const uint8_t vblank[] = {0x3C, 0xEA, 0x00, 0xC0, 0xD9};
    for (size_t i = 0; i < sizeof(vblank); ++i) rom[0x40 + i] = vblank[i];
    // Main at 0x0150: DI; XOR A; LDH (0x0F),A? (clear IF); LD A,1; LDH (0xFFFF)? IE is memory 0xFFFF:
    // LD (0xFFFF),A cannot be done directly; use LDH? IE needs LD (a16),A:
    // DI(1) XOR A(1) LD (0xFFFF),A(3) INC A(1) LD (0xFFFF),A(3) EI(1) HALT(1) JR -3(2)
    const uint8_t main_code[] = {0xF3, 0xAF, 0xEA, 0xFF, 0xFF, 0x3C, 0xEA, 0xFF, 0xFF, 0xFB, 0x76, 0x18, 0xFD};
    for (size_t i = 0; i < sizeof(main_code); ++i) rom[0x150 + i] = main_code[i];

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    // Let it run: each VBlank increments A and stores it at 0xC000.
    for (int i = 0; i < 5; ++i) gb.run_frame();
    const uint8_t a_before = gb.cpu().a;
    const uint8_t wram_before = gb.read(0xC000);
    CHECK(a_before >= 3);
    CHECK_EQ(int(wram_before), int(a_before));

    const std::vector<uint8_t> state = gb.save_state();
    for (int i = 0; i < 4; ++i) gb.run_frame();
    const uint8_t a_after = gb.cpu().a;
    CHECK(a_after > a_before);

    CHECK(gb.load_state(state, &error));
    CHECK_EQ(int(gb.cpu().a), int(a_before));
    CHECK_EQ(int(gb.read(0xC000)), int(wram_before));

    // Replaying from the restored state gives the same values as a fresh run
    gb.load_state(state, &error);
    GameBoy reference;
    CHECK(reference.load_rom(rom, &error));
    for (int i = 0; i < 5; ++i) reference.run_frame();
    for (int i = 0; i < 4; ++i) {
        gb.run_frame();
        reference.run_frame();
        CHECK_EQ(int(gb.cpu().a), int(reference.cpu().a));
    }
}

// ---------------------------------------------------------------------------
// Adapter C API
// ---------------------------------------------------------------------------

namespace {
struct AdapterCapture {
    int frames = 0;
    int width = 0;
    int height = 0;
    size_t audio_frames = 0;
    int audio_calls = 0;
    uint32_t first_pixel = 0;
};

void adapter_on_frame(void* user, const uint32_t* pixels, int w, int h, const int16_t* audio, size_t frames) {
    auto* c = static_cast<AdapterCapture*>(user);
    ++c->frames;
    c->width = w;
    c->height = h;
    c->audio_frames = frames;
    c->first_pixel = pixels[0];
    if (audio == nullptr && frames != 0) c->audio_calls = -1;
}

void adapter_on_audio(void* user, const int16_t* samples, size_t frames) {
    auto* c = static_cast<AdapterCapture*>(user);
    ++c->audio_calls;
    if (samples == nullptr && frames != 0) c->audio_calls = -1;
}
}  // namespace

GB_TEST(system_adapter_c_api) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    GbCore* core = gb_create();
    CHECK(core != nullptr);
    CHECK_EQ(gb_is_loaded(core), 0);
    CHECK_EQ(gb_is_cgb(core), 0);

    CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
    CHECK_EQ(gb_is_loaded(core), 1);
    CHECK_EQ(gb_is_cgb(core), 0);

    // Bus read/write
    CHECK_EQ(int(gb_bus_read(core, 0x0101)), 0xC3);  // JP opcode at the entry point
    gb_bus_write(core, 0xC123, 0x5A);
    CHECK_EQ(int(gb_bus_read(core, 0xC123)), 0x5A);

    AdapterCapture capture;
    GbHostCallbacks callbacks{&capture, adapter_on_frame, adapter_on_audio};
    gb_set_callbacks(core, callbacks);

    // First frame runs with the LCD off (the ROM sets up VRAM first).
    const int cycles = gb_run_frame(core);
    CHECK(cycles >= 70224);
    CHECK_EQ(capture.frames, 1);
    CHECK_EQ(capture.width, 160);
    CHECK_EQ(capture.height, 144);
    CHECK(capture.audio_frames > 700);
    CHECK_EQ(capture.audio_calls, 1);

    // Later frames draw; check the first pixel (top-left BG tile -> color 2)
    for (int i = 0; i < 5; ++i) gb_run_frame(core);
    CHECK_EQ(capture.first_pixel, 0xFF306230u);

    // Save-state through the C API
    const size_t state_size = gb_save_state(core, nullptr, 0);
    CHECK(state_size > 100000);
    std::vector<uint8_t> state(state_size);
    CHECK_EQ(gb_save_state(core, state.data(), state.size()), state_size);
    // Too small a buffer: size is still returned, nothing is written
    std::vector<uint8_t> tiny(10, 0xEE);
    CHECK_EQ(gb_save_state(core, tiny.data(), tiny.size()), state_size);
    CHECK_EQ(int(tiny[0]), 0xEE);

    // Change state, then restore
    gb_set_buttons(core, buttons::kA);
    for (int i = 0; i < 3; ++i) gb_run_frame(core);
    CHECK_EQ(int(gb_bus_read(core, 0xFFFF)), 0x00);
    CHECK_EQ(gb_load_state(core, state.data(), state.size()), 1);
    gb_set_buttons(core, 0);
    for (int i = 0; i < 2; ++i) gb_run_frame(core);
    CHECK_EQ(capture.first_pixel, 0xFF306230u);  // BGP still 0xE4 (not inverted)

    // Step API
    const uint16_t pc_before = static_cast<uint16_t>((gb_bus_read(core, 0xFF00) & 0) + 0);  // unused
    (void)pc_before;
    CHECK(gb_step_instruction(core) >= 4);
    CHECK(gb_run_frame(core) > 0);

    // Battery RAM API (no RAM on this ROM)
    CHECK_EQ(gb_get_save_ram_size(core), size_t(0));
    CHECK_EQ(gb_read_save_ram(core, nullptr, 0), size_t(0));
    CHECK_EQ(gb_write_save_ram(core, nullptr, 0), 1);  // 0 bytes match 0 bytes of RAM
    CHECK_EQ(gb_write_save_ram(core, nullptr, 4), 0);  // null pointer with data is rejected

    // Error handling
    const uint8_t bad_rom[8] = {0, 0, 0, 0, 0, 0, 0, 0};
    CHECK_EQ(gb_load_rom(core, bad_rom, sizeof(bad_rom)), 0);
    CHECK(std::strlen(gb_last_error(core)) > 0);
    CHECK_EQ(gb_load_rom(core, nullptr, 5), 0);
    CHECK_EQ(gb_load_state(core, state.data(), 4), 0);

    gb_destroy(core);
}

GB_TEST(system_rom_file_loading_and_reset) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    // Invalid ROMs are rejected with an error message
    CHECK(!gb.load_rom(std::vector<uint8_t>(10, 0), &error));
    CHECK(!error.empty());
    CHECK(!gb.loaded());

    // Unsupported cartridge type (0x21) is rejected with a hex type
    std::vector<uint8_t> badtype(32768, 0xFF);
    badtype[0x147] = 0x21;
    badtype[0x148] = 0x00;
    badtype[0x149] = 0x00;
    error.clear();
    CHECK(!gb.load_rom(badtype, &error));
    CHECK(error.find("unsupported") != std::string::npos);
    CHECK(error.find("0x21") != std::string::npos);

    CHECK(gb.load_rom(rom, &error));
    gb.write(0xC000, 0x42);
    gb.write(0xFF80, 0x99);
    gb.set_buttons(buttons::kStart);
    gb.run_frame();
    gb.reset();
    CHECK_EQ(int(gb.read(0xC000)), 0x00);
    CHECK_EQ(int(gb.read(0xFF80)), 0x00);
    CHECK_EQ(int(gb.joypad().buttons()), 0);
    CHECK_EQ(int(gb.cpu().pc), 0x0100);
    CHECK_EQ(int(gb.read(0xFF0F)), 0xE1);

    // Fresh machine: load a ROM without calling load_rom on a cart -> reset is safe
    GameBoy empty;
    empty.reset();
    CHECK(!empty.loaded());
    CHECK_EQ(int(empty.read(0x0100)), 0xFF);
}

GB_TEST(system_wram_banking_and_echo_ram) {
    // Build a CGB-flagged ROM so SVBK and the extra WRAM banks exist.
    std::vector<uint8_t> rom(32768, 0xFF);
    rom[0x143] = 0x80;
    rom[0x147] = 0x00;
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    GameBoy gb;
    std::string error;
    CHECK(gb.load_rom(rom, &error));
    CHECK(gb.is_cgb());

    // WRAM bank 0 at 0xC000 is fixed
    gb.write(0xC000, 0x11);
    // 0xD000 uses SVBK, default bank 1 (SVBK post-boot reads $F8: value 0)
    CHECK_EQ(int(gb.read(0xFF70)), 0xF8);
    gb.write(0xD000, 0x21);
    gb.write(0xFF70, 0x02);
    CHECK_EQ(int(gb.read(0xFF70)), 0xFA);
    gb.write(0xD000, 0x22);
    gb.write(0xFF70, 0x00);  // 0 maps to bank 1
    CHECK_EQ(int(gb.read(0xFF70)), 0xF8);
    CHECK_EQ(int(gb.read(0xD000)), 0x21);
    gb.write(0xFF70, 0x02);
    CHECK_EQ(int(gb.read(0xD000)), 0x22);
    CHECK_EQ(int(gb.read(0xC000)), 0x11);  // bank 0 untouched
    // Echo RAM mirrors 0xC000-0xDDFF
    CHECK_EQ(int(gb.read(0xE000)), 0x11);
    CHECK_EQ(int(gb.read(0xF000)), 0x22);
    gb.write(0xE001, 0x33);
    CHECK_EQ(int(gb.read(0xC001)), 0x33);

    // DMG: SVBK does not exist
    std::vector<uint8_t> dmg = rom;
    dmg[0x143] = 0x00;
    CHECK(gb.load_rom(dmg, &error));
    CHECK(!gb.is_cgb());
    CHECK_EQ(int(gb.read(0xFF70)), 0xFF);
    gb.write(0xD000, 0x44);
    gb.write(0xFF70, 0x02);  // ignored
    CHECK_EQ(int(gb.read(0xD000)), 0x44);

    // HRAM and IE
    gb.write(0xFF80, 0x12);
    gb.write(0xFFFE, 0x34);
    CHECK_EQ(int(gb.read(0xFF80)), 0x12);
    CHECK_EQ(int(gb.read(0xFFFE)), 0x34);
    gb.write(0xFFFF, 0x1F);
    CHECK_EQ(int(gb.read(0xFFFF)), 0x1F);
    CHECK_EQ(int(gb.pending_interrupts()), 0x01);  // IE & IF (VBlank flag from boot)
    gb.acknowledge_interrupt(kIrqVBlank);
    CHECK_EQ(int(gb.pending_interrupts()), 0x00);
}

GB_TEST(system_oam_dma) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK(gb.load_rom(rom, &error));
    // Prepare source data in WRAM at 0xC200..0xC29F (160 bytes)
    for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xC200 + i), uint8_t(i));
    // Turn the LCD off so OAM reads are not blocked
    gb.ppu().write_reg(0x40, 0x00);
    gb.write(0xFF46, 0xC2);  // start DMA
    // During the 1-M-cycle startup delay the bus is still free.
    CHECK_EQ(int(gb.read(0xFF46)), 0xC2);
    // DMA takes 1 delay cycle + 160 M-cycles (one byte per M-cycle)
    for (int i = 0; i < 161; ++i) gb.tick();
    CHECK_EQ(int(gb.read(0xFF46)), 0xC2);  // register readable again
    CHECK_EQ(int(gb.ppu().read_oam(0x0000)), 0x00);
    CHECK_EQ(int(gb.ppu().read_oam(0x0001)), 0x01);
    CHECK_EQ(int(gb.ppu().read_oam(0x009F)), 0x9F);
}

GB_TEST(system_oam_dma_bus_conflict) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK(gb.load_rom(rom, &error));
    for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xC200 + i), uint8_t(i));
    gb.write(0xC300, 0x55);
    gb.ppu().write_reg(0x40, 0x00);  // LCD off: OAM directly readable
    gb.write(0xFF80, 0x11);

    gb.write(0xFF46, 0xC2);  // start DMA (1 M-cycle startup delay)
    gb.tick();               // delay consumed; transfer owns the bus now
    // DMG with a WRAM source: only HRAM and FF46 stay accessible; ROM,
    // WRAM, VRAM, OAM and the other IO/IE addresses conflict.
    CHECK_EQ(int(gb.read(0xC200)), 0xFF);
    CHECK_EQ(int(gb.read(0x0100)), 0xFF);
    CHECK_EQ(int(gb.read(0xFE00)), 0xFF);
    CHECK_EQ(int(gb.read(0x8000)), 0xFF);
    CHECK_EQ(int(gb.read(0xFFFF)), 0xFF);
    CHECK_EQ(int(gb.read(0xFF47)), 0xFF);
    CHECK_EQ(int(gb.read(0xFF46)), 0xC2);  // FF46 readback works
    gb.write(0x8000, 0x55);   // VRAM write ignored
    gb.write(0xFE05, 0x66);   // OAM write ignored
    gb.write(0xC300, 0x99);   // WRAM write ignored
    gb.write(0xFF47, 0x00);   // IO write ignored
    gb.write(0xFFFF, 0x1F);   // IE write ignored
    gb.write(0xFF80, 0x77);   // HRAM stays accessible
    gb.write(0xFF90, 0x88);
    CHECK_EQ(int(gb.read(0xFF80)), 0x77);
    CHECK_EQ(int(gb.read(0xFF90)), 0x88);

    // The DMA engine still reads its source correctly (bypasses the conflict).
    for (int i = 0; i < 160; ++i) gb.tick();
    CHECK(!gb.oam_dma_active());
    CHECK_EQ(int(gb.ppu().read_oam(0x0000)), 0x00);
    CHECK_EQ(int(gb.ppu().read_oam(0x0001)), 0x01);
    CHECK_EQ(int(gb.ppu().read_oam(0x0005)), 0x05);  // dropped write FE05 did not land
    CHECK_EQ(int(gb.ppu().read_oam(0x009F)), 0x9F);
    // Access is back; dropped writes did not land.
    CHECK_EQ(int(gb.read(0x8000)), 0x00);
    CHECK_EQ(int(gb.read(0xC200)), 0x00);
    CHECK_EQ(int(gb.read(0xC201)), 0x01);
    CHECK_EQ(int(gb.read(0xC300)), 0x55);
    CHECK_EQ(int(gb.read(0xFF47)), 0xFC);  // post-boot BGP stayed unchanged
    CHECK_EQ(int(gb.read(0xFFFF)), 0x00);
}

GB_TEST(system_oam_dma_microtiming) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK(gb.load_rom(rom, &error));
    gb.ppu().write_reg(0x40, 0x00);  // LCD off
    for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xC200 + i), uint8_t(i));
    gb.write(0xC200, 0xAB);
    gb.write(0xC201, 0xCD);
    gb.write(0x8000, 0x11);

    gb.write(0xFF46, 0xC2);
    // The current access is not disturbed: the bus is still free during the
    // startup delay and no byte has been copied yet.
    CHECK_EQ(int(gb.ppu().read_oam(0x0000)), 0x00);
    CHECK_EQ(int(gb.read(0x8000)), 0x11);
    CHECK(!gb.oam_dma_active());
    gb.tick();  // startup M-cycle ends; still no byte copied
    CHECK_EQ(int(gb.ppu().read_oam(0x0000)), 0x00);
    CHECK(gb.oam_dma_active());
    CHECK_EQ(int(gb.read(0x8000)), 0xFF);  // conflict is now active
    gb.tick();  // first byte (index 0) copied
    CHECK_EQ(int(gb.ppu().read_oam(0x0000)), 0xAB);
    CHECK_EQ(int(gb.ppu().read_oam(0x0001)), 0x00);
    gb.write(0xC201, 0xAA);  // WRAM is on the DMA bus: write ignored
    CHECK_EQ(int(gb.read(0xC201)), 0xFF);
    gb.tick();  // index 1 still reads the original source byte
    CHECK_EQ(int(gb.ppu().read_oam(0x0001)), 0xCD);
    for (int i = 0; i < 158; ++i) gb.tick();
    CHECK(!gb.oam_dma_active());
    CHECK_EQ(int(gb.ppu().read_oam(0x0000)), 0xAB);
    CHECK_EQ(int(gb.ppu().read_oam(0x0001)), 0xCD);
    CHECK_EQ(int(gb.ppu().read_oam(0x0002)), 0x02);
    CHECK_EQ(int(gb.ppu().read_oam(0x009F)), 0x9F);
    CHECK_EQ(int(gb.ppu().read_oam(0x0005)), 0x05);
    CHECK_EQ(int(gb.read(0x8000)), 0x11);  // no conflict after completion
    CHECK_EQ(int(gb.read(0xC201)), 0xCD);  // ignored write never landed
}

// ---------------------------------------------------------------------------
// Boot ROM support (self-written test boot ROMs, no Nintendo code)
// ---------------------------------------------------------------------------

GB_TEST(system_boot_rom_dmg) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    const std::vector<uint8_t> boot = make_test_dmg_boot();

    GameBoy gb;
    std::string error;
    // Invalid boot ROM sizes are rejected
    CHECK(!gb.set_boot_rom(std::vector<uint8_t>(100, 0), &error));
    CHECK(error.find("boot ROM") != std::string::npos);
    CHECK(!gb.set_boot_rom(std::vector<uint8_t>(512, 0), &error));
    CHECK(!gb.has_boot_rom());

    CHECK(gb.set_boot_rom(boot, &error));
    CHECK(gb.has_boot_rom());
    CHECK(gb.load_rom(rom, &error));
    CHECK(gb.boot_rom_active());

    // Power-on state with boot ROM mapped: CPU at 0x0000, registers 0, LCD off,
    // DIV = 0, IF without VBlank, APU powered off.
    CHECK_EQ(int(gb.cpu().pc), 0x0000);
    CHECK_EQ(int(gb.cpu().a), 0x00);
    CHECK_EQ(int(gb.cpu().sp), 0x0000);
    CHECK_EQ(int(gb.read(0x0000)), 0x3E);
    CHECK_EQ(int(gb.read(0x00FF)), 0x50);
    CHECK_EQ(int(gb.read(0x0100)), int(rom[0x0100]));
    CHECK_EQ(int(gb.read(0xFF40)), 0x00);  // LCD off
    CHECK_EQ(int(gb.read(0xFF04)), 0x00);  // DIV = 0
    CHECK_EQ(int(gb.read(0xFF0F)), 0xE0);  // IF = 0
    CHECK_EQ(int(gb.read(0xFF26)), 0x70);  // APU off
    CHECK_EQ(int(gb.read(0xFF0F) & 0x01), 0);

    // Execute the boot ROM instruction by instruction
    CHECK_EQ(gb.step_instruction(), 8);  // LD A,0x42
    CHECK_EQ(int(gb.cpu().pc), 0x0002);
    CHECK_EQ(int(gb.cpu().a), 0x42);
    CHECK(gb.timer().system_counter() != 0);  // timer running from power-on
    CHECK_EQ(gb.step_instruction(), 12);  // LDH (0x80),A
    CHECK_EQ(int(gb.read(0xFF80)), 0x42);
    CHECK_EQ(gb.step_instruction(), 8);  // LD A,0x01
    CHECK_EQ(gb.step_instruction(), 16);  // JP 0x00FE
    CHECK_EQ(int(gb.cpu().pc), 0x00FE);
    CHECK(gb.boot_rom_active());
    CHECK_EQ(int(gb.read(0x00FE)), 0xE0);
    CHECK_EQ(gb.step_instruction(), 12);  // LDH (0x50),A -> disables boot ROM
    CHECK_EQ(int(gb.cpu().pc), 0x0100);
    CHECK(!gb.boot_rom_active());
    CHECK_EQ(int(gb.read(0x0000)), int(rom[0x0000]));
    CHECK_EQ(int(gb.read(0x00FE)), int(rom[0x00FE]));

    // The cartridge runs normally after the boot ROM jumped to 0x0100
    run_until_serial(gb, 4);
    CHECK_EQ(serial_string(gb), std::string("GBOK"));
    for (int i = 0; i < 3; ++i) gb.run_frame();
    CHECK_EQ(pixel(gb, 0, 0), 0xFF306230u);
    CHECK_EQ(pixel(gb, 8, 0), 0xFF8BAC0Fu);

    // Reset with the boot ROM still set maps it again
    gb.reset();
    CHECK(gb.boot_rom_active());
    CHECK_EQ(int(gb.cpu().pc), 0x0000);
    CHECK_EQ(int(gb.cpu().a), 0x00);
    CHECK_EQ(int(gb.read(0xFF40)), 0x00);

    // Save-state taken while the boot ROM is mapped
    CHECK_EQ(gb.step_instruction(), 8);
    CHECK_EQ(gb.step_instruction(), 12);  // PC = 4, A = 0x42, HRAM[0] = 0x42
    const std::vector<uint8_t> boot_state = gb.save_state();
    // Finish boot and run the game
    gb.step_instruction();
    gb.step_instruction();
    gb.step_instruction();
    CHECK(!gb.boot_rom_active());
    run_until_serial(gb, 4);
    // Restore: boot ROM is mapped again and execution resumes inside it
    CHECK_MSG(gb.load_state(boot_state, &error), error);
    CHECK(gb.boot_rom_active());
    CHECK_EQ(int(gb.cpu().pc), 0x0004);
    CHECK_EQ(int(gb.cpu().a), 0x42);
    CHECK_EQ(int(gb.read(0x0000)), 0x3E);
    CHECK_EQ(gb.step_instruction(), 8);  // LD A,0x01
    CHECK_EQ(int(gb.cpu().a), 0x01);
    CHECK_EQ(gb.step_instruction(), 16);
    CHECK_EQ(gb.step_instruction(), 12);
    CHECK(!gb.boot_rom_active());
    CHECK_EQ(int(gb.cpu().pc), 0x0100);

    // Loading that state without the boot ROM is rejected
    GameBoy no_boot;
    CHECK(no_boot.load_rom(rom, &error));
    error.clear();
    CHECK(!no_boot.load_state(boot_state, &error));
    CHECK(error.find("boot ROM") != std::string::npos);

    // A boot ROM is only used by matching hardware: the DMG boot ROM is ignored
    // for a CGB cartridge (automatic CGB hardware), and vice versa.
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    GameBoy dmg_boot_cgb_cart;
    CHECK(dmg_boot_cgb_cart.set_boot_rom(boot, &error));
    CHECK(dmg_boot_cgb_cart.load_rom(cgb_rom, &error));
    CHECK(!dmg_boot_cgb_cart.boot_rom_active());
    CHECK_EQ(int(dmg_boot_cgb_cart.cpu().pc), 0x0100);
    CHECK_EQ(int(dmg_boot_cgb_cart.cpu().a), 0x11);

    GameBoy cgb_boot_dmg_cart;
    CHECK(cgb_boot_dmg_cart.set_boot_rom(make_test_cgb_boot(false), &error));
    CHECK(cgb_boot_dmg_cart.load_rom(rom, &error));
    CHECK(!cgb_boot_dmg_cart.boot_rom_active());
    CHECK_EQ(int(cgb_boot_dmg_cart.cpu().pc), 0x0100);
    CHECK_EQ(int(cgb_boot_dmg_cart.cpu().a), 0x01);

    // Clearing the boot ROM returns to the post-boot state on reset
    CHECK(gb.set_boot_rom({}, &error));
    CHECK(!gb.has_boot_rom());
    gb.reset();
    CHECK(!gb.boot_rom_active());
    CHECK_EQ(int(gb.cpu().pc), 0x0100);
    CHECK_EQ(int(gb.cpu().a), 0x01);
    CHECK_EQ(int(gb.cpu().sp), 0xFFFE);
    CHECK_EQ(int(gb.read(0xFF04)), 0xAB);
    CHECK_EQ(int(gb.read(0xFF0F)), 0xE1);
    CHECK_EQ(int(gb.read(0xFF40)), 0x91);
    CHECK_EQ(int(gb.read(0xFF26)), 0xF1);
}

GB_TEST(system_boot_rom_256_scroll_and_registers) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/boot_state_test.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    const std::vector<uint8_t> boot = make_scroll_boot();
    CHECK_EQ(int(boot.size()), 0x100);

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.set_boot_rom(boot, &error), error);
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.boot_rom_active());
    // Full 256-byte mapping at 0x0000-0x00FF; cartridge header stays mapped
    // at 0x0100 and writes to the ROM area do not alter the boot mapping.
    for (int i = 0; i < 0x100; ++i) {
        CHECK_EQ(int(gb.read(uint16_t(i))), int(boot[size_t(i)]));
    }
    CHECK_EQ(int(gb.read(0x0100)), int(rom[0x0100]));
    gb.write(0x0000, 0xFF);  // cartridge control write, not boot ROM
    CHECK_EQ(int(gb.read(0x0000)), int(boot[0x0000]));
    // Power-on state before the boot ROM executes.
    CHECK_EQ(int(gb.cpu().pc), 0x0000);
    CHECK_EQ(int(gb.read(0xFF40)), 0x00);  // LCD off
    CHECK_EQ(int(gb.read(0xFF42)), 0x00);
    CHECK_EQ(int(gb.read(0xFF43)), 0x00);
    CHECK_EQ(int(gb.read(0xFF04)), 0x00);  // DIV = 0
    CHECK_EQ(int(gb.read(0xFF0F) & 0x1F), 0x00);
    CHECK_EQ(int(gb.read(0xFF26)), 0x70);  // APU off

    // Execute the real boot ROM from 0x0000 until it writes FF50 at 0x00FE.
    int steps = 0;
    while (gb.boot_rom_active() && steps < 5000) {
        gb.step_instruction();
        ++steps;
    }
    CHECK(!gb.boot_rom_active());
    CHECK(steps > 100 && steps < 5000);
    CHECK_EQ(int(gb.cpu().pc), 0x0100);
    CHECK_EQ(int(gb.read(0x0000)), int(rom[0x0000]));  // boot ROM unmapped
    CHECK_EQ(int(gb.read(0x00FE)), int(rom[0x00FE]));
    CHECK_EQ(int(gb.read(0xFF80)), 0x5A);  // marker written at 0x00D0

    // Registers written by the boot ROM persist after unmapping.
    CHECK_EQ(int(gb.read(0xFF40)), 0x91);
    CHECK_EQ(int(gb.read(0xFF42)), 0x08);  // SCY
    CHECK_EQ(int(gb.read(0xFF43)), 0x08);  // SCX
    CHECK_EQ(int(gb.read(0xFF47)), 0xE4);  // BGP
    CHECK_EQ(int(gb.read(0xFF48)), 0xE4);  // OBP0
    CHECK_EQ(int(gb.read(0xFF49)), 0xE4);  // OBP1
    CHECK(gb.ppu().lcd_enabled());
    CHECK(gb.ppu().line() >= 2);  // boot waited for LY >= 2 with the LCD on

    // The scanlines rendered during boot use the scroll registers and BG map
    // the boot ROM wrote: SCX=SCY=8, map row 1 cell 1 = tile 1 (index 2).
    CHECK_EQ(pixel(gb, 0, 0), 0xFF306230u);  // tile 1 -> color 2
    CHECK_EQ(pixel(gb, 8, 0), 0xFF8BAC0Fu);  // tile 0 -> color 1
    CHECK_EQ(pixel(gb, 0, 1), 0xFF306230u);
    CHECK_EQ(pixel(gb, 8, 1), 0xFF8BAC0Fu);

    // The cartridge ROM itself verifies the boot-created register state and
    // reports BOOTOK over the serial port.
    run_until_serial(gb, 6, 10);
    CHECK_EQ(serial_string(gb), std::string("BOOTOK"));

    // A second reset remaps the boot ROM and returns to power-on state.
    gb.reset();
    CHECK(gb.boot_rom_active());
    CHECK_EQ(int(gb.cpu().pc), 0x0000);
    CHECK_EQ(int(gb.read(0xFF40)), 0x00);
    CHECK_EQ(int(gb.read(0xFF80)), 0x00);
}

GB_TEST(system_boot_rom_cgb_and_compat) {
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!dmg_rom.empty() && !cgb_rom.empty());
    if (dmg_rom.empty() || cgb_rom.empty()) return;

    // ---- DMG cartridge on CGB hardware with a colourising CGB boot ROM ----
    GameBoy gb;
    std::string error;
    CHECK(!gb.set_hardware_mode(3, &error));
    CHECK(!error.empty());
    const std::vector<uint8_t> compat_boot = make_test_cgb_boot(true);
    CHECK(gb.set_boot_rom(compat_boot, &error));
    CHECK_MSG(gb.set_hardware_mode(2, &error), error);
    CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
    CHECK(gb.hardware_cgb());
    CHECK(gb.dmg_compat());
    CHECK(!gb.is_cgb());
    CHECK(gb.boot_rom_active());
    CHECK_EQ(int(gb.cpu().a), 0x00);
    CHECK_EQ(int(gb.cpu().pc), 0x0000);

    // CGB boot mapping: 0x0000-0x00FF and 0x0200-0x08FF from the boot ROM,
    // cartridge header/entry at 0x0100-0x01FF, nothing at 0x0900+.
    CHECK_EQ(int(gb.read(0x0000)), 0xC3);
    CHECK_EQ(int(gb.read(0x0001)), 0x00);
    CHECK_EQ(int(gb.read(0x0002)), 0x02);
    CHECK_EQ(int(gb.read(0x0100)), int(dmg_rom[0x0100]));
    CHECK_EQ(int(gb.read(0x0200)), 0x3E);  // first byte of the second half
    CHECK_EQ(int(gb.read(0x08FE)), 0x00);
    CHECK_EQ(int(gb.read(0x08FF)), 0x00);
    CHECK_EQ(int(gb.read(0x0900)), int(dmg_rom[0x0900]));
    CHECK_EQ(gb.step_instruction(), 16);  // JP 0x0200 from the boot ROM
    CHECK_EQ(int(gb.cpu().pc), 0x0200);
    CHECK(gb.boot_rom_active());

    // Boot ROM colourises palette 0, sets WRAM[0] = 0x5A, writes KEY0 = 0x04,
    // disables the boot ROM and falls into the cartridge at 0x0100.
    run_until_serial(gb, 4);
    CHECK_EQ(serial_string(gb), std::string("GBOK"));
    CHECK(!gb.boot_rom_active());
    CHECK_EQ(int(gb.read(0xC000)), 0x5A);
    CHECK_EQ(int(gb.read(0xFF4C)), 0xFF);  // KEY0 read returns 0xFF
    // Full CGB-only CPU features stay disabled in compatibility mode.
    CHECK_EQ(int(gb.read(0xFF4F)), 0xFE);  // VBK: $FE in Non-CGB mode
    CHECK_EQ(int(gb.read(0xFF4D)), 0xFF);  // KEY1
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);  // HDMA5
    CHECK_EQ(int(gb.read(0xFF70)), 0xFF);  // SVBK
    gb.write(0xFF4F, 0x01);
    CHECK_EQ(int(gb.read(0xFF4F)), 0xFE);
    gb.write(0xFF4D, 0x01);
    CHECK_EQ(int(gb.read(0xFF4D)), 0xFF);
    gb.cpu_stop();
    CHECK(!gb.double_speed());
    CHECK(gb.stop_halted());  // low-power STOP on CGB DMG compatibility

    for (int i = 0; i < 3; ++i) gb.run_frame();
    // BGP 0xE4 indexes CGB BG palette 0: tile 1 (index 2) -> green,
    // tile 0 (index 1) -> red.
    CHECK_EQ(pixel(gb, 0, 0), 0xFF00FF00u);
    CHECK_EQ(pixel(gb, 8, 0), 0xFFFF0000u);
    gb.set_buttons(buttons::kA);
    for (int i = 0; i < 4; ++i) gb.run_frame();
    CHECK(serial_contains(gb, 'A'));
    // BGP 0x1B swaps the shades: index 2 -> red, index 1 -> green.
    CHECK_EQ(pixel(gb, 0, 0), 0xFFFF0000u);
    CHECK_EQ(pixel(gb, 8, 0), 0xFF00FF00u);

    // ---- DMG cartridge on CGB hardware without a boot ROM ----
    GameBoy compat;
    CHECK_MSG(compat.set_hardware_mode(2, &error), error);
    CHECK_MSG(compat.load_rom(dmg_rom, &error), error);
    CHECK(compat.hardware_cgb());
    CHECK(compat.dmg_compat());
    CHECK(!compat.is_cgb());
    CHECK(!compat.boot_rom_active());
    CHECK_EQ(int(compat.cpu().a), 0x11);  // CGB post-boot registers
    run_until_serial(compat, 4);
    CHECK_EQ(serial_string(compat), std::string("GBOK"));
    for (int i = 0; i < 3; ++i) compat.run_frame();
    // Seeded DMG-like CGB palette: index 2 -> RGB555 shade 2, index 1 -> shade 1
    CHECK_EQ(pixel(compat, 0, 0), 0xFF316331u);
    CHECK_EQ(pixel(compat, 8, 0), 0xFF8CAD08u);
    compat.set_buttons(buttons::kA);
    for (int i = 0; i < 4; ++i) compat.run_frame();
    CHECK_EQ(pixel(compat, 0, 0), 0xFF8CAD08u);
    CHECK_EQ(pixel(compat, 8, 0), 0xFF316331u);

    // ---- CGB cartridge with a CGB boot ROM runs in full CGB mode ----
    GameBoy cgb;
    CHECK(cgb.set_boot_rom(make_test_cgb_boot(false), &error));
    CHECK_MSG(cgb.load_rom(cgb_rom, &error), error);
    CHECK(cgb.hardware_cgb());
    CHECK(!cgb.dmg_compat());
    CHECK(cgb.is_cgb());
    CHECK(cgb.boot_rom_active());
    CHECK_EQ(cgb.read(0x0200), 0x3E);
    CHECK_EQ(cgb.read(0x08FE), 0x00);
    CHECK_EQ(int(cgb.read(0x0100)), int(cgb_rom[0x0100]));
    CHECK_EQ(cgb.step_instruction(), 16);  // JP 0x0200
    CHECK_EQ(int(cgb.cpu().pc), 0x0200);
    run_until_serial(cgb, 5);
    CHECK_EQ(serial_string(cgb), std::string("CGBOK"));
    CHECK(!cgb.boot_rom_active());
    CHECK_EQ(int(cgb.read(0xC000)), 0x5A);
    for (int i = 0; i < 3; ++i) cgb.run_frame();
    CHECK_EQ(pixel(cgb, 0, 0), 0xFFFF0000u);
    CHECK_EQ(pixel(cgb, 8, 0), 0xFF00FF00u);
    // Full CGB mode keeps KEY1/double speed
    cgb.write(0xFF4D, 0x01);
    CHECK_EQ(int(cgb.read(0xFF4D) & 0x01), 0x01);
    cgb.cpu_stop();
    CHECK(cgb.stop_waiting());
    finish_stop_wait(cgb);
    CHECK(cgb.double_speed());

    // ---- Forced DMG hardware rejects CGB-only cartridges ----
    std::vector<uint8_t> cgb_only(32768, 0xFF);
    cgb_only[0x100] = 0x00;
    cgb_only[0x101] = 0xC3;
    cgb_only[0x102] = 0x50;
    cgb_only[0x103] = 0x01;
    cgb_only[0x143] = 0xC0;
    cgb_only[0x147] = 0x00;
    cgb_only[0x148] = 0x00;
    cgb_only[0x149] = 0x00;
    GameBoy forced_dmg;
    CHECK_MSG(forced_dmg.set_hardware_mode(1, &error), error);
    error.clear();
    CHECK(!forced_dmg.load_rom(cgb_only, &error));
    CHECK(error.find("CGB-only") != std::string::npos);
    CHECK(!forced_dmg.loaded());
    GameBoy auto_cgb;
    CHECK_MSG(auto_cgb.load_rom(cgb_only, &error), error);
    CHECK(auto_cgb.hardware_cgb());
    CHECK(auto_cgb.is_cgb());
    error.clear();
    CHECK(!auto_cgb.set_hardware_mode(1, &error));
    CHECK(error.find("CGB-only") != std::string::npos);
    CHECK(auto_cgb.hardware_cgb());  // mode unchanged after rejected switch
}

// ---------------------------------------------------------------------------
// HDMA / GDMA CPU pause
// ---------------------------------------------------------------------------

GB_TEST(system_hdma_gdma_cpu_pause) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    std::string error;

    // ---- General-purpose DMA: progressive 16-byte blocks, 8 M-cycles/block ----
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    for (int i = 0; i < 32; ++i) gb.write(uint16_t(0xC000 + i), uint8_t(0x10 + i));
    gb.write(0xFF51, 0xC0);
    gb.write(0xFF52, 0x00);
    gb.write(0xFF53, 0x98);  // dest 0x9800 -> VRAM offset 0x1800
    gb.write(0xFF54, 0x00);
    gb.write(0xFF55, 0x01);  // GDMA, 2 blocks of 16 bytes
    CHECK_EQ(gb.read(0xFF55), 0x01);  // active, 2 blocks remaining
    CHECK_EQ(gb.ppu().read_vram_bank(0, 0x1800), 0x00);  // starts after the write
    gb.tick();  // startup tick: still not copied
    CHECK_EQ(gb.ppu().read_vram_bank(0, 0x1800), 0x00);
    CHECK_EQ(gb.read(0xFF55), 0x01);
    const uint16_t pc0 = gb.cpu().pc;
    const uint32_t ic0 = gb.instruction_count();
    {
        const int cycles = gb.step_instruction();
        // 2 blocks * 8 M-cycles = 64 T stall at the first bus access, then
        // the instruction finishes normally in the same step.
        CHECK(cycles >= 64 + 4 && cycles <= 64 + 24);
    }
    CHECK_EQ(gb.ppu().read_vram_bank(0, 0x1800), 0x10);
    CHECK_EQ(gb.ppu().read_vram_bank(0, 0x181F), 0x2F);
    CHECK_EQ(gb.read(0xFF55), 0xFF);  // completed
    CHECK(gb.cpu().pc != pc0);
    CHECK_EQ(gb.instruction_count(), ic0 + 1);
    CHECK(gb.step_instruction() > 0);  // next call executes an instruction
    CHECK_EQ(gb.instruction_count(), ic0 + 2);

    // Progressive GDMA timing: 2 bytes per normal M-cycle within 8 ticks.
    for (int i = 0; i < 0x10; ++i) gb.ppu().write_vram_bank(0, uint16_t(0x1800 + i), 0xCC);
    gb.write(0xFF51, 0xC0);
    gb.write(0xFF52, 0x00);
    gb.write(0xFF53, 0x98);
    gb.write(0xFF54, 0x00);
    gb.write(0xFF55, 0x00);  // GDMA, 1 block
    CHECK_EQ(gb.read(0xFF55), 0x00);
    CHECK_EQ(gb.ppu().read_vram_bank(0, 0x1800), 0xCC);
    gb.tick();  // startup tick after access
    CHECK_EQ(gb.ppu().read_vram_bank(0, 0x1800), 0xCC);
    gb.tick();  // 2 bytes copied
    CHECK_EQ(gb.ppu().read_vram_bank(0, 0x1800), 0x10);
    CHECK_EQ(gb.ppu().read_vram_bank(0, 0x1801), 0x11);
    CHECK_EQ(gb.ppu().read_vram_bank(0, 0x1802), 0xCC);
    gb.tick();  // 4 bytes copied
    CHECK_EQ(gb.ppu().read_vram_bank(0, 0x1803), 0x13);
    CHECK_EQ(gb.ppu().read_vram_bank(0, 0x1804), 0xCC);
    for (int i = 0; i < 6; ++i) gb.tick();  // remaining 6 ticks -> 16 bytes
    CHECK_EQ(gb.ppu().read_vram_bank(0, 0x180F), 0x1F);
    CHECK_EQ(gb.read(0xFF55), 0xFF);

    // ---- Double speed: each block pauses 16 CPU M-cycles, 1 byte per tick ----
    GameBoy ds;
    CHECK_MSG(ds.load_rom(rom, &error), error);
    for (int i = 0; i < 16; ++i) ds.write(uint16_t(0xC000 + i), uint8_t(0x20 + i));
    ds.ppu().write_reg(0x40, 0x00);  // LCD off
    ds.write(0xFF51, 0xC0);
    ds.write(0xFF52, 0x00);
    ds.write(0xFF53, 0x98);
    ds.write(0xFF54, 0x00);
    ds.write(0xFF4D, 0x01);
    ds.cpu_stop();
    finish_stop_wait(ds);
    CHECK(ds.double_speed());
    ds.write(0xFF55, 0x00);
    ds.tick();  // startup tick after access
    CHECK_EQ(ds.ppu().read_vram_bank(0, 0x1800), 0x00);
    {
        const uint16_t pc_before = ds.cpu().pc;
        const uint32_t ic_before = ds.instruction_count();
        const int cycles = ds.step_instruction();
        // 16 CPU M-cycles * 4 T stall + one executed instruction.
        CHECK(cycles >= 64 + 4 && cycles <= 64 + 24);
        CHECK(ds.cpu().pc != pc_before);
        CHECK_EQ(ds.instruction_count(), ic_before + 1);
    }
    CHECK_EQ(ds.ppu().read_vram_bank(0, 0x1800), 0x20);
    CHECK_EQ(ds.ppu().read_vram_bank(0, 0x180F), 0x2F);
    CHECK_EQ(ds.read(0xFF55), 0xFF);

    // ---- HBlank DMA: one block per HBlank, CPU paused 8 M-cycles each ----
    GameBoy hdma;
    CHECK_MSG(hdma.load_rom(rom, &error), error);
    for (int i = 0; i < 32; ++i) hdma.write(uint16_t(0xC000 + i), uint8_t(0x40 + i));
    hdma.ppu().write_vram_bank(0, 0x1800, 0xEE);
    hdma.write(0xFF51, 0xC0);
    hdma.write(0xFF52, 0x00);
    hdma.write(0xFF53, 0x98);
    hdma.write(0xFF54, 0x00);
    CHECK_EQ(hdma.ppu().mode(), 2);
    hdma.write(0xFF55, 0x81);  // HBlank DMA, 2 blocks
    CHECK_EQ(hdma.ppu().read_vram_bank(0, 0x1800), 0xEE);  // not copied yet
    CHECK_EQ(hdma.read(0xFF55), 0x01);  // active, 1 block remaining

    // Dot 0 -> dot 252 (mode 0): first block transfer starts, bytes follow
    // over the next 8 CPU M-cycles.
    for (int i = 0; i < 63; ++i) hdma.tick();
    CHECK_EQ(hdma.ppu().mode(), 0);
    CHECK_EQ(hdma.ppu().read_vram_bank(0, 0x1800), 0xEE);  // startup tick done
    CHECK_EQ(hdma.read(0xFF55), 0x01);
    const uint16_t pc1 = hdma.cpu().pc;
    const uint32_t ic1 = hdma.instruction_count();
    {
        const int cycles = hdma.step_instruction();
        // CPU stalls at its bus access during the 8-M-cycle HDMA block, then
        // completes the instruction in the same step.
        CHECK(cycles >= 32 + 4 && cycles <= 32 + 24);
    }
    CHECK_EQ(hdma.ppu().read_vram_bank(0, 0x1800), 0x40);
    CHECK_EQ(hdma.ppu().read_vram_bank(0, 0x180F), 0x4F);
    CHECK_EQ(hdma.ppu().read_vram_bank(0, 0x1810), 0x00);
    CHECK_EQ(hdma.read(0xFF55), 0x00);  // active, 1 block remaining
    CHECK(hdma.cpu().pc != pc1);
    CHECK_EQ(hdma.instruction_count(), ic1 + 1);
    CHECK(hdma.step_instruction() > 0);
    CHECK_EQ(hdma.instruction_count(), ic1 + 2);

    // Advance to the next scanline's HBlank: second block starts, not yet copied.
    for (int guard = 0; guard < 400; ++guard) {
        if (hdma.ppu().line() == 1 && hdma.ppu().mode() == 0) break;
        hdma.tick();
    }
    CHECK_EQ(hdma.ppu().line(), 1);
    CHECK_EQ(hdma.ppu().mode(), 0);
    CHECK_EQ(hdma.ppu().read_vram_bank(0, 0x1810), 0x00);
    CHECK_EQ(hdma.read(0xFF55), 0x00);
    const uint16_t pc2 = hdma.cpu().pc;
    const uint32_t ic2 = hdma.instruction_count();
    CHECK(hdma.step_instruction() >= 32 + 4);
    CHECK_EQ(hdma.ppu().read_vram_bank(0, 0x1810), 0x50);
    CHECK_EQ(hdma.ppu().read_vram_bank(0, 0x181F), 0x5F);
    CHECK_EQ(hdma.read(0xFF55), 0xFF);  // all blocks done
    CHECK(hdma.cpu().pc != pc2);
    CHECK_EQ(hdma.instruction_count(), ic2 + 1);
    CHECK(hdma.step_instruction() > 0);
}

// ---------------------------------------------------------------------------
// Round 7: FIFO/window ROM, OAM bug ROM, LCD glitch ROM, DMA bus ROM
// ---------------------------------------------------------------------------

GB_TEST(system_ppu_fifo_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/ppu_fifo_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (ppu_fifo_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    run_until_serial(gb, 6);
    CHECK_EQ(serial_string(gb), std::string("FIFOOK"));

    const uint32_t col0 = 0xFF9BBC0Fu;
    const uint32_t col1 = 0xFF8BAC0Fu;
    const uint32_t col2 = 0xFF306230u;
    const uint32_t col3 = 0xFF0F380Fu;
    // Line 0: WX=200 means the window never starts; pure BG (tile 2 index 3).
    CHECK_EQ(pixel(gb, 0, 0), col3);
    CHECK_EQ(pixel(gb, 159, 0), col3);
    // Line 1: LYC handler set WX=7. The window line counter must still be 0,
    // so tile 0 row 0 (index 1 -> col1) is shown, not row 1 (index 2).
    CHECK_EQ(pixel(gb, 0, 1), col1);
    CHECK_EQ(pixel(gb, 159, 1), col1);
    // Line 2: window now uses window line 1 (tile 0 row 1 -> index 2).
    CHECK_EQ(pixel(gb, 0, 2), col2);
    // Line 16 sprites via FIFO: sprite 1 at x=12..19 (tile 0 row 0 -> col1),
    // sprite 0 at x=16..23 (tile 2 -> index 3 -> col3). Overlap x=16..19:
    // DMG smaller-X rule gives sprite 1 (col1), x=20..23 shows sprite 0.
    CHECK_EQ(pixel(gb, 12, 16), col1);
    CHECK_EQ(pixel(gb, 16, 16), col1);
    CHECK_EQ(pixel(gb, 19, 16), col1);
    CHECK_EQ(pixel(gb, 20, 16), col3);
    CHECK_EQ(pixel(gb, 23, 16), col3);
    CHECK_EQ(pixel(gb, 24, 16), col2);  // window line 15 -> row 7 index 2
    (void)col0;
}

GB_TEST(system_oam_bug_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/oam_bug_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (oam_bug_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    run_until_serial(gb, 5);
    CHECK_EQ(serial_string(gb), std::string("OAMOK"));
    CHECK(!gb.lcd_enabled());

    // The ROM filled OAM with byte pattern 0,1,2,... and wrote FE10 in mode 2.
    // Verify exactly one row r>=1 matches the write-corruption formula; row 0
    // and all other rows keep the pattern.
    int corrupted_rows = 0;
    int corrupted = -1;
    for (int row = 0; row < 20; ++row) {
        bool differs = false;
        for (int j = 0; j < 8; ++j) {
            int addr = row * 8 + j;
            if (gb.ppu().read_oam(uint16_t(addr)) != uint8_t(addr)) differs = true;
        }
        if (differs) {
            ++corrupted_rows;
            corrupted = row;
        }
    }
    CHECK_EQ(corrupted_rows, 1);
    CHECK(corrupted >= 1 && corrupted <= 19);
    if (corrupted >= 1) {
        const int base = corrupted * 8;
        const int prev = base - 8;
        auto orig = [](int a) { return uint16_t(uint8_t(a)); };
        const uint16_t a = uint16_t(orig(base) | (orig(base + 1) << 8));
        const uint16_t b = uint16_t(orig(prev) | (orig(prev + 1) << 8));
        const uint16_t c = uint16_t(orig(prev + 4) | (orig(prev + 5) << 8));
        const uint16_t exp = uint16_t(((a ^ c) & (b ^ c)) ^ c);
        CHECK_EQ(int(gb.ppu().read_oam(uint16_t(base))), int(exp & 0xFF));
        CHECK_EQ(int(gb.ppu().read_oam(uint16_t(base + 1))), int(exp >> 8));
        for (int j = 2; j < 8; ++j) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(base + j))),
                     int(gb.ppu().read_oam(uint16_t(prev + j))));
        }
    }
    // Row 0 (objects 0 and 1) was never touched.
    for (int j = 0; j < 8; ++j) CHECK_EQ(int(gb.ppu().read_oam(uint16_t(j))), j);
}

GB_TEST(system_lcd_glitch_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/lcd_glitch_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (lcd_glitch_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    run_until_serial(gb, 5);
    CHECK_EQ(serial_string(gb), std::string("LCDOK"));
    CHECK(gb.lcd_enabled());
    CHECK(gb.ppu().lcdc() & 0x80);
}

GB_TEST(system_dma_bus_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dma_bus_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (dma_bus_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.is_cgb());
    run_until_serial(gb, 5);
    CHECK_EQ(serial_string(gb), std::string("DMAOK"));
    CHECK(!gb.lcd_enabled());
    CHECK_EQ(int(gb.read(0xFE00)), 0x40);
    CHECK_EQ(int(gb.read(0xFE1F)), 0x5F);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0x40);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x180F)), 0x4F);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1900)), 0x40);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x191F)), 0x5F);
}

// CPU is stalled only at actual bus accesses during HDMA/GDMA, not for a
// whole instruction step. PUSH BC starts just before HBlank: its opcode fetch
// triggers the HDMA block, its internal cycle runs while HDMA transfers, and
// the two stack writes stall until the block completes.
GB_TEST(system_hdma_cpu_access_stall_mid_instruction) {
    std::vector<uint8_t> rom(32768, 0xFF);
    rom[0x143] = 0x80;  // CGB
    rom[0x147] = 0x00;
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    rom[0x150] = 0xC5;  // PUSH BC
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.ppu().write_reg(0x40, 0x00);  // LCD off for setup
    for (int i = 0; i < 16; ++i) gb.write(uint16_t(0xC000 + i), uint8_t(0x80 + i));
    gb.write(0xFF51, 0xC0);
    gb.write(0xFF52, 0x00);
    gb.write(0xFF53, 0x98);  // dest 0x9800
    gb.write(0xFF54, 0x00);
    // CPU: execute PUSH BC from 0x150.
    gb.cpu().pc = 0x0150;
    gb.cpu().sp = 0xDFFE;
    gb.cpu().b = 0x12;
    gb.cpu().c = 0x34;
    gb.cpu().halted = false;
    gb.cpu().ime = false;
    gb.ppu().write_reg(0x40, 0x91);  // LCD on: line 0 mode 2
    gb.write(0xFF55, 0x81);          // HBlank HDMA, 2 blocks? value&0x7F=1 -> 2 blocks
    // Wait: set 1 block explicitly (value 0x80 -> blocks=0 -> 1 block).
    // The register write above used 0x81; adjust by cancelling and restarting.
    gb.write(0xFF55, 0x01);  // cancel HBlank DMA
    gb.write(0xFF55, 0x80);  // HBlank DMA, 1 block
    CHECK_EQ(int(gb.read(0xFF55)), 0x00);  // active, 1 block remaining
    for (int i = 0; i < 62; ++i) gb.tick();  // dot 248, mode 3 of line 0
    CHECK_EQ(gb.ppu().line(), 0);
    CHECK_EQ(gb.ppu().mode(), 3);
    CHECK_EQ(gb.ppu().dot(), 248);

    const int cycles = gb.step_instruction();
    // 4 M-cycles of PUSH BC + 7 stalled M-cycles = 11 M-cycles = 44 T.
    // The internal cycle overlapped the first HDMA tick, so the stall is only
    // 7 M-cycles instead of the full 8-M-cycle block.
    CHECK_EQ(cycles, 44);
    CHECK_EQ(int(gb.cpu().pc), 0x0151);
    CHECK_EQ(int(gb.cpu().sp), 0xDFFC);
    CHECK_EQ(int(gb.read(0xDFFD)), 0x12);
    CHECK_EQ(int(gb.read(0xDFFC)), 0x34);
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0x80);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x180F)), 0x8F);
}

GB_TEST(system_lcd_off_frame_timing) {
    std::vector<uint8_t> rom(32768, 0xFF);
    rom[0x143] = 0x00;
    rom[0x147] = 0x00;
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    rom[0x150] = 0x18;  // JR -2: idle loop, keeps the CPU off the PPU
    rom[0x151] = 0xFE;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.ppu().write_reg(0x40, 0x00);  // LCD off
    const int cycles = gb.run_frame();
    // While the LCD is off no VBlank frame completes; run_frame caps at one
    // nominal frame duration.
    CHECK(cycles >= 70224 - 8 && cycles <= 70224 + 40);
    CHECK(!gb.ppu().frame_complete());
    CHECK_EQ(gb.ppu().line(), 0);
    CHECK_EQ(int(gb.read(0xFF44)), 0);
    CHECK_EQ(gb.ppu().mode(), 0);
    CHECK_EQ(int(gb.read(0xFF41) & 0x03), 0);
    // VRAM/OAM are immediately accessible.
    gb.write(0x8000, 0x5A);
    CHECK_EQ(int(gb.read(0x8000)), 0x5A);
    for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xFE00 + i), uint8_t(i));
    CHECK_EQ(int(gb.read(0xFE10)), 0x10);
    CHECK_EQ(int(gb.read(0xFE9F)), 0x9F);
}

// ---------------------------------------------------------------------------
// Save-state v3: framebuffer, PPU and pending audio
// ---------------------------------------------------------------------------

GB_TEST(system_save_state_v3_audio_and_ppu) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    const std::vector<uint8_t> apu_rom = read_file(rom_dir() + "/apu_test.gb");
    CHECK(!rom.empty() && !apu_rom.empty());
    if (rom.empty() || apu_rom.empty()) return;
    std::string error;

    // Two machines with the same ROM: one runs, saves; the other loads.
    GameBoy gb;
    GameBoy copy;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK_MSG(copy.load_rom(rom, &error), error);
    for (int i = 0; i < 2; ++i) gb.run_frame();
    const std::vector<int16_t> pending = gb.audio_samples();
    CHECK(!pending.empty());
    const std::vector<uint32_t> fb_before(gb.framebuffer(), gb.framebuffer() + 160 * 144);
    const int line_before = gb.ppu().line();
    const int dot_before = gb.ppu().dot();
    const int mode_before = gb.ppu().mode();
    const uint8_t lcdc_before = gb.ppu().lcdc();
    const uint8_t bgp_before = gb.ppu().read_reg(0x47);
    const uint8_t scy_before = gb.ppu().read_reg(0x42);
    const uint8_t bg_cram0 = gb.ppu().read_reg(0x69);
    const std::vector<uint8_t> state = gb.save_state();

    CHECK_MSG(copy.load_state(state, &error), error);
    // Audio queue is restored immediately (no silence gap, nothing lost).
    CHECK(copy.audio_samples() == pending);
    // Framebuffer and PPU state are immediately correct.
    CHECK_EQ(std::memcmp(copy.framebuffer(), fb_before.data(), fb_before.size() * 4), 0);
    CHECK_EQ(copy.ppu().line(), line_before);
    CHECK_EQ(copy.ppu().dot(), dot_before);
    CHECK_EQ(copy.ppu().mode(), mode_before);
    CHECK_EQ(int(copy.ppu().lcdc()), int(lcdc_before));
    CHECK_EQ(int(copy.ppu().read_reg(0x47)), int(bgp_before));
    CHECK_EQ(int(copy.ppu().read_reg(0x42)), int(scy_before));
    CHECK_EQ(int(copy.ppu().read_reg(0x69)), int(bg_cram0));

    // Continuing both machines yields identical pixels and audio.
    gb.run_frame();
    copy.run_frame();
    CHECK(gb.audio_samples() == copy.audio_samples());
    CHECK_EQ(std::memcmp(gb.framebuffer(), copy.framebuffer(), 160 * 144 * 4), 0);
    gb.clear_audio_samples();
    copy.clear_audio_samples();
    gb.run_frame();
    copy.run_frame();
    CHECK(!gb.audio_samples().empty());
    CHECK(gb.audio_samples() == copy.audio_samples());

    // APU test ROM (audible square wave, LCD off): pending samples are exact.
    GameBoy sound;
    GameBoy sound_copy;
    CHECK_MSG(sound.load_rom(apu_rom, &error), error);
    CHECK_MSG(sound_copy.load_rom(apu_rom, &error), error);
    sound.run_frame();
    const std::vector<int16_t> sound_pending = sound.audio_samples();
    CHECK(!sound_pending.empty());
    bool any_nonzero = false;
    for (int16_t v : sound_pending) {
        if (v != 0) any_nonzero = true;
    }
    CHECK(any_nonzero);
    const std::vector<uint8_t> sound_state = sound.save_state();
    CHECK_MSG(sound_copy.load_state(sound_state, &error), error);
    CHECK(sound_copy.audio_samples() == sound_pending);
    sound.run_frame();
    sound_copy.run_frame();
    CHECK(sound.audio_samples() == sound_copy.audio_samples());
    CHECK(!sound.audio_samples().empty());
}

// ---------------------------------------------------------------------------
// New test ROMs: MBC2 and MBC3 RTC
// ---------------------------------------------------------------------------

GB_TEST(system_mbc2_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc2_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc2_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::MBC2);
    CHECK(gb.header().has_ram);
    CHECK(gb.header().has_battery);
    CHECK_EQ(gb.cartridge().ram().size(), size_t(512));
    CHECK_EQ(gb.cartridge().save_ram_size(), size_t(512));
    CHECK_EQ(gb.cartridge().rom_banks(), size_t(8));

    run_until_serial(gb, 5);
    CHECK_EQ(serial_string(gb), std::string("MBC2OK"));
    CHECK_EQ(int(gb.cartridge().ram()[0]), 0x0B);
    CHECK_EQ(int(gb.cartridge().ram()[1]), 0x05);

    const std::vector<uint8_t> sav = gb.save_ram();
    CHECK_EQ(sav.size(), size_t(512));
    std::vector<uint8_t> modified = sav;
    modified[0] = 0x02;
    CHECK(gb.load_save_ram(modified));
    CHECK_EQ(int(gb.read(0xA000)), 0xF2);  // 0xF0 | (RAM[0] & 0x0F)
    CHECK(!gb.load_save_ram(std::vector<uint8_t>(511, 0)));
    CHECK(!gb.load_save_ram(std::vector<uint8_t>(513, 0)));
    CHECK_EQ(int(gb.cartridge().ram()[0]), 0x02);
}

GB_TEST(system_mbc3_rtc_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc3_rtc_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc3_rtc_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    uint32_t fake_now = 1700000000u;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.cartridge().rtc().set_time_source([&fake_now]() { return fake_now; });
    gb.reset();  // RTC starts from the injected host clock at 0
    CHECK(gb.mapper() == Mapper::MBC3);
    CHECK(gb.header().has_rtc);
    CHECK(gb.header().has_battery);
    CHECK_EQ(gb.cartridge().ram().size(), size_t(8192));
    CHECK_EQ(gb.cartridge().save_ram_size(), size_t(8208));

    run_until_serial(gb, 5);
    CHECK_EQ(serial_string(gb), std::string("RTCOK"));
    CHECK_EQ(int(gb.cartridge().ram()[0]), 0x42);

    const uint32_t expected = 0x10u * 86400u + 3u * 3600u + 2u * 60u + 5u;
    const std::vector<uint8_t> sav = gb.save_ram();
    CHECK_EQ(sav.size(), size_t(8208));
    const auto read_le32 = [&](const std::vector<uint8_t>& v, size_t off) {
        return uint32_t(v[off]) | (uint32_t(v[off + 1]) << 8) |
               (uint32_t(v[off + 2]) << 16) | (uint32_t(v[off + 3]) << 24);
    };
    CHECK_EQ(int(sav[8192]), 'R');
    CHECK_EQ(int(sav[8193]), 'T');
    CHECK_EQ(int(sav[8194]), 'C');
    CHECK_EQ(int(sav[8195]), '1');
    CHECK_EQ(int(sav[8196]), 1);
    CHECK_EQ(int(sav[8197]), 0);
    CHECK_EQ(read_le32(sav, 8198), expected);
    CHECK_EQ(read_le32(sav, 8202), fake_now);

    // Loading the save later adds the elapsed host time instead of jumping.
    fake_now += 3600;
    CHECK(gb.load_save_ram(sav));
    CHECK_EQ(gb.cartridge().rtc().live_seconds(), expected + 3600);
    gb.write(0x6000, 0x00);
    gb.write(0x6000, 0x01);  // latch
    gb.write(0x4000, 0x08);
    CHECK_EQ(int(gb.read(0xA000)), int((expected + 3600) % 60));
    gb.write(0x4000, 0x09);
    CHECK_EQ(int(gb.read(0xA000)), int(((expected + 3600) / 60) % 60));
    gb.write(0x4000, 0x0A);
    CHECK_EQ(int(gb.read(0xA000)), int(((expected + 3600) / 3600) % 24));
    gb.write(0x4000, 0x00);
    CHECK_EQ(int(gb.read(0xA000)), 0x42);  // RAM bank 0 still holds the marker

    // A new export syncs the new timestamp and time.
    const std::vector<uint8_t> sav2 = gb.save_ram();
    CHECK_EQ(read_le32(sav2, 8198), expected + 3600);
    CHECK_EQ(read_le32(sav2, 8202), fake_now);

    // Raw RAM without the trailer, wrong sizes or bad magic are rejected.
    CHECK(!gb.load_save_ram(std::vector<uint8_t>(8192, 0)));
    CHECK(!gb.load_save_ram(std::vector<uint8_t>(8207, 0)));
    std::vector<uint8_t> bad = sav2;
    bad[8192] = 'X';
    CHECK(!gb.load_save_ram(bad));
    CHECK_EQ(int(gb.cartridge().ram()[0]), 0x42);
}

// ---------------------------------------------------------------------------
// Save-state v5 and serial link: host sendByte, two coupled instances
// ---------------------------------------------------------------------------

GB_TEST(system_save_state_version_5_and_serial_roundtrip) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK(gb.load_rom(rom, &error));

    const std::vector<uint8_t> state = gb.save_state();
    CHECK(state.size() > 8);
    CHECK_EQ(int(state[4]), 5);  // PGB1 version 5

    // A v5 layout relabelled as v1-4 fails the checksum before any legacy
    // conversion and leaves the machine state unchanged.
    for (uint32_t old_version = 1; old_version <= 4; ++old_version) {
        std::vector<uint8_t> old = state;
        old[4] = uint8_t(old_version);
        error.clear();
        CHECK(!gb.load_state(old, &error));
        CHECK(error.find("checksum mismatch") != std::string::npos);
        CHECK(gb.save_state() == state);
    }

    // Serial transfer in progress (internal clock, 3 bits shifted) survives a
    // save-state round trip; the log is host debug output and starts empty.
    gb.clear_serial_log();
    gb.write(0xFF01, 0xA5);
    gb.write(0xFF02, 0x81);
    for (int i = 0; i < 394; ++i) gb.tick();  // 1576 T-cycles: 3 bits + 40
    CHECK((gb.read(0xFF02) & 0x80) != 0);
    const uint8_t sb_partial = gb.read(0xFF01);
    const std::vector<uint8_t> mid = gb.save_state();

    for (int i = 0; i < 2000 && (gb.read(0xFF02) & 0x80); ++i) gb.tick();
    CHECK_EQ(gb.read(0xFF02) & 0x80, 0x00);
    CHECK_EQ(gb.serial_log().size(), 1u);
    CHECK_EQ(int(gb.serial_log()[0]), 0xA5);
    CHECK_EQ(int(gb.read(0xFF01)), 0xFF);
    CHECK((gb.read(0xFF0F) & 0x08) != 0);  // serial interrupt flag

    error.clear();
    CHECK_MSG(gb.load_state(mid, &error), error);
    CHECK((gb.read(0xFF02) & 0x80) != 0);
    CHECK_EQ(int(gb.read(0xFF01)), int(sb_partial));
    CHECK_EQ(gb.serial_log().size(), 0u);
    CHECK(gb.save_state() == mid);
    for (int i = 0; i < 2000 && (gb.read(0xFF02) & 0x80); ++i) gb.tick();
    CHECK_EQ(gb.read(0xFF02) & 0x80, 0x00);
    CHECK_EQ(gb.serial_log().size(), 1u);
    CHECK_EQ(int(gb.serial_log()[0]), 0xA5);
    CHECK_EQ(int(gb.read(0xFF01)), 0xFF);
}

GB_TEST(system_serial_host_send_byte_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/serial_link_slave.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK(gb.load_rom(rom, &error));
    SerialEvents ev;
    gb.set_serial_callbacks(Serial::Callbacks{&ev, serial_events_cb});

    int guard = 0;
    while ((gb.read(0xFF02) & 0x80) == 0 && guard++ < 1000) gb.step_instruction();
    CHECK((gb.read(0xFF02) & 0x80) != 0);
    CHECK(gb.serial_send_byte(0x31));
    CHECK_EQ(ev.count, 1);
    CHECK_EQ(int(ev.sent[0]), 0xA1);
    CHECK_EQ(int(ev.received[0]), 0x31);
    CHECK_EQ(int(gb.read(0xFF01)), 0x31);

    guard = 0;
    while ((gb.read(0xFF02) & 0x80) == 0 && guard++ < 1000) gb.step_instruction();
    CHECK((gb.read(0xFF02) & 0x80) != 0);
    CHECK(gb.serial_send_byte(0x32));
    guard = 0;
    while (gb.read(0xC010) == 0 && guard++ < 1000) gb.step_instruction();
    CHECK_EQ(int(gb.read(0xC000)), 0x31);
    CHECK_EQ(int(gb.read(0xC001)), 0x32);
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_EQ(ev.count, 2);
    CHECK_EQ(int(ev.sent[1]), 0xA2);
    CHECK_EQ(int(ev.received[1]), 0x32);
    CHECK_EQ(gb.serial_log().size(), 2u);
    CHECK_EQ(int(gb.serial_log()[0]), 0xA1);
    CHECK_EQ(int(gb.serial_log()[1]), 0xA2);
    CHECK(!gb.serial_send_byte(0x00));  // nothing pending
}

GB_TEST(system_serial_two_coupled_roms) {
    const std::vector<uint8_t> master_rom = read_file(rom_dir() + "/serial_link_master.gb");
    const std::vector<uint8_t> slave_rom = read_file(rom_dir() + "/serial_link_slave.gb");
    CHECK(!master_rom.empty() && !slave_rom.empty());
    if (master_rom.empty() || slave_rom.empty()) return;
    GameBoy master, slave;
    std::string error;
    CHECK(master.load_rom(master_rom, &error));
    CHECK(slave.load_rom(slave_rom, &error));
    SerialEvents em, es;
    master.set_serial_callbacks(Serial::Callbacks{&em, serial_events_cb});
    slave.set_serial_callbacks(Serial::Callbacks{&es, serial_events_cb});
    master.connect_serial(slave);

    int guard = 0;
    while (guard++ < 200000) {
        master.step_instruction();
        slave.step_instruction();
        if (master.read(0xC010) != 0 && slave.read(0xC010) != 0) break;
    }
    CHECK_EQ(int(master.read(0xC000)), 0xA1);
    CHECK_EQ(int(master.read(0xC001)), 0xA2);
    CHECK_EQ(int(master.read(0xC010)), 0x5A);
    CHECK_EQ(int(slave.read(0xC000)), 0x31);
    CHECK_EQ(int(slave.read(0xC001)), 0x32);
    CHECK_EQ(int(slave.read(0xC010)), 0x5A);

    // Master prints LINKOK over its own (now unconnected) serial port.
    guard = 0;
    while (master.serial_log().size() < 8 && guard++ < 200000) master.step_instruction();
    std::string expected;
    expected.push_back(0x31);
    expected.push_back(0x32);
    expected += "LINKOK";
    CHECK_EQ(serial_string(master), expected);
    CHECK_EQ(slave.serial_log().size(), 2u);
    CHECK_EQ(int(slave.serial_log()[0]), 0xA1);
    CHECK_EQ(int(slave.serial_log()[1]), 0xA2);
    CHECK((master.read(0xFF0F) & 0x08) != 0);
    CHECK((slave.read(0xFF0F) & 0x08) != 0);

    // Completion callbacks saw the full-duplex bytes on both sides.
    CHECK_EQ(em.count, 8);  // two link bytes + six printed characters
    CHECK_EQ(int(em.sent[0]), 0x31);
    CHECK_EQ(int(em.received[0]), 0xA1);
    CHECK_EQ(int(em.sent[1]), 0x32);
    CHECK_EQ(int(em.received[1]), 0xA2);
    CHECK_EQ(es.count, 2);
    CHECK_EQ(int(es.sent[0]), 0xA1);
    CHECK_EQ(int(es.received[0]), 0x31);
    CHECK_EQ(int(es.sent[1]), 0xA2);
    CHECK_EQ(int(es.received[1]), 0x32);
}

// ---------------------------------------------------------------------------
// C API extensions: boot ROM, hardware mode, debug bits, MBC2 mapper id
// ---------------------------------------------------------------------------

GB_TEST(system_adapter_c_api_boot_hardware) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    const std::vector<uint8_t> dmg_boot = make_test_dmg_boot();
    const std::vector<uint8_t> cgb_boot = make_test_cgb_boot(true);

    GbCore* core = gb_create();
    CHECK(core != nullptr);
    if (!core) return;
    CHECK_EQ(gb_set_hardware_mode(core, 3), 0);
    CHECK(std::strlen(gb_last_error(core)) > 0);
    CHECK_EQ(gb_set_boot_rom(core, dmg_boot.data(), dmg_boot.size()), 1);
    std::vector<uint8_t> bad_boot(100, 0);
    CHECK_EQ(gb_set_boot_rom(core, bad_boot.data(), bad_boot.size()), 0);
    CHECK(std::strstr(gb_last_error(core), "boot ROM") != nullptr);

    CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
    CHECK_EQ(gb_boot_rom_active(core), 1);
    CHECK_EQ(gb_is_hardware_cgb(core), 0);
    CHECK_EQ(gb_is_dmg_compat(core), 0);
    CHECK_EQ(gb_is_cgb(core), 0);
    const uint32_t* d = gb_debug_u32(core);
    CHECK((d[3] & 0x200u) != 0);
    CHECK((d[3] & 0x400u) == 0);
    CHECK((d[3] & 0x800u) == 0);
    CHECK_EQ(d[2] >> 16, 0u);  // PC = 0 while the boot ROM is mapped
    CHECK_EQ(int(gb_bus_read(core, 0x0000)), 0x3E);

    // Forced CGB hardware for the DMG cartridge without a CGB boot ROM:
    // post-boot state in DMG compatibility mode.
    CHECK_EQ(gb_set_hardware_mode(core, 2), 1);
    CHECK_EQ(gb_boot_rom_active(core), 0);
    CHECK_EQ(gb_is_hardware_cgb(core), 1);
    CHECK_EQ(gb_is_dmg_compat(core), 1);
    CHECK_EQ(gb_is_cgb(core), 0);
    d = gb_debug_u32(core);
    CHECK((d[3] & 0x200u) == 0);
    CHECK((d[3] & 0x400u) != 0);
    CHECK((d[3] & 0x800u) != 0);
    CHECK_EQ(d[2] >> 16, 0x0100u);

    // Add the matching CGB boot ROM and reset: mapped again.
    CHECK_EQ(gb_set_boot_rom(core, cgb_boot.data(), cgb_boot.size()), 1);
    gb_reset(core);
    CHECK_EQ(gb_boot_rom_active(core), 1);
    CHECK_EQ(int(gb_bus_read(core, 0x0200)), 0x3E);
    d = gb_debug_u32(core);
    CHECK((d[3] & 0x200u) != 0);
    CHECK((d[3] & 0x400u) != 0);
    CHECK((d[3] & 0x800u) != 0);

    // Back to DMG hardware: the DMG boot ROM is used.
    CHECK_EQ(gb_set_hardware_mode(core, 1), 1);
    CHECK_EQ(gb_is_hardware_cgb(core), 0);
    CHECK_EQ(gb_is_dmg_compat(core), 0);
    CHECK_EQ(gb_boot_rom_active(core), 1);
    CHECK_EQ(int(gb_bus_read(core, 0x0000)), 0x3E);

    // MBC2: mapper id 4, 512-byte save RAM, raw RAM size in debug word 7.
    const std::vector<uint8_t> mbc2 = read_file(rom_dir() + "/mbc2_test.gb");
    if (!mbc2.empty()) {
        CHECK_EQ(gb_load_rom(core, mbc2.data(), mbc2.size()), 1);
        d = gb_debug_u32(core);
        CHECK_EQ(d[5], 4u);
        CHECK_EQ(d[7], 512u);
        CHECK_EQ(gb_get_save_ram_size(core), size_t(512));
        std::vector<uint8_t> sav(512, 0);
        CHECK_EQ(gb_read_save_ram(core, sav.data(), sav.size()), size_t(512));
    }

    gb_destroy(core);
}

GB_TEST(system_adapter_c_api_serial) {
    const std::vector<uint8_t> master_rom = read_file(rom_dir() + "/serial_link_master.gb");
    const std::vector<uint8_t> slave_rom = read_file(rom_dir() + "/serial_link_slave.gb");
    CHECK(!master_rom.empty() && !slave_rom.empty());
    if (master_rom.empty() || slave_rom.empty()) return;

    // Host sendByte + callback on a single core running the slave ROM.
    GbCore* host = gb_create();
    CHECK(host != nullptr);
    if (!host) return;
    CHECK_EQ(gb_load_rom(host, slave_rom.data(), slave_rom.size()), 1);
    SerialEvents ev;
    gb_set_serial_callback(host, &ev, serial_events_cb);
    int guard = 0;
    while ((gb_bus_read(host, 0xFF02) & 0x80) == 0 && guard++ < 1000) gb_step_instruction(host);
    CHECK((gb_bus_read(host, 0xFF02) & 0x80) != 0);
    CHECK_EQ(gb_serial_send_byte(host, 0x31), 1);
    CHECK_EQ(ev.count, 1);
    CHECK_EQ(int(ev.sent[0]), 0xA1);
    CHECK_EQ(int(ev.received[0]), 0x31);
    guard = 0;
    while ((gb_bus_read(host, 0xFF02) & 0x80) == 0 && guard++ < 1000) gb_step_instruction(host);
    CHECK_EQ(gb_serial_send_byte(host, 0x32), 1);
    guard = 0;
    while (gb_bus_read(host, 0xC010) == 0 && guard++ < 1000) gb_step_instruction(host);
    CHECK_EQ(int(gb_bus_read(host, 0xC010)), 0x5A);
    CHECK_EQ(ev.count, 2);
    CHECK_EQ(gb_serial_send_byte(host, 0x00), 0);
    gb_destroy(host);

    // Two cores coupled through the C API (bit-level full duplex).
    GbCore* master = gb_create();
    GbCore* slave = gb_create();
    CHECK(master != nullptr && slave != nullptr);
    if (!master || !slave) {
        gb_destroy(master);
        gb_destroy(slave);
        return;
    }
    CHECK_EQ(gb_load_rom(master, master_rom.data(), master_rom.size()), 1);
    CHECK_EQ(gb_load_rom(slave, slave_rom.data(), slave_rom.size()), 1);
    CHECK_EQ(gb_serial_connect(master, master), 0);
    CHECK_EQ(gb_serial_connect(master, slave), 1);
    guard = 0;
    while (guard++ < 200000) {
        gb_step_instruction(master);
        gb_step_instruction(slave);
        if (gb_bus_read(master, 0xC010) != 0 && gb_bus_read(slave, 0xC010) != 0) break;
    }
    CHECK_EQ(int(gb_bus_read(master, 0xC000)), 0xA1);
    CHECK_EQ(int(gb_bus_read(master, 0xC001)), 0xA2);
    CHECK_EQ(int(gb_bus_read(master, 0xC010)), 0x5A);
    CHECK_EQ(int(gb_bus_read(slave, 0xC000)), 0x31);
    CHECK_EQ(int(gb_bus_read(slave, 0xC001)), 0x32);
    CHECK_EQ(int(gb_bus_read(slave, 0xC010)), 0x5A);
    CHECK_EQ(gb_serial_disconnect(master), 1);
    gb_destroy(master);
    gb_destroy(slave);
}
