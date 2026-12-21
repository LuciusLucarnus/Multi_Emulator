#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "test_bus.hpp"
#include "test_framework.hpp"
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

bool serial_contains(const GameBoy& gb, char c) {
    for (uint8_t b : gb.serial_log()) {
        if (b == static_cast<uint8_t>(c)) return true;
    }
    return false;
}

void run_until_serial(GameBoy& gb, size_t count, int max_frames = 30) {
    for (int i = 0; i < max_frames && gb.serial_log().size() < count; ++i) {
        gb.run_frame();
    }
}

uint32_t pixel(const GameBoy& gb, int x, int y) {
    return gb.framebuffer()[y * 160 + x];
}

}  // namespace

// ---------------------------------------------------------------------------
// Test ROM: DMG basic (ROM-only, background + sprite + serial + joypad)
// ---------------------------------------------------------------------------

GB_TEST(system_dmg_basic_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (dmg_basic.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.loaded());
    CHECK(!gb.is_cgb());
    CHECK(gb.mapper() == Mapper::RomOnly);
    CHECK(gb.header().checksum_ok);
    CHECK_EQ(gb.header().title, std::string("POLYCORE DMG"));
    CHECK(!gb.header().cgb_support);

    // Post-boot state
    CHECK_EQ(int(gb.cpu().a), 0x01);
    CHECK_EQ(int(gb.cpu().f), 0xB0);
    CHECK_EQ(int(gb.cpu().pc), 0x0100);
    CHECK_EQ(int(gb.read(0xFF04)), 0xAB);  // DIV
    CHECK_EQ(int(gb.read(0xFFFF)), 0x00);  // IE
    CHECK_EQ(int(gb.read(0xFF0F)), 0xE1);  // IF: VBlank pending
    gb.write(0xFF0F, 0x00);

    run_until_serial(gb, 4);
    CHECK_EQ(serial_string(gb), std::string("GBOK"));
    CHECK(gb.lcd_enabled());

    // Render a few frames so the LCD has drawn the full screen
    for (int i = 0; i < 3; ++i) gb.run_frame();

    const uint32_t col0 = 0xFF9BBC0Fu;
    const uint32_t col1 = 0xFF8BAC0Fu;
    const uint32_t col2 = 0xFF306230u;
    const uint32_t col3 = 0xFF0F380Fu;

    // BG: top-left 8x8 tile = tile 1 (index 2 -> color 2); rest = tile 0 (index 1 -> color 1)
    CHECK_EQ(pixel(gb, 0, 0), col2);
    CHECK_EQ(pixel(gb, 7, 7), col2);
    CHECK_EQ(pixel(gb, 8, 0), col1);
    CHECK_EQ(pixel(gb, 8, 8), col1);
    CHECK_EQ(pixel(gb, 159, 143), col1);
    // Sprite 0 at screen (16, 16), tile 2 = index 3 -> color 3 (OBP0 0xE4)
    CHECK_EQ(pixel(gb, 16, 16), col3);
    CHECK_EQ(pixel(gb, 23, 23), col3);
    CHECK_EQ(pixel(gb, 16, 15), col1);
    CHECK_EQ(pixel(gb, 24, 16), col1);
    CHECK_EQ(pixel(gb, 16, 24), col1);
    (void)col0;

    // Press A: the ROM inverts BGP (0x1B) and sends 'A' over serial.
    gb.clear_serial_log();
    gb.set_buttons(buttons::kA);
    for (int i = 0; i < 4; ++i) gb.run_frame();
    CHECK(serial_contains(gb, 'A'));
    CHECK_EQ(pixel(gb, 8, 0), col2);  // BGP 0x1B: index 1 -> color 2
    CHECK_EQ(pixel(gb, 0, 0), col1);  // index 2 -> color 1

    // Release A, press B: BGP restored (0xE4) and 'B' sent.
    gb.clear_serial_log();
    gb.set_buttons(buttons::kB);
    for (int i = 0; i < 4; ++i) gb.run_frame();
    CHECK(serial_contains(gb, 'B'));
    CHECK_EQ(pixel(gb, 8, 0), col1);
    CHECK_EQ(pixel(gb, 0, 0), col2);

    // No buttons: the ROM stops sending. Let any transfer in flight finish,
    // then the log must stay empty.
    gb.set_buttons(0);
    for (int i = 0; i < 2; ++i) gb.run_frame();
    gb.clear_serial_log();
    for (int i = 0; i < 3; ++i) gb.run_frame();
    CHECK_EQ(gb.serial_log().size(), size_t(0));

    // Run-frame length is roughly one frame (70224 T-cycles)
    const int cycles = gb.run_frame();
    CHECK(cycles > 60000);
    CHECK(cycles <= 70224 + 40);

    // Audio samples are produced every frame (silence here, but 44.1 kHz rate)
    gb.clear_audio_samples();
    gb.run_frame();
    const size_t frames = gb.audio_samples().size() / 2;
    CHECK(frames > 720);
    CHECK(frames < 760);
}

// ---------------------------------------------------------------------------
// Test ROM: CGB basic (palettes + attribute map + CGB flag detection)
// ---------------------------------------------------------------------------

GB_TEST(system_cgb_basic_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (cgb_basic.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.is_cgb());
    CHECK(gb.header().cgb_support);
    CHECK(!gb.header().cgb_only);
    CHECK(gb.mapper() == Mapper::RomOnly);
    CHECK_EQ(gb.header().title, std::string("POLYCORE CGB"));

    // CGB post-boot register values
    CHECK_EQ(int(gb.cpu().a), 0x11);
    CHECK_EQ(int(gb.cpu().f), 0x80);
    CHECK_EQ(int(gb.cpu().bc()), 0x0000);
    CHECK_EQ(int(gb.cpu().de()), 0xFF56);
    CHECK_EQ(int(gb.cpu().hl()), 0x000D);

    run_until_serial(gb, 5);
    CHECK_EQ(serial_string(gb), std::string("CGBOK"));
    for (int i = 0; i < 3; ++i) gb.run_frame();

    // BG palette 0 color 1 = red (0x001F) for cells without attribute;
    // attribute map selects palette 1 (green, 0x03E0) for cell 1 (x=8..15).
    CHECK_EQ(pixel(gb, 0, 0), 0xFFFF0000u);
    CHECK_EQ(pixel(gb, 7, 7), 0xFFFF0000u);
    CHECK_EQ(pixel(gb, 8, 0), 0xFF00FF00u);
    CHECK_EQ(pixel(gb, 15, 0), 0xFF00FF00u);
    CHECK_EQ(pixel(gb, 16, 0), 0xFFFF0000u);
    CHECK_EQ(pixel(gb, 159, 143), 0xFFFF0000u);

    // Double speed switch via KEY1 + STOP
    gb.write(0xFF4C, 0x01);
    CHECK_EQ(int(gb.read(0xFF4C) & 0x01), 0x01);
    gb.cpu_stop();
    CHECK(gb.double_speed());
    CHECK_EQ(int(gb.read(0xFF4C) & 0x81), 0x80);  // speed bit set, prepare cleared
    const int double_cycles = gb.run_frame();
    CHECK(double_cycles > 130000);
    CHECK(double_cycles < 150000);
    // A second STOP without preparing does nothing
    gb.cpu_stop();
    CHECK(gb.double_speed());
    // Switch back
    gb.write(0xFF4C, 0x01);
    gb.cpu_stop();
    CHECK(!gb.double_speed());
    CHECK_EQ(int(gb.read(0xFF4C) & 0x81), 0x00);
    const int normal_cycles = gb.run_frame();
    CHECK(normal_cycles > 60000 && normal_cycles <= 70224 + 40);

    // DMA: GDMA copies source bytes into VRAM (bank selected by VBK)
    gb.ppu().write_reg(0x40, 0x00);  // LCD off
    for (int i = 0; i < 16; ++i) gb.write(uint16_t(0xC000 + i), uint8_t(0xA0 + i));
    gb.write(0xFF51, 0xC0);  // source high
    gb.write(0xFF52, 0x00);  // source low
    gb.write(0xFF53, 0x98);  // dest high (0x9800)
    gb.write(0xFF54, 0x00);  // dest low
    gb.write(0xFF4D, 0x00);  // VBK = 0
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);
    gb.write(0xFF55, 0x00);  // GDMA, 1 block of 16 bytes
    CHECK_EQ(int(gb.read(0xFF55)), 0xFF);  // completed
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x1800)), 0xA0);
    CHECK_EQ(int(gb.ppu().read_vram_bank(0, 0x180F)), 0xAF);

    // GDMA to VRAM bank 1
    gb.write(0xFF4D, 0x01);
    gb.write(0xFF51, 0xC0);
    gb.write(0xFF52, 0x00);
    gb.write(0xFF53, 0x98);
    gb.write(0xFF54, 0x10);
    gb.write(0xFF55, 0x00);
    CHECK_EQ(int(gb.ppu().read_vram_bank(1, 0x1810)), 0xA0);
  }

// ---------------------------------------------------------------------------
// Test ROMs: MBC1 / MBC3 / MBC5 banking
// ---------------------------------------------------------------------------

GB_TEST(system_mbc1_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc1_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc1_test.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::MBC1);
    CHECK(gb.header().has_battery);
    CHECK(gb.cartridge().has_ram());
    CHECK_EQ(gb.cartridge().ram().size(), size_t(8192));
    CHECK_EQ(gb.cartridge().rom_banks(), size_t(4));

    run_until_serial(gb, 6);
    CHECK_EQ(serial_string(gb), std::string("MBC1OK"));
    CHECK_EQ(int(gb.cartridge().ram()[0]), 0x5A);

    // Save RAM helpers
    const std::vector<uint8_t> ram = gb.save_ram();
    CHECK_EQ(ram.size(), size_t(8192));
    CHECK_EQ(int(ram[0]), 0x5A);
    std::vector<uint8_t> modified = ram;
    modified[0] = 0x77;
    CHECK(gb.load_save_ram(modified));
    CHECK_EQ(int(gb.cartridge().ram()[0]), 0x77);
    CHECK(!gb.load_save_ram(std::vector<uint8_t>(10, 0)));
}

GB_TEST(system_mbc3_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc3_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc3_test.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::MBC3);
    CHECK(!gb.header().has_rtc);
    CHECK(gb.header().has_battery);
    CHECK_EQ(gb.cartridge().rom_banks(), size_t(8));
    CHECK_EQ(gb.cartridge().ram().size(), size_t(32768));

    run_until_serial(gb, 6);
    CHECK_EQ(serial_string(gb), std::string("MBC3OK"));
    CHECK_EQ(int(gb.cartridge().ram()[0x2000]), 0x11);
    CHECK_EQ(int(gb.cartridge().ram()[0x4000]), 0x22);
}

GB_TEST(system_mbc5_rom) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/mbc5_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (mbc5_test.gb missing)");
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.mapper() == Mapper::MBC5);
    CHECK(gb.header().has_battery);
    CHECK_EQ(gb.cartridge().rom_banks(), size_t(32));
    CHECK_EQ(gb.cartridge().ram().size(), size_t(32768));

    run_until_serial(gb, 6);
    CHECK_EQ(serial_string(gb), std::string("MBC5OK"));
    CHECK_EQ(int(gb.cartridge().ram()[2 * 0x2000]), 0x77);
    CHECK_EQ(int(gb.cartridge().ram()[3 * 0x2000]), 0x88);
}

// ---------------------------------------------------------------------------
// Save-states
// ---------------------------------------------------------------------------

GB_TEST(system_save_state_roundtrip) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    CHECK(gb.load_rom(rom, &error));
    for (int i = 0; i < 6; ++i) gb.run_frame();
    CHECK_EQ(serial_string(gb), std::string("GBOK"));

    const std::vector<uint8_t> state = gb.save_state();
    CHECK(state.size() > 100000);  // includes VRAM, framebuffer, WRAM

    std::vector<uint32_t> fb_before(gb.framebuffer(), gb.framebuffer() + 160 * 144);
    const uint16_t pc_before = gb.cpu().pc;
    const uint32_t px_before = pixel(gb, 8, 0);

    // Change the machine state: press A, run frames
    gb.set_buttons(buttons::kA);
    for (int i = 0; i < 4; ++i) gb.run_frame();
    CHECK(serial_contains(gb, 'A'));
    CHECK(pixel(gb, 8, 0) != px_before);

    // Restore
    CHECK_MSG(gb.load_state(state, &error), error);
    CHECK(gb.cpu().pc == pc_before);
    CHECK_EQ(pixel(gb, 8, 0), px_before);
    CHECK_EQ(std::memcmp(gb.framebuffer(), fb_before.data(), fb_before.size() * 4), 0);
    CHECK_EQ(gb.serial_log().size(), size_t(0));  // log is not part of the state

    // Saving again right after loading yields identical bytes
    CHECK(gb.save_state() == state);

    // Continue from the restored state with no buttons pressed
    gb.set_buttons(0);
    for (int i = 0; i < 3; ++i) gb.run_frame();
    CHECK_EQ(pixel(gb, 8, 0), px_before);

    // --- rejection cases; the live state must not change ---
    const std::vector<uint8_t> live = gb.save_state();

    // corrupted byte -> checksum mismatch
    std::vector<uint8_t> corrupt = state;
    corrupt[state.size() / 2] ^= 0x01;
    error.clear();
    CHECK(!gb.load_state(corrupt, &error));
    CHECK(error.find("checksum") != std::string::npos);
    CHECK(gb.save_state() == live);

    // truncated
    std::vector<uint8_t> truncated(state.begin(), state.begin() + 100);
    CHECK(!gb.load_state(truncated, &error));
    CHECK(gb.save_state() == live);

    // tiny buffer / bad magic
    CHECK(!gb.load_state(std::vector<uint8_t>{1, 2, 3}, &error));
    std::vector<uint8_t> bad_magic = state;
    bad_magic[0] ^= 0xFF;
    CHECK(!gb.load_state(bad_magic, &error));
    CHECK(gb.save_state() == live);

    // unsupported version
    std::vector<uint8_t> bad_version = state;
    bad_version[4] = 99;
    error.clear();
    CHECK(!gb.load_state(bad_version, &error));
    CHECK(error.find("version") != std::string::npos);
    CHECK(gb.save_state() == live);

    // state from another cartridge (different RAM size / mapper data)
    const std::vector<uint8_t> mbc1 = read_file(rom_dir() + "/mbc1_test.gb");
    GameBoy other;
    CHECK(other.load_rom(mbc1, &error));
    error.clear();
    CHECK(!other.load_state(state, &error));
    CHECK(error.find("cartridge") != std::string::npos);
    gb.clear_serial_log();
    gb.clear_audio_samples();
}

GB_TEST(system_save_state_ticks_and_interrupts) {
    // Hand-built tiny ROM: enable VBlank interrupt, halt loop, increment A in
    // the VBlank handler, and toggle a WRAM byte on timer interrupts.
    // 0x0150: DI; setup; EI; loop: HALT; JR loop
    // 0x0040 (VBlank): INC A; LD (0xC000),A; RETI
    std::vector<uint8_t> rom(32768, 0xFF);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    const uint8_t header[] = {0x50, 0x43, 0x54, 0x45, 0x53, 0x54, 0};  // "PCTEST"
    for (int i = 0; i < 6; ++i) rom[0x134 + i] = header[i];
    rom[0x147] = 0x00;
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    uint8_t sum = 0;
    for (int a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
    rom[0x14D] = sum;

    // VBlank handler at 0x0040: INC A (0x3C); LD (0xC000),A (0xEA 00 C0); RETI (0xD9)
    const uint8_t vblank[] = {0x3C, 0xEA, 0x00, 0xC0, 0xD9};
    for (size_t i = 0; i < sizeof(vblank); ++i) rom[0x40 + i] = vblank[i];
    // Main at 0x0150: DI; XOR A; LDH (0x0F),A? (clear IF); LD A,1; LDH (0xFFFF)? IE is memory 0xFFFF:
    // LD (0xFFFF),A cannot be done directly; use LDH? IE needs LD (a16),A:
    // DI(1) XOR A(1) LD (0xFFFF),A(3) INC A(1) LD (0xFFFF),A(3) EI(1) HALT(1) JR -3(2)
    const uint8_t main_code[] = {0xF3, 0xAF, 0xEA, 0xFF, 0xFF, 0x3C, 0xEA, 0xFF, 0xFF, 0xFB, 0x76, 0x18, 0xFD};
    for (size_t i = 0; i < sizeof(main_code); ++i) rom[0x150 + i] = main_code[i];

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    // Let it run: each VBlank increments A and stores it at 0xC000.
    for (int i = 0; i < 5; ++i) gb.run_frame();
    const uint8_t a_before = gb.cpu().a;
    const uint8_t wram_before = gb.read(0xC000);
    CHECK(a_before >= 3);
    CHECK_EQ(int(wram_before), int(a_before));

    const std::vector<uint8_t> state = gb.save_state();
    for (int i = 0; i < 4; ++i) gb.run_frame();
    const uint8_t a_after = gb.cpu().a;
    CHECK(a_after > a_before);

    CHECK(gb.load_state(state, &error));
    CHECK_EQ(int(gb.cpu().a), int(a_before));
    CHECK_EQ(int(gb.read(0xC000)), int(wram_before));

    // Replaying from the restored state gives the same values as a fresh run
    gb.load_state(state, &error);
    GameBoy reference;
    CHECK(reference.load_rom(rom, &error));
    for (int i = 0; i < 5; ++i) reference.run_frame();
    for (int i = 0; i < 4; ++i) {
        gb.run_frame();
        reference.run_frame();
        CHECK_EQ(int(gb.cpu().a), int(reference.cpu().a));
    }
}

// ---------------------------------------------------------------------------
// Adapter C API
// ---------------------------------------------------------------------------

namespace {
struct AdapterCapture {
    int frames = 0;
    int width = 0;
    int height = 0;
    size_t audio_frames = 0;
    int audio_calls = 0;
    uint32_t first_pixel = 0;
};

void adapter_on_frame(void* user, const uint32_t* pixels, int w, int h, const int16_t* audio, size_t frames) {
    auto* c = static_cast<AdapterCapture*>(user);
    ++c->frames;
    c->width = w;
    c->height = h;
    c->audio_frames = frames;
    c->first_pixel = pixels[0];
    if (audio == nullptr && frames != 0) c->audio_calls = -1;
}

void adapter_on_audio(void* user, const int16_t* samples, size_t frames) {
    auto* c = static_cast<AdapterCapture*>(user);
    ++c->audio_calls;
    if (samples == nullptr && frames != 0) c->audio_calls = -1;
}
}  // namespace

GB_TEST(system_adapter_c_api) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    GbCore* core = gb_create();
    CHECK(core != nullptr);
    CHECK_EQ(gb_is_loaded(core), 0);
    CHECK_EQ(gb_is_cgb(core), 0);

    CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
    CHECK_EQ(gb_is_loaded(core), 1);
    CHECK_EQ(gb_is_cgb(core), 0);

    // Bus read/write
    CHECK_EQ(int(gb_bus_read(core, 0x0101)), 0xC3);  // JP opcode at the entry point
    gb_bus_write(core, 0xC123, 0x5A);
    CHECK_EQ(int(gb_bus_read(core, 0xC123)), 0x5A);

    AdapterCapture capture;
    GbHostCallbacks callbacks{&capture, adapter_on_frame, adapter_on_audio};
    gb_set_callbacks(core, callbacks);

    // First frame runs with the LCD off (the ROM sets up VRAM first).
    const int cycles = gb_run_frame(core);
    CHECK(cycles >= 70224);
    CHECK_EQ(capture.frames, 1);
    CHECK_EQ(capture.width, 160);
    CHECK_EQ(capture.height, 144);
    CHECK(capture.audio_frames > 700);
    CHECK_EQ(capture.audio_calls, 1);

    // Later frames draw; check the first pixel (top-left BG tile -> color 2)
    for (int i = 0; i < 5; ++i) gb_run_frame(core);
    CHECK_EQ(capture.first_pixel, 0xFF306230u);

    // Save-state through the C API
    const size_t state_size = gb_save_state(core, nullptr, 0);
    CHECK(state_size > 100000);
    std::vector<uint8_t> state(state_size);
    CHECK_EQ(gb_save_state(core, state.data(), state.size()), state_size);
    // Too small a buffer: size is still returned, nothing is written
    std::vector<uint8_t> tiny(10, 0xEE);
    CHECK_EQ(gb_save_state(core, tiny.data(), tiny.size()), state_size);
    CHECK_EQ(int(tiny[0]), 0xEE);

    // Change state, then restore
    gb_set_buttons(core, buttons::kA);
    for (int i = 0; i < 3; ++i) gb_run_frame(core);
    CHECK_EQ(int(gb_bus_read(core, 0xFFFF)), 0x00);
    CHECK_EQ(gb_load_state(core, state.data(), state.size()), 1);
    gb_set_buttons(core, 0);
    for (int i = 0; i < 2; ++i) gb_run_frame(core);
    CHECK_EQ(capture.first_pixel, 0xFF306230u);  // BGP still 0xE4 (not inverted)

    // Step API
    const uint16_t pc_before = static_cast<uint16_t>((gb_bus_read(core, 0xFF00) & 0) + 0);  // unused
    (void)pc_before;
    CHECK(gb_step_instruction(core) >= 4);
    CHECK(gb_run_frame(core) > 0);

    // Battery RAM API (no RAM on this ROM)
    CHECK_EQ(gb_get_save_ram_size(core), size_t(0));
    CHECK_EQ(gb_read_save_ram(core, nullptr, 0), size_t(0));
    CHECK_EQ(gb_write_save_ram(core, nullptr, 0), 1);  // 0 bytes match 0 bytes of RAM
    CHECK_EQ(gb_write_save_ram(core, nullptr, 4), 0);  // null pointer with data is rejected

    // Error handling
    const uint8_t bad_rom[8] = {0, 0, 0, 0, 0, 0, 0, 0};
    CHECK_EQ(gb_load_rom(core, bad_rom, sizeof(bad_rom)), 0);
    CHECK(std::strlen(gb_last_error(core)) > 0);
    CHECK_EQ(gb_load_rom(core, nullptr, 5), 0);
    CHECK_EQ(gb_load_state(core, state.data(), 4), 0);

    gb_destroy(core);
}

GB_TEST(system_rom_file_loading_and_reset) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    GameBoy gb;
    std::string error;
    // Invalid ROMs are rejected with an error message
    CHECK(!gb.load_rom(std::vector<uint8_t>(10, 0), &error));
    CHECK(!error.empty());
    CHECK(!gb.loaded());

    // Unsupported MBC2
    std::vector<uint8_t> mbc2(32768, 0xFF);
    mbc2[0x147] = 0x05;
    mbc2[0x148] = 0x00;
    mbc2[0x149] = 0x00;
    error.clear();
    CHECK(!gb.load_rom(mbc2, &error));
    CHECK(error.find("unsupported") != std::string::npos);

    CHECK(gb.load_rom(rom, &error));
    gb.write(0xC000, 0x42);
    gb.write(0xFF80, 0x99);
    gb.set_buttons(buttons::kStart);
    gb.run_frame();
    gb.reset();
    CHECK_EQ(int(gb.read(0xC000)), 0x00);
    CHECK_EQ(int(gb.read(0xFF80)), 0x00);
    CHECK_EQ(int(gb.joypad().buttons()), 0);
    CHECK_EQ(int(gb.cpu().pc), 0x0100);
    CHECK_EQ(int(gb.read(0xFF0F)), 0xE1);

    // Fresh machine: load a ROM without calling load_rom on a cart -> reset is safe
    GameBoy empty;
    empty.reset();
    CHECK(!empty.loaded());
    CHECK_EQ(int(empty.read(0x0100)), 0xFF);
}

GB_TEST(system_wram_banking_and_echo_ram) {
    // Build a CGB-flagged ROM so SVBK and the extra WRAM banks exist.
    std::vector<uint8_t> rom(32768, 0xFF);
    rom[0x143] = 0x80;
    rom[0x147] = 0x00;
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    GameBoy gb;
    std::string error;
    CHECK(gb.load_rom(rom, &error));
    CHECK(gb.is_cgb());

    // WRAM bank 0 at 0xC000 is fixed
    gb.write(0xC000, 0x11);
    // 0xD000 uses SVBK, default bank 1
    CHECK_EQ(int(gb.read(0xFF70)), 0xF9);
    gb.write(0xD000, 0x21);
    gb.write(0xFF70, 0x02);
    CHECK_EQ(int(gb.read(0xFF70)), 0xFA);
    gb.write(0xD000, 0x22);
    gb.write(0xFF70, 0x00);  // 0 maps to bank 1
    CHECK_EQ(int(gb.read(0xFF70)), 0xF9);
    CHECK_EQ(int(gb.read(0xD000)), 0x21);
    gb.write(0xFF70, 0x02);
    CHECK_EQ(int(gb.read(0xD000)), 0x22);
    CHECK_EQ(int(gb.read(0xC000)), 0x11);  // bank 0 untouched
    // Echo RAM mirrors 0xC000-0xDDFF
    CHECK_EQ(int(gb.read(0xE000)), 0x11);
    CHECK_EQ(int(gb.read(0xF000)), 0x22);
    gb.write(0xE001, 0x33);
    CHECK_EQ(int(gb.read(0xC001)), 0x33);

    // DMG: SVBK does not exist
    std::vector<uint8_t> dmg = rom;
    dmg[0x143] = 0x00;
    CHECK(gb.load_rom(dmg, &error));
    CHECK(!gb.is_cgb());
    CHECK_EQ(int(gb.read(0xFF70)), 0xFF);
    gb.write(0xD000, 0x44);
    gb.write(0xFF70, 0x02);  // ignored
    CHECK_EQ(int(gb.read(0xD000)), 0x44);

    // HRAM and IE
    gb.write(0xFF80, 0x12);
    gb.write(0xFFFE, 0x34);
    CHECK_EQ(int(gb.read(0xFF80)), 0x12);
    CHECK_EQ(int(gb.read(0xFFFE)), 0x34);
    gb.write(0xFFFF, 0x1F);
    CHECK_EQ(int(gb.read(0xFFFF)), 0x1F);
    CHECK_EQ(int(gb.pending_interrupts()), 0x01);  // IE & IF (VBlank flag from boot)
    gb.acknowledge_interrupt(kIrqVBlank);
    CHECK_EQ(int(gb.pending_interrupts()), 0x00);
}

GB_TEST(system_oam_dma) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK(gb.load_rom(rom, &error));
    // Prepare source data in WRAM at 0xC200..0xC29F (160 bytes)
    for (int i = 0; i < 160; ++i) gb.write(uint16_t(0xC200 + i), uint8_t(i));
    // Turn the LCD off so OAM reads are not blocked
    gb.ppu().write_reg(0x40, 0x00);
    gb.write(0xFF46, 0xC2);  // start DMA
    CHECK_EQ(int(gb.read(0xFF46)), 0xC2);
    // DMA takes 1 delay cycle + 160 M-cycles (one byte per M-cycle)
    for (int i = 0; i < 161; ++i) gb.tick();
    CHECK_EQ(int(gb.ppu().read_oam(0x0000)), 0x00);
    CHECK_EQ(int(gb.ppu().read_oam(0x0001)), 0x01);
    CHECK_EQ(int(gb.ppu().read_oam(0x009F)), 0x9F);
}
