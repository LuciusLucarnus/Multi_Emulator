#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstdio>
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

uint32_t fnv1a(const std::vector<uint8_t>& data) {
    uint32_t h = 2166136261u;
    for (uint8_t b : data) {
        h ^= b;
        h *= 16777619u;
    }
    return h;
}

// MBC6 register helpers. The unlock sequence is bank-qualified in flash
// space: 0xAA at bank 2 ($5555/$7555) and 0x55 at bank 1 ($4AAA/$6AAA).
void mbc6_unlock(Cartridge& cart, uint8_t value, uint16_t command_addr = 0x5555,
                  uint8_t command_bank = 2) {
    cart.write_control(0x2000, 0x02);
    cart.write_control(0x5555, 0xAA);
    cart.write_control(0x2000, 0x01);
    cart.write_control(0x4AAA, 0x55);
    cart.write_control(0x2000, command_addr == 0x5555 ? 0x02 : command_bank);
    cart.write_control(command_addr, value);
}

void mbc6_wait(Cartridge& cart) {
    while (cart.mbc6_flash_busy()) cart.tick();
}
void mbc6_program_page(Cartridge& cart, uint8_t value, uint8_t bank = 0x10) {
    mbc6_unlock(cart, 0xA0);
    cart.write_control(0x2000, bank);
    for (int i = 0; i < 128; ++i) cart.write_control(uint16_t(0x4000 + i), value);
    cart.write_control(0x407F, 0x00);  // extra write commits the 128-byte page
    mbc6_wait(cart);
}

uint8_t mbc6_read_hidden(Cartridge& cart, uint16_t offset) {
    mbc6_unlock(cart, 0x60);
    mbc6_unlock(cart, 0x77);
    const uint8_t v = cart.read(0x4000 + uint16_t(offset & 0x1FFF));
    cart.write_control(0x4000, 0xF0);
    return v;
}

// Synthetic MBC1 + 8 KiB RAM ROM used by the legacy save-state tests.
std::vector<uint8_t> make_conv_rom() {
    std::vector<uint8_t> rom(32768, 0xFF);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    const char* title = "CONVTEST";
    for (size_t i = 0; title[i]; ++i) rom[0x134 + i] = uint8_t(title[i]);
    rom[0x147] = 0x03;  // MBC1 + RAM + battery
    rom[0x148] = 0x00;  // 32 KiB
    rom[0x149] = 0x02;  // 8 KiB RAM
    uint8_t sum = 0;
    for (size_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
    rom[0x14D] = sum;
    return rom;
}

struct LegacyWriter {
    std::vector<uint8_t> b;
    void u8(uint8_t v) { b.push_back(v); }
    void boolean(bool v) { u8(v ? 1 : 0); }
    void u16(uint16_t v) {
        u8(uint8_t(v & 0xFF));
        u8(uint8_t(v >> 8));
    }
    void u32(uint32_t v) {
        for (int i = 0; i < 4; ++i) u8(uint8_t((v >> (8 * i)) & 0xFF));
    }
    void i16(int16_t v) { u16(uint16_t(v)); }
    void i32(int32_t v) { u32(uint32_t(v)); }
    void i64(int64_t v) { u32(uint32_t(uint64_t(v) & 0xFFFFFFFFu)); u32(uint32_t(uint64_t(v) >> 32)); }
    void fill(size_t n, uint8_t v = 0) { b.insert(b.end(), n, v); }
    void bytes(const uint8_t* p, size_t n) { b.insert(b.end(), p, p + n); }
    void str(const char* s, size_t n) {
        for (size_t i = 0; i < n; ++i) u8(s[i] ? uint8_t(s[i]) : 0);
    }
};

// Rebuilds the exact byte layout written by save-state versions 1-4.
// Layout codes: 1, 2, 31/32/33 (three version-3 variants), 4.
std::vector<uint8_t> make_legacy_blob(int layout) {
    const bool v1 = layout == 1;
    const bool v4 = layout == 4;
    const bool has_scan = (layout == 32 || layout == 33 || layout == 4);
    const bool has_fifo = (layout == 33 || layout == 4);
    const bool has_wave = (layout == 32 || layout == 33 || layout == 4);
    const uint8_t marker = uint8_t(layout == 31 ? 0x31 : layout == 32 ? 0x32
                                     : layout == 33 ? 0x33 : layout == 4 ? 0x44
                                     : layout == 2 ? 0x12 : 0x11);
    LegacyWriter w;
    w.u32(0x31424750u);  // PGB1
    w.u32(v1 ? 1u : layout == 2 ? 2u : v4 ? 4u : 3u);
    w.u32(2);  // rom_banks (32 KiB)
    w.u32(8192);

    // --- Cartridge ---
    w.boolean(true);  // ram_enable
    w.u8(0x12);       // bank1
    w.u8(0x02);       // bank2
    w.u8(0x01);       // banking_mode
    w.u16(0x1234);    // rom_bank
    w.u8(0x03);       // ram_bank
    w.u8(0x77);       // rtc_latch_prev
    if (v4) {
        w.boolean(true);   // mbc7_enable1
        w.boolean(true);   // mbc7_enable2
        w.u16(0x1111);     // mbc7_x
        w.u16(0x2222);     // mbc7_y
        w.u8(0x80);        // mbc7_eeprom
    }
    w.u32(8192);
    for (size_t i = 0; i < 8192; ++i) w.u8(uint8_t(i * 7 + 3));
    w.u32(0x00012345u);  // RTC seconds
    w.u8(0);             // halt
    w.u8(1);             // carry
    const uint8_t latched[5] = {1, 2, 3, 4, 0x85};
    w.bytes(latched, 5);

    // --- CPU ---
    w.u8(0x42);  // a
    w.u8(0xB0);  // f
    w.u8(0x12);  // b
    w.u8(0x34);  // c
    w.u8(0x56);  // d
    w.u8(0x78);  // e
    w.u8(0x9A);  // h
    w.u8(0xBC);  // l
    w.u16(0xD000);  // sp
    w.u16(0x0150);  // pc
    w.boolean(true);   // ime
    w.boolean(false);  // ei_pending
    w.boolean(false);  // halted
    w.boolean(false);  // halt_bug
    w.boolean(false);  // locked
    if (v4) {
        w.boolean(false);  // stop_halt
        w.u16(77);         // stop_wait
    }

    // --- PPU ---
    w.boolean(false);  // cgb
    if (!v1) w.boolean(false);  // compat
    w.u8(0x91);  // lcdc
    w.u8(0x00);  // stat
    w.u8(0x11);  // scy
    w.u8(0x22);  // scx
    w.u8(0x33);  // lyc
    w.u8(0xE4);  // bgp
    w.u8(0x12);  // obp0
    w.u8(0x34);  // obp1
    w.u8(0x55);  // wy
    w.u8(0x66);  // wx
    w.u8(1);     // vbk
    w.u8(0x85);  // bcps
    w.u8(0x86);  // ocps
    w.u8(0);     // opri
    w.u8(34);    // line
    w.i16(123);  // dot
    w.u8(1);     // mode
    w.u8(0);     // stat_line
    w.u8(0);     // window_line
    if (!v1) w.u8(0);  // render_win_line
    w.u8(0);  // frame_complete
    w.u8(0);  // mode0_event
    if (has_scan) {
        w.u8(1);      // scan_count
        w.u8(2);      // scan_index
        w.fill(10);   // scan_sprites
        w.u8(1);      // line_count
        w.fill(40);   // line_oam
        w.fill(10);   // line_oam_index
        w.fill(10);   // fetch_order
        w.u8(1);      // fetch_count
        w.u8(0);      // fetch_pos
        w.u8(0);      // sprite_fetch_count
        w.u8(0xFF);   // last_sprite_fetch_oam
        w.u8(2);      // bg_fetcher_step
        if (layout == 32) w.u8(1);  // removed bg_fetcher_phase
        w.u8(0);      // window_started
        w.u8(0);      // window_line_counted
        w.i16(77);    // pixel_x
        w.i16(92);    // first_pixel_dot
        w.i16(0);     // stall_dots
        w.i16(140);   // mode3_length
        w.u8(0);      // stat_write_value
        w.u8(0);      // stat_write_ticks
    }
    if (has_fifo) {
        w.i16(3);     // bg_fifo_head
        w.i16(6);     // bg_fifo_count
        w.u8(0);      // bg_discard
        w.fill(48);   // bg_fifo (16 * 3)
        w.i16(0);     // obj_fifo_count
        w.fill(96);   // obj_fifo (16 * 6)
        w.u8(0);      // sprite_pending_valid
        w.u8(0);      // sprite_pending_sx
        w.fill(48);   // sprite_pending (8 * 6)
        w.u8(2);      // bg_fetcher_timer
        w.u8(0);      // bg_fetch_window
        w.u16(0);     // bg_fetch_offset
        w.u16(0);     // win_fetch_offset
        w.u8(0);      // bg_fetch_tile
        w.u8(0);      // bg_fetch_attr
        w.u8(0);      // bg_fetch_bank
        w.u8(0);      // bg_fetch_lo
        w.u8(0);      // bg_fetch_hi
        w.u16(0);     // bg_fetch_row_addr
        w.u8(0);      // lcd_first_frame
        w.u8(0);      // lcd_off_glitch
        w.u8(0);      // lcd_off_held
        w.u8(0);      // dmg_render_glitch
        w.u8(0);      // dmg_off_midframe
        w.i32(0);     // lcd_off_dots
    }
    // VRAM, OAM, palettes, framebuffer, [sgb shades], DMG colours.
    {
        std::vector<uint8_t> vram(16384, 0);
        vram[0] = 0xAA;
        w.bytes(vram.data(), vram.size());
        std::vector<uint8_t> oam(160, 0);
        oam[0] = 0x99;
        w.bytes(oam.data(), oam.size());
        w.fill(64);  // bg_cram
        w.fill(64);  // obj_cram
        std::vector<uint8_t> fb(160 * 144 * 4, 0);
        const uint32_t p0 = 0xAABBCCDDu;
        const uint32_t p1 = 0x11223344u;
        std::memcpy(fb.data(), &p0, 4);
        std::memcpy(fb.data() + (7 * 160 + 5) * 4, &p1, 4);
        w.bytes(fb.data(), fb.size());
        if (v4) {
            std::vector<uint8_t> shade(160 * 144, 0);
            shade[0] = 0x03;
            w.bytes(shade.data(), shade.size());
        }
        w.fill(16);  // dmg_colors
    }

    // --- APU ---
    w.boolean(true);  // powered
    w.u8(3);          // fs_step
    if (!v1) w.u8(7);  // fs_skip
    w.fill(32);        // nr
    w.fill(16);        // wave_ram
    if (has_wave) {
        w.u8(4);      // wave_window
        w.i32(9);     // vin_level
        w.i64(0);     // hpf_cap_l
        w.i64(0);     // hpf_cap_r
    }
    auto square = [&](uint8_t vol, int32_t timer) {
        w.u8(1);   // on
        w.u8(1);   // dac
        w.u8(2);   // duty_pos
        w.u8(vol);
        w.i32(34);  // length
        w.i32(timer);
        w.i32(7);   // env_timer
        w.i32(0x1234);  // freq
        w.u8(1);   // sweep_enabled
        w.u8(0);   // sweep_negate_used
        w.i32(8);  // sweep_timer
        w.i32(0x100);  // sweep_shadow
        if (!v1) {
            w.u8(1);  // env_period
            w.u8(2);  // env_raise
            w.u8(3);  // env_stopped
        }
    };
    square(0x0C, 56);
    square(0x0D, 0x2222);
    w.u8(1);   // ch3 on
    w.u8(1);   // dac
    w.u8(5);   // pos
    w.u8(9);   // sample
    w.i32(44);  // length
    w.i32(0x3333);  // timer
    w.i32(0x4444);  // freq
    w.u8(1);   // ch4 on
    w.u8(1);   // dac
    w.u8(0x0B);  // volume
    w.i32(55);   // length
    w.i32(0x5555);  // timer
    w.i32(6);    // env_timer
    w.u16(0x7FFE);  // lfsr
    if (!v1) {
        w.u8(1);  // env_period
        w.u8(2);  // env_raise
        w.u8(3);  // env_stopped
    }
    w.u32(0);  // sample_acc
    w.i64(0);  // sum_left
    w.i64(0);  // sum_right
    w.u32(0);  // sum_cycles
    if (!v1) {
        w.u32(2);
        w.i16(0x1234);
        w.i16(-1234);
    }

    // --- Timer ---
    w.u16(0x1234);  // counter
    w.u8(0x56);     // tima
    w.u8(0x78);     // tma
    w.u8(5);        // tac
    w.u8(3);        // overflow_delay
    w.u8(1);        // prev_signal

    // --- Serial ---
    w.u8(0xAB);  // sb
    w.u8(0x00);  // sc
    w.u8(0);     // bits_left
    w.u8(0);     // shift_out
    w.i16(0);    // timer

    // --- Joypad ---
    w.u8(0x20);  // select
    w.u8(0x05);  // buttons (Right + Up)
    w.u8(0);     // line_low
    if (v4) w.boolean(true);  // wake_edge

    // --- GameBoy top level ---
    std::vector<uint8_t> wram(32768, 0);
    wram[0x1234] = 0x5C;
    wram[0x0FFF] = 0xA5;
    w.u32(uint32_t(wram.size()));
    w.bytes(wram.data(), wram.size());
    std::vector<uint8_t> hram(127, 0);
    hram[5] = 0x77;
    hram[6] = marker;
    w.bytes(hram.data(), hram.size());
    w.u8(1);     // wram_bank (SVBK effective bank 1)
    w.u8(0x05);  // IF
    w.u8(0x03);  // IE
    w.boolean(false);  // cgb
    if (!v1) {
        w.boolean(false);  // hardware_cgb
        w.boolean(false);  // dmg_compat
        w.u8(1);           // requested_hardware (DMG)
        w.boolean(false);  // boot_enabled
        w.boolean(false);  // boot_cgb_active
    }
    w.boolean(false);  // double_speed
    w.u8(0);           // key1_prepare
    w.u8(0); w.u8(0); w.u8(0); w.u8(0);  // OAM DMA
    w.u16(0x8000);  // hdma_source
    w.u16(0x8100);  // hdma_dest
    w.u8(5);        // hdma_blocks
    w.u8(0);        // hdma_active
    if (layout == 32 || layout == 33 || layout == 4) {
        w.u8(0);  // hdma_gdma
        w.u8(0);  // hdma_busy
        w.u8(0);  // hdma_start_delay
        w.u8(0);  // hdma_block_pos
    }
    if (!v1) w.u16(0);  // hdma_pause
    if (layout == 33 || layout == 4) w.u8(0);  // hdma_dot_accum
    w.u8(1);  // fs_prev
    if (v4) {
        w.boolean(true);  // sgb_hardware
        // Sgb::serialize
        w.boolean(false);  // ready_for_write
        w.boolean(false);  // ready_for_stop
        w.u16(0);          // write_index
        w.fill(112);       // command
        w.fill(0x54);      // received_header
        w.boolean(false);  // active
        w.boolean(false);  // disabled
        w.boolean(false);  // header_ok
        w.u32(0);          // packets_received
        w.fill(32);        // palettes
        w.fill(360);       // attributes
        w.u8(0);           // mask_mode
        w.u8(0); w.u8(0); w.u8(0); w.u8(0);  // sound regs
        w.u8(0);           // last_command
        w.u32(0);          // accepted_commands
        w.u32(0);          // ignored_commands
        w.fill(160 * 144 * 4);  // sgb_display
        w.boolean(false);  // stop_switching
        w.u8(1);           // rp
        w.boolean(true);   // ir_in_light
    }

    const uint32_t sum = fnv1a(w.b);
    w.u32(sum);
    return w.b;
}

}  // namespace

// ---------------------------------------------------------------------------
// MBC6: mapper, flash command set, RAM windows, save file and save-state
// ---------------------------------------------------------------------------

GB_TEST(cart_mbc6_mapper_banking_and_flash) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc6_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc6_test.gb missing)");
    if (rom.empty()) return;

    Cartridge cart;
    std::string error;
    CHECK_MSG(cart.load(rom, &error), error);
    CHECK(cart.mapper() == Mapper::MBC6);
    CHECK_EQ(cart.rom_banks(), size_t(64));
    CHECK_EQ(cart.ram().size(), size_t(32768));
    CHECK_EQ(cart.ram_banks(), size_t(4));
    CHECK_EQ(cart.mbc6_flash().size(), Cartridge::kMbc6FlashSize);
    CHECK(cart.header().has_ram);
    CHECK(cart.header().has_battery);
    CHECK(!cart.header().has_rumble);
    CHECK_EQ(cart.save_ram_size(), size_t(32768 + 1048576 + 256 + 1));

    // Fixed lower 16 KiB window is ROM bank 0 (markers at 8 KiB banks 0/1).
    CHECK_EQ(int(cart.read(0x1000)), 0x5A);
    CHECK_EQ(int(cart.read(0x3000)), 0x5B);

    // Independent ROM banks in the two 8 KiB windows.
    cart.write_control(0x2800, 0x00);
    cart.write_control(0x3800, 0x00);
    cart.write_control(0x2000, 0x03);
    cart.write_control(0x3000, 0x7F);
    CHECK_EQ(int(cart.read(0x5000)), 3 ^ 0x5A);
    CHECK_EQ(int(cart.read(0x7000)), 0x7F ^ 0x5A);
    cart.write_control(0x2000, 0x7F);
    cart.write_control(0x3000, 0x03);
    CHECK_EQ(int(cart.read(0x5000)), 0x7F ^ 0x5A);
    CHECK_EQ(int(cart.read(0x7000)), 3 ^ 0x5A);
    // Bank number is only 7 bits; bit 7 is ignored.
    cart.write_control(0x2000, 0x83);
    CHECK_EQ(int(cart.read(0x5000)), 3 ^ 0x5A);

    // RAM enable and independent A/B 4 KiB pages inside 32 KiB.
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xFF);
    cart.write_ram(0xA000, 0x11);  // disabled -> ignored
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xFF);
    cart.write_control(0x0000, 0x0A);
    cart.write_control(0x0400, 0x02);
    cart.write_control(0x0800, 0x05);
    CHECK_EQ(int(cart.mbc6_ram_bank_a()), 2);
    CHECK_EQ(int(cart.mbc6_ram_bank_b()), 5);
    CHECK_EQ(int(cart.ram_bank_selected()), 2);
    cart.write_ram(0xA000, 0x31);
    cart.write_ram(0xAFFF, 0x32);
    cart.write_ram(0xB000, 0x41);
    cart.write_ram(0xBFFF, 0x42);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x31);
    CHECK_EQ(int(cart.read_ram(0xAFFF)), 0x32);
    CHECK_EQ(int(cart.read_ram(0xB000)), 0x41);
    CHECK_EQ(int(cart.read_ram(0xBFFF)), 0x42);
    cart.write_control(0x0400, 0x05);
    cart.write_control(0x0800, 0x02);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x41);
    CHECK_EQ(int(cart.read_ram(0xB000)), 0x31);
    cart.write_control(0x0000, 0x00);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xFF);
    cart.write_ram(0xA000, 0x99);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0xFF);
    cart.write_control(0x0000, 0x0A);
    CHECK_EQ(int(cart.read_ram(0xA000)), 0x41);

    // Flash window A: bank 0x10 -> flash offset 0x20000 (sector 1).
    cart.write_control(0x2000, 0x10);
    cart.write_control(0x2800, 0x08);  // window A = flash
    CHECK(cart.mbc6_flash_selected_a());
    CHECK_EQ(int(cart.read(0x4000)), 0xFF);  // flash disabled by default
    cart.write_control(0x0C00, 0x01);
    CHECK(cart.mbc6_flash_enabled());
    CHECK_EQ(int(cart.read(0x4000)), 0xFF);  // erased array
    // Window B still selects ROM bank 0x03 (independent of window A).
    CHECK_EQ(int(cart.read(0x7000)), 3 ^ 0x5A);

    // ID mode: Macronix MX29F008TC = C2 81.
    mbc6_unlock(cart, 0x90);
    CHECK_EQ(int(cart.mbc6_flash_mode()), Cartridge::kMbc6ModeId);
    CHECK_EQ(int(cart.read(0x4000)), 0xC2);
    CHECK_EQ(int(cart.read(0x4001)), 0x81);
    cart.write_control(0x4000, 0xF0);
    CHECK_EQ(int(cart.mbc6_flash_mode()), Cartridge::kMbc6ModeArray);
    CHECK_EQ(int(cart.read(0x4000)), 0xFF);

    // Unlock writes at the right window offset but the wrong flash bank are
    // ignored (0xAA must be bank 2, 0x55 must be bank 1).
    cart.write_control(0x2000, 0x10);
    cart.write_control(0x5555, 0xAA);  // flash offset 0x21555, not 0x5555
    cart.write_control(0x2000, 0x01);
    cart.write_control(0x4AAA, 0x55);  // correct bank 1 offset 0x2AAA
    cart.write_control(0x2000, 0x02);
    cart.write_control(0x5555, 0x90);
    CHECK_EQ(int(cart.mbc6_flash_mode()), Cartridge::kMbc6ModeArray);
    cart.write_control(0x5555, 0xAA);
    cart.write_control(0x2000, 0x10);
    cart.write_control(0x4AAA, 0x55);  // flash offset 0x24AAA, not 0x2AAA
    cart.write_control(0x2000, 0x02);
    cart.write_control(0x5555, 0x90);
    CHECK_EQ(int(cart.mbc6_flash_mode()), Cartridge::kMbc6ModeArray);
    // Window B (0x7555/0x6AAA with banks 2/1) reaches the same flash offsets.
    cart.write_control(0x3000, 0x02);
    cart.write_control(0x3800, 0x08);  // window B = flash
    cart.write_control(0x7555, 0xAA);
    cart.write_control(0x3000, 0x01);
    cart.write_control(0x6AAA, 0x55);
    cart.write_control(0x3000, 0x02);
    cart.write_control(0x7555, 0x90);
    CHECK_EQ(int(cart.mbc6_flash_mode()), Cartridge::kMbc6ModeId);
    cart.write_control(0x7555, 0xF0);
    CHECK_EQ(int(cart.mbc6_flash_mode()), Cartridge::kMbc6ModeArray);
    cart.write_control(0x3800, 0x00);
    cart.write_control(0x3000, 0x03);  // window B back to ROM bank 3
    cart.write_control(0x2000, 0x10);
    // Program 128 bytes in sector 1 without /WP; then AND a second pass.
    mbc6_unlock(cart, 0xA0);
    CHECK_EQ(int(cart.mbc6_flash_mode()), Cartridge::kMbc6ModeProgram);
    CHECK_EQ(int(cart.read(0x4000)), 0x80);  // ready status also in program mode
    cart.write_control(0x2000, 0x10);
    for (int i = 0; i < 128; ++i) cart.write_control(uint16_t(0x4000 + i), 0x3C);
    cart.write_control(0x407F, 0x00);
    mbc6_wait(cart);
    CHECK_EQ(int(cart.mbc6_flash_mode()), Cartridge::kMbc6ModeStatus);
    CHECK((cart.read(0x4000) & 0x80) != 0);
    CHECK((cart.read(0x4000) & 0x02) == 0);
    cart.write_control(0x4000, 0xF0);
    CHECK_EQ(int(cart.read(0x4000)), 0x3C);
    CHECK_EQ(int(cart.read(0x407F)), 0x3C);
    CHECK_EQ(int(cart.read(0x4080)), 0xFF);
    CHECK_EQ(int(cart.read(0x5000)), 0xFF);  // next 8 KiB bank untouched
    mbc6_program_page(cart, 0x0F);
    cart.write_control(0x4000, 0xF0);
    CHECK_EQ(int(cart.read(0x4000)), 0x0C);  // 0x3C & 0x0F
    CHECK_EQ(int(cart.read(0x407F)), 0x0C);

    // A command sequence with wrong unlock addresses does nothing.
    cart.write_control(0x5554, 0xAA);
    cart.write_control(0x4AAA, 0x55);
    cart.write_control(0x5555, 0x90);
    CHECK_EQ(int(cart.mbc6_flash_mode()), Cartridge::kMbc6ModeArray);

    // Erase sector 1 only.
    mbc6_unlock(cart, 0x80);
    mbc6_unlock(cart, 0x30, 0x4000, 0x10);
    mbc6_wait(cart);
    CHECK_EQ(int(cart.mbc6_flash_mode()), Cartridge::kMbc6ModeStatus);
    CHECK((cart.read(0x4000) & 0x80) != 0);
    cart.write_control(0x4000, 0xF0);
    CHECK_EQ(int(cart.read(0x4000)), 0xFF);
    CHECK_EQ(int(cart.read(0x407F)), 0xFF);

    // Program the start of sector 2 to verify sector isolation later.
    cart.write_control(0x2000, 0x20);  // flash offset 0x40000 = sector 2
    mbc6_program_page(cart, 0x55, 0x20);
    cart.write_control(0x4000, 0xF0);
    CHECK_EQ(int(cart.read(0x4000)), 0x55);

    // Sector 0 is protected by the /WP register (0x1000 = 0).
    cart.write_control(0x2000, 0x00);
    mbc6_program_page(cart, 0x00, 0x00);
    cart.write_control(0x4000, 0xF0);
    CHECK_EQ(int(cart.read(0x4000)), 0xFF);  // blocked
    cart.write_control(0x1000, 0x01);
    CHECK(cart.mbc6_flash_write_enabled());
    mbc6_program_page(cart, 0x00, 0x00);
    cart.write_control(0x4000, 0xF0);
    CHECK_EQ(int(cart.read(0x4000)), 0x00);

    // Protect sector 0: status bit 1 set, erase blocked.
    mbc6_unlock(cart, 0x60);
    mbc6_unlock(cart, 0x20);
    CHECK_EQ(int(cart.mbc6_flash_mode()), Cartridge::kMbc6ModeStatus);
    CHECK((cart.read(0x4000) & 0x02) != 0);
    cart.write_control(0x4000, 0xF0);
    CHECK(cart.mbc6_sector0_protected());
    mbc6_unlock(cart, 0x80);
    mbc6_unlock(cart, 0x30, 0x4000, 0x00);
    mbc6_wait(cart);
    cart.write_control(0x4000, 0xF0);
    CHECK_EQ(int(cart.read(0x4000)), 0x00);  // still programmed

    // Unprotect sector 0 and erase it.
    mbc6_unlock(cart, 0x60);
    mbc6_unlock(cart, 0x40);
    CHECK((cart.read(0x4000) & 0x02) == 0);
    cart.write_control(0x4000, 0xF0);
    CHECK(!cart.mbc6_sector0_protected());
    mbc6_unlock(cart, 0x80);
    mbc6_unlock(cart, 0x30, 0x4000, 0x00);
    mbc6_wait(cart);
    cart.write_control(0x4000, 0xF0);
    CHECK_EQ(int(cart.read(0x4000)), 0xFF);

    // Hidden 256-byte region: program both 128-byte pages, read, erase.
    cart.write_control(0x2000, 0x10);
    mbc6_unlock(cart, 0x60);
    mbc6_unlock(cart, 0xE0);
    CHECK_EQ(int(cart.mbc6_flash_mode()), Cartridge::kMbc6ModeHiddenProgram);
    CHECK_EQ(int(cart.read(0x4000)), 0x80);  // ready status in hidden program mode
    for (int i = 0; i < 128; ++i) cart.write_control(uint16_t(0x4000 + i), 0x7E);
    cart.write_control(0x407F, 0x00);
    mbc6_wait(cart);
    CHECK_EQ(int(cart.mbc6_flash_mode()), Cartridge::kMbc6ModeStatus);
    cart.write_control(0x4000, 0xF0);
    mbc6_unlock(cart, 0x60);
    mbc6_unlock(cart, 0xE0);
    for (int i = 0; i < 128; ++i) cart.write_control(uint16_t(0x4080 + i), 0x3C);
    cart.write_control(0x40FF, 0x00);
    mbc6_wait(cart);
    cart.write_control(0x4000, 0xF0);
    CHECK_EQ(int(mbc6_read_hidden(cart, 0x0000)), 0x7E);
    CHECK_EQ(int(mbc6_read_hidden(cart, 0x007F)), 0x7E);
    CHECK_EQ(int(mbc6_read_hidden(cart, 0x0080)), 0x3C);
    CHECK_EQ(int(mbc6_read_hidden(cart, 0x00FF)), 0x3C);
    mbc6_unlock(cart, 0x60);
    mbc6_unlock(cart, 0x04);
    mbc6_wait(cart);
    cart.write_control(0x4000, 0xF0);
    CHECK_EQ(int(mbc6_read_hidden(cart, 0x0000)), 0xFF);
    CHECK_EQ(int(mbc6_read_hidden(cart, 0x0080)), 0xFF);

    // Chip erase skips protected sector 0, keeps hidden and sector 2? No:
    // it erases every unprotected sector including sector 2.
    CHECK_EQ(int(cart.read(0x4000)), 0xFF);
    cart.write_control(0x2000, 0x20);
    CHECK_EQ(int(cart.read(0x4000)), 0x55);
    mbc6_unlock(cart, 0x80);
    mbc6_unlock(cart, 0x10);
    mbc6_wait(cart);
    cart.write_control(0x4000, 0xF0);
    cart.write_control(0x2000, 0x20);
    CHECK_EQ(int(cart.read(0x4000)), 0xFF);  // sector 2 erased by chip erase

    // Save file: 32 KiB RAM + 1 MiB flash + 256 hidden + protect flag.
    cart.write_control(0x0000, 0x0A);
    cart.write_control(0x0400, 0x03);
    cart.write_ram(0xA123, 0x6D);
    cart.write_control(0x2000, 0x10);
    mbc6_program_page(cart, 0x2A, 0x10);
    cart.write_control(0x4000, 0xF0);
    const std::vector<uint8_t> saved = cart.export_save_ram();
    CHECK_EQ(saved.size(), cart.save_ram_size());
    Cartridge restored;
    CHECK_MSG(restored.load(rom, &error), error);
    CHECK(restored.import_save_ram(saved));
    restored.write_control(0x0000, 0x0A);
    restored.write_control(0x0400, 0x03);
    CHECK_EQ(int(restored.read_ram(0xA123)), 0x6D);
    restored.write_control(0x0C00, 0x01);
    restored.write_control(0x2800, 0x08);
    restored.write_control(0x2000, 0x10);
    CHECK_EQ(int(restored.read(0x4000)), 0x2A);
    CHECK_EQ(int(restored.read(0x407F)), 0x2A);
    CHECK(restored.mbc6_sector0_protected() == cart.mbc6_sector0_protected());
    std::vector<uint8_t> bad = saved;
    bad.pop_back();
    CHECK(!restored.import_save_ram(bad));
}

GB_TEST(system_mbc6_rom_and_state) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc6_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc6_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::MBC6);
    int guard = 0;
    while (guard++ < 20 && !serial_contains(gb, "MBC6OK")) gb.run_frame();
    CHECK_MSG(serial_contains(gb, "MBC6OK"), serial_string(gb));
    CHECK_EQ(serial_string(gb), std::string("MBC6OK"));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);

    // Save-state roundtrip preserves MBC6 registers and flash contents.
    gb.write(0x0000, 0x0A);  // RAM enable
    gb.write(0x0400, 0x04);  // RAM bank A
    gb.write(0xA000, 0x7B);
    gb.write(0x0C00, 0x01);  // flash enable
    gb.write(0x2000, 0x10);  // flash bank 0x10
    gb.write(0x2800, 0x08);  // window A = flash
    mbc6_unlock(gb.cartridge(), 0x90);
    const std::vector<uint8_t> state = gb.save_state();
    CHECK_EQ(int(state[4]), 5);

    GameBoy copy;
    CHECK_MSG(copy.load_rom(rom, &error), error);
    CHECK_MSG(copy.load_state(state, &error), error);
    CHECK(copy.cartridge().mbc6_flash_enabled());
    CHECK_EQ(int(copy.cartridge().mbc6_flash_mode()), Cartridge::kMbc6ModeId);
    CHECK_EQ(int(copy.read(0x4000)), 0xC2);
    CHECK_EQ(int(copy.read(0x4001)), 0x81);
    CHECK(copy.save_state() == state);
    copy.write(0x4000, 0xF0);
    CHECK_EQ(int(copy.read(0x4000)), 0xFF);
    copy.write(0x0000, 0x0A);
    copy.write(0x0400, 0x04);
    CHECK_EQ(int(copy.read(0xA000)), 0x7B);

    // Adapter mapper id and round-10 debug flags.
    GbCore* core = gb_create();
    CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
    for (int i = 0; i < 20; ++i) gb_run_frame_raw(core);
    const uint32_t* d = gb_debug_u32(core);
    CHECK_EQ(d[5], 12u);  // MBC6 mapper id
    gb_destroy(core);
}

// ---------------------------------------------------------------------------
// Save-state converters: legacy layouts v1, v2, v3 variants and v4
// ---------------------------------------------------------------------------

GB_TEST(system_save_state_legacy_converter) {
    const std::vector<uint8_t> rom = make_conv_rom();
    const int layouts[] = {1, 2, 31, 32, 33, 4};
    for (int layout : layouts) {
        const bool v1 = layout == 1;
        const bool v4 = layout == 4;
        const bool has_scan = (layout == 32 || layout == 33 || layout == 4);
        const bool has_fifo = (layout == 33 || layout == 4);
        const uint8_t marker = uint8_t(layout == 31 ? 0x31 : layout == 32 ? 0x32
                                         : layout == 33 ? 0x33 : layout == 4 ? 0x44
                                         : layout == 2 ? 0x12 : 0x11);
        const std::vector<uint8_t> blob = make_legacy_blob(layout);
        GameBoy gb;
        std::string error;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        const std::vector<uint8_t> before = gb.save_state();
        error.clear();
        CHECK_MSG(gb.load_state(blob, &error), error);

        // CPU and WRAM/HRAM.
        CHECK_EQ(int(gb.cpu().a), 0x42);
        CHECK_EQ(int(gb.cpu().f), 0xB0);
        CHECK_EQ(int(gb.cpu().b), 0x12);
        CHECK_EQ(int(gb.cpu().c), 0x34);
        CHECK_EQ(int(gb.cpu().d), 0x56);
        CHECK_EQ(int(gb.cpu().e), 0x78);
        CHECK_EQ(int(gb.cpu().h), 0x9A);
        CHECK_EQ(int(gb.cpu().l), 0xBC);
        CHECK_EQ(int(gb.cpu().sp), 0xD000);
        CHECK_EQ(int(gb.cpu().pc), 0x0150);
        CHECK(gb.cpu().ime);
        CHECK(!gb.cpu().halted);
        if (v4) {
            CHECK_EQ(int(gb.cpu().stop_wait), 77);
            CHECK(!gb.cpu().stop_halt);
        } else {
            CHECK_EQ(int(gb.cpu().stop_wait), 0);
            CHECK(!gb.cpu().stop_halt);
        }
        CHECK_EQ(int(gb.read(0xD234)), 0x5C);
        CHECK_EQ(int(gb.read(0xCFFF)), 0xA5);
        CHECK_EQ(int(gb.read(0xFF85)), 0x77);
        CHECK_EQ(int(gb.read(0xFF86)), int(marker));
        CHECK_EQ(int(gb.read(0xFF0F) & 0x1F), 0x05);
        CHECK_EQ(int(gb.read(0xFFFF)), 0x03);

        // CPU memory-mapped cartridge (MBC1) and RTC.
        CHECK(gb.cartridge().ram_enabled());
        CHECK_EQ(int(gb.cartridge().ram_bank_selected()), 2);
        CHECK_EQ(int(gb.cartridge().ram()[0]), 3);
        CHECK_EQ(int(gb.cartridge().ram()[42]), 0x29);
        CHECK_EQ(int(gb.cartridge().rtc().read_register(0)), 1);
        CHECK_EQ(int(gb.cartridge().rtc().read_register(4)), 0x85);
        CHECK(gb.cartridge().rtc().carry());
        CHECK(!gb.cartridge().rtc().halted());

        // PPU registers, framebuffer, VRAM and scan/FIFO state.
        CHECK_EQ(gb.ppu().line(), 34);
        CHECK_EQ(gb.ppu().dot(), 123);
        CHECK_EQ(int(gb.ppu().mode()), 1);
        CHECK_EQ(int(gb.ppu().lcdc()), 0x91);
        CHECK_EQ(int(gb.ppu().read_reg(0x42)), 0x11);
        CHECK_EQ(int(gb.ppu().read_reg(0x43)), 0x22);
        CHECK_EQ(int(gb.ppu().read_reg(0x47)), 0xE4);
        CHECK_EQ(int(gb.ppu().pixel(0, 0)), int(0xAABBCCDDu));
        CHECK_EQ(int(gb.ppu().pixel(5, 7)), int(0x11223344u));
        CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0)), 0xAA);
        CHECK_EQ(int(gb.ppu().pixel_cursor()), has_scan ? 77 : 0);
        CHECK_EQ(gb.ppu().mode3_length(), has_scan ? 140 : 172);
        CHECK_EQ(gb.ppu().bg_fifo_count(), has_fifo ? 6 : 0);
        CHECK_EQ(int(gb.ppu().sgb_shades()[0]), v4 ? 0x03 : 0);

        // APU channels, timer, serial, joypad.
        CHECK(gb.apu().powered());
        CHECK_EQ(int(gb.apu().channel_volume(0)), 0x0C);
        CHECK_EQ(int(gb.apu().channel_volume(1)), 0x0D);
        CHECK_EQ(gb.apu().channel_timer(0), 56);
        CHECK_EQ(gb.apu().wave_position(), 5);
        CHECK_EQ(int(gb.apu().wave_sample()), 9);
        if (v1) {
            CHECK(gb.audio_samples().empty());
        } else {
            CHECK_EQ(gb.audio_samples().size(), size_t(2));
            if (gb.audio_samples().size() == 2) {
                CHECK_EQ(int(gb.audio_samples()[0]), 0x1234);
                CHECK_EQ(int(gb.audio_samples()[1]), -1234);
            }
        }
        CHECK_EQ(int(gb.timer().system_counter()), 0x1234);
        CHECK_EQ(int(gb.timer().read(0)), 0x12);
        CHECK_EQ(int(gb.timer().read(1)), 0x56);
        CHECK_EQ(int(gb.timer().read(2)), 0x78);
        CHECK_EQ(int(gb.timer().read(3) & 7), 5);
        CHECK(gb.timer().reload_pending());
        CHECK_EQ(int(gb.serial().read_sb()), 0xAB);
        CHECK_EQ(int(gb.joypad().buttons()), 0x05);
        CHECK_EQ(gb.joypad().take_wake_edge(), v4);

        // Hardware mode and round-8 state.
        CHECK(!gb.is_cgb());
        CHECK(!gb.double_speed());
        CHECK_EQ(gb.sgb_hardware(), v4);
        CHECK_EQ(int(gb.ir_rp()), v4 ? 1 : 0);
        CHECK_EQ(gb.ir_receiving_light(), v4);

        // The converted state is a regular v5 state now.
        const std::vector<uint8_t> converted = gb.save_state();
        CHECK_EQ(int(converted[4]), 5);
        CHECK(converted != before);
        GameBoy copy;
        CHECK_MSG(copy.load_rom(rom, &error), error);
        CHECK_MSG(copy.load_state(converted, &error), error);
        CHECK_EQ(int(copy.cpu().a), 0x42);
        CHECK_EQ(int(copy.read(0xD234)), 0x5C);
        CHECK_EQ(int(copy.read(0xFF86)), int(marker));

        // A corrupt legacy blob fails and restores the previous state.
        std::vector<uint8_t> bad_checksum = blob;
        bad_checksum.back() ^= 0x01;
        const std::vector<uint8_t> snapshot = gb.save_state();
        error.clear();
        CHECK(!gb.load_state(bad_checksum, &error));
        CHECK(error.find("checksum mismatch") != std::string::npos);
        CHECK(gb.save_state() == snapshot);

        // Valid checksum but truncated body -> corrupt layout, state restored.
        std::vector<uint8_t> cut(blob.begin(), blob.end() - 4);
        cut.resize(cut.size() - 9);
        const uint32_t sum = fnv1a(cut);
        for (int i = 0; i < 4; ++i) cut.push_back(uint8_t((sum >> (8 * i)) & 0xFF));
        error.clear();
        CHECK(!gb.load_state(cut, &error));
        CHECK(error.find("corrupt save-state") != std::string::npos);
        CHECK(gb.save_state() == snapshot);
    }
}

GB_TEST(system_timing_rom_frame_halt_dma) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/timing_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (timing_test.gb missing)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    int guard = 0;
    while (guard++ < 12 && !serial_contains(gb, "TIMINGOK") &&
           !serial_contains(gb, "TIMINGNO")) {
        gb.run_frame();
    }
    CHECK_MSG(serial_contains(gb, "TIMINGOK"), serial_string(gb));
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    // Measured values from the ROM self-check (documented in README).
    const int instr_ticks = gb.read(0xC020);
    const int dma_ticks = gb.read(0xC021);
    const int frame_iters = int(gb.read(0xC022)) | (int(gb.read(0xC023)) << 8);
    const int dma_iters = gb.read(0xC025);
    CHECK(instr_ticks >= 62 && instr_ticks <= 66);  // 1024 T-cycles = 64 ticks
    CHECK(dma_ticks >= 37 && dma_ticks <= 47);      // ~160 M-cycles DMA + poll
    CHECK(dma_iters >= 12 && dma_iters <= 24);
    CHECK(frame_iters >= 1230 && frame_iters <= 1270);  // *56 ~ 70224
    CHECK_EQ(int(gb.read(0xC026)), 2);  // HALT bug: INC A executed twice
    CHECK(gb.read(0xC025) > 0);
}
