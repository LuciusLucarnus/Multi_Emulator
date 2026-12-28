// Round 31: LCD first-line timing, extra-OAM revisions, CGB speed-switch
// pause with timer/serial, link port in double speed, GB27 v5/v6 save-state.
//
// Sources checked: Mooneye lcdon_timing-GS, SameBoy ppu.c/memory.c, Iceboy
// DMG-CPU-B netlist notes, Pan Docs (STAT, extra OAM, KEY1/STOP, link),
// TCAGBD timer measurements and the DMG-CPU-B specification.
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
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

std::string serial_string(const GameBoy& gb) {
    return std::string(gb.serial_log().begin(), gb.serial_log().end());
}

bool run_until_serial(GameBoy& gb, const std::string& marker, int max_frames = 120) {
    for (int i = 0; i < max_frames; ++i) {
        if (serial_string(gb).find(marker) != std::string::npos) return true;
        gb.run_frame();
    }
    return serial_string(gb).find(marker) != std::string::npos;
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

// Rewrites a current GB27 state as v5/v4/v3/v2/v1 by dropping the corresponding
// trailing bytes, with a new length and checksum.
std::vector<uint8_t> to_gb27_version(const std::vector<uint8_t>& blob, uint32_t target) {
    size_t start = 0;
    uint32_t len = 0, ver = 0;
    char tag[4] = {};
    if (!find_extension(blob, start, len, &ver, tag) ||
        std::memcmp(tag, "GB27", 4) != 0) {
        return {};
    }
    if (target < 1 || target > ver) return {};
    uint32_t drop = 0;
    if (ver >= 12 && target <= 11) drop += 5;     // round-50 MBC6 toggle + camera frame
    if (ver >= 11 && target <= 10) drop += 12809;  // round-48 SGB state block
    if (ver >= 10 && target <= 9) drop += 8;  // round-45 tick_count_ field
    if (ver >= 9 && target <= 8) drop += 1;   // round-43 OAM DMA restart flag byte
    if (ver >= 8 && target <= 7) drop += 1;   // round-36 CGB STOP lock byte
    if (ver >= 7 && target <= 6) drop += 2;   // round-35 OPRI priority latch + KEY0
    if (ver >= 6 && target <= 5) drop += 1;   // round-33 Timer cycle-B byte
    if (ver >= 5 && target <= 4) drop += 97;  // CGB revision + extra-OAM RAM
    if (ver >= 4 && target <= 3) drop += 1;   // STOP wake mask
    if (ver >= 3 && target <= 2) drop += 1;   // APU clock phase
    if (ver >= 2 && target <= 1) drop += 6;   // round-28 timing tail
    if (drop > len) return {};
    const uint32_t new_len = len - drop;
    std::vector<uint8_t> out = blob;
    const size_t payload = start + 12;
    out.erase(out.begin() + std::ptrdiff_t(payload + new_len),
              out.begin() + std::ptrdiff_t(payload + len));
    out[start + 4] = uint8_t(target & 0xFF);
    for (int i = 5; i < 8; ++i) out[start + size_t(i)] = 0;
    for (int i = 8; i < 12; ++i) {
        out[start + size_t(i)] = uint8_t((new_len >> ((i - 8) * 8)) & 0xFF);
    }
    reseal(out);
    return out;
}

std::vector<uint8_t> make_gb_extension_state(const std::vector<uint8_t>& blob, const char* tag,
                                             uint32_t keep) {
    size_t start = 0;
    uint32_t len = 0;
    char old_tag[4] = {};
    if (!find_extension(blob, start, len, nullptr, old_tag) ||
        std::memcmp(old_tag, "GB27", 4) != 0 || len < keep) {
        return {};
    }
    const size_t end = blob.size() - 12;
    const size_t payload = start + 12;
    std::vector<uint8_t> out;
    out.insert(out.end(), blob.begin(), blob.begin() + std::ptrdiff_t(start));
    out.insert(out.end(), tag, tag + 4);
    out.push_back(1);
    for (int i = 0; i < 3; ++i) out.push_back(0);
    for (int i = 0; i < 4; ++i) out.push_back(uint8_t((keep >> (i * 8)) & 0xFF));
    out.insert(out.end(), blob.begin() + std::ptrdiff_t(payload),
               blob.begin() + std::ptrdiff_t(payload + keep));
    out.insert(out.end(), blob.begin() + std::ptrdiff_t(end),
               blob.begin() + std::ptrdiff_t(blob.size() - 4));
    for (int i = 0; i < 4; ++i) out.push_back(0);
    reseal(out);
    return out;
}

// Drops the extension block, producing a pre-GB22 v5 state.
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

uint8_t fold_extra_oam(int revision, uint16_t addr) {
    uint8_t a = uint8_t(addr);
    if (revision == 2) return uint8_t((a & 0xF0) | (a >> 4));
    if (revision == 1) {
        if (a >= 0xC0) a = uint8_t(a | 0xF0);
        return a;
    }
    return uint8_t(a & ~0x18);
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. LCD first line after LCD on (DMG 454 dots, hidden scan)
// ---------------------------------------------------------------------------

GB_TEST(round31_lcd_first_line_model_and_rom) {
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!dmg_rom.empty() && !cgb_rom.empty(), "run `make roms` first");
    if (dmg_rom.empty() || cgb_rom.empty()) return;
    std::string error;

    // DMG: line 0 after LCD on has 454 dots and a hidden OAM scan: STAT reads
    // mode 0, no mode-2 IRQ, OAM/VRAM stay open to dot 80; mode 3 from dot 80
    // blocks both, mode 0 at dot 252 opens both again with LY=0.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        CHECK(!gb.hardware_cgb());
        gb.write(0xFF40, 0x00);
        gb.write(0xFF41, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        gb.write(0x8000, 0x5A);
        gb.write(0xFE00, 0x3C);
        gb.write(0xFF41, 0x20);  // STAT mode-2 source enabled
        gb.write(0xFF40, 0x91);  // LCD on
        CHECK_EQ(gb.ppu().line(), 0);
        CHECK_EQ(gb.ppu().dot(), 0);
        CHECK(gb.ppu().first_line_scan());
        CHECK_EQ(int(gb.read(0xFF41) & 0x03), 0);  // STAT reports mode 0
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);
        CHECK_EQ(int(gb.read(0xFE00)), 0x3C);
        gb.write(0xFE01, 0x77);  // OAM write lands during hidden scan
        CHECK_EQ(int(gb.read(0xFE01)), 0x77);
        gb.write(0xFF0F, 0x00);
        for (int i = 0; i < 19; ++i) gb.tick();  // dot 76
        CHECK_EQ(gb.ppu().dot(), 76);
        CHECK(gb.ppu().first_line_scan());
        CHECK_EQ(int(gb.read(0xFF41) & 0x03), 0);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x02), 0);
        gb.tick();  // dot 80: mode 3 starts, still line 0
        CHECK_EQ(gb.ppu().dot(), 80);
        CHECK_EQ(int(gb.ppu().mode()), 3);
        CHECK_EQ(int(gb.read(0xFF41) & 0x03), 3);
        CHECK_EQ(int(gb.read(0x8000)), 0xFF);
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);
        gb.write(0x8001, 0x11);  // dropped in mode 3
        gb.write(0xFE02, 0x22);
        for (int i = 0; i < 43; ++i) gb.tick();  // dot 252: mode 0
        CHECK_EQ(gb.ppu().dot(), 252);
        CHECK_EQ(int(gb.ppu().mode()), 0);
        CHECK_EQ(gb.ppu().line(), 0);
        CHECK_EQ(int(gb.read(0xFF41) & 0x03), 0);
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);
        CHECK_EQ(int(gb.read(0x8001)), 0x00);  // mode-3 write dropped
        CHECK_EQ(int(gb.ppu().read_oam(2)), 0x00);  // mode-3 OAM write dropped
        CHECK_EQ(int(gb.read(0xFE00)), 0x3C);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x02), 0);
        // We are at dot 252; 51 more GameBoy ticks = 204 dots. With a
        // 454-dot first line this is line 1 dot 2 in visible mode 2 (a
        // 456-dot line would be line 1 dot 0).
        for (int i = 0; i < 51; ++i) gb.tick();
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(gb.ppu().dot(), 2);
        CHECK(!gb.ppu().first_line_scan());
        CHECK_EQ(int(gb.ppu().mode()), 2);
        CHECK_EQ(int(gb.read(0xFF41) & 0x03), 2);
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);  // OAM blocked in visible mode 2
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);  // VRAM open in mode 2
        // The mode-2 STAT line fires on line 1 after the 4-dot edge delay.
        CHECK_EQ(int(gb.read(0xFF0F) & 0x02), 0);
        gb.tick();  // line 1 dot 6: delayed mode-2 IRQ
        CHECK_EQ(int(gb.read(0xFF0F) & 0x02), 0x02);
    }

    // CGB: first line stays 456 dots; the hidden scan applies to all hardware
    // classes, so STAT reads mode 0 and OAM/VRAM stay open until dot 80.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        CHECK(gb.hardware_cgb());
        gb.write(0xFF40, 0x00);
        gb.write(0xFF41, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        gb.write(0x8000, 0x5A);
        gb.write(0xFE00, 0x3C);
        gb.write(0xFF41, 0x20);
        gb.write(0xFF40, 0x91);
        CHECK(gb.ppu().first_line_scan());
        CHECK_EQ(int(gb.read(0xFF41) & 0x03), 0);
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);
        CHECK_EQ(int(gb.read(0xFE00)), 0x3C);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xAA);  // extra OAM open in hidden scan
        CHECK_EQ(int(gb.read(0xFF0F) & 0x02), 0);
        for (int i = 0; i < 114; ++i) gb.tick();  // 456 dots: line 1 dot 0
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(gb.ppu().dot(), 0);
        CHECK(!gb.ppu().first_line_scan());
        CHECK_EQ(int(gb.ppu().mode()), 2);
        CHECK_EQ(int(gb.read(0xFF41) & 0x03), 2);
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xFF);
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);
    }

    // DMG ROM: checks hidden scan, mode 3, mode 0 and line 1.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/lcd_first_line_round31_test.gb");
        CHECK_MSG(!rom.empty(), "run `make roms` first (lcd_first_line_round31_test.gb missing)");
        if (rom.empty()) return;
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        CHECK(!gb.hardware_cgb());
        CHECK(run_until_serial(gb, "LCD31OK", 60));
        CHECK_MSG(serial_string(gb).find("LCD31NO") == std::string::npos, serial_string(gb));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    }
}

// ---------------------------------------------------------------------------
// 2. Sub-dot bus model and multi-pattern test ROM
// ---------------------------------------------------------------------------

GB_TEST(round31_subdot_bus_patterns_rom_and_model) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty()) return;
    std::string error;

    // Direct model check on steady line 1: mode 2 keeps VRAM open but blocks
    // OAM and extra OAM (and OAM writes); mode 3 blocks VRAM, OAM and extra
    // OAM writes; mode 0 opens everything again.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0x8000, 0x5A);
        gb.write(0xFE00, 0x3C);
        gb.write(0xFF41, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        gb.write(0xFF40, 0x91);
        for (int i = 0; i < 114; ++i) gb.tick();  // 456 dots: line 1 dot 0
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(gb.ppu().dot(), 0);
        CHECK(!gb.ppu().first_line_scan());
        CHECK_EQ(int(gb.ppu().mode()), 2);
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);  // VRAM open
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);  // OAM blocked
        CHECK_EQ(int(gb.read(0xFEA0)), 0xFF);  // extra OAM blocked
        gb.write(0x8001, 0x77);  // VRAM write lands
        gb.write(0xFE01, 0x88);  // OAM write ignored
        gb.write(0xFEA0, 0x99);  // extra OAM write ignored
        for (int i = 0; i < 20; ++i) gb.tick();  // line 1 dot 80: mode 3
        CHECK_EQ(gb.ppu().dot(), 80);
        CHECK_EQ(int(gb.ppu().mode()), 3);
        CHECK_EQ(int(gb.read(0x8000)), 0xFF);
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xFF);
        gb.write(0x8001, 0x22);  // dropped in mode 3
        gb.write(0xFE01, 0x44);
        for (int i = 0; i < 43; ++i) gb.tick();  // line 1 dot 252: mode 0
        CHECK_EQ(gb.ppu().dot(), 252);
        CHECK_EQ(int(gb.ppu().mode()), 0);
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);
        CHECK_EQ(int(gb.read(0x8001)), 0x77);
        CHECK_EQ(int(gb.ppu().read_oam(1)), 0x00);  // mode-2/3 OAM write ignored
        CHECK_EQ(int(gb.read(0xFE00)), 0x3C);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xAA);
        gb.write(0x8001, 0x88);
        gb.write(0xFE01, 0x66);
        CHECK_EQ(int(gb.read(0x8001)), 0x88);
        CHECK_EQ(int(gb.ppu().read_oam(1)), 0x66);
    }

    // Double speed (2 dots per M-cycle): hidden scan boundary dot 78/80 and
    // mode 0 at dot 252 are stepped in 2-dot increments.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF41, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        enter_double_speed(gb);
        CHECK(gb.double_speed());
        gb.write(0x8000, 0x5A);
        gb.write(0xFE00, 0x3C);
        gb.write(0xFF40, 0x91);
        for (int i = 0; i < 39; ++i) gb.tick();  // 78 dots
        CHECK_EQ(gb.ppu().dot(), 78);
        CHECK(gb.ppu().first_line_scan());
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);
        CHECK_EQ(int(gb.read(0xFE00)), 0x3C);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xAA);
        gb.tick();  // 80 dots
        CHECK_EQ(gb.ppu().dot(), 80);
        CHECK_EQ(int(gb.ppu().mode()), 3);
        CHECK_EQ(int(gb.read(0x8000)), 0xFF);
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xFF);
        for (int i = 0; i < 86; ++i) gb.tick();  // 172 dots: dot 252
        CHECK_EQ(gb.ppu().dot(), 252);
        CHECK_EQ(int(gb.ppu().mode()), 0);
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);
        CHECK_EQ(int(gb.read(0xFE00)), 0x3C);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xAA);
    }

    // Test ROM: 216 trials in normal and double speed, each storing VRAM
    // read, OAM read, extra-OAM read, VRAM writeback and OAM writeback.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/subdot_bus_round31_test.gb");
        CHECK_MSG(!rom.empty(), "run `make roms` first (subdot_bus_round31_test.gb missing)");
        if (rom.empty()) return;
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        CHECK(gb.hardware_cgb());
        CHECK(run_until_serial(gb, "SDOT31OK", 90));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);

        auto qcost = [](int q) { return q == 0 ? 5 : 4 * q + 3; };
        auto rcost = [](int r) { return r == 0 ? 5 : 5 * r + 3; };
        auto open = [](int dot) { return dot < 80 || dot >= 252; };
        std::vector<uint8_t> expected;
        for (int pass = 0; pass < 2; ++pass) {
            const bool dbl = pass == 1;
            const int max_q = dbl ? 40 : 12;
            const int scale = dbl ? 2 : 4;
            for (int q = 0; q <= max_q; ++q) {
                for (int r = 0; r < 4; ++r) {
                    const int d = (dbl ? 2 : 4) + scale * (qcost(q) + rcost(r) + 3);
                    const int wdot = d + 8 * scale;
                    const int odot = d + 12 * scale;
                    const int owdot = d + 20 * scale;
                    const int edot = d + 24 * scale;
                    expected.push_back(open(d) ? 0x5A : 0xFF);          // VRAM read
                    expected.push_back(open(odot) ? 0x3C : 0xFF);       // OAM read
                    expected.push_back(open(edot) ? 0xAA : 0xFF);       // extra-OAM read
                    expected.push_back(open(wdot) ? 0x91 : 0xEE);       // VRAM writeback
                    expected.push_back(open(owdot) ? 0x99 : 0x77);      // OAM writeback
                }
            }
        }
        CHECK_EQ(expected.size(), size_t(1080));
        int open_count = 0, blocked_count = 0;
        int landed_count = 0, dropped_count = 0;
        for (size_t i = 0; i < expected.size(); ++i) {
            CHECK_EQ(int(gb.read(uint16_t(0xC100 + i))), int(expected[i]));
            if (expected[i] == 0x5A || expected[i] == 0x3C || expected[i] == 0xAA) ++open_count;
            if (expected[i] == 0xFF) ++blocked_count;
            if (expected[i] == 0x91 || expected[i] == 0x99) ++landed_count;
            if (expected[i] == 0xEE || expected[i] == 0x77) ++dropped_count;
        }
        CHECK(open_count > 0 && blocked_count > 0);
        CHECK(landed_count > 0 && dropped_count > 0);
        // Steady double-speed checks: line 1 mode-2 reads and line 2 mode-2 writes.
        CHECK_EQ(int(gb.read(0xC600)), 0x5A);  // VRAM read open in mode 2
        CHECK_EQ(int(gb.read(0xC601)), 0xFF);  // OAM read blocked
        CHECK_EQ(int(gb.read(0xC602)), 0xFF);  // extra OAM read blocked
        CHECK_EQ(int(gb.read(0xC603)), 0x91);  // VRAM write landed
        CHECK_EQ(int(gb.read(0xC604)), 0x77);  // OAM write ignored
    }
}

// ---------------------------------------------------------------------------
// 3. Extra OAM revisions and test ROMs
// ---------------------------------------------------------------------------

GB_TEST(round31_extra_oam_revisions_and_roms) {
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!dmg_rom.empty() && !cgb_rom.empty(), "run `make roms` first");
    if (dmg_rom.empty() || cgb_rom.empty()) return;
    std::string error;

    // DMG: reads 0 and ignores writes; modes 2/3 still block ($FF); the
    // hidden first-line scan is open like mode 0.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        gb.write(0xFF40, 0x00);
        CHECK_EQ(int(gb.read(0xFEA0)), 0x00);
        CHECK_EQ(int(gb.read(0xFEFF)), 0x00);
        gb.write(0xFEA0, 0x12);
        gb.write(0xFEFF, 0x34);
        CHECK_EQ(int(gb.read(0xFEA0)), 0x00);
        gb.write(0xFF40, 0x91);
        CHECK_EQ(int(gb.read(0xFEA0)), 0x00);  // hidden scan open
        for (int i = 0; i < 114; ++i) gb.tick();  // line 1 dot 2, mode 2
        CHECK_EQ(gb.ppu().line(), 1);
        CHECK_EQ(gb.ppu().dot(), 2);
        CHECK_EQ(int(gb.ppu().mode()), 2);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xFF);
        for (int i = 0; i < 20; ++i) gb.tick();  // line 1 dot 82, mode 3
        CHECK_EQ(int(gb.ppu().mode()), 3);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xFF);
        for (int i = 0; i < 43; ++i) gb.tick();  // line 1 dot 254, mode 0
        CHECK_EQ(int(gb.ppu().mode()), 0);
        CHECK_EQ(int(gb.read(0xFEA0)), 0x00);
        gb.write(0xFEA0, 0x55);
        CHECK_EQ(int(gb.read(0xFEA0)), 0x00);
    }

    // CGB revisions 0/A/B/C, D and E/AGB/GBP: storage mapping, write
    // behaviour, first-line open, mode 2/3 blocking and mode 0 restore.
    for (int rev = 0; rev <= 2; ++rev) {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        CHECK(gb.hardware_cgb());
        CHECK_MSG(gb.set_cgb_revision(rev, &error), error);
        CHECK_EQ(gb.cgb_revision(), rev);
        gb.write(0xFF40, 0x00);

        // Write a distinct value through every extra-OAM address in order;
        // compute the expected final state under the revision's alias fold.
        uint8_t storage[96] = {};
        for (int i = 0; i < 96; ++i) {
            const uint16_t addr = uint16_t(0xFEA0 + i);
            const uint8_t val = uint8_t((i * 7 + 0x13) & 0xFF);
            gb.write(addr, val);
            if (rev != 2) {
                const uint8_t canon = fold_extra_oam(rev, addr);
                storage[canon - 0xA0] = val;
            }
        }
        for (int i = 0; i < 96; ++i) {
            const uint16_t addr = uint16_t(0xFEA0 + i);
            const uint8_t canon = fold_extra_oam(rev, addr);
            const uint8_t exp = (rev == 2) ? canon : storage[canon - 0xA0];
            CHECK_EQ(int(gb.read(addr)), int(exp));
        }
        if (rev == 0) {
            // 24 stored bytes: A0-A7, C0-C7, E0-E7; bits 3/4 ignored.
            CHECK_EQ(int(gb.read(0xFEA0)), int(gb.read(0xFEA8)));
            CHECK_EQ(int(gb.read(0xFEA0)), int(gb.read(0xFEB0)));
            CHECK_EQ(int(gb.read(0xFEA0)), int(gb.read(0xFEB8)));
            CHECK_EQ(int(gb.read(0xFEC0)), int(gb.read(0xFED8)));
            CHECK(gb.read(0xFEC0) != gb.read(0xFEE0));
            CHECK(gb.read(0xFEA0) != gb.read(0xFEC0));
            gb.write(0xFEB8, 0xC1);
            CHECK_EQ(int(gb.read(0xFEA0)), 0xC1);
            gb.write(0xFEA4, 0xC2);
            CHECK_EQ(int(gb.read(0xFEA4)), 0xC2);
            CHECK_EQ(int(gb.read(0xFEA0)), 0xC1);  // 8 bytes per group
        } else if (rev == 1) {
            // 48 bytes: A0-BF distinct, C0-FF mirrors F0-FF.
            gb.write(0xFEA0, 0x11);
            gb.write(0xFEA8, 0x22);
            CHECK_EQ(int(gb.read(0xFEA0)), 0x11);  // distinct unlike rev 0
            CHECK_EQ(int(gb.read(0xFEA8)), 0x22);
            gb.write(0xFEC0, 0x33);
            CHECK_EQ(int(gb.read(0xFEF0)), 0x33);
            gb.write(0xFEC5, 0x44);
            CHECK_EQ(int(gb.read(0xFEF5)), 0x44);
            gb.write(0xFEF5, 0x55);
            CHECK_EQ(int(gb.read(0xFEC5)), 0x55);
            CHECK_EQ(int(gb.read(0xFED5)), 0x55);
            CHECK_EQ(int(gb.read(0xFEFF)), int(gb.read(0xFEFF)));
        } else {
            // E/AGB/GBP: writes never change the pattern.
            const uint8_t before0 = gb.read(0xFEA0);
            const uint8_t beforef = gb.read(0xFEFF);
            gb.write(0xFEA0, 0x00);
            gb.write(0xFEF0, 0x00);
            CHECK_EQ(int(gb.read(0xFEA0)), int(before0));
            CHECK_EQ(int(gb.read(0xFEFF)), int(beforef));
            CHECK_EQ(int(gb.read(0xFEA0)), 0xAA);
            CHECK_EQ(int(gb.read(0xFEB8)), 0xBB);
            CHECK_EQ(int(gb.read(0xFEC5)), 0xCC);
            CHECK_EQ(int(gb.read(0xFEFF)), 0xFF);
        }

        // Save one expected value for the LCD-on blocking checks. Revisions
        // with storage accept writes during the hidden first-line scan;
        // revision E ignores them everywhere.
        const uint8_t open_val = gb.read(0xFEA7);
        const uint8_t scan_val = uint8_t(open_val ^ 0xFF);
        const uint8_t after_val = (rev == 2) ? open_val : scan_val;
        gb.write(0xFF41, 0x00);
        gb.write(0xFF40, 0x91);  // LCD on, line 0 hidden scan
        CHECK_EQ(int(gb.read(0xFEA7)), int(open_val));
        gb.write(0xFEA7, scan_val);  // hidden scan: open
        CHECK_EQ(int(gb.read(0xFEA7)), int(after_val));
        for (int i = 0; i < 114; ++i) gb.tick();  // line 1 dot 0 mode 2
        CHECK_EQ(int(gb.ppu().mode()), 2);
        CHECK_EQ(int(gb.read(0xFEA7)), 0xFF);
        gb.write(0xFEA7, 0x5A);  // ignored in mode 2
        for (int i = 0; i < 20; ++i) gb.tick();  // dot 80 mode 3
        CHECK_EQ(int(gb.ppu().mode()), 3);
        CHECK_EQ(int(gb.read(0xFEA7)), 0xFF);
        gb.write(0xFEA7, 0x5B);  // ignored in mode 3
        for (int i = 0; i < 43; ++i) gb.tick();  // dot 252 mode 0
        CHECK_EQ(int(gb.ppu().mode()), 0);
        CHECK_EQ(int(gb.read(0xFEA7)), int(after_val));
    }

    // CGB in DMG compatibility mode (DMG cartridge on CGB): extra OAM behaves
    // like CGB-E (folded pattern, writes ignored).
    {
        GameBoy gb;
        CHECK_MSG(gb.set_hardware_mode(2, &error), error);
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        CHECK(gb.hardware_cgb());
        CHECK(gb.dmg_compat());
        gb.write(0xFF40, 0x00);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xAA);
        CHECK_EQ(int(gb.read(0xFEB8)), 0xBB);
        CHECK_EQ(int(gb.read(0xFEFF)), 0xFF);
        gb.write(0xFEA0, 0x12);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xAA);
    }

    // ROMs: CGB-E pattern over all 96 addresses, DMG reads 0/ignores writes.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/extra_oam_cgb_round31_test.gb");
        CHECK_MSG(!rom.empty(), "run `make roms` first (extra_oam_cgb_round31_test.gb missing)");
        if (!rom.empty()) {
            GameBoy gb;
            CHECK_MSG(gb.load_rom(rom, &error), error);
            CHECK(gb.hardware_cgb());
            CHECK(run_until_serial(gb, "XOA31OK", 30));
            CHECK_MSG(serial_string(gb).find("XOA31NO") == std::string::npos, serial_string(gb));
            CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        }
    }
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/extra_oam_dmg_round31_test.gb");
        CHECK_MSG(!rom.empty(), "run `make roms` first (extra_oam_dmg_round31_test.gb missing)");
        if (!rom.empty()) {
            GameBoy gb;
            CHECK_MSG(gb.load_rom(rom, &error), error);
            CHECK(!gb.hardware_cgb());
            CHECK(run_until_serial(gb, "XOD31OK", 30));
            CHECK_MSG(serial_string(gb).find("XOD31NO") == std::string::npos, serial_string(gb));
            CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        }
    }
}

// ---------------------------------------------------------------------------
// 4. CGB speed-switch pause: timer and serial keep running
// ---------------------------------------------------------------------------

GB_TEST(round31_speed_switch_pause_timer_serial_and_rom) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty()) return;
    std::string error;

    // Normal -> double speed: during the 32770 M-cycle STOP wait the timer
    // runs from DIV=0/TIMA=0x40 with TAC=0x04 (one increment per 1024 T) to
    // TIMA=0xC0 (128 increments), and the fast-clock serial byte finishes
    // (SC.7 clears, SB=0xFF without a partner, IF serial set).
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF41, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        gb.write(0xFF04, 0x00);
        gb.write(0xFF05, 0x40);
        gb.write(0xFF06, 0x00);
        gb.write(0xFF07, 0x04);
        gb.write(0xFF01, 0x55);
        gb.write(0xFF02, 0x83);
        gb.clear_serial_log();
        gb.write(0xFF4D, 0x01);
        gb.cpu_stop();
        CHECK(gb.stop_waiting());
        CHECK(gb.double_speed());
        int wait_ticks = 0;
        while (gb.stop_waiting() && wait_ticks < 40000) {
            gb.step_instruction();
            ++wait_ticks;
        }
        CHECK_EQ(wait_ticks, 32770);
        CHECK(!gb.stop_waiting());
        CHECK(gb.double_speed());
        CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);  // double bit set, prepare clear
        CHECK_EQ(int(gb.read(0xFF02) & 0x80), 0);     // serial completed
        CHECK_EQ(int(gb.read(0xFF01)), 0xFF);         // no partner
        CHECK_EQ(int(gb.read(0xFF0F) & 0x08), 0x08);  // serial IF set
        CHECK_EQ(int(gb.read(0xFF05)), 0xC0);         // TIMA 0x40 + 128
        CHECK(gb.serial_log().size() == 1 && gb.serial_log()[0] == 0x55);
    }

    // Double -> normal speed: the same rules hold while in double speed.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        enter_double_speed(gb);
        CHECK(gb.double_speed());
        gb.write(0xFF04, 0x00);
        gb.write(0xFF05, 0x40);
        gb.write(0xFF06, 0x00);
        gb.write(0xFF07, 0x04);
        gb.write(0xFF01, 0xAA);
        gb.write(0xFF02, 0x83);
        gb.clear_serial_log();
        gb.write(0xFF4D, 0x01);
        gb.cpu_stop();
        CHECK(gb.stop_waiting());
        CHECK(!gb.double_speed());
        int wait_ticks = 0;
        while (gb.stop_waiting() && wait_ticks < 40000) {
            gb.step_instruction();
            ++wait_ticks;
        }
        CHECK_EQ(wait_ticks, 32770);
        CHECK(!gb.double_speed());
        CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0);
        CHECK_EQ(int(gb.read(0xFF02) & 0x80), 0);
        CHECK_EQ(int(gb.read(0xFF01)), 0xFF);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x08), 0x08);
        CHECK_EQ(int(gb.read(0xFF05)), 0xC0);
        CHECK(gb.serial_log().size() == 1 && gb.serial_log()[0] == 0xAA);
    }

    // ROM: same timer/serial checks across a STOP speed switch, plus marker.
    {
        const std::vector<uint8_t> rom =
            read_file(rom_dir() + "/speed_switch_pause_round31_test.gb");
        CHECK_MSG(!rom.empty(),
                  "run `make roms` first (speed_switch_pause_round31_test.gb missing)");
        if (rom.empty()) return;
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        CHECK(gb.hardware_cgb());
        CHECK(run_until_serial(gb, "SWP31OK", 30));
        CHECK_MSG(serial_string(gb).find("SWP31NO") == std::string::npos, serial_string(gb));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        CHECK(gb.double_speed());
    }
}

// ---------------------------------------------------------------------------
// 5. Link port in double speed: delay, skew and partner disconnect
// ---------------------------------------------------------------------------

GB_TEST(round31_link_double_speed_delay_skew_disconnect) {
    // Direct Serial pair, both CGB double speed with the fast 262144 Hz clock
    // (16 CPU T per bit). Default cable delay 8 T: data is correct for every
    // bit period, master completes at M32 and the slave one M-cycle later.
    for (int delay : {0, 4, 8, 12, 16, 20}) {
        Serial master, slave;
        master.set_cgb(true);
        slave.set_cgb(true);
        master.set_double_speed(true);
        slave.set_double_speed(true);
        master.set_cable_delay(delay);
        master.connect(&slave);
        CHECK_EQ(master.cable_delay(), delay);
        master.write_sb(0xA5);
        slave.write_sb(0x3C);
        slave.write_sc(0x80);
        master.write_sc(0x83);
        CHECK(master.transferring());
        CHECK(slave.transferring());
        int m_ticks = 0, s_ticks = 0;
        for (int i = 0; i < 120; ++i) {
            if (master.transferring()) {
                master.tick(4);
                ++m_ticks;
            }
            if (slave.transferring()) {
                slave.tick(4);
                ++s_ticks;
            }
            if (!master.transferring() && !slave.transferring()) break;
        }
        CHECK(!master.transferring());
        CHECK(!slave.transferring());
        CHECK_EQ(int(master.read_sb()), 0x3C);
        CHECK_EQ(int(slave.read_sb()), 0xA5);
        CHECK_EQ(int(master.read_sc() & 0x80), 0);
        CHECK_EQ(int(slave.read_sc() & 0x80), 0);
        CHECK_EQ(master.log().size(), size_t(1));
        CHECK_EQ(slave.log().size(), size_t(1));
        CHECK_EQ(int(master.log()[0]), 0xA5);
        CHECK_EQ(int(slave.log()[0]), 0x3C);
        CHECK_EQ(m_ticks, 32);
        if (delay == 8) CHECK_EQ(s_ticks, 33);
        if (delay == 12) CHECK_EQ(s_ticks, 34);
        if (delay == 16) CHECK_EQ(s_ticks, 35);
        // A second byte over the same pair still exchanges correctly.
        master.write_sb(0x0F);
        slave.write_sb(0xF0);
        slave.write_sc(0x80);
        master.write_sc(0x83);
        for (int i = 0; i < 120; ++i) {
            if (master.transferring()) master.tick(4);
            if (slave.transferring()) slave.tick(4);
            if (!master.transferring() && !slave.transferring()) break;
        }
        CHECK_EQ(int(master.read_sb()), 0xF0);
        CHECK_EQ(int(slave.read_sb()), 0x0F);
    }

    // GameBoy pair, both CGB in double speed through real STOP, default
    // cable delay 8 T. After 32 paired ticks the master has completed; the
    // slave still waits for the delayed last clock edge and finishes with
    // one additional tick.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
        CHECK_MSG(!rom.empty(), "run `make roms` first");
        if (rom.empty()) return;
        std::string error;
        GameBoy master, slave;
        CHECK_MSG(master.load_rom(rom, &error), error);
        CHECK_MSG(slave.load_rom(rom, &error), error);
        enter_double_speed(master);
        enter_double_speed(slave);
        CHECK(master.double_speed() && slave.double_speed());
        master.write(0xFF40, 0x00);
        slave.write(0xFF40, 0x00);
        master.write(0xFF0F, 0x00);
        slave.write(0xFF0F, 0x00);
        master.write(0xFFFF, 0x00);
        slave.write(0xFFFF, 0x00);
        master.clear_serial_log();
        slave.clear_serial_log();
        master.connect_serial(slave);
        CHECK_EQ(master.serial_cable_delay(), Serial::kDefaultLinkDelay);
        CHECK_EQ(master.serial_cable_delay(), 8);
        master.write(0xFF01, 0xA6);
        slave.write(0xFF01, 0x39);
        slave.write(0xFF02, 0x80);
        master.write(0xFF02, 0x83);
        for (int i = 0; i < 31; ++i) {
            master.tick();
            slave.tick();
        }
        CHECK(master.serial().transferring());
        CHECK(slave.serial().transferring());
        master.tick();
        slave.tick();
        CHECK(!master.serial().transferring());
        CHECK(master.serial().external_clock_pending() == false);
        CHECK(slave.serial().transferring());  // last delayed edge still in flight
        CHECK_EQ(int(master.read(0xFF01)), 0x39);
        CHECK_EQ(int(master.read(0xFF02) & 0x80), 0);
        CHECK_EQ(int(master.read(0xFF0F) & 0x08), 0x08);
        slave.tick();  // 8 T delay = 2 M-cycles: edge arrives
        CHECK(!slave.serial().transferring());
        CHECK_EQ(int(slave.read(0xFF01)), 0xA6);
        CHECK_EQ(int(slave.read(0xFF02) & 0x80), 0);
        CHECK_EQ(int(slave.read(0xFF0F) & 0x08), 0x08);
        CHECK_EQ(master.serial_log().size(), size_t(1));
        CHECK_EQ(slave.serial_log().size(), size_t(1));
        CHECK_EQ(int(master.serial_log()[0]), 0xA6);
        CHECK_EQ(int(slave.serial_log()[0]), 0x39);
    }

    // Both sides switch to double speed in the middle of a slow-clock byte
    // transfer (SC=0x81, 512 T per bit): the remaining bits finish during
    // the 32770 M-cycle STOP wait.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
        CHECK_MSG(!rom.empty(), "run `make roms` first");
        if (rom.empty()) return;
        std::string error;
        GameBoy master, slave;
        CHECK_MSG(master.load_rom(rom, &error), error);
        CHECK_MSG(slave.load_rom(rom, &error), error);
        master.write(0xFF40, 0x00);
        slave.write(0xFF40, 0x00);
        master.write(0xFFFF, 0x00);
        slave.write(0xFFFF, 0x00);
        master.clear_serial_log();
        slave.clear_serial_log();
        master.connect_serial(slave);
        master.write(0xFF01, 0xAA);
        slave.write(0xFF01, 0x55);
        slave.write(0xFF02, 0x80);
        master.write(0xFF02, 0x81);
        for (int i = 0; i < 200; ++i) {  // one bit in, second bit not yet
            master.tick();
            slave.tick();
        }
        CHECK(master.serial().transferring());
        CHECK(slave.serial().transferring());
        master.write(0xFF4D, 0x01);
        slave.write(0xFF4D, 0x01);
        master.cpu_stop();
        slave.cpu_stop();
        CHECK(master.stop_waiting() && slave.stop_waiting());
        CHECK(master.double_speed() && slave.double_speed());
        for (int i = 0; i < 1000; ++i) {
            master.step_instruction();
            slave.step_instruction();
        }
        CHECK(master.stop_waiting() && slave.stop_waiting());  // wait not over
        CHECK(!master.serial().transferring());
        CHECK(!slave.serial().transferring());
        CHECK_EQ(int(master.read(0xFF01)), 0x55);
        CHECK_EQ(int(slave.read(0xFF01)), 0xAA);
        CHECK_EQ(int(master.read(0xFF02) & 0x80), 0);
        CHECK_EQ(int(slave.read(0xFF02) & 0x80), 0);
        CHECK_EQ(int(master.read(0xFF0F) & 0x08), 0x08);
        CHECK_EQ(int(slave.read(0xFF0F) & 0x08), 0x08);
        int guard = 0;
        while ((master.stop_waiting() || slave.stop_waiting()) && guard++ < 40000) {
            if (master.stop_waiting()) master.step_instruction();
            if (slave.stop_waiting()) slave.step_instruction();
        }
        CHECK(!master.stop_waiting() && !slave.stop_waiting());
        CHECK_EQ(master.serial_log().size(), size_t(1));
        CHECK_EQ(slave.serial_log().size(), size_t(1));
        CHECK_EQ(int(master.serial_log()[0]), 0xAA);
        CHECK_EQ(int(slave.serial_log()[0]), 0x55);
    }

    // Only the master switches speed mid-transfer; the slave stays normal.
    // The master's remaining bits run during the pause; the normal-speed
    // slave is ticked every second double-speed M-cycle (same base time).
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
        CHECK_MSG(!rom.empty(), "run `make roms` first");
        if (rom.empty()) return;
        std::string error;
        GameBoy master, slave;
        CHECK_MSG(master.load_rom(rom, &error), error);
        CHECK_MSG(slave.load_rom(rom, &error), error);
        master.write(0xFF40, 0x00);
        slave.write(0xFF40, 0x00);
        master.write(0xFFFF, 0x00);
        slave.write(0xFFFF, 0x00);
        master.clear_serial_log();
        slave.clear_serial_log();
        master.connect_serial(slave);
        master.write(0xFF01, 0xCC);
        slave.write(0xFF01, 0x33);
        slave.write(0xFF02, 0x80);
        master.write(0xFF02, 0x81);
        for (int i = 0; i < 200; ++i) {
            master.tick();
            slave.tick();
        }
        CHECK(master.serial().transferring());
        CHECK(slave.serial().transferring());
        master.write(0xFF4D, 0x01);
        master.cpu_stop();
        CHECK(master.stop_waiting());
        CHECK(master.double_speed());
        CHECK(!slave.double_speed());
        CHECK(!slave.stop_waiting());
        int master_wait = 0;
        int slave_parity = 0;
        int guard = 0;
        while (master.stop_waiting() && guard++ < 40000) {
            master.step_instruction();
            ++master_wait;
            if (master_wait == 1000) {
                CHECK(!master.serial().transferring());
                CHECK(!slave.serial().transferring());
                CHECK_EQ(int(master.read(0xFF01)), 0x33);
                CHECK_EQ(int(slave.read(0xFF01)), 0xCC);
                CHECK_EQ(int(master.read(0xFF02) & 0x80), 0);
                CHECK_EQ(int(slave.read(0xFF02) & 0x80), 0);
            }
            if (++slave_parity == 2) {
                slave_parity = 0;
                slave.tick();
            }
        }
        CHECK_EQ(master_wait, 32770);
        CHECK(!master.stop_waiting());
        CHECK(master.double_speed());
        CHECK(!slave.double_speed());
        CHECK(!master.serial().transferring());
        CHECK(!slave.serial().transferring());
        CHECK_EQ(int(master.read(0xFF01)), 0x33);
        CHECK_EQ(int(slave.read(0xFF01)), 0xCC);
        CHECK_EQ(int(master.read(0xFF0F) & 0x08), 0x08);
        CHECK_EQ(int(slave.read(0xFF0F) & 0x08), 0x08);
        CHECK_EQ(master.serial_log().size(), size_t(1));
        CHECK_EQ(slave.serial_log().size(), size_t(1));
        CHECK_EQ(int(master.serial_log()[0]), 0xCC);
        CHECK_EQ(int(slave.serial_log()[0]), 0x33);
    }

    // Partner disconnect mid-byte in double speed: the master finishes with
    // the already received zero bits and then 1 bits from the floating line
    // (0x3F = 00_111111); the slave stays active with SC.7=1 and never
    // completes.
    {
        Serial master, slave;
        master.set_cgb(true);
        slave.set_cgb(true);
        master.set_double_speed(true);
        slave.set_double_speed(true);
        master.set_cable_delay(8);
        master.connect(&slave);
        master.write_sb(0x00);
        slave.write_sb(0x00);
        slave.write_sc(0x80);
        master.write_sc(0x83);
        for (int i = 0; i < 8; ++i) {  // two bits: M4 and M8
            master.tick(4);
            slave.tick(4);
        }
        CHECK(master.transferring());
        CHECK(slave.transferring());
        CHECK_EQ(int(master.read_sb()), 0x00);
        master.disconnect();
        for (int i = 0; i < 24; ++i) master.tick(4);  // finish to M32
        CHECK(!master.transferring());
        CHECK_EQ(int(master.read_sb()), 0x3F);
        CHECK_EQ(int(master.read_sc() & 0x80), 0);
        CHECK_EQ(master.log().size(), size_t(1));
        CHECK_EQ(int(master.log()[0]), 0x00);
        CHECK(slave.transferring());
        CHECK_EQ(int(slave.read_sc() & 0x80), 0x80);  // SC.7 stays set
        for (int i = 0; i < 100; ++i) slave.tick(4);
        CHECK(slave.transferring());  // no more clock edges arrive
        CHECK(slave.log().empty());
        slave.write_sc(0x00);  // abort
        CHECK(!slave.transferring());
    }

    // No partner at all in double speed: immediate 0xFF input, completion
    // after 32 M-cycles.
    {
        Serial solo;
        solo.set_cgb(true);
        solo.set_double_speed(true);
        solo.set_cable_delay(8);
        solo.write_sb(0xD2);
        solo.write_sc(0x83);
        for (int i = 0; i < 31; ++i) {
            CHECK(solo.transferring());
            solo.tick(4);
        }
        CHECK(solo.transferring());
        solo.tick(4);
        CHECK(!solo.transferring());
        CHECK_EQ(int(solo.read_sb()), 0xFF);
        CHECK_EQ(int(solo.read_sc() & 0x80), 0);
        CHECK_EQ(solo.log().size(), size_t(1));
        CHECK_EQ(int(solo.log()[0]), 0xD2);
    }
}

// ---------------------------------------------------------------------------
// 6. Save-state GB27 v6 and legacy loads
// ---------------------------------------------------------------------------

GB_TEST(round31_save_state_v5_and_legacy) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!cgb_rom.empty() && !dmg_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty() || dmg_rom.empty()) return;
    std::string error;

    // Build a state with CGB revision D and four distinct extra-OAM values.
    GameBoy gb;
    CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
    CHECK(gb.set_cgb_revision(3, &error) == false);  // invalid revision
    CHECK(!error.empty());
    error.clear();
    CHECK(gb.cgb_revision() == 2);  // default E untouched by invalid set
    CHECK_MSG(gb.set_cgb_revision(1, &error), error);  // revision D
    CHECK_EQ(gb.cgb_revision(), 1);
    gb.write(0xFF40, 0x00);
    gb.write(0xFF41, 0x00);
    gb.write(0xFF0F, 0x00);
    gb.write(0xFFFF, 0x00);
    gb.write(0xFEA0, 0x11);  // storage index 0x00
    gb.write(0xFEBF, 0x22);  // storage index 0x1F
    gb.write(0xFEC0, 0x33);  // rev D maps to FEF0, storage index 0x50
    gb.write(0xFEF5, 0x44);  // storage index 0x55
    CHECK_EQ(int(gb.read(0xFEA0)), 0x11);
    CHECK_EQ(int(gb.read(0xFEBF)), 0x22);
    CHECK_EQ(int(gb.read(0xFEF0)), 0x33);
    CHECK_EQ(int(gb.read(0xFEC0)), 0x33);
    CHECK_EQ(int(gb.read(0xFEF5)), 0x44);
    CHECK_EQ(int(gb.read(0xFEC5)), 0x44);
    const std::vector<uint8_t> off_blob = gb.save_state();

    size_t start = 0;
    uint32_t len = 0, ver = 0;
    char tag[4] = {};
    CHECK(find_extension(off_blob, start, len, &ver, tag));
    CHECK(std::memcmp(tag, "GB27", 4) == 0);
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
    CHECK_EQ(len, uint32_t(27139));
    const size_t payload = start + 12;
    CHECK_EQ(int(off_blob[payload + len - 5 - 12809 - 110]), 1);  // CGB revision D
    CHECK_EQ(int(off_blob[payload + len - 5 - 12809 - 109 + 0x00]), 0x11);
    CHECK_EQ(int(off_blob[payload + len - 5 - 12809 - 109 + 0x1F]), 0x22);
    CHECK_EQ(int(off_blob[payload + len - 5 - 12809 - 109 + 0x50]), 0x33);
    CHECK_EQ(int(off_blob[payload + len - 5 - 12809 - 109 + 0x55]), 0x44);
    CHECK_EQ(int(off_blob[payload + len - 5 - 12809 - 109 + 0x01]), 0);
    CHECK_EQ(int(off_blob[payload + len - 5 - 12809 - 13]), 0);  // R33 Timer cycle-B byte
    CHECK_EQ(int(off_blob[payload + len - 5 - 12809 - 10]), 0);  // R36 STOP lock byte
    CHECK_EQ(int(off_blob[payload + len - 5 - 12809 - 9]), 0);  // R43 restart flag

    // Full v5 roundtrip restores revision D and all four extra-OAM values.
    {
        GameBoy copy;
        CHECK_MSG(copy.load_rom(cgb_rom, &error), error);
        CHECK_MSG(copy.load_state(off_blob, &error), error);
        CHECK_EQ(copy.cgb_revision(), 1);
        CHECK_EQ(int(copy.read(0xFEA0)), 0x11);
        CHECK_EQ(int(copy.read(0xFEBF)), 0x22);
        CHECK_EQ(int(copy.read(0xFEF0)), 0x33);
        CHECK_EQ(int(copy.read(0xFEF5)), 0x44);
        CHECK(copy.save_state() == off_blob);
    }

    // Legacy GB27 v1..v4, GB23, GB22 and pre-extension v5 states load and
    // reset revision to E and extra OAM to zero.
    const struct {
        uint32_t ver;
        uint32_t len;
    } legacy_versions[] = {{4, 14215}, {3, 14214}, {2, 14213}, {1, 14207}};
    for (const auto& item : legacy_versions) {
        const std::vector<uint8_t> old = to_gb27_version(off_blob, item.ver);
        CHECK(!old.empty());
        size_t s = 0;
        uint32_t l = 0, v = 0;
        char t[4] = {};
        CHECK(find_extension(old, s, l, &v, t));
        CHECK_EQ(v, item.ver);
        CHECK_EQ(l, item.len);
        CHECK(std::memcmp(t, "GB27", 4) == 0);
        GameBoy legacy;
        CHECK_MSG(legacy.load_rom(cgb_rom, &error), error);
        CHECK_MSG(legacy.load_state(off_blob, &error), error);  // dirty rev D
        CHECK_EQ(legacy.cgb_revision(), 1);
        CHECK_MSG(legacy.load_state(old, &error), error);
        CHECK_EQ(legacy.cgb_revision(), 2);  // reset to E
        CHECK_EQ(int(legacy.read(0xFEA0)), 0xAA);
        CHECK_EQ(int(legacy.read(0xFEBF)), 0xBB);
        CHECK_EQ(int(legacy.read(0xFEF0)), 0xFF);
        CHECK_EQ(int(legacy.read(0xFEC5)), 0xCC);
        // Resaving produces v8 with a zeroed R31/R33/R35/R36 tail.
        const std::vector<uint8_t> resaved = legacy.save_state();
        size_t s2 = 0;
        uint32_t l2 = 0, v2 = 0;
        char t2[4] = {};
        CHECK(find_extension(resaved, s2, l2, &v2, t2));
        CHECK_EQ(v2, 12u);
        CHECK_EQ(l2, 27139u);
        CHECK_EQ(int(resaved[s2 + 12 + l2 - 5 - 12809 - 110]), 2);
        for (int i = 0; i < 96; ++i) {
            CHECK_EQ(int(resaved[s2 + 12 + l2 - 5 - 12809 - 109 + i]), 0);
        }
        CHECK_EQ(int(resaved[s2 + 12 + l2 - 5 - 12809 - 13]), 0);
        CHECK_EQ(int(resaved[s2 + 12 + l2 - 5 - 12809 - 10]), 0);
        CHECK_EQ(int(resaved[s2 + 12 + l2 - 5 - 12809 - 9]), 0);
    }

    for (int which = 0; which < 3; ++which) {
        std::vector<uint8_t> old;
        if (which == 0) old = make_gb_extension_state(off_blob, "GB23", 8352);
        else if (which == 1) old = make_gb_extension_state(off_blob, "GB22", 8247);
        else old = strip_extension(off_blob);
        CHECK(!old.empty());
        GameBoy legacy;
        CHECK_MSG(legacy.load_rom(cgb_rom, &error), error);
        CHECK_MSG(legacy.load_state(off_blob, &error), error);
        CHECK_EQ(legacy.cgb_revision(), 1);
        CHECK_MSG(legacy.load_state(old, &error), error);
        CHECK_EQ(legacy.cgb_revision(), 2);
        CHECK_EQ(int(legacy.read(0xFEA0)), 0xAA);
        CHECK_EQ(int(legacy.read(0xFEFF)), 0xFF);
        CHECK_EQ(int(legacy.read(0xFEC5)), 0xCC);
    }

    // Old round-12 fixture still loads and gets the default R31 tail.
    {
        const std::vector<uint8_t> fixture = read_file("tests/fixtures/round12_v5_state.bin");
        CHECK_MSG(!fixture.empty(), "round12_v5_state.bin fixture missing");
        if (!fixture.empty()) {
            GameBoy old12;
            CHECK_MSG(old12.load_rom(dmg_rom, &error), error);
            CHECK_MSG(old12.load_state(fixture, &error), error);
            CHECK_EQ(old12.cgb_revision(), 2);
        }
    }

    // 300-frame roundtrip from a live LCD-on state with revision D and
    // non-zero extra OAM persistence.
    GameBoy live;
    CHECK_MSG(live.load_rom(cgb_rom, &error), error);
    CHECK_MSG(live.set_cgb_revision(1, &error), error);
    live.write(0xFF40, 0x00);
    live.write(0xFF41, 0x00);
    live.write(0xFF0F, 0x00);
    live.write(0xFFFF, 0x00);
    live.write(0xFEA0, 0x5A);
    live.write(0xFEBF, 0x3C);
    live.write(0xFEC0, 0x77);
    live.write(0xFEF5, 0x88);
    live.write(0xFF40, 0x91);
    live.run_frame();
    live.run_frame();
    const std::vector<uint8_t> live_blob = live.save_state();
    CHECK(find_extension(live_blob, start, len, &ver, tag));
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
    CHECK_EQ(int(live_blob[start + 12 + len - 5 - 12809 - 110]), 1);

    GameBoy a, b;
    CHECK_MSG(a.load_rom(cgb_rom, &error), error);
    CHECK_MSG(b.load_rom(cgb_rom, &error), error);
    CHECK_MSG(a.load_state(live_blob, &error), error);
    CHECK_MSG(b.load_state(live_blob, &error), error);
    CHECK_EQ(a.cgb_revision(), 1);
    CHECK_EQ(b.cgb_revision(), 1);
    CHECK(a.save_state() == b.save_state());
    CHECK(a.save_state() == live_blob);
    for (int i = 0; i < 300; ++i) {
        a.run_frame();
        b.run_frame();
    }
    CHECK(a.save_state() == b.save_state());
    CHECK(std::memcmp(a.framebuffer(), b.framebuffer(),
                      160 * 144 * sizeof(uint32_t)) == 0);
    CHECK_EQ(a.audio_samples().size(), b.audio_samples().size());
    const std::vector<uint8_t> live_after = a.save_state();
    CHECK(find_extension(live_after, start, len, &ver, tag));
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
    CHECK_EQ(int(live_after[start + 12 + len - 5 - 12809 - 110]), 1);  // revision D survives
    CHECK_EQ(int(live_after[start + 12 + len - 5 - 12809 - 109 + 0x00]), 0x5A);
    CHECK_EQ(int(live_after[start + 12 + len - 5 - 12809 - 109 + 0x1F]), 0x3C);
    CHECK_EQ(int(live_after[start + 12 + len - 5 - 12809 - 109 + 0x50]), 0x77);
    CHECK_EQ(int(live_after[start + 12 + len - 5 - 12809 - 109 + 0x55]), 0x88);

    // A fresh load of the live state can read the restored extra OAM after
    // switching the LCD off.
    {
        GameBoy check;
        CHECK_MSG(check.load_rom(cgb_rom, &error), error);
        CHECK_MSG(check.load_state(live_blob, &error), error);
        CHECK_EQ(check.cgb_revision(), 1);
        check.write(0xFF40, 0x00);
        CHECK_EQ(int(check.read(0xFEA0)), 0x5A);
        CHECK_EQ(int(check.read(0xFEBF)), 0x3C);
        CHECK_EQ(int(check.read(0xFEF0)), 0x77);
        CHECK_EQ(int(check.read(0xFEF5)), 0x88);
    }
}
