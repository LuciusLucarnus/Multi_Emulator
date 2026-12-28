// Round 28: hardware-accuracy round. PPU STAT mode-edge delay, LCD-off LY/LYC
// latch, DMG STAT write bug, mode-3 scroll/window lengths (direct and via
// test ROM), OAM DMA timing/sources/pause, HDMA/OAM conflict, APU trigger
// suppression, frame-sequencer/envelope/sweep/LFSR/wave-RAM corners, CPU
// HALT/EI/interrupt stack-push behavior, DMG/CGB STOP freeze, and the
// versioned GB27 v2 save-state tail with legacy v5/v1 loading.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <initializer_list>
#include <map>
#include <sstream>
#include <string>
#include <vector>

#include "polycore/gb/apu.hpp"
#include "polycore/gb/cpu.hpp"
#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/ppu.hpp"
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

bool run_until_serial(GameBoy& gb, const std::string& marker, int max_frames = 60) {
    for (int i = 0; i < max_frames; ++i) {
        if (serial_string(gb).find(marker) != std::string::npos) return true;
        gb.run_frame();
    }
    return serial_string(gb).find(marker) != std::string::npos;
}

uint32_t fnv1a(const uint8_t* data, size_t len) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < len; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
}

void reseal(std::vector<uint8_t>& blob) {
    if (blob.size() < 4) return;
    const uint32_t sum = fnv1a(blob.data(), blob.size() - 4);
    for (int i = 0; i < 4; ++i) {
        blob[blob.size() - 4 + size_t(i)] = uint8_t((sum >> (i * 8)) & 0xFF);
    }
}

bool find_extension(const std::vector<uint8_t>& blob, size_t& start, uint32_t& length,
                    uint32_t* version_out = nullptr, char tag_out[4] = nullptr) {
    if (blob.size() < 40) return false;
    const size_t end = blob.size() - 12;  // start of the ROM1 trailer
    for (size_t i = end - 12;; --i) {
        if (std::memcmp(blob.data() + i, "GB27", 4) == 0 ||
            std::memcmp(blob.data() + i, "GB23", 4) == 0 ||
            std::memcmp(blob.data() + i, "GB22", 4) == 0) {
            uint32_t ver = 0, len = 0;
            std::memcpy(&ver, blob.data() + i + 4, 4);
            std::memcpy(&len, blob.data() + i + 8, 4);
            const bool is27 = std::memcmp(blob.data() + i, "GB27", 4) == 0;
            const uint32_t max_ver = is27 ? 12u : 1u;
            if (ver >= 1 && ver <= max_ver && i + 12 + size_t(len) == end) {
                start = i;
                length = len;
                if (version_out) *version_out = ver;
                if (tag_out) std::memcpy(tag_out, blob.data() + i, 4);
                return true;
            }
        }
        if (i <= 16) break;
    }
    return false;
}

// Rewrites a current GB27 state as an older version by dropping its newer
// trailing fields (v2 drops the round-31 tail, round-29 phase and round-30
// STOP mask bytes, v1 drops the round-28 tail as well), with a recalculated
// length and checksum.
std::vector<uint8_t> to_gb27_version(const std::vector<uint8_t>& blob, uint32_t target) {
    size_t start = 0;
    uint32_t len = 0, ver = 0;
    char tag[4] = {};
    if (!find_extension(blob, start, len, &ver, tag) ||
        std::memcmp(tag, "GB27", 4) != 0) {
        return {};
    }
    uint32_t cur = len;
    if (ver >= 12 && target <= 11) {
        if (cur < 5) return {};
        cur -= 5;  // round-50 MBC6 toggle phase + camera frame index
        ver = 11;
    }
    if (ver >= 11 && target <= 10) {
        if (cur < 12809) return {};
        cur -= 12809;  // round-48 SGB state block
        ver = 10;
    }
    if (ver >= 10 && target <= 9) {
        if (cur < 8) return {};
        cur -= 8;  // round-45 tick_count_ field
        ver = 9;
    }
    if (ver >= 9 && target <= 8) {
        if (cur < 1) return {};
        cur -= 1;  // round-43 OAM DMA restart flag byte
        ver = 8;
    }
    if (ver >= 8 && target <= 7) {
        if (cur < 1) return {};
        cur -= 1;  // round-36 CGB STOP lock byte
        ver = 7;
    }
    if (ver >= 7 && target <= 6) {
        if (cur < 2) return {};
        cur -= 2;  // round-35 OPRI priority latch + KEY0
        ver = 6;
    }
    if (ver >= 6 && target <= 5) {
        if (cur < 1) return {};
        cur -= 1;  // round-33 Timer cycle-B byte
        ver = 5;
    }
    if (ver >= 5) {
        if (cur < 97) return {};
        cur -= 97;  // round-31 CGB revision + extra-OAM RAM
        ver = 4;
    }
    if (ver >= 4) {
        if (cur < 1) return {};
        cur -= 1;  // round-30 STOP wake mask
        ver = 3;
    }
    if (ver == 3) {
        if (cur < 1) return {};
        cur -= 1;  // round-29 APU clock phase
        ver = 2;
    }
    uint32_t v2_len = cur;
    uint32_t new_len = 0;
    if (target == 2 && ver == 2) {
        new_len = v2_len;
    } else if (target == 1 && ver == 2 && v2_len >= 6) {
        new_len = v2_len - 6;
    } else {
        return {};
    }
    std::vector<uint8_t> out = blob;
    const size_t payload = start + 12;
    out.erase(out.begin() + std::ptrdiff_t(payload + new_len),
              out.begin() + std::ptrdiff_t(payload + len));
    out[start + 4] = uint8_t(target & 0xFF);
    for (int i = 5; i < 8; ++i) out[start + size_t(i)] = 0;
    for (int i = 8; i < 12; ++i) out[start + size_t(i)] = uint8_t((new_len >> ((i - 8) * 8)) & 0xFF);
    reseal(out);
    return out;
}

std::vector<uint8_t> to_gb27_v1(const std::vector<uint8_t>& blob) {
    return to_gb27_version(blob, 1);
}

std::vector<uint8_t> to_gb27_v2(const std::vector<uint8_t>& blob) {
    return to_gb27_version(blob, 2);
}

// Removes the extension block, producing a pre-GB22 v5 state (same trailer
// and checksum layout as the fixture-based legacy tests).
std::vector<uint8_t> strip_extension(const std::vector<uint8_t>& blob) {
    size_t start = 0;
    uint32_t len = 0;
    char tag[4] = {};
    if (!find_extension(blob, start, len, nullptr, tag)) return {};
    const size_t end = blob.size() - 12;
    std::vector<uint8_t> out;
    out.insert(out.end(), blob.begin(), blob.begin() + std::ptrdiff_t(start));
    out.insert(out.end(), blob.begin() + std::ptrdiff_t(end),
               blob.begin() + std::ptrdiff_t(blob.size() - 4));
    for (int i = 0; i < 4; ++i) out.push_back(0);
    reseal(out);
    return out;
}

std::vector<uint8_t> apu_r28_bytes(APU& apu) {
    StateIO out;
    apu.serialize_round28(out);
    return out.take();
}

struct Ppu28 {
    TestIrqSink irq;
    PPU ppu{&irq};

    explicit Ppu28(bool cgb = false, bool compat = false) {
        ppu.reset(cgb, compat, false);
        irq.clear();
    }
};

int mode3_len_case(uint8_t lcdc, uint8_t scx, uint8_t scy, uint8_t wx, uint8_t wy) {
    Ppu28 f;
    f.ppu.write_reg(0x40, 0x00);
    f.ppu.write_reg(0x41, 0x00);
    f.ppu.write_reg(0x42, scy);
    f.ppu.write_reg(0x43, scx);
    f.ppu.write_reg(0x4A, wy);
    f.ppu.write_reg(0x4B, wx);
    f.ppu.write_reg(0x40, lcdc);
    f.ppu.tick(456);  // line 0 complete
    f.ppu.tick(80);   // line 1 mode 2 -> mode 3
    int guard = 0;
    while (f.ppu.mode() == 3 && guard++ < 500) f.ppu.tick(1);
    return f.ppu.mode3_length();
}

void power_apu(APU& apu) {
    // Power-cycle first so a post-boot GameBoy state cannot leave a channel
    // active before the test triggers it from the inactive state.
    apu.write(0x26, 0x00);
    apu.write(0x26, 0x80);  // NR52 power on
    apu.write(0x24, 0x77);  // NR50 max volume
    apu.write(0x25, 0xFF);  // NR51 all channels both sides
}

void fill_wave(APU& apu, uint8_t first) {
    for (int i = 0; i < 16; ++i) apu.write(uint8_t(0x30 + i), uint8_t(first + i));
}

// Loads dmg_basic, turns the LCD off, writes `code` to WRAM at 0xC000 and
// puts the CPU into a clean post-boot register state.
struct GbCpu28 {
    GameBoy gb;

    bool load(const std::vector<uint8_t>& rom, std::initializer_list<uint8_t> code) {
        std::string err;
        if (!gb.load_rom(rom, &err)) return false;
        gb.ppu().write_reg(0x40, 0x00);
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

// Bus whose 0xFFFF / 0xFF0F writes immediately affect IE/IF, used for the
// interrupt-dispatch stack-push tests (Mooneye interrupts/ie_push).
struct IePushBus : public GBBus {
    uint8_t mem[0x10000] = {};
    uint8_t ie = 0;
    uint8_t if_ = 0;
    int ticks = 0;
    uint8_t acked = 0;

    uint8_t read(uint16_t addr) override {
        if (addr == 0xFFFF) return ie;
        if (addr == 0xFF0F) return uint8_t(0xE0 | (if_ & 0x1F));
        return mem[addr];
    }
    void write(uint16_t addr, uint8_t value) override {
        if (addr == 0xFFFF) {
            ie = value;
        } else if (addr == 0xFF0F) {
            if_ = uint8_t(value & 0x1F);
        } else {
            mem[addr] = value;
        }
    }
    void tick() override { ++ticks; }
    uint8_t pending_interrupts() const override { return uint8_t(ie & if_ & 0x1F); }
    uint8_t interrupt_enable() const override { return ie; }
    uint8_t interrupt_flag() const override { return uint8_t(if_ & 0x1F); }
    void acknowledge_interrupt(uint8_t bit) override {
        acked = uint8_t(acked | (1u << bit));
        if_ = uint8_t(if_ & ~(1u << bit));
    }
};

struct Cpu28 {
    TestBus bus;
    CPU cpu{bus};

    Cpu28() {
        cpu.reset(false);
        cpu.pc = 0x0100;
        cpu.sp = 0xD000;
        cpu.a = 0;
        cpu.ime = false;
        cpu.ei_pending = false;
        cpu.halted = false;
        cpu.halt_bug = false;
    }
    void load(std::initializer_list<uint8_t> code) {
        uint16_t a = 0x0100;
        for (uint8_t b : code) bus.mem[a++] = b;
        cpu.pc = 0x0100;
    }
};

}  // namespace

// ---------------------------------------------------------------------------
// 1. PPU STAT edge delay, LCD-off LYC latch, DMG STAT write bug
// ---------------------------------------------------------------------------

GB_TEST(round28_ppu_stat_delay_lyc_latch_and_stat_write_bug) {
    // Mode 0: the mode edge sets the STAT line at once, but IF is raised
    // exactly 4 dots later.
    {
        Ppu28 f;
        f.ppu.write_reg(0x45, 0xFF);  // LYC never matches
        f.ppu.write_reg(0x41, 0x08);  // STAT mode 0 enable
        f.ppu.write_reg(0x40, 0x80);  // LCD on, line 0 mode 2
        f.irq.clear();
        CHECK_EQ(f.ppu.mode(), 2);
        f.ppu.tick(80);
        CHECK_EQ(f.ppu.mode(), 3);
        CHECK_EQ(f.ppu.dot(), 80);
        f.ppu.tick(171);
        CHECK_EQ(f.ppu.mode(), 3);
        CHECK_EQ(f.ppu.dot(), 251);
        CHECK_EQ(f.irq.count, 0);
        f.ppu.tick(1);
        CHECK_EQ(f.ppu.mode(), 0);
        CHECK_EQ(f.ppu.dot(), 252);
        CHECK(f.ppu.stat_irq_delay_pending());
        CHECK_EQ(f.ppu.stat_irq_delay_dots(), 4);
        CHECK_EQ(f.irq.count, 0);
        f.ppu.tick(3);
        CHECK(f.ppu.stat_irq_delay_pending());
        CHECK_EQ(f.ppu.stat_irq_delay_dots(), 1);
        CHECK_EQ(f.irq.count, 0);
        f.ppu.tick(1);
        CHECK(!f.ppu.stat_irq_delay_pending());
        CHECK_EQ(f.ppu.stat_irq_delay_dots(), 0);
        CHECK_EQ(f.irq.count, 1);
        CHECK_EQ(int(f.irq.bits), 1 << kIrqStat);
    }

    // Mode 2 edge at the line 0 -> line 1 transition is delayed by 4 dots too.
    {
        Ppu28 f;
        f.ppu.write_reg(0x45, 0xFF);
        f.ppu.write_reg(0x41, 0x20);  // STAT mode 2 enable
        f.ppu.write_reg(0x40, 0x80);
        f.irq.clear();
        f.ppu.tick(454);  // DMG first line 454 dots -> line 1 dot 0, mode 2
        CHECK_EQ(f.ppu.line(), 1);
        CHECK_EQ(f.ppu.mode(), 2);
        CHECK_EQ(f.ppu.dot(), 0);
        CHECK(f.ppu.stat_irq_delay_pending());
        CHECK_EQ(f.ppu.stat_irq_delay_dots(), 4);
        CHECK_EQ(f.irq.count, 0);
        f.ppu.tick(3);
        CHECK_EQ(f.irq.count, 0);
        CHECK_EQ(f.ppu.stat_irq_delay_dots(), 1);
        f.ppu.tick(1);
        CHECK_EQ(f.irq.count, 1);
        CHECK_EQ(int(f.irq.bits), 1 << kIrqStat);
    }

    // Mode 1 (VBlank) edge at line 143 -> 144 is delayed by 4 dots.
    {
        Ppu28 f;
        f.ppu.write_reg(0x45, 0xFF);
        f.ppu.write_reg(0x41, 0x10);  // STAT mode 1 enable
        f.ppu.write_reg(0x40, 0x80);
        f.irq.clear();
        f.ppu.tick(454 + 143 * 456);  // DMG first line 454 dots -> line 144 dot 0
        CHECK_EQ(f.ppu.line(), 144);
        CHECK_EQ(f.ppu.mode(), 1);
        CHECK_EQ(f.ppu.dot(), 0);
        CHECK(f.ppu.stat_irq_delay_pending());
        CHECK_EQ(f.ppu.stat_irq_delay_dots(), 4);
        // VBlank itself requested its IRQ at the same edge; clear the sink to
        // observe only the delayed STAT mode-1 request.
        f.irq.clear();
        f.ppu.tick(3);
        CHECK_EQ(f.irq.count, 0);
        f.ppu.tick(1);
        CHECK_EQ(f.irq.count, 1);
        CHECK_EQ(int(f.irq.bits), 1 << kIrqStat);
    }

    // LCD-off LY/LYC comparison latch: the latch freezes while the LCD is
    // off, LYC writes are ignored until LCD-on, and start_lcd re-evaluates.
    {
        Ppu28 f;
        f.ppu.write_reg(0x45, 0x00);
        f.ppu.write_reg(0x40, 0x80);
        CHECK(f.ppu.lyc_match());
        f.ppu.write_reg(0x40, 0x00);  // LCD off keeps the match state
        CHECK(f.ppu.lyc_match());
        f.ppu.write_reg(0x45, 0x05);  // ignored while off
        CHECK(f.ppu.lyc_match());
        f.ppu.write_reg(0x40, 0x80);  // LCD on: LY=0 vs LYC=5
        CHECK_EQ(f.ppu.line(), 0);
        CHECK(!f.ppu.lyc_match());
        f.ppu.write_reg(0x45, 0x00);
        CHECK(f.ppu.lyc_match());
        f.ppu.write_reg(0x45, 0x01);
        CHECK(!f.ppu.lyc_match());
        f.ppu.write_reg(0x40, 0x00);
        CHECK(!f.ppu.lyc_match());   // frozen false
        f.ppu.write_reg(0x45, 0x00);  // ignored while off
        CHECK(!f.ppu.lyc_match());
        f.ppu.write_reg(0x40, 0x80);  // refresh: LY=0 == LYC=0
        CHECK(f.ppu.lyc_match());
    }

    // DMG STAT write bug: in mode 0 a write behaves like $FF ($78 mask) for
    // one M-cycle. Writing $40 (LYC enable, no LYC match) still raises the
    // mode-0 STAT interrupt immediately; after 4 dots the real value is in
    // place and no second interrupt is generated.
    {
        Ppu28 f(false, false);
        f.ppu.write_reg(0x45, 0xFF);
        f.ppu.write_reg(0x40, 0x80);
        f.ppu.tick(80);
        f.ppu.tick(172);
        CHECK_EQ(f.ppu.mode(), 0);
        CHECK_EQ(f.ppu.dot(), 252);
        f.irq.clear();
        f.ppu.write_reg(0x41, 0x40);
        CHECK(f.ppu.stat_write_pending());
        CHECK_EQ(f.irq.count, 1);  // spurious mode-0 source from $78
        CHECK_EQ(int(f.irq.bits), 1 << kIrqStat);
        f.ppu.tick(3);
        CHECK(f.ppu.stat_write_pending());
        CHECK_EQ(f.irq.count, 1);
        f.ppu.tick(1);
        CHECK(!f.ppu.stat_write_pending());
        CHECK_EQ(f.irq.count, 1);
        // Real STAT $40 has no active source (LYC=0xFF), so the line is low.
        CHECK_EQ(int(f.ppu.read_reg(0x41) & 0x78), 0x40);
    }

    // Full CGB and CGB in DMG compatibility mode do not have the write bug.
    for (bool compat : {false, true}) {
        Ppu28 f(true, compat);
        f.ppu.write_reg(0x45, 0xFF);
        f.ppu.write_reg(0x40, 0x80);
        f.ppu.tick(80);
        f.ppu.tick(172);
        f.irq.clear();
        f.ppu.write_reg(0x41, 0x40);
        CHECK(!f.ppu.stat_write_pending());
        CHECK_EQ(f.irq.count, 0);
        f.ppu.tick(4);
        CHECK_EQ(f.irq.count, 0);
    }
}

// ---------------------------------------------------------------------------
// 2. PPU mode-3 lengths: SCX/SCY/WX/WY fine adjustment and test ROM
// ---------------------------------------------------------------------------

GB_TEST(round28_ppu_mode3_scroll_lengths_and_rom) {
    // SCX lower 3 bits stretch mode 3 by 0..7 dots (172..179).
    for (int scx = 0; scx < 8; ++scx) {
        CHECK_EQ(mode3_len_case(0x91, uint8_t(scx), 0, 0, 0), 172 + scx);
    }
    // SCY does not change mode 3.
    CHECK_EQ(mode3_len_case(0x91, 0, 1, 0, 0), 172);
    CHECK_EQ(mode3_len_case(0x91, 0, 7, 0, 0), 172);
    CHECK_EQ(mode3_len_case(0x91, 0, 255, 0, 0), 172);

    // Window: +6 dots normally; WX=0 with SCX%8 > 0 overlaps one discard dot
    // (-1 dot, Pan Docs / SameBoy).
    CHECK_EQ(mode3_len_case(0xB1, 0, 0, 7, 0), 178);    // WX=7, SCX=0
    CHECK_EQ(mode3_len_case(0xB1, 0, 0, 0, 0), 178);    // WX=0, SCX=0
    CHECK_EQ(mode3_len_case(0xB1, 1, 0, 0, 0), 178);    // WX=0, SCX=1: 172+1+6-1
    CHECK_EQ(mode3_len_case(0xB1, 7, 0, 0, 0), 184);    // WX=0, SCX=7: 172+7+6-1
    CHECK_EQ(mode3_len_case(0xB1, 5, 0, 10, 0), 183);   // WX=10, SCX=5: +6
    CHECK_EQ(mode3_len_case(0xB1, 0, 0, 7, 5), 172);    // WY=5 not reached on line 1
    CHECK_EQ(mode3_len_case(0xB1, 0, 0, 7, 1), 178);    // WY=1 reached on line 1

    // Test ROM: prints "<case>=<k>" for 17 cases (A..Q) and PPU28OK. k is the
    // pushed mode-0 return address minus the sled start, i.e. the number of
    // 4-dot M-cycles the CPU executed after line 1's mode-2 ISR returned.
    // Because the measurement is quantized to the 4-dot grid, the expected
    // differences relative to SCX=0 are ceil(delta_dots / 4).
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/ppu_mode3_scroll_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (ppu_mode3_scroll_test.gb missing)");
    if (rom.empty()) return;
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK_MSG(run_until_serial(gb, "PPU28OK", 80), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC011)), 0x5A);
    CHECK_EQ(int(gb.read(0xC020)), 36);

    std::map<char, int> vals;
    {
        std::istringstream iss(serial_string(gb));
        std::string line;
        while (std::getline(iss, line)) {
            const bool letter = (line.size() >= 5 && line[1] == '=' &&
                                 ((line[0] >= 'A' && line[0] <= 'Z') ||
                                  (line[0] >= 'a' && line[0] <= 'j')));
            if (letter) vals[line[0]] = std::atoi(line.c_str() + 2);
        }
    }
    CHECK_EQ(vals.size(), size_t(36));
    if (vals.size() != 36) return;
    auto letter_for = [](int index) -> char {
        return index < 26 ? char('A' + index) : char('a' + (index - 26));
    };
    const int base = vals['A'];
    CHECK(base >= 30 && base <= 48);
    // Expected mode-3 length in dots for the 36 table cases (round 29):
    // 172 + SCX%8 + window penalty (+6, or +5 when WX=0 with SCX%8 != 0).
    // The ROM measures on line 1 after LCD on; the DMG first line is 454 dots,
    // so line 1 starts 2 dots off the 4-dot CPU M-cycle grid. The quantized
    // delta from the base case is therefore floor((dots - 172 + 1) / 4).
    const int cases[36] = {
        172, 173, 174, 175, 176, 177, 178, 179,  // A-H SCX 0..7
        172, 172, 172,                          // I-K SCY 1/7/255
        178, 178, 178, 183, 172, 178,           // L-Q window cases
        172, 172, 175, 179,                      // R-U SCY 15/127, SCX+SCY
        179, 180, 181, 182, 183, 184,           // V-a WX0 SCX 2..7
        179, 181, 183, 185,                      // b-e WX7 SCX 1/3/5/7
        178, 179, 180, 185,                      // f-i WX10 SCX 0/1/2/7
        178                                      // j WX7 WY0
    };
    for (int i = 0; i < 36; ++i) {
        const int delta = (cases[i] - 172 + 1) / 4;
        CHECK_EQ(vals[letter_for(i)], base + delta);
    }
    CHECK_MSG(serial_string(gb).find("PPU28OK") != std::string::npos, serial_string(gb));
    CHECK_MSG(serial_string(gb).find("PPU28NO") == std::string::npos, serial_string(gb));
}

// ---------------------------------------------------------------------------
// 3. OAM DMA: 640-dot transfer + startup delay, ROM/HRAM-echo sources, mode 3
// ---------------------------------------------------------------------------

GB_TEST(round28_dma_timing_sources_and_mode3_block) {
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!dmg_rom.empty() && !cgb_rom.empty(), "run `make roms` first");
    if (dmg_rom.empty() || cgb_rom.empty()) return;
    std::string error;

    // 1 startup M-cycle + 160 transfer M-cycles = 161 ticks (644 dots from
    // the host write); source in ROM (0x0100 page).
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        gb.ppu().write_reg(0x40, 0x00);
        for (int i = 0; i < 160; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        gb.write(0xFF46, 0x01);
        CHECK(!gb.oam_dma_active());
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0xEE);
        gb.tick();  // setup M-cycle
        CHECK(gb.oam_dma_active());
        CHECK(gb.ppu().oam_dma_active());
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0xEE);
        for (int i = 0; i < 160; ++i) gb.tick();
        CHECK(!gb.oam_dma_active());
        CHECK(!gb.ppu().oam_dma_active());
        for (int i = 0; i < 160; ++i) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), int(dmg_rom[0x100 + i]));
        }
    }

    // DMG source pages >= 0xE0 read the WRAM echo (src - 0x2000), not HRAM
    // or I/O. Pages 0xE0/0xFE/0xFF must yield C000/DE00/DF00 data; HRAM
    // contents at FF80+ must not leak into the transfer.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        gb.ppu().write_reg(0x40, 0x00);
        for (int i = 0; i < 160; ++i) {
            gb.write(uint16_t(0xC000 + i), uint8_t(0x10 + i));
            gb.write(uint16_t(0xDE00 + i), uint8_t(0x20 + i));
            gb.write(uint16_t(0xDF00 + i), uint8_t(0x30 + i));
            gb.write(uint16_t(0xFF80 + i), uint8_t(0xA0 + i));
        }
        const uint8_t pages[3] = {0xE0, 0xFE, 0xFF};
        const uint8_t first[3] = {0x10, 0x20, 0x30};
        for (int p = 0; p < 3; ++p) {
            for (int i = 0; i < 160; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
            gb.write(0xFF46, pages[p]);
            gb.tick();  // setup
            for (int i = 0; i < 160; ++i) gb.tick();
            CHECK(!gb.oam_dma_active());
            for (int i = 0; i < 160; ++i) {
                CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), int(uint8_t(first[p] + i)));
            }
        }
    }

    // CGB: source pages E0..FF are unusable and read $FF, while a WRAM source
    // (C0) still copies normally.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        CHECK(gb.is_cgb());
        gb.ppu().write_reg(0x40, 0x00);
        for (int i = 0; i < 160; ++i) {
            gb.write(uint16_t(0xC000 + i), uint8_t(0x40 + i));
            gb.write(uint16_t(0xFF80 + i), uint8_t(0xB0 + i));
        }
        for (int i = 0; i < 160; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        for (uint8_t page : {uint8_t(0xE0), uint8_t(0xFE), uint8_t(0xFF)}) {
            for (int i = 0; i < 160; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
            gb.write(0xFF46, page);
            gb.tick();
            for (int i = 0; i < 160; ++i) gb.tick();
            for (int i = 0; i < 160; ++i) CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), 0xFF);
        }
        gb.write(0xFF46, 0xC0);
        gb.tick();
        for (int i = 0; i < 160; ++i) gb.tick();
        for (int i = 0; i < 160; ++i) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), int(uint8_t(0x40 + i)));
        }
    }

    // CPU VRAM/OAM access block in PPU mode 3.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        gb.ppu().write_reg(0x47, 0xE4);
        gb.ppu().write_reg(0x40, 0x91);
        int guard = 0;
        while (!(gb.ppu().line() == 0 && gb.ppu().mode() == 3 && gb.ppu().dot() >= 100) &&
               guard++ < 5000) {
            gb.tick();
        }
        CHECK_EQ(gb.ppu().mode(), 3);
        gb.write(0x8000, 0x5A);
        CHECK_EQ(int(gb.read(0x8000)), 0xFF);  // VRAM blocked in mode 3
        gb.write(0xFE00, 0x12);
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);  // OAM blocked in mode 3
        while (gb.ppu().mode() != 0 && guard++ < 5000) gb.tick();
        CHECK_EQ(gb.ppu().mode(), 0);
        gb.write(0x8000, 0x5A);
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);
        gb.write(0xFE00, 0x12);
        CHECK_EQ(int(gb.read(0xFE00)), 0x12);
    }
}

// ---------------------------------------------------------------------------
// 4. DMA pause in HALT/STOP and HDMA/OAM-DMA side-write conflict
// ---------------------------------------------------------------------------

GB_TEST(round28_dma_hdma_oam_conflict_and_pause) {
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!dmg_rom.empty() && !cgb_rom.empty(), "run `make roms` first");
    if (dmg_rom.empty() || cgb_rom.empty()) return;
    std::string error;

    // OAM DMA is paused while the CPU is halted: no bytes move until HALT
    // ends, then the full 160-byte transfer completes.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        gb.ppu().write_reg(0x40, 0x00);
        for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xC200 + i), uint8_t(0x60 + i));
        for (int i = 0; i < 160; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        gb.write(0xFF46, 0xC2);
        gb.tick();  // setup
        CHECK(gb.oam_dma_active());
        gb.cpu().halted = true;
        for (int i = 0; i < 20; ++i) {
            gb.tick();
            CHECK(gb.oam_dma_active());
            CHECK_EQ(int(gb.ppu().read_oam(0)), 0xEE);
        }
        gb.cpu().halted = false;
        gb.tick();  // byte 0
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0x60);
        for (int i = 1; i < 160; ++i) gb.tick();
        CHECK(!gb.oam_dma_active());
        for (int i = 0; i < 160; ++i) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), int(uint8_t(0x60 + i)));
        }
    }

    // OAM DMA is also paused in STOP low-power mode.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        gb.ppu().write_reg(0x40, 0x00);
        for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xC300 + i), uint8_t(0x70 + i));
        for (int i = 0; i < 160; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        gb.write(0xFF46, 0xC3);
        gb.tick();
        CHECK(gb.oam_dma_active());
        gb.cpu().stop_halt = true;
        for (int i = 0; i < 20; ++i) {
            gb.tick();
            CHECK(gb.oam_dma_active());
            CHECK_EQ(int(gb.ppu().read_oam(0)), 0xEE);
        }
        gb.cpu().stop_halt = false;
        gb.tick();
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0x70);
        for (int i = 1; i < 160; ++i) gb.tick();
        CHECK(!gb.oam_dma_active());
        for (int i = 0; i < 160; ++i) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), int(uint8_t(0x70 + i)));
        }
    }

    // CGB HDMA concurrent with OAM DMA: at the matching dot phase (2 mod 4
    // in normal speed) the HDMA byte from source low byte 0x08 (0x38) is
    // also written to OAM[8], before OAM DMA itself reaches index 8.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        CHECK(gb.is_cgb());
        gb.ppu().write_reg(0x40, 0x00);
        for (int i = 0; i < 32; ++i) gb.write(uint16_t(0xC000 + i), uint8_t(0x30 + i));
        for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xC200 + i), uint8_t(i));
        for (int i = 0; i < 160; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        gb.write(0xFF51, 0xC0);
        gb.write(0xFF52, 0x00);
        gb.write(0xFF53, 0x98);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF55, 0x81);  // HBlank HDMA, block 1 starts with LCD off
        CHECK_EQ(int(gb.read(0xFF55)), 0x01);
        gb.write(0xFF46, 0xC2);  // OAM DMA while HDMA block 1 runs
        gb.tick();
        CHECK(gb.oam_dma_active());
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.read(0xFF55)), 0x00);
        for (int i = 0; i < 16; ++i) CHECK_EQ(int(gb.read(0x9800 + i)), 0x30 + i);
        CHECK_EQ(int(gb.ppu().read_oam(7)), 7);
        CHECK_EQ(int(gb.ppu().read_oam(8)), 0x38);
        for (int i = 0; i < 152; ++i) gb.tick();
        CHECK(!gb.oam_dma_active());
        for (int i = 0; i < 160; ++i) CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), i);
    }
}

// ---------------------------------------------------------------------------
// 5. APU pulse trigger timing/suppression, frame sequencer, envelope/sweep
// ---------------------------------------------------------------------------

GB_TEST(round28_apu_trigger_suppression_sweep_envelope) {
    // CH1 trigger from inactive: +10 base clocks, low 2 timer bits and duty
    // position preserved, output suppressed in the analog mixer until the
    // first duty step while PCM12 (channel_digital) stays unsuppressed.
    {
        APU a;
        power_apu(a);
        a.write(0x11, 0x80);  // duty 50%, length load 0
        a.write(0x12, 0xF0);  // volume 15, DAC on
        a.write(0x13, 0x00);  // freq low
        a.write(0x14, 0x87);  // trigger, freq 0x700
        CHECK(a.channel_enabled(0));
        CHECK_EQ(a.channel_timer(0), (2048 - 0x700) * 4 + 10);
        CHECK_EQ(int(a.duty_position(0)), 0);
        CHECK_EQ(int(a.channel_digital(0)), 15);  // duty pos 0 is high
        auto tail = apu_r28_bytes(a);
        CHECK_EQ(tail.size(), size_t(2));
        CHECK_EQ(int(tail[0]), 1);  // CH1 start_suppress
        CHECK_EQ(int(tail[1]), 0);
        a.tick(4);
        // Analog DAC stays at the silent (+15) level although the digital
        // duty output is 15 (unsuppressed would be -15).
        CHECK_EQ(int(a.dac_level_q(0) >> 16), 15);
        a.tick(1032);  // total 1036 = 1034 + 2: first duty step + 2 more
        CHECK_EQ(int(a.duty_position(0)), 1);
        CHECK_EQ(a.channel_timer(0), (2048 - 0x700) * 4 - 2);
        CHECK_EQ(int(apu_r28_bytes(a)[0]), 0);  // suppression cleared

        // Retrigger while active: +6 base clocks, low two timer bits and
        // duty position preserved, no new suppression. Ticks in multiples of
        // four keep the 1 MHz APU phase at bit 1 = 0 (single-speed write
        // alignment).
        int before = a.channel_timer(0);
        CHECK_EQ(before, 1022);
        a.tick(4);
        before = a.channel_timer(0);
        CHECK_EQ(before, 1018);
        a.write(0x14, 0x87);
        CHECK_EQ(a.channel_timer(0), (2048 - 0x700) * 4 + (before & 3) + 6);
        CHECK_EQ(int(a.duty_position(0)), 1);
        CHECK_EQ(int(apu_r28_bytes(a)[0]), 0);

        // Trigger from inactive again after DAC off: +10 with preserved low
        // timer bits and duty position.
        a.write(0x12, 0x00);  // DAC off disables CH1
        CHECK(!a.channel_enabled(0));
        a.write(0x12, 0xF0);
        int low = a.channel_timer(0) & 3;
        int duty = a.duty_position(0);
        a.write(0x14, 0x87);
        CHECK_EQ(a.channel_timer(0), (2048 - 0x700) * 4 + low + 10);
        CHECK_EQ(int(a.duty_position(0)), duty);
        CHECK_EQ(int(apu_r28_bytes(a)[0]), 1);
    }

    // CH2 uses the same +10 inactive / +6 active timing and suppression.
    {
        APU a;
        power_apu(a);
        a.write(0x16, 0x80);
        a.write(0x17, 0xF0);
        a.write(0x18, 0x00);
        a.write(0x19, 0x87);
        CHECK_EQ(a.channel_timer(1), 1034);
        auto tail = apu_r28_bytes(a);
        CHECK_EQ(int(tail[1]), 1);
        a.tick(1034);
        CHECK_EQ(int(a.duty_position(1)), 1);
        CHECK_EQ(a.channel_timer(1), 1024);
        CHECK_EQ(int(apu_r28_bytes(a)[1]), 0);
    }

    // Frame sequencer exception: power-on with DIV-APU high skips the first
    // sequencer event; the pending skip also triggers the extra length clock
    // when the length counter is enabled.
    for (bool cgb : {false, true}) {
        APU a;
        a.set_cgb(cgb);
        a.reset();
        a.set_div_apu_level(true);
        a.write(0x26, 0x80);
        CHECK(a.frame_skip_pending());
        CHECK_EQ(int(a.frame_step()), 0);
        a.write(0x11, 0x80 | 0x3F);  // length = 1
        a.write(0x12, 0xF0);
        a.write(0x14, 0x80 | 0x07);  // trigger, length disabled
        CHECK(a.channel_enabled(0));
        a.write(0x14, 0x40 | 0x07);  // enable length: extra clock -> 1 -> 0
        CHECK(!a.channel_enabled(0));
        a.clock_frame_sequencer();  // skipped event 2 -> 1
        CHECK(a.frame_skip_pending());
        CHECK_EQ(int(a.frame_step()), 0);
        a.clock_frame_sequencer();  // real step 0
        CHECK(!a.frame_skip_pending());
        CHECK_EQ(int(a.frame_step()), 1);
    }

    // Envelope end stops until the next trigger resets env_stopped.
    {
        APU a;
        power_apu(a);
        a.write(0x16, 0x80);
        a.write(0x17, 0xF1);  // CH2 vol 15, decrease, period 1
        a.write(0x18, 0x00);
        a.write(0x19, 0x86);  // trigger freq 0x600
        CHECK_EQ(int(a.channel_volume(1)), 15);
        for (int i = 0; i < 15 * 8; ++i) a.clock_frame_sequencer();
        CHECK_EQ(int(a.channel_volume(1)), 0);
        CHECK(a.channel_enabled(1));
        for (int i = 0; i < 32; ++i) a.clock_frame_sequencer();
        CHECK_EQ(int(a.channel_volume(1)), 0);
        CHECK(a.channel_enabled(1));
        a.write(0x17, 0xF1);
        a.write(0x19, 0x86);  // retrigger resets envelope
        CHECK_EQ(int(a.channel_volume(1)), 15);
        for (int i = 0; i < 8; ++i) a.clock_frame_sequencer();
        CHECK_EQ(int(a.channel_volume(1)), 14);
    }

    // Sweep overflow disables CH1 and clears sweep state; trigger-time
    // overflow and negate-used clearing behave as documented; retrigger
    // resets the state so a safe frequency plays again.
    {
        APU a;
        power_apu(a);
        a.write(0x10, 0x11);  // pace 1, add, shift 1
        a.write(0x11, 0x80);
        a.write(0x12, 0xF0);
        a.write(0x13, 0x00);
        a.write(0x14, 0x82);  // freq 0x200, trigger: calc 0x300, next 0x380 ok
        CHECK(a.channel_enabled(0));
        CHECK_EQ(int(((a.channel_frequency(0) >> 8) & 0x07)), 0x03);
        // Sweep clocks run at sequencer steps 2 and 6: three 512 Hz clocks
        // reach step 2 and perform the first sweep (0x300 -> 0x480).
        for (int i = 0; i < 3; ++i) a.clock_frame_sequencer();
        CHECK_EQ(int(a.frame_step()), 3);
        CHECK(a.channel_enabled(0));
        CHECK_EQ(int(((a.channel_frequency(0) >> 8) & 0x07)), 0x04);
        // Four more clocks reach step 6: 0x480 -> 0x6C0, next 0xA20
        // overflows -> channel disabled.
        for (int i = 0; i < 4; ++i) a.clock_frame_sequencer();
        CHECK_EQ(int(a.frame_step()), 7);
        CHECK(!a.channel_enabled(0));
        CHECK_EQ(int(a.read(0x26) & 0x01), 0x00);
        CHECK_EQ(int(((a.channel_frequency(0) >> 8) & 0x07)), 0x06);

        // Trigger-time overflow with freq 0x7FF and sweep shift 1.
        a.write(0x10, 0x11);
        a.write(0x13, 0xFF);
        a.write(0x14, 0x87);
        CHECK(!a.channel_enabled(0));

        // Safe retrigger resets sweep shadow/timer/negate-used.
        a.write(0x10, 0x00);  // no sweep
        a.write(0x13, 0x00);
        a.write(0x14, 0x82);  // freq 0x200
        CHECK(a.channel_enabled(0));
        CHECK_EQ(int(((a.channel_frequency(0) >> 8) & 0x07)), 0x02);
        // Enable negate sweep: step once, then clear negate while on and
        // negate was used -> channel is disabled.
        a.write(0x10, 0x19);  // pace 1, negate, shift 1
        int clocks = 0;
        while (a.frame_step() != 3 && clocks++ < 9) a.clock_frame_sequencer();
        // The last clock was sequencer step 2: sweep calc 0x200 -> 0x100.
        CHECK(a.channel_enabled(0));
        CHECK_EQ(int(((a.channel_frequency(0) >> 8) & 0x07)), 0x01);
        a.write(0x10, 0x11);  // clear negate with negate_used set
        CHECK(!a.channel_enabled(0));
        // Retrigger resets negate_used and plays again.
        a.write(0x10, 0x11);
        a.write(0x13, 0x00);
        a.write(0x14, 0x82);
        CHECK(a.channel_enabled(0));
    }
}

// ---------------------------------------------------------------------------
// 6. APU LFSR single-step mode and wave-RAM playback/CPU-access conflict
// ---------------------------------------------------------------------------

GB_TEST(round28_apu_lfsr_single_step_and_wave_ram_conflict) {
    // 7-bit LFSR mode (NR43 bit 3): bit 6 receives the feedback as well.
    {
        APU a;
        power_apu(a);
        a.write(0x21, 0xF0);  // noise volume 15, DAC on
        a.write(0x22, 0x08);  // clock shift 0, 7-bit mode, divisor code 0 (8)
        a.write(0x23, 0x80);  // trigger
        CHECK_EQ(int(a.channel_enabled(3)), 1);
        CHECK_EQ(int(a.noise_lfsr()), 0x0000);
        uint8_t ref = 0;
        for (int i = 0; i < 40; ++i) {
            a.tick(8);  // one LFSR clock (divisor 8, shift 0)
            const uint8_t feedback = uint8_t((((ref & 1) ^ ((ref >> 1) & 1)) ^ 1) & 1);
            ref = uint8_t((ref >> 1) | (feedback << 6));
            CHECK_EQ(int(a.noise_lfsr() & 0x7F), int(ref));
            // Bit 7..14 still shift in the feedback history; in 7-bit mode
            // bit 6 mirrors the feedback as well.
            if (i == 0) CHECK_EQ(int(a.noise_lfsr()), 0x4040);
        }
        CHECK_EQ(int(a.noise_lfsr() & 0x7F), int(ref));

        // Normal 15-bit mode does not set bit 6: same trigger/clock gives
        // 0x4000 instead of 0x4040 after the first step.
        APU b;
        power_apu(b);
        b.write(0x21, 0xF0);
        b.write(0x22, 0x00);  // 15-bit mode, divisor 8
        b.write(0x23, 0x80);
        b.tick(8);
        CHECK_EQ(int(b.noise_lfsr()), 0x4000);
        CHECK((a.noise_lfsr() & 0x7F) != (b.noise_lfsr() & 0x7F));
    }

    // DMG wave RAM while CH3 is playing: outside the 2-cycle access window
    // reads return $FF and writes are ignored; inside the window any address
    // accesses the byte CH3 is currently fetching, without moving the
    // playback position or changing other bytes.
    {
        APU a;
        power_apu(a);
        fill_wave(a, 0x00);  // byte i = (i<<4)|(15-i)
        for (int i = 0; i < 16; ++i) a.write(uint8_t(0x30 + i), uint8_t((i << 4) | (15 - i)));
        a.write(0x1A, 0x80);  // DAC on
        a.write(0x1C, 0x20);  // 100%
        a.write(0x1D, 0xFE);
        a.write(0x1E, 0x87);  // trigger, freq 0x7FE -> 4-dot sample period
        a.tick(10);           // first fetch: pos 1 (low nibble byte 0 = 0x0F)
        CHECK_EQ(int(a.wave_position()), 1);
        CHECK(a.wave_access_window());
        CHECK_EQ(int(a.wave_sample()), 0x0F);
        CHECK_EQ(int(a.read(0x30)), 0x0F);
        CHECK_EQ(int(a.read(0x3F)), 0x0F);  // any address maps current byte
        const int pos = a.wave_position();
        a.write(0x35, 0xAB);  // writes current byte (byte 0), not byte 5
        CHECK_EQ(int(a.wave_position()), pos);
        CHECK_EQ(int(a.read(0x30)), 0xAB);
        a.tick(1);  // window closes (2-cycle fetch window)
        CHECK(!a.wave_access_window());
        CHECK_EQ(int(a.read(0x30)), 0xFF);
        CHECK_EQ(int(a.read(0x3F)), 0xFF);
        a.write(0x30, 0x99);  // ignored outside the window
        a.tick(3);            // next fetch at cycle 14 -> pos 2, window opens
        CHECK_EQ(int(a.wave_position()), 2);
        CHECK(a.wave_access_window());
        CHECK_EQ(int(a.read(0x30)), 0x1E);  // byte 1 still intact
        a.write(0x1A, 0x00);  // DAC off: wave RAM directly accessible
        CHECK_EQ(int(a.read(0x30)), 0xAB);  // modified current byte
        CHECK_EQ(int(a.read(0x31)), 0x1E);
        CHECK_EQ(int(a.read(0x35)), 0x5A);  // byte 5 untouched by 0x35 write
    }

    // CGB: while CH3 plays, any wave RAM address maps to the current byte
    // and writes update only that byte (no access window gating), and the
    // playback position is unchanged.
    {
        APU c;
        c.set_cgb(true);
        power_apu(c);
        for (int i = 0; i < 16; ++i) c.write(uint8_t(0x30 + i), uint8_t((i << 4) | (15 - i)));
        c.write(0x1A, 0x80);
        c.write(0x1C, 0x20);
        c.write(0x1D, 0xFE);
        c.write(0x1E, 0x87);
        c.tick(14);  // pos 2, current byte = wave_ram[1] = 0x1E
        CHECK_EQ(int(c.wave_position()), 2);
        CHECK_EQ(int(c.read(0x30)), 0x1E);
        CHECK_EQ(int(c.read(0x3F)), 0x1E);
        const int pos = c.wave_position();
        c.write(0x35, 0x77);  // updates current byte (byte 1)
        CHECK_EQ(int(c.wave_position()), pos);
        CHECK_EQ(int(c.read(0x30)), 0x77);
        c.write(0x1A, 0x00);
        CHECK_EQ(int(c.read(0x30)), 0x0F);  // byte 0 unchanged
        CHECK_EQ(int(c.read(0x31)), 0x77);  // byte 1 updated
        CHECK_EQ(int(c.read(0x35)), 0x5A);  // byte 5 unchanged
    }
}

// ---------------------------------------------------------------------------
// 7. CPU HALT bug, EI delay, interrupt priority and IE-push cancel/retarget
// ---------------------------------------------------------------------------

GB_TEST(round28_cpu_halt_bug_ei_and_interrupt_abort) {
    // HALT bug: IME=0 with IE & IF pending -> no sleep, next opcode fetched
    // twice (PC not incremented on the first fetch), no interrupt acked.
    {
        Cpu28 t;
        t.load({0x76, 0x3C, 0x3C});  // HALT; INC A; INC A
        t.bus.pending = 0x04;
        CHECK_EQ(t.cpu.step(), 4);
        CHECK(!t.cpu.halted);
        CHECK(t.cpu.halt_bug);
        CHECK_EQ(int(t.cpu.pc), 0x0101);
        CHECK_EQ(t.cpu.step(), 4);
        CHECK_EQ(int(t.cpu.a), 1);
        CHECK_EQ(int(t.cpu.pc), 0x0101);  // not incremented for the bug fetch
        CHECK(!t.cpu.halt_bug);
        CHECK_EQ(t.cpu.step(), 4);
        CHECK_EQ(int(t.cpu.a), 2);
        CHECK_EQ(int(t.cpu.pc), 0x0102);
        CHECK_EQ(int(t.bus.pending), 0x04);  // never acknowledged
    }

    // HALT with no pending interrupt really sleeps; wake-up consumes one
    // internal M-cycle and then executes the following instruction once.
    {
        Cpu28 t;
        t.load({0x76, 0x3C});
        t.bus.pending = 0x00;
        CHECK_EQ(t.cpu.step(), 4);
        CHECK(t.cpu.halted);
        CHECK(!t.cpu.halt_bug);
        CHECK_EQ(int(t.cpu.pc), 0x0101);
        CHECK_EQ(t.cpu.step(), 4);
        CHECK(t.cpu.halted);
        t.bus.pending = 0x04;
        CHECK_EQ(t.cpu.step(), 4);  // wake and execute INC A in one step
        CHECK(!t.cpu.halted);
        CHECK_EQ(int(t.cpu.a), 1);
        CHECK_EQ(int(t.cpu.pc), 0x0102);
        CHECK_EQ(t.cpu.step(), 4);  // next NOP executes once
        CHECK_EQ(int(t.cpu.a), 1);
        CHECK_EQ(int(t.cpu.pc), 0x0103);
    }

    // EI;EI: IME enables after the second EI (the delay is not extended).
    {
        Cpu28 t;
        t.load({0xFB, 0xFB, 0x00});
        t.bus.pending = 0x01;
        CHECK_EQ(t.cpu.step(), 4);
        CHECK(!t.cpu.ime);
        CHECK(t.cpu.ei_pending);
        CHECK_EQ(t.cpu.step(), 4);
        CHECK(t.cpu.ime);
        CHECK(!t.cpu.ei_pending);
        CHECK_EQ(int(t.cpu.pc), 0x0102);
        CHECK_EQ(t.cpu.step(), 20);
        CHECK_EQ(int(t.cpu.pc), 0x0040);
        CHECK_EQ(int(t.bus.mem[0xCFFE]), 0x02);
        CHECK_EQ(int(t.bus.mem[0xCFFF]), 0x01);
    }

    // EI;DI cancels the delayed enable and skips the pending interrupt.
    {
        Cpu28 t;
        t.load({0xFB, 0xF3, 0x3C});
        t.bus.pending = 0x01;
        CHECK_EQ(t.cpu.step(), 4);
        CHECK_EQ(t.cpu.step(), 4);
        CHECK(!t.cpu.ime);
        CHECK(!t.cpu.ei_pending);
        CHECK_EQ(t.cpu.step(), 4);
        CHECK_EQ(int(t.cpu.a), 1);
        CHECK_EQ(int(t.bus.pending), 0x01);
    }

    // EI;HALT with a pending interrupt: the interrupt is taken with the HALT
    // instruction as return address (handler returns to HALT, no HALT bug).
    {
        Cpu28 t;
        t.load({0xFB, 0x76, 0x3C});
        t.bus.pending = 0x04;
        CHECK_EQ(t.cpu.step(), 4);  // EI
        CHECK_EQ(t.cpu.step(), 4);  // HALT, pc rewound to its own address
        CHECK(t.cpu.ime);
        CHECK(!t.cpu.halted);
        CHECK_EQ(int(t.cpu.pc), 0x0101);
        CHECK_EQ(t.cpu.step(), 20);
        CHECK_EQ(int(t.cpu.pc), 0x0050);
        CHECK_EQ(int(t.bus.mem[0xCFFE]), 0x01);
        CHECK_EQ(int(t.bus.mem[0xCFFF]), 0x01);
    }

    // Priority: all five sources pending -> VBlank first, only its bit is
    // acknowledged, the remaining IF bits stay set.
    {
        Cpu28 t;
        t.cpu.ime = true;
        t.cpu.pc = 0x1234;
        t.cpu.sp = 0xD000;
        t.bus.pending = 0x1F;
        CHECK_EQ(t.cpu.step(), 20);
        CHECK_EQ(int(t.cpu.pc), 0x0040);
        CHECK_EQ(int(t.bus.acked), 0x01);
        CHECK_EQ(int(t.bus.pending), 0x1E);
        CHECK_EQ(int(t.bus.mem[0xCFFE]), 0x34);
        CHECK_EQ(int(t.bus.mem[0xCFFF]), 0x12);
        t.cpu.ime = true;
        t.cpu.pc = 0x1234;
        t.cpu.sp = 0xD000;
        t.bus.acked = 0;
        CHECK_EQ(t.cpu.step(), 20);
        CHECK_EQ(int(t.cpu.pc), 0x0048);
        CHECK_EQ(int(t.bus.acked), 0x02);
        CHECK_EQ(int(t.bus.pending), 0x1C);
    }

    // Mooneye interrupts/ie_push round 1: the upper PC push writes IE at
    // 0xFFFF and clears the timer enable -> dispatch is cancelled, PC=0,
    // IF stays set, IME=0, both stack bytes are still written.
    {
        IePushBus bus;
        CPU cpu{bus};
        cpu.reset(false);
        bus.ie = 0x04;
        bus.if_ = 0x04;
        cpu.ime = true;
        cpu.pc = 0x0234;
        cpu.sp = 0x0000;
        CHECK_EQ(cpu.step(), 20);
        CHECK_EQ(int(cpu.pc), 0x0000);
        CHECK(!cpu.ime);
        CHECK_EQ(int(bus.if_), 0x04);   // IF unchanged
        CHECK_EQ(int(bus.ie), 0x02);    // upper PC byte 0x02 written to IE
        CHECK_EQ(int(cpu.sp), 0xFFFE);
        CHECK_EQ(int(bus.mem[0xFFFE]), 0x34);
        CHECK_EQ(int(bus.acked), 0);
    }

    // ie_push round 4: upper push changes IE from VBlank|STAT to STAT only,
    // so the STAT interrupt is dispatched; IF keeps the VBlank bit.
    {
        IePushBus bus;
        CPU cpu{bus};
        cpu.reset(false);
        bus.ie = 0x03;
        bus.if_ = 0x03;
        cpu.ime = true;
        cpu.pc = 0x0234;
        cpu.sp = 0x0000;
        CHECK_EQ(cpu.step(), 20);
        CHECK_EQ(int(cpu.pc), 0x0048);
        CHECK_EQ(int(bus.ie), 0x02);
        CHECK_EQ(int(bus.if_), 0x01);
        CHECK_EQ(int(bus.acked), 0x02);
        CHECK(!cpu.ime);
        CHECK_EQ(int(cpu.sp), 0xFFFE);
    }

    // ie_push round 3: lower push writes IE at 0xFFFF and clears the serial
    // enable, but it is too late to cancel: the serial vector is entered and
    // the serial IF bit is acknowledged.
    {
        IePushBus bus;
        CPU cpu{bus};
        cpu.reset(false);
        bus.ie = 0x08;
        bus.if_ = 0x08;
        cpu.ime = true;
        cpu.pc = 0x0234;
        cpu.sp = 0x0001;
        CHECK_EQ(cpu.step(), 20);
        CHECK_EQ(int(cpu.pc), 0x0058);
        CHECK_EQ(int(bus.ie), 0x34);   // low PC byte 0x34 written to IE
        CHECK_EQ(int(bus.if_), 0x00);  // serial IF acknowledged
        CHECK_EQ(int(bus.acked), 0x08);
        CHECK(!cpu.ime);
        CHECK_EQ(int(cpu.sp), 0xFFFF);
        CHECK_EQ(int(bus.mem[0x0000]), 0x02);  // upper byte wrote target page
    }
}

// ---------------------------------------------------------------------------
// 8. STOP: timer and LCD freeze on DMG, LCD/APU keep running on CGB
// ---------------------------------------------------------------------------

GB_TEST(round28_cpu_stop_timer_and_lcd) {
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!dmg_rom.empty() && !cgb_rom.empty(), "run `make roms` first");
    if (dmg_rom.empty() || cgb_rom.empty()) return;

    // DMG STOP low-power halt: STOP resets DIV and freezes timer, PPU and APU
    // (samples do not advance, line/dot stay put); joypad wake resumes all.
    {
        GbCpu28 f;
        CHECK(f.load(dmg_rom, {0x10, 0x00, 0x18, 0xFE}));  // STOP 0; JR -2
        GameBoy& gb = f.gb;
        gb.write(0xFF04, 0xAB);  // some DIV value to be reset by STOP
        gb.write(0xFF07, 0x05);  // TAC enable, 16 T-cycles
        power_apu(gb.apu());
        gb.apu().write(0x11, 0x80);
        gb.apu().write(0x12, 0xF0);
        gb.apu().write(0x13, 0x00);
        gb.apu().write(0x14, 0x87);  // tone running
        gb.write(0xFFFF, 0x00);       // no interrupt wake
        gb.ppu().write_reg(0x47, 0xE4);
        gb.ppu().write_reg(0x40, 0x91);  // LCD on
        int guard = 0;
        while (!(gb.ppu().line() == 0 && gb.ppu().mode() == 3 && gb.ppu().dot() >= 100) &&
               guard++ < 5000) {
            gb.tick();
        }
        CHECK_EQ(gb.ppu().mode(), 3);
        CHECK(gb.timer().system_counter() != 0);
        gb.clear_audio_samples();
        CHECK_EQ(gb.step_instruction(), 8);  // STOP opcode + padding
        CHECK(gb.stop_halted());
        CHECK(!gb.stop_switching());
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
        const int line0 = gb.ppu().line();
        const int dot0 = gb.ppu().dot();
        const int apu_timer0 = gb.apu().channel_timer(0);
        const size_t samples0 = gb.audio_samples().size();
        const uint32_t instr0 = gb.instruction_count();
        for (int i = 0; i < 60; ++i) {
            CHECK_EQ(gb.step_instruction(), 4);
            CHECK(gb.stop_halted());
            CHECK_EQ(gb.ppu().line(), line0);
            CHECK_EQ(gb.ppu().dot(), dot0);
            CHECK_EQ(int(gb.timer().system_counter()), 0);
            CHECK_EQ(gb.apu().channel_timer(0), apu_timer0);
            CHECK_EQ(gb.audio_samples().size(), samples0);
            CHECK_EQ(int(gb.cpu().pc), 0xC002);
            CHECK_EQ(gb.instruction_count(), instr0);
        }
        // Fresh joypad edge wakes STOP; then the CPU, timer, PPU and APU run.
        gb.write(0xFF00, 0x00);
        gb.set_buttons(buttons::kA);
        CHECK_EQ(gb.step_instruction(), 4);  // wake-up step
        CHECK(!gb.stop_halted());
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
        const int dot_wake = gb.ppu().line() * 456 + gb.ppu().dot();
        for (int i = 0; i < 80; ++i) gb.step_instruction();
        CHECK(int(gb.timer().system_counter()) > 0);
        CHECK(gb.ppu().line() * 456 + gb.ppu().dot() != dot_wake);
        CHECK(gb.apu().channel_timer(0) != apu_timer0);
        CHECK(gb.audio_samples().size() > samples0);
    }

    // CGB STOP low-power halt: timer stays frozen, but the LCD (and APU)
    // keep running at base-clock speed while the CPU sleeps.
    {
        GbCpu28 f;
        CHECK(f.load(cgb_rom, {0x10, 0x00, 0x18, 0xFE}));
        GameBoy& gb = f.gb;
        CHECK(gb.is_cgb());
        gb.write(0xFF07, 0x05);
        power_apu(gb.apu());
        gb.apu().write(0x11, 0x80);
        gb.apu().write(0x12, 0xF0);
        gb.apu().write(0x13, 0x00);
        gb.apu().write(0x14, 0x87);
        gb.write(0xFFFF, 0x00);
        gb.ppu().write_reg(0x40, 0x91);
        // Ensure normal speed (no pending speed switch) and run to mode 3.
        int guard = 0;
        while (!(gb.ppu().line() == 0 && gb.ppu().mode() == 3 && gb.ppu().dot() >= 100) &&
               guard++ < 5000) {
            gb.tick();
        }
        CHECK_EQ(gb.ppu().mode(), 3);
        CHECK_EQ(gb.step_instruction(), 8);  // STOP opcode + padding
        CHECK(gb.stop_halted());
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        const int line0 = gb.ppu().line();
        const int dot0 = gb.ppu().dot();
        const int apu_timer0 = gb.apu().channel_timer(0);
        gb.clear_audio_samples();
        const size_t samples0 = gb.audio_samples().size();
        for (int i = 0; i < 60; ++i) {
            CHECK_EQ(gb.step_instruction(), 4);
            CHECK(gb.stop_halted());
            CHECK_EQ(int(gb.timer().system_counter()), 0);
        }
        CHECK_EQ(gb.ppu().line(), line0);
        CHECK_EQ(gb.ppu().dot(), dot0 + 240);  // 60 M-cycles x 4 base dots
        CHECK(gb.apu().channel_timer(0) != apu_timer0);
        CHECK(gb.audio_samples().size() > samples0);
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
    }
}

// ---------------------------------------------------------------------------
// 9. Save-state: GB27 v2 tail fields, legacy v1/v5 loads, 300-frame roundtrip
// ---------------------------------------------------------------------------

GB_TEST(round28_save_state_fields_legacy_and_300_frame_roundtrip) {
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!dmg_rom.empty() && !cgb_rom.empty(), "run `make roms` first");
    if (dmg_rom.empty() || cgb_rom.empty()) return;
    std::string error;

    // Build a state with every round-28 field non-default:
    // PPU: line0 LY=LYC=0 -> lyc_match=1; mode-0 STAT edge -> delay=4 pending.
    // APU: CH1 + CH2 triggered from inactive -> start_suppress=1.
    GameBoy gb;
    CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
    gb.ppu().write_reg(0x45, 0x00);  // LYC=0
    gb.ppu().write_reg(0x41, 0x08);  // STAT mode 0 enable while LCD off
    gb.ppu().write_reg(0x40, 0x80);  // LCD on, line 0 mode 2
    gb.ppu().tick(80);
    gb.ppu().tick(172);  // mode 0 entered, 4-dot STAT delay pending
    CHECK(gb.ppu().lyc_match());
    CHECK(gb.ppu().stat_irq_delay_pending());
    CHECK_EQ(gb.ppu().stat_irq_delay_dots(), 4);
    power_apu(gb.apu());
    gb.apu().write(0x11, 0x80);
    gb.apu().write(0x12, 0xF0);
    gb.apu().write(0x14, 0x87);  // CH1 trigger from inactive
    gb.apu().write(0x16, 0x80);
    gb.apu().write(0x17, 0xF0);
    gb.apu().write(0x19, 0x87);  // CH2 trigger from inactive
    CHECK(gb.apu().channel_enabled(0));
    CHECK(gb.apu().channel_enabled(1));

    const std::vector<uint8_t> blob = gb.save_state();
    size_t start = 0;
    uint32_t len = 0, ver = 0;
    char tag[4] = {};
    CHECK(find_extension(blob, start, len, &ver, tag));
    CHECK(std::memcmp(tag, "GB27", 4) == 0);
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
    const size_t payload = start + 12;
    const size_t tail = payload + len - 5 - 12809 - 12 - 98 - 8;  // R31 tail follows the R28-R30 bytes
    CHECK_EQ(int(blob[tail + 0]), 1);  // PPU lyc_match_
    CHECK_EQ(int(blob[tail + 1]), 4);  // PPU stat_irq_delay_
    CHECK_EQ(int(blob[tail + 2]), 1);  // PPU stat_irq_delay_active_
    CHECK_EQ(int(blob[tail + 3]), 1);  // APU ch1 start_suppress
    CHECK_EQ(int(blob[tail + 4]), 1);  // APU ch2 start_suppress
    CHECK_EQ(int(blob[tail + 5]), 0);  // hdma_oam_phase_
    CHECK_EQ(int(blob[tail + 6]), 0);  // APU clock_phase_
    CHECK_EQ(int(blob[tail + 7]), 0);  // STOP wake mask

    GameBoy copy;
    CHECK_MSG(copy.load_rom(dmg_rom, &error), error);
    CHECK_MSG(copy.load_state(blob, &error), error);
    CHECK(copy.save_state() == blob);
    CHECK(copy.ppu().lyc_match());
    CHECK(copy.ppu().stat_irq_delay_pending());
    CHECK_EQ(copy.ppu().stat_irq_delay_dots(), 4);
    CHECK(copy.apu().channel_enabled(0));
    CHECK(copy.apu().channel_enabled(1));
    {
        auto t = apu_r28_bytes(copy.apu());
        CHECK_EQ(int(t[0]), 1);
        CHECK_EQ(int(t[1]), 1);
    }

    // Non-default HDMA/OAM phase (tail byte 5): CGB double speed, OAM DMA
    // running for one M-cycle = 2 base dots -> phase 2. The field must be
    // serialized and restored, and a legacy load resets it to 0.
    {
        GameBoy fast;
        CHECK_MSG(fast.load_rom(cgb_rom, &error), error);
        fast.write(0xFF4D, 0x01);
        fast.cpu_stop();
        CHECK(fast.stop_waiting());
        CHECK(fast.double_speed());
        int guard = 0;
        while (fast.stop_waiting() && guard++ < 40000) fast.step_instruction();
        CHECK(!fast.stop_waiting());
        fast.write(0xFF46, 0x80);  // OAM DMA from VRAM, setup delay 1
        fast.tick();               // setup cycle ends, phase still 0
        fast.tick();               // first active cycle: 2 base dots -> phase 2
        const std::vector<uint8_t> fast_state = fast.save_state();
        CHECK(find_extension(fast_state, start, len, &ver, tag));
        CHECK_EQ(ver, 12u);
        // Bytes 5 and 6 of the 8-byte round-28/29/30 tail are hdma_oam_phase_
        // and the APU clock phase (byte 7 is the STOP wake mask).
        const size_t fast_tail = start + 12 + len - 5 - 12809 - 12 - 98 - 8;
        CHECK_EQ(int(fast_state[fast_tail + 5]), 2);
        CHECK_EQ(int(fast_state[fast_tail + 7]), 0);
        GameBoy fast_copy;
        CHECK_MSG(fast_copy.load_rom(cgb_rom, &error), error);
        CHECK_MSG(fast_copy.load_state(fast_state, &error), error);
        CHECK(fast_copy.double_speed());
        CHECK(fast_copy.save_state() == fast_state);
        GameBoy fast_legacy;
        CHECK_MSG(fast_legacy.load_rom(cgb_rom, &error), error);
        CHECK_MSG(fast_legacy.load_state(fast_state, &error), error);
        CHECK_MSG(fast_legacy.load_state(to_gb27_v1(fast_state), &error), error);
        const std::vector<uint8_t> fast_v1 = fast_legacy.save_state();
        CHECK(find_extension(fast_v1, start, len, &ver, tag));
        CHECK_EQ(ver, 12u);
        const size_t fast_tail1 = start + 12 + len - 5 - 12809 - 12 - 98 - 8;
        CHECK_EQ(int(fast_v1[fast_tail1 + 5]), 0);
        CHECK_EQ(int(fast_v1[fast_tail1 + 6]), 0);
        CHECK_EQ(int(fast_v1[fast_tail1 + 7]), 0);
    }

    // GB27 v1 (no round-28 tail): loads, resets the new fields, does not leak
    // the previous machine's pending STAT delay or start suppression.
    const std::vector<uint8_t> v1 = to_gb27_v1(blob);
    CHECK(!v1.empty());
    {
        size_t s1 = 0;
        uint32_t l1 = 0, vv = 0;
        char t1[4] = {};
        CHECK(find_extension(v1, s1, l1, &vv, t1));
        CHECK(std::memcmp(t1, "GB27", 4) == 0);
        CHECK_EQ(vv, 1u);
        CHECK_EQ(l1, 8352u + 5855u);
    }
    GameBoy legacy_v1;
    CHECK_MSG(legacy_v1.load_rom(dmg_rom, &error), error);
    CHECK_MSG(legacy_v1.load_state(blob, &error), error);  // dirty R28 fields
    CHECK(legacy_v1.ppu().stat_irq_delay_pending());
    CHECK_MSG(legacy_v1.load_state(v1, &error), error);
    CHECK(legacy_v1.ppu().lyc_match());  // recomputed from loaded LY=LYC=0
    CHECK(!legacy_v1.ppu().stat_irq_delay_pending());
    CHECK_EQ(legacy_v1.ppu().stat_irq_delay_dots(), 0);
    {
        auto t = apu_r28_bytes(legacy_v1.apu());
        CHECK_EQ(int(t[0]), 0);
        CHECK_EQ(int(t[1]), 0);
    }
    const std::vector<uint8_t> v1_resaved = legacy_v1.save_state();
    CHECK(find_extension(v1_resaved, start, len, &ver, tag));
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
    const size_t tail1 = start + 12 + len - 5 - 12809 - 12 - 98 - 8;
    CHECK_EQ(int(v1_resaved[tail1 + 0]), 1);  // lyc_match recomputed
    CHECK_EQ(int(v1_resaved[tail1 + 1]), 0);
    CHECK_EQ(int(v1_resaved[tail1 + 2]), 0);
    CHECK_EQ(int(v1_resaved[tail1 + 3]), 0);
    CHECK_EQ(int(v1_resaved[tail1 + 4]), 0);
    CHECK_EQ(int(v1_resaved[tail1 + 5]), 0);
    CHECK_EQ(int(v1_resaved[tail1 + 6]), 0);
    CHECK_EQ(int(v1_resaved[tail1 + 7]), 0);

    // GB27 v2 (round-28 tail but no round-29 APU phase byte): loads and resets
    // only the phase byte, while the round-28 fields are restored.
    const std::vector<uint8_t> v2 = to_gb27_v2(blob);
    CHECK(!v2.empty());
    {
        size_t s2 = 0;
        uint32_t l2 = 0, vv = 0;
        char t2[4] = {};
        CHECK(find_extension(v2, s2, l2, &vv, t2));
        CHECK(std::memcmp(t2, "GB27", 4) == 0);
        CHECK_EQ(vv, 2u);
        CHECK_EQ(l2, 8352u + 5855u + 6u);
    }
    GameBoy legacy_v2;
    CHECK_MSG(legacy_v2.load_rom(dmg_rom, &error), error);
    CHECK_MSG(legacy_v2.load_state(blob, &error), error);  // dirty R28/R29 fields
    legacy_v2.apu().tick(2);  // phase bit -> 1 without a machine M-cycle
    CHECK(legacy_v2.apu().pulse_phase_bit());
    CHECK_MSG(legacy_v2.load_state(v2, &error), error);
    CHECK(legacy_v2.ppu().lyc_match());
    CHECK(legacy_v2.ppu().stat_irq_delay_pending());  // v2 still carries the R28 fields
    {
        auto t = apu_r28_bytes(legacy_v2.apu());
        CHECK_EQ(int(t[0]), 1);
        CHECK_EQ(int(t[1]), 1);
    }
    CHECK(!legacy_v2.apu().pulse_phase_bit());
    CHECK_EQ(int(legacy_v2.apu().clock_phase()), 0);

    // Old v5 states still load: the committed round-12 v5 fixture and a
    // pre-extension v5 blob stripped from the current state.
    const std::vector<uint8_t> fixture = read_file("tests/fixtures/round12_v5_state.bin");
    CHECK_MSG(!fixture.empty(), "round12_v5_state.bin fixture missing");
    if (!fixture.empty()) {
        GameBoy old5;
        CHECK_MSG(old5.load_rom(dmg_rom, &error), error);
        CHECK_MSG(old5.load_state(fixture, &error), error);
        CHECK_EQ(int(old5.read(0xC123)), 0xA5);
        CHECK_EQ(old5.ppu().line(), 1);
        CHECK_EQ(old5.ppu().dot(), 344);
        CHECK(!old5.ppu().stat_irq_delay_pending());
        CHECK_EQ(old5.ppu().stat_irq_delay_dots(), 0);
        auto t = apu_r28_bytes(old5.apu());
        CHECK_EQ(int(t[0]), 0);
        CHECK_EQ(int(t[1]), 0);
    }
    const std::vector<uint8_t> v5 = strip_extension(blob);
    CHECK(!v5.empty());
    if (!v5.empty()) {
        GameBoy old5;
        CHECK_MSG(old5.load_rom(dmg_rom, &error), error);
        CHECK_MSG(old5.load_state(blob, &error), error);  // dirty R28 fields
        CHECK_MSG(old5.load_state(v5, &error), error);
        CHECK(!old5.ppu().stat_irq_delay_pending());
        CHECK_EQ(old5.ppu().stat_irq_delay_dots(), 0);
        auto t = apu_r28_bytes(old5.apu());
        CHECK_EQ(int(t[0]), 0);
        CHECK_EQ(int(t[1]), 0);
    }

    // 300-frame exact round-trip on DMG and CGB: snapshot mid-frame, restore
    // into a second machine, run both 300 frames and compare complete state
    // (which includes the new timing fields, PPU/APU pipeline and framebuffer).
    for (const std::vector<uint8_t>* rom : {&dmg_rom, &cgb_rom}) {
        GameBoy a;
        CHECK_MSG(a.load_rom(*rom, &error), error);
        for (int i = 0; i < 12; ++i) a.run_frame();
        for (int i = 0; i < 700; ++i) a.tick();  // mid-frame, mid-audio/PPU
        const std::vector<uint8_t> snap = a.save_state();
        GameBoy b;
        CHECK_MSG(b.load_rom(*rom, &error), error);
        CHECK_MSG(b.load_state(snap, &error), error);
        CHECK(b.save_state() == snap);
        for (int i = 0; i < 300; ++i) {
            a.run_frame();
            b.run_frame();
        }
        CHECK(a.save_state() == b.save_state());
        CHECK(std::memcmp(a.framebuffer(), b.framebuffer(), 160 * 144 * sizeof(uint32_t)) == 0);
    }
}
