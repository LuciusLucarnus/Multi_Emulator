// Round 43: MBC3 RTC, delta rewind with hard cap, OAM DMA start/restart,
// HALT bug, serial bit boundaries and GB27 v9 layout.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <initializer_list>
#include <string>
#include <vector>

#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/serial.hpp"
#include "test_bus.hpp"
#include "test_framework.hpp"

using namespace polycore::gb;

namespace {

uint32_t fnv1a32(const uint8_t* data, size_t n) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < n; ++i) {
        h ^= data[i];
        h *= 16777619u;
    }
    return h;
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

void reseal(std::vector<uint8_t>& blob) {
    if (blob.size() < 4) return;
    const uint32_t sum = fnv1a32(blob.data(), blob.size() - 4);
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

// Strips the round-45 tick_count_ field and the round-43 OAM DMA restart flag
// byte, and rewrites a GB27 v10/v9 state as the legacy v8 layout (14316-byte
// payload, version 8, new checksum).
std::vector<uint8_t> to_gb27_v8(const std::vector<uint8_t>& blob) {
    size_t start = 0;
    uint32_t len = 0, ver = 0;
    if (!find_gb27(blob, start, len, ver) || (ver != 12 && ver != 11 && ver != 10 && ver != 9)) return {};
    uint32_t drop = ver == 12 ? 12823u : (ver == 11 ? 12818u : (ver == 10 ? 9u : 1u));
    if (len < drop) return {};
    const uint32_t new_len = len - drop;
    const size_t payload = start + 12;
    std::vector<uint8_t> out = blob;
    out.erase(out.begin() + std::ptrdiff_t(payload + new_len),
              out.begin() + std::ptrdiff_t(payload + len));
    out[start + 4] = 8;
    for (int i = 5; i < 8; ++i) out[start + size_t(i)] = 0;
    for (int i = 8; i < 12; ++i) {
        out[start + size_t(i)] = uint8_t((new_len >> ((i - 8) * 8)) & 0xFF);
    }
    reseal(out);
    return out;
}

std::vector<uint8_t> make_rom(uint8_t cart_type, uint8_t rom_code,
                              uint8_t ram_code, const char* title) {
    const size_t size = size_t(32768) << rom_code;
    std::vector<uint8_t> rom(size, 0x00);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    for (int i = 0; i < 16; ++i) rom[0x134 + i] = 0;
    for (size_t i = 0; i < 15 && title[i] != '\0'; ++i) {
        rom[0x134 + i] = uint8_t(title[i]);
    }
    rom[0x143] = 0x00;  // DMG
    rom[0x147] = cart_type;
    rom[0x148] = rom_code;
    rom[0x149] = ram_code;
    uint8_t sum = 0;
    for (size_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
    rom[0x14D] = sum;
    return rom;
}

std::vector<uint8_t> make_mbc3_rtc_rom() {
    return make_rom(0x10, 0x01, 0x02, "R43 MBC3 RTC");  // 64 KiB, 8 KiB RAM
}

void setup_apu(GameBoy& gb) {
    gb.write(0xFF26, 0x00);
    gb.write(0xFF26, 0x80);
    gb.write(0xFF24, 0x77);
    gb.write(0xFF25, 0xFF);
    gb.write(0xFF10, 0x00);
    gb.write(0xFF11, 0x80);
    gb.write(0xFF12, 0xF0);
}

void rtc_select(GameBoy& gb, uint8_t reg) { gb.write(0x4000, reg); }
void rtc_latch(GameBoy& gb) {
    gb.write(0x6000, 0x00);
    gb.write(0x6000, 0x01);
}
uint8_t rtc_read(GameBoy& gb, uint8_t reg) {
    rtc_select(gb, reg);
    return gb.read(0xA000);
}
void rtc_write(GameBoy& gb, uint8_t reg, uint8_t value) {
    rtc_select(gb, reg);
    gb.write(0xA000, value);
}

void set_cpu(GameBoy& gb, uint16_t pc, uint16_t sp, bool ime) {
    CPU& c = gb.cpu();
    c.pc = pc;
    c.sp = sp;
    c.a = 0;
    c.f = 0;
    c.b = 0;
    c.c = 0;
    c.d = 0;
    c.e = 0;
    c.h = 0;
    c.l = 0;
    c.ime = ime;
    c.ei_pending = false;
    c.halted = false;
    c.halt_bug = false;
    c.stop_halt = false;
    c.stop_wait = 0;
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. MBC3 RTC: registers, latch semantics, halt/resume, invalid values, 512-day
//    overflow, injected host clock and free-running time.
// ---------------------------------------------------------------------------
GB_TEST(round43_mbc3_rtc_registers_latch_halt_and_invalid_values) {
    const std::vector<uint8_t> rom = make_mbc3_rtc_rom();
    std::string error;
    uint32_t now = 1700000000u;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.cartridge().has_rtc());
    gb.cartridge().rtc().set_time_source([&now]() { return now; });
    gb.cartridge().rtc().reset();

    gb.write(0x0000, 0x0A);  // enable RAM/RTC
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x08)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x09)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x0A)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x0B)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0);

    // The clock follows the injected host source, but reads only see a new
    // latch snapshot after a 0x6000 bit-0 0->1 edge.
    now += 3661;  // 1 h 1 min 1 s
    CHECK_EQ(int(rtc_read(gb, 0x08)), 0);
    CHECK_EQ(int(gb.cartridge().rtc().live_seconds()), 3661);
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x08)), 1);
    CHECK_EQ(int(rtc_read(gb, 0x09)), 1);
    CHECK_EQ(int(rtc_read(gb, 0x0A)), 1);
    CHECK_EQ(int(rtc_read(gb, 0x0B)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0);

    // Only bit 0 0->1 latches; high bits are ignored, repeated 1 does nothing.
    now += 7;
    gb.write(0x6000, 0x01);
    CHECK_EQ(int(rtc_read(gb, 0x08)), 1);
    gb.write(0x6000, 0x02);  // bit 0 = 0
    now += 3;
    gb.write(0x6000, 0x43);  // bit 0 0 -> 1 (bit 6 ignored)
    CHECK_EQ(int(rtc_read(gb, 0x08)), 11);

    // Writes change the live clock only; the latched shadow stays old until a
    // new latch edge (Pan Docs / MAME / ares / BizHawk).
    rtc_write(gb, 0x0C, 0x40);  // halt, day bit 8 = 0
    CHECK(gb.cartridge().rtc().halted());
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0);  // shadow unchanged
    rtc_write(gb, 0x08, 30);
    rtc_write(gb, 0x09, 2);
    rtc_write(gb, 0x0A, 3);
    rtc_write(gb, 0x0B, 0xFF);
    rtc_write(gb, 0x0C, 0x41);  // day 511, halted, carry clear
    CHECK(gb.cartridge().rtc().halted());
    CHECK_EQ(int(rtc_read(gb, 0x08)), 11);
    CHECK_EQ(int(rtc_read(gb, 0x09)), 1);
    CHECK_EQ(int(rtc_read(gb, 0x0A)), 1);
    CHECK_EQ(int(rtc_read(gb, 0x0B)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0);
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x08)), 30);
    CHECK_EQ(int(rtc_read(gb, 0x09)), 2);
    CHECK_EQ(int(rtc_read(gb, 0x0A)), 3);
    CHECK_EQ(int(rtc_read(gb, 0x0B)), 0xFF);
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0x41);
    const uint32_t halted_seconds = gb.cartridge().rtc().live_seconds();
    CHECK_EQ(int(halted_seconds), int(((511u * 24u + 3u) * 60u + 2u) * 60u + 30u));

    // Halted: host time does not advance the clock; latching stays frozen.
    now += 5000;
    CHECK_EQ(int(gb.cartridge().rtc().live_seconds()), int(halted_seconds));
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x08)), 30);
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0x41);

    // Resume: time continues from the write time, not from the halted span.
    rtc_write(gb, 0x0C, 0x01);  // unhalt, keep day bit 8, carry clear
    CHECK(!gb.cartridge().rtc().halted());
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0x41);  // shadow still old until latch
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0x01);
    now += 1;
    CHECK_EQ(int(rtc_read(gb, 0x08)), 30);  // not latched yet
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x08)), 31);

    // Day 511 23:59:59 + 1 s wraps to day 0 and sets the carry bit.
    rtc_write(gb, 0x0C, 0x40);
    rtc_write(gb, 0x08, 59);
    rtc_write(gb, 0x09, 59);
    rtc_write(gb, 0x0A, 23);
    rtc_write(gb, 0x0B, 0xFF);
    rtc_write(gb, 0x0C, 0x01);  // day 511, unhalted, carry cleared
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x08)), 59);
    CHECK_EQ(int(rtc_read(gb, 0x09)), 59);
    CHECK_EQ(int(rtc_read(gb, 0x0A)), 23);
    CHECK_EQ(int(rtc_read(gb, 0x0B)), 0xFF);
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0x01);
    now += 1;
    CHECK_EQ(int(rtc_read(gb, 0x08)), 59);  // latched values still old
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x08)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x09)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x0A)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x0B)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0x80);
    CHECK(gb.cartridge().rtc().carry());
    CHECK_EQ(int(gb.cartridge().rtc().live_seconds()), 0);

    // Clearing carry by writing DH keeps it clear; shadow updates on latch.
    rtc_write(gb, 0x0C, 0x00);
    CHECK(!gb.cartridge().rtc().carry());
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0x80);
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0x00);

    // Invalid/out-of-range register values: unused bits are masked and the
    // live time is normalised into valid units on each write (model choice;
    // Pan Docs only defines the valid ranges and says out-of-range values
    // give unexpected results).
    auto reset_halt = [&]() {
        gb.cartridge().rtc().reset();
        rtc_write(gb, 0x0C, 0x40);  // halt so host time does not run during setup
        rtc_latch(gb);
    };
    reset_halt();
    rtc_write(gb, 0x08, 0xFF);  // masks to 0x3F = 63 s -> 1 min 3 s
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x08)), 3);
    CHECK_EQ(int(rtc_read(gb, 0x09)), 1);
    CHECK_EQ(int(rtc_read(gb, 0x0A)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0x40);
    CHECK_EQ(int(gb.cartridge().rtc().live_seconds()), 63);
    reset_halt();
    rtc_write(gb, 0x09, 0xFF);  // masks to 0x3F = 63 min -> 1 h 3 min
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x08)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x09)), 3);
    CHECK_EQ(int(rtc_read(gb, 0x0A)), 1);
    CHECK_EQ(int(gb.cartridge().rtc().live_seconds()), 63 * 60);
    reset_halt();
    rtc_write(gb, 0x0A, 0xFF);  // masks to 0x1F = 31 h -> 1 day 7 h
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x08)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x09)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x0A)), 7);
    CHECK_EQ(int(rtc_read(gb, 0x0B)), 1);
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0x40);
    CHECK_EQ(int(gb.cartridge().rtc().live_seconds()), 31 * 3600);
    reset_halt();
    rtc_write(gb, 0x0B, 0xFF);
    rtc_write(gb, 0x0C, 0xFF);  // only day bit8, halt and carry are stored
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x0B)), 0xFF);
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0xC1);  // day 511 + halt + carry
    CHECK(gb.cartridge().rtc().halted());
    CHECK(gb.cartridge().rtc().carry());

    // Invalid RTC register selects return 0xFF; RAM/RTC disable hides them.
    rtc_select(gb, 0x0D);
    CHECK_EQ(int(gb.read(0xA000)), 0xFF);
    rtc_select(gb, 0x3F);
    CHECK_EQ(int(gb.read(0xA000)), 0xFF);
    gb.write(0x0000, 0x00);
    CHECK_EQ(int(gb.read(0xA000)), 0xFF);
    gb.write(0xA000, 0x12);  // ignored while disabled
    gb.write(0x0000, 0x0A);
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x08)), 0);
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0xC1);

    // Injecting a new time source keeps the elapsed time from the old source
    // and then follows the new source.
    rtc_write(gb, 0x0C, 0x00);  // clear halt/carry/day bit8; live stays 0
    gb.cartridge().rtc().reset();
    uint32_t second_now = 5000;
    now += 10;
    rtc_write(gb, 0x08, 7);
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x08)), 7);
    now += 4;
    gb.cartridge().rtc().set_time_source([&second_now]() { return second_now; });
    CHECK_EQ(int(gb.cartridge().rtc().live_seconds()), 7 + 4);
    second_now += 5;
    CHECK_EQ(int(gb.cartridge().rtc().live_seconds()), 7 + 4 + 5);
}

// ---------------------------------------------------------------------------
// 2. RTC in the battery save: RTC1 trailer, RAM+clock restore, host catch-up,
//    halted clock, day-512 wrap and trailer validation.
// ---------------------------------------------------------------------------
GB_TEST(round43_mbc3_rtc_battery_save_and_host_catchup) {
    const std::vector<uint8_t> rom = make_mbc3_rtc_rom();
    std::string error;
    uint32_t now = 1700000000u;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.cartridge().rtc().set_time_source([&now]() { return now; });
    gb.cartridge().rtc().reset();
    gb.write(0x0000, 0x0A);

    // Write RAM through the bus, then set 511 days 23:59:58 running.
    rtc_write(gb, 0x00, 0x00);  // RAM bank 0
    gb.write(0xA123, 0x5A);
    gb.write(0xA000, 0x42);
    rtc_write(gb, 0x0C, 0x40);  // halt while configuring
    rtc_write(gb, 0x08, 58);
    rtc_write(gb, 0x09, 59);
    rtc_write(gb, 0x0A, 23);
    rtc_write(gb, 0x0B, 0xFF);
    rtc_write(gb, 0x0C, 0x01);  // day 511, running, carry clear
    rtc_latch(gb);
    CHECK_EQ(int(rtc_read(gb, 0x08)), 58);
    CHECK_EQ(int(rtc_read(gb, 0x0B)), 0xFF);
    CHECK_EQ(int(rtc_read(gb, 0x0C)), 0x01);
    const uint32_t saved_seconds =
        ((511u * 24u + 23u) * 60u + 59u) * 60u + 58u;
    CHECK_EQ(int(gb.cartridge().rtc().live_seconds()), int(saved_seconds));

    const std::vector<uint8_t> sav = gb.save_ram();
    CHECK_EQ(sav.size(), size_t(8192 + 16));
    CHECK_EQ(int(sav[0x000]), 0x42);
    CHECK_EQ(int(sav[0x123]), 0x5A);
    CHECK(std::memcmp(sav.data() + 8192, "RTC1", 4) == 0);
    CHECK_EQ(int(sav[8192 + 4]), 1);       // trailer version
    CHECK_EQ(int(sav[8192 + 5]), 0);       // running, carry clear, not halted
    uint32_t trailer_seconds = 0, trailer_host = 0;
    std::memcpy(&trailer_seconds, sav.data() + 8192 + 6, 4);
    std::memcpy(&trailer_host, sav.data() + 8192 + 10, 4);
    CHECK_EQ(int(trailer_seconds), int(saved_seconds));
    CHECK_EQ(int(trailer_host), int(now));

    // Load 10 s later: RAM and clock restore, elapsed host time is added and
    // the 512-day wrap sets carry (day 511 23:59:58 + 10 s -> day 0 00:00:08).
    uint32_t load_now = now + 10;
    GameBoy restored;
    CHECK_MSG(restored.load_rom(rom, &error), error);
    restored.cartridge().rtc().set_time_source([&load_now]() { return load_now; });
    restored.cartridge().rtc().reset();
    CHECK(restored.load_save_ram(sav));
    CHECK_EQ(int(restored.cartridge().ram()[0]), 0x42);
    CHECK_EQ(int(restored.cartridge().ram()[0x123]), 0x5A);
    CHECK_EQ(int(restored.cartridge().rtc().live_seconds()), 8);
    CHECK(restored.cartridge().rtc().carry());
    restored.write(0x0000, 0x0A);
    rtc_latch(restored);
    CHECK_EQ(int(rtc_read(restored, 0x08)), 8);
    CHECK_EQ(int(rtc_read(restored, 0x09)), 0);
    CHECK_EQ(int(rtc_read(restored, 0x0A)), 0);
    CHECK_EQ(int(rtc_read(restored, 0x0B)), 0);
    CHECK_EQ(int(rtc_read(restored, 0x0C)), 0x80);

    // A halted clock keeps its halt bit and ignores host time between save
    // and load.
    GameBoy halt_gb;
    CHECK_MSG(halt_gb.load_rom(rom, &error), error);
    uint32_t halt_now = 2000000000u;
    halt_gb.cartridge().rtc().set_time_source([&halt_now]() { return halt_now; });
    halt_gb.cartridge().rtc().reset();
    halt_gb.write(0x0000, 0x0A);
    rtc_write(halt_gb, 0x0C, 0x40);
    rtc_write(halt_gb, 0x08, 45);
    rtc_write(halt_gb, 0x09, 6);
    rtc_write(halt_gb, 0x0A, 7);
    rtc_write(halt_gb, 0x0B, 0x02);
    rtc_write(halt_gb, 0x0C, 0x41);  // day 258, halted, carry clear
    rtc_latch(halt_gb);
    const std::vector<uint8_t> halt_sav = halt_gb.save_ram();
    CHECK_EQ(int(halt_sav[8192 + 5]), 1);  // halted flag
    uint32_t load_halt_now = halt_now + 7200;
    GameBoy halt_restored;
    CHECK_MSG(halt_restored.load_rom(rom, &error), error);
    halt_restored.cartridge().rtc().set_time_source(
        [&load_halt_now]() { return load_halt_now; });
    halt_restored.cartridge().rtc().reset();
    CHECK(halt_restored.load_save_ram(halt_sav));
    CHECK(halt_restored.cartridge().rtc().halted());
    CHECK_EQ(int(halt_restored.cartridge().rtc().live_seconds()),
             int(((258u * 24u + 7u) * 60u + 6u) * 60u + 45u));
    halt_restored.write(0x0000, 0x0A);
    rtc_latch(halt_restored);
    CHECK_EQ(int(rtc_read(halt_restored, 0x08)), 45);
    CHECK_EQ(int(rtc_read(halt_restored, 0x0B)), 0x02);
    CHECK_EQ(int(rtc_read(halt_restored, 0x0C)), 0x41);

    // Invalid saves are rejected: wrong size, wrong magic, wrong version.
    std::vector<uint8_t> bad = sav;
    bad.resize(8192);
    CHECK(!restored.load_save_ram(bad));
    bad = sav;
    bad[8192] = 'X';
    CHECK(!restored.load_save_ram(bad));
    bad = sav;
    bad[8192 + 4] = 2;
    CHECK(!restored.load_save_ram(bad));
    CHECK_EQ(int(restored.cartridge().ram()[0x123]), 0x5A);
    CHECK_EQ(int(restored.cartridge().rtc().live_seconds()), 8);
}

// ---------------------------------------------------------------------------
// 3. Delta rewind: measured 1800-frame ring and hard-cap eviction under large
//    per-frame changes.
// ---------------------------------------------------------------------------
GB_TEST(round43_rewind_delta_1800_measured_and_cap) {
    CHECK_EQ(GameBoy::kRewindPageSize, size_t(256));
    CHECK_EQ(GameBoy::kRewindKeyframeInterval, 64);
    CHECK_EQ(GameBoy::kRewindMaxMemoryBytes, size_t(192) * 1024 * 1024);
    const std::vector<uint8_t> rom = make_rom(0x00, 0x00, 0x00, "R43 REWIND");
    std::string error;

    // Normal 1800-frame ring (same write pattern as round 42): all 1801
    // entries fit, stored as deltas.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        CHECK_EQ(gb.set_rewind_length(1800), 1800);
        const uint64_t seed_hash = gb.rewind_hash();
        uint64_t newest_frame = 0, newest_pcm = 0;
        for (int i = 0; i < 1800; ++i) {
            gb.write(uint16_t(0x8000 + (i & 15)), uint8_t(i * 7 + (i >> 8)));
            gb.write(0xFF13, uint8_t(i));
            gb.write(0xFF14, uint8_t(0x86 + ((i >> 8) & 1)));
            gb.clear_audio_samples();
            gb.run_frame();
            CHECK(gb.rewind_memory_bytes() <= GameBoy::kRewindMaxMemoryBytes);
            newest_frame = gb.frame_hash();
            newest_pcm = gb.pcm_hash();
        }
        const size_t normal_bytes = gb.rewind_memory_bytes();
        CHECK_EQ(gb.rewind_frames(), 1801);
        CHECK_EQ(gb.rewind_position(), 1800);
        CHECK_EQ(gb.rewind_back_frames(), 1800);
        CHECK(normal_bytes < GameBoy::kRewindMaxMemoryBytes);
        CHECK(normal_bytes < size_t(785695255));  // old full-snapshot worst case
        // Measured on this code (round 46 LZ block format v2): pin the normal
        // compressed delta ring (see README/HANDOFF).
        CHECK(normal_bytes > size_t(1600000));
        CHECK(normal_bytes < size_t(1800000));
        const uint64_t newest_state = gb.rewind_hash();
        CHECK_EQ(newest_state, fnv1a64(gb.save_state().data(), gb.save_state().size()));
        CHECK_EQ(gb.rewind_back(1800), 1800);
        CHECK_EQ(gb.rewind_position(), 0);
        CHECK_EQ(gb.rewind_hash(), seed_hash);
        CHECK_EQ(gb.rewind_forward(1800), 1800);
        CHECK_EQ(gb.rewind_position(), 1800);
        CHECK_EQ(gb.rewind_hash(), newest_state);
        CHECK_EQ(gb.frame_hash(), newest_frame);
        CHECK_EQ(gb.pcm_hash(), newest_pcm);
        CHECK_EQ(gb.rewind_forward(1), 0);
    }

    // Adversarial growth: 128 KiB cartridge RAM changes in full every frame
    // plus a palette change that alters the whole framebuffer (~220 KiB of
    // changed pages per frame). The ring must evict the oldest entries and
    // never exceed the hard 192 MiB cap.
    {
        const std::vector<uint8_t> ram_rom =
            make_rom(0x1B, 0x00, 0x04, "R43 REWIND RAM");  // MBC5, 128 KiB RAM
        GameBoy gb;
        CHECK_MSG(gb.load_rom(ram_rom, &error), error);
        CHECK_EQ(gb.cartridge().ram().size(), size_t(131072));
        CHECK_EQ(gb.set_rewind_length(1800), 1800);
        std::vector<uint64_t> hashes(1801, 0);
        hashes[0] = gb.rewind_hash();
        for (int i = 0; i < 1800; ++i) {
            std::vector<uint8_t>& ram = gb.cartridge().ram();
            // Incompressible PRNG fill: every frame rewrites all 128 KiB with
            // new high-entropy bytes, so LZ cannot shrink the delta.
            uint32_t x = uint32_t(i) * 0x9E3779B9u + 0x1234567u;
            for (size_t j = 0; j < ram.size(); ++j) {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                ram[j] = uint8_t(x >> 24);
            }
            // Non-uniform palette whose shade-0 colour changes each frame, so
            // the rendered framebuffer differs in every byte.
            const uint8_t bgp = (i & 1) ? 0xE4 : 0x1B;
            gb.write(0xFF47, bgp);
            gb.clear_audio_samples();
            gb.run_frame();
            hashes[size_t(i + 1)] = gb.rewind_hash();
            CHECK(gb.rewind_memory_bytes() <= GameBoy::kRewindMaxMemoryBytes);
        }
        const size_t cap_bytes = gb.rewind_memory_bytes();
        const int kept = gb.rewind_frames();
        CHECK(kept < 1801);  // oldest frames were evicted by the cap
        CHECK(kept >= 1400);  // still a long history at ~129 KiB per delta
        CHECK(kept <= 1650);  // measured round 46 (see README/HANDOFF)
        CHECK_EQ(gb.rewind_position(), kept - 1);
        CHECK_EQ(gb.rewind_back_frames(), kept - 1);
        CHECK(cap_bytes <= GameBoy::kRewindMaxMemoryBytes);
        CHECK(cap_bytes > size_t(200000000));  // measured: 201,129,900 B near cap
        CHECK_EQ(gb.rewind_hash(), hashes[1800]);
        const std::vector<uint8_t> newest_state = gb.save_state();
        CHECK_EQ(gb.rewind_hash(), fnv1a64(newest_state.data(), newest_state.size()));

        // Step back across a keyframe/delta boundary and compare the
        // reconstructed state hash with the recorded per-frame hash.
        CHECK_EQ(gb.rewind_back(1), 1);
        CHECK_EQ(gb.rewind_hash(), hashes[1799]);
        CHECK_EQ(gb.rewind_hash(), fnv1a64(gb.save_state().data(), gb.save_state().size()));
        CHECK_EQ(gb.rewind_forward(1), 1);
        CHECK_EQ(gb.rewind_hash(), hashes[1800]);

        // Rewind to the oldest kept entry: it is a keyframe at index
        // 1801 - kept, and its reconstructed snapshot matches the hash that
        // was recorded when that frame was captured.
        CHECK_EQ(gb.rewind_back(100000), kept - 1);
        CHECK_EQ(gb.rewind_position(), 0);
        CHECK(gb.rewind_memory_bytes() <= GameBoy::kRewindMaxMemoryBytes);
        const int oldest_index = 1801 - kept;
        CHECK_EQ(gb.rewind_hash(), hashes[size_t(oldest_index)]);
        const std::vector<uint8_t> oldest_state = gb.save_state();
        CHECK_EQ(gb.rewind_hash(), fnv1a64(oldest_state.data(), oldest_state.size()));
        CHECK_EQ(gb.rewind_forward(100000), kept - 1);
        CHECK_EQ(gb.rewind_hash(), hashes[1800]);
        CHECK(gb.save_state() == newest_state);
        CHECK(gb.rewind_memory_bytes() <= GameBoy::kRewindMaxMemoryBytes);

        // Shrinking the configured length keeps the budget invariant.
        CHECK_EQ(gb.set_rewind_length(10), 10);
        CHECK_EQ(gb.rewind_frames(), 11);
        CHECK(gb.rewind_memory_bytes() <= GameBoy::kRewindMaxMemoryBytes);
        CHECK_EQ(gb.rewind_hash(), hashes[1800]);
    }
}

// ---------------------------------------------------------------------------
// 4. OAM DMA start/restart timing (Mooneye oam_dma_start/restart/timing),
//    CPU write path, save-state v9 roundtrip and v8 legacy loading.
// ---------------------------------------------------------------------------
GB_TEST(round43_oam_dma_start_restart_and_v9_state) {
    const std::vector<uint8_t> rom = make_rom(0x00, 0x00, 0x00, "R43 OAM DMA");
    std::string error;

    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.ppu().write_reg(0x40, 0x00);  // LCD off
        for (int i = 0; i < 160; ++i) {
            gb.write(uint16_t(0xC200 + i), uint8_t(0x10 + i));
            gb.write(uint16_t(0xC300 + i), uint8_t(0x80 + i));
            gb.ppu().write_oam(uint16_t(i), 0xEE);
        }

        // Fresh start: M0 write, M1 OAM/bus readable, transfer M2..M161.
        gb.write(0xFF46, 0xC2);
        CHECK(!gb.oam_dma_active());
        CHECK(!gb.ppu().oam_dma_active());
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0xEE);
        CHECK_EQ(int(gb.read(0x8000)), 0x00);  // bus free in M1
        gb.tick();  // closing tick of the setup M-cycle
        CHECK(gb.oam_dma_active());
        CHECK(gb.ppu().oam_dma_active());
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);   // OAM blocked from M2
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0xEE);  // byte 0 moves at M2 end
        gb.tick();  // M2: byte 0
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0x10);
        CHECK_EQ(int(gb.ppu().read_oam(1)), 0xEE);
        for (int i = 0; i < 158; ++i) gb.tick();  // bytes 1..158
        CHECK(gb.oam_dma_active());  // 160th tick after write: byte 159 pending
        CHECK_EQ(int(gb.ppu().read_oam(158)), uint8_t(0x10 + 158));
        CHECK_EQ(int(gb.ppu().read_oam(159)), 0xEE);
        gb.tick();  // 161st tick: byte 159
        CHECK(!gb.oam_dma_active());
        CHECK(!gb.ppu().oam_dma_active());
        CHECK_EQ(int(gb.ppu().read_oam(159)), uint8_t(0x10 + 159));

        // Restart during an active transfer: writing FF46 keeps OAM and the
        // bus locked through the two warmup M-cycles (Mooneye oam_dma_restart:
        // old transfer is still running in M0/M1, new transfer runs M2..M161).
        for (int i = 0; i < 160; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        gb.write(0xFF46, 0xC2);
        gb.tick();  // startup
        for (int i = 0; i < 10; ++i) gb.tick();  // bytes 0..9 from C2
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0x10);
        CHECK_EQ(int(gb.ppu().read_oam(9)), 0x19);
        CHECK_EQ(int(gb.ppu().read_oam(10)), 0xEE);
        gb.write(0xFF46, 0xC3);
        CHECK(gb.oam_dma_active());
        CHECK(gb.ppu().oam_dma_active());
        CHECK_EQ(int(gb.read(0xFF46)), 0xC3);
        CHECK_EQ(int(gb.read(0x8000)), 0xFF);  // bus blocked in M0/M1
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0x10);  // old bytes not overwritten
        CHECK_EQ(int(gb.ppu().read_oam(9)), 0x19);
        gb.tick();  // warmup M1: still locked, old bytes still visible
        CHECK(gb.oam_dma_active());
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0x10);
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);
        gb.tick();  // new transfer byte 0 from C3
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0x80);
        CHECK_EQ(int(gb.ppu().read_oam(1)), 0x11);  // old C2 byte 1 until overwritten
        int ticks = 0;
        while (gb.oam_dma_active() && ticks < 400) {
            gb.tick();
            ++ticks;
        }
        CHECK_EQ(ticks, 159);  // 1 warmup + 160 new bytes total after the write
        for (int i = 0; i < 160; ++i) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), uint8_t(0x80 + i));
        }

        // CPU write path (M0 write cycle in LDH ($46),A): M1 NOP still shows
        // the old OAM bytes and keeps the lock, M2 copies the new byte 0.
        for (int i = 0; i < 160; ++i) gb.ppu().write_oam(uint16_t(i), 0xEE);
        const uint8_t hram_code[] = {0xE0, 0x46, 0x00, 0x00, 0x00};  // LDH (46),A; NOPs
        for (int i = 0; i < 5; ++i) gb.write(uint16_t(0xFF80 + i), hram_code[i]);
        gb.write(0xFF00, 0x30);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        gb.write(0xFF46, 0xC2);
        gb.tick();  // fresh startup
        for (int i = 0; i < 10; ++i) gb.tick();  // old bytes 0..9
        set_cpu(gb, 0xFF80, 0xFFFE, false);
        gb.cpu().a = 0xC3;
        CHECK_EQ(gb.step_instruction(), 12);  // LDH (FF46),A = 3 M-cycles
        CHECK(gb.oam_dma_active());
        CHECK(gb.ppu().oam_dma_active());
        CHECK_EQ(int(gb.read(0xFF46)), 0xC3);
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0x10);  // M0/M1 still old bytes
        CHECK_EQ(gb.step_instruction(), 4);  // NOP: M1, no new byte yet
        CHECK(gb.oam_dma_active());
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0x10);
        CHECK_EQ(int(gb.read(0xFE00)), 0xFF);
        CHECK_EQ(gb.step_instruction(), 4);  // NOP: M2 copies new byte 0
        CHECK_EQ(int(gb.ppu().read_oam(0)), 0x80);
        CHECK_EQ(int(gb.ppu().read_oam(1)), 0x11);
        CHECK(gb.oam_dma_active());
        ticks = 0;
        while (gb.oam_dma_active() && ticks < 400) {
            gb.tick();
            ++ticks;
        }
        CHECK_EQ(ticks, 159);
        for (int i = 0; i < 160; ++i) {
            CHECK_EQ(int(gb.ppu().read_oam(uint16_t(i))), uint8_t(0x80 + i));
        }
    }

    // Save-state v9: restart flag survives a save/load in the warmup cycle;
    // v8 legacy state (one byte shorter) loads and defaults the flag to 0.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.ppu().write_reg(0x40, 0x00);
        for (int i = 0; i < 160; ++i) {
            gb.write(uint16_t(0xC200 + i), uint8_t(0x10 + i));
            gb.write(uint16_t(0xC300 + i), uint8_t(0x80 + i));
            gb.ppu().write_oam(uint16_t(i), 0xEE);
        }
        gb.write(0xFF46, 0xC2);
        gb.tick();
        for (int i = 0; i < 10; ++i) gb.tick();
        gb.write(0xFF46, 0xC3);  // restart pending: delay 1, restarting true
        CHECK(gb.oam_dma_active());
        const std::vector<uint8_t> blob = gb.save_state();
        size_t start = 0;
        uint32_t len = 0, ver = 0;
        CHECK(find_gb27(blob, start, len, ver));
        CHECK_EQ(ver, 12u);
        CHECK_EQ(len, 27139u);
        // v10 appends uint64 tick_count_; the v9 restart flag is byte -9.
        CHECK_EQ(int(blob[start + 12 + len - 5 - 12809 - 9]), 1);  // restart flag byte

        GameBoy copy;
        CHECK_MSG(copy.load_rom(rom, &error), error);
        CHECK_MSG(copy.load_state(blob, &error), error);
        CHECK(copy.oam_dma_active());
        CHECK(copy.ppu().oam_dma_active());
        CHECK_EQ(int(copy.ppu().read_oam(0)), 0x10);
        copy.tick();  // warmup ends, still locked, no new byte yet
        CHECK(copy.oam_dma_active());
        CHECK_EQ(int(copy.ppu().read_oam(0)), 0x10);
        copy.tick();  // M2: new byte 0 from C3
        CHECK_EQ(int(copy.ppu().read_oam(0)), 0x80);
        int ticks = 0;
        while (copy.oam_dma_active() && ticks < 400) {
            copy.tick();
            ++ticks;
        }
        CHECK_EQ(ticks, 159);
        for (int i = 0; i < 160; ++i) {
            CHECK_EQ(int(copy.ppu().read_oam(uint16_t(i))), uint8_t(0x80 + i));
        }

        // v8 state of the same machine (no restart byte) loads with the flag
        // cleared; the remaining DMA still completes from the saved source.
        const std::vector<uint8_t> v8 = to_gb27_v8(blob);
        CHECK(!v8.empty());
        GameBoy legacy;
        CHECK_MSG(legacy.load_rom(rom, &error), error);
        CHECK_MSG(legacy.load_state(v8, &error), error);
        CHECK(!legacy.oam_dma_active());  // fresh-delay semantics, no restart lock
        legacy.tick();  // warmup ends -> active
        CHECK(legacy.oam_dma_active());
        CHECK_EQ(int(legacy.ppu().read_oam(0)), 0x10);
        legacy.tick();  // new byte 0
        CHECK_EQ(int(legacy.ppu().read_oam(0)), 0x80);
        ticks = 0;
        while (legacy.oam_dma_active() && ticks < 400) {
            legacy.tick();
            ++ticks;
        }
        CHECK_EQ(ticks, 159);
        for (int i = 0; i < 160; ++i) {
            CHECK_EQ(int(legacy.ppu().read_oam(uint16_t(i))), uint8_t(0x80 + i));
        }
    }
}

// ---------------------------------------------------------------------------
// 5. HALT bug with RST and multi-byte opcodes; EI;HALT with pending interrupt.
// ---------------------------------------------------------------------------
GB_TEST(round43_halt_bug_rst_multibyte_and_ei_halt) {
    std::vector<uint8_t> rom = make_rom(0x00, 0x00, 0x00, "R43 HALT");
    rom[0x38] = 0x00;  // RST 38 target: NOP
    rom[0x50] = 0xD9;  // interrupt handler: RETI
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.write(0xFF40, 0x00);  // LCD off
    gb.write(0xFF0F, 0x04);  // timer IF pending
    gb.write(0xFFFF, 0x04);  // timer IE enabled

    // HALT bug followed by RST 38: the RST return address points at the RST
    // itself (C001), not at the byte after it (Pan Docs HALT bug).
    gb.write(0xC000, 0x76);  // HALT
    gb.write(0xC001, 0xFF);  // RST 38
    gb.write(0xC002, 0x00);
    set_cpu(gb, 0xC000, 0xDFFE, false);
    CHECK_EQ(gb.step_instruction(), 4);  // HALT
    CHECK(gb.cpu().halt_bug);
    CHECK(!gb.cpu().halted);
    CHECK_EQ(int(gb.cpu().pc), 0xC001);
    CHECK_EQ(gb.step_instruction(), 16);  // RST 38 = 4 M-cycles
    CHECK_EQ(int(gb.cpu().pc), 0x0038);
    CHECK_EQ(int(gb.cpu().sp), 0xDFFC);
    CHECK_EQ(int(gb.read(0xDFFC)), 0x01);  // return address low byte
    CHECK_EQ(int(gb.read(0xDFFD)), 0xC0);  // return address high byte
    CHECK(!gb.cpu().halt_bug);

    // Multi-byte opcode after HALT: LD A,d8 (3E 42) reads its opcode twice,
    // so A gets 0x3E and the next opcode is 0x42 (LD B,D) at C102.
    gb.write(0xFF0F, 0x04);
    gb.write(0xC100, 0x76);  // HALT
    gb.write(0xC101, 0x3E);  // LD A,d8
    gb.write(0xC102, 0x42);  // LD B,D (executed next)
    gb.write(0xC103, 0x00);
    set_cpu(gb, 0xC100, 0xDFFE, false);
    gb.cpu().b = 0x11;
    gb.cpu().d = 0x77;
    CHECK_EQ(gb.step_instruction(), 4);  // HALT
    CHECK(gb.cpu().halt_bug);
    CHECK_EQ(int(gb.cpu().pc), 0xC101);
    CHECK_EQ(gb.step_instruction(), 8);  // LD A,d8 = 2 M-cycles
    CHECK_EQ(int(gb.cpu().a), 0x3E);
    CHECK_EQ(int(gb.cpu().pc), 0xC102);
    CHECK(!gb.cpu().halt_bug);
    CHECK_EQ(gb.step_instruction(), 4);  // LD B,D from the duplicate opcode byte
    CHECK_EQ(int(gb.cpu().b), 0x77);
    CHECK_EQ(int(gb.cpu().pc), 0xC103);

    // EI; HALT with a pending interrupt and IME=0: the interrupt is serviced
    // immediately with IME=1; the pushed return address is the HALT address,
    // and RETI returns to HALT (which then sleeps).
    gb.write(0xFF0F, 0x04);
    gb.write(0xC200, 0xFB);  // EI
    gb.write(0xC201, 0x76);  // HALT
    gb.write(0xC202, 0x3C);  // INC A (must not run before the handler)
    gb.write(0xC203, 0x00);
    set_cpu(gb, 0xC200, 0xDFFE, false);
    CHECK_EQ(gb.step_instruction(), 4);  // EI
    CHECK(gb.cpu().ei_pending);
    CHECK(!gb.cpu().ime);
    CHECK_EQ(int(gb.cpu().pc), 0xC201);
    CHECK_EQ(gb.step_instruction(), 4);  // HALT: pending + EI -> no sleep
    CHECK(gb.cpu().ime);
    CHECK(!gb.cpu().halted);
    CHECK(!gb.cpu().halt_bug);
    CHECK_EQ(int(gb.cpu().pc), 0xC201);  // rewound to the HALT address
    CHECK_EQ(int(gb.interrupt_enable()), 0x04);
    CHECK_EQ(int(gb.pending_interrupts()), 0x04);
    // Interrupt dispatch: pushes C201 and jumps to the timer vector 0x0050.
    gb.step_instruction();
    CHECK_EQ(int(gb.cpu().pc), 0x0050);
    CHECK(!gb.cpu().ime);
    CHECK_EQ(int(gb.cpu().sp), 0xDFFC);
    CHECK_EQ(int(gb.read(0xDFFC)), 0x01);  // low byte of C201
    CHECK_EQ(int(gb.read(0xDFFD)), 0xC2);  // high byte of C201
    CHECK_EQ(int(gb.pending_interrupts()), 0);  // IF bit acknowledged
    // RETI at the handler returns to HALT and re-enables IME.
    CHECK_EQ(gb.step_instruction(), 16);
    CHECK_EQ(int(gb.cpu().pc), 0xC201);
    CHECK(gb.cpu().ime);
    CHECK_EQ(int(gb.cpu().sp), 0xDFFE);
    CHECK_EQ(int(gb.cpu().a), 0);  // INC A did not run
    // HALT now sleeps (IME=1, no pending interrupt); PC points after HALT.
    CHECK_EQ(gb.step_instruction(), 4);
    CHECK(gb.cpu().halted);
    CHECK_EQ(int(gb.cpu().pc), 0xC202);
}

// ---------------------------------------------------------------------------
// 6. Serial transfer: bit shifts and completion IRQ at exact T-cycle
//    boundaries for 8192 Hz (512 T/bit) and CGB 262144 Hz (16 T/bit).
// ---------------------------------------------------------------------------
GB_TEST(round43_serial_bit_and_irq_boundaries) {
    struct Config {
        bool cgb;
        uint8_t sc;
        int period;  // T-cycles per bit
    };
    const Config configs[] = {
        {false, 0x81, 512},  // DMG normal: 4194304 / 512 = 8192 Hz
        {true, 0x83, 16},    // CGB fast: 4194304 / 16 = 262144 Hz
    };
    for (const Config& cfg : configs) {
        TestIrqSink irq;
        Serial serial(&irq);
        serial.reset();
        serial.set_cgb(cfg.cgb);
        serial.write_sb(0xA5);
        serial.write_sc(cfg.sc);
        CHECK(serial.transferring());
        CHECK(serial.internal_clock());
        // While active SC.7 reads 1; unused bits read 1.
        CHECK_EQ(int(serial.read_sc()), 0xFF);
        CHECK_EQ(irq.count, 0);
        uint8_t expected = 0xA5;
        // The first shift happens after exactly one bit period; no shift
        // before that boundary, even one T-cycle earlier.
        for (int bit = 1; bit <= 8; ++bit) {
            serial.tick(cfg.period - 1);
            CHECK_EQ(int(serial.read_sb()), int(expected));
            CHECK(serial.transferring());
            CHECK_EQ(irq.count, 0);
            serial.tick(1);  // exact bit boundary: shift in a 1 bit (no partner)
            expected = uint8_t((expected << 1) | 0x01);
            if (bit < 8) {
                CHECK_EQ(int(serial.read_sb()), int(expected));
                CHECK(serial.transferring());
                CHECK_EQ(irq.count, 0);
            }
        }
        CHECK_EQ(int(serial.read_sb()), int(expected));
        CHECK_EQ(int(serial.read_sb()), 0xFF);
        CHECK(!serial.transferring());
        // SC.7 auto-cleared; clock-select and CGB fast bits stay, unused bits read 1.
        CHECK_EQ(int(serial.read_sc()), 0x7F);
        CHECK_EQ(irq.count, 1);
        CHECK_EQ(int(irq.bits), 0x08);  // serial interrupt bit
        CHECK_EQ(serial.log().size(), size_t(1));
        CHECK_EQ(int(serial.log()[0]), 0xA5);
        // Idle after completion: no further shifts or interrupts.
        serial.tick(cfg.period * 4);
        CHECK_EQ(irq.count, 1);
        CHECK_EQ(int(serial.read_sb()), 0xFF);
    }
}
