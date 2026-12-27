#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/timer.hpp"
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

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

uint32_t fnv1a(const uint8_t* data, size_t len) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < len; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
}

void reseal_v5(std::vector<uint8_t>& blob) {
    const uint32_t sum = fnv1a(blob.data(), blob.size() - 4);
    for (int i = 0; i < 4; ++i) {
        blob[blob.size() - 4 + size_t(i)] = uint8_t((sum >> (i * 8)) & 0xFF);
    }
}

struct PpuFixture {
    TestIrqSink irq;
    PPU ppu{&irq};

    explicit PpuFixture(bool cgb = false, bool compat = false) {
        ppu.reset(cgb, compat);
        irq.clear();
    }

    void lcd_off() { ppu.write_reg(0x40, 0x00); }
};

// ---- MBC7 helpers ----
std::vector<uint8_t> make_rom(size_t size, uint8_t cart_type, uint8_t rom_code,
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

void mark_banks(std::vector<uint8_t>& rom, size_t banks, size_t offset = 0x1000) {
    for (size_t b = 0; b < banks; ++b) {
        const size_t off = b * 0x4000 + offset;
        if (off < rom.size()) rom[off] = static_cast<uint8_t>(b & 0xFF);
    }
}

void ee_pin(Cartridge& c, uint8_t value) { c.write_ram(0xA080, value); }
void ee_begin(Cartridge& c) { ee_pin(c, 0x80); }
void ee_cs_off(Cartridge& c) {
    ee_pin(c, 0x00);
    while (c.mbc7_eeprom_busy()) c.tick();
}
void ee_send_bits(Cartridge& c, uint32_t value, int count) {
    for (int i = count - 1; i >= 0; --i) {
        const uint8_t bit = ((value >> i) & 1) ? 0x02 : 0x00;
        ee_pin(c, uint8_t(0x80 | bit));
        ee_pin(c, uint8_t(0xC0 | bit));
        ee_pin(c, 0x80);
    }
}
uint32_t ee_read_bits(Cartridge& c, int count) {
    uint32_t out = 0;
    for (int i = 0; i < count; ++i) {
        ee_pin(c, 0xC0);
        const uint8_t bit = uint8_t(c.read_ram(0xA080) & 0x01);
        ee_pin(c, 0x80);
        out = (out << 1) | bit;
    }
    return out;
}
void ee_command(Cartridge& c, uint16_t cmd11) {
    ee_begin(c);
    ee_send_bits(c, cmd11, 11);
}
void ee_ewen(Cartridge& c) {
    ee_command(c, (1u << 10) | (0u << 8) | (3u << 6));
    ee_cs_off(c);
}
void ee_ewds(Cartridge& c) {
    ee_command(c, (1u << 10) | (0u << 8) | (0u << 6));
    ee_cs_off(c);
}
void ee_write_word(Cartridge& c, uint8_t addr, uint16_t data) {
    ee_command(c, uint16_t((1u << 10) | (1u << 8) | addr));
    ee_send_bits(c, data, 16);
    ee_cs_off(c);
}
uint16_t ee_read_word(Cartridge& c, uint8_t addr) {
    ee_command(c, uint16_t((1u << 10) | (2u << 8) | addr));
    const uint16_t data = uint16_t(ee_read_bits(c, 16));
    ee_cs_off(c);
    return data;
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. Save-states: round-12 v5 fixture (without the 40-byte DAC fade block)
// ---------------------------------------------------------------------------

GB_TEST(round14_save_state_round12_v5_fixture) {
    const std::vector<uint8_t> fixture = read_file("tests/fixtures/round12_v5_state.bin");
    CHECK_MSG(!fixture.empty(), "round12_v5_state.bin fixture missing");
    if (fixture.empty()) return;
    CHECK(fixture.size() > 24);
    CHECK_EQ(int(fixture[4]), 5);  // version field in the header

    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    std::string error;

    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.write(0xC123, 0x11);  // dirty value must be replaced by the fixture
    error.clear();
    CHECK_MSG(gb.load_state(fixture, &error), error);
    CHECK(error.empty());

    // State written by the round-12 core before the save-state migration.
    CHECK_EQ(int(gb.read(0xC123)), 0xA5);
    CHECK_EQ(gb.ppu().line(), 1);
    CHECK_EQ(gb.ppu().dot(), 344);
    CHECK_EQ(int(gb.cpu().pc), 0x0100);
    CHECK_EQ(int(gb.timer().system_counter()), 0xAEEC);
    CHECK(gb.apu().powered());
    CHECK_EQ(int(gb.apu().channel_volume(1)), 15);
    CHECK_EQ(gb.audio_samples().size(), size_t(16));
    for (int i = 0; i < 4; ++i) {
        CHECK_EQ(gb.apu().dac_fade_remaining(i), 0);
    }

    // Saving again uses the current v5 layout: 40 bytes DAC fade arrays from
    // round 13, 3 bytes PPU pipeline flags, the 28795-byte SGB extended block
    // from round 16, the 8-byte round-18 ROM-checksum trailer, the 4-byte
    // round-19 rumble transition counter and the round-27 "GB27" extension
    // (12-byte header + 14312-byte payload = GB23 payload + MBC6/MBC7/HuC3
    // timing + printer + pending serial device byte + 6-byte round-28 tail +
    // round-29 phase byte + round-30 STOP wake-mask byte + round-31 CGB
    // revision byte + 96-byte folded extra-OAM RAM + round-33 Timer cycle-B
    // byte + round-43 OAM DMA restart flag byte);
    // the result reloads to the identical state.
    const std::vector<uint8_t> resaved = gb.save_state();
    CHECK_EQ(resaved.size(), fixture.size() + 40 + 3 + 28795 + 8 + 4 + 12 + 27134);
    CHECK(std::memcmp(resaved.data() + resaved.size() - 12 - 12 - 27134, "GB27", 4) == 0);
    CHECK_EQ(int(resaved[4]), 5);
    GameBoy copy;
    CHECK_MSG(copy.load_rom(rom, &error), error);
    CHECK_MSG(copy.load_state(resaved, &error), error);
    CHECK(copy.save_state() == resaved);
    CHECK_EQ(int(copy.read(0xC123)), 0xA5);
    CHECK_EQ(int(copy.apu().channel_volume(1)), 15);
    CHECK_EQ(copy.audio_samples().size(), size_t(16));

    // The restored machine keeps running and produces audio normally.
    gb.clear_audio_samples();
    for (int i = 0; i < 80; ++i) gb.tick();
    CHECK(!gb.audio_samples().empty());

    // A corrupted round-12 v5 blob (valid checksum, short body) is rejected
    // and must restore the previous machine state exactly.
    GameBoy target;
    CHECK_MSG(target.load_rom(rom, &error), error);
    target.write(0xC123, 0x33);
    const std::vector<uint8_t> backup = target.save_state();
    std::vector<uint8_t> bad = fixture;
    bad.erase(bad.begin() + 100);
    reseal_v5(bad);
    error.clear();
    CHECK(!target.load_state(bad, &error));
    CHECK_EQ(error, std::string("corrupt save-state"));
    CHECK(target.save_state() == backup);

    // Trailing garbage in a current-layout v5 blob is rejected too.
    std::vector<uint8_t> trailing = backup;
    trailing.insert(trailing.end() - 4, 0x00);
    reseal_v5(trailing);
    error.clear();
    CHECK(!target.load_state(trailing, &error));
    CHECK_EQ(error, std::string("corrupt save-state"));
    CHECK(target.save_state() == backup);
}

// ---------------------------------------------------------------------------
// 2. Timer: DIV reset with every clock source, TAC switching, same-tick
//    overflow and reload
// ---------------------------------------------------------------------------

GB_TEST(round14_timer_div_reset_selected_source) {
    const int half[4] = {512, 8, 32, 128};  // 2^k for bit k = 9, 3, 5, 7
    for (int mode = 0; mode < 4; ++mode) {
        TestIrqSink irq;
        Timer timer(&irq);
        timer.write(1, 0);
        timer.write(3, 0);
        timer.write(0, 0);
        timer.write(3, uint8_t(0x04 | mode));
        timer.tick(half[mode] - 1);  // selected bit still low
        timer.write(0, 0);           // falling edge absent: no tick
        CHECK_EQ(int(timer.read(1)), 0);
        timer.tick(half[mode]);  // selected bit rises; no falling edge
        CHECK_EQ(int(timer.read(1)), 0);
        timer.write(0, 0);  // selected bit 1 -> 0: TIMA increments once
        CHECK_EQ(int(timer.read(1)), 1);
        timer.write(0, 0);  // counter already 0: no further tick
        CHECK_EQ(int(timer.read(1)), 1);
        timer.write(3, 0);
    }
}

GB_TEST(round14_timer_tac_switching_edges) {
    TestIrqSink irq;
    Timer timer(&irq);
    timer.write(1, 0);
    timer.write(0, 0);
    timer.write(3, 0x04);  // mode 0
    timer.tick(512);       // counter = 0x200, bit 9 high, bit 3 low
    CHECK_EQ(int(timer.read(1)), 0);

    // Same TAC value: no edge.
    timer.write(3, 0x04);
    CHECK_EQ(int(timer.read(1)), 0);
    // Mode 0 (bit 9 high) -> mode 1 (bit 3 low): falling edge, one tick.
    timer.write(3, 0x05);
    CHECK_EQ(int(timer.read(1)), 1);
    // Mode 1 stays low -> mode 0 rises: no tick.
    timer.write(3, 0x04);
    CHECK_EQ(int(timer.read(1)), 1);
    // Disable while high: falling edge, one tick.
    timer.write(3, 0x00);
    CHECK_EQ(int(timer.read(1)), 2);
    CHECK_EQ(irq.count, 0);

    // Mode 3 -> mode 2 at counter 128: bit 7 high -> bit 5 low.
    timer.write(1, 0);
    timer.write(0, 0);
    timer.write(3, 0x07);
    timer.tick(128);
    CHECK_EQ(int(timer.read(1)), 0);
    timer.write(3, 0x06);
    CHECK_EQ(int(timer.read(1)), 1);

    // Enabling while the selected bit is high is a rising edge (no tick).
    timer.write(3, 0x00);
    timer.write(1, 0);
    timer.write(0, 0);
    timer.tick(512);
    timer.write(3, 0x04);
    CHECK_EQ(int(timer.read(1)), 0);
    timer.tick(0);
    timer.write(3, 0x00);
    CHECK_EQ(int(timer.read(1)), 1);
}

GB_TEST(round14_timer_overflow_tac_edge_and_delay) {
    TestIrqSink irq;
    Timer timer(&irq);
    timer.write(2, 0x42);
    timer.write(1, 0xFF);
    timer.write(0, 0);
    timer.write(3, 0x00);
    timer.write(3, 0x04);
    timer.tick(512);  // bit 9 high; no edge, TIMA stays 0xFF
    CHECK_EQ(int(timer.read(1)), 0xFF);
    CHECK_EQ(irq.count, 0);
    timer.write(3, 0x00);  // falling edge increments 0xFF -> 0x00 overflow
    CHECK_EQ(int(timer.read(1)), 0x00);
    CHECK(timer.reload_pending());
    CHECK_EQ(irq.count, 0);
    timer.tick(3);
    CHECK_EQ(int(timer.read(1)), 0x00);
    CHECK(timer.reload_pending());
    CHECK_EQ(irq.count, 0);
    timer.tick(1);
    CHECK_EQ(int(timer.read(1)), 0x42);
    CHECK(!timer.reload_pending());
    CHECK_EQ(irq.count, 1);
    CHECK_EQ(int(irq.bits & 0x04), 0x04);

    // Normal mode-1 overflow: reload and IRQ exactly four T-cycles later.
    TestIrqSink irq2;
    Timer t2(&irq2);
    t2.write(2, 0x55);
    t2.write(1, 0xFF);
    t2.write(0, 0);
    t2.write(3, 0x05);  // period 16, bit 3
    t2.tick(15);
    CHECK_EQ(int(t2.read(1)), 0xFF);
    t2.tick(1);  // falling edge at counter 16 overflows TIMA
    CHECK_EQ(int(t2.read(1)), 0x00);
    CHECK(t2.reload_pending());
    t2.tick(3);
    CHECK_EQ(int(t2.read(1)), 0x00);
    CHECK(t2.reload_pending());
    CHECK_EQ(irq2.count, 0);
    t2.tick(1);
    CHECK_EQ(int(t2.read(1)), 0x55);
    CHECK(!t2.reload_pending());
    CHECK_EQ(irq2.count, 1);
}

// ---------------------------------------------------------------------------
// 3. PPU: LY/LYC VBlank edges, LYC=0, first frame after LCD on,
//    double-speed OAM/STAT edge timing
// ---------------------------------------------------------------------------

GB_TEST(round14_ppu_lyc_vblank_lines) {
    // LYC=150 match on a VBlank line (line 143 -> 144 already sets mode 1;
    // the match on line 150 must raise STAT without a new mode edge).
    {
        PpuFixture f;
        f.ppu.write_reg(0x45, 150);
        f.ppu.write_reg(0x41, 0x40);
        f.ppu.tick(4);  // finish DMG STAT write quirk and match: LY 0 -> 150
        f.irq.clear();
        f.ppu.tick(456 * 150 - 4);
        CHECK_EQ(f.ppu.line(), 150);
        CHECK_EQ(f.ppu.dot(), 0);
        CHECK_EQ(f.ppu.mode(), 1);
        CHECK_EQ(int(f.ppu.read_reg(0x44)), 150);
        // One VBlank request at line 144 plus the STAT request on line 150.
        CHECK_EQ(f.irq.count, 2);
        CHECK_EQ(int(f.irq.bits & 0x03), 0x03);
        CHECK_EQ(int(f.ppu.read_reg(0x41) & 0x04), 0x04);
        f.ppu.tick(456);  // line 151: coincidence clears, no new IRQ
        CHECK_EQ(f.ppu.line(), 151);
        CHECK_EQ(int(f.ppu.read_reg(0x41) & 0x04), 0x00);
        CHECK_EQ(f.irq.count, 2);
    }

    // LYC=153 match at the start of line 153 (still mode 1, LY 153 until
    // dot 4, then LY 0 with the coincidence flag cleared).
    {
        PpuFixture f;
        f.ppu.write_reg(0x45, 153);
        f.ppu.write_reg(0x41, 0x40);
        f.ppu.tick(4);
        f.irq.clear();
        f.ppu.tick(456 * 153 - 4);
        CHECK_EQ(f.ppu.line(), 153);
        CHECK_EQ(f.ppu.dot(), 0);
        CHECK_EQ(f.ppu.mode(), 1);
        CHECK_EQ(int(f.ppu.read_reg(0x44)), 153);
        CHECK_EQ(int(f.ppu.read_reg(0x41) & 0x04), 0x04);
        CHECK_EQ(f.irq.count, 2);
        f.ppu.tick(3);
        CHECK_EQ(f.ppu.dot(), 3);
        CHECK_EQ(int(f.ppu.read_reg(0x44)), 153);
        CHECK_EQ(f.irq.count, 2);
        f.ppu.tick(1);
        CHECK_EQ(f.ppu.dot(), 4);
        CHECK_EQ(int(f.ppu.read_reg(0x44)), 0);
        CHECK_EQ(int(f.ppu.read_reg(0x41) & 0x04), 0x00);
        CHECK_EQ(f.irq.count, 2);
        f.ppu.tick(452);  // wrap to line 0 mode 2
        CHECK_EQ(f.ppu.line(), 0);
        CHECK_EQ(f.ppu.dot(), 0);
        CHECK_EQ(f.ppu.mode(), 2);
        CHECK_EQ(f.irq.count, 2);
    }

    // LYC=0: no match while LY=1..152; match at line 153 dot 4, not at the
    // line 0 OAM edge after wrap.
    {
        PpuFixture f;
        f.ppu.write_reg(0x45, 0);
        f.ppu.write_reg(0x41, 0x40);
        f.ppu.tick(4);  // settle DMG quirk (LY=LYC at line 0)
        CHECK_EQ(int(f.ppu.read_reg(0x41) & 0x04), 0x04);
        f.irq.clear();
        f.ppu.tick(456 * 153 - 4);
        CHECK_EQ(f.ppu.line(), 153);
        CHECK_EQ(f.ppu.dot(), 0);
        CHECK_EQ(f.ppu.mode(), 1);
        CHECK_EQ(int(f.ppu.read_reg(0x44)), 153);
        CHECK_EQ(int(f.ppu.read_reg(0x41) & 0x04), 0x00);
        CHECK_EQ(f.irq.count, 1);  // VBlank only
        CHECK_EQ(int(f.irq.bits & 0x03), 0x01);
        f.ppu.tick(3);
        CHECK_EQ(int(f.ppu.read_reg(0x44)), 153);
        CHECK_EQ(f.irq.count, 1);
        f.ppu.tick(1);
        CHECK_EQ(f.ppu.line(), 153);
        CHECK_EQ(f.ppu.dot(), 4);
        CHECK_EQ(f.ppu.mode(), 1);
        CHECK_EQ(int(f.ppu.read_reg(0x44)), 0);
        CHECK_EQ(int(f.ppu.read_reg(0x41) & 0x04), 0x04);
        CHECK_EQ(f.irq.count, 2);
        CHECK_EQ(int(f.irq.bits & 0x03), 0x03);
        f.ppu.tick(452);  // wrap line 0
        CHECK_EQ(f.ppu.line(), 0);
        CHECK_EQ(f.ppu.mode(), 2);
        CHECK_EQ(int(f.ppu.read_reg(0x44)), 0);
        CHECK_EQ(int(f.ppu.read_reg(0x41) & 0x04), 0x04);
        CHECK_EQ(f.irq.count, 2);  // line stayed high across the wrap
        f.ppu.write_reg(0x45, 1);  // LY 0 != 1: line goes low
        CHECK_EQ(f.irq.count, 2);
        f.ppu.tick(456);  // line 1 dot 0: new LYC match
        CHECK_EQ(f.ppu.line(), 1);
        CHECK_EQ(f.ppu.mode(), 2);
        CHECK_EQ(int(f.ppu.read_reg(0x44)), 1);
        CHECK_EQ(int(f.ppu.read_reg(0x41) & 0x04), 0x04);
        CHECK_EQ(f.irq.count, 3);
    }
}

GB_TEST(round14_ppu_first_frame_after_lcd_on_lyc) {
    PpuFixture f;
    f.lcd_off();
    f.ppu.write_reg(0x45, 0);
    f.ppu.write_reg(0x41, 0x40);
    f.ppu.tick(100);  // LCD off: no timing, LYC=0 prepared
    CHECK_EQ(f.ppu.line(), 0);
    CHECK_EQ(f.ppu.mode(), 0);
    f.irq.clear();
    f.ppu.write_reg(0x40, 0x91);  // LCD on -> first frame, line 0, mode 2
    CHECK(f.ppu.lcd_first_frame());
    CHECK_EQ(f.ppu.line(), 0);
    CHECK_EQ(f.ppu.dot(), 0);
    CHECK_EQ(f.ppu.mode(), 2);
    CHECK_EQ(int(f.ppu.read_reg(0x44)), 0);
    CHECK_EQ(int(f.ppu.read_reg(0x41) & 0x04), 0x04);
    CHECK_EQ(f.irq.count, 1);  // LYC=0 match at LCD enable
    f.ppu.tick(454);  // DMG first line is 454 dots; line 1 clears the STAT line
    CHECK_EQ(f.ppu.line(), 1);
    CHECK_EQ(f.ppu.mode(), 2);
    CHECK_EQ(int(f.ppu.read_reg(0x44)), 1);
    CHECK_EQ(int(f.ppu.read_reg(0x41) & 0x04), 0x00);
    CHECK_EQ(f.irq.count, 1);
    f.ppu.tick(456 * 152);  // line 153 dot 0 (still LY 153)
    CHECK_EQ(f.ppu.line(), 153);
    CHECK_EQ(f.ppu.mode(), 1);
    CHECK_EQ(int(f.ppu.read_reg(0x44)), 153);
    CHECK_EQ(f.irq.count, 2);  // VBlank request at line 144
    f.ppu.tick(3);
    CHECK_EQ(f.ppu.dot(), 3);
    CHECK_EQ(int(f.ppu.read_reg(0x44)), 153);
    CHECK_EQ(f.irq.count, 2);
    f.ppu.tick(1);  // line 153 dot 4: LY 0 matches LYC 0 in mode 1
    CHECK_EQ(f.ppu.dot(), 4);
    CHECK_EQ(f.ppu.mode(), 1);
    CHECK_EQ(int(f.ppu.read_reg(0x44)), 0);
    CHECK_EQ(int(f.ppu.read_reg(0x41) & 0x04), 0x04);
    CHECK_EQ(f.irq.count, 3);
    f.ppu.tick(452);  // wrap to line 0 of the second frame
    CHECK_EQ(f.ppu.line(), 0);
    CHECK_EQ(f.ppu.mode(), 2);
    CHECK(!f.ppu.lcd_first_frame());
    CHECK_EQ(int(f.ppu.read_reg(0x44)), 0);
    CHECK_EQ(f.irq.count, 3);  // match stayed high across the wrap
}

GB_TEST(round14_ppu_oam_stat_edges_double_speed) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    std::string error;
    auto if_stat = [](GameBoy& gb) { return int(gb.read(0xFF0F) & 0x02); };

    // ---- Normal speed: mode 2 = 20 M-cycles, full line = 114 M-cycles ----
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF41, 0x20);  // OAM interrupt only
        gb.write(0xFF0F, 0x00);
        gb.write(0xFF40, 0x91);  // LCD on: hidden first-line scan, no mode-2 IRQ
        CHECK_EQ(gb.ppu().line(), 0);
        CHECK_EQ(gb.ppu().dot(), 0);
        CHECK_EQ(gb.ppu().mode(), 2);
        CHECK(gb.ppu().first_line_scan());
        CHECK_EQ(int(gb.ppu().read_reg(0x41) & 0x03), 0);
        CHECK_EQ(if_stat(gb), 0x00);
        gb.write(0xFF0F, 0x00);  // ack while the STAT line stays high
        for (int i = 0; i < 19; ++i) gb.tick();
        CHECK_EQ(gb.ppu().dot(), 76);
        CHECK_EQ(gb.ppu().mode(), 2);
        CHECK_EQ(if_stat(gb), 0x00);
        gb.tick();  // dot 80 -> mode 3, STAT line falls
        CHECK_EQ(gb.ppu().dot(), 80);
        CHECK_EQ(gb.ppu().mode(), 3);
        CHECK_EQ(if_stat(gb), 0x00);
        for (int i = 20; i < 113; ++i) gb.tick();
        CHECK_EQ(gb.ppu().line(), 0);
        CHECK_EQ(gb.ppu().dot(), 452);
        CHECK_EQ(gb.ppu().mode(), 0);
        CHECK_EQ(if_stat(gb), 0x00);
        gb.tick();  // dot 456 -> line 1 mode 2: rising edge, delayed 4 dots
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(gb.ppu().dot(), 0);
        CHECK_EQ(gb.ppu().mode(), 2);
        CHECK_EQ(if_stat(gb), 0x00);
        gb.tick();  // 4 dots later the mode 2 interrupt reaches IF
        CHECK_EQ(if_stat(gb), 0x02);
    }

    // ---- Double speed: same dot boundaries at half the M-cycles ----
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF4D, 0x01);
        gb.cpu_stop();
        finish_stop_wait(gb);
        CHECK(gb.double_speed());
        gb.write(0xFF40, 0x00);
        gb.write(0xFF41, 0x20);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFF40, 0x91);
        CHECK(gb.ppu().first_line_scan());
        CHECK_EQ(int(gb.ppu().read_reg(0x41) & 0x03), 0);
        CHECK_EQ(if_stat(gb), 0x00);
        gb.write(0xFF0F, 0x00);
        for (int i = 0; i < 39; ++i) gb.tick();
        CHECK_EQ(gb.ppu().dot(), 78);  // 2 base dots per double-speed M-cycle
        CHECK_EQ(gb.ppu().line(), 0);
        CHECK_EQ(gb.ppu().mode(), 2);
        CHECK_EQ(if_stat(gb), 0x00);
        gb.tick();  // 40 M-cycles = 80 dots -> mode 3
        CHECK_EQ(gb.ppu().dot(), 80);
        CHECK_EQ(gb.ppu().mode(), 3);
        CHECK_EQ(if_stat(gb), 0x00);
        for (int i = 40; i < 227; ++i) gb.tick();
        CHECK_EQ(gb.ppu().line(), 0);
        CHECK_EQ(gb.ppu().dot(), 454);
        CHECK_EQ(gb.ppu().mode(), 0);
        CHECK_EQ(if_stat(gb), 0x00);
        gb.tick();  // 228 M-cycles = one 456-dot line -> line 1 mode 2
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(gb.ppu().dot(), 0);
        CHECK_EQ(gb.ppu().mode(), 2);
        CHECK_EQ(if_stat(gb), 0x00);
        // R44: the mode-edge delay is one CPU M-cycle = 2 base dots in CGB
        // double speed (previously wrongly fixed at 4 dots = 2 M-cycles).
        gb.tick();  // dot 2: delayed mode 2 interrupt
        CHECK_EQ(if_stat(gb), 0x02);
        // Acking IF does not retrigger while the STAT line stays high.
        gb.write(0xFF0F, 0x00);
        for (int i = 0; i < 10; ++i) gb.tick();
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(if_stat(gb), 0x00);
        for (int i = 0; i < 216; ++i) gb.tick();  // dot 22 -> dot 454
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(gb.ppu().dot(), 454);
        CHECK_EQ(if_stat(gb), 0x00);
        gb.tick();  // line 2 mode 2: edge scheduled, +2 dots
        CHECK_EQ(gb.ppu().line(), 2);
        CHECK_EQ(gb.ppu().dot(), 0);
        CHECK_EQ(gb.ppu().mode(), 2);
        CHECK_EQ(if_stat(gb), 0x00);
        gb.tick();  // dot 2: delayed mode 2 interrupt
        CHECK_EQ(if_stat(gb), 0x02);
    }

    // ---- Double speed: LYC interrupt edge timing ----
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF4D, 0x01);
        gb.cpu_stop();
        finish_stop_wait(gb);
        CHECK(gb.double_speed());
        gb.write(0xFF40, 0x00);
        gb.write(0xFF45, 1);   // LYC = 1
        gb.write(0xFF41, 0x40);  // LYC interrupt only
        gb.write(0xFF0F, 0x00);
        gb.write(0xFF40, 0x91);
        CHECK_EQ(if_stat(gb), 0x00);
        for (int i = 0; i < 227; ++i) gb.tick();
        CHECK_EQ(gb.ppu().line(), 0);
        CHECK_EQ(gb.ppu().dot(), 454);
        CHECK_EQ(if_stat(gb), 0x00);
        gb.tick();  // line 1 dot 0: LY == LYC match
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(gb.ppu().dot(), 0);
        CHECK_EQ(gb.ppu().mode(), 2);
        CHECK_EQ(int(gb.ppu().read_reg(0x44)), 1);
        CHECK_EQ(int(gb.ppu().read_reg(0x41) & 0x04), 0x04);
        CHECK_EQ(if_stat(gb), 0x02);
        gb.write(0xFF0F, 0x00);
        for (int i = 0; i < 10; ++i) gb.tick();
        CHECK_EQ(if_stat(gb), 0x00);  // no re-trigger while line high
        for (int i = 238; i < 456; ++i) gb.tick();
        CHECK_EQ(gb.ppu().line(), 2);
        CHECK_EQ(int(gb.ppu().read_reg(0x44)), 2);
        CHECK_EQ(int(gb.ppu().read_reg(0x41) & 0x04), 0x00);
        CHECK_EQ(if_stat(gb), 0x00);
    }

    // ---- Double speed: LYC=0 match at line 153 dot 4, LYC=0 during the
    //      first frame after LCD on ----
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF4D, 0x01);
        gb.cpu_stop();
        finish_stop_wait(gb);
        CHECK(gb.double_speed());
        gb.write(0xFF40, 0x00);
        gb.write(0xFF45, 0);
        gb.write(0xFF41, 0x40);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFF40, 0x91);  // line 0, LY 0 == LYC 0
        CHECK(gb.ppu().lcd_first_frame());
        CHECK_EQ(if_stat(gb), 0x02);
        gb.write(0xFF0F, 0x00);
        // 456*153/2 = 34884 ticks to line 153 dot 0, then 2 ticks to dot 4.
        for (int i = 0; i < 34884; ++i) gb.tick();
        CHECK_EQ(gb.ppu().line(), 153);
        CHECK_EQ(gb.ppu().dot(), 0);
        CHECK_EQ(gb.ppu().mode(), 1);
        CHECK_EQ(int(gb.ppu().read_reg(0x44)), 153);
        CHECK_EQ(if_stat(gb), 0x00);
        gb.tick();  // dot 2
        CHECK_EQ(gb.ppu().dot(), 2);
        CHECK_EQ(int(gb.ppu().read_reg(0x44)), 153);
        CHECK_EQ(if_stat(gb), 0x00);
        gb.tick();  // dot 4 -> LY 0 in line 153 mode 1
        CHECK_EQ(gb.ppu().dot(), 4);
        CHECK_EQ(gb.ppu().line(), 153);
        CHECK_EQ(gb.ppu().mode(), 1);
        CHECK_EQ(int(gb.ppu().read_reg(0x44)), 0);
        CHECK_EQ(if_stat(gb), 0x02);
        gb.write(0xFF0F, 0x00);
        for (int i = 0; i < 226; ++i) gb.tick();  // remaining 452 dots -> wrap
        CHECK_EQ(gb.ppu().line(), 0);
        CHECK_EQ(gb.ppu().dot(), 0);
        CHECK_EQ(gb.ppu().mode(), 2);
        CHECK_EQ(if_stat(gb), 0x00);  // STAT line stayed high across wrap
        CHECK(!gb.ppu().lcd_first_frame());
    }
}

// ---------------------------------------------------------------------------
// 4. HDMA: GDMA, HBlank cancel, restart with new length (mode 0 and mode 2)
// ---------------------------------------------------------------------------

GB_TEST(round14_hdma_gdma_restart_and_cancel) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    std::string error;

    // ---- General-purpose DMA, 3 blocks with LCD off ----
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF40, 0x00);
        for (int i = 0; i < 48; ++i) {
            gb.write(uint16_t(0xC600 + i), uint8_t(0x10 + i));
            gb.ppu().write_vram_bank(0, uint16_t(0x1A00 + i), 0xEE);
        }
        gb.write(0xFF51, 0xC6);
        gb.write(0xFF52, 0x00);
        gb.write(0xFF53, 0x9A);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF55, 0x02);  // GDMA 3 blocks
        CHECK_EQ(int(gb.read(0xFF55)), 0x02);
        gb.tick();  // startup M-cycle
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1A0F)), 0x1F);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1A10)), 0xEE);  // next block next tick
        CHECK_EQ(int(gb.read(0xFF55)), 0x01);
        for (int i = 0; i < 16; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1A00)), 0x10);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1A2F)), 0x3F);
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        CHECK_EQ(gb.hdma_source(), 0xC630);
        CHECK_EQ(gb.hdma_dest(), 0x9A30);
    }

    // ---- Restart an active HBlank transfer from mode 0 with a shorter
    //      length: old 4-block job becomes 1 + 2 blocks from the preserved
    //      source/dest, with the new data window used immediately ----
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF40, 0x00);
        for (int i = 0; i < 0x40; ++i) {
            gb.write(uint16_t(0xC400 + i), uint8_t(0x60 + i));
            gb.ppu().write_vram_bank(0, uint16_t(0x1B00 + i), 0xEE);
        }
        gb.write(0xFF51, 0xC4);
        gb.write(0xFF52, 0x00);
        gb.write(0xFF53, 0x9B);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF40, 0x91);  // line 0 mode 2
        gb.write(0xFF55, 0x83);  // HBlank DMA, 4 blocks
        CHECK_EQ(int(gb.read(0xFF55)), 0x03);
        for (int i = 0; i < 63; ++i) gb.tick();
        CHECK_EQ(gb.ppu().line(), 0);
        CHECK_EQ(gb.ppu().mode(), 0);
        for (int i = 0; i < 8; ++i) gb.tick();  // first block
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B00)), 0x60);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B0F)), 0x6F);
        CHECK_EQ(int(gb.read(0xFF55)), 0x02);
        CHECK_EQ(gb.hdma_source(), 0xC410);
        CHECK_EQ(gb.hdma_dest(), 0x9B10);
        // Restart while active (still in HBlank): new length = 2 blocks.
        gb.write(0xFF55, 0x81);
        CHECK_EQ(int(gb.read(0xFF55)), 0x01);
        CHECK_EQ(gb.hdma_source(), 0xC410);
        CHECK_EQ(gb.hdma_dest(), 0x9B10);
        gb.tick();  // startup M-cycle of the restarted block
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B10)), 0x70);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B1F)), 0x7F);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B20)), 0xEE);
        CHECK_EQ(int(gb.read(0xFF55)), 0x00);  // active, last block pending
        CHECK_EQ(gb.hdma_source(), 0xC420);
        CHECK_EQ(gb.hdma_dest(), 0x9B20);
        int guard = 0;
        while (!(gb.ppu().line() == 1 && gb.ppu().mode() == 0) && guard++ < 500) gb.tick();
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(gb.ppu().mode(), 0);
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B20)), 0x80);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B2F)), 0x8F);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1B30)), 0xEE);
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        CHECK_EQ(gb.hdma_source(), 0xC430);
        CHECK_EQ(gb.hdma_dest(), 0x9B30);
    }

    // ---- Restart active transfer while in mode 2: no immediate copy, the
    //      shortened job waits for the next HBlank ----
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF40, 0x00);
        for (int i = 0; i < 0x30; ++i) {
            gb.write(uint16_t(0xC500 + i), uint8_t(0xA0 + i));
            gb.ppu().write_vram_bank(0, uint16_t(0x1C00 + i), 0xEE);
        }
        gb.write(0xFF51, 0xC5);
        gb.write(0xFF52, 0x00);
        gb.write(0xFF53, 0x9C);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF40, 0x91);
        gb.write(0xFF55, 0x82);  // HBlank DMA, 3 blocks
        CHECK_EQ(int(gb.read(0xFF55)), 0x02);
        for (int i = 0; i < 63; ++i) gb.tick();
        for (int i = 0; i < 8; ++i) gb.tick();  // first block at line 0 HBlank
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1C00)), 0xA0);
        CHECK_EQ(int(gb.read(0xFF55)), 0x01);
        CHECK_EQ(gb.hdma_source(), 0xC510);
        CHECK_EQ(gb.hdma_dest(), 0x9C10);
        int guard = 0;
        while (!(gb.ppu().line() == 1 && gb.ppu().mode() == 2) && guard++ < 500) gb.tick();
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(gb.ppu().mode(), 2);
        CHECK_EQ(int(gb.read(0xFF55)), 0x01);  // still active from line 0
        gb.write(0xFF55, 0x80);  // restart with exactly 1 block (value 0x80)
        CHECK_EQ(int(gb.read(0xFF55)), 0x00);  // active, last block pending
        CHECK_EQ(gb.hdma_source(), 0xC510);
        CHECK_EQ(gb.hdma_dest(), 0x9C10);
        for (int i = 0; i < 15; ++i) gb.tick();
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(gb.ppu().mode(), 2);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1C10)), 0xEE);
        CHECK_EQ(int(gb.read(0xFF55)), 0x00);
        guard = 0;
        while (!(gb.ppu().line() == 1 && gb.ppu().mode() == 0) && guard++ < 500) gb.tick();
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(gb.ppu().mode(), 0);
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1C10)), 0xB0);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1C1F)), 0xBF);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1C20)), 0xEE);
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        CHECK_EQ(gb.hdma_source(), 0xC520);
        CHECK_EQ(gb.hdma_dest(), 0x9C20);
    }

    // ---- Cancel active HBlank DMA keeps source/dest and remaining count ----
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF40, 0x00);
        for (int i = 0; i < 32; ++i) {
            gb.write(uint16_t(0xC700 + i), uint8_t(0x10 + i));
            gb.ppu().write_vram_bank(0, uint16_t(0x1D00 + i), 0xEE);
        }
        gb.write(0xFF51, 0xC7);
        gb.write(0xFF52, 0x00);
        gb.write(0xFF53, 0x9D);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF40, 0x91);
        gb.write(0xFF55, 0x81);  // 2 blocks
        for (int i = 0; i < 63; ++i) gb.tick();
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.read(0xFF55)), 0x00);
        gb.write(0xFF55, 0x00);  // cancel before the last block
        CHECK_EQ(int(gb.read(0xFF55)), 0x80);
        CHECK_EQ(gb.hdma_source(), 0xC710);
        CHECK_EQ(gb.hdma_dest(), 0x9D10);
        for (int i = 0; i < 200; ++i) gb.tick();  // no further blocks fire
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1D10)), 0xEE);
        CHECK_EQ(int(gb.read(0xFF55)), 0x80);
    }
}

// ---------------------------------------------------------------------------
// 5. MBC7 gates, latches, EEPROM edge cases and mid-command save-state
// ---------------------------------------------------------------------------

GB_TEST(round14_mbc7_gates_latch_eeprom_and_state) {
    Cartridge cart;
    std::string error;
    std::vector<uint8_t> rom = make_rom(262144, 0x22, 0x03, 0x00, "MBC7R14");
    mark_banks(rom, 16);
    CHECK_MSG(cart.load(rom, &error), error);
    CHECK(cart.mapper() == Mapper::MBC7);
    CHECK_EQ(int(cart.eeprom_size()), 256);

    // ROM banking works through 0x2000; registers need both gates.
    cart.write_control(0x2000, 0x05);
    CHECK_EQ(int(cart.read(0x5000)), 5);
    cart.write_control(0x2000, 0x00);
    CHECK_EQ(int(cart.read(0x5000)), 0);  // bank 0 is selectable (7-bit register)
    CHECK_EQ(int(cart.read_ram(0xA060)), 0xFF);

    // Closing gate 1 (any value != 0x0A) also clears gate 2.
    cart.write_control(0x0000, 0x0A);
    cart.write_control(0x4000, 0x40);
    CHECK_EQ(int(cart.read_ram(0xA060)), 0x00);
    cart.write_control(0x0000, 0x0B);  // close gate 1
    CHECK_EQ(int(cart.read_ram(0xA060)), 0xFF);
    cart.write_control(0x0000, 0x0A);  // reopen gate 1 alone: gate 2 stays shut
    CHECK_EQ(int(cart.read_ram(0xA060)), 0xFF);
    cart.write_control(0x4000, 0x40);
    CHECK_EQ(int(cart.read_ram(0xA060)), 0x00);
    cart.write_control(0x4000, 0x41);  // value 0x41 is not 0x40: gate 2 closes
    CHECK_EQ(int(cart.read_ram(0xA060)), 0xFF);
    cart.write_control(0x4000, 0x40);
    CHECK_EQ(int(cart.read_ram(0xA060)), 0x00);

    // Accelerometer: clear (0x55) resets to 0x8000, latch (0xAA) copies once.
    cart.set_accelerometer_values(0x1234, 0xABCD);
    cart.write_ram(0xA000, 0x55);
    CHECK(!cart.mbc7_latched());
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x8000);
    cart.write_ram(0xA010, 0xAA);
    CHECK(cart.mbc7_latched());
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x1234);
    CHECK_EQ(int(cart.mbc7_accel_y()), 0xABCD);
    CHECK_EQ(int(cart.read_ram(0xA020)), 0x34);
    CHECK_EQ(int(cart.read_ram(0xA050)), 0xAB);
    cart.set_accelerometer_values(0x9999, 0x8888);
    cart.write_ram(0xA010, 0xAA);  // second latch without clear ignored
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x1234);
    CHECK_EQ(int(cart.mbc7_accel_y()), 0xABCD);
    cart.write_ram(0xA000, 0x55);
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x8000);
    CHECK_EQ(int(cart.mbc7_accel_y()), 0x8000);
    cart.write_ram(0xA010, 0xAA);
    CHECK_EQ(int(cart.mbc7_accel_x()), 0x9999);
    CHECK_EQ(int(cart.mbc7_accel_y()), 0x8888);

    // Rumble bit 3 only works while gate 2 is open; 0x40 without bit 3 is off.
    cart.write_control(0x4000, 0x48);
    CHECK(cart.rumble_active());
    cart.write_control(0x4000, 0x40);
    CHECK(!cart.rumble_active());

    // EEPROM pin register: upper command bits read back, idle DO is 1.
    CHECK_EQ(int(cart.read_ram(0xA080) & 0x3F), 0x3D);
    ee_pin(cart, 0x80);
    CHECK_EQ(int(cart.read_ram(0xA080) & 0xC3), 0x81);
    ee_pin(cart, 0xC0);
    CHECK_EQ(int(cart.read_ram(0xA080) & 0xC3), 0xC1);
    ee_cs_off(cart);

    // Writes/erase/WRAL/ERAL are ignored without EWEN.
    ee_write_word(cart, 3, 0x1234);
    CHECK_EQ(int(ee_read_word(cart, 3)), 0xFFFF);
    ee_ewen(cart);
    ee_write_word(cart, 1, 0xCAFE);
    CHECK_EQ(int(ee_read_word(cart, 1)), 0xCAFE);
    CHECK(cart.mbc7_eeprom_ewen());
    ee_ewds(cart);
    CHECK(!cart.mbc7_eeprom_ewen());
    ee_write_word(cart, 1, 0x1111);
    CHECK_EQ(int(ee_read_word(cart, 1)), 0xCAFE);
    ee_command(cart, uint16_t((1u << 10) | (3u << 8) | 1));  // ERASE
    ee_cs_off(cart);
    CHECK_EQ(int(ee_read_word(cart, 1)), 0xCAFE);
    ee_command(cart, uint16_t((1u << 10) | (0u << 8) | (2u << 6)));  // ERAL
    ee_cs_off(cart);
    CHECK_EQ(int(ee_read_word(cart, 1)), 0xCAFE);
    ee_command(cart, uint16_t((1u << 10) | (0u << 8) | (1u << 6)));  // WRAL
    ee_send_bits(cart, 0x2222, 16);
    ee_cs_off(cart);
    CHECK_EQ(int(ee_read_word(cart, 1)), 0xCAFE);

    // EWEN + ERASE + WRITE; leading zeros before the start bit are ignored,
    // and DO is still low before the first READ clock (dummy bit).
    ee_ewen(cart);
    ee_command(cart, uint16_t((1u << 10) | (3u << 8) | 1));
    ee_cs_off(cart);
    CHECK_EQ(int(ee_read_word(cart, 1)), 0xFFFF);
    ee_write_word(cart, 1, 0xBEEF);
    ee_begin(cart);
    ee_send_bits(cart, 0, 4);
    ee_send_bits(cart, uint16_t((1u << 10) | (2u << 8) | 1), 11);
    CHECK_EQ(int(cart.read_ram(0xA080) & 0x01), 0);  // dummy zero
    CHECK_EQ(int(ee_read_bits(cart, 16)), 0xBEEF);
    ee_cs_off(cart);

    // Sequential read across two words.
    ee_write_word(cart, 10, 0x1111);
    ee_write_word(cart, 11, 0x2222);
    ee_command(cart, uint16_t((1u << 10) | (2u << 8) | 10));
    CHECK_EQ(ee_read_bits(cart, 32), 0x11112222u);
    ee_cs_off(cart);

    // CS drop in the middle of a command resets the interface.
    ee_begin(cart);
    ee_send_bits(cart, 0x15, 5);
    ee_cs_off(cart);
    CHECK_EQ(int(ee_read_word(cart, 1)), 0xBEEF);

    // WRAL fills all 128 words; ERAL clears all words (EWEN still set).
    ee_command(cart, uint16_t((1u << 10) | (0u << 8) | (1u << 6)));
    ee_send_bits(cart, 0x3456, 16);
    ee_cs_off(cart);
    CHECK_EQ(int(ee_read_word(cart, 0)), 0x3456);
    CHECK_EQ(int(ee_read_word(cart, 127)), 0x3456);
    ee_command(cart, uint16_t((1u << 10) | (0u << 8) | (2u << 6)));
    ee_cs_off(cart);
    CHECK_EQ(int(ee_read_word(cart, 0)), 0xFFFF);
    CHECK_EQ(int(ee_read_word(cart, 127)), 0xFFFF);

    // Save-state in the middle of a READ data phase: after restoring the
    // remaining 11 bits complete the original word.
    ee_write_word(cart, 4, 0xA55A);
    ee_command(cart, uint16_t((1u << 10) | (2u << 8) | 4));
    uint32_t prefix = 0;
    for (int i = 0; i < 5; ++i) {
        ee_pin(cart, 0xC0);
        const uint8_t bit = uint8_t(cart.read_ram(0xA080) & 0x01);
        ee_pin(cart, 0x80);
        prefix = (prefix << 1) | bit;
    }
    CHECK_EQ(prefix, 0x14u);  // top 5 bits of 0xA55A (10100)
    StateIO out;
    cart.serialize(out);
    const std::vector<uint8_t> blob = out.take();
    // Destructively change the live cartridge (including the EEPROM word).
    ee_cs_off(cart);
    ee_write_word(cart, 4, 0x0000);
    cart.write_ram(0xA000, 0x55);
    CHECK(!cart.mbc7_latched());
    CHECK_EQ(int(ee_read_word(cart, 4)), 0x0000);
    StateIO in = StateIO::reader(blob);
    cart.serialize(in);
    CHECK(in.ok());
    CHECK(cart.mbc7_eeprom_ewen());
    CHECK(cart.mbc7_latched());
    // Continue the interrupted READ where it stopped.
    const uint32_t tail = ee_read_bits(cart, 11);
    CHECK_EQ((prefix << 11) | tail, 0xA55Au);
    ee_cs_off(cart);
    CHECK_EQ(int(ee_read_word(cart, 4)), 0xA55A);
}

// ---------------------------------------------------------------------------
// 6. System ROMs generated for round 14
// ---------------------------------------------------------------------------

GB_TEST(system_timer_corners_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/timer_corners_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (timer_corners_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    run_until_serial(gb, "TIMEROK", 12);
    CHECK_MSG(serial_string(gb).find("TIMEROK") != std::string::npos, serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
}

GB_TEST(system_lyc_vblank_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/lyc_vblank_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (lyc_vblank_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    run_until_serial(gb, "LYCOK", 12);
    CHECK_MSG(serial_string(gb).find("LYCOK") != std::string::npos, serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
}
