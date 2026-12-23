#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/cartridge.hpp"
#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/gb_adapter.hpp"
#include "test_bus.hpp"
#include "test_framework.hpp"

using namespace polycore::gb;

namespace {

// DMG palette default colors (0xAARRGGBB)
constexpr uint32_t kCol0 = 0xFF9BBC0Fu;
constexpr uint32_t kCol1 = 0xFF8BAC0Fu;
constexpr uint32_t kCol2 = 0xFF306230u;
constexpr uint32_t kCol3 = 0xFF0F380Fu;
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

bool wait_serial(GameBoy& gb, const std::string& marker, int max_frames = 20) {
    for (int i = 0; i < max_frames; ++i) {
        if (serial_string(gb).find(marker) != std::string::npos) return true;
        if (gb.cpu().locked) break;
        gb.run_frame();
    }
    return serial_string(gb).find(marker) != std::string::npos;
}

struct Ppu16 {
    TestIrqSink irq;
    PPU ppu{&irq};

    Ppu16() {
        ppu.reset(false, false, true);
        irq.clear();
    }

    void lcd_off() { ppu.write_reg(0x40, 0x00); }

    void fill_tile(uint16_t offset, uint8_t lo, uint8_t hi) {
        for (int row = 0; row < 8; ++row) {
            ppu.write_vram_bank(0, uint16_t(offset + row * 2), lo);
            ppu.write_vram_bank(0, uint16_t(offset + row * 2 + 1), hi);
        }
    }

    void render_line(int line, uint8_t lcdc = 0x91) {
        ppu.write_reg(0x40, 0x00);
        ppu.write_reg(0x40, lcdc);
        irq.clear();
        ppu.tick(line * 456 + 80);
        int guard = 0;
        while (ppu.mode() == 3 && ppu.line() == line && guard < 400) {
            ppu.tick(1);
            ++guard;
        }
    }
};

// ---------------------------------------------------------------------------
// SGB helpers (same bit-bang wire protocol as the real boot ROM / game code)
// ---------------------------------------------------------------------------

void p1(GameBoy& gb, uint8_t value) { gb.write(0xFF00, value); }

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
        p1(gb, 0x20);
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

// Minimal valid ROM-only image that idles in `DI; JR -2`, so the CPU never
// touches JOYP while SGB commands are injected directly over P1.
std::vector<uint8_t> make_idle_rom() {
    std::vector<uint8_t> rom(32768, 0xFF);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    for (int i = 0; i < 16; ++i) rom[0x134 + i] = 0;
    const char* title = "IDLE";
    for (size_t i = 0; title[i]; ++i) rom[0x134 + i] = uint8_t(title[i]);
    rom[0x147] = 0x00;
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    uint8_t sum = 0;
    for (uint16_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
    rom[0x14D] = sum;
    rom[0x150] = 0xF3;  // DI
    rom[0x151] = 0x18;  // JR -2
    rom[0x152] = 0xFE;
    return rom;
}

std::vector<uint8_t> make_cart_rom(size_t size, uint8_t cart_type, uint8_t ram_code,
                                   const std::string& title) {
    std::vector<uint8_t> rom(size, 0xFF);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    for (int i = 0; i < 16; ++i) rom[0x134 + i] = 0;
    for (size_t i = 0; i < title.size() && i < 15; ++i) {
        rom[0x134 + i] = uint8_t(title[i]);
    }
    rom[0x147] = cart_type;
    rom[0x148] = 0x05;  // 1 MiB
    rom[0x149] = ram_code;
    uint8_t sum = 0;
    for (uint16_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
    rom[0x14D] = sum;
    return rom;
}

void mark_banks16(std::vector<uint8_t>& rom, size_t banks) {
    for (size_t b = 0; b < banks; ++b) {
        const size_t off = b * 0x4000 + 0x1000;
        rom[off] = uint8_t(b & 0xFF);
        rom[off + 1] = uint8_t((b >> 8) & 0xFF);
    }
}

uint16_t low_bank_marker(const Cartridge& cart) {
    return uint16_t(uint16_t(cart.read(0x1000)) | (uint16_t(cart.read(0x1001)) << 8));
}

uint16_t high_bank_marker(const Cartridge& cart) {
    return uint16_t(uint16_t(cart.read(0x5000)) | (uint16_t(cart.read(0x5001)) << 8));
}

}  // namespace

// ---------------------------------------------------------------------------
// PPU edge cases
// ---------------------------------------------------------------------------

GB_TEST(round16_ppu_lcd_off_access_and_clean_first_frame) {
    Ppu16 f;
    f.lcd_off();
    CHECK(!f.ppu.lcd_enabled());
    CHECK_EQ(int(f.ppu.mode()), 0);
    CHECK_EQ(f.ppu.line(), 0);

    // VRAM and OAM are freely accessible while the LCD is off.
    f.ppu.write_vram(0x8123, 0xA5);
    CHECK_EQ(int(f.ppu.read_vram(0x8123)), 0xA5);
    f.ppu.write_oam(0xFE10, 0x5A);
    CHECK_EQ(int(f.ppu.read_oam(0xFE10)), 0x5A);
    f.ppu.tick(70224 * 2);
    CHECK(!f.ppu.lcd_enabled());
    CHECK_EQ(f.ppu.line(), 0);
    CHECK_EQ(int(f.ppu.mode()), 0);
    CHECK_EQ(int(f.ppu.read_vram(0x8123)), 0xA5);

    // Set up a visible tile/map while off, then enable the LCD.
    f.ppu.write_reg(0x47, 0xE4);
    f.fill_tile(0x0000, 0xFF, 0x00);  // tile 0: colour index 1
    f.fill_tile(0x0010, 0x00, 0xFF);  // tile 1: colour index 2
    for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
    f.ppu.write_reg(0x40, 0x91);
    CHECK(f.ppu.lcd_enabled());
    CHECK(f.ppu.lcd_first_frame());

    // The first frame after LCD-on carries no old picture at all.
    f.ppu.tick(144 * 456);
    CHECK(f.ppu.frame_complete());
    CHECK(!f.ppu.lcd_first_frame());
    for (int i = 0; i < 160 * 144; ++i) {
        if (f.ppu.framebuffer()[i] != kWhite) {
            CHECK_EQ(f.ppu.framebuffer()[i], kWhite);
            break;
        }
    }
    CHECK_EQ(f.ppu.pixel(0, 0), kWhite);

    // Second frame renders the new VRAM content.
    f.ppu.clear_frame_complete();
    f.ppu.tick(10 * 456 + 456);  // VBlank lines + line 0
    CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
    CHECK_EQ(f.ppu.pixel(159, 0), kCol1);

    // LCD-off mid-frame: timing resets, accesses work, rest is blanked.
    f.ppu.write_reg(0x40, 0x00);
    CHECK(!f.ppu.lcd_enabled());
    CHECK_EQ(f.ppu.line(), 0);
    CHECK_EQ(int(f.ppu.mode()), 0);
    CHECK_EQ(f.ppu.pixel(0, 143), kWhite);
    f.ppu.write_vram(0x8000, 0x3C);
    CHECK_EQ(int(f.ppu.read_vram(0x8000)), 0x3C);
    f.ppu.write_oam(0xFE01, 0x77);
    CHECK_EQ(int(f.ppu.read_oam(0xFE01)), 0x77);

    // Re-enable with a different map: first frame stays clean, second shows it.
    f.fill_tile(0x0000, 0x00, 0xFF);  // now tile 0 is colour index 2
    f.ppu.write_reg(0x40, 0x91);
    for (int i = 0; i < 160 * 144; ++i) {
        if (f.ppu.framebuffer()[i] != kWhite) {
            CHECK_EQ(f.ppu.framebuffer()[i], kWhite);
            break;
        }
    }
    CHECK(f.ppu.lcd_first_frame());
    f.ppu.tick(144 * 456);
    CHECK_EQ(f.ppu.pixel(0, 0), kWhite);
    f.ppu.clear_frame_complete();
    f.ppu.tick(10 * 456 + 456);
    CHECK_EQ(f.ppu.pixel(0, 0), kCol2);
}

GB_TEST(round16_ppu_window_wx_midline_and_line_counter) {
    // BG map 0x9800 = tile 0 (colour 1), window map 0x9C00 = tile 1 (colour 2).
    struct Scene : Ppu16 {
        Scene() {
            lcd_off();
            ppu.write_reg(0x47, 0xE4);
            ppu.write_reg(0x48, 0xE4);
            ppu.write_reg(0x49, 0xE4);
            fill_tile(0x0000, 0xFF, 0x00);
            fill_tile(0x0010, 0x00, 0xFF);
            fill_tile(0x0020, 0xFF, 0xFF);
            for (int i = 0; i < 0x400; ++i) {
                ppu.write_vram_bank(0, uint16_t(0x1800 + i), 0);
                ppu.write_vram_bank(0, uint16_t(0x1C00 + i), 1);
            }
            ppu.write_reg(0x42, 0x00);
            ppu.write_reg(0x43, 0x00);
        }
    };

    // Window starts exactly at X = WX - 7 (WX 0..7 all start at X=0).
    {
        Scene f;
        f.ppu.write_reg(0x4A, 0x00);
        f.ppu.write_reg(0x4B, 27);
        f.render_line(0, 0xF1);
        CHECK_EQ(f.ppu.pixel(19, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(20, 0), kCol2);
        CHECK_EQ(f.ppu.pixel(159, 0), kCol2);
    }
    {
        Scene f;
        f.ppu.write_reg(0x4A, 0x00);
        f.ppu.write_reg(0x4B, 7);
        f.render_line(0, 0xF1);
        CHECK_EQ(f.ppu.pixel(0, 0), kCol2);
        CHECK_EQ(f.ppu.pixel(159, 0), kCol2);
    }
    {
        Scene f;
        f.ppu.write_reg(0x4A, 0x00);
        f.ppu.write_reg(0x4B, 8);
        f.render_line(0, 0xF1);
        CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(1, 0), kCol2);
    }

    // WX changed backwards past its trigger point does not start the window
    // late on the same line.
    {
        Scene f;
        f.ppu.write_reg(0x4A, 0x00);
        f.ppu.write_reg(0x4B, 100);  // trigger at x=93
        f.ppu.write_reg(0x40, 0x00);
        f.ppu.write_reg(0x40, 0xF1);
        f.irq.clear();
        f.ppu.tick(80);
        f.ppu.tick(32);  // pixels 0..19
        f.ppu.tick(1);   // pixel 20
        CHECK_EQ(f.ppu.pixel_cursor(), 21);
        f.ppu.write_reg(0x4B, 27);  // trigger x=20 already passed
        int guard = 0;
        while (f.ppu.mode() == 3 && guard++ < 400) f.ppu.tick(1);
        CHECK(!f.ppu.window_started());
        CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(20, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(159, 0), kCol1);
    }

    // WX changed mid-line to a later trigger: the window starts at the new
    // trigger position, not at the old one.
    {
        Scene f;
        f.ppu.write_reg(0x4A, 0x00);
        f.ppu.write_reg(0x4B, 27);
        f.ppu.write_reg(0x40, 0x00);
        f.ppu.write_reg(0x40, 0xF1);
        f.irq.clear();
        f.ppu.tick(80);
        f.ppu.tick(32);  // pixel cursor 20, before pixel 20 is emitted
        CHECK_EQ(f.ppu.pixel_cursor(), 20);
        f.ppu.write_reg(0x4B, 40);  // trigger x=33
        int guard = 0;
        while (f.ppu.mode() == 3 && guard++ < 400) f.ppu.tick(1);
        CHECK_EQ(f.ppu.pixel(20, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(32, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(33, 0), kCol2);
        CHECK_EQ(f.ppu.pixel(159, 0), kCol2);
    }

    // WX changed after the window started: when the new WX value is reached,
    // one colour-0 BG pixel is inserted and the rest shifts right by one.
    {
        Scene f;
        f.ppu.write_reg(0x4A, 0x00);
        f.ppu.write_reg(0x4B, 7);
        f.ppu.write_reg(0x40, 0x00);
        f.ppu.write_reg(0x40, 0xF1);
        f.irq.clear();
        f.ppu.tick(80);
        while (f.ppu.mode() == 3 && f.ppu.pixel_cursor() < 20) f.ppu.tick(1);
        CHECK(f.ppu.window_started());
        CHECK_EQ(f.ppu.pixel_cursor(), 20);
        CHECK_EQ(f.ppu.pixel(19, 0), kCol2);
        f.ppu.write_reg(0x4B, 27);  // new trigger x=20
        int guard = 0;
        while (f.ppu.mode() == 3 && guard++ < 400) f.ppu.tick(1);
        CHECK_EQ(f.ppu.pixel(19, 0), kCol2);
        CHECK_EQ(f.ppu.pixel(20, 0), kCol0);
        CHECK_EQ(f.ppu.pixel(21, 0), kCol2);
        CHECK_EQ(f.ppu.pixel(159, 0), kCol2);
    }

    // Sprite -> window switch mid-line: window start clears the BG FIFO but
    // keeps the OBJ FIFO, so a sprite overlapping the switch stays visible.
    {
        Scene f;
        f.ppu.write_reg(0x4A, 0x00);
        f.ppu.write_reg(0x4B, 27);  // window starts at x=20
        for (int i = 0; i < 160; ++i) f.ppu.write_oam(uint16_t(i), 0);
        // Sprite 0 at screen x=16..23, tile 2 (colour 3).
        f.ppu.write_oam(0xFE00, 16);
        f.ppu.write_oam(0xFE01, 24);
        f.ppu.write_oam(0xFE02, 2);
        f.ppu.write_oam(0xFE03, 0);
        f.render_line(0, 0xF3);
        CHECK_EQ(f.ppu.pixel(15, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(16, 0), kCol3);
        CHECK_EQ(f.ppu.pixel(19, 0), kCol3);
        CHECK_EQ(f.ppu.pixel(20, 0), kCol3);
        CHECK_EQ(f.ppu.pixel(23, 0), kCol3);
        CHECK_EQ(f.ppu.pixel(24, 0), kCol2);
        CHECK_EQ(f.ppu.pixel(159, 0), kCol2);
    }

    // Window inner line counter over scanlines: line 0 has no window (WY=1),
    // so line 1 uses window scanline 0 (map tile row 0), line 9 uses window
    // scanline 8 (map tile row 1).
    {
        Scene f;
        // Window map row 0 = tile 1 (colour 2), row 1 = tile 0 (colour 1).
        for (int i = 0; i < 0x400; ++i) f.ppu.write_vram_bank(0, uint16_t(0x1C00 + i), 0);
        for (int i = 0; i < 32; ++i) {
            f.ppu.write_vram_bank(0, uint16_t(0x1C00 + i), 1);
        }
        f.ppu.write_reg(0x4A, 1);  // WY=1
        f.ppu.write_reg(0x4B, 7);  // WX=7
        f.ppu.write_reg(0x40, 0x00);
        f.ppu.write_reg(0x40, 0xF1);
        f.ppu.tick(456 * 10);
        CHECK_EQ(f.ppu.pixel(0, 0), kCol1);
        CHECK_EQ(f.ppu.pixel(0, 1), kCol2);
        CHECK_EQ(f.ppu.pixel(0, 8), kCol2);
        CHECK_EQ(f.ppu.pixel(0, 9), kCol1);
        CHECK_EQ(int(f.ppu.window_line()), 9);
    }
}

// ---------------------------------------------------------------------------
// Super Game Boy extended command set, sound, multiplayer, border, state
// ---------------------------------------------------------------------------

GB_TEST(round16_sgb_extended_commands_and_border) {
    GameBoy gb;
    CHECK(gb.set_sgb(true));
    const std::vector<uint8_t> rom = make_idle_rom();
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.sgb_active());
    CHECK(!gb.sgb().header_ok());

    auto write_vram = [&](const std::vector<uint8_t>& data) {
        for (size_t i = 0; i < data.size() && i < 0x2000; ++i) {
            gb.ppu().write_vram_bank(0, uint16_t(i), data[i]);
        }
    };
    auto attr_count = [&]() { return gb.sgb().accepted_commands(); };
    (void)attr_count;

    // PAL_TRN: 512 system palettes from VRAM 0x8000-0x8FFF.
    {
        std::vector<uint8_t> vram(4096, 0);
        for (int p = 0; p < 512; ++p) {
            for (int c = 0; c < 4; ++c) {
                const uint16_t val = uint16_t((p * 4 + c) & 0x7FFF);
                const int off = (p * 4 + c) * 2;
                vram[off] = uint8_t(val & 0xFF);
                vram[off + 1] = uint8_t(val >> 8);
            }
        }
        write_vram(vram);
        const uint32_t before = gb.sgb().accepted_commands();
        sgb_send(gb, sgb_cmd(0x0B, {}));
        CHECK_EQ(gb.sgb().accepted_commands(), before + 1);
        CHECK_EQ(gb.sgb().palette_transfer_count(), 1u);
        CHECK_EQ(int(gb.sgb().system_palette_color(0, 1)), 1);
        CHECK_EQ(int(gb.sgb().system_palette_color(511, 3)), 2047);
    }

    // ATTR_TRN (45 x 90-byte attribute files) + PAL_SET with ATF flag and
    // cancel-MASK flag.
    {
        std::vector<uint8_t> vram(4096, 0);
        for (int line = 0; line < 18; ++line) {
            for (int col = 0; col < 5; ++col) {
                vram[7 * 90 + line * 5 + col] = 0x1B;  // palettes 0,1,2,3
            }
        }
        write_vram(vram);
        sgb_send(gb, sgb_cmd(0x15, {}));
        CHECK_EQ(gb.sgb().attribute_transfer_count(), 1u);
        CHECK_EQ(int(gb.sgb().attribute_file_byte(7, 0, 0)), 0x1B);
        sgb_send(gb, sgb_cmd(0x17, {1}));  // MASK_EN = freeze
        CHECK_EQ(int(gb.sgb().mask_mode()), 1);

        std::vector<uint8_t> p(15, 0);
        const uint16_t ids[4] = {0, 100, 300, 511};
        for (int i = 0; i < 4; ++i) {
            p[i * 2] = uint8_t(ids[i] & 0xFF);
            p[i * 2 + 1] = uint8_t(ids[i] >> 8);
        }
        p[8] = 0xC7;  // apply ATF 7 | cancel MASK_EN
        p[9] = 0x00;
        sgb_send(gb, sgb_cmd(0x0A, p));
        CHECK_EQ(int(gb.sgb().mask_mode()), 0);
        for (int c = 0; c < 4; ++c) {
            CHECK_EQ(int(gb.sgb().palette_color(0, c)), c);
            CHECK_EQ(int(gb.sgb().palette_color(3, c)), 2044 + c);
        }
        CHECK_EQ(int(gb.sgb().attribute_tile(0, 0)), 0);
        CHECK_EQ(int(gb.sgb().attribute_tile(1, 0)), 1);
        CHECK_EQ(int(gb.sgb().attribute_tile(2, 0)), 2);
        CHECK_EQ(int(gb.sgb().attribute_tile(3, 0)), 3);
        CHECK_EQ(int(gb.sgb().attribute_tile(4, 0)), 0);
        CHECK_EQ(int(gb.sgb().attribute_pixel(8, 8)), 1);
    }

    // ATTR_SET with cancel-mask bit.
    {
        std::vector<uint8_t> vram(4096, 0);
        for (int i = 0; i < 90; ++i) vram[3 * 90 + i] = 0xFF;  // palette 3
        write_vram(vram);
        sgb_send(gb, sgb_cmd(0x15, {}));
        sgb_send(gb, sgb_cmd(0x17, {2}));
        CHECK_EQ(int(gb.sgb().mask_mode()), 2);
        sgb_send(gb, sgb_cmd(0x16, {0x43}));  // file 3 + cancel MASK_EN
        CHECK_EQ(int(gb.sgb().mask_mode()), 0);
        CHECK_EQ(int(gb.sgb().attribute_tile(5, 5)), 3);
    }

    // DATA_SND: 24-bit address, count clamp to 11 bytes.
    {
        std::vector<uint8_t> p = {0x34, 0x12, 0x56, 0x20, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11};
        sgb_send(gb, sgb_cmd(0x0F, p));
        CHECK_EQ(gb.sgb().data_snd_address(), 0x561234u);
        CHECK_EQ(int(gb.sgb().data_snd_count()), 11);
        for (int i = 0; i < 11; ++i) CHECK_EQ(int(gb.sgb().data_snd_byte(i)), i + 1);
    }

    // DATA_TRN: 4 KiB from VRAM with 24-bit destination address.
    {
        std::vector<uint8_t> vram(4096, 0);
        for (int i = 0; i < 4096; ++i) vram[i] = uint8_t((i ^ 0x5A) & 0xFF);
        write_vram(vram);
        sgb_send(gb, sgb_cmd(0x10, {0x00, 0x80, 0x21}));
        CHECK_EQ(gb.sgb().data_transfer_count(), 1u);
        CHECK_EQ(gb.sgb().data_transfer_address(), 0x218000u);
        CHECK_EQ(int(gb.sgb().data_transfer_byte(0)), 0x5A);
        CHECK_EQ(int(gb.sgb().data_transfer_byte(100)), (100 ^ 0x5A) & 0xFF);
    }

    // SOU_TRN: 4 KiB sound transfer from VRAM.
    {
        std::vector<uint8_t> vram(4096, 0);
        for (int i = 0; i < 4096; ++i) vram[i] = uint8_t((i * 3 + 1) & 0xFF);
        write_vram(vram);
        sgb_send(gb, sgb_cmd(0x09, {}));
        CHECK_EQ(gb.sgb().sound_transfer_count(), 1u);
        CHECK_EQ(int(gb.sgb().sound_transfer_byte(0)), 1);
        CHECK_EQ(int(gb.sgb().sound_transfer_byte(13)), (13 * 3 + 1) & 0xFF);
    }

    // CHR_TRN (two 4 KiB halves) and PCT_TRN (border map + 3 x 16 palettes).
    {
        std::vector<uint8_t> chr(4096, 0);
        chr[0] = 0x80;  // tile 0 row 0 colour bit 0 at x=0
        chr[16] = 0x00;
        write_vram(chr);
        sgb_send(gb, sgb_cmd(0x13, {0}));
        sgb_send(gb, sgb_cmd(0x13, {1}));
        CHECK_EQ(int(gb.sgb().chr_transfer_mask()), 3);
        CHECK_EQ(gb.sgb().chr_transfer_count(), 2u);

        std::vector<uint8_t> pct(4096, 0);
        // Tilemap entry (0,0): tile 0, palette 4 (internal palette 0).
        pct[0] = 0x00;
        pct[1] = 0x10;
        // Border palette 0, colour 1 = 0x001F (red).
        pct[0x802] = 0x1F;
        pct[0x803] = 0x00;
        write_vram(pct);
        sgb_send(gb, sgb_cmd(0x14, {}));
        CHECK(gb.sgb().border_valid());
        CHECK_EQ(gb.sgb().pct_transfer_count(), 1u);
        CHECK_EQ(int(gb.sgb().border_map_entry(0, 0)), 0x1000);
        CHECK_EQ(int(gb.sgb().border_palette_color(0, 1)), 0x001F);
        CHECK_EQ(gb.sgb().border_pixel(0, 0), Sgb::sgb_color_to_argb(0x001F));
        CHECK_EQ(gb.sgb().border_pixel(8, 0), Sgb::sgb_color_to_argb(0x001F));
    }

    // JUMP, OBJ_TRN, ATRC_EN, TEST_EN, ICON_EN (non-locking), PAL_PRI.
    sgb_send(gb, sgb_cmd(0x12, {0x34, 0x12, 0x00, 0x78, 0x56, 0x00}));
    CHECK_EQ(gb.sgb().jump_count(), 1u);
    CHECK_EQ(gb.sgb().jump_pc(), 0x001234u);
    CHECK_EQ(gb.sgb().jump_nmi(), 0x005678u);
    sgb_send(gb, sgb_cmd(0x18, {3, 0x10, 0x00, 0x20, 0x00, 0x30, 0x00, 0x40, 0x00}));
    CHECK(gb.sgb().obj_trn_enabled());
    CHECK(gb.sgb().obj_trn_change_colors());
    CHECK_EQ(int(gb.sgb().obj_trn_palette_id(0)), 0x10);
    CHECK_EQ(int(gb.sgb().obj_trn_palette_id(3)), 0x40);
    sgb_send(gb, sgb_cmd(0x0C, {1}));
    sgb_send(gb, sgb_cmd(0x0D, {1}));
    sgb_send(gb, sgb_cmd(0x0E, {2}));
    CHECK_EQ(int(gb.sgb().attraction_disabled()), 1);
    CHECK_EQ(int(gb.sgb().test_mode()), 1);
    CHECK_EQ(int(gb.sgb().icon_disable()), 2);
    sgb_send(gb, sgb_cmd(0x19, {1}));
    CHECK_EQ(int(gb.sgb().palette_priority()), 1);
    sgb_send(gb, sgb_cmd(0x19, {0}));
    CHECK_EQ(int(gb.sgb().palette_priority()), 0);

    // SOUND: four SGB square-wave units (A decrescendo, B sustain) mixed into
    // the audio stream as an additional source.
    sgb_send(gb, sgb_cmd(0x08, {0x25, 0x35, 0x21, 0x00}));
    CHECK_EQ(gb.sgb().sound_active_units(), 4);
    const int amp_a = gb.sgb().sound_unit_amplitude(0);
    const int amp_b = gb.sgb().sound_unit_amplitude(2);
    CHECK(amp_a > 0);
    CHECK(amp_b > 0);
    {
        std::vector<int16_t> mix(1000, 0);
        gb.sgb().mix_audio(44100, mix, 0);
        bool nonzero = false;
        for (int16_t s : mix) nonzero = nonzero || (s != 0);
        CHECK(nonzero);
        CHECK(gb.sgb().sound_unit_amplitude(0) < amp_a);  // decrescendo
        CHECK(gb.sgb().sound_unit_amplitude(2) > 0);      // sustain
    }
    {
        GameBoy quiet;
        CHECK(quiet.set_sgb(true));
        CHECK_MSG(quiet.load_rom(rom, &error), error);
        gb.clear_audio_samples();
        quiet.clear_audio_samples();
        for (int i = 0; i < 30000; ++i) {
            gb.tick();
            quiet.tick();
        }
        CHECK_EQ(gb.audio_samples().size(), quiet.audio_samples().size());
        CHECK(!gb.audio_samples().empty());
        CHECK(std::memcmp(gb.audio_samples().data(), quiet.audio_samples().data(),
                          gb.audio_samples().size() * sizeof(int16_t)) != 0);
    }
    // Mute (A volume bits = 3) turns all units off.
    sgb_send(gb, sgb_cmd(0x08, {0x25, 0x35, 0x0C, 0x00}));
    CHECK_EQ(gb.sgb().sound_active_units(), 0);
    sgb_send(gb, sgb_cmd(0x08, {0x25, 0x35, 0x21, 0x00}));
    CHECK_EQ(gb.sgb().sound_active_units(), 4);

    // MLT_REQ: P1 player ID with both groups deselected and button sync.
    gb.set_sgb_player_buttons(0, 0x01);
    gb.set_sgb_player_buttons(1, 0x02);
    gb.set_sgb_player_buttons(2, 0x04);
    gb.set_sgb_player_buttons(3, 0x08);
    sgb_send(gb, sgb_cmd(0x11, {1}));
    CHECK_EQ(int(gb.sgb().multiplayer_players()), 2);
    CHECK_EQ(int(gb.sgb().active_player()), 0);
    p1(gb, 0x30);
    CHECK_EQ(int(gb.read(0xFF00) & 0x0F), 0x0F);
    p1(gb, 0x10);
    p1(gb, 0x30);
    CHECK_EQ(int(gb.sgb().active_player()), 1);
    CHECK_EQ(int(gb.read(0xFF00) & 0x0F), 0x0E);
    p1(gb, 0x20);  // select direction keys: player 1 Left (0x02) pressed
    CHECK_EQ(int(gb.read(0xFF00) & 0x0F), 0x0D);

    sgb_send(gb, sgb_cmd(0x11, {3}));
    CHECK_EQ(int(gb.sgb().multiplayer_players()), 4);
    CHECK_EQ(int(gb.sgb().active_player()), 0);
    p1(gb, 0x30);
    CHECK_EQ(int(gb.read(0xFF00) & 0x0F), 0x0F);
    for (int p = 1; p < 4; ++p) {
        p1(gb, 0x10);
        p1(gb, 0x30);
        CHECK_EQ(int(gb.sgb().active_player()), p);
        CHECK_EQ(int(gb.read(0xFF00) & 0x0F), 0x0F - p);
    }
    p1(gb, 0x10);
    p1(gb, 0x30);
    CHECK_EQ(int(gb.sgb().active_player()), 0);
    p1(gb, 0x20);
    CHECK_EQ(int(gb.read(0xFF00) & 0x0F), 0x0E);  // player 0 Right (0x01)

    // Save-state roundtrip of all extended SGB state.
    sgb_send(gb, sgb_cmd(0x08, {0x25, 0x35, 0x21, 0x00}));
    const std::vector<uint8_t> state = gb.save_state();
    GameBoy copy;
    CHECK(copy.set_sgb(true));
    CHECK_MSG(copy.load_rom(rom, &error), error);
    error.clear();
    CHECK_MSG(copy.load_state(state, &error), error);
    CHECK(error.empty());
    CHECK(copy.save_state() == state);
    CHECK_EQ(int(copy.sgb().system_palette_color(511, 3)), 2047);
    CHECK_EQ(int(copy.sgb().attribute_file_byte(3, 0, 0)), 0xFF);
    CHECK_EQ(int(copy.sgb().attribute_tile(5, 5)), 3);
    CHECK(copy.sgb().border_valid());
    CHECK_EQ(copy.sgb().border_pixel(0, 0), Sgb::sgb_color_to_argb(0x001F));
    CHECK_EQ(copy.sgb().data_snd_address(), 0x561234u);
    CHECK_EQ(int(copy.sgb().data_snd_byte(10)), 11);
    CHECK_EQ(copy.sgb().jump_pc(), 0x001234u);
    CHECK(copy.sgb().obj_trn_enabled());
    CHECK_EQ(int(copy.sgb().palette_priority()), 0);
    CHECK_EQ(int(copy.sgb().attraction_disabled()), 1);
    CHECK_EQ(int(copy.sgb().test_mode()), 1);
    CHECK_EQ(int(copy.sgb().icon_disable()), 2);
    CHECK_EQ(int(copy.sgb().multiplayer_players()), 4);
    CHECK_EQ(int(copy.sgb().active_player()), 0);
    CHECK_EQ(int(copy.sgb().player_buttons(2)), 0x04);
    CHECK_EQ(copy.sgb().sound_active_units(), 4);
    CHECK(copy.sgb().sound_unit_amplitude(2) > 0);

    // Back to one player: no player-ID override, normal button read.
    sgb_send(gb, sgb_cmd(0x11, {0}));
    CHECK_EQ(int(gb.sgb().multiplayer_players()), 1);
    CHECK_EQ(int(gb.sgb().active_player()), 0);
    p1(gb, 0x20);
    CHECK_EQ(int(gb.read(0xFF00) & 0x0F), 0x0E);

    // ICON_EN bit 2 locks out further commands (ignored, not executed).
    {
        const uint16_t pal_before = gb.sgb().palette_color(0, 1);
        const uint32_t accepted_before = gb.sgb().accepted_commands();
        const uint32_t ignored_before = gb.sgb().ignored_commands();
        sgb_send(gb, sgb_cmd(0x0E, {4}));
        CHECK_EQ(int(gb.sgb().icon_disable()), 4);
        const std::vector<uint8_t> pal = sgb_cmd(0x00, std::vector<uint8_t>(15, 0x7F));
        sgb_send(gb, pal);
        CHECK_EQ(gb.sgb().accepted_commands(), accepted_before + 1);  // ICON_EN only
        CHECK_EQ(gb.sgb().ignored_commands(), ignored_before + 1);
        CHECK_EQ(int(gb.sgb().palette_color(0, 1)), pal_before);
        CHECK_EQ(int(gb.sgb().last_command()), 0x0E);
    }
}

// ---------------------------------------------------------------------------
// MBC1 multicart variants and RAM header sizes
// ---------------------------------------------------------------------------

GB_TEST(round16_cart_mbc1_variants_all_modes) {
    Cartridge cart;
    std::string err;

    // Two 512 KiB games: headers/logos at banks 0 and 0x20.
    std::vector<uint8_t> two = make_cart_rom(1024u * 1024u, 0x03, 0x02, "TWO512");
    for (int i = 0; i < 0x30; ++i) two[0x104 + i] = uint8_t(0x10 + i);
    mark_banks16(two, 64);
    std::copy(two.begin() + 0x100, two.begin() + 0x150, two.begin() + 0x80100);
    CHECK_MSG(cart.load(two, &err), err);
    CHECK(cart.mapper() == Mapper::MBC1);
    CHECK(cart.mbc1_multicart());
    CHECK(cart.mbc1_multicart_variant() == Cartridge::Mbc1Multicart::Two512K);

    auto check_mapping = [&](uint8_t mode, uint8_t bank2, uint8_t bank1,
                             uint16_t expect_low, uint16_t expect_high) {
        cart.write_control(0x6000, mode);
        cart.write_control(0x4000, bank2);
        cart.write_control(0x2000, bank1);
        CHECK_EQ(cart.rom_bank_low(), expect_low);
        CHECK_EQ(cart.rom_bank_high(), expect_high);
        CHECK_EQ(low_bank_marker(cart), expect_low);
        CHECK_EQ(high_bank_marker(cart), expect_high);
    };

    // Mode 0 (both windows address the ROM): bank 0 translation applies in
    // the upper window; lower window is fixed to bank 0.
    check_mapping(0, 0, 0, 0x00, 0x01);
    check_mapping(0, 0, 5, 0x00, 0x05);
    check_mapping(0, 1, 0, 0x00, 0x21);
    check_mapping(0, 1, 5, 0x00, 0x25);
    check_mapping(0, 0, 0x20, 0x00, 0x01);  // 5-bit BANK1 zero -> bank 1
    // Mode 1: lower window = bank2 * 0x20; upper window = bank2/bank1 with
    // bank-0 translation (so game 1 bank 0 maps to bank 0x21 in the upper).
    check_mapping(1, 0, 0, 0x00, 0x01);
    check_mapping(1, 1, 0, 0x20, 0x21);
    check_mapping(1, 1, 5, 0x20, 0x25);
    check_mapping(1, 1, 15, 0x20, 0x2F);

    // Four 256 KiB MBC1M slots: same four mode combinations with bit 4 of
    // BANK1 ignored and bank2 bits 4-5 used instead.
    std::vector<uint8_t> four = make_cart_rom(1024u * 1024u, 0x03, 0x02, "FOUR256");
    for (int i = 0; i < 0x30; ++i) four[0x104 + i] = uint8_t(0x10 + i);
    mark_banks16(four, 64);
    std::copy(four.begin() + 0x100, four.begin() + 0x150, four.begin() + 0x40100);
    CHECK_MSG(cart.load(four, &err), err);
    CHECK(cart.mbc1_multicart());
    CHECK(cart.mbc1_multicart_variant() == Cartridge::Mbc1Multicart::Four256K);
    check_mapping(0, 0, 0, 0x00, 0x01);
    check_mapping(0, 1, 0, 0x00, 0x11);
    check_mapping(0, 1, 5, 0x00, 0x15);
    check_mapping(0, 0, 0x10, 0x00, 0x01);  // BANK1 bit 4 ignored -> bank 0 -> 1
    check_mapping(0, 1, 0x10, 0x00, 0x11);  // BANK1 bit 4 ignored, slot 1
    check_mapping(0, 3, 0x1F, 0x00, 0x3F);
    check_mapping(1, 0, 0, 0x00, 0x01);
    check_mapping(1, 1, 0, 0x10, 0x11);
    check_mapping(1, 1, 0x10, 0x10, 0x11);  // BANK1 bit 4 ignored, slot 1
    check_mapping(1, 2, 0, 0x20, 0x21);
    check_mapping(1, 3, 15, 0x30, 0x3F);

    // C API exposes the detected variant (0 none, 2 two 512K, 4 four 256K).
    std::vector<uint8_t> normal = make_cart_rom(1024u * 1024u, 0x03, 0x02, "NORMAL1M");
    mark_banks16(normal, 64);
    CHECK_MSG(cart.load(normal, &err), err);
    CHECK(!cart.mbc1_multicart());
    CHECK(cart.mbc1_multicart_variant() == Cartridge::Mbc1Multicart::None);
    GbCore* core = gb_create();
    CHECK(core != nullptr);
    if (core) {
        CHECK_EQ(gb_mbc1_multicart_variant(core), 0);
        CHECK(gb_load_rom(core, two.data(), two.size()));
        CHECK_EQ(gb_mbc1_multicart(core), 1);
        CHECK_EQ(gb_mbc1_multicart_variant(core), 2);
        CHECK(gb_load_rom(core, four.data(), four.size()));
        CHECK_EQ(gb_mbc1_multicart_variant(core), 4);
        gb_destroy(core);
    }
}

GB_TEST(round16_cart_ram_header_sizes) {
    Cartridge cart;
    std::string err;

    // MBC5: 2, 8, 16 (code 0x06), 32, 64 and 128 KiB.
    struct Case {
        uint8_t code;
        size_t bytes;
    };
    const Case mbc5[] = {{1, 2048}, {2, 8192}, {3, 32768}, {6, 16384}, {5, 65536}, {4, 131072}};
    for (const auto& c : mbc5) {
        std::vector<uint8_t> rom = make_cart_rom(32768, 0x1B, c.code, "MBC5RAM");
        rom[0x148] = 0x00;  // 32 KiB ROM
        uint8_t sum = 0;
        for (uint16_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
        rom[0x14D] = sum;
        CHECK_MSG(cart.load(rom, &err), err);
        CHECK(cart.has_ram());
        CHECK_EQ(cart.ram().size(), c.bytes);
        CHECK_EQ(cart.ram_banks(), (c.bytes + 8191) / 8192);
    }

    // MBC1/MBC3 support 2/8/16/32 KiB; 16 KiB (0x06) is accepted, 64/128 is
    // over the mapper limit. MBC3 also rejects 16K? No: max is 32 KiB.
    const uint8_t mappers[] = {0x03, 0x13};
    for (uint8_t type : mappers) {
        for (const auto& c : {Case{1, 2048}, Case{2, 8192}, Case{6, 16384}, Case{3, 32768}}) {
            std::vector<uint8_t> rom = make_cart_rom(32768, type, c.code, "MAX32RAM");
            rom[0x148] = 0x00;
            uint8_t sum = 0;
            for (uint16_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
            rom[0x14D] = sum;
            CHECK_MSG(cart.load(rom, &err), err);
            CHECK_EQ(cart.ram().size(), c.bytes);
        }
        for (uint8_t code : {uint8_t(4), uint8_t(5)}) {
            std::vector<uint8_t> rom = make_cart_rom(32768, type, code, "TOOBIG");
            rom[0x148] = 0x00;
            uint8_t sum = 0;
            for (uint16_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
            rom[0x14D] = sum;
            if (type == 0x13 && code == 5) {
                // RAM code 0x05 (64 KiB) is the MBC30 marker; it loads as
                // MBC30 with 8 RAM banks instead of failing the MBC3 limit.
                CHECK_MSG(cart.load(rom, &err), err);
                CHECK(cart.mapper() == Mapper::MBC30);
                CHECK_EQ(cart.ram().size(), size_t(65536));
                continue;
            }
            CHECK(!cart.load(rom, &err));
            CHECK(err.find("RAM size") != std::string::npos);
        }
    }

    // Misdeclared sizes:
    // - RAM-capable type with code 0 falls back to 8 KiB;
    // - non-RAM type ignores a nonzero code and allocates no RAM;
    // - MBC2 always has its fixed 512-byte RAM regardless of declaration;
    // - ROM-only with code 0x06 (16 KiB) is rejected (max 8 KiB).
    {
        std::vector<uint8_t> mbc1_code0 = make_cart_rom(32768, 0x03, 0x00, "MBC1FALL");
        mbc1_code0[0x148] = 0x00;
        uint8_t sum = 0;
        for (uint16_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - mbc1_code0[a] - 1);
        mbc1_code0[0x14D] = sum;
        CHECK_MSG(cart.load(mbc1_code0, &err), err);
        CHECK_EQ(cart.ram().size(), size_t(8192));
    }
    for (uint8_t type : {uint8_t(0x01), uint8_t(0x00)}) {
        std::vector<uint8_t> rom = make_cart_rom(32768, type, 0x03, "NORAMDECL");
        rom[0x148] = 0x00;
        uint8_t sum = 0;
        for (uint16_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
        rom[0x14D] = sum;
        CHECK_MSG(cart.load(rom, &err), err);
        CHECK(!cart.has_ram());
        CHECK(cart.ram().empty());
    }
    {
        std::vector<uint8_t> mbc2 = make_cart_rom(32768, 0x06, 0x04, "MBC2DECL");
        mbc2[0x148] = 0x00;
        uint8_t sum = 0;
        for (uint16_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - mbc2[a] - 1);
        mbc2[0x14D] = sum;
        CHECK_MSG(cart.load(mbc2, &err), err);
        CHECK_EQ(cart.ram().size(), size_t(512));
    }
    {
        std::vector<uint8_t> romonly = make_cart_rom(32768, 0x09, 0x06, "RO16");
        romonly[0x148] = 0x00;
        uint8_t sum = 0;
        for (uint16_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - romonly[a] - 1);
        romonly[0x14D] = sum;
        CHECK(!cart.load(romonly, &err));
        CHECK(err.find("RAM size") != std::string::npos);
    }
}

// ---------------------------------------------------------------------------
// New round-16 ROM system tests
// ---------------------------------------------------------------------------

GB_TEST(round16_new_roms_system) {
    std::string error;

    // SGB extended command ROM without a boot ROM (explicit set_sgb).
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/sgb_round16_test.gb");
        CHECK_MSG(!rom.empty(), "run `make roms` first (sgb_round16_test.gb missing)");
        if (!rom.empty()) {
            GameBoy gb;
            CHECK(gb.set_sgb(true));
            CHECK_MSG(gb.load_rom(rom, &error), error);
            CHECK_MSG(wait_serial(gb, "SGBNEW", 25), serial_string(gb));
            CHECK_EQ(int(gb.read(0xC010)), 0x5A);
            CHECK_EQ(gb.sgb().accepted_commands(), 10u);
            CHECK_EQ(int(gb.sgb().last_command()), 0x11);
            CHECK_EQ(int(gb.sgb().multiplayer_players()), 2);
            CHECK_EQ(gb.sgb().data_snd_address(), 0x561234u);
            CHECK_EQ(int(gb.sgb().data_snd_count()), 4);
            CHECK_EQ(gb.sgb().jump_pc(), 0x001234u);
            CHECK_EQ(gb.sgb().jump_nmi(), 0x005678u);
            CHECK_EQ(gb.sgb().chr_transfer_count(), 1u);
            CHECK_EQ(gb.sgb().pct_transfer_count(), 1u);
            CHECK(gb.sgb().border_valid());
            CHECK(gb.sgb().obj_trn_enabled());
            CHECK(gb.sgb().obj_trn_change_colors());
            CHECK_EQ(int(gb.sgb().palette_priority()), 1);
            CHECK_EQ(int(gb.sgb().attraction_disabled()), 1);
            CHECK_EQ(int(gb.sgb().test_mode()), 1);
        }
    }

    // PPU round-16 ROM: LCD-off access, mid-frame off, clean LCD-on frames.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/ppu_round16_test.gb");
        CHECK_MSG(!rom.empty(), "run `make roms` first (ppu_round16_test.gb missing)");
        if (!rom.empty()) {
            GameBoy gb;
            CHECK_MSG(gb.load_rom(rom, &error), error);
            CHECK_MSG(wait_serial(gb, "PPU16OK", 20), serial_string(gb));
            CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        }
    }

    // MBC1 two-512-KiB multicart ROM.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc1_2x512_test.gb");
        CHECK_MSG(!rom.empty(), "run `make roms` first (mbc1_2x512_test.gb missing)");
        if (!rom.empty()) {
            GameBoy gb;
            CHECK_MSG(gb.load_rom(rom, &error), error);
            CHECK(gb.cartridge().mbc1_multicart_variant() == Cartridge::Mbc1Multicart::Two512K);
            CHECK_MSG(wait_serial(gb, "MBC1VOK", 8), serial_string(gb));
            CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        }
    }

    // Non-standard 16 KiB RAM header (code 0x06) on MBC5.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/ram16_test.gb");
        CHECK_MSG(!rom.empty(), "run `make roms` first (ram16_test.gb missing)");
        if (!rom.empty()) {
            GameBoy gb;
            CHECK_MSG(gb.load_rom(rom, &error), error);
            CHECK_EQ(gb.cartridge().ram().size(), size_t(16384));
            CHECK(gb.cartridge().has_ram());
            CHECK_MSG(wait_serial(gb, "RAM16OK", 8), serial_string(gb));
            CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        }
    }
}
