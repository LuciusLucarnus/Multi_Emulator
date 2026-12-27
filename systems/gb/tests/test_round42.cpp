// Round 42: rewind ring buffer + rechecked model values.
//  - Rewind ring in GameBoy: default 300 rewindable frames (301 complete
//    GB27 v8 save_state() snapshots), configurable 1..1800; FNV-1a 64 hashes
//    for framebuffer, per-frame PCM and complete snapshot.
//  - 300 frames back, 300 forward and replay: identical per-frame video and
//    PCM hashes, identical final save-state; external load_state()/reset()
//    clear and reseed the ring; a new frame discards the abandoned future.
//  - C adapter and WASM-exported rewind/hash API incl. NULL-core handling.
//  - Model values rechecked against same sources but kept as documented model
//    values: CGB HALT wake 24 T (DMG 20 T), CGB STOP pending + IME=0 +
//    KEY1.0=1 (SameBoy stop() path, Pan Docs "glitches non-deterministically"),
//    undefined-opcode lock (4 T wedge steps, IE/registers untouched).
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <initializer_list>
#include <set>
#include <string>
#include <vector>

#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/gb_adapter.hpp"
#include "polycore/gb/joypad.hpp"
#include "test_framework.hpp"

using namespace polycore::gb;

namespace {

std::vector<uint8_t> make_rom(bool cgb = false) {
    std::vector<uint8_t> rom(32768, 0);
    // Entry: JP 0x0150; loop: JR -2 at 0x0150.
    rom[0x100] = 0xC3;
    rom[0x101] = 0x50;
    rom[0x102] = 0x01;
    rom[0x150] = 0x18;
    rom[0x151] = 0xFE;
    const char* title = "POLYCORE R42";
    for (size_t i = 0; i < 12; ++i) rom[0x134 + i] = uint8_t(title[i]);
    rom[0x143] = cgb ? 0x80 : 0x00;  // CGB or DMG-only flag
    rom[0x147] = 0x00;  // ROM only
    rom[0x148] = 0x00;  // 32 KiB
    rom[0x149] = 0x00;  // no RAM
    uint8_t sum = 0;
    for (int a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[size_t(a)] - 1);
    rom[0x14D] = sum;
    return rom;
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

void setup_apu(GameBoy& gb) {
    gb.write(0xFF26, 0x00);
    gb.write(0xFF26, 0x80);
    gb.write(0xFF24, 0x77);
    gb.write(0xFF25, 0xFF);
    gb.write(0xFF10, 0x00);
    gb.write(0xFF11, 0x80);
    gb.write(0xFF12, 0xF0);
}

void setup_apu_core(GbCore* core) {
    gb_bus_write(core, 0xFF26, 0x00);
    gb_bus_write(core, 0xFF26, 0x80);
    gb_bus_write(core, 0xFF24, 0x77);
    gb_bus_write(core, 0xFF25, 0xFF);
    gb_bus_write(core, 0xFF10, 0x00);
    gb_bus_write(core, 0xFF11, 0x80);
    gb_bus_write(core, 0xFF12, 0xF0);
}

void frame_writes_core(GbCore* core, int i) {
    uint32_t x = uint32_t(i) * 2654435761u + 0x1234567u;
    for (int j = 0; j < 16; ++j) {
        x = x * 1664525u + 1013904223u;
        gb_bus_write(core, uint16_t(0x8000 + j), uint8_t(x >> 24));
    }
    uint8_t bgp = uint8_t(i * 53 + 0xE4);
    if ((bgp & 0x03) == ((bgp >> 2) & 0x03)) bgp ^= 0x04;
    gb_bus_write(core, 0xFF47, bgp);
    gb_bus_write(core, 0xFF42, uint8_t(i));
    gb_bus_write(core, 0xFF13, uint8_t(i & 0xFF));
    // Frequency 0x600 + i (i < 0x800): trigger + high bits; NR14 write-only-ish
    // upper bits: bit 2-0 of 0x06/0x07.
    gb_bus_write(core, 0xFF14, uint8_t(0x80 | (0x06 + ((i >> 8) & 7))));
}

void frame_writes(GameBoy& gb, int i) {
    uint32_t x = uint32_t(i) * 2654435761u + 0x1234567u;
    for (int j = 0; j < 16; ++j) {
        x = x * 1664525u + 1013904223u;
        gb.write(uint16_t(0x8000 + j), uint8_t(x >> 24));
    }
    uint8_t bgp = uint8_t(i * 53 + 0xE4);
    if ((bgp & 0x03) == ((bgp >> 2) & 0x03)) bgp ^= 0x04;
    gb.write(0xFF47, bgp);
    gb.write(0xFF42, uint8_t(i));
    gb.write(0xFF13, uint8_t(i & 0xFF));
    gb.write(0xFF14, uint8_t(0x80 | (0x06 + ((i >> 8) & 7))));
}

struct FrameHashes {
    uint64_t frame = 0;
    uint64_t pcm = 0;
    uint64_t state = 0;
};

FrameHashes drive_frame(GameBoy& gb, int i) {
    frame_writes(gb, i);
    gb.clear_audio_samples();
    gb.run_frame();
    FrameHashes h;
    h.frame = gb.frame_hash();
    h.pcm = gb.pcm_hash();
    h.state = gb.rewind_hash();
    // Verify the public hashes really are FNV-1a 64 over the documented data.
    CHECK_EQ(h.frame, fnv1a64(gb.framebuffer(), size_t(160 * 144) * sizeof(uint32_t)));
    CHECK(!gb.audio_samples().empty());
    CHECK_EQ(h.pcm, fnv1a64(gb.audio_samples().data(),
                            gb.audio_samples().size() * sizeof(int16_t)));
    return h;
}

uint64_t hash_lo_hi(GbCore* core, bool frame, bool rewind) {
    uint32_t lo = 0, hi = 0;
    if (rewind) {
        if (frame) {
            lo = gb_rewind_frame_hash_lo(core);
            hi = gb_rewind_frame_hash_hi(core);
        } else {
            lo = gb_rewind_pcm_hash_lo(core);
            hi = gb_rewind_pcm_hash_hi(core);
        }
    } else if (frame) {
        lo = gb_frame_hash_lo(core);
        hi = gb_frame_hash_hi(core);
    } else {
        lo = gb_pcm_hash_lo(core);
        hi = gb_pcm_hash_hi(core);
    }
    return (uint64_t(hi) << 32) | uint64_t(lo);
}

uint64_t rewind_hash_core(GbCore* core) {
    return (uint64_t(gb_rewind_hash_hi(core)) << 32) | uint64_t(gb_rewind_hash_lo(core));
}

void load_gb_code(GameBoy& gb, const std::vector<uint8_t>& rom,
                  std::initializer_list<uint8_t> code, std::string& error) {
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.write(0xFF40, 0x00);  // LCD off
    gb.write(0xFF00, 0x00);
    gb.write(0xFF0F, 0x00);
    gb.write(0xFFFF, 0x00);
    gb.write(0xFF07, 0x00);
    uint16_t a = 0xC000;
    for (uint8_t b : code) gb.write(a++, b);
    for (uint16_t i = a; i < uint16_t(a + 32); ++i) gb.write(i, 0x00);
    CPU& c = gb.cpu();
    c.pc = 0xC000;
    c.sp = 0xFFFE;
    c.a = 0;
    c.f = 0;
    c.b = 0;
    c.c = 0;
    c.d = 0;
    c.e = 0;
    c.h = 0;
    c.l = 0;
    c.ime = false;
    c.ei_pending = false;
    c.halted = false;
    c.halt_bug = false;
    c.locked = false;
    c.stop_halt = false;
    c.stop_wait = 0;
}

}  // namespace

GB_TEST(round42_rewind_options_and_memory) {
    const std::vector<uint8_t> rom = make_rom();
    std::string error;
    GameBoy gb;
    // Before a ROM is loaded there is no ring entry yet.
    CHECK_EQ(gb.rewind_length(), 300);
    CHECK_EQ(gb.rewind_position(), -1);
    CHECK_EQ(gb.rewind_frames(), 0);
    CHECK_EQ(gb.rewind_back_frames(), 0);
    CHECK_EQ(gb.rewind_forward_frames(), 0);
    CHECK_EQ(gb.rewind_memory_bytes(), size_t(0));
    CHECK_EQ(gb.rewind_hash(), uint64_t(0));
    CHECK_EQ(gb.frame_hash(), uint64_t(0));
    CHECK_EQ(gb.pcm_hash(), uint64_t(0));

    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK_EQ(gb.rewind_length(), 300);
    CHECK_EQ(gb.rewind_position(), 0);
    CHECK_EQ(gb.rewind_frames(), 1);
    CHECK_EQ(gb.rewind_back_frames(), 0);
    CHECK_EQ(gb.rewind_forward_frames(), 0);
    CHECK_EQ(gb.rewind_back(1), 0);
    CHECK_EQ(gb.rewind_forward(1), 0);
    const std::vector<uint8_t> seed = gb.save_state();
    CHECK(seed.size() > 200000);
    CHECK_EQ(gb.rewind_hash(), fnv1a64(seed.data(), seed.size()));
    // Round 43/46 compressed delta ring: the full delta-base snapshot plus a
    // compressed keyframe and entry metadata are held after the seed.
    CHECK(gb.rewind_memory_bytes() >= seed.size());
    CHECK(gb.rewind_memory_bytes() < 2 * seed.size());

    // Length clamping: 0/negative -> 1, 5000 -> 1800, default 300.
    CHECK_EQ(gb.set_rewind_length(0), 1);
    CHECK_EQ(gb.rewind_length(), 1);
    CHECK_EQ(gb.set_rewind_length(-5), 1);
    CHECK_EQ(gb.set_rewind_length(5000), 1800);
    CHECK_EQ(gb.rewind_length(), 1800);
    CHECK_EQ(gb.set_rewind_length(300), 300);
    CHECK_EQ(gb.rewind_length(), 300);
    CHECK_EQ(gb.rewind_frames(), 1);  // trimming never drops below the seed

    // Run 5 frames: 6 snapshots (seed + 5 frames), position at the newest.
    setup_apu(gb);
    for (int i = 0; i < 5; ++i) {
        frame_writes(gb, i);
        gb.clear_audio_samples();
        gb.run_frame();
    }
    CHECK_EQ(gb.rewind_frames(), 6);
    CHECK_EQ(gb.rewind_position(), 5);
    CHECK_EQ(gb.rewind_back_frames(), 5);
    CHECK_EQ(gb.rewind_forward_frames(), 0);
    const size_t mem6 = gb.rewind_memory_bytes();
    const std::vector<uint8_t> one = gb.save_state();
    // Delta + LZ snapshots stay clearly below six full snapshots even when
    // the per-frame palette change alters the whole framebuffer.
    CHECK(mem6 >= one.size());  // full delta-base snapshot is included
    CHECK(mem6 < 6 * one.size());
    CHECK(mem6 <= GameBoy::kRewindMaxMemoryBytes);

    // Shrink while at the newest: keeps the current entry, drops the oldest.
    CHECK_EQ(gb.set_rewind_length(2), 2);
    CHECK_EQ(gb.rewind_frames(), 3);
    CHECK_EQ(gb.rewind_position(), 2);
    CHECK_EQ(gb.rewind_back_frames(), 2);
    CHECK_EQ(gb.rewind_forward_frames(), 0);
    CHECK(gb.rewind_memory_bytes() < mem6);
    CHECK_EQ(gb.set_rewind_length(1), 1);
    CHECK_EQ(gb.rewind_frames(), 2);
    CHECK_EQ(gb.rewind_position(), 1);
    CHECK_EQ(gb.rewind_back_frames(), 1);
    CHECK_EQ(gb.rewind_back(1), 1);
    CHECK_EQ(gb.rewind_position(), 0);
    CHECK_EQ(gb.rewind_forward_frames(), 1);
    // Grow the ring, start a branch with two new frames, rewind to the
    // oldest entry, then shrink while rewound: the current entry must never
    // be dropped, future entries are cut from the back instead.
    CHECK_EQ(gb.set_rewind_length(2), 2);
    for (int i = 0; i < 2; ++i) {
        frame_writes(gb, i + 20);
        gb.clear_audio_samples();
        gb.run_frame();
    }
    CHECK_EQ(gb.rewind_frames(), 3);
    CHECK_EQ(gb.rewind_position(), 2);
    CHECK_EQ(gb.rewind_back(2), 2);
    CHECK_EQ(gb.rewind_position(), 0);
    const uint64_t keep_hash = gb.rewind_hash();
    const std::vector<uint8_t> keep_state = gb.save_state();
    CHECK_EQ(gb.set_rewind_length(1), 1);
    CHECK_EQ(gb.rewind_frames(), 2);  // current + one future (capacity 1)
    CHECK_EQ(gb.rewind_position(), 0);
    CHECK_EQ(gb.rewind_back_frames(), 0);
    CHECK_EQ(gb.rewind_forward_frames(), 1);
    CHECK_EQ(gb.rewind_hash(), keep_hash);
    CHECK(gb.save_state() == keep_state);
    CHECK_EQ(gb.rewind_back(1), 0);
    // A new frame after the shrink discards the remaining future and
    // captures normally.
    frame_writes(gb, 99);
    gb.clear_audio_samples();
    gb.run_frame();
    CHECK_EQ(gb.rewind_frames(), 2);
    CHECK_EQ(gb.rewind_position(), 1);
    CHECK_EQ(gb.rewind_back_frames(), 1);
    CHECK_EQ(gb.rewind_forward_frames(), 0);
}

GB_TEST(round42_rewind_300_back_forward_identical_hashes) {
    const std::vector<uint8_t> rom = make_rom();
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    setup_apu(gb);

    // Re-seed the ring after APU setup through the public load_state path:
    // load_state() clears the ring and stores the loaded state as seed.
    const std::vector<uint8_t> setup_blob = gb.save_state();
    CHECK(gb.load_state(setup_blob, &error));
    CHECK_EQ(gb.rewind_frames(), 1);
    CHECK_EQ(gb.rewind_position(), 0);
    CHECK_EQ(gb.rewind_hash(), fnv1a64(setup_blob.data(), setup_blob.size()));
    const uint64_t seed_hash = gb.rewind_hash();

    constexpr int kFrames = 300;
    std::vector<FrameHashes> hashes(static_cast<size_t>(kFrames));
    std::set<uint64_t> unique_frame, unique_pcm, unique_state;
    for (int i = 0; i < kFrames; ++i) {
        hashes[size_t(i)] = drive_frame(gb, i);
        unique_frame.insert(hashes[size_t(i)].frame);
        unique_pcm.insert(hashes[size_t(i)].pcm);
        unique_state.insert(hashes[size_t(i)].state);
    }
    CHECK_EQ(unique_frame.size(), size_t(kFrames));
    CHECK_EQ(unique_pcm.size(), size_t(kFrames));
    CHECK_EQ(unique_state.size(), size_t(kFrames));
    CHECK_EQ(gb.rewind_frames(), kFrames + 1);
    CHECK_EQ(gb.rewind_position(), kFrames);
    CHECK_EQ(gb.rewind_back_frames(), kFrames);
    CHECK_EQ(gb.rewind_forward_frames(), 0);
    CHECK_EQ(gb.rewind_hash(), hashes.back().state);
    const std::vector<uint8_t> final_blob = gb.save_state();

    // 300 frames back: cursor at the seed, state byte-identical, no further
    // rewind possible.
    CHECK_EQ(gb.rewind_back(300), 300);
    CHECK_EQ(gb.rewind_position(), 0);
    CHECK_EQ(gb.rewind_back_frames(), 0);
    CHECK_EQ(gb.rewind_forward_frames(), 300);
    CHECK_EQ(gb.rewind_hash(), seed_hash);
    CHECK_EQ(gb.rewind_frame_hash(), uint64_t(0));
    CHECK_EQ(gb.rewind_pcm_hash(), uint64_t(0));
    CHECK_EQ(gb.frame_hash(), uint64_t(0));
    CHECK_EQ(gb.pcm_hash(), uint64_t(0));
    CHECK(gb.save_state() == setup_blob);
    CHECK_EQ(gb.rewind_back(1), 0);
    CHECK_EQ(gb.rewind_back(1000), 0);

    // Step forward one by one: stored hashes and restored runtime hashes.
    for (int i = 0; i < kFrames; ++i) {
        CHECK_EQ(gb.rewind_forward(1), 1);
        CHECK_EQ(gb.rewind_position(), i + 1);
        CHECK_EQ(gb.rewind_hash(), hashes[size_t(i)].state);
        CHECK_EQ(gb.rewind_frame_hash(), hashes[size_t(i)].frame);
        CHECK_EQ(gb.rewind_pcm_hash(), hashes[size_t(i)].pcm);
        CHECK_EQ(gb.frame_hash(), hashes[size_t(i)].frame);
        CHECK_EQ(gb.pcm_hash(), hashes[size_t(i)].pcm);
    }
    CHECK_EQ(gb.rewind_forward(1), 0);
    CHECK_EQ(gb.rewind_position(), kFrames);
    CHECK(gb.save_state() == final_blob);

    // One big forward from the seed clamps to the newest entry.
    CHECK_EQ(gb.rewind_back(300), 300);
    CHECK_EQ(gb.rewind_forward(9999), 300);
    CHECK_EQ(gb.rewind_position(), kFrames);
    CHECK(gb.save_state() == final_blob);

    // Step back one by one: every restored stored hash matches the recording.
    for (int i = kFrames; i > 0; --i) {
        CHECK_EQ(gb.rewind_back(1), 1);
        CHECK_EQ(gb.rewind_position(), i - 1);
        const uint64_t want_state = (i - 1 == 0) ? seed_hash : hashes[size_t(i - 2)].state;
        const uint64_t want_frame = (i - 1 == 0) ? 0 : hashes[size_t(i - 2)].frame;
        const uint64_t want_pcm = (i - 1 == 0) ? 0 : hashes[size_t(i - 2)].pcm;
        CHECK_EQ(gb.rewind_hash(), want_state);
        CHECK_EQ(gb.rewind_frame_hash(), want_frame);
        CHECK_EQ(gb.rewind_pcm_hash(), want_pcm);
    }
    CHECK(gb.save_state() == setup_blob);

    // Again 300 back, then replay the same 300 frames with the same writes:
    // every frame hash and PCM hash must be identical, and the final state
    // (including the restored snapshot hash) must match the original.
    CHECK_EQ(gb.rewind_back(300), 0);  // already at seed
    for (int i = 0; i < kFrames; ++i) {
        const FrameHashes h = drive_frame(gb, i);
        CHECK_EQ(h.frame, hashes[size_t(i)].frame);
        CHECK_EQ(h.pcm, hashes[size_t(i)].pcm);
        CHECK_EQ(h.state, hashes[size_t(i)].state);
    }
    CHECK_EQ(gb.rewind_frames(), kFrames + 1);
    CHECK_EQ(gb.rewind_position(), kFrames);
    CHECK_EQ(gb.rewind_back_frames(), kFrames);
    CHECK_EQ(gb.rewind_forward_frames(), 0);
    CHECK_EQ(gb.rewind_hash(), hashes.back().state);
    CHECK_EQ(gb.frame_hash(), hashes.back().frame);
    CHECK_EQ(gb.pcm_hash(), hashes.back().pcm);
    CHECK(gb.save_state() == final_blob);

    // Rewind 300 a second time and jump forward the full distance.
    CHECK_EQ(gb.rewind_back(300), 300);
    CHECK_EQ(gb.rewind_forward(300), 300);
    CHECK_EQ(gb.rewind_hash(), hashes.back().state);
    CHECK(gb.save_state() == final_blob);
}

GB_TEST(round42_rewind_branch_external_load_reset_and_error) {
    const std::vector<uint8_t> rom = make_rom();
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    setup_apu(gb);
    CHECK_EQ(gb.set_rewind_length(4), 4);

    // Run 10 frames: ring holds the newest 5 entries (frames 6..10).
    std::vector<uint64_t> frame_hash(10);
    for (int i = 0; i < 10; ++i) {
        frame_writes(gb, i);
        gb.clear_audio_samples();
        gb.run_frame();
        frame_hash[size_t(i)] = gb.frame_hash();
    }
    CHECK_EQ(gb.rewind_frames(), 5);
    CHECK_EQ(gb.rewind_position(), 4);
    CHECK_EQ(gb.rewind_back_frames(), 4);
    CHECK_EQ(gb.rewind_hash(), gb.rewind_hash());
    const uint64_t newest_state = gb.rewind_hash();

    // Rewind 2 frames (from frame 10 to frame 8), remember the state, then
    // run a different frame: the abandoned future (frames 9 and 10) is gone.
    CHECK_EQ(gb.rewind_back(2), 2);
    CHECK_EQ(gb.rewind_position(), 2);
    const std::vector<uint8_t> at8 = gb.save_state();
    const uint64_t at8_hash = gb.rewind_hash();
    frame_writes(gb, 777);
    gb.clear_audio_samples();
    gb.run_frame();
    const uint64_t branch_frame = gb.frame_hash();
    const uint64_t branch_state = gb.rewind_hash();
    CHECK(branch_frame != frame_hash[8]);
    CHECK(branch_state != newest_state);
    CHECK_EQ(gb.rewind_frames(), 4);   // frames 6, 7, 8, branch
    CHECK_EQ(gb.rewind_position(), 3);
    CHECK_EQ(gb.rewind_back_frames(), 3);
    CHECK_EQ(gb.rewind_forward_frames(), 0);
    CHECK_EQ(gb.rewind_forward(1), 0);
    // The two entries before the branch point are still reachable.
    CHECK_EQ(gb.rewind_back(1), 1);
    CHECK_EQ(gb.rewind_position(), 2);
    CHECK_EQ(gb.rewind_hash(), at8_hash);
    CHECK(gb.save_state() == at8);
    CHECK_EQ(gb.rewind_back(1), 1);
    CHECK_EQ(gb.rewind_position(), 1);
    CHECK(gb.rewind_hash() != at8_hash);
    CHECK_EQ(gb.rewind_forward(2), 2);
    CHECK_EQ(gb.rewind_position(), 3);
    CHECK_EQ(gb.rewind_hash(), branch_state);
    CHECK_EQ(gb.frame_hash(), branch_frame);

    // Back to frame 8 (= oldest stored entry, position 0), then external
    // load_state(at8): clears the ring and seeds it with the loaded state.
    CHECK_EQ(gb.rewind_back(3), 3);
    CHECK_EQ(gb.rewind_position(), 0);
    CHECK_EQ(gb.rewind_back_frames(), 0);
    CHECK(gb.load_state(at8, &error));
    CHECK_EQ(gb.rewind_frames(), 1);
    CHECK_EQ(gb.rewind_position(), 0);
    CHECK_EQ(gb.rewind_back_frames(), 0);
    CHECK_EQ(gb.rewind_forward_frames(), 0);
    CHECK_EQ(gb.rewind_hash(), at8_hash);
    CHECK_EQ(gb.rewind_frame_hash(), uint64_t(0));
    CHECK_EQ(gb.frame_hash(), uint64_t(0));
    CHECK_EQ(gb.pcm_hash(), uint64_t(0));
    CHECK(gb.save_state() == at8);
    CHECK(gb.rewind_memory_bytes() >= at8.size());
    CHECK(gb.rewind_memory_bytes() < 2 * at8.size());

    // A failed load_state must leave the ring untouched.
    std::vector<uint8_t> bad = at8;
    bad[0] ^= 0xFF;
    CHECK(!gb.load_state(bad, &error));
    CHECK_EQ(gb.rewind_frames(), 1);
    CHECK_EQ(gb.rewind_position(), 0);
    CHECK_EQ(gb.rewind_hash(), at8_hash);
    CHECK(gb.save_state() == at8);
    std::vector<uint8_t> truncated = at8;
    truncated.resize(64);
    CHECK(!gb.load_state(truncated, &error));
    CHECK_EQ(gb.rewind_frames(), 1);
    CHECK_EQ(gb.rewind_position(), 0);
    CHECK_EQ(gb.rewind_hash(), at8_hash);
    CHECK(gb.save_state() == at8);

    // reset() clears the ring and seeds the post-reset state.
    for (int i = 0; i < 3; ++i) {
        gb.clear_audio_samples();
        gb.run_frame();
    }
    CHECK_EQ(gb.rewind_frames(), 4);
    CHECK_EQ(gb.rewind_position(), 3);
    gb.reset();
    CHECK_EQ(gb.rewind_frames(), 1);
    CHECK_EQ(gb.rewind_position(), 0);
    CHECK_EQ(gb.rewind_back_frames(), 0);
    CHECK_EQ(gb.rewind_forward_frames(), 0);
    const std::vector<uint8_t> reset_blob = gb.save_state();
    CHECK_EQ(gb.rewind_hash(), fnv1a64(reset_blob.data(), reset_blob.size()));
    CHECK_EQ(gb.rewind_frame_hash(), uint64_t(0));

    // load_rom() starts a fresh ring but keeps the configured length
    // (host setting, like the other cores' rewind length option).
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK_EQ(gb.rewind_frames(), 1);
    CHECK_EQ(gb.rewind_position(), 0);
    CHECK_EQ(gb.rewind_length(), 4);
}

GB_TEST(round42_c_adapter_rewind_and_hashes) {
    const std::vector<uint8_t> rom = make_rom();
    GbCore* core = gb_create();
    CHECK(core != nullptr);
    if (core == nullptr) return;

    // NULL core handling for every new export.
    CHECK_EQ(gb_rewind_set_length(nullptr, 5), 0);
    CHECK_EQ(gb_rewind_length(nullptr), 0);
    CHECK_EQ(gb_rewind_back(nullptr, 1), 0);
    CHECK_EQ(gb_rewind_forward(nullptr, 1), 0);
    CHECK_EQ(gb_rewind_position(nullptr), -1);
    CHECK_EQ(gb_rewind_frames(nullptr), 0);
    CHECK_EQ(gb_rewind_back_frames(nullptr), 0);
    CHECK_EQ(gb_rewind_forward_frames(nullptr), 0);
    CHECK_EQ(gb_rewind_memory(nullptr), size_t(0));
    CHECK_EQ(gb_frame_hash_lo(nullptr), uint32_t(0));
    CHECK_EQ(gb_frame_hash_hi(nullptr), uint32_t(0));
    CHECK_EQ(gb_pcm_hash_lo(nullptr), uint32_t(0));
    CHECK_EQ(gb_pcm_hash_hi(nullptr), uint32_t(0));
    CHECK_EQ(gb_rewind_hash_lo(nullptr), uint32_t(0));
    CHECK_EQ(gb_rewind_hash_hi(nullptr), uint32_t(0));
    CHECK_EQ(gb_rewind_frame_hash_lo(nullptr), uint32_t(0));
    CHECK_EQ(gb_rewind_frame_hash_hi(nullptr), uint32_t(0));
    CHECK_EQ(gb_rewind_pcm_hash_lo(nullptr), uint32_t(0));
    CHECK_EQ(gb_rewind_pcm_hash_hi(nullptr), uint32_t(0));

    CHECK_EQ(gb_load_rom(core, rom.data(), rom.size()), 1);
    CHECK_EQ(gb_rewind_length(core), 300);
    CHECK_EQ(gb_rewind_position(core), 0);
    CHECK_EQ(gb_rewind_frames(core), 1);
    CHECK_EQ(gb_rewind_set_length(core, 7), 7);
    CHECK_EQ(gb_rewind_length(core), 7);
    CHECK_EQ(gb_rewind_set_length(core, 0), 1);
    CHECK_EQ(gb_rewind_length(core), 1);
    CHECK_EQ(gb_rewind_set_length(core, 5000), 1800);
    CHECK_EQ(gb_rewind_length(core), 1800);
    CHECK_EQ(gb_rewind_set_length(core, 7), 7);
    setup_apu_core(core);

    constexpr int kFrames = 10;
    std::vector<uint64_t> frame_hash(static_cast<size_t>(kFrames));
    std::vector<uint64_t> pcm_hash(static_cast<size_t>(kFrames));
    std::vector<uint64_t> state_hash(static_cast<size_t>(kFrames));
    size_t min_with_audio = SIZE_MAX, max_with_audio = 0;
    for (int i = 0; i < kFrames; ++i) {
        frame_writes_core(core, i);
        gb_clear_audio(core);
        CHECK(gb_run_frame_raw(core) > 0);
        CHECK(gb_audio_frames(core) > 0);
        const size_t with_audio = gb_save_state(core, nullptr, 0);
        if (with_audio < min_with_audio) min_with_audio = with_audio;
        if (with_audio > max_with_audio) max_with_audio = with_audio;
        const size_t nbytes = gb_audio_frames(core) * 2 * sizeof(int16_t);
        const int16_t* pcm = gb_audio_data(core);
        const uint32_t* fb = gb_framebuffer(core);
        frame_hash[size_t(i)] = hash_lo_hi(core, true, false);
        pcm_hash[size_t(i)] = hash_lo_hi(core, false, false);
        state_hash[size_t(i)] = rewind_hash_core(core);
        CHECK_EQ(frame_hash[size_t(i)], fnv1a64(fb, size_t(160 * 144) * sizeof(uint32_t)));
        CHECK_EQ(pcm_hash[size_t(i)], fnv1a64(pcm, nbytes));
        gb_clear_audio(core);
    }
    // Length 7 -> 8 snapshots (frames 3..10).
    CHECK_EQ(gb_rewind_frames(core), 8);
    CHECK_EQ(gb_rewind_position(core), 7);
    CHECK_EQ(gb_rewind_back_frames(core), 7);
    CHECK_EQ(gb_rewind_forward_frames(core), 0);
    CHECK(gb_rewind_memory(core) >= min_with_audio);
    CHECK(gb_rewind_memory(core) < 8 * min_with_audio);
    CHECK(gb_rewind_memory(core) <= GameBoy::kRewindMaxMemoryBytes);

    // Rewind 7 frames to frame 3 (oldest stored entry).
    CHECK_EQ(gb_rewind_back(core, 7), 7);
    CHECK_EQ(gb_rewind_position(core), 0);
    CHECK_EQ(gb_rewind_back_frames(core), 0);
    CHECK_EQ(gb_rewind_forward_frames(core), 7);
    CHECK_EQ(rewind_hash_core(core), state_hash[2]);
    CHECK_EQ(hash_lo_hi(core, true, false), frame_hash[2]);
    CHECK_EQ(hash_lo_hi(core, false, false), pcm_hash[2]);
    CHECK_EQ(hash_lo_hi(core, true, true), frame_hash[2]);
    CHECK_EQ(hash_lo_hi(core, false, true), pcm_hash[2]);
    CHECK_EQ(gb_rewind_back(core, 1), 0);
    CHECK_EQ(gb_rewind_forward(core, 99), 7);
    CHECK_EQ(gb_rewind_position(core), 7);
    CHECK_EQ(rewind_hash_core(core), state_hash[9]);
    CHECK_EQ(hash_lo_hi(core, true, false), frame_hash[9]);
    CHECK_EQ(gb_rewind_forward(core, 1), 0);

    // Back to frame 3 and replay 7 frames through the raw C API: all frame
    // and PCM hashes and the final snapshot hash must be identical.
    CHECK_EQ(gb_rewind_back(core, 7), 7);
    for (int i = 3; i < kFrames; ++i) {
        frame_writes_core(core, i);
        gb_clear_audio(core);
        CHECK(gb_run_frame_raw(core) > 0);
        const size_t nbytes = gb_audio_frames(core) * 2 * sizeof(int16_t);
        CHECK_EQ(hash_lo_hi(core, true, false), frame_hash[size_t(i)]);
        CHECK_EQ(hash_lo_hi(core, false, false), pcm_hash[size_t(i)]);
        CHECK_EQ(fnv1a64(gb_audio_data(core), nbytes), pcm_hash[size_t(i)]);
        CHECK_EQ(rewind_hash_core(core), state_hash[size_t(i)]);
        gb_clear_audio(core);
    }
    CHECK_EQ(gb_rewind_frames(core), 8);
    CHECK_EQ(gb_rewind_position(core), 7);
    CHECK_EQ(gb_rewind_forward_frames(core), 0);
    gb_destroy(core);
}

GB_TEST(round42_rewind_1800_max_capacity) {
    const std::vector<uint8_t> rom = make_rom();
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK_EQ(gb.set_rewind_length(99999), 1800);
    CHECK_EQ(gb.rewind_length(), 1800);
    const uint64_t seed_hash = gb.rewind_hash();
    constexpr int kFrames = 1800;
    uint64_t newest_frame = 0, newest_pcm = 0;
    for (int i = 0; i < kFrames; ++i) {
        gb.write(0x8000 + uint16_t(i & 15), uint8_t(i * 7 + (i >> 8)));
        gb.write(0xFF13, uint8_t(i));
        gb.write(0xFF14, uint8_t(0x86 + ((i >> 8) & 1)));
        gb.clear_audio_samples();
        gb.run_frame();
        newest_frame = gb.frame_hash();
        newest_pcm = gb.pcm_hash();
    }
    CHECK_EQ(gb.rewind_frames(), kFrames + 1);
    CHECK_EQ(gb.rewind_position(), kFrames);
    CHECK_EQ(gb.rewind_back_frames(), kFrames);
    CHECK_EQ(gb.rewind_forward_frames(), 0);
    CHECK(newest_frame != 0);
    CHECK(newest_pcm != 0);
    const uint64_t newest_state = gb.rewind_hash();
    // Round 43: the 1801-entry ring is stored as delta pages and stays
    // below the hard 192 MiB cap (measured value pinned in test_round43 and
    // the README).
    CHECK(gb.rewind_memory_bytes() <= GameBoy::kRewindMaxMemoryBytes);
    CHECK(gb.rewind_memory_bytes() < size_t(540000000));
    CHECK_EQ(gb.rewind_back(1800), 1800);
    CHECK_EQ(gb.rewind_position(), 0);
    CHECK_EQ(gb.rewind_back_frames(), 0);
    CHECK_EQ(gb.rewind_forward_frames(), 1800);
    CHECK_EQ(gb.rewind_hash(), seed_hash);
    CHECK(gb.rewind_back(1) == 0);
    CHECK_EQ(gb.rewind_forward(1800), 1800);
    CHECK_EQ(gb.rewind_position(), 1800);
    CHECK_EQ(gb.rewind_hash(), newest_state);
    CHECK_EQ(gb.frame_hash(), newest_frame);
    CHECK_EQ(gb.pcm_hash(), newest_pcm);
    CHECK_EQ(gb.rewind_forward(1), 0);
}

GB_TEST(round42_model_values_rechecked) {
    const std::vector<uint8_t> cgb_rom = make_rom(true);
    const std::vector<uint8_t> dmg_rom = make_rom(false);
    std::string error;

    // 1. CGB HALT wake: MODEL VALUE +1 M-cycle (24 T) before the 20-T
    // dispatch; DMG stays at 20 T. Sources rechecked in round 42: TCAGBD
    // 3.4 (20 T dispatch + 4 T extra in HALT mode), SameBoy GB_cpu_run
    // (CGB halted step 4 T vs DMG 2+2 T), Mesen GbCpu::ProcessNextCycleStart
    // (CGB IRQ check before ExecCpuCycle, DMG after 1 master cycle), Mooneye
    // halt_ime1_timing2-GS only pass/fail (DMG pass, CGB fail). No source
    // gives a measured exact CGB T-cycle count.
    for (int mode = 0; mode < 2; ++mode) {
        const bool cgb = mode == 0;
        GameBoy gb;
        load_gb_code(gb, cgb ? cgb_rom : dmg_rom, {0x76, 0x3C, 0x00}, error);
        CHECK_EQ(gb.hardware_cgb(), cgb);
        gb.write(0xFFFF, 0x04);  // IE timer
        gb.write(0xFF0F, 0x00);
        gb.write(0xFF07, 0x00);  // timer off: IF is set by the test only
        gb.cpu().ime = true;
        CHECK_EQ(gb.step_instruction(), 4);  // HALT
        CHECK(gb.cpu().halted);
        CHECK_EQ(int(gb.cpu().pc), 0xC001);
        gb.write(0xFF0F, 0x04);  // pending timer flag while halted
        CHECK_EQ(gb.step_instruction(), cgb ? 24 : 20);
        CHECK(!gb.cpu().halted);
        CHECK(!gb.cpu().ime);
        CHECK_EQ(int(gb.cpu().pc), 0x0050);  // timer interrupt vector
        CHECK_EQ(int(gb.read(0xFFFD)), 0xC0);
        CHECK_EQ(int(gb.read(0xFFFC)), 0x01);  // return after HALT
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0x00);  // IF bit acknowledged
    }

    // 2. CGB STOP + pending interrupt + IME=0 + KEY1.0=1: MODEL VALUE follows
    // SameBoy stop() (Pan Docs STOP chart: "glitches non-deterministically"):
    // 1-byte STOP (no padding fetch, PC+1), DIV reset, speed flip, KEY1=0,
    // no pause, pending IF not dispatched, padding byte runs as next opcode.
    {
        GameBoy gb;
        load_gb_code(gb, cgb_rom, {0x10, 0x00, 0x3C}, error);
        CHECK(gb.hardware_cgb());
        gb.write(0xFF07, 0x05);
        for (int i = 0; i < 64; ++i) gb.tick();
        CHECK(gb.timer().system_counter() > 0);
        gb.write(0xFFFF, 0x04);
        gb.write(0xFF0F, 0x04);
        gb.write(0xFF4D, 0x01);
        gb.cpu().ime = false;
        CHECK_EQ(gb.step_instruction(), 4);  // 1-byte STOP
        CHECK_EQ(int(gb.cpu().pc), 0xC001);
        CHECK(!gb.stop_waiting());
        CHECK(!gb.stop_halted());
        CHECK(!gb.cpu().halted);
        CHECK(gb.double_speed());
        CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0x04);
        CHECK_EQ(gb.step_instruction(), 4);  // padding NOP
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
        CHECK_EQ(gb.step_instruction(), 4);  // INC A at double speed
        CHECK_EQ(int(gb.cpu().a), 1);
        CHECK_EQ(int(gb.cpu().pc), 0xC003);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0x04);
    }

    // 3. Undefined-opcode lock: MODEL VALUE 4-T wedge steps, no bus access,
    // no dispatch; IE and CPU registers stay untouched (Pan Docs/sonoSooS,
    // gbdev table; SameBoy/Mesen differ on IE handling).
    {
        GameBoy gb;
        load_gb_code(gb, dmg_rom, {0xD3, 0x3C}, error);
        gb.write(0xFFFF, 0x1F);
        gb.write(0xFF0F, 0x00);
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(gb.cpu().locked);
        CHECK_EQ(int(gb.cpu().pc), 0xC001);
        CHECK_EQ(int(gb.read(0xFFFF)), 0x1F);
        gb.write(0xFF0F, 0x1F);
        for (int i = 0; i < 4; ++i) {
            CHECK_EQ(gb.step_instruction(), 4);
            CHECK(gb.cpu().locked);
            CHECK_EQ(int(gb.cpu().pc), 0xC001);
            CHECK_EQ(int(gb.read(0xFFFF)), 0x1F);
        }
    }
}
