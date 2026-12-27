// Round 48: complete Super Game Boy 256x224 composition (border + GB window),
// full attribute/palette/mask/command validation, SOUND events, malformed
// packet accounting, SGB save-state v11 (old v10 load), camera model
// constants/vignetting and MBC6/MBC7 timing checks.
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/cartridge.hpp"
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

bool serial_contains(const GameBoy& gb, const std::string& text) {
    return serial_string(gb).find(text) != std::string::npos;
}

std::string golden_path(const char* name) {
    const char* env = std::getenv("GB_TEST_GOLDEN_DIR");
    if (env) return std::string(env) + "/" + name;
    if (std::ifstream("tests/golden/round47_dmg.wav", std::ios::binary).good()) {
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

uint32_t fnv1a32(const uint8_t* data, size_t n) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < n; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
}

void refresh_checksum(std::vector<uint8_t>& blob) {
    if (blob.size() < 4) return;
    const uint32_t sum = fnv1a32(blob.data(), blob.size() - 4);
    for (int i = 0; i < 4; ++i) {
        blob[blob.size() - 4 + size_t(i)] = uint8_t((sum >> (i * 8)) & 0xFF);
    }
}

std::vector<uint8_t> make_idle_rom() {
    std::vector<uint8_t> rom(32768, 0);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    return rom;
}

// Direct SGB packet feeder (no CPU): writes P1 sequences into Sgb.
struct SgbWire {
    Sgb sgb;
    SgbWire() { sgb.enable_without_boot(); }

    void joyp(uint8_t old_joyp, uint8_t value) {
        sgb.write_joyp(old_joyp, value, false);
    }
    void reset_pulse() {
        joyp(0x30, 0x00);
        joyp(0x00, 0x30);
    }
    void send_byte(uint8_t b) {
        for (int i = 0; i < 8; ++i) {
            const uint8_t sel = ((b >> i) & 1) ? 0x10 : 0x20;
            joyp(0x30, sel);
            joyp(sel, 0x30);
        }
    }
    void send_packet(const uint8_t* bytes) {
        for (int i = 0; i < 16; ++i) send_byte(bytes[i]);
        joyp(0x30, 0x20);
        joyp(0x20, 0x30);
    }
    void send(uint8_t cmd, const std::vector<uint8_t>& payload, int packets = 0) {
        if (packets == 0) packets = int((payload.size() + 1 + 15) / 16);
        if (packets < 1) packets = 1;
        std::vector<uint8_t> bytes(size_t(packets) * 16, 0);
        bytes[0] = uint8_t((cmd << 3) | (packets & 7));
        for (size_t i = 0; i < payload.size() && i + 1 < bytes.size(); ++i) {
            bytes[i + 1] = payload[i];
        }
        reset_pulse();
        for (int p = 0; p < packets; ++p) {
            if (p > 0) reset_pulse();
            send_packet(bytes.data() + size_t(p) * 16);
        }
    }
};

std::vector<uint8_t> pal_payload(uint16_t c0, const uint16_t a[3],
                                 const uint16_t b[3]) {
    std::vector<uint8_t> p(15, 0);
    p[0] = uint8_t(c0 & 0xFF);
    p[1] = uint8_t(c0 >> 8);
    for (int i = 0; i < 3; ++i) {
        p[2 + i * 2] = uint8_t(a[i] & 0xFF);
        p[3 + i * 2] = uint8_t(a[i] >> 8);
        p[8 + i * 2] = uint8_t(b[i] & 0xFF);
        p[9 + i * 2] = uint8_t(b[i] >> 8);
    }
    return p;
}

std::vector<uint8_t> attr_chr_payload(int x, int y, int count, uint8_t vertical,
                                      const std::vector<uint8_t>& sets) {
    std::vector<uint8_t> p(5 + sets.size(), 0);
    p[0] = uint8_t(x);
    p[1] = uint8_t(y);
    p[2] = uint8_t(count & 0xFF);
    p[3] = uint8_t((count >> 8) & 0xFF);
    p[4] = vertical;
    for (size_t i = 0; i < sets.size(); ++i) p[5 + i] = sets[i];
    return p;
}

uint32_t argb(uint16_t bgr555) { return Sgb::sgb_color_to_argb(bgr555); }

}  // namespace

// ---------------------------------------------------------------------------
// 1. Full 256x224 SGB frame from the round-48 ROM + golden hash
// ---------------------------------------------------------------------------

GB_TEST(round48_sgb_full_frame_rom_and_golden) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/sgb_round48_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (sgb_round48_test.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    CHECK(gb.set_sgb(true));
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK_EQ(int(gb.read(0x146)), 0x03);  // SGB flag in header
    int sound_callbacks = 0;
    Sgb::SoundEvent last_event;
    gb.sgb().set_sound_event_callback([&](const Sgb::SoundEvent& e) {
        ++sound_callbacks;
        last_event = e;
    });
    int guard = 0;
    while (!serial_contains(gb, "SGB48OK") && guard++ < 20) gb.run_frame();
    CHECK_MSG(serial_contains(gb, "SGB48OK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    gb.run_frame();
    CHECK(gb.sgb_active());
    CHECK_EQ(gb.sgb().accepted_commands(), 13u);  // 3 transfers + 10 table cmds
    CHECK_EQ(gb.sgb().rejected_commands(), 0u);
    CHECK(gb.sgb().border_valid());
    CHECK_EQ(int(gb.sgb().chr_transfer_mask()), 3);
    CHECK_EQ(int(gb.sgb().mask_mode()), 0);
    CHECK_EQ(gb.sgb().pct_transfer_count(), 1u);
    CHECK_EQ(gb.sgb().chr_transfer_count(), 2u);
    CHECK_EQ(gb.sgb().sound_event_count(), 1u);
    CHECK_EQ(sound_callbacks, 1);
    CHECK_EQ(int(last_event.sound_a), 0x11);
    CHECK_EQ(int(last_event.sound_b), 0x22);
    CHECK_EQ(int(last_event.sound_attr), 0x33);
    CHECK_EQ(int(last_event.sound_music), 0x44);
    CHECK_EQ(last_event.sequence, 1u);

    const uint32_t* full = gb.sgb_full_framebuffer();
    CHECK(full != nullptr);
    const uint32_t* fb = gb.ppu().framebuffer();

    // GB window at (48,40): cell (7,6) has no border overlay.
    const int gx = 7, gy = 6;
    for (int py = 0; py < 8; ++py) {
        for (int px = 0; px < 8; ++px) {
            const int fx = gx * 8 + px, fy = gy * 8 + py;
            CHECK_EQ(int(full[fy * 256 + fx]), int(fb[(fy - 40) * 160 + (fx - 48)]));
        }
    }
    // Outside the window: border pixel equals Sgb::border_pixel (base cell).
    CHECK_EQ(int(full[8 * 256 + 8]), int(gb.sgb().border_pixel(8, 8)));
    // Upper bits 8-9 set in map entry (0,0): transparent -> base colour 0.
    const uint32_t base0 = argb(gb.sgb().border_palette_color(0, 0));
    CHECK_EQ(int(full[0 * 256 + 0]), int(base0));
    CHECK_EQ(int(full[7 * 256 + 7]), int(base0));
    // Tile 128 from CHR_TRN half 1 (right edge, tx=31): solid colour 9.
    const int rx = 31 * 8 + 3, ry = 2 * 8 + 3;
    CHECK_EQ(int(full[ry * 256 + rx]), int(argb(gb.sgb().border_palette_color(0, 9))));
    // Bottom row uses palette 6 -> border palette 2, hflip of tile 1.
    CHECK_EQ(int(full[27 * 8 * 256 + 1 * 8 + 7]), int(argb(gb.sgb().border_palette_color(2, 1))));
    // Overlap cell (6,5): tile 1 row 0 col 0 is colour 1 (opaque border),
    // col 1 is colour 0 (transparent, GB pixel shows through).
    const int ox = 6 * 8, oy = 5 * 8;
    CHECK_EQ(int(full[oy * 256 + ox]), int(argb(gb.sgb().border_palette_color(0, 1))));
    CHECK_EQ(int(full[oy * 256 + ox + 1]), int(fb[(oy - 40) * 160 + (ox + 1 - 48)]));

    // Golden hash over the whole 256x224 framebuffer.
    const uint64_t hash = fnv1a64(full, size_t(256 * 224) * sizeof(uint32_t));
    const std::string path = golden_path("sgb_round48_frame.hash");
    if (std::getenv("GB_TEST_WRITE_GOLDEN")) {
        std::ofstream out(path, std::ios::binary);
        CHECK(out.good());
        char buf[32];
        std::snprintf(buf, sizeof(buf), "%016llx\n", static_cast<unsigned long long>(hash));
        out << buf;
        CHECK(out.good());
        std::printf("[round48] wrote golden %s = %s", path.c_str(), buf);
    } else {
        const std::vector<uint8_t> raw = read_file(path);
        CHECK_MSG(!raw.empty(), "run with GB_TEST_WRITE_GOLDEN=1 to create sgb_round48_frame.hash");
        if (!raw.empty()) {
            std::string text(raw.begin(), raw.end());
            unsigned long long expected = 0;
            std::sscanf(text.c_str(), "%llx", &expected);
            CHECK_EQ(hash, static_cast<uint64_t>(expected));
        }
    }

    // C API mirror: sound event, border/frame getters, rejected counters.
    GbCore* core = gb_create();
    CHECK(core != nullptr);
    if (core) {
        CHECK_EQ(gb_set_sgb(core, 1), 1);
        CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
        struct Cap { int calls = 0; uint32_t packed = 0; uint32_t seq = 0; } cap;
        gb_set_sgb_sound_callback(core, &cap, [](void* user, uint32_t packed, uint32_t seq) {
            Cap* c = static_cast<Cap*>(user);
            ++c->calls;
            c->packed = packed;
            c->seq = seq;
        });
        int frames = 0;
        while (frames++ < 20 && gb_bus_read(core, 0xC010) != 0x5A) gb_run_frame(core);
        CHECK_EQ(int(gb_bus_read(core, 0xC010)), 0x5A);
        gb_run_frame(core);
        CHECK_EQ(cap.calls, 1);
        CHECK_EQ(cap.seq, 1u);
        CHECK_EQ(cap.packed, 0x44332211u);
        CHECK_EQ(gb_sgb_sound_event_count(core), 1u);
        CHECK_EQ(gb_sgb_last_sound_event(core), 0x44332211u);
        CHECK_EQ(gb_sgb_last_sound_event_sequence(core), 1u);
        CHECK_EQ(gb_sgb_rejected_commands(core), 0u);
        CHECK_EQ(gb_sgb_last_error(core), 0);
        CHECK_EQ(gb_sgb_full_frame_width(core), 256);
        CHECK_EQ(gb_sgb_full_frame_height(core), 224);
        CHECK(gb_sgb_full_framebuffer(core) != nullptr);
        if (gb_sgb_full_framebuffer(core)) {
            const uint64_t chash = fnv1a64(gb_sgb_full_framebuffer(core),
                                           size_t(256 * 224) * sizeof(uint32_t));
            CHECK_EQ(chash, hash);
        }
        gb_destroy(core);
    }
}

// ---------------------------------------------------------------------------
// 2. Palettes PAL01/23/03/12, ATTR_BLK/LIN/DIV/CHR full combinations
// ---------------------------------------------------------------------------

GB_TEST(round48_sgb_palettes_and_all_attribute_combinations) {
    SgbWire w;
    const uint16_t a[3] = {0x1111, 0x2222, 0x3333};
    const uint16_t b[3] = {0x4444, 0x5555, 0x6666};
    struct PalCase { uint8_t cmd; int p1; int p2; };
    const PalCase cases[4] = {{0x00, 0, 1}, {0x01, 2, 3}, {0x02, 0, 3}, {0x03, 1, 2}};
    for (const PalCase& pc : cases) {
        const uint32_t before = w.sgb.accepted_commands();
        w.send(pc.cmd, pal_payload(0x7FFF, a, b));
        CHECK_EQ(w.sgb.accepted_commands(), before + 1);
        CHECK_EQ(int(w.sgb.last_error()), 0);
        for (int p = 0; p < 4; ++p) {
            CHECK_EQ(int(w.sgb.palette_color(p, 0)), 0x7FFF);
        }
        for (int c = 1; c < 4; ++c) {
            CHECK_EQ(int(w.sgb.palette_color(pc.p1, c)), int(a[c - 1]));
            CHECK_EQ(int(w.sgb.palette_color(pc.p2, c)), int(b[c - 1]));
        }
    }
    w.send(0x1A, std::vector<uint8_t>(15, 0));
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::UnknownCommand));

    // ATTR_BLK: every control byte (0..7) x every palette byte (0..63).
    for (int control = 0; control < 8; ++control) {
        for (int pal = 0; pal < 64; ++pal) {
            w.send(0x06, {0, 0});
            const uint8_t inside = uint8_t(pal & 3);
            const uint8_t middle = uint8_t((pal >> 2) & 3);
            const uint8_t outside = uint8_t((pal >> 4) & 3);
            std::vector<uint8_t> p(15, 0);
            p[0] = 1;
            p[1] = uint8_t(control);
            p[2] = uint8_t(pal);
            p[3] = 2; p[4] = 3; p[5] = 5; p[6] = 6;
            w.send(0x04, p);
            uint8_t exp_in = 0, exp_edge = 0, exp_out = 0;
            if (control & 1) exp_in = inside;
            if (control & 4) exp_out = outside;
            if (control & 2) exp_edge = middle;
            else if ((control & 1) && !(control & 4)) exp_edge = inside;
            else if ((control & 4) && !(control & 1)) exp_edge = outside;
            CHECK_EQ(int(w.sgb.attribute_tile(3, 4)), int(exp_in));
            CHECK_EQ(int(w.sgb.attribute_tile(2, 4)), int(exp_edge));
            CHECK_EQ(int(w.sgb.attribute_tile(5, 4)), int(exp_edge));
            CHECK_EQ(int(w.sgb.attribute_tile(0, 0)), int(exp_out));
            CHECK_EQ(int(w.sgb.attribute_tile(19, 17)), int(exp_out));
        }
    }

    // ATTR_LIN: every palette for all 18 horizontal and 20 vertical lines.
    for (int pal = 0; pal < 4; ++pal) {
        std::vector<uint8_t> h; h.push_back(18);
        for (int y = 0; y < 18; ++y) h.push_back(uint8_t(0x80 | (pal << 5) | y));
        w.send(0x05, h);
        for (int y = 0; y < 18; ++y)
            for (int x = 0; x < 20; ++x)
                CHECK_EQ(int(w.sgb.attribute_tile(x, y)), pal);
        std::vector<uint8_t> v; v.push_back(20);
        for (int x = 0; x < 20; ++x) v.push_back(uint8_t((pal << 5) | x));
        w.send(0x05, v);
        for (int y = 0; y < 18; ++y)
            for (int x = 0; x < 20; ++x)
                CHECK_EQ(int(w.sgb.attribute_tile(x, y)), pal);
    }
    {
        w.send(0x06, {0, 0});
        std::vector<uint8_t> mixed; mixed.push_back(18);
        for (int y = 0; y < 18; ++y)
            mixed.push_back(uint8_t(0x80 | ((y & 3) << 5) | y));
        w.send(0x05, mixed);
        for (int y = 0; y < 18; ++y)
            CHECK_EQ(int(w.sgb.attribute_tile(9, y)), y & 3);
        std::vector<uint8_t> bad; bad.push_back(4);
        bad.push_back(uint8_t(0x80 | (3 << 5) | 18));
        bad.push_back(uint8_t(0x80 | (3 << 5) | 31));
        bad.push_back(uint8_t((3 << 5) | 20));
        bad.push_back(uint8_t((3 << 5) | 31));
        w.send(0x05, bad);
        for (int y = 0; y < 18; ++y)
            CHECK_EQ(int(w.sgb.attribute_tile(9, y)), y & 3);
        std::vector<uint8_t> maxlin; maxlin.push_back(0x6E);
        for (int i = 0; i < 0x6E; ++i)
            maxlin.push_back(uint8_t(0x80 | ((i & 3) << 5) | (i % 32)));
        w.send(0x05, maxlin, 7);
        CHECK_EQ(int(w.sgb.last_error()), 0);
        for (int y = 0; y < 18; ++y)
            CHECK_EQ(int(w.sgb.attribute_tile(0, y)), (y % 32) & 3);
    }

    // ATTR_DIV: all 256 attribute bytes, horizontal and vertical lines.
    const int lines[] = {0, 1, 5, 8, 17, 18, 19, 20, 25, 31};
    for (int attr = 0; attr < 256; ++attr) {
        for (int line : lines) {
            w.send(0x06, {uint8_t(attr), uint8_t(line)});
            const uint8_t high = uint8_t(attr & 3);
            const uint8_t low = uint8_t((attr >> 2) & 3);
            const uint8_t mid = uint8_t((attr >> 4) & 3);
            const bool horizontal = (attr & 0x40) != 0;
            for (int y = 0; y < 18; ++y) {
                for (int x = 0; x < 20; ++x) {
                    const int axis = horizontal ? y : x;
                    const uint8_t expect = axis < line ? low : (axis == line ? mid : high);
                    CHECK_EQ(int(w.sgb.attribute_tile(x, y)), int(expect));
                }
            }
        }
    }

    // ATTR_CHR: start cells, both directions, nibble packing, wrap, max 360.
    {
        std::vector<uint8_t> sets;
        for (int i = 0; i < 90; ++i) sets.push_back(uint8_t((i * 37 + 0x93) & 0xFF));
        auto packed_palette = [&](int i) {
            return uint8_t((sets[size_t(i / 4)] >> (((~i) & 3) << 1)) & 3);
        };
        for (int vertical = 0; vertical <= 1; ++vertical) {
            for (int sy = 0; sy < 18; sy += 5) {
                for (int sx = 0; sx < 20; sx += 5) {
                    w.send(0x06, {0, 0});
                    const int count = 23;
                    w.send(0x07, attr_chr_payload(sx, sy, count, uint8_t(vertical), sets), 2);
                    int x = sx, y = sy;
                    for (int i = 0; i < count; ++i) {
                        CHECK_EQ(int(w.sgb.attribute_tile(x, y)), int(packed_palette(i)));
                        if (vertical) {
                            if (++y == 18) { ++x; y = 0; }
                        } else {
                            if (++x == 20) { ++y; x = 0; }
                        }
                    }
                }
            }
        }
        for (int vertical = 0; vertical <= 1; ++vertical) {
            w.send(0x06, {0, 0});
            w.send(0x07, attr_chr_payload(0, 0, 360, uint8_t(vertical), sets), 6);
            CHECK_EQ(int(w.sgb.last_error()), 0);
            int x = 0, y = 0;
            for (int i = 0; i < 360; ++i) {
                CHECK_EQ(int(w.sgb.attribute_tile(x, y)), int(packed_palette(i)));
                if (vertical) {
                    if (++y == 18) { ++x; y = 0; }
                } else {
                    if (++x == 20) { ++y; x = 0; }
                }
            }
        }
        w.send(0x06, {0, 0});
        w.send(0x07, attr_chr_payload(20, 0, 4, 0, {0x1B}));
        for (int y = 0; y < 18; ++y)
            for (int x = 0; x < 20; ++x)
                CHECK_EQ(int(w.sgb.attribute_tile(x, y)), 0);
    }

    // MASK_EN: values 0..3 and low-bit masking.
    for (int m = 0; m < 4; ++m) {
        w.send(0x17, {uint8_t(m)});
        CHECK_EQ(int(w.sgb.mask_mode()), m);
    }
    w.send(0x17, {uint8_t(0xFC | 2)});
    CHECK_EQ(int(w.sgb.mask_mode()), 2);
}

// ---------------------------------------------------------------------------
// 3. Malformed packets, duplicate MLT_REQ, SOUND event sequence
// ---------------------------------------------------------------------------

GB_TEST(round48_sgb_malformed_packets_and_sound_events) {
    SgbWire w;
    CHECK_EQ(int(w.sgb.rejected_commands()), 0);
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::None));

    // Wrong packet length for fixed-length commands.
    w.send(0x00, std::vector<uint8_t>(15, 0), 2);
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::WrongLength));
    CHECK_EQ(w.sgb.rejected_commands(), 1u);
    CHECK_EQ(w.sgb.accepted_commands(), 0u);
    const uint32_t ignored_after_first = w.sgb.ignored_commands();
    w.send(0x06, {0, 0}, 2);
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::WrongLength));
    w.send(0x08, std::vector<uint8_t>(15, 0), 2);
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::WrongLength));
    CHECK_EQ(w.sgb.rejected_commands(), 3u);
    CHECK_EQ(w.sgb.ignored_commands(), ignored_after_first + 2);
    CHECK_EQ(int(w.sgb.mask_mode()), 0);

    // Unknown command (0x1A and 0x1C; 0x1F overlaps the F1..FF header block).
    w.send(0x1A, std::vector<uint8_t>(15, 0));
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::UnknownCommand));
    CHECK_EQ(int(w.sgb.last_command()), 0x1A);
    w.send(0x1C, std::vector<uint8_t>(15, 0));
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::UnknownCommand));
    CHECK_EQ(w.sgb.accepted_commands(), 0u);
    CHECK_EQ(w.sgb.rejected_commands(), 5u);

    // ATTR_BLK invalid counts and too few bytes for a 1-packet command.
    w.send(0x04, {0});
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::InvalidPayload));
    std::vector<uint8_t> blk(15, 0); blk[0] = 0x13;
    w.send(0x04, blk);
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::InvalidPayload));
    blk[0] = 3;  // needs 19 bytes, one packet only carries 15
    w.send(0x04, blk, 1);
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::InvalidPayload));
    // Valid 2-packet ATTR_BLK with count 5 needs 31 bytes: accepted.
    blk[0] = 5;
    w.send(0x04, blk, 2);
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::None));
    CHECK_EQ(int(w.sgb.rejected_commands()), 8);

    // ATTR_LIN count 0 / missing bytes; ATTR_CHR count 0 / 361 / short data.
    w.send(0x05, {0});
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::InvalidPayload));
    std::vector<uint8_t> lin(15, 0); lin[0] = 20;  // needs 21 bytes
    w.send(0x05, lin, 1);
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::InvalidPayload));
    w.send(0x07, attr_chr_payload(0, 0, 0, 0, {}));
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::InvalidPayload));
    w.send(0x07, attr_chr_payload(0, 0, 361, 0, std::vector<uint8_t>(91, 0)), 6);
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::InvalidPayload));
    w.send(0x07, attr_chr_payload(0, 0, 44, 0, std::vector<uint8_t>(8, 0)), 1);
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::InvalidPayload));
    CHECK_EQ(int(w.sgb.rejected_commands()), 13);

    // PAL_SET payload short is impossible with 1-packet zeros (15 >= 9);
    // PAL_SET flags byte lives at data[8] and accepted.
    w.send(0x0A, std::vector<uint8_t>(15, 0));
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::None));

    // Header command with bad checksum (boot window).
    {
        Sgb h;
        std::vector<uint8_t> pkt(16, 0);
        pkt[0] = 0xF1;
        pkt[1] = 0x00;
        pkt[2] = 1;
        auto joyp = [&](uint8_t oldv, uint8_t v) { h.write_joyp(oldv, v, true); };
        joyp(0x30, 0x00); joyp(0x00, 0x30);
        auto send_byte = [&](uint8_t b) {
            for (int i = 0; i < 8; ++i) {
                const uint8_t sel = ((b >> i) & 1) ? 0x10 : 0x20;
                joyp(0x30, sel); joyp(sel, 0x30);
            }
        };
        for (int i = 0; i < 16; ++i) send_byte(pkt[i]);
        joyp(0x30, 0x20); joyp(0x20, 0x30);
        CHECK_EQ(int(h.last_error()), int(Sgb::Error::HeaderChecksum));
        CHECK(h.commands_disabled());
        CHECK_EQ(h.rejected_commands(), 1u);
    }

    // MLT_REQ: transitions 1 -> 2 -> 4 -> 1 accepted; a repeated request for
    // the same player count (>1) is rejected and keeps the state.
    w.send(0x11, {1});
    CHECK_EQ(int(w.sgb.multiplayer_players()), 2);
    w.send(0x11, {3});
    CHECK_EQ(int(w.sgb.multiplayer_players()), 4);
    w.send(0x11, {3});
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::DuplicateMultiRequest));
    CHECK_EQ(int(w.sgb.multiplayer_players()), 4);
    w.send(0x11, {0});
    CHECK_EQ(int(w.sgb.multiplayer_players()), 1);
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::None));
    w.send(0x11, {0});
    CHECK_EQ(int(w.sgb.last_error()), int(Sgb::Error::None));

    // SOUND events: callback, sequence, packed fields, SOUND accepted.
    std::vector<Sgb::SoundEvent> events;
    w.sgb.set_sound_event_callback([&](const Sgb::SoundEvent& e) { events.push_back(e); });
    const uint32_t acc = w.sgb.accepted_commands();
    w.send(0x08, {0x12, 0x34, 0x56, 0x78});
    w.send(0x08, {0x9A, 0xBC, 0x52, 0xF0});
    CHECK_EQ(w.sgb.accepted_commands(), acc + 2);
    CHECK_EQ(w.sgb.sound_event_count(), 2u);
    CHECK_EQ(events.size(), size_t(2));
    if (events.size() == 2) {
        CHECK_EQ(int(events[0].sound_a), 0x12);
        CHECK_EQ(int(events[0].sound_b), 0x34);
        CHECK_EQ(int(events[0].sound_attr), 0x56);
        CHECK_EQ(int(events[0].sound_music), 0x78);
        CHECK_EQ(events[0].sequence, 1u);
        CHECK_EQ(events[1].sequence, 2u);
        CHECK_EQ(int(events[1].sound_music), 0xF0);
    }
    CHECK_EQ(int(w.sgb.last_sound_event().sound_a), 0x9A);
    CHECK_EQ(w.sgb.last_sound_event().sequence, 2u);
    CHECK(w.sgb.sound_active_units() > 0);
    CHECK_EQ(int(w.sgb.sound_a()), 0x9A);
}

// ---------------------------------------------------------------------------
// 4. GB27 v11 save-state: full SGB state, partial multi-request, old v10
// ---------------------------------------------------------------------------

GB_TEST(round48_sgb_save_state_v11_and_v10_load) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/sgb_round48_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (sgb_round48_test.gb missing)");
    if (rom.empty()) return;
    std::string error;
    GameBoy gb;
    CHECK(gb.set_sgb(true));
    CHECK_MSG(gb.load_rom(rom, &error), error);
    int guard = 0;
    while (!serial_contains(gb, "SGB48OK") && guard++ < 20) gb.run_frame();
    CHECK(serial_contains(gb, "SGB48OK"));
    gb.run_frame();
    CHECK_EQ(GameBoy::kSgbFrameWidth, 256);
    CHECK_EQ(GameBoy::kSgbFrameHeight, 224);
    auto gp = [&](uint8_t oldv, uint8_t v) { gb.sgb().write_joyp(oldv, v, false); };
    auto byte = [&](uint8_t b) {
        for (int i = 0; i < 8; ++i) {
            const uint8_t sel = ((b >> i) & 1) ? 0x10 : 0x20;
            gp(0x30, sel); gp(sel, 0x30);
        }
    };
    // MLT_REQ control 3 -> 4 players.
    {
        uint8_t pkt[16] = {};
        pkt[0] = uint8_t((0x11 << 3) | 1);
        pkt[1] = 3;
        gp(0x30, 0x00); gp(0x00, 0x30);
        for (int i = 0; i < 16; ++i) byte(pkt[i]);
        gp(0x30, 0x20); gp(0x20, 0x30);
    }
    CHECK_EQ(int(gb.sgb().multiplayer_players()), 4);
    // P15 low -> high advances active player: 0 -> 1 -> 2.
    gp(0x00, 0x20);
    gp(0x00, 0x20);
    CHECK_EQ(int(gb.sgb().active_player()), 2);
    gb.sgb().set_player_buttons(1, 0x0F);
    gb.sgb().set_player_buttons(2, 0x30);
    CHECK_EQ(int(gb.sgb().mask_mode()), 0);
    CHECK(gb.sgb().border_valid());
    const uint32_t palette_before = gb.sgb().palette_color(1, 2);
    const uint8_t attr_before = gb.sgb().attribute_tile(7, 9);
    gb.run_frame();
    const std::vector<uint32_t> full_before(
        gb.sgb_full_framebuffer(),
        gb.sgb_full_framebuffer() + 256 * 224);

    const std::vector<uint8_t> blob = gb.save_state();
    size_t ext_start = 0;
    uint32_t ext_len = 0, ext_ver = 0;
    for (size_t i = blob.size() - 12 - 12;; --i) {
        if (std::memcmp(blob.data() + i, "GB27", 4) == 0) {
            std::memcpy(&ext_ver, blob.data() + i + 4, 4);
            std::memcpy(&ext_len, blob.data() + i + 8, 4);
            if (ext_ver == 11 && i + 12 + size_t(ext_len) == blob.size() - 12) {
                ext_start = i;
                break;
            }
        }
        if (i <= 16) break;
    }
    CHECK(ext_start != 0);
    CHECK_EQ(ext_ver, 11u);
    CHECK_EQ(ext_len, 27134u);

    GameBoy copy;
    CHECK(copy.set_sgb(true));
    CHECK_MSG(copy.load_rom(rom, &error), error);
    CHECK_MSG(copy.load_state(blob, &error), error);
    CHECK_EQ(int(copy.sgb().mask_mode()), 0);
    CHECK_EQ(int(copy.sgb().palette_color(1, 2)), int(palette_before));
    CHECK_EQ(int(copy.sgb().attribute_tile(7, 9)), int(attr_before));
    CHECK(copy.sgb().border_valid());
    CHECK_EQ(int(copy.sgb().chr_transfer_mask()), 3);
    CHECK_EQ(int(copy.sgb().multiplayer_players()), 4);
    CHECK_EQ(int(copy.sgb().active_player()), 2);
    CHECK_EQ(int(copy.sgb().player_buttons(1)), 0x0F);
    CHECK_EQ(int(copy.sgb().player_buttons(2)), 0x30);
    CHECK_EQ(copy.sgb().sound_event_count(), 1u);
    copy.run_frame();
    CHECK(std::equal(full_before.begin(), full_before.end(), copy.sgb_full_framebuffer()));

    // Partial multi-packet request survives save/load.
    {
        GameBoy m;
        CHECK(m.set_sgb(true));
        CHECK_MSG(m.load_rom(make_idle_rom(), &error), error);
        auto mj = [&](uint8_t oldv, uint8_t v) { m.sgb().write_joyp(oldv, v, false); };
        auto mb = [&](uint8_t b) {
            for (int i = 0; i < 8; ++i) {
                const uint8_t sel = ((b >> i) & 1) ? 0x10 : 0x20;
                mj(0x30, sel); mj(sel, 0x30);
            }
        };
        std::vector<uint8_t> pkt(32, 0);
        pkt[0] = uint8_t((0x04 << 3) | 2);
        pkt[1] = 1;
        pkt[2] = 0x01;
        pkt[3] = 0x03;
        pkt[4] = 1; pkt[5] = 2; pkt[6] = 4; pkt[7] = 5;
        mj(0x30, 0x00); mj(0x00, 0x30);
        for (int i = 0; i < 16; ++i) mb(pkt[i]);
        mj(0x30, 0x20); mj(0x20, 0x30);
        const std::vector<uint8_t> mid = m.save_state();
        GameBoy cont;
        CHECK(cont.set_sgb(true));
        CHECK_MSG(cont.load_rom(make_idle_rom(), &error), error);
        CHECK_MSG(cont.load_state(mid, &error), error);
        auto cj = [&](uint8_t oldv, uint8_t v) { cont.sgb().write_joyp(oldv, v, false); };
        auto cb = [&](uint8_t b) {
            for (int i = 0; i < 8; ++i) {
                const uint8_t sel = ((b >> i) & 1) ? 0x10 : 0x20;
                cj(0x30, sel); cj(sel, 0x30);
            }
        };
        cj(0x30, 0x00); cj(0x00, 0x30);
        for (int i = 16; i < 32; ++i) cb(pkt[i]);
        cj(0x30, 0x20); cj(0x20, 0x30);
        CHECK_EQ(int(cont.sgb().attribute_tile(3, 4)), 3);
        CHECK_EQ(int(cont.sgb().attribute_tile(0, 0)), 0);
    }

    // Negative: truncated payload and version 12 fail.
    {
        std::vector<uint8_t> bad = blob;
        bad.pop_back();
        refresh_checksum(bad);
        GameBoy neg;
        CHECK(neg.set_sgb(true));
        CHECK_MSG(neg.load_rom(rom, &error), error);
        CHECK(!neg.load_state(bad, &error));
        std::vector<uint8_t> v12 = blob;
        v12[ext_start + 4] = 12;
        v12[ext_start + 5] = 0;
        refresh_checksum(v12);
        CHECK(!neg.load_state(v12, &error));
    }

    // Old GB27 v10 state loads without the 12809-byte SGB tail.
    {
        std::vector<uint8_t> v10;
        v10.insert(v10.end(), blob.begin(), blob.begin() + std::ptrdiff_t(ext_start));
        const char tag10[4] = {'G', 'B', '2', '7'};
        v10.insert(v10.end(), tag10, tag10 + 4);
        const uint32_t len10 = 14325u;
        const uint32_t ver10 = 10u;
        for (int i = 0; i < 4; ++i) v10.push_back(uint8_t((ver10 >> (i * 8)) & 0xFF));
        for (int i = 0; i < 4; ++i) v10.push_back(uint8_t((len10 >> (i * 8)) & 0xFF));
        const size_t payload = ext_start + 12;
        v10.insert(v10.end(), blob.begin() + std::ptrdiff_t(payload),
                   blob.begin() + std::ptrdiff_t(payload + len10));
        v10.insert(v10.end(), blob.begin() + std::ptrdiff_t(blob.size() - 12),
                   blob.begin() + std::ptrdiff_t(blob.size()));
        refresh_checksum(v10);
        GameBoy old;
        CHECK(old.set_sgb(true));
        CHECK_MSG(old.load_rom(rom, &error), error);
        CHECK_MSG(old.load_state(v10, &error), error);
        CHECK_EQ(int(old.sgb().palette_color(1, 2)), int(palette_before));
        CHECK_EQ(int(old.sgb().attribute_tile(7, 9)), int(attr_before));
        CHECK(old.sgb().border_valid());
        CHECK_EQ(int(old.sgb().chr_transfer_mask()), 3);
        CHECK_EQ(int(old.sgb().multiplayer_players()), 4);
        CHECK_EQ(old.sgb().sound_event_count(), 0u);
        old.run_frame();
        CHECK(std::equal(full_before.begin(), full_before.end(), old.sgb_full_framebuffer()));
    }
}

// ---------------------------------------------------------------------------
// 5. Camera constants/vignetting, MBC7 datasheet and MBC6 model timings
// ---------------------------------------------------------------------------

GB_TEST(round48_camera_model_and_mbc_timings) {
    CHECK_EQ(Cartridge::kCameraNoiseRmsVolts, 0.002);
    CHECK_EQ(Cartridge::kCameraThresholdScaleVolts, 3.0);
    CHECK_EQ(Cartridge::kCameraDarkCurrentVoltsPerSec, 0.011);
    CHECK_EQ(Cartridge::kCameraVignetteStrength, 0.20);

    // 93LC56 datasheet (DS21794G): 6 ms write/erase/ERAL, 15 ms WRAL
    // maximum; 1 M-cycle = 4 base clocks -> 6291 / 6291 / 15729 M-cycles.
    CHECK_EQ(Cartridge::kMbc7EeWriteBusyMCycles, 6291u);
    CHECK_EQ(Cartridge::kMbc7EeEraseBusyMCycles, 6291u);
    CHECK_EQ(Cartridge::kMbc7EeEralBusyMCycles, 6291u);
    CHECK_EQ(Cartridge::kMbc7EeWralBusyMCycles, 15729u);
    CHECK_EQ((Cartridge::kMbc7EeWriteBusyMCycles * 4000u + 2097152u) / 4194304u, 6u);
    CHECK_EQ((Cartridge::kMbc7EeWralBusyMCycles * 4000u + 2097152u) / 4194304u, 15u);
    // MBC6 model values stay named and documented.
    CHECK_EQ(Cartridge::kMbc6PageProgramBusyMCycles, 6291u);
    CHECK_EQ(Cartridge::kMbc6SectorEraseBusyMCycles, 52429u);
    CHECK_EQ(Cartridge::kMbc6ChipEraseBusyMCycles, 524288u);
    CHECK_EQ(Cartridge::kMbc6HiddenProgramBusyMCycles, 6291u);
    CHECK_EQ(Cartridge::kMbc6HiddenEraseBusyMCycles, 6291u);

    // Vignetting in the scene model: uniform 2.4 lux scene gives centre >
    // edge > corner voltage; radial factor 1 - 0.20*r2 (0.80 at corners).
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/camera_scene_round24_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (camera_scene_round24_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.cartridge().set_camera_scene_callback([](float* lux) {
        std::fill(lux, lux + 128 * 112, 2.4f);
    });
    int guard = 0;
    while (!serial_contains(gb, "CAM24OK") && guard++ < 60) gb.run_frame();
    CHECK(serial_contains(gb, "CAM24OK"));
    const float centre = gb.cartridge().camera_last_voltage(63, 55);
    const float corner = gb.cartridge().camera_last_voltage(0, 0);
    const float edge = gb.cartridge().camera_last_voltage(127, 55);
    CHECK(corner < edge);
    CHECK(edge < centre);
    CHECK(centre - corner > 0.05f);
    CHECK(gb.cartridge().camera_last_voltage(64, 55) != centre ||
          gb.cartridge().camera_last_voltage(63, 56) != centre);
}
