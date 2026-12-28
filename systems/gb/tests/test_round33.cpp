// Round 33: close the five open round-32 model points with sources, and add
// one new accuracy area: timer write timing during the overflow window.
//
// Sources checked:
//  - Pan Docs "OAM Corruption Bug" (read/write row corruption, 20 rows, read
//    during increase/decrease exception) and "Accessing VRAM and OAM"
//    (blocked reads: undefined data, typically $FF).
//  - SameBoy Core/memory.c (GB_trigger_oam_bug(_read), read_high_memory,
//    read_vram, write_oam, GB_hdma_run), Core/display.c (mode-2 scan,
//    accessed_oam_row incl. 0xA0), Core/sm83_cpu.c stop() + Core/timing.c
//    (speed_switch_halt_countdown = 0x20008 T-cycles = 32770 M-cycles,
//    four-T-cycle TIMA reload state).
//  - Pan Docs "Timer Obscure Behaviour" (overflow cycles A/B, TIMA/TMA write
//    rules 1-3, DIV/TAC edges) and Mooneye tima_reload /
//    tima_write_reloading / tma_write_reloading / rapid_toggle values
//    ($FF/$00/$FE sequence, pre-A write $7F -> $80, cycle-B writes).
//
// Round 33 decisions: Pan Docs governs the OAM corruption rows and blocked
// read value; SameBoy's base[-4] previous-row write, secondary/tertiary/
// quaternary read variants, 0xA0 sentinel and display_state == 22 VRAM paths
// are explicitly rejected. HDMA/OAM alias and the 32770 pause stay SameBoy
// model values. Link delay 8 T stays an explicit Schätzung/estimate.
// Round 45: unarmed external clock edges (SC.7 = 0) are ignored per Pan Docs
// and SameBoy GB_serial_set_data_bit, not buffered.
#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/ppu.hpp"
#include "polycore/gb/serial.hpp"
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

uint16_t word_at(const std::vector<uint8_t>& m, int off) {
    return uint16_t(uint16_t(m[size_t(off)]) | (uint16_t(m[size_t(off + 1)]) << 8));
}

void put_word(std::vector<uint8_t>& m, int off, uint16_t v) {
    m[size_t(off)] = uint8_t(v & 0xFF);
    m[size_t(off + 1)] = uint8_t(v >> 8);
}

uint16_t unaligned_word(const std::vector<uint8_t>& m, int off) {
    return uint16_t(uint16_t(m[size_t(off)]) | (uint16_t(m[size_t(off + 1)]) << 8));
}

// Pan Docs read corruption of one row: word0 = prev.word0 | (cur.word0 &
// prev.word2), bytes 2..7 copied from the preceding row, preceding row kept.
std::vector<uint8_t> pan_docs_read(std::vector<uint8_t> m, int row) {
    if (row < 1 || row > 19) return m;
    const int base = row * 8;
    const int prev = base - 8;
    const uint16_t a = word_at(m, base);
    const uint16_t b = word_at(m, prev);
    const uint16_t c = word_at(m, prev + 4);
    put_word(m, base, uint16_t(b | (a & c)));
    for (int i = 2; i < 8; ++i) m[size_t(base + i)] = m[size_t(prev + i)];
    return m;
}

// SameBoy standard read branch, including base[-4] (preceding row word0).
std::vector<uint8_t> sameboy_standard_read(std::vector<uint8_t> m, int row) {
    const int base = row * 8;
    const uint16_t a = word_at(m, base);
    const uint16_t b = word_at(m, base - 8);
    const uint16_t c = word_at(m, base - 4);
    const uint16_t value = uint16_t(b | (a & c));
    put_word(m, base - 8, value);
    put_word(m, base, value);
    for (int i = 0; i < 8; ++i) m[size_t(base + i)] = m[size_t(base - 8 + i)];
    return m;
}

// SameBoy secondary read corruption (row offset & 0x18 == 0x10).
std::vector<uint8_t> sameboy_secondary_read(std::vector<uint8_t> m, int off) {
    if (off >= 0x98) return m;
    const uint16_t a = word_at(m, off - 16);
    const uint16_t b = word_at(m, off - 8);
    const uint16_t c = word_at(m, off);
    const uint16_t d = word_at(m, off - 4);
    put_word(m, off - 8, uint16_t((b & (a | c | d)) | (a & c & d)));
    for (int i = 0; i < 8; ++i) m[size_t(off - 16 + i)] = m[size_t(off - 8 + i)];
    for (int i = 0; i < 8; ++i) m[size_t(off + i)] = m[size_t(off - 8 + i)];
    return m;
}

// SameBoy tertiary read_1 corruption (row offset & 0x18 == 0x00, row 0x20).
std::vector<uint8_t> sameboy_tertiary_read1(std::vector<uint8_t> m, int off) {
    if (off >= 0x98) return m;
    const uint16_t a = word_at(m, off);
    const uint16_t b = word_at(m, off - 4);
    const uint16_t c = word_at(m, off - 8);
    const uint16_t d = word_at(m, off - 16);
    const uint16_t e = word_at(m, off - 32);
    put_word(m, off - 8, uint16_t(c | (a & b & d & e)));
    for (int i = 0; i < 8; ++i) {
        m[size_t(off - 16 + i)] = m[size_t(off - 8 + i)];
        m[size_t(off - 32 + i)] = m[size_t(off - 8 + i)];
    }
    for (int i = 0; i < 8; ++i) m[size_t(off + i)] = m[size_t(off - 8 + i)];
    return m;
}

// SameBoy quaternary DMG read corruption (row 0x40).
std::vector<uint8_t> sameboy_quaternary_read(std::vector<uint8_t> m, int off) {
    if (off >= 0x98) return m;
    (void)word_at(m, 0);  // a = *(uint16_t *)oam is unused by the DMG formula
    const uint16_t b = word_at(m, off);                   // base[0]
    const uint16_t c = word_at(m, off - 4);               // base[-2]
    const uint16_t d = unaligned_word(m, off - 6);        // base[-3]
    const uint16_t e = word_at(m, off - 8);               // base[-4]
    const uint16_t f = unaligned_word(m, off - 14);       // base[-7]
    const uint16_t g = word_at(m, off - 16);              // base[-8]
    const uint16_t h = word_at(m, off - 32);              // base[-16]
    put_word(m, off - 8,
             uint16_t((e & (h | g | (~d & f) | c | b)) | (c & g & h)));
    for (int i = 0; i < 8; ++i) {
        m[size_t(off - 16 + i)] = m[size_t(off - 8 + i)];
        m[size_t(off - 32 + i)] = m[size_t(off - 8 + i)];
    }
    for (int i = 0; i < 8; ++i) m[size_t(off + i)] = m[size_t(off - 8 + i)];
    return m;
}

// SameBoy accessed_oam_row == 0xA0 read branch for $FE00 (DMG family case 0).
std::vector<uint8_t> sameboy_a0_read(std::vector<uint8_t> m, int addr_off) {
    const int target = (addr_off & 7) | 0x98;
    const uint16_t a = word_at(m, 0x9C);
    const uint16_t b = word_at(m, target);
    const uint16_t c = word_at(m, addr_off & 0xF8);
    uint16_t value = b;
    switch (addr_off & 7) {
        case 0:
        case 1:
            value = uint16_t((a & b) | (a & c) | (b & c));  // DMG family
            break;
        case 2:
        case 3: {
            const uint16_t c2 = word_at(m, addr_off & 0xFE);
            value = uint16_t((a & b) | (a & c2) | (b & c2));
            break;
        }
        case 4:
        case 5:
            break;
        default:
            value = uint16_t(b | (a & c));
            break;
    }
    put_word(m, target, value);
    for (int i = 0; i < 8; ++i) m[size_t((addr_off & 0xF8) + i)] = m[size_t(0x98 + i)];
    return m;
}

std::vector<uint8_t> pattern_oam() {
    std::vector<uint8_t> pattern(0xA0);
    for (int i = 0; i < 0xA0; ++i) pattern[size_t(i)] = uint8_t((i * 7 + 0x21) & 0xFF);
    return pattern;
}

std::vector<uint8_t> read_all_oam(GameBoy& gb) {
    std::vector<uint8_t> m(0xA0);
    for (int i = 0; i < 0xA0; ++i) m[size_t(i)] = uint8_t(gb.read(uint16_t(0xFE00 + i)));
    return m;
}

void load_dmg_with_oam(GameBoy& gb, const std::vector<uint8_t>& rom,
                       const std::vector<uint8_t>& pattern, std::string* error) {
    CHECK_MSG(gb.load_rom(rom, error), *error);
    gb.write(0xFF40, 0x00);
    gb.write(0xFF00, 0x00);
    gb.write(0xFF0F, 0x00);
    gb.write(0xFFFF, 0x00);
    for (int i = 0; i < 0xA0; ++i) {
        gb.write(uint16_t(0xFE00 + i), pattern[size_t(i)]);
    }
}

void to_line1_mode2_dot(GameBoy& gb, int dot) {
    gb.write(0xFF40, 0x91);  // LCD on, first DMG line
    gb.ppu().tick(454);
    CHECK_EQ(int(gb.ppu().line()), 1);
    if (dot > 0) gb.ppu().tick(dot);
    CHECK_EQ(int(gb.ppu().dot()), dot);
    CHECK_EQ(int(gb.ppu().mode()), 2);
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

bool find_gb27(const std::vector<uint8_t>& blob, size_t& start, uint32_t& len,
               uint32_t& ver) {
    if (blob.size() < 40) return false;
    const size_t end = blob.size() - 12;
    for (size_t i = end - 12;; --i) {
        if (std::memcmp(blob.data() + i, "GB27", 4) == 0) {
            uint32_t v = 0, l = 0;
            std::memcpy(&v, blob.data() + i + 4, 4);
            std::memcpy(&l, blob.data() + i + 8, 4);
            if (v >= 1 && v <= 12 && i + 12 + size_t(l) == end) {
                start = i;
                len = l;
                ver = v;
                return true;
            }
        }
        if (i <= 16) break;
    }
    return false;
}

// Rewrites the current GB27 state as a legacy v5 block by dropping the
// round-33 Timer cycle-B byte and the later tail bytes.
std::vector<uint8_t> to_gb27_v5(const std::vector<uint8_t>& blob) {
    size_t start = 0;
    uint32_t len = 0, ver = 0;
    if (!find_gb27(blob, start, len, ver) || ver < 6 || ver > 12) return {};
    const uint32_t drop = (ver >= 12 ? 5u : 0u) + (ver >= 11 ? 12809u : 0u) + (ver >= 10 ? 8u : 0u) + (ver >= 9 ? 1u : 0u) +
                          (ver >= 8 ? 1u : 0u) + (ver >= 7 ? 2u : 0u) +
                          1u;  // v10 tick field + v9/v8/v7 tail + Timer byte
    if (len < drop) return {};
    const uint32_t new_len = len - drop;
    const size_t end = blob.size() - 12;
    const size_t payload = start + 12;
    std::vector<uint8_t> out;
    out.insert(out.end(), blob.begin(), blob.begin() + std::ptrdiff_t(start));
    out.insert(out.end(), "GB27", "GB27" + 4);
    out.push_back(5);
    for (int i = 0; i < 3; ++i) out.push_back(0);
    for (int i = 0; i < 4; ++i) out.push_back(uint8_t((new_len >> (i * 8)) & 0xFF));
    out.insert(out.end(), blob.begin() + std::ptrdiff_t(payload),
               blob.begin() + std::ptrdiff_t(payload + new_len));
    out.insert(out.end(), blob.begin() + std::ptrdiff_t(end),
               blob.begin() + std::ptrdiff_t(blob.size() - 4));
    for (int i = 0; i < 4; ++i) out.push_back(0);
    reseal(out);
    return out;
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. base[-4]: Pan Docs governs; preceding row stays untouched
// ---------------------------------------------------------------------------

GB_TEST(round33_oam_read_previous_row_untouched_pan_docs) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first");
    if (rom.empty()) return;
    std::string error;
    const std::vector<uint8_t> pattern = pattern_oam();

    // Row 3 is scanned in dots 12..15. Pan Docs read corruption leaves row 2
    // (the preceding row) unchanged; SameBoy's standard branch also assigns
    // the glitched word to base[-4] = row 2 word 0.
    GameBoy gb;
    load_dmg_with_oam(gb, rom, pattern, &error);
    to_line1_mode2_dot(gb, 12);
    CHECK_EQ(int(gb.read(0xFE00)), 0xFF);  // blocked read still returns $FF
    gb.write(0xFF40, 0x00);
    const std::vector<uint8_t> actual = read_all_oam(gb);
    const std::vector<uint8_t> expected = pan_docs_read(pattern, 3);
    const std::vector<uint8_t> sameboy = sameboy_standard_read(pattern, 3);
    for (int i = 0; i < 0xA0; ++i) {
        CHECK_EQ(int(actual[size_t(i)]), int(expected[size_t(i)]));
    }
    CHECK(actual != sameboy);
    // Preceding row word 0 keeps its original value.
    CHECK_EQ(int(actual[16]), int(pattern[16]));
    CHECK_EQ(int(actual[17]), int(pattern[17]));
    const uint16_t glitch = uint16_t(word_at(pattern, 16) |
                                     (word_at(pattern, 24) & word_at(pattern, 20)));
    CHECK(glitch != word_at(pattern, 16));
    CHECK_EQ(int(sameboy[16]), int(glitch & 0xFF));
    CHECK_EQ(int(sameboy[17]), int(glitch >> 8));
    // Current row word 0 carries the Pan Docs formula and bytes 2..7 copy
    // the preceding row.
    const uint16_t expected_word = uint16_t(word_at(pattern, 16) |
                                            (word_at(pattern, 24) & word_at(pattern, 20)));
    CHECK_EQ(int(word_at(actual, 24)), int(expected_word));
    for (int i = 2; i < 8; ++i) {
        CHECK_EQ(int(actual[size_t(24 + i)]), int(pattern[size_t(16 + i)]));
    }
}

// ---------------------------------------------------------------------------
// 2. Blocked read value ($FF) and rejected SameBoy row variants
// ---------------------------------------------------------------------------

GB_TEST(round33_blocked_read_value_and_row_variants_rejected) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first");
    if (rom.empty()) return;
    std::string error;
    const std::vector<uint8_t> pattern = pattern_oam();

    // Row 2 (dot 8, offset 0x10): SameBoy would use the secondary read
    // corruption and also rewrite row 0/row 1. Pan Docs single read formula
    // is applied to row 2; row 0/1 and all other rows stay untouched.
    {
        GameBoy gb;
        load_dmg_with_oam(gb, rom, pattern, &error);
        to_line1_mode2_dot(gb, 8);
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);
        gb.write(0xFF40, 0x00);
        const std::vector<uint8_t> actual = read_all_oam(gb);
        const std::vector<uint8_t> expected = pan_docs_read(pattern, 2);
        for (int i = 0; i < 0xA0; ++i) {
            CHECK_EQ(int(actual[size_t(i)]), int(expected[size_t(i)]));
        }
        const std::vector<uint8_t> secondary = sameboy_secondary_read(pattern, 0x10);
        CHECK(actual != secondary);
        CHECK_EQ(int(actual[0]), int(pattern[0]));
        CHECK_EQ(int(actual[8]), int(pattern[8]));
    }

    // Row 4 (dot 16, offset 0x20): SameBoy tertiary_read_1 would corrupt the
    // preceding row word and copy it into rows 0 and 2; rejected.
    {
        GameBoy gb;
        load_dmg_with_oam(gb, rom, pattern, &error);
        to_line1_mode2_dot(gb, 16);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xFF);
        gb.write(0xFF40, 0x00);
        const std::vector<uint8_t> actual = read_all_oam(gb);
        const std::vector<uint8_t> expected = pan_docs_read(pattern, 4);
        for (int i = 0; i < 0xA0; ++i) {
            CHECK_EQ(int(actual[size_t(i)]), int(expected[size_t(i)]));
        }
        const std::vector<uint8_t> tertiary = sameboy_tertiary_read1(pattern, 0x20);
        CHECK(actual != tertiary);
        CHECK_EQ(int(actual[0]), int(pattern[0]));
        CHECK_EQ(int(actual[16]), int(pattern[16]));
    }

    // Row 8 (dot 32, offset 0x40): SameBoy quaternary DMG formula (including
    // its unaligned base[-3]/base[-7] words) would corrupt rows 4/6 and 8;
    // rejected in favour of the Pan Docs formula.
    {
        GameBoy gb;
        load_dmg_with_oam(gb, rom, pattern, &error);
        to_line1_mode2_dot(gb, 32);
        CHECK_EQ(int(gb.read(0xFE9F)), 0xFF);
        gb.write(0xFF40, 0x00);
        const std::vector<uint8_t> actual = read_all_oam(gb);
        const std::vector<uint8_t> expected = pan_docs_read(pattern, 8);
        for (int i = 0; i < 0xA0; ++i) {
            CHECK_EQ(int(actual[size_t(i)]), int(expected[size_t(i)]));
        }
        const std::vector<uint8_t> quaternary = sameboy_quaternary_read(pattern, 0x40);
        CHECK(actual != quaternary);
        CHECK_EQ(int(actual[32]), int(pattern[32]));
        CHECK_EQ(int(actual[48]), int(pattern[48]));
    }

    // Blocked VRAM read in mode 3 returns the Pan Docs typical value $FF and
    // does not leak the stored VRAM byte. SameBoy's display_state == 22
    // variants (0 or bank-remapped reads, "TODO: verify") are rejected.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        gb.write(0x8000, 0x5A);
        gb.write(0x8123, 0xC3);
        gb.write(0xFF40, 0x91);
        gb.ppu().tick(454);
        gb.ppu().tick(80);
        CHECK_EQ(int(gb.ppu().mode()), 3);
        CHECK_EQ(int(gb.read(0x8000)), 0xFF);
        CHECK_EQ(int(gb.read(0x8123)), 0xFF);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x0000)), 0x5A);
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x0123)), 0xC3);
        CHECK(gb.read(0x8000) != 0x5A);
        CHECK(gb.read(0x8000) != 0x00);
    }
}

// ---------------------------------------------------------------------------
// 3. 0xA0 sentinel at the end of mode 2: row 19 is scanned normally
// ---------------------------------------------------------------------------

GB_TEST(round33_mode2_last_cycle_row19_not_a0_sentinel) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first");
    if (rom.empty()) return;
    std::string error;
    const std::vector<uint8_t> pattern = pattern_oam();

    // Pan Docs: 20 rows, one per M-cycle. Dots 76..79 are the last M-cycle
    // and scan row 19 (offsets 0x98..0x9F). A blocked read there applies the
    // normal read formula, not SameBoy's internal 0xA0 branch (which would
    // rewrite row 19 word0 with an AND/OR combination and copy row 19 into
    // row 0).
    for (int dot : {76, 79}) {
        GameBoy gb;
        load_dmg_with_oam(gb, rom, pattern, &error);
        to_line1_mode2_dot(gb, dot);
        CHECK_EQ(int(gb.ppu().mode()), 2);
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);
        gb.write(0xFF40, 0x00);
        const std::vector<uint8_t> actual = read_all_oam(gb);
        const std::vector<uint8_t> expected = pan_docs_read(pattern, 19);
        for (int i = 0; i < 0xA0; ++i) {
            CHECK_EQ(int(actual[size_t(i)]), int(expected[size_t(i)]));
        }
        const std::vector<uint8_t> sentinel = sameboy_a0_read(pattern, 0x00);
        CHECK(actual != sentinel);
        // Row 0 is not overwritten by row 19 (SameBoy's 0xA0 branch does).
        for (int i = 0; i < 8; ++i) {
            CHECK_EQ(int(actual[size_t(i)]), int(pattern[size_t(i)]));
        }
        const uint16_t a = word_at(pattern, 0x9C);
        const uint16_t b = word_at(pattern, 0x98);
        const uint16_t c = word_at(pattern, 0x00);
        const uint16_t sentinel_word = uint16_t((a & b) | (a & c) | (b & c));
        CHECK_EQ(int(word_at(sentinel, 0x98)), int(sentinel_word));
    }
}

// ---------------------------------------------------------------------------
// 4. HDMA/OAM alias: SameBoy model value, positive and negative phases
// ---------------------------------------------------------------------------

GB_TEST(round33_hdma_alias_model_value_reconfirmed) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty()) return;
    std::string error;

    auto load_cgb = [&](GameBoy& gb, int revision) {
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        CHECK(gb.is_cgb());
        CHECK_MSG(gb.set_cgb_revision(revision, &error), error);
        gb.write(0xFF40, 0x00);
        gb.write(0xFF00, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
    };
    auto fill = [&](GameBoy& gb, uint16_t src, int count, uint8_t base) {
        for (int i = 0; i < count; ++i) gb.write(uint16_t(src + i), uint8_t(base + i));
    };
    auto start_pair = [&](GameBoy& gb, uint16_t src) {
        gb.write(0xFF51, uint8_t(src >> 8));
        gb.write(0xFF52, uint8_t(src & 0xFF));
        gb.write(0xFF53, 0x98);
        gb.write(0xFF54, 0x00);
        gb.write(0xFF55, 0x80);  // 1 block, HBlank HDMA
        gb.write(0xFF46, 0xC2);  // OAM DMA at the same time
        gb.tick();               // setup M-cycle
        CHECK(gb.oam_dma_active());
    };
    auto finish_oam_dma = [&](GameBoy& gb) {
        for (int i = 0; i < 180; ++i) gb.tick();
        CHECK(!gb.oam_dma_active());
    };

    // Positive: rev D, normal speed, source low byte >= 0xA0. Only even HDMA
    // bytes (dma_cycles_modulo == 2) alias into extra OAM; negative: odd
    // bytes and OAM 0x00-0x9F must stay untouched, so the phase gate and the
    // '< 0xA0' boundary are both enforced.
    {
        GameBoy gb;
        load_cgb(gb, PPU::kCgbRevisionD);
        fill(gb, 0xC0A0, 16, 0x40);
        fill(gb, 0xC200, 160, 0x80);
        for (int i = 0; i < 0xA0; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        start_pair(gb, 0xC0A0);
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        finish_oam_dma(gb);
        for (int i = 0; i < 16; ++i) {
            const uint8_t exp = ((i & 1) == 0) ? uint8_t(0x40 + i) : 0x00;
            CHECK_EQ(int(gb.read(uint16_t(0xFEA0 + i))), int(exp));
        }
        for (int i = 0; i < 0xA0; ++i) {
            CHECK_EQ(int(gb.read(uint16_t(0xFE00 + i))), int(uint8_t(0x80 + i)));
        }
        CHECK_EQ(int(gb.read(0xFEA1)), 0);
        CHECK_EQ(int(gb.read(0xFEA3)), 0);
    }

    // Negative: rev E ignores the >= 0xA0 alias, so the extra-OAM read
    // pattern stays intact (an implementation without the revision gate
    // would store 0x40 at $FEA0 instead of the pattern value 0xAA).
    {
        GameBoy gb;
        load_cgb(gb, PPU::kCgbRevisionE);
        fill(gb, 0xC0A0, 16, 0x40);
        fill(gb, 0xC200, 160, 0x80);
        for (int i = 0; i < 0xA0; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        start_pair(gb, 0xC0A0);
        for (int i = 0; i < 8; ++i) gb.tick();
        CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
        finish_oam_dma(gb);
        CHECK_EQ(int(gb.read(0xFEA0)), 0xAA);
        CHECK(gb.read(0xFEA0) != 0x40);
        CHECK_EQ(int(gb.read(0xFEB8)), 0xBB);
        CHECK_EQ(int(gb.read(0xFEFF)), 0xFF);
        for (int i = 0; i < 0xA0; ++i) {
            CHECK_EQ(int(gb.read(uint16_t(0xFE00 + i))), int(uint8_t(0x80 + i)));
        }
    }
}

// ---------------------------------------------------------------------------
// 5. 32770-M-cycle speed-switch pause: SameBoy model value, exact boundary
// ---------------------------------------------------------------------------

GB_TEST(round33_stop_pause_32770_model_value) {
    CHECK_EQ(GameBoy::kSpeedSwitchPauseMCycles, 32770);
    CHECK(GameBoy::kSpeedSwitchPauseMCycles != 2050);   // Pan Docs KEY1 text
    CHECK(GameBoy::kSpeedSwitchPauseMCycles != 32768);  // Pan Docs STOP chart

    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty()) return;
    std::string error;

    GameBoy gb;
    CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
    gb.write(0xFF40, 0x00);  // LCD off: no PPU interrupts during the pause
    gb.write(0xFF0F, 0x00);
    gb.write(0xFFFF, 0x00);
    gb.write(0xFF4D, 0x01);  // prepare speed switch
    gb.cpu_stop();
    CHECK(gb.stop_waiting());
    CHECK(gb.stop_switching());
    CHECK(gb.double_speed());
    CHECK_EQ(int(gb.cpu().stop_wait), 32770);

    int steps = 0;
    while (steps < 2050) {
        gb.step_instruction();
        ++steps;
    }
    CHECK(gb.stop_waiting());  // rejects the 2050 M-cycle text
    while (steps < 32768) {
        gb.step_instruction();
        ++steps;
    }
    CHECK(gb.stop_waiting());  // rejects "about 0x20000 T-cycles"
    CHECK_EQ(int(gb.cpu().stop_wait), 2);
    gb.step_instruction();
    ++steps;
    CHECK(gb.stop_waiting());
    CHECK_EQ(int(gb.cpu().stop_wait), 1);
    gb.step_instruction();
    ++steps;
    CHECK(!gb.stop_waiting());
    CHECK(!gb.stop_switching());
    CHECK_EQ(steps, 32770);
}

// ---------------------------------------------------------------------------
// 6. Link cable 8-T delay remains an estimate (8 T vs 0 T)
// ---------------------------------------------------------------------------

GB_TEST(round33_link_delay_remains_estimate) {
    CHECK_EQ(Serial::kDefaultLinkDelay, 8);
    CHECK(Serial::kDefaultLinkDelay != 0);
    CHECK(Serial::kDefaultLinkDelay != 16);

    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!cgb_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty()) return;
    std::string error;

    auto setup_pair = [&](GameBoy& master, GameBoy& slave, bool explicit_zero) {
        CHECK_MSG(master.load_rom(cgb_rom, &error), error);
        CHECK_MSG(slave.load_rom(cgb_rom, &error), error);
        master.write(0xFF40, 0x00);
        slave.write(0xFF40, 0x00);
        master.write(0xFF0F, 0x00);
        slave.write(0xFF0F, 0x00);
        master.write(0xFFFF, 0x00);
        slave.write(0xFFFF, 0x00);
        if (explicit_zero) {
            master.set_serial_cable_delay(0);
            slave.set_serial_cable_delay(0);
        }
        master.connect_serial(slave);
    };
    // Runs one byte and records the master's tick count and the number of
    // loop iterations until both sides are idle.
    auto run_transfer = [&](GameBoy& master, GameBoy& slave, int& m_ticks, int& iterations) {
        master.write(0xFF01, 0xA6);
        slave.write(0xFF01, 0x39);
        slave.write(0xFF02, 0x80);
        master.write(0xFF02, 0x83);  // CGB fast clock at normal speed: 16 T/bit
        m_ticks = 0;
        iterations = 0;
        for (int i = 0; i < 40; ++i) {
            if (!master.serial().transferring() && !slave.serial().transferring()) break;
            if (master.serial().transferring()) {
                master.tick();
                ++m_ticks;
            }
            if (slave.serial().transferring()) slave.tick();
            ++iterations;
        }
        CHECK(!master.serial().transferring());
        CHECK(!slave.serial().transferring());
        CHECK_EQ(int(master.read(0xFF01)), 0x39);
        CHECK_EQ(int(slave.read(0xFF01)), 0xA6);
    };

    // Positive: the default 8-T estimate makes the slave finish one M-cycle
    // after the master (32 vs 33 ticks at 16 T/bit). Negative: a 0-T default
    // would finish both at 32 ticks.
    GameBoy master, slave;
    setup_pair(master, slave, false);
    CHECK_EQ(master.serial_cable_delay(), Serial::kDefaultLinkDelay);
    CHECK_EQ(slave.serial_cable_delay(), Serial::kDefaultLinkDelay);
    int m_ticks = 0, iterations = 0;
    run_transfer(master, slave, m_ticks, iterations);
    CHECK_EQ(m_ticks, 32);
    CHECK_EQ(iterations, 33);
    CHECK(iterations != m_ticks);

    // Explicit 0-T override (host setting, not the default) completes both
    // sides in 32 ticks.
    GameBoy m0, s0;
    setup_pair(m0, s0, true);
    CHECK_EQ(m0.serial_cable_delay(), 0);
    CHECK_EQ(s0.serial_cable_delay(), 0);
    int m0_ticks = 0, iterations0 = 0;
    run_transfer(m0, s0, m0_ticks, iterations0);
    CHECK_EQ(m0_ticks, 32);
    CHECK_EQ(iterations0, 32);
    CHECK(iterations0 != 33);
}

// ---------------------------------------------------------------------------
// 7. New accuracy area: timer write timing in overflow cycles A and B
// ---------------------------------------------------------------------------

GB_TEST(round33_timer_cycle_a_b_write_rules) {
    auto arm = [](Timer& t, uint8_t tma = 0xFE, uint8_t tima = 0xFF) {
        t.write(3, 0x00);
        t.write(2, tma);
        t.write(1, tima);
        t.write(0, 0x00);
        t.write(3, 0x05);  // enabled, bit 3 selected: 16 T per TIMA increment
    };
    auto to_overflow = [](Timer& t) {
        t.tick(16);  // falling edge at counter 16 increments TIMA
        CHECK_EQ(int(t.read(1)), 0x00);
        CHECK(t.reload_pending());       // cycle A
        CHECK(!t.reload_cycle_active());
    };

    // Baseline (Mooneye tima_reload, Pan Docs table): TIMA reads $00 for one
    // M-cycle (cycle A) and the reload to TMA plus IF happen in cycle B.
    {
        TestIrqSink irq;
        Timer t(&irq);
        arm(t);
        to_overflow(t);
        t.tick(3);
        CHECK_EQ(int(t.read(1)), 0x00);
        CHECK(t.reload_pending());
        CHECK_EQ(irq.count, 0);
        t.tick(1);
        CHECK_EQ(int(t.read(1)), 0xFE);
        CHECK(!t.reload_pending());
        CHECK(t.reload_cycle_active());
        CHECK_EQ(irq.count, 1);
        CHECK_EQ(int(irq.bits & 0x04), 0x04);
        t.tick(3);
        CHECK_EQ(int(t.read(1)), 0xFE);
        CHECK(t.reload_cycle_active());
        t.tick(1);
        CHECK_EQ(int(t.read(1)), 0xFE);
        CHECK(!t.reload_cycle_active());
        CHECK_EQ(irq.count, 1);
    }

    // Pan Docs rule 1: a TIMA write in cycle A cancels the reload and IF;
    // the written value stays (rejected old behavior would reload to TMA).
    {
        TestIrqSink irq;
        Timer t(&irq);
        arm(t);
        to_overflow(t);
        t.tick(2);
        CHECK(t.reload_pending());
        t.write(1, 0x7F);
        CHECK_EQ(int(t.read(1)), 0x7F);
        CHECK(!t.reload_pending());
        t.tick(2);
        CHECK_EQ(int(t.read(1)), 0x7F);
        CHECK(t.read(1) != 0xFE);
        CHECK_EQ(irq.count, 0);
        CHECK(!t.reload_cycle_active());
    }

    // TIMA write with one T-cycle left in cycle A also cancels reload + IF.
    {
        TestIrqSink irq;
        Timer t(&irq);
        arm(t);
        to_overflow(t);
        t.tick(3);
        CHECK(t.reload_pending());
        t.write(1, 0x55);
        t.tick(1);
        CHECK_EQ(int(t.read(1)), 0x55);
        CHECK(!t.reload_pending());
        CHECK_EQ(irq.count, 0);
    }

    // Pan Docs rule 2: a TIMA write in cycle B is ignored; TIMA is TMA at
    // the end of the cycle and IF stays set. Negative against the rejected
    // behavior (write accepted, TIMA=$99, no IF).
    {
        TestIrqSink irq;
        Timer t(&irq);
        arm(t);
        to_overflow(t);
        t.tick(4);  // reload tick: cycle B starts
        CHECK_EQ(int(t.read(1)), 0xFE);
        CHECK(t.reload_cycle_active());
        CHECK_EQ(irq.count, 1);
        t.write(1, 0x99);
        CHECK_EQ(int(t.read(1)), 0xFE);
        CHECK(t.read(1) != 0x99);
        t.tick(3);
        CHECK_EQ(int(t.read(1)), 0xFE);
        CHECK(t.reload_cycle_active());
        t.tick(1);
        CHECK_EQ(int(t.read(1)), 0xFE);
        CHECK(!t.reload_cycle_active());
        CHECK_EQ(irq.count, 1);
    }

    // Pan Docs rule 3: a TMA write in cycle B is copied to TIMA in the same
    // cycle (Mooneye tma_write_reloading), and TIMA stays at the new value.
    {
        TestIrqSink irq;
        Timer t(&irq);
        arm(t);
        to_overflow(t);
        t.tick(4);  // cycle B
        CHECK(t.reload_cycle_active());
        t.write(2, 0x77);
        CHECK_EQ(int(t.read(2)), 0x77);
        CHECK_EQ(int(t.read(1)), 0x77);
        t.tick(4);
        CHECK_EQ(int(t.read(1)), 0x77);
        CHECK(!t.reload_cycle_active());
        CHECK_EQ(irq.count, 1);
    }

    // A TMA write during cycle A is only used by the reload at the end of A.
    {
        TestIrqSink irq;
        Timer t(&irq);
        arm(t);
        to_overflow(t);
        t.write(2, 0x66);
        CHECK_EQ(int(t.read(1)), 0x00);
        t.tick(4);
        CHECK_EQ(int(t.read(1)), 0x66);
        CHECK_EQ(irq.count, 1);
    }

    // Mooneye tima_write_reloading: a TIMA write one M-cycle before the
    // overflow increment is accepted and then incremented ($7F -> $80).
    {
        TestIrqSink irq;
        Timer t(&irq);
        arm(t);
        t.tick(12);  // counter 12; increment happens at counter 16
        t.write(1, 0x7F);
        t.tick(4);
        CHECK_EQ(int(t.read(1)), 0x80);
        CHECK(!t.reload_pending());
        CHECK(!t.reload_cycle_active());
        CHECK_EQ(irq.count, 0);
    }

    // Pan Docs: writing DIV or TAC during cycle A does not stop the reload
    // or the IF flag.
    {
        TestIrqSink irq;
        Timer t(&irq);
        arm(t);
        to_overflow(t);
        t.tick(1);
        t.write(0, 0x00);  // DIV reset in cycle A
        CHECK(t.reload_pending());
        t.tick(3);
        CHECK_EQ(int(t.read(1)), 0xFE);
        CHECK_EQ(irq.count, 1);
        CHECK(!t.reload_pending());
    }
    {
        TestIrqSink irq;
        Timer t(&irq);
        arm(t);
        to_overflow(t);
        t.write(3, 0x00);  // TAC disable in cycle A (selected bit is low)
        CHECK(t.reload_pending());
        t.tick(4);
        CHECK_EQ(int(t.read(1)), 0xFE);
        CHECK_EQ(irq.count, 1);
        CHECK(!t.reload_pending());
    }
}

// ---------------------------------------------------------------------------
// 8. Same write rules through the machine bus at M-cycle boundaries
// ---------------------------------------------------------------------------

GB_TEST(round33_timer_write_timing_machine) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first");
    if (rom.empty()) return;
    std::string error;

    auto make_gb = [&](GameBoy& gb, uint8_t tma) {
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFF40, 0x00);  // LCD off
        gb.write(0xFF00, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);  // IE = 0: timer IF never wakes anything
        gb.write(0xFF07, 0x00);  // disable timer
        gb.write(0xFF06, tma);   // TMA
        gb.write(0xFF05, 0xFF);  // TIMA
        gb.write(0xFF04, 0x00);  // DIV = 0, counter = 0
        gb.write(0xFF07, 0x05);  // enabled, bit 3: increment every 16 T
    };
    auto to_overflow = [&](GameBoy& gb) {
        for (int i = 0; i < 4; ++i) gb.tick();  // 16 T: falling edge at M-cycle 4
        CHECK_EQ(int(gb.read(0xFF05)), 0x00);
        CHECK(gb.timer().reload_pending());
    };

    // Cycle A: host/bus write to TIMA cancels reload and IF.
    {
        GameBoy gb;
        make_gb(gb, 0xFE);
        to_overflow(gb);
        gb.write(0xFF05, 0x7F);
        CHECK_EQ(int(gb.read(0xFF05)), 0x7F);
        CHECK(!gb.timer().reload_pending());
        gb.tick();
        CHECK_EQ(int(gb.read(0xFF05)), 0x7F);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0);
    }

    // Cycle B: one M-cycle after the overflow the reload happens; a TIMA
    // write at the start of cycle B is ignored and IF stays set.
    {
        GameBoy gb;
        make_gb(gb, 0xFE);
        to_overflow(gb);
        gb.tick();  // overflow delay expires at T=4: reload + IF, cycle B begins
        CHECK_EQ(int(gb.read(0xFF05)), 0xFE);
        CHECK(gb.timer().reload_cycle_active());
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0x04);
        gb.write(0xFF05, 0x99);
        CHECK_EQ(int(gb.read(0xFF05)), 0xFE);
        gb.tick();
        CHECK_EQ(int(gb.read(0xFF05)), 0xFE);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0x04);
        CHECK(!gb.timer().reload_cycle_active());
    }

    // Cycle B: TMA write is copied to TIMA immediately.
    {
        GameBoy gb;
        make_gb(gb, 0xFE);
        to_overflow(gb);
        gb.tick();
        CHECK(gb.timer().reload_cycle_active());
        gb.write(0xFF06, 0x77);
        CHECK_EQ(int(gb.read(0xFF05)), 0x77);
        gb.tick();
        CHECK_EQ(int(gb.read(0xFF05)), 0x77);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0x04);
    }

    // Mooneye tima_write_reloading: write one M-cycle before the overflow
    // increment is accepted and incremented ($7F -> $80).
    {
        GameBoy gb;
        make_gb(gb, 0xFE);
        for (int i = 0; i < 3; ++i) gb.tick();  // 12 T
        CHECK_EQ(int(gb.read(0xFF05)), 0xFF);
        gb.write(0xFF05, 0x7F);
        gb.tick();  // 16 T: increment 0x7F -> 0x80, no overflow
        CHECK_EQ(int(gb.read(0xFF05)), 0x80);
        CHECK(!gb.timer().reload_pending());
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0);
    }
}

// ---------------------------------------------------------------------------
// 9. Save-state GB27 v6: Timer cycle-B byte, v5 legacy compatibility
// ---------------------------------------------------------------------------

GB_TEST(round33_save_state_gb27_v6_timer_reload_cycle) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first");
    if (rom.empty()) return;
    std::string error;

    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.write(0xFF40, 0x00);
    gb.write(0xFF00, 0x00);
    gb.write(0xFF0F, 0x00);
    gb.write(0xFFFF, 0x00);
    gb.write(0xFF07, 0x00);
    gb.write(0xFF06, 0x42);
    gb.write(0xFF05, 0xFF);
    gb.write(0xFF04, 0x00);
    gb.write(0xFF07, 0x05);
    for (int i = 0; i < 4; ++i) gb.tick();
    CHECK(gb.timer().reload_pending());

    // Cycle A state: current GB27 v9; Timer cycle-B byte is 0.
    {
        const std::vector<uint8_t> blob_a = gb.save_state();
        size_t start = 0;
        uint32_t len = 0, ver = 0;
        CHECK(find_gb27(blob_a, start, len, ver));
        CHECK_EQ(ver, 12u);
        CHECK_EQ(len, 27139u);
        CHECK_EQ(len, 27139u);
        CHECK_EQ(int(blob_a[start + 12 + len - 5 - 12809 - 13]), 0);
        GameBoy copy;
        CHECK_MSG(copy.load_rom(rom, &error), error);
        CHECK_MSG(copy.load_state(blob_a, &error), error);
        CHECK(copy.timer().reload_pending());
        CHECK(!copy.timer().reload_cycle_active());
        CHECK(copy.save_state() == blob_a);
        copy.write(0xFF05, 0x7F);  // cycle A write cancels reload + IF
        copy.tick();
        CHECK_EQ(int(copy.read(0xFF05)), 0x7F);
        CHECK_EQ(int(copy.read(0xFF0F) & 0x04), 0);
    }

    // Cycle B state: reload happened, 4 T of cycle B remain in reload_cycle_.
    gb.tick();  // overflow delay expires at T=4: reload + IF, cycle B begins
    CHECK(gb.timer().reload_cycle_active());
    CHECK_EQ(int(gb.read(0xFF05)), 0x42);
    CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0x04);
    const std::vector<uint8_t> blob = gb.save_state();
    size_t start = 0;
    uint32_t len = 0, ver = 0;
    CHECK(find_gb27(blob, start, len, ver));
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
    CHECK_EQ(int(blob[start + 12 + len - 5 - 12809 - 13]), 4);
    {
        GameBoy copy;
        CHECK_MSG(copy.load_rom(rom, &error), error);
        CHECK_MSG(copy.load_state(blob, &error), error);
        CHECK(copy.timer().reload_cycle_active());
        CHECK_EQ(int(copy.read(0xFF05)), 0x42);
        CHECK_EQ(int(copy.read(0xFF0F) & 0x04), 0x04);
        CHECK(copy.save_state() == blob);
        copy.write(0xFF05, 0x99);  // still ignored in cycle B
        CHECK_EQ(int(copy.read(0xFF05)), 0x42);
        copy.tick();
        CHECK_EQ(int(copy.read(0xFF05)), 0x42);
        CHECK_EQ(int(copy.read(0xFF0F) & 0x04), 0x04);
        CHECK(!copy.timer().reload_cycle_active());
    }

    // Legacy GB27 v5 (no Timer cycle-B byte) loads: reload_cycle_ resets to 0,
    // so a TIMA write after loading is honored instead of being swallowed.
    const std::vector<uint8_t> v5 = to_gb27_v5(blob);
    CHECK(!v5.empty());
    {
        size_t s = 0;
        uint32_t l = 0, v = 0;
        CHECK(find_gb27(v5, s, l, v));
        CHECK_EQ(v, 5u);
        CHECK_EQ(l, 14312u);
        CHECK_EQ(int(v5[s + 12 + l - 97]), 2);  // R31 CGB revision E
        GameBoy legacy;
        CHECK_MSG(legacy.load_rom(rom, &error), error);
        CHECK_MSG(legacy.load_state(blob, &error), error);  // dirty cycle B
        CHECK(legacy.timer().reload_cycle_active());
        CHECK_MSG(legacy.load_state(v5, &error), error);
        CHECK(!legacy.timer().reload_cycle_active());
        CHECK_EQ(int(legacy.read(0xFF05)), 0x42);
        CHECK_EQ(int(legacy.read(0xFF0F) & 0x04), 0x04);
        legacy.write(0xFF05, 0x99);
        CHECK_EQ(int(legacy.read(0xFF05)), 0x99);
        legacy.tick();
        CHECK_EQ(int(legacy.read(0xFF05)), 0x99);
        const std::vector<uint8_t> resaved = legacy.save_state();
        CHECK(find_gb27(resaved, start, len, ver));
        CHECK_EQ(ver, 12u);
        CHECK_EQ(len, 27139u);
        CHECK_EQ(int(resaved[start + 12 + len - 5 - 12809 - 13]), 0);
    }
}
