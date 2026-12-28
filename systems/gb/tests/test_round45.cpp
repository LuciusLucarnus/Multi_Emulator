// Round 45: source-checked model cleanup. GB27 v10 appends tick_count_ (base
// clock cartridge tick phase) so double-speed cart peripherals resume without
// a 1-M-cycle offset; old v9 states still load with tick_count_ = 0. The
// unarmed-external-clock fix (SC.7 = 0 ignores edges) is pinned in round 13/40.
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "polycore/gb/gameboy.hpp"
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

std::vector<uint8_t> make_cgb_rom() {
    std::vector<uint8_t> rom(32768, 0x00);
    rom[0x100] = 0x00;
    rom[0x101] = 0xC3;
    rom[0x102] = 0x50;
    rom[0x103] = 0x01;
    const char* title = "R45 CGB";
    for (size_t i = 0; title[i] != '\0'; ++i) rom[0x134 + i] = uint8_t(title[i]);
    rom[0x143] = 0x80;
    rom[0x147] = 0x00;
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    uint8_t sum = 0;
    for (size_t a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[a] - 1);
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

}  // namespace

GB_TEST(round45_save_state_v10_tick_count_and_v9_legacy) {
    const std::vector<uint8_t> rom = make_cgb_rom();
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    enter_double_speed(gb);
    CHECK(gb.double_speed());
    for (int i = 0; i < 37; ++i) gb.tick();
    const uint64_t tick = gb.tick_count();
    CHECK(tick > 0);

    const std::vector<uint8_t> blob = gb.save_state();
    size_t start = 0;
    uint32_t len = 0, ver = 0;
    CHECK(find_gb27(blob, start, len, ver));
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
    uint64_t stored_tick = 0;
    std::memcpy(&stored_tick, blob.data() + start + 12 + len - 5 - 12809 - 8, 8);
    CHECK_EQ(stored_tick, tick);

    // Round trip restores the exact counter and identical future execution.
    GameBoy copy;
    CHECK_MSG(copy.load_rom(rom, &error), error);
    CHECK_MSG(copy.load_state(blob, &error), error);
    CHECK(copy.double_speed());
    CHECK_EQ(copy.tick_count(), tick);
    for (int i = 0; i < 25; ++i) {
        gb.tick();
        copy.tick();
    }
    CHECK_EQ(gb.tick_count(), copy.tick_count());
    CHECK(gb.save_state() == copy.save_state());

    // A v9 state (payload without the 8-byte tick_count_ tail) still loads;
    // the legacy path starts tick_count_ at 0.
    std::vector<uint8_t> v9 = blob;
    const size_t payload = start + 12;
    v9.erase(v9.begin() + std::ptrdiff_t(payload + len - 5 - 12809 - 8),
             v9.begin() + std::ptrdiff_t(payload + len));
    const uint32_t new_len = len - 5 - 12809 - 8;
    v9[start + 4] = 9;
    for (int i = 5; i < 8; ++i) v9[start + size_t(i)] = 0;
    for (int i = 8; i < 12; ++i) {
        v9[start + size_t(i)] = uint8_t((new_len >> ((i - 8) * 8)) & 0xFF);
    }
    reseal(v9);
    GameBoy legacy;
    CHECK_MSG(legacy.load_rom(rom, &error), error);
    CHECK_MSG(legacy.load_state(v9, &error), error);
    CHECK(legacy.double_speed());
    CHECK_EQ(legacy.tick_count(), uint64_t(0));
    for (int i = 0; i < 13; ++i) legacy.tick();
    CHECK_EQ(legacy.tick_count(), uint64_t(13));

    // Re-saving upgrades the legacy state to the current v11 layout.
    const std::vector<uint8_t> upgraded = legacy.save_state();
    CHECK(find_gb27(upgraded, start, len, ver));
    CHECK_EQ(ver, 12u);
    CHECK_EQ(len, 27139u);
}
