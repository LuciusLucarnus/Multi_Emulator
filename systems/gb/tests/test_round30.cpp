// Round 30: close the open model values from round 29.
//  - Sub-dot bus arbitration: CPU accesses are M-cycle-granular, PPU reads
//    two dots per access; no source documents a dot-level collision, so the
//    model is CPU access at the M-cycle edge before the 4-dot PPU step.
//    subdot_bus_round30_test.gb sweeps VRAM/OAM accesses across dot offsets.
//  - OAM DMA / extra OAM ($FEA0-$FEFF): exactly 160 bytes, blocked outside
//    the transfer, CGB-E read pattern, DMG reads 0, writes ignored, paused in
//    HALT/STOP; oam_dma_extra_round30_test.gb covers the same on hardware.
//  - STOP post-wake state: DIV reset/frozen, timer and frame sequencer
//    frozen, LCD frozen on DMG / running on CGB, APU oscillators frozen on
//    DMG / running on CGB; stop_round30_test.gb and stop_round30_cgb_test.gb.
//  - LCD-off edges: mode 2/3 off, immediate re-enable, STAT/LYC writes off,
//    first frame blank, documented model first-line timing; ROM +
//    lcd_off_edge_round30_test.gb.
//  - Save-state GB27 v4: one new byte (STOP wake IRQ mask), v1/v2/v3/GB23/v5
//    legacy loads, 300-frame exact round-trip from mid-STOP with mask set.
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/apu.hpp"
#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/joypad.hpp"
#include "polycore/gb/ppu.hpp"
#include "test_framework.hpp"

using namespace polycore::gb;

namespace {

constexpr uint32_t kWhite = 0xFFFFFFFFu;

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

void power_apu(APU& apu) {
    apu.write(0x26, 0x00);
    apu.write(0x26, 0x80);
    apu.write(0x24, 0x77);
    apu.write(0x25, 0xFF);
}

// CH1 running: DAC+volume on, length counter small and enabled.
void start_ch1(APU& apu) {
    apu.write(0x10, 0x00);  // sweep off
    apu.write(0x11, 0x80 | 0x3E);  // duty 50%, length load 62
    apu.write(0x12, 0xF0);  // volume 15, DAC on
    apu.write(0x13, 0x00);
    apu.write(0x14, 0xC7);  // trigger, length enable, freq 0x700
}

int ppu_pos(const GameBoy& gb) {
    return (gb.ppu().line() * 456 + gb.ppu().dot()) % 70224;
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

// Rewrites a GB27 v5 state as v4/v3/v2/v1 by dropping the corresponding
// trailing bytes (R31 revision + extra-OAM RAM, R30 STOP mask, R29 phase,
// R28 6-byte tail), with a new length and checksum.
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
    if (ver >= 3 && target <= 2) drop += 1;  // APU clock phase
    if (ver >= 2 && target <= 1) drop += 6;  // round-28 timing tail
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

// Keeps only the 8352-byte GB23 payload and rewrites the extension as GB23 v1.
std::vector<uint8_t> make_gb23_state(const std::vector<uint8_t>& blob) {
    size_t start = 0;
    uint32_t len = 0;
    char tag[4] = {};
    if (!find_extension(blob, start, len, nullptr, tag) ||
        std::memcmp(tag, "GB27", 4) != 0 || len < 8352) {
        return {};
    }
    const size_t end = blob.size() - 12;
    const size_t payload = start + 12;
    std::vector<uint8_t> out;
    out.insert(out.end(), blob.begin(), blob.begin() + std::ptrdiff_t(start));
    const char tag23[4] = {'G', 'B', '2', '3'};
    out.insert(out.end(), tag23, tag23 + 4);
    out.push_back(1);
    for (int i = 0; i < 3; ++i) out.push_back(0);
    for (int i = 0; i < 4; ++i) out.push_back(uint8_t((8352u >> (i * 8)) & 0xFF));
    out.insert(out.end(), blob.begin() + std::ptrdiff_t(payload),
               blob.begin() + std::ptrdiff_t(payload + 8352));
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

}  // namespace

// ---------------------------------------------------------------------------
// 1. Sub-dot bus arbitration
// ---------------------------------------------------------------------------

GB_TEST(round30_subdot_bus_rom_and_model_boundaries) {
    // Direct model check: CPU accesses happen at the M-cycle edge, before the
    // 4-dot PPU step; blocking is mode-based (mode 2: VRAM open, OAM blocked;
    // mode 3: both blocked; mode 0: both open). No source documents a
    // sub-dot overlap between a CPU access and a PPU fetch.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
        CHECK_MSG(!rom.empty(), "run `make roms` first");
        if (rom.empty()) return;
        GameBoy gb;
        std::string error;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0x8000, 0x5A);
        gb.write(0xFE00, 0x3C);
        gb.write(0xFF40, 0x91);  // LCD on: dot 0, mode 2
        CHECK_EQ(gb.ppu().dot(), 0);
        CHECK_EQ(int(gb.ppu().mode()), 2);
        for (int i = 0; i < 19; ++i) gb.tick();  // dot 76, still mode 2
        CHECK_EQ(gb.ppu().dot(), 76);
        CHECK_EQ(int(gb.ppu().mode()), 2);
        CHECK(gb.ppu().first_line_scan());
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);  // VRAM open in mode 2
        CHECK_EQ(int(gb.read(0xFE00)), 0x3C);  // OAM open in hidden first-line scan
        gb.write(0x8001, 0x77);  // VRAM write lands in mode 2
        gb.tick();               // dot 80: mode 3 starts
        CHECK_EQ(gb.ppu().dot(), 80);
        CHECK_EQ(int(gb.ppu().mode()), 3);
        CHECK_EQ(int(gb.read(0x8000)), 0xFF);  // VRAM blocked in mode 3
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);  // OAM blocked in mode 3
        gb.write(0x8001, 0x88);  // ignored in mode 3
        for (int i = 0; i < 43; ++i) gb.tick();  // dot 252: HBlank/mode 0
        CHECK_EQ(gb.ppu().dot(), 252);
        CHECK_EQ(int(gb.ppu().mode()), 0);
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);
        CHECK_EQ(int(gb.read(0x8001)), 0x77);  // mode-2 write landed
        CHECK_EQ(int(gb.read(0xFE00)), 0x3C);  // OAM open in mode 0
    }

    // Test ROM: sweeps VRAM read/write and OAM read across M-cycle offsets in
    // normal speed (4-dot steps) and CGB double speed (2-dot steps).
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/subdot_bus_round30_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (subdot_bus_round30_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.hardware_cgb());
    CHECK(run_until_serial(gb, "SDOT30OK", 60));
    CHECK_MSG(serial_string(gb).find("SDOT30NO") == std::string::npos, serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);

    auto qcost = [](int q) { return q == 0 ? 5 : 4 * q + 3; };
    auto rcost = [](int r) { return r == 0 ? 5 : 5 * r + 3; };
    std::vector<uint8_t> expected;
    for (int pass = 0; pass < 2; ++pass) {
        const bool dbl = pass == 1;
        const int max_q = dbl ? 40 : 12;
        const int scale = dbl ? 2 : 4;
        for (int q = 0; q <= max_q; ++q) {
            for (int r = 0; r < 4; ++r) {
                const int d = (dbl ? 2 : 4) + scale * (qcost(q) + rcost(r) + 3);
                const uint8_t vread = (d < 80 || d >= 252) ? 0x5A : 0xFF;
                const int wdot = d + (dbl ? 16 : 32);
                const uint8_t wback = (wdot < 80 || wdot >= 252) ? 0x91 : 0xEE;
                const int odot = d + (dbl ? 24 : 48);
                // First-line hidden scan keeps OAM readable until dot 80.
                const uint8_t oread = (odot < 80 || odot >= 252) ? 0x3C : 0xFF;
                expected.push_back(vread);
                expected.push_back(oread);
                expected.push_back(wback);
            }
        }
    }
    CHECK_EQ(expected.size(), size_t(648));
    int open_vram = 0, blocked_vram = 0, open_oam = 0, blocked_oam = 0;
    int write_landed = 0, write_dropped = 0;
    for (size_t i = 0; i < expected.size(); ++i) {
        CHECK_EQ(int(gb.read(uint16_t(0xC100 + i))), int(expected[i]));
        if (i % 3 == 0) (expected[i] == 0x5A ? open_vram : blocked_vram)++;
        if (i % 3 == 1) (expected[i] == 0x3C ? open_oam : blocked_oam)++;
        if (i % 3 == 2) (expected[i] == 0x91 ? write_landed : write_dropped)++;
    }
    CHECK(open_vram > 0 && blocked_vram > 0);
    CHECK(open_oam > 0 && blocked_oam > 0);
    CHECK(write_landed > 0 && write_dropped > 0);
}

// ---------------------------------------------------------------------------
// 2. OAM DMA and extra OAM ($FEA0-$FEFF)
// ---------------------------------------------------------------------------

GB_TEST(round30_oam_dma_extra_oam_rom_and_model) {
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!dmg_rom.empty() && !cgb_rom.empty(), "run `make roms` first");
    if (dmg_rom.empty() || cgb_rom.empty()) return;
    std::string error;

    // Extra OAM: DMG reads 0 / ignores writes; CGB-E reads the folded address
    // pattern and ignores writes. Blocked during modes 2 and 3.
    {
        GameBoy dmg;
        CHECK_MSG(dmg.load_rom(dmg_rom, &error), error);
        dmg.write(0xFF40, 0x00);
        CHECK_EQ(int(dmg.read(0xFEA0)), 0x00);
        CHECK_EQ(int(dmg.read(0xFEFF)), 0x00);
        dmg.write(0xFEA0, 0x12);
        CHECK_EQ(int(dmg.read(0xFEA0)), 0x00);
        dmg.write(0xFF40, 0x91);
        CHECK_EQ(int(dmg.read(0xFEA0)), 0x00);  // first-line hidden scan stays open
        for (int i = 0; i < 114; ++i) dmg.tick();  // 456 dots: line 1 dot 2, visible mode 2
        CHECK_EQ(int(dmg.ppu().mode()), 2);
        CHECK_EQ(int(dmg.read(0xFEA0)), 0xFF);  // blocked even though DMG reads 0
        for (int i = 0; i < 20; ++i) dmg.tick();  // line 1 dot 82, mode 3
        CHECK_EQ(int(dmg.ppu().mode()), 3);
        CHECK_EQ(int(dmg.read(0xFEA0)), 0xFF);
    }
    {
        GameBoy cgb;
        CHECK_MSG(cgb.load_rom(cgb_rom, &error), error);
        cgb.write(0xFF40, 0x00);
        CHECK_EQ(int(cgb.read(0xFEA0)), 0xAA);
        CHECK_EQ(int(cgb.read(0xFEB8)), 0xBB);
        CHECK_EQ(int(cgb.read(0xFEC5)), 0xCC);
        CHECK_EQ(int(cgb.read(0xFEFF)), 0xFF);
        cgb.write(0xFEA0, 0x12);
        CHECK_EQ(int(cgb.read(0xFEA0)), 0xAA);  // writes ignored, no storage
        cgb.write(0xFF40, 0x91);
        CHECK_EQ(int(cgb.read(0xFEA0)), 0xAA);  // first-line hidden scan stays open
        for (int i = 0; i < 133; ++i) cgb.tick();  // 532 dots: line 1 dot 76, visible mode 2
        CHECK_EQ(int(cgb.ppu().mode()), 2);
        CHECK_EQ(int(cgb.read(0xFEA0)), 0xFF);
        cgb.tick();  // dot 80, mode 3
        CHECK_EQ(int(cgb.ppu().mode()), 3);
        CHECK_EQ(int(cgb.read(0xFEA0)), 0xFF);
        for (int i = 0; i < 43; ++i) cgb.tick();  // dot 252, mode 0
        CHECK_EQ(int(cgb.ppu().mode()), 0);
        CHECK_EQ(int(cgb.read(0xFEA0)), 0xAA);
        CHECK_EQ(int(cgb.read(0xFEB8)), 0xBB);
    }

    // OAM DMA copies exactly 160 bytes to OAM 0..9F, never touches FEA0..FEFF
    // (blocked $FF reads while active), takes 1 setup + 160 transfer M-cycles,
    // and pauses in HALT.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        gb.write(0xFF40, 0x00);
        for (int i = 0; i < 160; ++i) {
            gb.write(uint16_t(0xC200 + i), uint8_t(i));
            gb.ppu().write_oam(uint16_t(i), 0xEE);
        }
        gb.write(0xFF46, 0xC2);
        CHECK(!gb.oam_dma_active());
        gb.tick();  // setup cycle
        CHECK(gb.oam_dma_active());
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);  // OAM blocked during DMA
        CHECK_EQ(int(gb.read(0xFEA0)), 0xFF);  // extra OAM blocked too
        gb.write(0xFEA0, 0x55);
        for (int i = 0; i < 159; ++i) gb.tick();
        CHECK(gb.oam_dma_active());  // last byte still pending
        CHECK_EQ(int(gb.ppu().read_oam(0x9F)), 0xEE);
        gb.tick();  // 161st M-cycle after the write: transfer done
        CHECK(!gb.oam_dma_active());
        for (int i = 0; i < 160; ++i) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), i);
        }
        CHECK_EQ(int(gb.read(0xFEA0)), 0xAA);
        CHECK_EQ(int(gb.read(0xFEB8)), 0xBB);
        CHECK_EQ(int(gb.read(0xFEC5)), 0xCC);
        CHECK_EQ(int(gb.read(0xFEFF)), 0xFF);
    }
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        gb.write(0xFF40, 0x00);
        for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xC200 + i), uint8_t(i ^ 0xA5));
        for (int i = 0; i < 160; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        gb.write(0xFF46, 0xC2);
        gb.tick();  // setup
        CHECK(gb.oam_dma_active());
        gb.cpu().halted = true;
        for (int i = 0; i < 40; ++i) gb.tick();
        CHECK(gb.oam_dma_active());
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0xEE);
        CHECK_EQ(int(gb.ppu().read_oam(0x9F)), 0xEE);
        gb.cpu().halted = false;
        gb.tick();
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0xA5);
        for (int i = 0; i < 159; ++i) gb.tick();
        CHECK(!gb.oam_dma_active());
        for (int i = 0; i < 160; ++i) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), (i ^ 0xA5) & 0xFF);
        }
    }

    // HDMA/OAM alias with a source whose low byte is >= 0xA0 on the default
    // revision E/AGB/GBP: SameBoy write_oam ignores the extra-OAM write there
    // (revisions 0-D store it; round 32 tests that). It cannot corrupt OAM
    // 0x00-0x9F.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        gb.write(0xFF40, 0x00);
        for (int i = 0; i < 16; ++i) {
            gb.write(uint16_t(0xC0A0 + i), uint8_t(0x40 + i));
            gb.write(uint16_t(0xC200 + i), uint8_t(i));
        }
        for (int i = 0; i < 160; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        gb.write(0xFF51, 0xC0);
        gb.write(0xFF52, 0xA0);
        gb.write(0xFF53, 0x98);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF55, 0x80);  // HBlank HDMA, one 16-byte block (LCD off)
        gb.write(0xFF46, 0xC2);  // OAM DMA at the same time
        gb.tick();               // setup cycles
        for (int i = 0; i < 40; ++i) gb.tick();
        for (int i = 0; i < 16; ++i) {
            CHECK_EQ(int(gb.read(uint16_t(0x9800 + i))), 0x40 + i);
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), i);
        }
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0);
        for (int i = 0; i < 130; ++i) gb.tick();  // let OAM DMA finish
        CHECK(!gb.oam_dma_active());
        CHECK_EQ(int(gb.read(0xFEA0)), 0xAA);
        CHECK_EQ(int(gb.read(0xFEB8)), 0xBB);
    }

    // Test ROM with the same checks on hardware (plus HALT-after-wake OAM
    // blocked expectation).
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/oam_dma_extra_round30_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (oam_dma_extra_round30_test.gb missing)");
    if (rom.empty()) return;
    GameBoy cart;
    CHECK_MSG(cart.load_rom(rom, &error), error);
    CHECK(cart.hardware_cgb());
    CHECK(run_until_serial(cart, "DMA30OK", 60));
    CHECK_MSG(serial_string(cart).find("DMA30NO") == std::string::npos, serial_string(cart));
    CHECK_EQ(int(cart.read(0xC010)), 0x5A);
}

// ---------------------------------------------------------------------------
// 3. STOP post-wake state
// ---------------------------------------------------------------------------

GB_TEST(round30_stop_post_wake_model_and_roms) {
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!dmg_rom.empty() && !cgb_rom.empty(), "run `make roms` first");
    if (dmg_rom.empty() || cgb_rom.empty()) return;
    std::string error;

    // DMG low-power STOP: DIV reset and frozen, timer frozen, PPU and APU
    // (frame sequencer and oscillator) frozen; after wake everything resumes
    // from the held phase. The next frame-sequencer clock is exactly 2048
    // M-cycles after wake (DIV-APU falling edge of bit 12 at counter 8192).
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF41, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        gb.write(0xFF00, 0x00);
        power_apu(gb.apu());
        start_ch1(gb.apu());
        gb.write(0xFF40, 0x91);
        gb.write(0xFF05, 0x20);
        gb.write(0xFF07, 0x05);
        for (int i = 0; i < 64; ++i) gb.tick();  // dot 256: LCD line 0 mode 0
        CHECK(gb.ppu().mode() == 0);
        gb.cpu_stop();
        CHECK(gb.stop_halted());
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        const int fs0 = gb.apu().frame_step();
        const int phase0 = gb.apu().clock_phase();
        const int ch_timer0 = gb.apu().channel_timer(0);
        const int pos0 = ppu_pos(gb);
        const int tima0 = gb.read(0xFF05);
        CHECK_EQ(int(gb.read(0xFF04)), 0);  // DIV high byte 0
        for (int i = 0; i < 50; ++i) gb.tick();
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        CHECK_EQ(int(gb.read(0xFF05)), tima0);
        CHECK_EQ(int(gb.apu().frame_step()), fs0);
        CHECK_EQ(int(gb.apu().clock_phase()), phase0);
        CHECK_EQ(int(gb.apu().channel_timer(0)), ch_timer0);  // APU frozen on DMG
        CHECK_EQ(ppu_pos(gb), pos0);                         // PPU frozen on DMG
        CHECK_EQ(int(gb.read(0xFF04)), 0);
        gb.set_button(buttons::kA, true);
        gb.step_instruction();  // wake step
        CHECK(!gb.stop_halted());
        gb.tick();  // first resumed M-cycle
        CHECK_EQ(int(gb.timer().system_counter()), 4);
        CHECK_EQ(int(gb.apu().frame_step()), fs0);
        CHECK_EQ(int(gb.apu().clock_phase()), phase0);
        CHECK_EQ(ppu_pos(gb), (pos0 + 4) % 70224);
        // Timer resumes: TAC=0x05 increments on DIV bit 3 falling (counter 16).
        const int tima1 = gb.read(0xFF05);
        for (int i = 0; i < 3; ++i) gb.tick();
        CHECK_EQ(int(gb.timer().system_counter()), 16);
        CHECK_EQ(int(gb.read(0xFF05)), (tima1 + 1) & 0xFF);
        // Next frame-sequencer clock: counter from 16 to 8192 = 2044 ticks.
        int step = 0;
        const int before_fs = gb.apu().frame_step();
        for (int i = 1; i <= 2100; ++i) {
            gb.tick();
            if (gb.apu().frame_step() != before_fs) {
                step = i;
                break;
            }
        }
        CHECK_EQ(step, 2044);
        CHECK_EQ(int(gb.apu().frame_step()), (before_fs + 1) & 7);
    }

    // CGB low-power STOP: timer/DIV and frame sequencer frozen; PPU and APU
    // oscillators keep running at the base clock; after wake the timer resumes
    // from 0 and the next frame-sequencer clock is 2048 M-cycles later.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF41, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        gb.write(0xFF00, 0x00);
        power_apu(gb.apu());
        start_ch1(gb.apu());
        gb.write(0xFF40, 0x91);
        gb.write(0xFF05, 0x20);
        gb.write(0xFF07, 0x05);
        for (int i = 0; i < 64; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().mode()), 0);
        CHECK(!gb.stop_halted() && !gb.stop_waiting());
        gb.cpu_stop();
        CHECK(gb.stop_halted());
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        const int fs0 = gb.apu().frame_step();
        const int ch_timer0 = gb.apu().channel_timer(0);
        const int pos0 = ppu_pos(gb);
        const int tima0 = gb.read(0xFF05);
        for (int i = 0; i < 20; ++i) gb.tick();
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        CHECK_EQ(int(gb.read(0xFF05)), tima0);
        CHECK_EQ(int(gb.apu().frame_step()), fs0);
        CHECK_EQ(ppu_pos(gb), (pos0 + 80) % 70224);  // PPU keeps running
        CHECK(gb.apu().channel_timer(0) != ch_timer0);  // APU oscillator runs
        CHECK(gb.apu().channel_enabled(0));  // length did not clock
        gb.set_button(buttons::kA, true);
        gb.step_instruction();  // wake step
        CHECK(!gb.stop_halted());
        gb.tick();
        CHECK_EQ(int(gb.timer().system_counter()), 4);
        CHECK_EQ(int(gb.apu().frame_step()), fs0);
        int step = 0;
        for (int i = 1; i <= 2100; ++i) {
            gb.tick();
            if (gb.apu().frame_step() != fs0) {
                step = i;
                break;
            }
        }
        CHECK_EQ(step, 2047);  // total resumed ticks since wake = 2048
        CHECK_EQ(int(gb.apu().frame_step()), (fs0 + 1) & 7);
    }

    // CGB speed-switch STOP: speed flips at STOP; during the 32770 M-cycle
    // pause (new speed) timer/DIV and frame sequencer stay frozen, while PPU
    // and APU advance 2 base dots per M-cycle. After the pause the timer
    // resumes from 0 in double speed; the FS clock comes after 4096 M-cycles
    // (bit 13 falling edge at counter 16384).
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF41, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        gb.write(0xFF00, 0x00);
        power_apu(gb.apu());
        start_ch1(gb.apu());
        gb.write(0xFF40, 0x91);
        gb.write(0xFF05, 0x20);
        gb.write(0xFF07, 0x05);
        for (int i = 0; i < 64; ++i) gb.tick();
        CHECK_EQ(int(gb.ppu().mode()), 0);
        CHECK(!gb.double_speed());
        gb.write(0xFF4D, 0x01);  // prepare speed switch
        gb.cpu_stop();
        CHECK(gb.stop_waiting());
        CHECK(!gb.stop_halted());
        CHECK(gb.double_speed());
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        const int fs0 = gb.apu().frame_step();
        const int phase0 = gb.apu().clock_phase();
        const int ch_timer0 = gb.apu().channel_timer(0);
        const int pos0 = ppu_pos(gb);
        const int tima0 = gb.read(0xFF05);
        gb.tick();
        CHECK_EQ(int(gb.timer().system_counter()), 4);
        CHECK_EQ(int(gb.apu().frame_step()), fs0);
        CHECK_EQ(int(gb.apu().clock_phase()), (phase0 + 2) & 3);
        gb.tick();
        CHECK_EQ(int(gb.apu().clock_phase()), phase0);
        for (int i = 0; i < 98; ++i) gb.tick();
        CHECK_EQ(int(gb.timer().system_counter()), 400);
        CHECK_EQ(int(gb.read(0xFF05)), (tima0 + 25) & 0xFF);  // 16 T timer
        CHECK_EQ(int(gb.apu().frame_step()), fs0);
        CHECK_EQ(ppu_pos(gb), (pos0 + 200) % 70224);
        CHECK(gb.apu().channel_timer(0) != ch_timer0);
        const int pos_pause = ppu_pos(gb);
        const int phase_pause = gb.apu().clock_phase();
        int guard = 0;
        while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
        CHECK(!gb.stop_waiting());
        CHECK_EQ(guard, 32770);
        CHECK_EQ(int(gb.timer().system_counter()), 408);  // 400 from the 100 manual ticks + 8
        CHECK_EQ(int(gb.read(0xFF05)), (tima0 + 25) & 0xFF);  // +8192 wraps mod 256
        CHECK_EQ(int(gb.apu().frame_step()), fs0);
        CHECK_EQ(int(gb.apu().clock_phase()), (phase_pause + 2 * 32770) & 3);
        CHECK_EQ(ppu_pos(gb), (pos_pause + 2 * 32770) % 70224);
        gb.tick();  // first resumed M-cycle in double speed
        CHECK_EQ(int(gb.timer().system_counter()), 412);
        CHECK_EQ(int(gb.apu().clock_phase()), (phase0 + 2) & 3);
        CHECK_EQ(ppu_pos(gb), (pos_pause + 2 * 32771) % 70224);
        int step = 0;
        for (int i = 1; i <= 4200; ++i) {
            gb.tick();
            if (gb.apu().frame_step() != fs0) {
                step = i;
                break;
            }
        }
        CHECK_EQ(step, 3993);  // pause ended at counter 408: 3994 more ticks to 16384
        CHECK_EQ(int(gb.apu().frame_step()), (fs0 + 1) & 7);
    }

    // Test ROMs: DMG frozen LCD, CGB running LCD; both wake by joypad and
    // check DIV/TIMA/APU length/LY around STOP.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/stop_round30_test.gb");
        CHECK_MSG(!rom.empty(), "run `make roms` first (stop_round30_test.gb missing)");
        if (rom.empty()) return;
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        CHECK(!gb.hardware_cgb());
        int guard = 0;
        while (guard++ < 10 && !gb.stop_halted()) gb.run_frame();
        CHECK(gb.stop_halted());
        CHECK_EQ(int(gb.read(0xC000)), 5);  // pre LY
        const int ly0 = gb.ppu().line();
        const int fs0 = gb.apu().frame_step();
        gb.run_frame();
        gb.run_frame();
        CHECK(gb.stop_halted());
        CHECK_EQ(int(gb.ppu().line()), ly0);  // DMG PPU frozen
        CHECK_EQ(int(gb.read(0xFF04)), 0);
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        CHECK_EQ(int(gb.apu().frame_step()), fs0);
        gb.set_buttons(buttons::kA);
        CHECK(run_until_serial(gb, "STP30OK", 40));
        CHECK_MSG(serial_string(gb).find("STP30NO") == std::string::npos, serial_string(gb));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        CHECK_EQ(int(gb.read(0xC003)), 5);  // post LY still 5
        CHECK(gb.read(0xC004) < 3);         // post DIV small (reset + frozen)
        CHECK(gb.read(0xC005) >= gb.read(0xC002));
        CHECK(gb.read(0xC005) < gb.read(0xC002) + 6);
        CHECK((gb.read(0xC007) & 1) == 1);  // APU length still active
        CHECK(gb.read(0xC008) != gb.read(0xC003));  // PPU runs after wake
    }
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/stop_round30_cgb_test.gb");
        CHECK_MSG(!rom.empty(), "run `make roms` first (stop_round30_cgb_test.gb missing)");
        if (rom.empty()) return;
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        CHECK(gb.hardware_cgb());
        int guard = 0;
        while (guard++ < 10 && !gb.stop_halted()) gb.run_frame();
        CHECK(gb.stop_halted());
        CHECK_EQ(int(gb.read(0xC000)), 5);
        const int pos0 = ppu_pos(gb);
        const int fs0 = gb.apu().frame_step();
        const int ch_timer0 = gb.apu().channel_timer(0);
        for (int i = 0; i < 20; ++i) gb.tick();
        CHECK_EQ(ppu_pos(gb), (pos0 + 80) % 70224);  // CGB PPU runs during STOP
        CHECK(gb.apu().channel_timer(0) != ch_timer0);
        gb.run_frame();
        gb.run_frame();
        CHECK(gb.stop_halted());
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        CHECK_EQ(int(gb.apu().frame_step()), fs0);
        gb.set_buttons(buttons::kA);
        CHECK(run_until_serial(gb, "STP30OK", 40));
        CHECK_MSG(serial_string(gb).find("STP30NO") == std::string::npos, serial_string(gb));
        CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        CHECK(gb.read(0xC003) != 5);  // post LY advanced during STOP
        CHECK(gb.read(0xC004) < 3);
        CHECK(gb.read(0xC005) >= gb.read(0xC002));
        CHECK(gb.read(0xC005) < gb.read(0xC002) + 6);
        CHECK((gb.read(0xC007) & 1) == 1);
        CHECK(gb.read(0xC008) != gb.read(0xC003));
    }
}

// ---------------------------------------------------------------------------
// 4. LCD-off edge cases
// ---------------------------------------------------------------------------

GB_TEST(round30_lcd_off_edges_model_and_rom) {
    const std::vector<uint8_t> rom_dmg = read_file(rom_dir() + "/dmg_basic.gb");
    const std::vector<uint8_t> rom_test = read_file(rom_dir() + "/lcd_off_edge_round30_test.gb");
    CHECK_MSG(!rom_dmg.empty(), "run `make roms` first");
    if (rom_dmg.empty()) return;
    std::string error;

    // LCD off during mode 2: LY=0/dot=0/mode 0, STAT mode bits 00, LYC flag
    // held, no STAT IRQ (DMG quirk gated off), blocking cleared, STAT bits
    // 3-6 stored, LYC writes stored but not compared; immediate re-enable
    // starts a clean line 0 mode 2 (documented model: full 80-dot mode 2
    // instead of the shortened hardware first line) with a blank first frame.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom_dmg, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF45, 0x00);
        gb.write(0xFF41, 0x40);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        gb.write(0xFF40, 0x91);
        for (int i = 0; i < 10; ++i) gb.tick();  // dot 40, mode 2
        CHECK_EQ(gb.ppu().dot(), 40);
        CHECK_EQ(int(gb.ppu().line()), 0);
        CHECK_EQ(int(gb.ppu().mode()), 2);
        CHECK(gb.ppu().lyc_match());
        CHECK_EQ(int(gb.read(0xFF41) & 0x07), 0x04);  // hidden scan: mode 0 + LYC flag
        gb.write(0xFF0F, 0x00);
        gb.write(0xFF40, 0x00);  // off in mode 2
        CHECK(!gb.ppu().lcd_enabled());
        CHECK_EQ(int(gb.ppu().line()), 0);
        CHECK_EQ(int(gb.ppu().dot()), 0);
        CHECK_EQ(int(gb.ppu().mode()), 0);
        CHECK_EQ(int(gb.read(0xFF44)), 0);
        CHECK_EQ(int(gb.read(0xFF41)), 0xC4);  // 0x80 | STAT 0x40 | LYC flag
        CHECK(gb.ppu().lyc_match());
        CHECK((gb.read(0xFF0F) & 0x02) == 0);  // no STAT IRQ requested
        // VRAM and OAM are free immediately.
        gb.write(0x8000, 0x5A);
        CHECK_EQ(int(gb.read(0x8000)), 0x5A);
        gb.write(0xFE10, 0x3C);
        CHECK_EQ(int(gb.read(0xFE10)), 0x3C);
        // Off state stays frozen for any length of time.
        gb.ppu().tick(50000);
        CHECK_EQ(int(gb.ppu().line()), 0);
        CHECK_EQ(int(gb.ppu().dot()), 0);
        CHECK_EQ(int(gb.ppu().mode()), 0);
        CHECK(!gb.ppu().frame_complete());
        CHECK_EQ(int(gb.read(0xFF41)), 0xC4);
        CHECK((gb.read(0xFF0F) & 0x02) == 0);
        // STAT write while off: bits 3-6 stored, no IRQ, no DMG $78 quirk.
        gb.write(0xFF41, 0x78);
        CHECK_EQ(int(gb.read(0xFF41)), 0xFC);  // 0x80 | 0x78 | LYC flag
        CHECK((gb.read(0xFF0F) & 0x02) == 0);
        // LYC write while off is stored, latch unchanged.
        gb.write(0xFF45, 0x05);
        CHECK_EQ(int(gb.read(0xFF45)), 0x05);
        CHECK(gb.ppu().lyc_match());
        CHECK_EQ(int(gb.read(0xFF41) & 0x07), 0x04);
        // Re-enable with LYC=5: comparison restarts at LY=0 -> flag cleared.
        gb.write(0xFF40, 0x91);
        CHECK(gb.ppu().lcd_enabled());
        CHECK_EQ(int(gb.ppu().line()), 0);
        CHECK_EQ(int(gb.ppu().dot()), 0);
        CHECK_EQ(int(gb.ppu().mode()), 2);
        CHECK(!gb.ppu().lyc_match());
        CHECK(gb.ppu().lcd_first_frame());
        CHECK(!gb.ppu().stat_irq_delay_pending());
        CHECK_EQ(gb.ppu().stat_irq_delay_dots(), 0);
        // First-line hidden scan: STAT reads mode 0, no mode-2 IRQ; a STAT
        // write during the hidden scan is suppressed (no spurious IRQ).
        CHECK(gb.ppu().first_line_scan());
        CHECK_EQ(int(gb.read(0xFF41) & 0x07), 0x00);
        CHECK((gb.read(0xFF0F) & 0x02) == 0);
        gb.write(0xFF41, 0x00);
        CHECK((gb.read(0xFF0F) & 0x02) == 0);
        // First frame after LCD-on is blank.
        for (int i = 0; i < 160 * 144; ++i) {
            CHECK_EQ(gb.ppu().framebuffer()[i], kWhite);
        }
        // Model mode timing for line 0: internal scan [0,80) hidden (STAT
        // reads mode 0, no mode-2 IRQ, OAM/VRAM open), mode 3 [80,252),
        // mode 0 [252,454); DMG first line is 454 dots (Mooneye lcdon_timing-GS).
        gb.ppu().tick(80);
        CHECK_EQ(int(gb.ppu().line()), 0);
        CHECK_EQ(int(gb.ppu().dot()), 80);
        CHECK_EQ(int(gb.ppu().mode()), 3);
        gb.ppu().tick(172);
        CHECK_EQ(int(gb.ppu().dot()), 252);
        CHECK_EQ(int(gb.ppu().mode()), 0);
        gb.ppu().tick(202);
        CHECK_EQ(int(gb.ppu().line()), 1);
        CHECK_EQ(int(gb.ppu().dot()), 0);
        CHECK_EQ(int(gb.ppu().mode()), 2);
        CHECK_EQ(int(gb.read(0xFF41) & 0x07), 0x02);
    }

    // LCD off during mode 3 and immediate off/on while in mode 3: blocking
    // ends at once, the line counter resets to 0, the pipeline restarts with
    // a blank picture and a full mode-2 phase (no leftover STAT delay).
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom_dmg, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF45, 0x00);
        gb.write(0xFF41, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFF40, 0x91);
        gb.ppu().tick(100);  // dot 100, mode 3
        CHECK_EQ(int(gb.ppu().line()), 0);
        CHECK_EQ(int(gb.ppu().dot()), 100);
        CHECK_EQ(int(gb.ppu().mode()), 3);
        CHECK_EQ(int(gb.read(0xFF41) & 0x03), 0x03);
        gb.write(0x8000, 0x12);  // blocked in mode 3
        CHECK_EQ(int(gb.ppu().read_oam(0x55)), 0xFF);
        CHECK(gb.ppu().lyc_match());
        gb.write(0xFF0F, 0x00);
        gb.write(0xFF40, 0x00);  // off in mode 3
        CHECK(!gb.ppu().lcd_enabled());
        CHECK_EQ(int(gb.ppu().line()), 0);
        CHECK_EQ(int(gb.ppu().dot()), 0);
        CHECK_EQ(int(gb.ppu().mode()), 0);
        CHECK_EQ(int(gb.read(0xFF44)), 0);
        CHECK(gb.ppu().lyc_match());  // flag retained
        CHECK_EQ(int(gb.read(0xFF41)), 0x84);
        CHECK((gb.read(0xFF0F) & 0x02) == 0);
        gb.write(0x8000, 0x34);
        CHECK_EQ(int(gb.read(0x8000)), 0x34);  // VRAM free
        gb.ppu().write_oam(0x55, 0x42);
        CHECK_EQ(int(gb.read(0xFE55)), 0x42);  // OAM free
        // STAT write off-state: no quirk, no IRQ.
        gb.write(0xFF41, 0x78);
        CHECK_EQ(int(gb.read(0xFF41)), 0xFC);
        CHECK((gb.read(0xFF0F) & 0x02) == 0);
        gb.write(0xFF41, 0x00);
        // Immediate re-enable in the very next write, no ticks between.
        gb.write(0xFF40, 0x91);
        CHECK(gb.ppu().lcd_enabled());
        CHECK_EQ(int(gb.ppu().line()), 0);
        CHECK_EQ(int(gb.ppu().dot()), 0);
        CHECK_EQ(int(gb.ppu().mode()), 2);
        CHECK(gb.ppu().lyc_match());
        CHECK(gb.ppu().lcd_first_frame());
        CHECK(!gb.ppu().stat_irq_delay_pending());
        for (int i = 0; i < 160 * 144; ++i) {
            if (gb.ppu().framebuffer()[i] != kWhite) {
                CHECK_EQ(gb.ppu().framebuffer()[i], kWhite);
            }
        }
        // Full clean line-0 phase sequence after the immediate re-enable.
        gb.ppu().tick(79);
        CHECK_EQ(int(gb.ppu().mode()), 2);
        gb.ppu().tick(1);
        CHECK_EQ(int(gb.ppu().dot()), 80);
        CHECK_EQ(int(gb.ppu().mode()), 3);
        CHECK_EQ(int(gb.ppu().line()), 0);
        gb.ppu().tick(172);
        CHECK_EQ(int(gb.ppu().dot()), 252);
        CHECK_EQ(int(gb.ppu().mode()), 0);
        gb.ppu().tick(202);
        CHECK_EQ(int(gb.ppu().line()), 1);
        CHECK_EQ(int(gb.ppu().dot()), 0);
        CHECK_EQ(int(gb.ppu().mode()), 2);
    }

    // Test ROM on hardware: mode-2 and mode-3 off, STAT/LYC writes off,
    // immediate off/on in mode 3.
    CHECK_MSG(!rom_test.empty(),
              "run `make roms` first (lcd_off_edge_round30_test.gb missing)");
    if (rom_test.empty()) return;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom_test, &error), error);
    CHECK(!gb.hardware_cgb());
    CHECK(run_until_serial(gb, "LCO30OK", 60));
    CHECK_MSG(serial_string(gb).find("LCO30NO") == std::string::npos, serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
}

// ---------------------------------------------------------------------------
// 5. Save-state GB27 v4 and legacy loads
// ---------------------------------------------------------------------------

GB_TEST(round30_save_state_v4_mid_stop_and_legacy) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!cgb_rom.empty() && !dmg_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty() || dmg_rom.empty()) return;
    std::string error;

    // Build a mid-STOP CGB state with a real pending interrupt while halted:
    // the armed external-clock serial port is completed by a host byte during
    // STOP (SIO external clock keeps working in STOP, round 40) -> IF serial
    // set, CPU stays in STOP until a joypad edge (legacy wake-mask byte 0).
    // Double speed makes the APU clock phase non-zero as well.
    GameBoy gb;
    CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
    gb.write(0xFF40, 0x00);
    gb.write(0xFF41, 0x00);
    gb.write(0xFF0F, 0x00);
    gb.write(0xFFFF, 0x00);
    gb.write(0xFF00, 0x00);
    power_apu(gb.apu());
    start_ch1(gb.apu());
    gb.write(0xFF40, 0x91);
    for (int i = 0; i < 10; ++i) gb.tick();
    // Enter CGB double speed first.
    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    CHECK(gb.stop_waiting());
    CHECK(gb.double_speed());
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
    CHECK(!gb.stop_waiting());
    gb.write(0xFF40, 0x00);  // LCD off: no PPU VBlank IRQ during STOP
    gb.write(0xFF00, 0x00);
    gb.write(0xFFFF, 0x08);  // IE serial
    gb.write(0xFF01, 0x55);
    gb.write(0xFF02, 0x80);  // external-clock serial armed before STOP
    gb.cpu_stop();           // low-power STOP, double speed, CGB
    CHECK(gb.stop_halted());
    CHECK(!gb.stop_waiting());
    CHECK_EQ(gb.stop_wake_irq_mask(), 0);
    CHECK(gb.serial_send_byte(0xAA));  // SIO external clock shifts in STOP
    CHECK_EQ(int(gb.pending_interrupts()), 0x08);
    CHECK_EQ(int(gb.stop_wake_irq_mask()), 0);  // R37: mask is never set
    CHECK_EQ(int(gb.pending_interrupts()), 0x08);
    CHECK(gb.stop_halted());  // serial IF does not wake STOP, CPU still halted
    const std::vector<uint8_t> blob = gb.save_state();
    CHECK_EQ(blob.size() > 0, true);
    size_t start = 0;
    uint32_t len = 0, ver = 0;
    char tag[4] = {};
    CHECK(find_extension(blob, start, len, &ver, tag));
    CHECK(std::memcmp(tag, "GB27", 4) == 0);
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
    CHECK_EQ(len, uint32_t(27139));
    const size_t payload = start + 12;
    CHECK_EQ(int(blob[payload + len - 5 - 12809 - 112]), int(gb.apu().clock_phase()));  // R29 phase
    CHECK_EQ(int(blob[payload + len - 5 - 12809 - 111]), 0);  // R30 STOP wake mask (legacy, always 0)
    CHECK_EQ(int(blob[payload + len - 5 - 12809 - 110]), 2);     // R31 CGB revision E
    for (int i = 0; i < 96; ++i) CHECK_EQ(int(blob[payload + len - 5 - 12809 - 109 + i]), 0);  // extra OAM
    CHECK_EQ(int(blob[payload + len - 5 - 12809 - 13]), 0);      // R33 Timer cycle-B byte
    CHECK_EQ(int(blob[payload + len - 5 - 12809 - 10]), 0);      // R36 CGB STOP lock byte
    CHECK_EQ(int(blob[payload + len - 5 - 12809 - 9]), 0);      // R43 OAM DMA restart flag

    // Full round-trip: reload restores the halted state and the mask byte.
    GameBoy copy;
    CHECK_MSG(copy.load_rom(cgb_rom, &error), error);
    CHECK_MSG(copy.load_state(blob, &error), error);
    CHECK(copy.save_state() == blob);
    CHECK(copy.stop_halted());
    CHECK(copy.double_speed());
    CHECK_EQ(int(copy.stop_wake_irq_mask()), 0);
    CHECK_EQ(int(copy.pending_interrupts()), 0x08);
    CHECK_EQ(int(copy.apu().clock_phase()), int(gb.apu().clock_phase()));

    // GB27 v3 (no STOP mask byte) loads and resets only the mask; phase and
    // all earlier fields survive.
    const std::vector<uint8_t> v3 = to_gb27_version(blob, 3);
    CHECK(!v3.empty());
    {
        size_t s = 0;
        uint32_t l = 0, v = 0;
        char t[4] = {};
        CHECK(find_extension(v3, s, l, &v, t));
        CHECK_EQ(v, 3u);
        CHECK_EQ(l, 8352u + 5855u + 6u + 1u);
    }
    // Old states could have a non-zero mask byte (e.g. 0x08). It still loads
    // and round-trips as a field, but no longer wakes STOP.
    std::vector<uint8_t> old_mask_blob = blob;
    old_mask_blob[payload + len - 5 - 12809 - 111] = 0x08;
    reseal(old_mask_blob);
    GameBoy legacy3;
    CHECK_MSG(legacy3.load_rom(cgb_rom, &error), error);
    CHECK_MSG(legacy3.load_state(old_mask_blob, &error), error);
    CHECK_EQ(int(legacy3.stop_wake_irq_mask()), 0x08);
    CHECK(legacy3.stop_halted());
    for (int i = 0; i < 20; ++i) {
        CHECK_EQ(legacy3.step_instruction(), 4);
        CHECK(legacy3.stop_halted());  // old mask bit 0x08 does not wake STOP
    }
    CHECK_MSG(legacy3.load_state(v3, &error), error);
    CHECK_EQ(int(legacy3.stop_wake_irq_mask()), 0);
    CHECK(legacy3.stop_halted());
    CHECK_EQ(int(legacy3.apu().clock_phase()), int(gb.apu().clock_phase()));
    const std::vector<uint8_t> resaved3 = legacy3.save_state();
    CHECK(find_extension(resaved3, start, len, &ver, tag));
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
    CHECK_EQ(int(resaved3[start + 12 + len - 5 - 12809 - 111]), 0);  // STOP mask reset
    CHECK_EQ(int(resaved3[start + 12 + len - 5 - 12809 - 110]), 2);  // revision defaults to E
    CHECK_EQ(int(resaved3[start + 12 + len - 5 - 12809 - 112]), int(gb.apu().clock_phase()));
    // Same state except the mask byte and the round-45 tick_count_ field
    // (legacy v3 load resets tick_count_ to 0, so its re-save writes zeros).
    CHECK_EQ(resaved3.size(), blob.size());
    for (size_t i = 0; i < blob.size(); ++i) {
        if (i == payload + len - 5 - 12809 - 111) continue;
        // tick_count_ field + trailer + checksum differ (legacy resets the tick).
        if (i >= blob.size() - 12 - 5 - 12809 - 8 && i < blob.size() - 12 - 5 - 12809) continue;
        if (i >= blob.size() - 12) continue;
        if (resaved3[i] != blob[i]) {
            CHECK_EQ(int(resaved3[i]), int(blob[i]));
        }
    }

    // GB27 v2 (no R29 phase, no R30 mask): mask and phase reset.
    const std::vector<uint8_t> v2 = to_gb27_version(blob, 2);
    CHECK(!v2.empty());
    {
        size_t s = 0;
        uint32_t l = 0, v = 0;
        char t[4] = {};
        CHECK(find_extension(v2, s, l, &v, t));
        CHECK_EQ(v, 2u);
        CHECK_EQ(l, 8352u + 5855u + 6u);
    }
    GameBoy legacy2;
    CHECK_MSG(legacy2.load_rom(cgb_rom, &error), error);
    CHECK_MSG(legacy2.load_state(blob, &error), error);
    CHECK_MSG(legacy2.load_state(v2, &error), error);
    CHECK_EQ(int(legacy2.stop_wake_irq_mask()), 0);
    CHECK_EQ(int(legacy2.apu().clock_phase()), 0);
    CHECK(legacy2.stop_halted());

    // GB27 v1 (no R28 tail, phase or mask) still loads.
    const std::vector<uint8_t> v1 = to_gb27_version(blob, 1);
    CHECK(!v1.empty());
    {
        size_t s = 0;
        uint32_t l = 0, v = 0;
        char t[4] = {};
        CHECK(find_extension(v1, s, l, &v, t));
        CHECK_EQ(v, 1u);
        CHECK_EQ(l, 8352u + 5855u);
    }
    GameBoy legacy1;
    CHECK_MSG(legacy1.load_rom(cgb_rom, &error), error);
    CHECK_MSG(legacy1.load_state(blob, &error), error);
    CHECK_MSG(legacy1.load_state(v1, &error), error);
    CHECK_EQ(int(legacy1.stop_wake_irq_mask()), 0);
    CHECK_EQ(int(legacy1.apu().clock_phase()), 0);
    CHECK(legacy1.stop_halted());

    // GB23/v1 and pre-extension v5 states still load and reset the mask.
    const std::vector<uint8_t> gb23 = make_gb23_state(blob);
    CHECK(!gb23.empty());
    {
        GameBoy old23;
        CHECK_MSG(old23.load_rom(cgb_rom, &error), error);
        CHECK_MSG(old23.load_state(blob, &error), error);
        CHECK_MSG(old23.load_state(gb23, &error), error);
        CHECK_EQ(int(old23.stop_wake_irq_mask()), 0);
        CHECK(old23.stop_halted());  // CPU stop state comes from the main body
        CHECK_EQ(int(old23.apu().clock_phase()), 0);
    }
    const std::vector<uint8_t> v5 = strip_extension(blob);
    CHECK(!v5.empty());
    {
        GameBoy old5;
        CHECK_MSG(old5.load_rom(cgb_rom, &error), error);
        CHECK_MSG(old5.load_state(blob, &error), error);
        CHECK_MSG(old5.load_state(v5, &error), error);
        CHECK_EQ(int(old5.stop_wake_irq_mask()), 0);
        CHECK(old5.stop_halted());
    }
    const std::vector<uint8_t> fixture = read_file("tests/fixtures/round12_v5_state.bin");
    CHECK_MSG(!fixture.empty(), "round12_v5_state.bin fixture missing");
    if (!fixture.empty()) {
        GameBoy old12;
        CHECK_MSG(old12.load_rom(dmg_rom, &error), error);
        CHECK_MSG(old12.load_state(fixture, &error), error);
        CHECK_EQ(int(old12.stop_wake_irq_mask()), 0);
    }

    // 300-frame exact round-trip from the mid-STOP state: both stay halted on
    // the pending serial IF until a joypad edge wakes them, then stay
    // byte-identical.
    GameBoy a, b;
    CHECK_MSG(a.load_rom(cgb_rom, &error), error);
    CHECK_MSG(a.load_state(blob, &error), error);
    CHECK_MSG(b.load_rom(cgb_rom, &error), error);
    CHECK_MSG(b.load_state(blob, &error), error);
    a.step_instruction();
    b.step_instruction();
    CHECK(a.stop_halted());  // pending serial IF does not wake STOP
    CHECK(b.stop_halted());
    a.set_buttons(buttons::kA);
    b.set_buttons(buttons::kA);
    a.step_instruction();
    b.step_instruction();
    CHECK(!a.stop_halted());
    CHECK(!b.stop_halted());
    CHECK_EQ(int(a.stop_wake_irq_mask()), 0);
    for (int i = 0; i < 300; ++i) {
        a.run_frame();
        b.run_frame();
    }
    CHECK(a.save_state() == b.save_state());
    CHECK(std::memcmp(a.framebuffer(), b.framebuffer(),
                      160 * 144 * sizeof(uint32_t)) == 0);
    CHECK_EQ(a.audio_samples().size(), b.audio_samples().size());
}
