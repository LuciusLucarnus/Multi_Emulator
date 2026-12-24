// Round 32: close the remaining round-31 model gaps.
//  - CGB first line after LCD on is a full 456-dot line like the following
//    lines (DMG silicon stays at 454 dots); measured dot-by-dot.
//  - DMG OAM corruption on blocked extra-OAM ($FEA0-$FEFF) accesses in mode 2:
//    standard Pan Docs/SameBoy read/write row corruption, pinned per byte.
//  - HDMA/OAM alias in the OAM/extra-OAM range after SameBoy memory.c:
//    low source byte < 0xA0 writes OAM directly (bypasses PPU blocking);
//    >= 0xA0 uses extra-OAM storage on CGB revisions 0-D and is ignored on E.
//  - Link cable delay: documented estimate (8 T = 2 M-cycles), boundary test at
//    the fastest serial clock (16 T/bit).
//  - STOP prepare/interrupt order: interrupt check before STOP, prepare and
//    IE&IF check before pause entry, pause skips on pending interrupt, an
//    enabled pending interrupt ends the pause early, disabled flags do not.
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <initializer_list>
#include <string>
#include <vector>

#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/ppu.hpp"
#include "polycore/gb/serial.hpp"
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

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

void enter_double_speed(GameBoy& gb) {
    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    finish_stop_wait(gb);
}

uint16_t rd16(const std::vector<uint8_t>& mem, int off) {
    return uint16_t(uint16_t(mem[size_t(off)]) |
                    (uint16_t(mem[size_t(off + 1)]) << 8));
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. CGB first line is 456 dots, same length as the following lines
// ---------------------------------------------------------------------------

GB_TEST(round32_cgb_first_line_length_matches_following_lines) {
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!dmg_rom.empty() && !cgb_rom.empty(), "run `make roms` first");
    if (dmg_rom.empty() || cgb_rom.empty()) return;
    std::string error;

    auto measure = [&](const std::vector<uint8_t>& rom, int hardware_mode,
                       int expected_first, bool expect_cgb, bool expect_compat) {
        GameBoy gb;
        if (hardware_mode != 0) {
            CHECK_MSG(gb.set_hardware_mode(hardware_mode, &error), error);
        }
        CHECK_MSG(gb.load_rom(rom, &error), error);
        CHECK_EQ(gb.hardware_cgb(), expect_cgb);
        CHECK_EQ(gb.dmg_compat(), expect_compat);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF41, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        gb.write(0xFF40, 0x91);  // LCD on, line 0 dot 0
        CHECK_EQ(int(gb.ppu().line()), 0);
        CHECK_EQ(int(gb.ppu().dot()), 0);

        auto line_dots = [&]() {
            const int start_line = int(gb.ppu().line());
            int dots = 0;
            while (int(gb.ppu().line()) == start_line && dots < 2000) {
                gb.ppu().tick(1);
                ++dots;
            }
            return dots;
        };
        const int first = line_dots();
        CHECK_EQ(int(gb.ppu().line()), 1);
        CHECK_EQ(int(gb.ppu().dot()), 0);
        const int second = line_dots();
        CHECK_EQ(int(gb.ppu().line()), 2);
        CHECK_EQ(int(gb.ppu().dot()), 0);
        const int third = line_dots();
        CHECK_EQ(int(gb.ppu().line()), 3);
        CHECK_EQ(int(gb.ppu().dot()), 0);

        CHECK_EQ(first, expected_first);
        CHECK_EQ(second, PPU::kCyclesPerLine);
        CHECK_EQ(third, PPU::kCyclesPerLine);
        if (expected_first == PPU::kCyclesPerLine) {
            CHECK_EQ(first, second);
            CHECK_EQ(second, third);
        } else {
            CHECK_EQ(first + 2, second);
        }
    };

    // CGB mode (CGB cartridge and forced CGB hardware): first line 456 dots.
    measure(cgb_rom, 0, 456, true, false);
    measure(cgb_rom, 2, 456, true, false);
    // CGB hardware in DMG compatibility mode: also 456 dots.
    measure(dmg_rom, 2, 456, true, true);
    // Plain DMG silicon keeps the sourced 454-dot first line.
    measure(dmg_rom, 0, 454, false, false);
    measure(dmg_rom, 1, 454, false, false);
}

// ---------------------------------------------------------------------------
// 2. DMG OAM corruption on blocked extra-OAM accesses in mode 2
// ---------------------------------------------------------------------------

GB_TEST(round32_dmg_blocked_extra_oam_triggers_oam_corruption) {
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!dmg_rom.empty(), "run `make roms` first");
    if (dmg_rom.empty()) return;
    std::string error;

    std::vector<uint8_t> pattern(0xA0);
    for (int i = 0; i < 0xA0; ++i) pattern[size_t(i)] = uint8_t((i * 7 + 0x21) & 0xFF);

    auto load_dmg = [&](GameBoy& gb) {
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF00, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        for (int i = 0; i < 0xA0; ++i) gb.write(uint16_t(0xFE00 + i), pattern[size_t(i)]);
    };
    auto to_line1_mode2_dot = [&](GameBoy& gb, int dot) {
        gb.write(0xFF40, 0x91);  // LCD on (line 0 first frame)
        gb.ppu().tick(454);      // DMG first line ends at 454 dots
        CHECK_EQ(int(gb.ppu().line()), 1);
        CHECK_EQ(int(gb.ppu().dot()), 0);
        if (dot > 0) gb.ppu().tick(dot);
        CHECK_EQ(int(gb.ppu().line()), 1);
        CHECK_EQ(int(gb.ppu().dot()), dot);
        CHECK_EQ(int(gb.ppu().mode()), 2);
    };
    auto finish_lcd_off = [&](GameBoy& gb) {
        gb.write(0xFF40, 0x00);  // keep OAM, allow inspection
    };
    auto expect_oam = [&](GameBoy& gb, const std::vector<uint8_t>& expected) {
        for (int i = 0; i < 0xA0; ++i) {
            CHECK_EQ(int(gb.read(uint16_t(0xFE00 + i))), int(expected[size_t(i)]));
        }
    };
    auto expected_corruption = [&](int row, bool read) {
        std::vector<uint8_t> exp = pattern;
        const int base = row * 8;
        const int prev = base - 8;
        const uint16_t a = rd16(pattern, base);
        const uint16_t b = rd16(pattern, prev);
        const uint16_t c = rd16(pattern, prev + 4);
        const uint16_t value = read ? uint16_t(b | (a & c))
                                    : uint16_t(((a ^ c) & (b ^ c)) ^ c);
        exp[size_t(base)] = uint8_t(value & 0xFF);
        exp[size_t(base + 1)] = uint8_t(value >> 8);
        for (int i = 2; i < 8; ++i) exp[size_t(base + i)] = pattern[size_t(prev + i)];
        return exp;
    };

    // Row 0 (objects 0/1) is immune; the access is still blocked ($FF/ignore).
    {
        GameBoy gb;
        load_dmg(gb);
        to_line1_mode2_dot(gb, 0);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xFF);
        gb.write(0xFEA0, 0x99);
        finish_lcd_off(gb);
        expect_oam(gb, pattern);
    }

    // Mode-2 read of blocked extra OAM at dot 8: row 2 (offsets 0x10-0x17)
    // gets the read corruption: word0 = prev.word0 | (cur.word0 & prev.word2),
    // bytes 2..7 copied from row 1 (offsets 0x08-0x0F).
    {
        GameBoy gb;
        load_dmg(gb);
        to_line1_mode2_dot(gb, 8);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xFF);
        finish_lcd_off(gb);
        expect_oam(gb, expected_corruption(2, true));
    }

    // Mode-2 write to blocked extra OAM at dot 8: same row, write corruption
    // word0 = ((a ^ c) & (b ^ c)) ^ c, bytes 2..7 copied from row 1; the
    // written value is discarded.
    {
        GameBoy gb;
        load_dmg(gb);
        to_line1_mode2_dot(gb, 8);
        gb.write(0xFEFF, 0x99);
        finish_lcd_off(gb);
        expect_oam(gb, expected_corruption(2, false));
        CHECK_EQ(int(gb.read(0xFEA0)), 0x00);  // DMG extra OAM reads 0 when open
    }

    // Last scan row: dot 76 is row 19 (offsets 0x98-0x9F), previous row 18.
    {
        GameBoy gb;
        load_dmg(gb);
        to_line1_mode2_dot(gb, 76);
        CHECK_EQ(int(gb.read(0xFEBF)), 0xFF);
        finish_lcd_off(gb);
        expect_oam(gb, expected_corruption(19, true));
    }

    // Mode 3 blocks the access without corruption.
    {
        GameBoy gb;
        load_dmg(gb);
        gb.write(0xFF40, 0x91);
        gb.ppu().tick(454);  // line 1 dot 0
        gb.ppu().tick(80);   // line 1 dot 80: mode 3
        CHECK_EQ(int(gb.ppu().mode()), 3);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xFF);
        gb.write(0xFEA0, 0x99);
        finish_lcd_off(gb);
        expect_oam(gb, pattern);
    }

    // Hidden first-line scan: no block and no corruption.
    {
        GameBoy gb;
        load_dmg(gb);
        gb.write(0xFF40, 0x91);
        CHECK(gb.ppu().first_line_scan());
        CHECK_EQ(int(gb.read(0xFEA0)), 0x00);
        gb.write(0xFEA0, 0x99);
        finish_lcd_off(gb);
        expect_oam(gb, pattern);
    }

    // CGB hardware in DMG compatibility mode never corrupts OAM.
    {
        GameBoy gb;
        CHECK_MSG(gb.set_hardware_mode(2, &error), error);
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        CHECK(gb.dmg_compat());
        gb.write(0xFF40, 0x00);
        gb.write(0xFF00, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        for (int i = 0; i < 0xA0; ++i) gb.write(uint16_t(0xFE00 + i), pattern[size_t(i)]);
        gb.write(0xFF40, 0x91);
        gb.ppu().tick(456);  // CGB first line is 456 dots
        gb.ppu().tick(8);
        CHECK_EQ(int(gb.ppu().line()), 1);
        CHECK_EQ(int(gb.ppu().mode()), 2);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xFF);
        gb.write(0xFEA0, 0x99);
        finish_lcd_off(gb);
        expect_oam(gb, pattern);
    }
}

// ---------------------------------------------------------------------------
// 3. HDMA/OAM alias in the OAM and extra-OAM range (SameBoy memory.c)
// ---------------------------------------------------------------------------

GB_TEST(round32_hdma_oam_alias_extra_oam_and_range) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty()) return;
    std::string error;

    auto load_cgb = [&](GameBoy& gb, int revision) {
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        CHECK(gb.is_cgb());
        CHECK_MSG(gb.set_cgb_revision(revision, &error), error);
        gb.write(0xFF40, 0x00);  // LCD off
        gb.write(0xFF00, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
    };
    auto fill = [&](GameBoy& gb, uint16_t src, int count, uint8_t base) {
        for (int i = 0; i < count; ++i) {
            gb.write(uint16_t(src + i), uint8_t(base + i));
        }
    };
    // Starts a one-block HDMA at src -> 0x9800 and an OAM DMA from 0xC200 at
    // the same time, then advances the setup M-cycle.
    auto start_pair = [&](GameBoy& gb, uint16_t src, bool gdma = false) {
        gb.write(0xFF51, uint8_t(src >> 8));
        gb.write(0xFF52, uint8_t(src & 0xFF));
        gb.write(0xFF53, 0x98);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF55, gdma ? 0x00 : 0x80);  // 1 block, HBlank or GDMA
        gb.write(0xFF46, 0xC2);                // OAM DMA at the same time
        gb.tick();                             // setup M-cycle
        CHECK(gb.oam_dma_active());
    };
    auto finish_oam_dma = [&](GameBoy& gb) {
        for (int i = 0; i < 180; ++i) gb.tick();
        CHECK(!gb.oam_dma_active());
    };
    auto expect_vram = [&](GameBoy& gb, uint16_t dest, int count, uint8_t base) {
        for (int i = 0; i < count; ++i) {
            CHECK_EQ(int(gb.ppu().read_vram_bank(0, uint16_t((dest & 0x1FFF) + i))),
                     int(uint8_t(base + i)));
        }
    };

    // Revision D, normal speed, source low byte 0xA0: every even HDMA byte
    // (phase 2 mod 4) goes to extra OAM $FEA0 + i; odd bytes do not alias.
    // OAM 0x00-0x9F keeps the OAM DMA data (no alias for low byte >= 0xA0).
    {
        GameBoy gb;
        load_cgb(gb, PPU::kCgbRevisionD);
        fill(gb, 0xC0A0, 16, 0x40);
        fill(gb, 0xC200, 160, 0x80);
        for (int i = 0; i < 0xA0; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        start_pair(gb, 0xC0A0);
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        expect_vram(gb, 0x9800, 16, 0x40);
        finish_oam_dma(gb);
        for (int i = 0; i < 16; ++i) {
            const uint8_t exp = ((i & 1) == 0) ? uint8_t(0x40 + i) : 0x00;
            CHECK_EQ(int(gb.read(uint16_t(0xFEA0 + i))), int(exp));
        }
        for (int i = 0; i < 0xA0; ++i) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), int(uint8_t(0x80 + i)));
        }
    }

    // Revision 0/A/B/C, source low byte 0xA0: address fold `addr & ~0x18`.
    // Even bytes i=0,2,4,6 write storage 0xA0/A2/A4/A6; i=8,10,12,14 fold
    // back onto the same four bytes and overwrite them with 0x48..0x4E.
    {
        GameBoy gb;
        load_cgb(gb, PPU::kCgbRevision0ToC);
        fill(gb, 0xC0A0, 16, 0x40);
        fill(gb, 0xC200, 160, 0x80);
        for (int i = 0; i < 0xA0; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        start_pair(gb, 0xC0A0);
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        finish_oam_dma(gb);
        CHECK_EQ(int(gb.read(0xFEA0)), 0x48);
        CHECK_EQ(int(gb.read(0xFEA2)), 0x4A);
        CHECK_EQ(int(gb.read(0xFEA4)), 0x4C);
        CHECK_EQ(int(gb.read(0xFEA6)), 0x4E);
        CHECK_EQ(int(gb.read(0xFEA1)), 0x00);
        CHECK_EQ(int(gb.read(0xFEA7)), 0x00);
        CHECK_EQ(int(gb.read(0xFEA8)), int(gb.read(0xFEA0)));  // folded read
        CHECK_EQ(int(gb.read(0xFEB0)), int(gb.read(0xFEA0)));
    }

    // Revision D, source low byte 0xE0: $FEC0-$FEFF mirrors $FEF0-$FEFF, so
    // the alias lands in extra OAM 0xFEF0.. (storage index 0x50..).
    {
        GameBoy gb;
        load_cgb(gb, PPU::kCgbRevisionD);
        fill(gb, 0xC0E0, 16, 0x40);
        fill(gb, 0xC200, 160, 0x80);
        for (int i = 0; i < 0xA0; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        start_pair(gb, 0xC0E0);
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        finish_oam_dma(gb);
        CHECK_EQ(int(gb.read(0xFEF0)), 0x40);
        CHECK_EQ(int(gb.read(0xFEF2)), 0x42);
        CHECK_EQ(int(gb.read(0xFEF4)), 0x44);
        CHECK_EQ(int(gb.read(0xFEF6)), 0x46);
        CHECK_EQ(int(gb.read(0xFEF1)), 0x00);
        CHECK_EQ(int(gb.read(0xFEC0)), 0x40);  // rev D mirror read
        CHECK_EQ(int(gb.read(0xFEC2)), 0x42);
    }

    // Revision E/AGB/GBP: extra-OAM alias writes are ignored and the read
    // pattern stays intact; OAM 0x00-0x9F is untouched by a >=0xA0 source.
    {
        GameBoy gb;
        load_cgb(gb, PPU::kCgbRevisionE);
        fill(gb, 0xC0A0, 16, 0x40);
        fill(gb, 0xC200, 160, 0x80);
        for (int i = 0; i < 0xA0; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        start_pair(gb, 0xC0A0);
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        expect_vram(gb, 0x9800, 16, 0x40);
        finish_oam_dma(gb);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xAA);
        CHECK_EQ(int(gb.read(0xFEB8)), 0xBB);
        CHECK_EQ(int(gb.read(0xFEFF)), 0xFF);
        for (int i = 0; i < 0xA0; ++i) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), int(uint8_t(0x80 + i)));
        }
    }

    // Double speed: the alias triggers on every HDMA byte (SameBoy
    // `|| gb->cgb_double_speed`), so all 16 extra-OAM bytes of rev D fill.
    {
        GameBoy gb;
        load_cgb(gb, PPU::kCgbRevisionD);
        enter_double_speed(gb);
        CHECK(gb.double_speed());
        fill(gb, 0xC0A0, 16, 0x40);
        fill(gb, 0xC200, 160, 0x80);
        for (int i = 0; i < 0xA0; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        start_pair(gb, 0xC0A0);
        for (int i = 0; i < 16; ++i) gb.tick();
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        expect_vram(gb, 0x9800, 16, 0x40);
        finish_oam_dma(gb);
        for (int i = 0; i < 16; ++i) {
            CHECK_EQ(int(gb.read(uint16_t(0xFEA0 + i))), int(uint8_t(0x40 + i)));
        }
    }

    // Source low byte < 0xA0 writes OAM directly and bypasses PPU mode
    // blocking (SameBoy write_oam called from GB_hdma_run has no mode check):
    // with the LCD in mode 3 the even HDMA bytes still land in OAM 0x50..0x56.
    {
        GameBoy gb;
        load_cgb(gb, PPU::kCgbRevisionD);
        fill(gb, 0xC050, 16, 0x40);
        fill(gb, 0xC200, 160, 0x80);
        for (int i = 0; i < 0xA0; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        gb.write(0xFF40, 0x91);  // LCD on
        gb.ppu().tick(456 + 100);  // line 1 dot 100: mode 3
        CHECK_EQ(int(gb.ppu().line()), 1);
        CHECK_EQ(int(gb.ppu().mode()), 3);
        start_pair(gb, 0xC050, true);  // GDMA so the block runs in mode 3
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().mode()), 3);
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        expect_vram(gb, 0x9800, 16, 0x40);
        // PPU::read_oam() itself reports $FF while mode 2/3 block OAM; turn
        // the LCD off to inspect the stored bytes.
        gb.write(0xFF40, 0x00);
        for (int i = 0; i < 8; ++i) {
            const uint8_t exp = ((i & 1) == 0) ? uint8_t(0x40 + i) : 0xEE;
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(0x50 + i))), int(exp));
        }
    }
}

// ---------------------------------------------------------------------------
// 4. Link cable delay is a documented estimate; boundary at 16 T/bit
// ---------------------------------------------------------------------------

GB_TEST(round32_link_delay_estimate_boundary) {
    // kDefaultLinkDelay is an explicit estimate (serial.hpp): 8 T-cycles =
    // two M-cycles = half of the fastest serial bit period (16 T at 524288 Hz).
    CHECK_EQ(Serial::kDefaultLinkDelay, 8);
    CHECK_EQ(Serial::kDefaultLinkDelay % 4, 0);
    CHECK(Serial::kDefaultLinkDelay < 16);
    Serial raw;
    CHECK_EQ(raw.cable_delay(), 0);
    raw.set_cable_delay(-5);
    CHECK_EQ(raw.cable_delay(), 0);

    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty()) return;
    std::string error;

    GameBoy master, slave;
    CHECK_MSG(master.load_rom(cgb_rom, &error), error);
    CHECK_MSG(slave.load_rom(cgb_rom, &error), error);
    master.write(0xFF40, 0x00);
    slave.write(0xFF40, 0x00);
    master.write(0xFF0F, 0x00);
    slave.write(0xFF0F, 0x00);
    master.write(0xFFFF, 0x00);
    slave.write(0xFFFF, 0x00);
    master.connect_serial(slave);
    CHECK_EQ(master.serial_cable_delay(), Serial::kDefaultLinkDelay);
    CHECK_EQ(slave.serial_cable_delay(), Serial::kDefaultLinkDelay);

    // CGB fast clock at normal speed: 16 T per bit (4 M-cycles), one byte =
    // 32 M-cycles. With the estimated 8 T clock-path delay the master
    // completes on tick 32 and the slave on tick 33; data stays bit-exact.
    master.write(0xFF01, 0xA6);
    slave.write(0xFF01, 0x39);
    slave.write(0xFF02, 0x80);
    master.write(0xFF02, 0x83);
    int m_ticks = 0, s_ticks = 0;
    for (int i = 0; i < 40; ++i) {
        if (master.serial().transferring()) {
            master.tick();
            ++m_ticks;
        }
        if (slave.serial().transferring()) {
            slave.tick();
            ++s_ticks;
        }
        if (!master.serial().transferring() && !slave.serial().transferring()) break;
    }
    CHECK(!master.serial().transferring());
    CHECK(!slave.serial().transferring());
    CHECK_EQ(m_ticks, 32);
    CHECK_EQ(s_ticks, 33);
    CHECK_EQ(int(master.read(0xFF01)), 0x39);
    CHECK_EQ(int(slave.read(0xFF01)), 0xA6);

    // Explicit 0-T override survives reconnecting and removes the one-tick
    // offset; both sides complete with the same data.
    master.set_serial_cable_delay(0);
    slave.set_serial_cable_delay(0);
    master.connect_serial(slave);
    CHECK_EQ(master.serial_cable_delay(), 0);
    CHECK_EQ(slave.serial_cable_delay(), 0);
    master.write(0xFF01, 0x5A);
    slave.write(0xFF01, 0xC3);
    master.write(0xFF0F, 0x00);
    slave.write(0xFF0F, 0x00);
    slave.write(0xFF02, 0x80);
    master.write(0xFF02, 0x83);
    for (int i = 0; i < 40; ++i) {
        if (master.serial().transferring()) master.tick();
        if (slave.serial().transferring()) slave.tick();
        if (!master.serial().transferring() && !slave.serial().transferring()) break;
    }
    CHECK(!master.serial().transferring());
    CHECK(!slave.serial().transferring());
    CHECK_EQ(int(master.read(0xFF01)), 0xC3);
    CHECK_EQ(int(slave.read(0xFF01)), 0x5A);
}

// ---------------------------------------------------------------------------
// 5. STOP prepare/interrupt order and pause entry/exit
// ---------------------------------------------------------------------------

GB_TEST(round32_stop_prepare_interrupt_order) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty()) return;
    std::string error;

    struct Fixture {
        GameBoy gb;
        bool load(const std::vector<uint8_t>& rom, std::initializer_list<uint8_t> code,
                  std::string* err) {
            if (!gb.load_rom(rom, err)) return false;
            gb.write(0xFF40, 0x00);  // LCD off
            gb.write(0xFF00, 0x00);
            gb.write(0xFF0F, 0x00);
            gb.write(0xFFFF, 0x00);
            uint16_t a = 0xC000;
            for (uint8_t b : code) gb.write(a++, b);
            CPU& c = gb.cpu();
            c.pc = 0xC000;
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

    // 1. An enabled pending interrupt is checked before STOP runs: with IME=1
    // it is dispatched first; STOP never executes, KEY1 prepare stays set,
    // the speed does not switch and no pause starts.
    {
        Fixture f;
        CHECK_MSG(f.load(cgb_rom, {0x10, 0x00, 0x3C}, &error), error);
        f.gb.write(0xFFFF, 0x04);  // IE timer
        f.gb.write(0xFF0F, 0x04);  // IF timer pending
        f.gb.write(0xFF4D, 0x01);  // KEY1 prepare
        f.gb.cpu().ime = true;
        CHECK_EQ(f.gb.step_instruction(), 20);  // 5 M-cycles interrupt dispatch
        CHECK_EQ(int(f.gb.cpu().pc), 0x0050);
        CHECK(!f.gb.cpu().ime);
        CHECK(!f.gb.double_speed());
        CHECK(!f.gb.stop_waiting());
        CHECK(!f.gb.stop_switching());
        CHECK_EQ(int(f.gb.read(0xFF4D) & 0x81), 0x01);  // prepare untouched
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0);
    }

    // 2. Order inside STOP with prepare=1 and no interrupt pending: both STOP
    // bytes are fetched, KEY1 prepare clears, the speed flips and the pause
    // starts. An enabled interrupt arriving during the pause ends it early
    // (next step, before the 32770-cycle timeout); the interrupt is then
    // dispatched with the return address after STOP.
    {
        Fixture f;
        CHECK_MSG(f.load(cgb_rom, {0x10, 0x00, 0x3C}, &error), error);
        f.gb.write(0xFFFF, 0x04);  // IE timer enabled, IF clear
        f.gb.cpu().ime = true;
        f.gb.write(0xFF4D, 0x01);  // KEY1 prepare
        CHECK_EQ(int(f.gb.read(0xFF4D) & 0x81), 0x01);
        CHECK_EQ(f.gb.step_instruction(), 8);  // STOP opcode + padding
        CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        CHECK_EQ(int(f.gb.read(0xFF4D) & 0x81), 0x80);  // speed flipped, prep clear
        CHECK(f.gb.double_speed());
        CHECK(f.gb.stop_waiting());
        CHECK(f.gb.stop_switching());
        CHECK_EQ(int(f.gb.timer().system_counter()), 0);
        CHECK_EQ(f.gb.step_instruction(), 4);  // one wait M-cycle
        CHECK(f.gb.stop_waiting());
        // Pending enabled timer interrupt (IF & IE != 0) ends the wait.
        f.gb.write(0xFF0F, 0x04);
        CHECK_EQ(f.gb.step_instruction(), 4);  // wait check + one M-cycle
        CHECK(!f.gb.stop_waiting());
        CHECK(!f.gb.stop_switching());
        CHECK(f.gb.double_speed());
        CHECK_EQ(int(f.gb.cpu().pc), 0xC002);  // not dispatched in this step
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x04);
        CHECK_EQ(f.gb.step_instruction(), 20);  // dispatch next, double speed
        CHECK_EQ(int(f.gb.cpu().pc), 0x0050);
        CHECK(!f.gb.cpu().ime);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x00);
        CHECK_EQ(int(f.gb.read(0xFFFC)), 0x02);
        CHECK_EQ(int(f.gb.read(0xFFFD)), 0xC0);  // return to 0xC002
    }

    // 3. Enabled pending interrupt already present at STOP with IME=0: the
    // prepare bit is still consumed and the speed flips, but the pause is
    // skipped; STOP is a 1-byte opcode (padding byte not fetched, PC points
    // at it and it runs as the next opcode).
    {
        Fixture f;
        CHECK_MSG(f.load(cgb_rom, {0x10, 0x00, 0x3C}, &error), error);
        f.gb.write(0xFFFF, 0x04);  // IE timer
        f.gb.write(0xFF0F, 0x04);  // pending timer flag
        f.gb.write(0xFF4D, 0x01);  // prepare
        CHECK_EQ(f.gb.step_instruction(), 4);  // STOP is 1 byte, no pause
        CHECK_EQ(int(f.gb.cpu().pc), 0xC001);
        CHECK_EQ(int(f.gb.read(0xFF4D) & 0x81), 0x80);
        CHECK(f.gb.double_speed());
        CHECK(!f.gb.stop_waiting());
        CHECK(!f.gb.stop_switching());
        CHECK_EQ(int(f.gb.cpu().a), 0);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x04);  // not acknowledged (IME=0)
        CHECK_EQ(f.gb.step_instruction(), 4);  // padding 0x00 runs as NOP
        CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        CHECK_EQ(int(f.gb.cpu().a), 0);
        CHECK_EQ(f.gb.step_instruction(), 4);  // INC A at double speed
        CHECK_EQ(int(f.gb.cpu().a), 1);
        CHECK_EQ(int(f.gb.cpu().pc), 0xC003);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x04);
    }

    // 4. A pending flag whose IE bit is clear does not end the pause; setting
    // IE during the pause makes the same flag end it early. With IME=1 the
    // interrupt is then dispatched.
    {
        Fixture f;
        CHECK_MSG(f.load(cgb_rom, {0x10, 0x00, 0x3C}, &error), error);
        f.gb.write(0xFF0F, 0x04);  // IF timer set, IE=0 (disabled)
        f.gb.cpu().ime = true;
        f.gb.write(0xFF4D, 0x01);
        CHECK_EQ(f.gb.step_instruction(), 8);
        CHECK(f.gb.stop_waiting());
        for (int i = 0; i < 100; ++i) {
            CHECK_EQ(f.gb.step_instruction(), 4);
            CHECK(f.gb.stop_waiting());
        }
        CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        f.gb.write(0xFFFF, 0x04);  // IE timer now enabled
        CHECK_EQ(f.gb.step_instruction(), 4);
        CHECK(!f.gb.stop_waiting());
        CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        CHECK_EQ(f.gb.step_instruction(), 20);
        CHECK_EQ(int(f.gb.cpu().pc), 0x0050);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0);
    }

    // 5. An enabled interrupt ending the pause with IME=0 wakes the CPU but
    // does not dispatch: IF stays set and the instruction after STOP runs.
    {
        Fixture f;
        CHECK_MSG(f.load(cgb_rom, {0x10, 0x00, 0x3C}, &error), error);
        f.gb.write(0xFFFF, 0x04);  // IE timer, IF clear
        f.gb.write(0xFF4D, 0x01);
        CHECK_EQ(f.gb.step_instruction(), 8);
        CHECK(f.gb.stop_waiting());
        for (int i = 0; i < 10; ++i) CHECK_EQ(f.gb.step_instruction(), 4);
        f.gb.write(0xFF0F, 0x04);  // pending enabled interrupt
        CHECK_EQ(f.gb.step_instruction(), 4);
        CHECK(!f.gb.stop_waiting());
        CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        CHECK_EQ(f.gb.step_instruction(), 4);  // INC A, no dispatch
        CHECK_EQ(int(f.gb.cpu().a), 1);
        CHECK_EQ(int(f.gb.cpu().pc), 0xC003);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x04);
    }

    // 6. Low-power STOP (no prepare) with an enabled pending interrupt is
    // also a 1-byte STOP: padding is not fetched, DIV resets and the halt
    // starts at the padding address.
    {
        Fixture f;
        CHECK_MSG(f.load(cgb_rom, {0x10, 0x00, 0x3C}, &error), error);
        f.gb.write(0xFFFF, 0x04);
        f.gb.write(0xFF0F, 0x04);
        CHECK_EQ(f.gb.step_instruction(), 4);
        CHECK_EQ(int(f.gb.cpu().pc), 0xC001);
        CHECK(f.gb.stop_halted());
        CHECK(!f.gb.stop_waiting());
        CHECK(!f.gb.double_speed());
        CHECK_EQ(int(f.gb.timer().system_counter()), 0);
        CHECK_EQ(f.gb.step_instruction(), 4);  // stays halted until wake source
        CHECK(f.gb.stop_halted());
        CHECK_EQ(int(f.gb.cpu().pc), 0xC001);
    }
}
