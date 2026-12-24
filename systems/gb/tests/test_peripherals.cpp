#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "test_framework.hpp"
#include "polycore/gb/cartridge.hpp"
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

bool serial_contains(const GameBoy& gb, const std::string& text) {
    return serial_string(gb).find(text) != std::string::npos;
}

uint32_t pixel(const GameBoy& gb, int x, int y) {
    return gb.framebuffer()[y * 160 + x];
}

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

// Original 256-byte test SGB boot ROM (no Nintendo code): bit-bangs the six
// header packets F1/F3/F5/F7/F9/FB over JOYP, then unmaps itself via FF50.
// Content bytes (84) are embedded in the boot ROM at 0x70; the last packet
// carries SGB flag 0x03 (0x146) and old licensee 0x33 (0x14B).
std::vector<uint8_t> make_sgb_boot(bool bad_checksum = false, uint8_t sgb_flag = 0x03,
                                   uint8_t licensee = 0x33) {
    static const uint8_t code[] = {
        0xF3, 0x31, 0xFE, 0xFF, 0x21, 0x70, 0x00, 0x06, 0x06, 0xAF, 0xE0, 0x00, 0x3E, 0x30,
        0xE0, 0x00, 0xC5, 0x0E, 0x10, 0x7E, 0x23, 0xCD, 0x2F, 0x00, 0x0D, 0x20, 0xF8, 0xC1,
        0x3E, 0x20, 0xE0, 0x00, 0x3E, 0x30, 0xE0, 0x00, 0x05, 0x20, 0xE2, 0x01, 0x14, 0x00,
        0x3E, 0x01, 0xC3, 0xFE, 0x00, 0x57, 0x06, 0x08, 0x7A, 0xE6, 0x01, 0x28, 0x04, 0x3E,
        0x10, 0x18, 0x02, 0x3E, 0x20, 0xE0, 0x00, 0x3E, 0x30, 0xE0, 0x00, 0xCB, 0x3A, 0x05,
        0x20, 0xEA, 0xC9,
    };
    std::vector<uint8_t> boot(0x100, 0x00);
    for (size_t i = 0; i < sizeof(code); ++i) boot[i] = code[i];
    uint8_t content[84] = {};
    for (int i = 0; i < 48; ++i) content[i] = uint8_t(0x10 + i);
    content[0x42] = sgb_flag;
    content[0x47] = licensee;
    for (int p = 0; p < 6; ++p) {
        uint8_t* dst = boot.data() + 0x70 + p * 16;
        dst[0] = uint8_t(0xF1 + p * 2);
        uint8_t sum = 0;
        for (int i = 0; i < 14; ++i) {
            dst[2 + i] = content[p * 14 + i];
            sum = uint8_t(sum + dst[2 + i]);
        }
        dst[1] = sum;
    }
    if (bad_checksum) boot[0x70 + 1] ^= 0x01;
    boot[0xFE] = 0xE0;  // LDH (0x50),A -> unmap boot ROM
    boot[0xFF] = 0x50;
    return boot;
}

void p1(GameBoy& gb, uint8_t value) { gb.write(0xFF00, value); }

// Emits one complete SGB command (n * 16 bytes) over P1: reset pulse, 128
// bits per packet (LSB first) and a 0 stop bit. Multi-packet commands get a
// reset pulse before each further packet.
void sgb_send(GameBoy& gb, const std::vector<uint8_t>& bytes) {
    for (size_t off = 0; off + 16 <= bytes.size(); off += 16) {
        p1(gb, 0x00);
        p1(gb, 0x30);
        for (int i = 0; i < 16; ++i) {
            const uint8_t b = bytes[off + i];
            for (int bit = 0; bit < 8; ++bit) {
                p1(gb, ((b >> bit) & 1) ? 0x10 : 0x20);
                p1(gb, 0x30);
            }
        }
        p1(gb, 0x20);  // stop bit 0
        p1(gb, 0x30);
    }
}

std::vector<uint8_t> sgb_cmd(uint8_t cmd, const std::vector<uint8_t>& payload,
                             int packets = 1) {
    std::vector<uint8_t> out(size_t(packets) * 16, 0);
    out[0] = uint8_t((cmd << 3) | (packets & 7));
    for (size_t i = 0; i < payload.size() && i + 1 < out.size(); ++i) {
        out[1 + i] = payload[i];
    }
    return out;
}

std::vector<uint8_t> pal_payload(uint16_t color0, const uint16_t a[3], const uint16_t b[3]) {
    std::vector<uint8_t> p(15, 0);
    p[0] = uint8_t(color0 & 0xFF);
    p[1] = uint8_t(color0 >> 8);
    for (int i = 0; i < 3; ++i) {
        p[2 + i * 2] = uint8_t(a[i] & 0xFF);
        p[3 + i * 2] = uint8_t(a[i] >> 8);
        p[8 + i * 2] = uint8_t(b[i] & 0xFF);
        p[9 + i * 2] = uint8_t(b[i] >> 8);
    }
    return p;
}

std::vector<uint8_t> make_rom(size_t size, uint8_t cart_type, uint8_t rom_code,
                              uint8_t ram_code, const std::string& title = "PCTEST") {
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

void mark_banks(std::vector<uint8_t>& rom, size_t banks) {
    for (size_t b = 0; b < banks; ++b) {
        const size_t off = b * 0x4000 + 0x1000;
        if (off + 1 < rom.size()) {
            rom[off] = static_cast<uint8_t>(b & 0xFF);
            rom[off + 1] = static_cast<uint8_t>(b >> 8);
        }
    }
}

uint16_t read_bank_marker(const Cartridge& cart) {
    return uint16_t(uint16_t(cart.read(0x5000)) | (uint16_t(cart.read(0x5001)) << 8));
}

}  // namespace

// ---------------------------------------------------------------------------
// SGB protocol, palettes, attributes, mask and ROM
// ---------------------------------------------------------------------------

GB_TEST(sgb_header_handshake_and_protocol) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    GameBoy gb;
    CHECK(gb.set_sgb(true));
    CHECK(gb.sgb_hardware());
    CHECK(!gb.sgb_active());
    CHECK(gb.set_boot_rom(make_sgb_boot()));
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.boot_rom_active());
    for (int i = 0; i < 4 && gb.boot_rom_active(); ++i) gb.run_frame();
    CHECK(!gb.boot_rom_active());
    CHECK(gb.sgb_active());
    CHECK(gb.sgb().header_ok());
    CHECK(!gb.sgb().commands_disabled());
    CHECK_EQ(int(gb.sgb().packets_received()), 6);  // F1/F3/F5/F7/F9/FB
    CHECK_EQ(gb.sgb().accepted_commands(), 0u);
    CHECK_EQ(int(gb.read(0xFF00) & 0x30), 0x30);

    // PAL01 / PAL23 / PAL03 / PAL12
    const uint16_t RED = 0x001F, GREEN = 0x03E0, BLUE = 0x7C00, WHITE = 0x7FFF;
    const uint16_t YELLOW = 0x03FF, CYAN = 0x7FE0, MAGENTA = 0x7C1F;
    {
        const uint16_t a[3] = {GREEN, BLUE, WHITE};
        const uint16_t b[3] = {YELLOW, CYAN, MAGENTA};
        sgb_send(gb, sgb_cmd(0x00, pal_payload(RED, a, b)));
    }
    CHECK_EQ(int(gb.sgb().palette_color(0, 0)), int(RED));
    CHECK_EQ(int(gb.sgb().palette_color(3, 0)), int(RED));
    CHECK_EQ(int(gb.sgb().palette_color(0, 1)), int(GREEN));
    CHECK_EQ(int(gb.sgb().palette_color(0, 3)), int(WHITE));
    CHECK_EQ(int(gb.sgb().palette_color(1, 1)), int(YELLOW));
    CHECK_EQ(int(gb.sgb().palette_color(1, 3)), int(MAGENTA));
    {
        const uint16_t a[3] = {WHITE, GREEN, BLUE};
        const uint16_t b[3] = {MAGENTA, YELLOW, CYAN};
        sgb_send(gb, sgb_cmd(0x01, pal_payload(RED, a, b)));
    }
    CHECK_EQ(int(gb.sgb().palette_color(2, 1)), int(WHITE));
    CHECK_EQ(int(gb.sgb().palette_color(3, 1)), int(MAGENTA));
    {
        const uint16_t a[3] = {BLUE, WHITE, GREEN};
        const uint16_t b[3] = {CYAN, MAGENTA, YELLOW};
        sgb_send(gb, sgb_cmd(0x02, pal_payload(RED, a, b)));
    }
    CHECK_EQ(int(gb.sgb().palette_color(0, 0)), int(RED));
    CHECK_EQ(int(gb.sgb().palette_color(0, 1)), int(BLUE));
    CHECK_EQ(int(gb.sgb().palette_color(0, 3)), int(GREEN));
    CHECK_EQ(int(gb.sgb().palette_color(3, 1)), int(CYAN));
    CHECK_EQ(int(gb.sgb().palette_color(3, 3)), int(YELLOW));
    // PAL12 keeps palette 1/2 color 0 shared (red) and replaces their colors.
    {
        const uint16_t a[3] = {GREEN, GREEN, GREEN};
        const uint16_t b[3] = {BLUE, BLUE, BLUE};
        sgb_send(gb, sgb_cmd(0x03, pal_payload(0x7FFF, a, b)));
    }
    CHECK_EQ(int(gb.sgb().palette_color(1, 0)), 0x7FFF);
    CHECK_EQ(int(gb.sgb().palette_color(2, 0)), 0x7FFF);
    CHECK_EQ(int(gb.sgb().palette_color(1, 1)), int(GREEN));
    CHECK_EQ(int(gb.sgb().palette_color(2, 2)), int(BLUE));
    CHECK_EQ(int(gb.sgb().palette_color(0, 1)), int(BLUE));  // palette 0 untouched

    // ATTR_BLK (2 packets, 3 datasets) with inside/middle/outside palettes.
    {
        std::vector<uint8_t> p = {
            3,
            0x07, 0x39, 2, 2, 6, 5,    // inside pal1, middle pal2, outside pal3
            0x01, 0x02, 0, 10, 2, 12,  // inside-only pal2, auto middle
            0x02, 0x00, 12, 0, 14, 2,  // middle-only pal0
        };
        sgb_send(gb, sgb_cmd(0x04, p, 2));
    }
    CHECK_EQ(int(gb.sgb().attribute_tile(1, 1)), 3);    // outside -> pal3
    CHECK_EQ(int(gb.sgb().attribute_tile(2, 3)), 2);    // boundary -> middle pal2
    CHECK_EQ(int(gb.sgb().attribute_tile(4, 3)), 1);    // strictly inside -> pal1
    CHECK_EQ(int(gb.sgb().attribute_tile(6, 5)), 2);    // corner -> middle
    CHECK_EQ(int(gb.sgb().attribute_tile(1, 11)), 2);   // inside-only dataset
    CHECK_EQ(int(gb.sgb().attribute_tile(0, 10)), 2);   // auto middle = inside pal
    CHECK_EQ(int(gb.sgb().attribute_tile(13, 0)), 0);   // middle-only dataset
    CHECK_EQ(int(gb.sgb().attribute_tile(13, 1)), 3);   // interior untouched (D0 outside)

    // ATTR_LIN horizontal/vertical; out-of-range lines are ignored.
    {
        std::vector<uint8_t> p = {4,
                                  0x80 | (2 << 5) | 5,   // horizontal row 5 -> pal2
                                  10 | (1 << 5),         // vertical column 10 -> pal1
                                  0x80 | (3 << 5) | 18,  // row 18 invalid -> ignored
                                  0x80 | (3 << 5) | 19}; // row 19 invalid -> ignored
        sgb_send(gb, sgb_cmd(0x05, p));
    }
    for (int x = 0; x < 20; ++x) {
        CHECK_EQ(int(gb.sgb().attribute_tile(x, 5)), x == 10 ? 1 : 2);
    }
    for (int y = 0; y < 18; ++y) CHECK_EQ(int(gb.sgb().attribute_tile(10, y)), 1);

    // ATTR_DIV horizontal then vertical, palette field order.
    {
        // vertical line x=4: low(left) pal0, middle pal2, high(right) pal3
        sgb_send(gb, sgb_cmd(0x06, {0x20 | 0x03 | 0x00, 4}));
        CHECK_EQ(int(gb.sgb().attribute_tile(0, 0)), 0);
        CHECK_EQ(int(gb.sgb().attribute_tile(4, 0)), 2);
        CHECK_EQ(int(gb.sgb().attribute_tile(5, 0)), 3);
        // horizontal line y=9: low(above) pal1, middle pal3, high(below) pal0
        sgb_send(gb, sgb_cmd(0x06, {0x40 | 0x30 | 0x04 | 0x00, 9}));
        CHECK_EQ(int(gb.sgb().attribute_tile(0, 8)), 1);
        CHECK_EQ(int(gb.sgb().attribute_tile(0, 9)), 3);
        CHECK_EQ(int(gb.sgb().attribute_tile(0, 10)), 0);
    }

    // ATTR_CHR: set packing (set 1 in MSBs), horizontal wrap, vertical walk.
    {
        // start (18,3), 5 sets palettes [3,2,1,0,3] -> bytes 0xE4, 0xC0
        sgb_send(gb, sgb_cmd(0x07, {18, 3, 5, 0, 0, 0xE4, 0xC0}));
        CHECK_EQ(int(gb.sgb().attribute_tile(18, 3)), 3);
        CHECK_EQ(int(gb.sgb().attribute_tile(19, 3)), 2);
        CHECK_EQ(int(gb.sgb().attribute_tile(0, 4)), 1);
        CHECK_EQ(int(gb.sgb().attribute_tile(1, 4)), 0);
        CHECK_EQ(int(gb.sgb().attribute_tile(2, 4)), 3);
        // vertical direction from (19,16), 4 sets: only 2 fit before x==20.
        sgb_send(gb, sgb_cmd(0x07, {19, 16, 3, 0, 1, 0x1B, 0x00}));
        CHECK_EQ(int(gb.sgb().attribute_tile(19, 16)), 0);
        CHECK_EQ(int(gb.sgb().attribute_tile(19, 17)), 1);
        // invalid start is ignored
        const int unchanged = int(gb.sgb().attribute_tile(0, 0));
        sgb_send(gb, sgb_cmd(0x07, {20, 0, 1, 0, 0, 0xC0}));
        CHECK_EQ(int(gb.sgb().attribute_tile(0, 0)), unchanged);
    }

    // SOUND registers are stored and acknowledged; the sound units feed the
    // mix as an additional source (details tested in round16_sgb_commands).
    sgb_send(gb, sgb_cmd(0x08, {0x11, 0x22, 0x33, 0x44}));
    CHECK_EQ(int(gb.sgb().sound_a()), 0x11);
    CHECK_EQ(int(gb.sgb().sound_b()), 0x22);
    CHECK_EQ(int(gb.sgb().sound_attr()), 0x33);
    CHECK_EQ(int(gb.sgb().sound_music()), 0x44);

    // Reset pulse during a partial packet discards the partial data.
    {
        p1(gb, 0x00);
        p1(gb, 0x30);
        for (int i = 0; i < 64; ++i) {
            p1(gb, 0x10);
            p1(gb, 0x30);
        }
        p1(gb, 0x00);
        p1(gb, 0x30);
        const uint16_t a[3] = {YELLOW, CYAN, MAGENTA};
        const uint16_t b[3] = {GREEN, BLUE, WHITE};
        sgb_send(gb, sgb_cmd(0x00, pal_payload(RED, a, b)));
        CHECK_EQ(int(gb.sgb().palette_color(0, 1)), int(YELLOW));
    }

    // Zero-length and unknown commands are ignored and counted.
    const uint32_t accepted_before = gb.sgb().accepted_commands();
    const uint32_t ignored_before = gb.sgb().ignored_commands();
    {
        std::vector<uint8_t> zero_len = sgb_cmd(0x12, std::vector<uint8_t>(15, 0));
        zero_len[0] = uint8_t(0x12 << 3);  // length bits = 0
        sgb_send(gb, zero_len);
        sgb_send(gb, sgb_cmd(0x1A, {}));
    }
    CHECK_EQ(gb.sgb().accepted_commands(), accepted_before);
    CHECK_EQ(gb.sgb().ignored_commands(), ignored_before + 2);
    CHECK_EQ(int(gb.sgb().last_command()), 0x1A);
}

GB_TEST(sgb_bad_header_and_no_boot_disable) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    const uint16_t a[3] = {0x03E0, 0x7C00, 0x7FFF};
    const uint16_t b[3] = {0x03FF, 0x7FE0, 0x7C1F};
    const std::vector<uint8_t> pal = sgb_cmd(0x00, pal_payload(0x001F, a, b));

    struct Case {
        bool bad_checksum;
        uint8_t sgb_flag;
        uint8_t licensee;
    };
    const Case cases[] = {{true, 0x03, 0x33}, {false, 0x00, 0x33}, {false, 0x03, 0x32}};
    for (const auto& c : cases) {
        GameBoy gb;
        CHECK(gb.set_sgb(true));
        CHECK(gb.set_boot_rom(make_sgb_boot(c.bad_checksum, c.sgb_flag, c.licensee)));
        std::string error;
        CHECK(gb.load_rom(rom, &error));
        for (int i = 0; i < 3; ++i) gb.run_frame();
        CHECK(!gb.sgb_active());
        CHECK(gb.sgb().commands_disabled());
        sgb_send(gb, pal);
        CHECK_EQ(int(gb.sgb().palette_color(0, 1)), 0);
        CHECK_EQ(gb.sgb().accepted_commands(), 0u);
    }

    // SGB hardware without any boot ROM: explicit set_sgb(true) enables SGB
    // mode directly, so commands are accepted and colours are composed. The
    // default machine (no set_sgb) stays plain DMG.
    GameBoy no_boot;
    CHECK(no_boot.set_sgb(true));
    std::string error;
    CHECK(no_boot.load_rom(rom, &error));
    CHECK(no_boot.sgb_hardware());
    CHECK(no_boot.sgb_active());
    sgb_send(no_boot, pal);
    CHECK_EQ(int(no_boot.sgb().palette_color(0, 1)), int(a[0]));
    GameBoy plain;
    CHECK_MSG(plain.load_rom(rom, &error), error);
    CHECK(!plain.sgb_hardware());
    CHECK(!plain.sgb_active());
    for (int i = 0; i < 3; ++i) {
        no_boot.run_frame();
        plain.run_frame();
    }
    CHECK(pixel(no_boot, 0, 0) != pixel(plain, 0, 0));  // SGB colourisation active
    // Top-left tile 1 has DMG colour index 2 -> BGP shade 2 -> palette 0, colour 2.
    CHECK_EQ(pixel(no_boot, 0, 0), Sgb::sgb_color_to_argb(a[1]));

    // SGB hardware is DMG-based: KEY1 and FF56 behave as DMG.
    CHECK_EQ(int(no_boot.read(0xFF4D)), 0xFF);
    CHECK_EQ(int(no_boot.read(0xFF56)), 0xFF);
}

GB_TEST(sgb_rom_commands_render_and_mask) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/sgb_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (sgb_test.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    CHECK(gb.set_sgb(true));
    CHECK(gb.set_boot_rom(make_sgb_boot()));
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    int guard = 0;
    while (guard++ < 8 && !serial_contains(gb, "SGBOK")) gb.run_frame();
    CHECK_EQ(serial_string(gb), std::string("SGBOK"));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK(gb.sgb_active());
    CHECK_EQ(int(gb.sgb().mask_mode()), 0);
    CHECK_EQ(gb.sgb().accepted_commands(), 9u);
    CHECK_EQ(int(gb.sgb().last_command()), 0x17);
    CHECK_EQ(gb.sgb().packets_received(), 16u);

    // Palettes from PAL01/23/03 (PAL03 last overwrites palette 0 and 3).
    CHECK_EQ(int(gb.sgb().palette_color(0, 0)), 0x001F);
    CHECK_EQ(int(gb.sgb().palette_color(1, 0)), 0x001F);
    CHECK_EQ(int(gb.sgb().palette_color(0, 1)), 0x7C00);
    CHECK_EQ(int(gb.sgb().palette_color(0, 2)), 0x7FFF);
    CHECK_EQ(int(gb.sgb().palette_color(0, 3)), 0x03E0);
    CHECK_EQ(int(gb.sgb().palette_color(1, 1)), 0x03FF);
    CHECK_EQ(int(gb.sgb().palette_color(1, 2)), 0x7FE0);
    CHECK_EQ(int(gb.sgb().palette_color(2, 1)), 0x7FFF);
    CHECK_EQ(int(gb.sgb().palette_color(3, 1)), 0x7FE0);
    CHECK_EQ(int(gb.sgb().palette_color(3, 3)), 0x03FF);

    // Attribute map: ATTR_DIV base, ATTR_LIN lines, ATTR_CHR block, ATTR_BLK.
    CHECK_EQ(int(gb.sgb().attribute_tile(0, 0)), 0);
    CHECK_EQ(int(gb.sgb().attribute_tile(1, 0)), 1);
    CHECK_EQ(int(gb.sgb().attribute_tile(2, 0)), 2);
    CHECK_EQ(int(gb.sgb().attribute_tile(3, 0)), 3);
    CHECK_EQ(int(gb.sgb().attribute_tile(4, 0)), 1);
    CHECK_EQ(int(gb.sgb().attribute_tile(5, 0)), 2);
    CHECK_EQ(int(gb.sgb().attribute_tile(6, 0)), 2);   // from ATTR_DIV x>4
    CHECK_EQ(int(gb.sgb().attribute_tile(6, 5)), 3);   // horizontal line y=5 pal3
    CHECK_EQ(int(gb.sgb().attribute_tile(7, 5)), 0);   // vertical x=7 pal0 wins (later)
    CHECK_EQ(int(gb.sgb().attribute_tile(7, 6)), 0);
    CHECK_EQ(int(gb.sgb().attribute_tile(0, 14)), 1);  // horizontal y=14 pal1
    CHECK_EQ(int(gb.sgb().attribute_tile(15, 3)), 2);  // vertical x=15 pal2
    CHECK_EQ(int(gb.sgb().attribute_tile(8, 1)), 3);   // ATTR_BLK rect -> pal3
    CHECK_EQ(int(gb.sgb().attribute_tile(10, 2)), 3);
    CHECK_EQ(int(gb.sgb().attribute_tile(12, 1)), 0);  // second rect -> pal0
    CHECK_EQ(int(gb.sgb().attribute_tile(9, 4)), 1);   // third rect -> pal1
    CHECK_EQ(int(gb.sgb().attribute_tile(6, 1)), 2);   // untouched from DIV
    CHECK_EQ(int(gb.sgb().sound_a()), 0x11);
    CHECK_EQ(int(gb.sgb().sound_b()), 0x22);
    CHECK_EQ(int(gb.sgb().sound_attr()), 0x33);
    CHECK_EQ(int(gb.sgb().sound_music()), 0x44);

    for (int i = 0; i < 3; ++i) gb.run_frame();
    // cell (0,0): tile 0 (shade 1), palette 0 colour 1 = blue 0x7C00
    CHECK_EQ(pixel(gb, 0, 0), 0xFF0000FFu);
    // cell (1,0): tile 1 (shade 2), palette 1 colour 2 = cyan 0x7FE0
    CHECK_EQ(pixel(gb, 8, 0), 0xFF00FFFFu);
    // cell (2,0): tile 0 (shade 1), palette 2 colour 1 = white 0x7FFF
    CHECK_EQ(pixel(gb, 16, 0), 0xFFFFFFFFu);
    // cell (0,1): tile 2 (shade 3), palette 0 colour 3 = green 0x03E0
    CHECK_EQ(pixel(gb, 0, 8), 0xFF00FF00u);

    const std::vector<uint32_t> live(gb.framebuffer(), gb.framebuffer() + 160 * 144);
    const std::vector<uint8_t> state = gb.save_state();
    CHECK_EQ(int(state[4]), 5);

    // MASK_EN 1: freeze holds the last SGB picture.
    sgb_send(gb, sgb_cmd(0x17, {1}));
    CHECK_EQ(int(gb.sgb().mask_mode()), 1);
    gb.run_frame();
    CHECK(std::equal(live.begin(), live.end(), gb.framebuffer()));
    // A palette change while frozen must not affect the displayed frame.
    {
        const uint16_t a[3] = {0x7FFF, 0x7FFF, 0x7FFF};
        const uint16_t b[3] = {0x0000, 0x0000, 0x0000};
        sgb_send(gb, sgb_cmd(0x00, pal_payload(0x001F, a, b)));
    }
    gb.run_frame();
    CHECK(std::equal(live.begin(), live.end(), gb.framebuffer()));

    // MASK_EN 2: black screen.
    sgb_send(gb, sgb_cmd(0x17, {2}));
    gb.run_frame();
    CHECK_EQ(pixel(gb, 0, 0), 0xFF000000u);
    CHECK_EQ(pixel(gb, 8, 0), 0xFF000000u);

    // MASK_EN 3: colour 0 of the shared palette (red 0x001F -> 0xFFFF0000).
    sgb_send(gb, sgb_cmd(0x17, {3}));
    gb.run_frame();
    CHECK_EQ(pixel(gb, 0, 0), 0xFFFF0000u);
    CHECK_EQ(pixel(gb, 159, 143), 0xFFFF0000u);

    // MASK_EN 0 + restore: live colourisation returns with the new palette 0.
    {
        const uint16_t a[3] = {0x001F, 0x001F, 0x001F};
        const uint16_t b[3] = {0x0000, 0x0000, 0x0000};
        sgb_send(gb, sgb_cmd(0x00, pal_payload(0x0000, a, b)));
    }
    sgb_send(gb, sgb_cmd(0x17, {0}));
    gb.run_frame();
    CHECK_EQ(pixel(gb, 0, 0), 0xFFFF0000u);  // palette 0 colour 1 = red now

    // Save-state roundtrip restores the SGB receiver, colours, attributes,
    // mask mode, sound registers and the frozen display buffer.
    error.clear();
    CHECK_MSG(gb.load_state(state, &error), error);
    CHECK(gb.sgb_active());
    CHECK_EQ(int(gb.sgb().mask_mode()), 0);
    CHECK_EQ(int(gb.sgb().palette_color(0, 1)), 0x7C00);
    CHECK_EQ(int(gb.sgb().attribute_tile(8, 1)), 3);
    CHECK_EQ(int(gb.sgb().sound_music()), 0x44);
    CHECK_EQ(gb.sgb().packets_received(), 16u);
    CHECK(gb.save_state() == state);
    gb.run_frame();
    CHECK(std::equal(live.begin(), live.end(), gb.framebuffer()));
}

GB_TEST(sgb_palette_set_attributes_mask_extended) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (dmg_basic.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    CHECK(gb.set_sgb(true));
    CHECK(gb.set_boot_rom(make_sgb_boot()));
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    for (int i = 0; i < 3; ++i) gb.run_frame();
    CHECK(gb.sgb_active());
    const uint32_t accepted0 = gb.sgb().accepted_commands();

    // PAL_SET coverage: PAL12 (cmd 0x03) sets palettes 1/2 and the shared
    // colour 0 of all four palettes without touching palettes 0/3 colours 1-3.
    const uint16_t a1[3] = {0x001F, 0x03E0, 0x7C00};
    const uint16_t b1[3] = {0x03FF, 0x7FE0, 0x7FFF};
    sgb_send(gb, sgb_cmd(0x03, pal_payload(0x1234, a1, b1)));
    CHECK_EQ(int(gb.sgb().palette_color(0, 0)), 0x1234);
    CHECK_EQ(int(gb.sgb().palette_color(3, 0)), 0x1234);
    CHECK_EQ(int(gb.sgb().palette_color(1, 1)), 0x001F);
    CHECK_EQ(int(gb.sgb().palette_color(1, 2)), 0x03E0);
    CHECK_EQ(int(gb.sgb().palette_color(1, 3)), 0x7C00);
    CHECK_EQ(int(gb.sgb().palette_color(2, 1)), 0x03FF);
    CHECK_EQ(int(gb.sgb().palette_color(2, 2)), 0x7FE0);
    CHECK_EQ(int(gb.sgb().palette_color(2, 3)), 0x7FFF);
    CHECK_EQ(int(gb.sgb().palette_color(0, 1)), 0);
    CHECK_EQ(int(gb.sgb().palette_color(3, 1)), 0);
    // PAL01 then PAL23: independent palettes, shared colour 0 follows the last
    // palette command's colour 0.
    const uint16_t a2[3] = {0x7C00, 0x7C00, 0x7C00};
    const uint16_t b2[3] = {0x03E0, 0x03E0, 0x03E0};
    sgb_send(gb, sgb_cmd(0x00, pal_payload(0x001F, a2, b2)));
    const uint16_t a3[3] = {0x001F, 0x7FFF, 0x03FF};
    const uint16_t b3[3] = {0x7FE0, 0x03E0, 0x7C00};
    sgb_send(gb, sgb_cmd(0x01, pal_payload(0x03E0, a3, b3)));
    CHECK_EQ(int(gb.sgb().palette_color(0, 0)), 0x03E0);
    CHECK_EQ(int(gb.sgb().palette_color(0, 1)), 0x7C00);
    CHECK_EQ(int(gb.sgb().palette_color(0, 3)), 0x7C00);
    CHECK_EQ(int(gb.sgb().palette_color(1, 1)), 0x03E0);
    CHECK_EQ(int(gb.sgb().palette_color(1, 3)), 0x03E0);
    CHECK_EQ(int(gb.sgb().palette_color(2, 1)), 0x001F);
    CHECK_EQ(int(gb.sgb().palette_color(2, 3)), 0x03FF);
    CHECK_EQ(int(gb.sgb().palette_color(3, 1)), 0x7FE0);
    CHECK_EQ(int(gb.sgb().palette_color(3, 3)), 0x7C00);
    CHECK_EQ(gb.sgb().accepted_commands(), accepted0 + 3);

    // ATTR_DIV with attr=0/line=0 clears the whole 20x18 attribute map to 0.
    sgb_send(gb, sgb_cmd(0x06, {0x00, 0x00}));
    for (int y = 0; y < 18; ++y) {
        CHECK_EQ(int(gb.sgb().attribute_tile(0, y)), 0);
        CHECK_EQ(int(gb.sgb().attribute_tile(19, y)), 0);
    }

    // ATTR_BLK outside-only (control bit 2): the boundary falls back to the
    // outside palette; only the strictly inside tiles stay unchanged.
    sgb_send(gb, sgb_cmd(0x04, {1, 0x04, 0x20, 2, 2, 5, 5}, 2));
    CHECK_EQ(int(gb.sgb().attribute_tile(0, 0)), 2);
    CHECK_EQ(int(gb.sgb().attribute_tile(5, 5)), 2);
    CHECK_EQ(int(gb.sgb().attribute_tile(3, 3)), 0);
    CHECK_EQ(int(gb.sgb().attribute_tile(2, 3)), 2);

    // ATTR_BLK inside-only (control bit 0): middle falls back to the inside
    // palette, so inside and boundary get palette 1.
    sgb_send(gb, sgb_cmd(0x04, {1, 0x01, 0x01, 4, 4, 7, 7}, 2));
    CHECK_EQ(int(gb.sgb().attribute_tile(5, 5)), 1);
    CHECK_EQ(int(gb.sgb().attribute_tile(4, 5)), 1);
    CHECK_EQ(int(gb.sgb().attribute_tile(7, 7)), 1);
    CHECK_EQ(int(gb.sgb().attribute_tile(3, 5)), 2);  // outside keeps pal2

    // ATTR_BLK inside/middle/outside all enabled.
    // control 0x07, palettes: inside 1 | middle 2<<2 | outside 3<<4 = 0x39.
    sgb_send(gb, sgb_cmd(0x04, {1, 0x07, 0x39, 6, 6, 9, 9}, 2));
    CHECK_EQ(int(gb.sgb().attribute_tile(7, 7)), 1);
    CHECK_EQ(int(gb.sgb().attribute_tile(6, 7)), 2);
    CHECK_EQ(int(gb.sgb().attribute_tile(9, 9)), 2);
    CHECK_EQ(int(gb.sgb().attribute_tile(0, 0)), 3);
    CHECK_EQ(int(gb.sgb().attribute_tile(5, 5)), 3);
    // Invalid ATTR_BLK count (> 0x12) is ignored completely.
    sgb_send(gb, sgb_cmd(0x04, {0x13, 0x07, 0x39, 0, 0, 19, 17}, 2));
    CHECK_EQ(int(gb.sgb().attribute_tile(7, 7)), 1);
    CHECK_EQ(int(gb.sgb().attribute_tile(0, 0)), 3);

    // ATTR_LIN horizontal/vertical with palette selection and out-of-range
    // lines ignored.
    sgb_send(gb, sgb_cmd(0x06, {0x00, 0x00}));
    sgb_send(gb, sgb_cmd(0x05, {4, 0xC0, 0x23, 0xD4, 0x79}));
    CHECK_EQ(int(gb.sgb().attribute_tile(5, 0)), 2);   // horizontal y=0 pal2
    CHECK_EQ(int(gb.sgb().attribute_tile(3, 5)), 1);   // vertical x=3 pal1
    CHECK_EQ(int(gb.sgb().attribute_tile(6, 1)), 0);   // untouched
    CHECK_EQ(int(gb.sgb().attribute_tile(19, 0)), 2);
    CHECK_EQ(int(gb.sgb().attribute_tile(3, 17)), 1);

    // ATTR_CHR vertical direction wraps to the next column; count is clamped
    // to the data actually present.
    sgb_send(gb, sgb_cmd(0x06, {0x00, 0x00}));
    sgb_send(gb, sgb_cmd(0x07, {2, 14, 8, 0, 1, 0x6C, 0xD2}));
    CHECK_EQ(int(gb.sgb().attribute_tile(2, 14)), 1);
    CHECK_EQ(int(gb.sgb().attribute_tile(2, 15)), 2);
    CHECK_EQ(int(gb.sgb().attribute_tile(2, 16)), 3);
    CHECK_EQ(int(gb.sgb().attribute_tile(2, 17)), 0);
    CHECK_EQ(int(gb.sgb().attribute_tile(3, 0)), 3);
    CHECK_EQ(int(gb.sgb().attribute_tile(3, 1)), 1);
    CHECK_EQ(int(gb.sgb().attribute_tile(3, 2)), 0);
    CHECK_EQ(int(gb.sgb().attribute_tile(3, 3)), 2);
    sgb_send(gb, sgb_cmd(0x07, {0, 0, 100, 0, 0, 0xE4}));  // 100 requested, 4 present
    CHECK_EQ(int(gb.sgb().attribute_tile(0, 0)), 3);
    CHECK_EQ(int(gb.sgb().attribute_tile(1, 0)), 2);
    CHECK_EQ(int(gb.sgb().attribute_tile(4, 0)), 0);

    // MASK_EN 1 freezes the last composed picture even if palettes change.
    {
        const uint16_t a[3] = {0x001F, 0x03E0, 0x7C00};
        const uint16_t b[3] = {0x03FF, 0x7FE0, 0x7FFF};
        sgb_send(gb, sgb_cmd(0x00, pal_payload(0x001F, a, b)));
    }
    sgb_send(gb, sgb_cmd(0x06, {0x00, 0x00}));
    for (int i = 0; i < 2; ++i) gb.run_frame();
    const std::vector<uint32_t> live(gb.framebuffer(), gb.framebuffer() + 160 * 144);
    sgb_send(gb, sgb_cmd(0x17, {1}));
    {
        const uint16_t a[3] = {0x7FFF, 0x7FFF, 0x7FFF};
        const uint16_t b[3] = {0x0000, 0x0000, 0x0000};
        sgb_send(gb, sgb_cmd(0x00, pal_payload(0x03E0, a, b)));
    }
    gb.run_frame();
    CHECK(std::equal(live.begin(), live.end(), gb.framebuffer()));
    // MASK_EN 2 fills the screen black.
    sgb_send(gb, sgb_cmd(0x17, {2}));
    gb.run_frame();
    CHECK_EQ(pixel(gb, 0, 0), 0xFF000000u);
    CHECK_EQ(pixel(gb, 80, 72), 0xFF000000u);
    // MASK_EN 3 shows colour 0 of the shared palette (green 0x03E0).
    sgb_send(gb, sgb_cmd(0x17, {3}));
    gb.run_frame();
    CHECK(gb.sgb().color0_argb() == 0xFF00FF00u);
    CHECK_EQ(pixel(gb, 0, 0), 0xFF00FF00u);
    CHECK_EQ(pixel(gb, 159, 143), 0xFF00FF00u);
    // MASK_EN 0 cancels and the updated palette 0 colour 1 (white) shows.
    sgb_send(gb, sgb_cmd(0x17, {0}));
    gb.run_frame();
    CHECK_EQ(int(gb.sgb().mask_mode()), 0);
    CHECK_EQ(pixel(gb, 0, 0), 0xFFFFFFFFu);  // dmg_basic tile pixel is shade 1
}

GB_TEST(sgb_handshake_deterministic_and_fallback) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/sgb_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (sgb_test.gb missing)");
    if (rom.empty()) return;
    // Two identical SGB machines must produce identical handshake results,
    // commands and frames.
    GameBoy a;
    GameBoy b;
    CHECK(a.set_sgb(true));
    CHECK(b.set_sgb(true));
    CHECK(a.set_boot_rom(make_sgb_boot()));
    CHECK(b.set_boot_rom(make_sgb_boot()));
    std::string error;
    CHECK_MSG(a.load_rom(rom, &error), error);
    CHECK_MSG(b.load_rom(rom, &error), error);
    for (int i = 0; i < 8; ++i) {
        a.run_frame();
        b.run_frame();
    }
    CHECK_EQ(serial_string(a), std::string("SGBOK"));
    CHECK_EQ(serial_string(b), std::string("SGBOK"));
    CHECK(a.sgb_active());
    CHECK(b.sgb_active());
    CHECK_EQ(a.sgb().packets_received(), b.sgb().packets_received());
    CHECK_EQ(a.sgb().accepted_commands(), b.sgb().accepted_commands());
    CHECK_EQ(a.sgb().packets_received(), 16u);
    CHECK_EQ(a.sgb().accepted_commands(), 9u);
    for (int p = 0; p < 4; ++p) {
        for (int c = 0; c < 4; ++c) {
            CHECK_EQ(int(a.sgb().palette_color(p, c)), int(b.sgb().palette_color(p, c)));
        }
    }
    for (int y = 0; y < 18; ++y) {
        for (int x = 0; x < 20; ++x) {
            CHECK_EQ(int(a.sgb().attribute_tile(x, y)), int(b.sgb().attribute_tile(x, y)));
        }
    }
    CHECK_EQ(int(a.read(0xC010)), 0x5A);
    CHECK_EQ(std::memcmp(a.framebuffer(), b.framebuffer(), 160 * 144 * 4), 0);
    CHECK(a.save_state() == b.save_state());

    // Without the boot-ROM handshake but with explicit set_sgb(true), the
    // same SGB cartridge is accepted directly: commands and SGB colours work
    // deterministically, while the default machine stays plain DMG.
    GameBoy sgb_no_boot;
    CHECK(sgb_no_boot.set_sgb(true));
    CHECK_MSG(sgb_no_boot.load_rom(rom, &error), error);
    GameBoy plain;
    CHECK_MSG(plain.load_rom(rom, &error), error);
    for (int i = 0; i < 8; ++i) {
        sgb_no_boot.run_frame();
        plain.run_frame();
    }
    CHECK(sgb_no_boot.sgb_hardware());
    CHECK(sgb_no_boot.sgb_active());
    CHECK_EQ(sgb_no_boot.sgb().accepted_commands(), 9u);
    // No boot-ROM header packets in this path: only the command packets.
    CHECK_EQ(sgb_no_boot.sgb().packets_received(), 10u);
    CHECK_EQ(int(sgb_no_boot.read(0xC010)), 0x5A);
    CHECK(std::memcmp(sgb_no_boot.framebuffer(), plain.framebuffer(), 160 * 144 * 4) != 0);
}

// ---------------------------------------------------------------------------
// Rumble output, callback and MBC7 skeleton
// ---------------------------------------------------------------------------

GB_TEST(cart_rumble_callback_and_mbc7_skeleton) {
    // MBC5 rumble cart: callback fires on every output transition.
    Cartridge cart;
    std::string error;
    std::vector<uint8_t> rom = make_rom(131072, 0x1E, 0x02, 0x05, "MBC5RUMBLE");
    mark_banks(rom, 8);
    CHECK_MSG(cart.load(rom, &error), error);
    std::vector<int> events;
    int user_value = 7;
    cart.set_rumble_callback([&](bool active) {
        (void)user_value;
        events.push_back(active ? 1 : 0);
    });
    CHECK(!cart.rumble_active());
    cart.write_control(0x4000, 0x08);
    CHECK(cart.rumble_active());
    cart.write_control(0x4000, 0x0A);  // still on (same output)
    cart.write_control(0x4000, 0x02);  // off
    CHECK(!cart.rumble_active());
    cart.write_control(0x4000, 0x0D);  // on, RAM bank 5
    CHECK(cart.rumble_active());
    CHECK_EQ(int(cart.ram_bank_selected()), 5);
    cart.write_control(0x4000, 0x04);  // off
    CHECK_EQ(events.size(), 4u);
    if (events.size() == 4) {
        CHECK_EQ(events[0], 1);
        CHECK_EQ(events[1], 0);
        CHECK_EQ(events[2], 1);
        CHECK_EQ(events[3], 0);
    }

    // Non-rumble MBC5: bit 3 is a plain RAM bank bit and never drives rumble.
    Cartridge plain;
    std::vector<uint8_t> plain_rom = make_rom(131072, 0x1B, 0x02, 0x04, "MBC5PLAIN");
    CHECK_MSG(plain.load(plain_rom, &error), error);
    std::vector<int> plain_events;
    plain.set_rumble_callback([&](bool active) { plain_events.push_back(active ? 1 : 0); });
    plain.write_control(0x4000, 0x08);
    CHECK(!plain.rumble_active());
    CHECK_EQ(int(plain.ram_bank_selected()), 8);
    CHECK(plain_events.empty());

    // MBC7 skeleton: cart type 0x22, 16 banks, no external cart RAM.
    Cartridge mbc7;
    std::vector<uint8_t> rom7 = make_rom(262144, 0x22, 0x03, 0x00, "MBC7SKEL");
    for (size_t b = 0; b < 16; ++b) rom7[b * 0x4000 + 0x100] = uint8_t(0x40 + b);
    CHECK_MSG(mbc7.load(rom7, &error), error);
    CHECK(mbc7.mapper() == Mapper::MBC7);
    CHECK(mbc7.header().has_rumble);
    CHECK(mbc7.header().has_battery);
    CHECK(mbc7.header().has_ram);
    CHECK(!mbc7.has_ram());
    CHECK(mbc7.ram().empty());
    CHECK_EQ(mbc7.rom_banks(), size_t(16));
    CHECK_EQ(int(mbc7.read(0x4100)), 0x41);  // default bank 1
    mbc7.write_control(0x2000, 0x05);
    CHECK_EQ(int(mbc7.read(0x4100)), 0x45);
    mbc7.write_control(0x2000, 0x00);
    CHECK_EQ(int(mbc7.read(0x4100)), 0x40);  // bank 0 maps bank 0
    CHECK(!mbc7.rumble_active());  // MBC7 skeleton never drives the motor

    // Dual enable gates: both 0x0000=0x0A and 0x4000=0x40 are required.
    CHECK_EQ(int(mbc7.read_ram(0xA060)), 0xFF);
    mbc7.write_control(0x0000, 0x0A);
    CHECK_EQ(int(mbc7.read_ram(0xA060)), 0xFF);
    mbc7.write_control(0x4000, 0x40);
    CHECK_EQ(int(mbc7.read_ram(0xA060)), 0x00);
    CHECK_EQ(int(mbc7.read_ram(0xA070)), 0xFF);
    CHECK_EQ(int(mbc7.read_ram(0xA020)), 0x00);  // cleared latch X = 0x8000
    CHECK_EQ(int(mbc7.read_ram(0xA030)), 0x80);
    CHECK_EQ(int(mbc7.read_ram(0xA040)), 0x00);
    CHECK_EQ(int(mbc7.read_ram(0xA050)), 0x80);
    mbc7.write_ram(0xA000, 0x55);
    mbc7.write_ram(0xA010, 0xAA);  // latch neutral fixed value (no sensor)
    CHECK_EQ(int(mbc7.read_ram(0xA020)), 0xD0);
    CHECK_EQ(int(mbc7.read_ram(0xA030)), 0x81);
    CHECK_EQ(int(mbc7.read_ram(0xA040)), 0xD0);
    CHECK_EQ(int(mbc7.read_ram(0xA050)), 0x81);
    mbc7.write_ram(0xA080, 0xC2);  // CS, CLK, DI
    CHECK_EQ(int(mbc7.read_ram(0xA080)), 0xFF);  // bits 2-5 high, DO ready (1)
    mbc7.write_ram(0xA080, 0x00);
    CHECK_EQ(int(mbc7.read_ram(0xA080)), 0x3D);
    mbc7.write_ram(0xA090, 0x12);
    CHECK_EQ(int(mbc7.read_ram(0xA090)), 0xFF);
    CHECK_EQ(int(mbc7.read_ram(0xA0F0)), 0xFF);
    CHECK_EQ(int(mbc7.read_ram(0xB000)), 0xFF);
    mbc7.write_control(0x2000, 0x05);
    CHECK_EQ(int(mbc7.read_ram(0xA030)), 0x81);  // bank switching keeps register state

    // Mapper state survives serialization.
    StateIO out;
    mbc7.serialize(out);
    const std::vector<uint8_t> blob = out.take();
    mbc7.write_control(0x0000, 0x00);
    mbc7.write_control(0x2000, 0x01);
    mbc7.write_ram(0xA000, 0x55);
    CHECK_EQ(int(mbc7.read_ram(0xA030)), 0xFF);
    StateIO in = StateIO::reader(blob);
    mbc7.serialize(in);
    CHECK(in.ok());
    CHECK_EQ(int(mbc7.read(0x4100)), 0x45);
    CHECK_EQ(int(mbc7.read_ram(0xA020)), 0xD0);
    CHECK_EQ(int(mbc7.read_ram(0xA080)), 0x3D);
}

GB_TEST(system_rumble_rom_and_non_rumble) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/rumble_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (rumble_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    std::vector<int> events;
    gb.set_rumble_callback([&](bool active) { events.push_back(active ? 1 : 0); });
    int guard = 0;
    int on_frames = 0;
    int on_tile = 0;
    int off_tile = 0;
    uint32_t on_pixel = 0;
    uint32_t off_pixel = 0;
    bool saw_on = false;
    while (guard++ < 15 && !serial_contains(gb, "RUMBLEOK")) {
        gb.run_frame();
        if (gb.rumble_active()) {
            ++on_frames;
            saw_on = true;
            on_tile = gb.read(0x990D);
            on_pixel = gb.framebuffer()[0];
        } else if (saw_on && off_tile == 0) {
            off_tile = gb.read(0x990D);
            off_pixel = gb.framebuffer()[0];
        }
    }
    CHECK_MSG(serial_contains(gb, "RUMBLEOK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    CHECK_EQ(events.size(), 4u);
    if (events.size() == 4) {
        CHECK_EQ(events[0], 1);
        CHECK_EQ(events[1], 0);
        CHECK_EQ(events[2], 1);
        CHECK_EQ(events[3], 0);
    }
    CHECK(!gb.rumble_active());
    // The motor stays on across several frames and the status screen shows
    // MOTOR ON (inverted colours, tile 'N') then MOTOR OFF (tile 'F').
    CHECK(on_frames >= 2);
    CHECK_EQ(on_tile, 5);
    CHECK_EQ(off_tile, 6);
    CHECK(on_pixel != 0 && off_pixel != 0);
    CHECK(on_pixel != off_pixel);

    // Non-rumble MBC5 test ROM: writing bit 3 switches RAM banks only.
    const std::vector<uint8_t> plain_rom = read_file(rom_dir() + "/mbc5_test.gb");
    CHECK(!plain_rom.empty());
    GameBoy plain;
    CHECK_MSG(plain.load_rom(plain_rom, &error), error);
    std::vector<int> plain_events;
    plain.set_rumble_callback([&](bool active) { plain_events.push_back(active ? 1 : 0); });
    plain.write(0x4000, 0x08);
    CHECK(!plain.rumble_active());
    CHECK_EQ(int(plain.cartridge().ram_bank_selected()), 8);
    for (int i = 0; i < 5; ++i) plain.run_frame();
    CHECK(plain_events.empty());
}

// ---------------------------------------------------------------------------
// GBC infrared port (FF56) and two coupled CGB cores
// ---------------------------------------------------------------------------

GB_TEST(system_ir_port_and_coupled_rom) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!cgb_rom.empty() && !dmg_rom.empty());
    if (cgb_rom.empty() || dmg_rom.empty()) return;
    std::string error;

    GameBoy a;
    GameBoy b;
    CHECK_MSG(a.load_rom(cgb_rom, &error), error);
    CHECK_MSG(b.load_rom(cgb_rom, &error), error);
    CHECK(a.is_cgb() && b.is_cgb());
    CHECK(!a.connect_infrared(a));
    CHECK_EQ(int(a.read(0xFF56)), 0x3E);
    a.write(0xFF56, 0x00);
    CHECK_EQ(int(a.read(0xFF56)), 0x3E);
    a.write(0xFF56, 0xC0);
    CHECK_EQ(int(a.read(0xFF56)), 0xFE);
    a.write(0xFF56, 0x01);
    CHECK_EQ(int(a.read(0xFF56)), 0x3F);  // bit0 LED readback, bit1 still 1
    CHECK(a.connect_infrared(b));
    // Settle with both LEDs off: the receiver needs ~512 base clocks
    // (128 M-cycles) after a 00->C0 enable transition.
    a.write(0xFF56, 0xC0);
    b.write(0xFF56, 0xC0);
    for (int i = 0; i < 140; ++i) {
        a.tick();
        b.tick();
    }
    CHECK_EQ(int(b.read(0xFF56) & 0x02), 0x02);

    // Receiver latches the peer LED edge at the base clock (one tick later).
    a.write(0xFF56, 0xC1);  // LED on
    CHECK_EQ(int(b.read(0xFF56) & 0x02), 0x02);  // not sampled yet
    b.tick();
    CHECK_EQ(int(b.read(0xFF56) & 0x02), 0x00);
    CHECK_EQ(int(b.read(0xFF56)), 0xFC);
    CHECK(a.ir_receiving_light() == false);

    // Read enable needs both RP bits 7 and 6; otherwise bit 1 stays 1.
    b.write(0xFF56, 0x40);
    b.tick();
    CHECK_EQ(int(b.read(0xFF56) & 0x02), 0x02);
    CHECK_EQ(int(b.read(0xFF56)), 0x7E);
    b.write(0xFF56, 0x80);
    b.tick();
    CHECK_EQ(int(b.read(0xFF56)), 0xBE);
    b.write(0xFF56, 0xC0);
    for (int i = 0; i < 140; ++i) b.tick();  // settle the re-enable
    CHECK_EQ(int(b.read(0xFF56)), 0xFC);
    // Bits 2-5 always read 1; bits 0 and 6-7 read back written values.
    b.write(0xFF56, 0xC0 | 0x3C);
    CHECK_EQ(int(b.read(0xFF56) & 0x3C), 0x3C);
    CHECK_EQ(int(b.read(0xFF56) & 0xC1), 0xC0);

    // Peer LED off -> receiver bit1 returns to 1.
    a.write(0xFF56, 0xC0);
    CHECK_EQ(int(b.read(0xFF56) & 0x02), 0x00);  // still latched light
    b.tick();
    CHECK_EQ(int(b.read(0xFF56) & 0x02), 0x02);

    // Reverse direction.
    b.write(0xFF56, 0xC1);
    a.write(0xFF56, 0xC0);
    a.tick();
    CHECK_EQ(int(a.read(0xFF56) & 0x02), 0x00);
    CHECK(a.ir_receiving_light());

    // Save-state stores RP and the latched light level; the peer coupling is
    // host wiring and stays connected.
    const std::vector<uint8_t> state_a = a.save_state();
    CHECK_EQ(int(state_a[4]), 5);
    b.write(0xFF56, 0xC0);
    a.write(0xFF56, 0xC0);
    a.tick();
    CHECK(!a.ir_receiving_light());
    CHECK_MSG(a.load_state(state_a, &error), error);
    CHECK_EQ(int(a.ir_rp()), 0xC0);
    CHECK(a.ir_receiving_light());
    a.tick();  // peer B LED is now off -> latch updates
    CHECK(!a.ir_receiving_light());

    // Double speed still samples at the base clock; RP reads work.
    a.write(0xFF4D, 0x01);
    a.cpu_stop();
    finish_stop_wait(a);
    CHECK(a.double_speed());
    a.write(0xFF56, 0xC1);
    b.write(0xFF56, 0xC0);
    b.tick();
    CHECK_EQ(int(b.read(0xFF56) & 0x02), 0x00);

    // Disconnect: no further coupling.
    b.disconnect_infrared();
    a.write(0xFF56, 0xC0);
    a.write(0xFF56, 0xC1);
    b.tick();
    CHECK_EQ(int(b.read(0xFF56) & 0x02), 0x02);

    // DMG / compatibility cores have no IR port.
    GameBoy dmg;
    CHECK_MSG(dmg.load_rom(dmg_rom, &error), error);
    CHECK(!dmg.is_cgb());
    CHECK_EQ(int(dmg.read(0xFF56)), 0xFF);
    dmg.write(0xFF56, 0xC1);
    CHECK_EQ(int(dmg.read(0xFF56)), 0xFF);
    CHECK(!dmg.connect_infrared(a));
    GameBoy compat;
    CHECK(compat.set_hardware_mode(2, &error));
    CHECK_MSG(compat.load_rom(dmg_rom, &error), error);
    CHECK(compat.dmg_compat());
    CHECK_EQ(int(compat.read(0xFF56)), 0xFF);
    CHECK(!compat.connect_infrared(a));

    // Two coupled CGB cores running the same IR test ROM: the master (Start
    // held) sends 0xA5, the slave echoes 0x5A; both verify the exchange.
    const std::vector<uint8_t> ir_rom = read_file(rom_dir() + "/ir_test.gb");
    CHECK_MSG(!ir_rom.empty(), "run `make roms` first (ir_test.gb missing)");
    if (ir_rom.empty()) return;
    GameBoy master;
    GameBoy slave;
    CHECK_MSG(master.load_rom(ir_rom, &error), error);
    CHECK_MSG(slave.load_rom(ir_rom, &error), error);
    CHECK(master.is_cgb() && slave.is_cgb());
    CHECK(master.connect_infrared(slave));
    master.set_buttons(buttons::kStart);
    uint64_t master_cycles = 0;
    uint64_t slave_cycles = 0;
    int guard = 0;
    while (guard++ < 4000000) {
        if (master.read(0xC010) == 0x5A && slave.read(0xC010) == 0x5A &&
            master.serial_log().size() >= 4 && slave.serial_log().size() >= 4) {
            break;
        }
        if (master_cycles <= slave_cycles) {
            master_cycles += uint64_t(master.step_instruction());
        } else {
            slave_cycles += uint64_t(slave.step_instruction());
        }
    }
    CHECK_EQ(int(master.read(0xC000)), 0x5A);
    CHECK_EQ(int(master.read(0xC001)), 0x5A);
    CHECK_EQ(int(master.read(0xC010)), 0x5A);
    CHECK_EQ(int(slave.read(0xC000)), 0xA5);
    CHECK_EQ(int(slave.read(0xC001)), 0x5A);
    CHECK_EQ(int(slave.read(0xC010)), 0x5A);
    CHECK_EQ(serial_string(master), std::string("IROK"));
    CHECK_EQ(serial_string(slave), std::string("IROK"));
    // The exchange is a software bit-bang (about 800 T-cycles per bit).
    CHECK(master_cycles > 10000 && master_cycles < 400000);
}

// ---------------------------------------------------------------------------
// STOP wait time, speed switch, DMG wake and save-state v4
// ---------------------------------------------------------------------------

GB_TEST(system_stop_wait_speed_switch_and_wake) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!cgb_rom.empty());
    if (cgb_rom.empty()) return;
    std::string error;

    GameBoy gb;
    CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
    gb.write(0xFF4D, 0x01);
    CHECK_EQ(int(gb.read(0xFF4D) & 0x01), 0x01);
    const uint16_t pc_before = gb.cpu().pc;
    const uint32_t ic_before = gb.instruction_count();
    gb.cpu_stop();
    CHECK_EQ(gb.timer().system_counter(), 0);  // STOP resets DIV immediately
    CHECK(gb.stop_waiting());
    CHECK(gb.stop_switching());
    CHECK(!gb.stop_halted());
    // The speed flips at STOP; the pause is 32770 M-cycles counted at the new
    // speed (normal->double: 32770 * 2 = 65540 base dots, ~16 ms).
    CHECK(gb.double_speed());
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);  // new speed, prepare cleared
    for (int i = 0; i < 32769; ++i) {
        CHECK_EQ(gb.step_instruction(), 4);
    }
    CHECK_EQ(gb.cpu().pc, pc_before);
    CHECK_EQ(gb.instruction_count(), ic_before);
    CHECK_EQ(gb.timer().system_counter(), 4);  // timer/DIV keep running during wait
    CHECK(gb.double_speed());
    CHECK(gb.stop_waiting());
    // 32769 M-cycles at double speed: 65538 base dots (143*456 + 330).
    CHECK_EQ(gb.ppu().line(), 143);
    CHECK_EQ(gb.ppu().dot(), 330);
    CHECK_EQ(gb.step_instruction(), 4);
    // The 32770th wait M-cycle ends at 65540 dots total.
    CHECK_EQ(gb.ppu().dot(), 332);
    CHECK(!gb.stop_waiting());
    CHECK(!gb.stop_switching());
    CHECK(gb.double_speed());
    CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);
    CHECK_EQ(gb.timer().system_counter(), 8);
    CHECK_EQ(int(gb.read(0xFF04)), 0);
    CHECK_EQ(gb.cpu().pc, pc_before);
    CHECK_EQ(gb.instruction_count(), ic_before);
    CHECK_EQ(gb.step_instruction() > 0, true);  // CPU runs again
    CHECK(gb.instruction_count() > ic_before);

    // Save-state in the middle of the speed-switch wait restores the exact
    // remaining M-cycles and the eventual speed flip.
    GameBoy wait_gb;
    CHECK_MSG(wait_gb.load_rom(cgb_rom, &error), error);
    wait_gb.write(0xFF4D, 0x01);
    wait_gb.cpu_stop();
    for (int i = 0; i < 500; ++i) wait_gb.step_instruction();
    const std::vector<uint8_t> wait_state = wait_gb.save_state();
    CHECK_EQ(int(wait_state[4]), 5);
    for (int i = 0; i < 100; ++i) wait_gb.step_instruction();
    CHECK_MSG(wait_gb.load_state(wait_state, &error), error);
    CHECK(wait_gb.stop_waiting());
    CHECK(wait_gb.stop_switching());
    CHECK(wait_gb.double_speed());  // new speed was already active at STOP
    int remaining = 0;
    while (wait_gb.stop_waiting() && remaining < 40000) {
        wait_gb.step_instruction();
        ++remaining;
    }
    CHECK_EQ(remaining, 32270);  // 32770 - 500
    CHECK(wait_gb.double_speed());
    CHECK(!wait_gb.stop_switching());

    // CGB STOP without KEY1 prepare: low-power halt until a joypad edge.
    GameBoy halt_gb;
    CHECK_MSG(halt_gb.load_rom(cgb_rom, &error), error);
    halt_gb.write(0xFF00, 0x00);  // select both button groups
    const uint16_t halt_pc = halt_gb.cpu().pc;
    const uint32_t halt_ic = halt_gb.instruction_count();
    halt_gb.cpu_stop();
    CHECK_EQ(halt_gb.timer().system_counter(), 0);  // STOP resets DIV
    CHECK(halt_gb.stop_halted());
    CHECK(!halt_gb.stop_waiting());
    CHECK(!halt_gb.double_speed());
    for (int i = 0; i < 20; ++i) {
        CHECK_EQ(halt_gb.step_instruction(), 4);
    }
    CHECK_EQ(halt_gb.cpu().pc, halt_pc);
    CHECK_EQ(halt_gb.instruction_count(), halt_ic);
    CHECK_EQ(halt_gb.timer().system_counter(), 0);  // frozen during low-power halt
    CHECK(halt_gb.stop_halted());
    halt_gb.set_buttons(buttons::kA);
    CHECK((halt_gb.read(0xFF0F) & 0x10) != 0);  // joypad IRQ flag
    CHECK_EQ(halt_gb.step_instruction(), 4);    // wake-up cycle
    CHECK(!halt_gb.stop_halted());
    CHECK_EQ(halt_gb.cpu().pc, halt_pc);
    CHECK(halt_gb.step_instruction() > 0);
    CHECK(halt_gb.cpu().pc != halt_pc);
    CHECK(!halt_gb.double_speed());

    // Save-state while halted keeps the halt state.
    GameBoy halted_save;
    CHECK_MSG(halted_save.load_rom(cgb_rom, &error), error);
    halted_save.write(0xFF00, 0x00);
    halted_save.cpu_stop();
    halted_save.step_instruction();
    const std::vector<uint8_t> halt_state = halted_save.save_state();
    GameBoy halted_restore;
    CHECK_MSG(halted_restore.load_rom(cgb_rom, &error), error);
    CHECK_MSG(halted_restore.load_state(halt_state, &error), error);
    CHECK(halted_restore.stop_halted());
    halted_restore.set_buttons(buttons::kStart);
    halted_restore.step_instruction();
    CHECK(!halted_restore.stop_halted());

    // DMG STOP test ROM: hangs after STOP until a joypad falling edge, timer
    // does not tick while stopped, and the ROM continues after the wake.
    const std::vector<uint8_t> dmg_stop = read_file(rom_dir() + "/stop_test.gb");
    CHECK_MSG(!dmg_stop.empty(), "run `make roms` first (stop_test.gb missing)");
    if (dmg_stop.empty()) return;
    GameBoy dmg;
    CHECK_MSG(dmg.load_rom(dmg_stop, &error), error);
    dmg.run_frame();
    CHECK(dmg.stop_halted());
    CHECK(!dmg.stop_waiting());
    CHECK_EQ(int(dmg.read(0xC000)), 0x01);
    CHECK_EQ(int(dmg.read(0xC001)), 0x00);
    CHECK(!dmg.double_speed());
    const uint16_t dmg_timer = dmg.timer().system_counter();
    const uint32_t dmg_ic = dmg.instruction_count();
    for (int i = 0; i < 12; ++i) dmg.tick();
    CHECK_EQ(dmg.timer().system_counter(), dmg_timer);
    dmg.run_frame();
    CHECK_EQ(dmg.instruction_count(), dmg_ic);  // halted cycles not counted
    CHECK(dmg.stop_halted());
    CHECK_EQ(dmg.serial_log().size(), 0u);
    const std::vector<uint8_t> dmg_halt_state = dmg.save_state();
    dmg.set_buttons(buttons::kA);
    CHECK((dmg.read(0xFF0F) & 0x10) != 0);
    int guard = 0;
    while (guard++ < 6 && !serial_contains(dmg, "STOPOK")) dmg.run_frame();
    CHECK_MSG(serial_contains(dmg, "STOPOK"), serial_string(dmg));
    CHECK(!dmg.stop_halted());
    CHECK_EQ(int(dmg.read(0xC001)), 0x5A);
    CHECK_EQ(int(dmg.read(0xC010)), 0x5A);
    CHECK(!dmg.double_speed());

    // The DMG halt save-state restores into a fresh machine and wakes.
    GameBoy dmg2;
    CHECK_MSG(dmg2.load_rom(dmg_stop, &error), error);
    CHECK_MSG(dmg2.load_state(dmg_halt_state, &error), error);
    CHECK(dmg2.stop_halted());
    CHECK_EQ(int(dmg2.read(0xC000)), 0x01);
    CHECK_EQ(int(dmg2.read(0xC001)), 0x00);
    dmg2.set_buttons(buttons::kB);
    guard = 0;
    while (guard++ < 6 && !serial_contains(dmg2, "STOPOK")) dmg2.run_frame();
    CHECK(serial_contains(dmg2, "STOPOK"));
    CHECK_EQ(int(dmg2.read(0xC001)), 0x5A);
    CHECK(!dmg2.stop_halted());
}

// ---------------------------------------------------------------------------
// MBC1M detection hardening and test ROM
// ---------------------------------------------------------------------------

namespace {

std::vector<uint8_t> make_mbc1m_candidate(bool slots_2_3_valid, size_t size = 1024u * 1024u) {
    std::vector<uint8_t> rom = make_rom(size, 0x03, 0x05, 0x02, "MBC1MTEST");
    mark_banks(rom, 64);
    for (size_t i = 0; i < 0x30; ++i) rom[0x104 + i] = uint8_t(0x10 + i);
    // Copy the complete header (logo + fields + checksum) into slot 1.
    std::copy(rom.begin() + 0x100, rom.begin() + 0x150, rom.begin() + 0x40100);
    if (slots_2_3_valid) {
        std::copy(rom.begin() + 0x100, rom.begin() + 0x150, rom.begin() + 0x80100);
        std::copy(rom.begin() + 0x100, rom.begin() + 0x150, rom.begin() + 0xC0100);
    }
    return rom;
}

}  // namespace

GB_TEST(cart_mbc1m_detection_hardening) {
    Cartridge cart;
    std::string error;

    // Positive: slots 2/3 erased (0xFF) or valid repeated headers.
    std::vector<uint8_t> erased = make_mbc1m_candidate(false);
    CHECK_MSG(cart.load(erased, &error), error);
    CHECK(cart.mbc1_multicart());
    CHECK(cart.mapper() == Mapper::MBC1);
    cart.write_control(0x2000, 0x05);
    cart.write_control(0x4000, 0x01);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x15));
    CHECK_EQ(read_bank_marker(cart), uint16_t(0x15));
    std::vector<uint8_t> valid_slots = make_mbc1m_candidate(true);
    CHECK_MSG(cart.load(valid_slots, &error), error);
    CHECK(cart.mbc1_multicart());

    // Negative: a normal 1 MiB MBC1 with the logo copied into bank 0x10 but
    // without a valid header checksum there is not an MBC1M cart.
    std::vector<uint8_t> logo_only = make_mbc1m_candidate(false);
    std::copy(logo_only.begin() + 0x104, logo_only.begin() + 0x134, logo_only.begin() + 0x40104);
    for (size_t i = 0x40134; i < 0x4014D; ++i) logo_only[i] = 0xFF;
    logo_only[0x4014D] = 0x01;  // deliberately wrong checksum (correct is 0x00)
    CHECK_MSG(cart.load(logo_only, &error), error);
    CHECK(!cart.mbc1_multicart());
    cart.write_control(0x2000, 0x05);
    cart.write_control(0x4000, 0x01);
    CHECK_EQ(cart.rom_bank_high(), uint16_t(0x25));  // normal MBC1 wiring

    // Negative: slot 1 logo differs from slot 0 (header checksum still valid).
    std::vector<uint8_t> logo_diff = make_mbc1m_candidate(false);
    logo_diff[0x40104] ^= 0xFF;
    CHECK_MSG(cart.load(logo_diff, &error), error);
    CHECK(!cart.mbc1_multicart());

    // Negative: slot 2 header area is neither valid nor erased 0xFF.
    std::vector<uint8_t> bad_slot2 = make_mbc1m_candidate(false);
    bad_slot2[0x80120] = 0x00;
    CHECK_MSG(cart.load(bad_slot2, &error), error);
    CHECK(!cart.mbc1_multicart());

    // Negative: slot 3 with logo bytes but invalid header checksum.
    std::vector<uint8_t> bad_slot3 = make_mbc1m_candidate(false);
    std::copy(bad_slot3.begin() + 0x104, bad_slot3.begin() + 0x134, bad_slot3.begin() + 0xC0104);
    CHECK_MSG(cart.load(bad_slot3, &error), error);
    CHECK(!cart.mbc1_multicart());

    // Negative: mirrored overdump (4 identical 256 KiB slots with valid
    // headers and logos) is not an MBC1M cartridge.
    {
        std::vector<uint8_t> slot = make_rom(262144, 0x03, 0x05, 0x02, "MIRROR");
        for (size_t i = 0; i < 0x30; ++i) slot[0x104 + i] = uint8_t(0x10 + i);
        std::vector<uint8_t> overdump(1024u * 1024u);
        for (int s = 0; s < 4; ++s) {
            std::copy(slot.begin(), slot.end(), overdump.begin() + s * 0x40000);
        }
        // Make the repeated headers valid (slot 0 header is valid already).
        CHECK_MSG(cart.load(overdump, &error), error);
        CHECK(!cart.mbc1_multicart());
        cart.write_control(0x2000, 0x05);
        cart.write_control(0x4000, 0x01);
        CHECK_EQ(cart.rom_bank_high(), uint16_t(0x25));
    }
    {
        // 512 KiB 2x mirror to 1 MiB.
        std::vector<uint8_t> overdump(1024u * 1024u);
        std::vector<uint8_t> half = make_rom(524288, 0x03, 0x05, 0x02, "HALF");
        for (size_t i = 0; i < 0x30; ++i) half[0x104 + i] = uint8_t(0x10 + i);
        std::copy(half.begin(), half.end(), overdump.begin());
        std::copy(half.begin(), half.end(), overdump.begin() + 0x80000);
        CHECK_MSG(cart.load(overdump, &error), error);
        CHECK(!cart.mbc1_multicart());
    }

    // MBC1M with more than 8 KiB RAM is rejected with the MBC1 multicart text.
    std::vector<uint8_t> big_ram = make_mbc1m_candidate(false);
    big_ram[0x149] = 0x03;
    {
        uint8_t sum = 0;
        for (size_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - big_ram[a] - 1);
        big_ram[0x14D] = sum;
    }
    error.clear();
    CHECK(!cart.load(big_ram, &error));
    CHECK(error.find("MBC1 multicart") != std::string::npos);

    // RAM-less MBC1M layout (cart type 0x01, RAM code 0x00) is accepted.
    std::vector<uint8_t> no_ram = make_mbc1m_candidate(false);
    no_ram[0x147] = 0x01;
    no_ram[0x149] = 0x00;
    {
        uint8_t sum = 0;
        for (size_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - no_ram[a] - 1);
        no_ram[0x14D] = sum;
    }
    // Also update slot 1 header (it was copied before the type/RAM edit).
    std::copy(no_ram.begin() + 0x100, no_ram.begin() + 0x150, no_ram.begin() + 0x40100);
    CHECK_MSG(cart.load(no_ram, &error), error);
    CHECK(cart.mbc1_multicart());
    CHECK(!cart.has_ram());
    CHECK(cart.ram().empty());
}

GB_TEST(system_mbc1m_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc1m_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc1m_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mbc1_multicart());
    CHECK(gb.mapper() == Mapper::MBC1);
    int guard = 0;
    while (guard++ < 8 && !serial_contains(gb, "MBC1MOK")) gb.run_frame();
    CHECK_MSG(serial_contains(gb, "MBC1MOK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
}

// ---------------------------------------------------------------------------
// C API round-8 surface (SGB, IR, rumble, MBC1M, debug flags)
// ---------------------------------------------------------------------------

GB_TEST(system_adapter_round8_api) {
    // SGB via C API.
    const std::vector<uint8_t> sgb_rom = read_file(rom_dir() + "/sgb_test.gb");
    CHECK(!sgb_rom.empty());
    if (!sgb_rom.empty()) {
        GbCore* core = gb_create();
        CHECK_EQ(gb_set_hardware_mode(core, 3), 0);
        CHECK_EQ(gb_set_sgb(core, 1), 1);
        CHECK_EQ(gb_sgb_hardware(core), 1);
        CHECK_EQ(gb_sgb_active(core), 0);
        const std::vector<uint8_t> boot = make_sgb_boot();
        CHECK_EQ(gb_set_boot_rom(core, boot.data(), boot.size()), 1);
        CHECK_EQ(gb_load_rom(core, sgb_rom.data(), sgb_rom.size()), 1);
        int guard = 0;
        while (guard++ < 20 &&
               (gb_sgb_command_count(core) < 9 || gb_bus_read(core, 0xC010) != 0x5A)) {
            gb_run_frame_raw(core);
        }
        CHECK_EQ(gb_sgb_active(core), 1);
        CHECK_EQ(gb_sgb_palette(core, 0, 1), 0x7C00);
        CHECK_EQ(gb_sgb_palette(core, 1, 2), 0x7FE0);
        CHECK_EQ(gb_sgb_palette(core, 4, 0), -1);
        CHECK_EQ(gb_sgb_attribute(core, 8, 1), 3);
        CHECK_EQ(gb_sgb_attribute(core, 9, 4), 1);
        CHECK_EQ(gb_sgb_attribute(core, 20, 0), -1);
        CHECK_EQ(gb_sgb_mask_mode(core), 0);
        CHECK_EQ(gb_sgb_sound(core), 0x44332211u);
        CHECK_EQ(gb_sgb_command_count(core), 9u);
        CHECK_EQ(gb_sgb_last_command(core), 0x17);
        const uint32_t* d = gb_debug_u32(core);
        CHECK((d[9] & (1u << 1)) != 0);  // SGB hardware
        CHECK((d[9] & (1u << 2)) != 0);  // SGB active
        const size_t state_size = gb_save_state(core, nullptr, 0);
        CHECK(state_size > 100000);
        std::vector<uint8_t> blob(state_size);
        CHECK_EQ(gb_save_state(core, blob.data(), blob.size()), state_size);
        CHECK_EQ(int(blob[4]), 5);
        std::vector<uint8_t> old = blob;
        old[4] = 4;  // v5 layout relabelled as v4 -> checksum mismatch
        CHECK_EQ(gb_load_state(core, old.data(), old.size()), 0);
        CHECK(std::string(gb_last_error(core)).find("checksum mismatch") != std::string::npos);
        CHECK_EQ(gb_load_state(core, blob.data(), blob.size()), 1);
        gb_destroy(core);
    }

    // MBC1M via C API + debug word.
    {
        const std::vector<uint8_t> mbc1m = read_file(rom_dir() + "/mbc1m_test.gb");
        CHECK(!mbc1m.empty());
        if (!mbc1m.empty()) {
            GbCore* core = gb_create();
            CHECK_EQ(gb_load_rom(core, mbc1m.data(), mbc1m.size()), 1);
            CHECK_EQ(gb_mbc1_multicart(core), 1);
            CHECK((gb_debug_u32(core)[9] & (1u << 3)) != 0);
            gb_destroy(core);
        }
        const std::vector<uint8_t> mbc1 = read_file(rom_dir() + "/mbc1_test.gb");
        if (!mbc1.empty()) {
            GbCore* core = gb_create();
            CHECK_EQ(gb_load_rom(core, mbc1.data(), mbc1.size()), 1);
            CHECK_EQ(gb_mbc1_multicart(core), 0);
            gb_destroy(core);
        }
    }

    // Rumble getter + callback via C API.
    {
        const std::vector<uint8_t> rumble = read_file(rom_dir() + "/rumble_test.gb");
        CHECK(!rumble.empty());
        if (!rumble.empty()) {
            GbCore* core = gb_create();
            CHECK_EQ(gb_load_rom(core, rumble.data(), rumble.size()), 1);
            struct RumbleLog {
                int events[8];
                int count;
            } log = {{0}, 0};
            auto cb = [](void* user, int active) {
                RumbleLog* l = static_cast<RumbleLog*>(user);
                if (l->count < 8) l->events[l->count++] = active;
            };
            gb_set_rumble_callback(core, &log, cb);
            for (int i = 0; i < 15 && log.count < 4; ++i) gb_run_frame_raw(core);
            CHECK_EQ(log.count, 4);
            if (log.count == 4) {
                CHECK_EQ(log.events[0], 1);
                CHECK_EQ(log.events[1], 0);
                CHECK_EQ(log.events[2], 1);
                CHECK_EQ(log.events[3], 0);
            }
            CHECK_EQ(gb_rumble_active(core), 0);
            gb_set_rumble_callback(core, nullptr, nullptr);
            gb_destroy(core);
        }
    }

    // IR coupling via C API (two CGB cores, DMG rejected).
    {
        const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
        const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
        CHECK(!cgb_rom.empty() && !dmg_rom.empty());
        if (!cgb_rom.empty() && !dmg_rom.empty()) {
            GbCore* a = gb_create();
            GbCore* b = gb_create();
            GbCore* d = gb_create();
            CHECK_EQ(gb_load_rom(a, cgb_rom.data(), cgb_rom.size()), 1);
            CHECK_EQ(gb_load_rom(b, cgb_rom.data(), cgb_rom.size()), 1);
            CHECK_EQ(gb_load_rom(d, dmg_rom.data(), dmg_rom.size()), 1);
            CHECK_EQ(gb_ir_connect(a, a), 0);
            CHECK_EQ(gb_ir_connect(d, a), 0);
            CHECK_EQ(gb_ir_connect(a, b), 1);
            gb_bus_write(a, 0xFF56, 0xC1);
            gb_bus_write(b, 0xFF56, 0xC0);
            for (int i = 0; i < 200; ++i) gb_step_instruction(b);  // settle enable
            CHECK_EQ(int(gb_bus_read(b, 0xFF56) & 0x02), 0x00);
            CHECK((gb_debug_u32(a)[9] & (1u << 7)) != 0);  // A LED on
            CHECK((gb_debug_u32(b)[9] & (1u << 8)) != 0);  // B sees light
            CHECK_EQ(gb_ir_disconnect(a), 1);
            gb_bus_write(a, 0xFF56, 0xC0);
            gb_bus_write(a, 0xFF56, 0xC1);
            gb_step_instruction(b);
            CHECK_EQ(int(gb_bus_read(b, 0xFF56) & 0x02), 0x02);
            gb_destroy(a);
            gb_destroy(b);
            gb_destroy(d);
        }
    }
}
