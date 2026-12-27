// Round 47: named PPU line-phase constants (OAM scan, pixel transfer with
// SCX fine penalty, HBlank), OAM scan-bug model switch, CGB double-speed
// image path (half a CPU M-cycle's dots per tick) and small 8-bit 22 kHz
// golden WAV references for one DMG and one CGB ROM.
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/ppu.hpp"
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

std::string golden_path(const char* name) {
    const char* env = std::getenv("GB_TEST_GOLDEN_DIR");
    if (env) return std::string(env) + "/" + name;
    if (std::ifstream(std::string("tests/golden/") + name, std::ios::binary).good()) {
        return std::string("tests/golden/") + name;
    }
    return std::string("systems/gb/tests/golden/") + name;
}

uint64_t fnv1a64(const void* data, size_t len) {
    const uint8_t* p = static_cast<const uint8_t*>(data);
    uint64_t h = 14695981039346656037ull;
    for (size_t i = 0; i < len; ++i) {
        h ^= p[i];
        h *= 1099511628211ull;
    }
    return h;
}

std::vector<uint8_t> make_cgb_rom() {
    std::vector<uint8_t> rom(32768, 0);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    const char* title = "POLYCORE R47";
    for (size_t i = 0; i < 12; ++i) rom[0x134 + i] = uint8_t(title[i]);
    rom[0x143] = 0x80;
    rom[0x147] = 0x00;
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    uint8_t sum = 0;
    for (int a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[size_t(a)] - 1);
    rom[0x14D] = sum;
    return rom;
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

void push16(std::vector<uint8_t>& v, uint16_t x) {
    v.push_back(uint8_t(x & 0xFF));
    v.push_back(uint8_t(x >> 8));
}

void push32(std::vector<uint8_t>& v, uint32_t x) {
    v.push_back(uint8_t(x & 0xFF));
    v.push_back(uint8_t((x >> 8) & 0xFF));
    v.push_back(uint8_t((x >> 16) & 0xFF));
    v.push_back(uint8_t((x >> 24) & 0xFF));
}

// Renders the fixed 0.25 s audio excerpt from the core and converts it to a
// compact mono 22.05 kHz 8-bit WAV: two 44.1 kHz stereo frames (4 int16
// values: L,R,L,R) are averaged into one unsigned 8-bit sample.
bool render_golden_wav(const char* rom_name, std::vector<uint8_t>& wav,
                       uint64_t& hash, int& spread, uint8_t& marker) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/" + rom_name);
    if (rom.empty()) return false;
    std::string error;
    GameBoy gb;
    if (!gb.load_rom(rom, &error)) return false;
    for (int i = 0; i < 2; ++i) gb.run_frame();
    marker = uint8_t(gb.read(0xC010));
    gb.clear_audio_samples();
    const size_t need = 22048;  // 11024 stereo frames * 2 channels = 0.25 s
    int guard = 0;
    while (gb.apu().samples().size() < need && guard++ < 120) gb.run_frame();
    if (gb.apu().samples().size() < need) return false;
    const std::vector<int16_t>& s = gb.apu().samples();
    const int kSamples = 5512;  // 0.25 s at 22050 Hz
    std::vector<uint8_t> pcm(kSamples);
    int lo = 255, hi = 0;
    for (int i = 0; i < kSamples; ++i) {
        const size_t b = size_t(i) * 4;
        const int32_t sum = int32_t(s[b]) + int32_t(s[b + 1]) +
                            int32_t(s[b + 2]) + int32_t(s[b + 3]);
        const int32_t avg = sum / 4;  // -32768..32767
        const uint8_t u = uint8_t((avg + 32768) >> 8);
        pcm[size_t(i)] = u;
        lo = std::min(lo, int(u));
        hi = std::max(hi, int(u));
    }
    spread = hi - lo;
    wav.clear();
    wav.insert(wav.end(), {'R', 'I', 'F', 'F'});
    push32(wav, uint32_t(36 + pcm.size()));
    wav.insert(wav.end(), {'W', 'A', 'V', 'E'});
    wav.insert(wav.end(), {'f', 'm', 't', ' '});
    push32(wav, 16);
    push16(wav, 1);       // PCM
    push16(wav, 1);       // mono
    push32(wav, 22050);   // sample rate
    push32(wav, 22050);   // byte rate
    push16(wav, 1);       // block align
    push16(wav, 8);       // bits per sample
    wav.insert(wav.end(), {'d', 'a', 't', 'a'});
    push32(wav, uint32_t(pcm.size()));
    wav.insert(wav.end(), pcm.begin(), pcm.end());
    hash = fnv1a64(wav.data(), wav.size());
    return true;
}

void setup_oam_case(PPU& ppu, const std::vector<uint8_t>& init) {
    ppu.reset(false, false, false);  // DMG, LCD off
    for (size_t i = 0; i < init.size(); ++i) {
        ppu.dma_write_oam(uint16_t(i), init[i]);
    }
    ppu.write_reg(0x40, 0x91);  // LCD on, line 0 hidden scan
    ppu.tick(PPU::kFirstLineLength);
    CHECK_EQ(ppu.line(), 1);
    CHECK_EQ(int(ppu.dot()), 0);
    CHECK_EQ(int(ppu.mode()), 2);
    ppu.tick(16);  // line 1, mode 2, dot 16 -> scanned row = 16 / 4 = 4
    CHECK_EQ(int(ppu.dot()), 16);
    CHECK_EQ(int(ppu.mode()), 2);
}

void finish_line_to_mode0(PPU& ppu) {
    int guard = 0;
    while (ppu.mode() != 0 && guard++ < 1000) ppu.tick(1);
    CHECK_EQ(int(ppu.mode()), 0);
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. Named PPU line-phase constants and per-SCX-fine mode lengths
// ---------------------------------------------------------------------------
GB_TEST(round47_ppu_line_phase_constants_and_timing) {
    CHECK_EQ(PPU::kCyclesPerLine, 456);
    CHECK_EQ(PPU::kMode2Dots, 80);
    CHECK_EQ(PPU::kMode2End, 80);
    CHECK_EQ(PPU::kMode3PixelDots, 160);
    CHECK_EQ(PPU::kMode3StartupDots, 12);
    CHECK_EQ(PPU::kMode3BaseDots, 172);
    CHECK_EQ(PPU::kScxFinePenaltyDots, 1);
    CHECK_EQ(PPU::kMode3End, 252);
    CHECK_EQ(PPU::kHBlankBaseDots, 204);
    CHECK_EQ(PPU::kMode3End + PPU::kHBlankBaseDots, PPU::kCyclesPerLine);

    // CGB post-boot PPU, no window, no sprites: per SCX fine value 0..7,
    // mode 2 lasts 80 dots, mode 3 lasts 172 + fine, HBlank fills the rest
    // of the 456-dot line (204 - fine).
    for (int fine = 0; fine < 8; ++fine) {
        PPU ppu;
        ppu.reset(true, false, true);
        ppu.write_reg(0x43, uint8_t(fine));  // SCX fine scroll
        CHECK_EQ(int(ppu.mode()), 2);
        CHECK_EQ(ppu.line(), 0);
        CHECK_EQ(int(ppu.dot()), 0);
        int mode2 = 0;
        while (ppu.mode() == 2 && mode2 < 200) {
            ppu.tick(1);
            ++mode2;
        }
        CHECK_EQ(mode2, PPU::kMode2Dots);
        CHECK_EQ(int(ppu.dot()), PPU::kMode2End);
        CHECK_EQ(int(ppu.mode()), 3);
        int mode3 = 0;
        while (ppu.mode() == 3 && mode3 < 400) {
            ppu.tick(1);
            ++mode3;
        }
        CHECK_EQ(mode3, PPU::kMode3BaseDots +
                            fine * PPU::kScxFinePenaltyDots);
        CHECK_EQ(int(ppu.dot()), 80 + 172 + fine);
        CHECK_EQ(int(ppu.mode()), 0);
        CHECK_EQ(int(ppu.mode3_length()), 172 + fine);
        int hblank = 0;
        while (ppu.line() == 0 && hblank < 500) {
            ppu.tick(1);
            ++hblank;
        }
        CHECK_EQ(ppu.line(), 1);
        CHECK_EQ(int(ppu.dot()), 0);
        CHECK_EQ(hblank, PPU::kCyclesPerLine - 80 - (172 + fine));
        CHECK_EQ(hblank, PPU::kHBlankBaseDots -
                             fine * PPU::kScxFinePenaltyDots);
    }
}

// ---------------------------------------------------------------------------
// 2. OAM scan corruption switch: default on, off leaves OAM untouched
// ---------------------------------------------------------------------------
GB_TEST(round47_oam_scan_bug_switch) {
    std::vector<uint8_t> init(0xA0);
    for (size_t i = 0; i < init.size(); ++i) init[i] = uint8_t(i * 37 + 11);
    const int row = 4;  // dot 16 / 4
    const int base = row * 8;
    const int prev = base - 8;
    const uint16_t a = uint16_t(init[base] | (init[base + 1] << 8));
    const uint16_t b = uint16_t(init[prev] | (init[prev + 1] << 8));
    const uint16_t c = uint16_t(init[prev + 4] | (init[prev + 5] << 8));
    const uint16_t expected_word = uint16_t(b | (a & c));

    // Default: switch on; a blocked DMG mode-2 read returns $FF and corrupts
    // the scanned row (Pan Docs read formula, preceding row untouched).
    {
        PPU ppu;
        CHECK(ppu.oam_bug_enabled());
        setup_oam_case(ppu, init);
        CHECK_EQ(int(ppu.cpu_read_oam(0)), 0xFF);
        finish_line_to_mode0(ppu);
        CHECK_EQ(int(ppu.read_oam(uint16_t(base))), int(expected_word & 0xFF));
        CHECK_EQ(int(ppu.read_oam(uint16_t(base + 1))), int(expected_word >> 8));
        for (int i = 2; i < 8; ++i) {
            CHECK_EQ(int(ppu.read_oam(uint16_t(base + i))), int(init[prev + i]));
        }
        for (int i = 0; i < 8; ++i) {
            CHECK_EQ(int(ppu.read_oam(uint16_t(prev + i))), int(init[prev + i]));
        }
    }

    // Switch off: blocked read still returns $FF, but no OAM row changes.
    {
        PPU ppu;
        setup_oam_case(ppu, init);
        ppu.set_oam_bug_enabled(false);
        CHECK(!ppu.oam_bug_enabled());
        CHECK_EQ(int(ppu.cpu_read_oam(0)), 0xFF);
        CHECK_EQ(int(ppu.read_extra_oam(0)), 0xFF);
        finish_line_to_mode0(ppu);
        bool same = true;
        for (int i = 0; i < 0xA0; ++i) {
            if (ppu.read_oam(uint16_t(i)) != init[size_t(i)]) same = false;
        }
        CHECK(same);
    }

    // Switch on again in the same PPU instance: read corrupts once more.
    {
        PPU ppu;
        setup_oam_case(ppu, init);
        ppu.set_oam_bug_enabled(false);
        ppu.set_oam_bug_enabled(true);
        CHECK(ppu.oam_bug_enabled());
        CHECK_EQ(int(ppu.cpu_read_oam(0)), 0xFF);
        finish_line_to_mode0(ppu);
        CHECK_EQ(int(ppu.read_oam(uint16_t(base))), int(expected_word & 0xFF));
    }
}

// ---------------------------------------------------------------------------
// 3. CGB double speed: half the dots per CPU tick, same image and line timing
// ---------------------------------------------------------------------------
GB_TEST(round47_ppu_double_speed_image_path) {
    const std::vector<uint8_t> rom = make_cgb_rom();
    std::string error;
    GameBoy gn, gf;
    CHECK_MSG(gn.load_rom(rom, &error), error);
    CHECK_MSG(gf.load_rom(rom, &error), error);
    enter_double_speed(gf);
    CHECK(gf.double_speed());
    CHECK(!gn.double_speed());

    // Fresh LCD-off state on both, then identical VRAM/BGP/SCX=5 setup.
    for (GameBoy* g : {&gn, &gf}) {
        g->write(0xFF40, 0x00);
        g->write(0xFF41, 0x00);
        g->write(0xFF45, 0xFF);
    }
    for (GameBoy* g : {&gn, &gf}) {
        for (int row = 0; row < 8; ++row) {
            g->write(uint16_t(0x8010 + row * 2), uint8_t(0xA5 ^ (row * 17)));
            g->write(uint16_t(0x8010 + row * 2 + 1), uint8_t(0x3C + row * 29));
        }
        for (int cell = 0; cell < 32 * 32; ++cell) {
            g->write(uint16_t(0x9800 + cell), 0x01);
        }
        // CGB BG palette 0 (BCPS/BCPD): four distinct RGB555 colours.
        g->write(0xFF68, 0x80);
        const uint8_t pal[8] = {0x00, 0x00, 0x1F, 0x00, 0xE0, 0x03, 0xFF, 0x7F};
        for (uint8_t b : pal) g->write(0xFF69, b);
        g->write(0xFF47, 0xE4);  // DMG palette (ignored in CGB mode)
        g->write(0xFF42, 0x00);
        g->write(0xFF43, 0x05);  // SCX fine = 5 -> 177-dot mode 3
        g->write(0xFF4A, 0x00);
        g->write(0xFF4B, 0x00);
        g->write(0xFF40, 0x91);
    }
    CHECK_EQ(gn.ppu().line(), gf.ppu().line());
    CHECK_EQ(int(gn.ppu().dot()), int(gf.ppu().dot()));
    CHECK_EQ(int(gn.ppu().mode()), int(gf.ppu().mode()));

    // One normal-speed M-cycle advances 4 PPU dots; one double-speed
    // M-cycle advances 2 PPU dots (half). Two fast ticks equal one normal tick.
    gn.tick();
    CHECK_EQ(int(gn.ppu().dot()), 4);
    gf.tick();
    CHECK_EQ(int(gf.ppu().dot()), 2);
    gf.tick();
    CHECK_EQ(int(gf.ppu().dot()), 4);
    CHECK_EQ(gn.ppu().line(), gf.ppu().line());
    CHECK_EQ(int(gn.ppu().mode()), int(gf.ppu().mode()));

    // Advance to the first VBlank, then through the next visible frame at the
    // same base-dot time (1 normal tick = 2 fast ticks per loop step).
    int guard = 0;
    while (gn.ppu().line() < PPU::kHeight && guard++ < 30000) {
        gn.tick();
        gf.tick();
        gf.tick();
    }
    CHECK(gn.ppu().line() >= PPU::kHeight);
    CHECK_EQ(gn.ppu().line(), gf.ppu().line());
    CHECK_EQ(int(gn.ppu().dot()), int(gf.ppu().dot()));
    CHECK_EQ(int(gn.ppu().mode()), int(gf.ppu().mode()));

    int frame_ticks = 0;
    int m3_normal = -1;
    int m3_fast = -1;
    bool left_vblank = false;
    guard = 0;
    while (!(left_vblank && gn.ppu().line() >= PPU::kHeight) && guard++ < 30000) {
        gn.tick();
        gf.tick();
        gf.tick();
        ++frame_ticks;
        if (gn.ppu().line() < PPU::kHeight) left_vblank = true;
        if (left_vblank && gn.ppu().line() == 1 && gn.ppu().mode() == 0 &&
            m3_normal < 0) {
            m3_normal = gn.ppu().mode3_length();
            m3_fast = gf.ppu().mode3_length();
        }
    }
    CHECK(gn.ppu().line() >= PPU::kHeight);
    CHECK_EQ(gn.ppu().line(), gf.ppu().line());
    CHECK_EQ(int(gn.ppu().dot()), int(gf.ppu().dot()));
    CHECK_EQ(int(gn.ppu().mode()), int(gf.ppu().mode()));
    CHECK_EQ(frame_ticks, 154 * 456 / 4);  // 17556 normal M-cycles
    CHECK_EQ(m3_normal, 172 + 5);  // full visible frame at SCX fine 5
    CHECK_EQ(m3_fast, m3_normal);

    // The whole rendered frame is byte-identical in both speed modes.
    CHECK(std::memcmp(gn.ppu().framebuffer(), gf.ppu().framebuffer(),
                      sizeof(uint32_t) * PPU::kWidth * PPU::kHeight) == 0);
    bool varied = false;
    for (int i = 1; i < PPU::kWidth * PPU::kHeight; ++i) {
        if (gn.ppu().framebuffer()[i] != gn.ppu().framebuffer()[0]) varied = true;
    }
    CHECK(varied);
}

// ---------------------------------------------------------------------------
// 4. Golden WAV references: one DMG ROM, one CGB ROM (channels mixed + noise)
// ---------------------------------------------------------------------------
GB_TEST(round47_golden_wav_hashes) {
    struct Case {
        const char* rom;
        const char* wav;
        uint64_t hash;
    };
    const Case cases[] = {
        {"apu_round47_dmg_test.gb", "round47_dmg.wav", 0xe146a338855e5de0ull},
        {"apu_round47_cgb_test.gb", "round47_cgb.wav", 0x41e3e0d3d308a22cull},
    };
    const char* write_env = std::getenv("GB_TEST_WRITE_GOLDEN");
    const bool write_golden = write_env != nullptr && write_env[0] != '\0' &&
                              write_env[0] != '0';
    uint64_t hashes[2] = {};
    for (size_t ci = 0; ci < 2; ++ci) {
        const Case& c = cases[ci];
        std::vector<uint8_t> wav;
        uint64_t hash = 0;
        int spread = 0;
        uint8_t marker = 0;
        const bool ok = render_golden_wav(c.rom, wav, hash, spread, marker);
        CHECK_MSG(ok, std::string("render failed (run `make roms` first): ") + c.rom);
        if (!ok) continue;
        hashes[ci] = hash;
        CHECK_EQ(int(marker), 0x5A);
        CHECK(spread > 20);  // audible variation, not silence/DC
        CHECK_EQ(wav.size(), size_t(44 + 5512));
        CHECK(std::memcmp(wav.data(), "RIFF", 4) == 0);
        CHECK(std::memcmp(wav.data() + 8, "WAVE", 4) == 0);
        CHECK_EQ(int(wav[20]), 1);  // PCM format tag
        CHECK_EQ(int(wav[22]), 1);  // mono
        CHECK_EQ(int(wav[24] | (wav[25] << 8)), 22050);
        CHECK_EQ(int(wav[34]), 8);  // 8-bit samples
        if (write_golden) {
            std::ofstream out(golden_path(c.wav), std::ios::binary);
            out.write(reinterpret_cast<const char*>(wav.data()),
                      static_cast<std::streamsize>(wav.size()));
            std::printf("  wrote %s (%zu bytes) hash=0x%016llx\n", c.wav,
                        wav.size(), static_cast<unsigned long long>(hash));
        }
        if (hash != c.hash) {
            char msg[256];
            std::snprintf(msg, sizeof(msg),
                          "golden WAV hash changed: %s expected 0x%016llx got 0x%016llx",
                          c.wav, static_cast<unsigned long long>(c.hash),
                          static_cast<unsigned long long>(hash));
            CHECK_MSG(false, msg);
        } else {
            CHECK(true);
        }
        const std::vector<uint8_t> golden = read_file(golden_path(c.wav));
        CHECK_MSG(!golden.empty(), std::string("missing golden WAV: ") + c.wav);
        if (!golden.empty()) {
            CHECK_EQ(golden.size(), wav.size());
            CHECK(std::memcmp(golden.data(), wav.data(), wav.size()) == 0);
            CHECK_EQ(fnv1a64(golden.data(), golden.size()), c.hash);
        }
    }
    CHECK(hashes[0] != 0 && hashes[1] != 0);
    CHECK(hashes[0] != hashes[1]);  // DMG and CGB filters/levels differ
}
