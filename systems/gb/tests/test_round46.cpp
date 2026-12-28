// Round 46: named timing model constants, 524-kHz CGB double-speed link with
// a DMG partner, 1800-frame delta-rewind roundtrip (frame hash identical,
// memory well under 150 MB) and misuse tests for truncated deltas/states.
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/serial.hpp"
#include "test_framework.hpp"

using namespace polycore::gb;

namespace {

std::vector<uint8_t> make_rom(bool cgb = false) {
    std::vector<uint8_t> rom(32768, 0);
    rom[0x100] = 0xC3;
    rom[0x101] = 0x50;
    rom[0x102] = 0x01;
    rom[0x150] = 0x18;
    rom[0x151] = 0xFE;
    const char* title = "POLYCORE R46";
    for (size_t i = 0; i < 12; ++i) rom[0x134 + i] = uint8_t(title[i]);
    rom[0x143] = cgb ? 0x80 : 0x00;
    rom[0x147] = 0x00;
    rom[0x148] = 0x00;
    rom[0x149] = 0x00;
    uint8_t sum = 0;
    for (int a = 0x134; a <= 0x14C; ++a) sum = uint8_t(sum - rom[size_t(a)] - 1);
    rom[0x14D] = sum;
    return rom;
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

void setup_apu(GameBoy& gb) {
    gb.write(0xFF26, 0x00);
    gb.write(0xFF26, 0x80);
    gb.write(0xFF24, 0x77);
    gb.write(0xFF25, 0xFF);
    gb.write(0xFF14, 0x86);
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

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

void enter_double_speed(GameBoy& gb) {
    gb.write(0xFF4D, 0x01);
    gb.cpu_stop();
    finish_stop_wait(gb);
}

bool find_gb27(const std::vector<uint8_t>& blob, uint32_t& len, uint32_t& ver) {
    if (blob.size() < 40) return false;
    const size_t end = blob.size() - 12;
    for (size_t i = end - 12;; --i) {
        if (std::memcmp(blob.data() + i, "GB27", 4) == 0) {
            uint32_t v = 0, l = 0;
            std::memcpy(&v, blob.data() + i + 4, 4);
            std::memcpy(&l, blob.data() + i + 8, 4);
            if (v >= 1 && v <= 12 && i + 12 + size_t(l) == end) {
                len = l;
                ver = v;
                return true;
            }
        }
        if (i <= 16) break;
    }
    return false;
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. Named timing model constants and the behaviour they pin (MODEL.md).
// ---------------------------------------------------------------------------
GB_TEST(round46_timing_model_constants_and_behaviour) {
    // Round 46 named constants with source comments in cpu.hpp / serial.hpp.
    CHECK_EQ(CPU::kHaltWakeDispatchMCycles, 5);
    CHECK_EQ(CPU::kHaltWakeExtraMCyclesDmg, 0);
    CHECK_EQ(CPU::kHaltWakeExtraMCyclesCgb, 1);
    CHECK_EQ(CPU::kHaltWakeTotalTCyclesDmg, 20);
    CHECK_EQ(CPU::kHaltWakeTotalTCyclesCgb, 24);
    CHECK_EQ(CPU::kIllegalLockStepTCycles, 4);
    CHECK_EQ(CPU::kIllegalLockStepMCycles, 1);
    CHECK_EQ(CPU::kStopPendingSpeedSwitchOpcodeBytes, 1);
    CHECK_EQ(CPU::kStopPendingSpeedSwitchPauseMCycles, 0);
    CHECK_EQ(CPU::kStopNormalOpcodeBytes, 2);
    CHECK_EQ(Serial::kDefaultLinkDelay, 8);
    CHECK_EQ(GameBoy::kSpeedSwitchPauseMCycles, 32770);

    const std::vector<uint8_t> cgb_rom = make_rom(true);
    const std::vector<uint8_t> dmg_rom = make_rom(false);
    std::string error;

    // CGB HALT wake = 24 T (model), DMG = 20 T.
    for (int mode = 0; mode < 2; ++mode) {
        const bool cgb = mode == 0;
        GameBoy gb;
        load_gb_code(gb, cgb ? cgb_rom : dmg_rom, {0x76, 0x3C, 0x00}, error);
        CHECK_EQ(gb.hardware_cgb(), cgb);
        gb.write(0xFFFF, 0x04);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFF07, 0x00);
        gb.cpu().ime = true;
        CHECK_EQ(gb.step_instruction(), 4);  // HALT
        CHECK(gb.cpu().halted);
        gb.write(0xFF0F, 0x04);
        CHECK_EQ(gb.step_instruction(), cgb ? CPU::kHaltWakeTotalTCyclesCgb
                                           : CPU::kHaltWakeTotalTCyclesDmg);
        CHECK_EQ(int(gb.cpu().pc), 0x0050);
    }

    // Illegal opcode lock: 4 T per wedged step, no bus/IRQ activity.
    {
        GameBoy gb;
        load_gb_code(gb, dmg_rom, {0xD3, 0x3C}, error);
        gb.write(0xFFFF, 0x1F);
        gb.write(0xFF0F, 0x00);
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(gb.cpu().locked);
        gb.write(0xFF0F, 0x1F);
        for (int i = 0; i < 4; ++i) {
            CHECK_EQ(gb.step_instruction(), CPU::kIllegalLockStepTCycles);
            CHECK(gb.cpu().locked);
            CHECK_EQ(int(gb.cpu().pc), 0xC001);
        }
    }

    // CGB STOP pending + IME=0 + KEY1.0=1: 1-byte STOP, no pause, speed flips.
    {
        GameBoy gb;
        load_gb_code(gb, cgb_rom, {0x10, 0x00, 0x3C}, error);
        gb.write(0xFF07, 0x05);
        for (int i = 0; i < 64; ++i) gb.tick();
        gb.write(0xFFFF, 0x04);
        gb.write(0xFF0F, 0x04);
        gb.write(0xFF4D, 0x01);
        gb.cpu().ime = false;
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK_EQ(int(gb.cpu().pc), 0xC001);  // 1-byte STOP (model constant)
        CHECK(!gb.stop_waiting());
        CHECK(!gb.stop_halted());
        CHECK(gb.double_speed());
        CHECK_EQ(CPU::kStopPendingSpeedSwitchPauseMCycles, 0);
        // The padding byte is the next opcode.
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
    }
}

// ---------------------------------------------------------------------------
// 2. Link cable: CGB fast clock at 262144 Hz reaches a DMG partner; the
//    double-speed 524288 Hz case stays pending on the DMG side (deterministic
//    Pan Docs/GBP-Manual model value) and does not silently mis-clock it.
// ---------------------------------------------------------------------------
GB_TEST(round46_link_524k_cgb_double_speed_with_dmg_partner) {
    const std::vector<uint8_t> cgb_rom = make_rom(true);
    const std::vector<uint8_t> dmg_rom = make_rom(false);
    std::string error;

    // 262144 Hz (CGB fast, normal speed) with the default 8-T cable delay:
    // both sides exchange the bytes, DMG finishes one M-cycle after the CGB.
    {
        GameBoy cgb, dmg;
        CHECK_MSG(cgb.load_rom(cgb_rom, &error), error);
        CHECK_MSG(dmg.load_rom(dmg_rom, &error), error);
        CHECK(cgb.is_cgb());
        CHECK(!dmg.is_cgb());
        cgb.write(0xFF0F, 0x00);
        dmg.write(0xFF0F, 0x00);
        cgb.connect_serial(dmg);
        CHECK_EQ(cgb.serial_cable_delay(), Serial::kDefaultLinkDelay);
        CHECK_EQ(dmg.serial_cable_delay(), Serial::kDefaultLinkDelay);
        cgb.write(0xFF01, 0x9A);
        dmg.write(0xFF01, 0x2B);
        dmg.write(0xFF02, 0x80);  // external clock
        cgb.write(0xFF02, 0x83);  // internal + CGB fast clock
        for (int i = 0; i < 32; ++i) {
            cgb.tick();
            dmg.tick();
        }
        CHECK(!cgb.serial().transferring());
        CHECK(dmg.serial().transferring());  // 8-T delay: still one M behind
        dmg.tick();
        CHECK(!dmg.serial().transferring());
        CHECK_EQ(int(cgb.read(0xFF01)), 0x2B);
        CHECK_EQ(int(dmg.read(0xFF01)), 0x9A);
        CHECK_EQ(int(cgb.serial_log().size()), 1);
        CHECK_EQ(int(dmg.serial_log().size()), 1);
        CHECK_EQ(int(dmg.read(0xFF0F) & 0x08), 0x08);
    }

    // 524288 Hz (CGB fast + double speed): Pan Docs gives the DMG external
    // clock limit as 500 kHz, the Game Boy Programming Manual recommends
    // 500/256 kHz and only warns about corrupted data. PolyCore model: the
    // DMG partner is not clocked, stays pending, the CGB master completes
    // with 0xFF input. This test keeps that fallback from silently breaking.
    {
        GameBoy fast, dmg;
        CHECK_MSG(fast.load_rom(cgb_rom, &error), error);
        enter_double_speed(fast);
        CHECK(fast.double_speed());
        CHECK_MSG(dmg.load_rom(dmg_rom, &error), error);
        fast.write(0xFF0F, 0x00);
        dmg.write(0xFF0F, 0x00);
        fast.connect_serial(dmg);
        fast.write(0xFF01, 0xC3);
        dmg.write(0xFF01, 0x5A);
        dmg.write(0xFF02, 0x80);
        fast.write(0xFF02, 0x83);  // internal + fast clock at double speed
        CHECK(fast.serial().internal_clock());
        CHECK(dmg.serial().external_clock_pending());
        for (int i = 0; i < 32; ++i) {
            fast.tick();
            dmg.tick();
        }
        CHECK(!fast.serial().transferring());
        CHECK(dmg.serial().transferring());
        CHECK(dmg.serial().external_clock_pending());
        CHECK_EQ(int(fast.read(0xFF01)), 0xFF);
        CHECK_EQ(int(dmg.read(0xFF01)), 0x5A);
        CHECK_EQ(int(fast.serial_log().size()), 1);
        CHECK_EQ(int(fast.serial_log()[0]), 0xC3);
        CHECK_EQ(int(dmg.serial_log().size()), 0);
        CHECK_EQ(int(fast.read(0xFF0F) & 0x08), 0x08);
        CHECK_EQ(int(dmg.read(0xFF0F) & 0x08), 0x00);
        // The DMG port is still armed and usable after the CGB disconnects.
        fast.disconnect_serial();
        CHECK(dmg.serial().transferring());
        dmg.write(0xFF02, 0x00);  // abort, then restart with the DMG clock
        dmg.write(0xFF02, 0x81);
        for (int i = 0; i < 1024; ++i) dmg.tick();  // 8 bits x 128 M-cycles
        CHECK(!dmg.serial().transferring());
        CHECK_EQ(int(dmg.serial_log().size()), 1);
    }

    // CGB double-speed 524288 Hz to another CGB still works (no DMG present).
    {
        GameBoy master, slave;
        CHECK_MSG(master.load_rom(cgb_rom, &error), error);
        CHECK_MSG(slave.load_rom(cgb_rom, &error), error);
        enter_double_speed(master);
        enter_double_speed(slave);
        master.write(0xFF0F, 0x00);
        slave.write(0xFF0F, 0x00);
        master.connect_serial(slave);
        master.write(0xFF01, 0xA6);
        slave.write(0xFF01, 0x39);
        slave.write(0xFF02, 0x80);
        master.write(0xFF02, 0x83);
        for (int i = 0; i < 32; ++i) {
            master.tick();
            slave.tick();
        }
        master.tick();
        slave.tick();
        CHECK(!master.serial().transferring());
        CHECK(!slave.serial().transferring());
        CHECK_EQ(int(master.read(0xFF01)), 0x39);
        CHECK_EQ(int(slave.read(0xFF01)), 0xA6);
    }
}

// ---------------------------------------------------------------------------
// 3. Rewind roundtrip: 1800 frames forward, 1800 back and 1800 forward again
//    with identical screen (frame) hashes, and measured delta memory far
//    below the 150 MB target (full copies would be ~543 MB for this ROM).
// ---------------------------------------------------------------------------
GB_TEST(round46_rewind_1800_roundtrip_hash_and_memory) {
    const std::vector<uint8_t> rom = make_rom(false);
    std::string error;
    GameBoy gb;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK_EQ(gb.set_rewind_length(1800), 1800);
    // The rewind seed is the state right after load_rom(); capture it before
    // the APU setup writes so rewind_back(1800) can compare byte-for-byte.
    const uint64_t seed_hash = gb.rewind_hash();
    const std::vector<uint8_t> seed_state = gb.save_state();
    setup_apu(gb);
    const size_t full_size = seed_state.size();
    CHECK(full_size > 200000);

    std::vector<uint64_t> frame_hashes(1800, 0);
    std::vector<uint64_t> pcm_hashes(1800, 0);
    for (int i = 0; i < 1800; ++i) {
        frame_writes(gb, i);
        gb.clear_audio_samples();
        gb.run_frame();
        frame_hashes[size_t(i)] = gb.frame_hash();
        pcm_hashes[size_t(i)] = gb.pcm_hash();
        CHECK(gb.rewind_memory_bytes() <= GameBoy::kRewindMaxMemoryBytes);
    }
    const size_t measured_bytes = gb.rewind_memory_bytes();
    const uint64_t newest_frame = gb.frame_hash();
    const uint64_t newest_pcm = gb.pcm_hash();
    const uint64_t newest_hash = gb.rewind_hash();
    const std::vector<uint8_t> newest_state = gb.save_state();
    CHECK_EQ(gb.rewind_frames(), 1801);
    CHECK_EQ(gb.rewind_position(), 1800);
    CHECK_EQ(gb.rewind_back_frames(), 1800);

    // Target: delta ring stays under 150 MB for 1800 frames (the old
    // full-snapshot layout would hold 1800 * full_size bytes, ~543 MB here).
    CHECK(measured_bytes < size_t(150) * 1024 * 1024);
    CHECK(measured_bytes < size_t(1800) * full_size);
    // Measured round 46 with a full-palette screen change + audio each frame:
    // 33,666,949 B vs 543,938,400 B for 1800 full copies (>10x smaller).
    CHECK(measured_bytes < size_t(1800) * full_size / 10);

    // 1800 frames back: seed state byte-identical, hashes at the seed.
    CHECK_EQ(gb.rewind_back(1800), 1800);
    CHECK_EQ(gb.rewind_position(), 0);
    CHECK_EQ(gb.rewind_hash(), seed_hash);
    CHECK_EQ(gb.frame_hash(), uint64_t(0));
    CHECK_EQ(gb.pcm_hash(), uint64_t(0));
    CHECK(gb.save_state() == seed_state);

    // 1800 frames forward: newest screen/PCM/snapshot hashes identical.
    CHECK_EQ(gb.rewind_forward(1800), 1800);
    CHECK_EQ(gb.rewind_position(), 1800);
    CHECK_EQ(gb.rewind_hash(), newest_hash);
    CHECK_EQ(gb.frame_hash(), newest_frame);
    CHECK_EQ(gb.pcm_hash(), newest_pcm);
    CHECK_EQ(gb.rewind_frame_hash(), newest_frame);
    CHECK_EQ(gb.rewind_pcm_hash(), newest_pcm);
    CHECK(gb.save_state() == newest_state);

    // Step back across a keyframe/delta boundary and check the screen hash
    // recorded for that frame.
    CHECK_EQ(gb.rewind_back(4), 4);
    CHECK_EQ(gb.frame_hash(), frame_hashes[1795]);
    CHECK_EQ(gb.pcm_hash(), pcm_hashes[1795]);
    CHECK_EQ(gb.rewind_forward(4), 4);
    CHECK_EQ(gb.frame_hash(), newest_frame);
    CHECK(gb.save_state() == newest_state);
}

// ---------------------------------------------------------------------------
// 4. Misuse tests: truncated rewind deltas and truncated save-states are
//    rejected safely without changing the current machine state or cursor.
// ---------------------------------------------------------------------------
GB_TEST(round46_truncated_delta_and_state_misuse) {
    const std::vector<uint8_t> rom = make_rom(false);
    std::string error;

    // Save-state layout stays GB27 v12 / 27139 payload bytes (round 46 did
    // not change the layout; old v1-v11 states keep loading).
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        const std::vector<uint8_t> blob = gb.save_state();
        uint32_t len = 0, ver = 0;
        CHECK(find_gb27(blob, len, ver));
        CHECK_EQ(ver, 12u);
        CHECK_EQ(len, 27139u);

        // Truncated save-states (including a cut through the v10 tail) are
        // rejected and leave the machine untouched.
        setup_apu(gb);
        for (int i = 0; i < 3; ++i) {
            frame_writes(gb, i);
            gb.clear_audio_samples();
            gb.run_frame();
        }
        const std::vector<uint8_t> before = gb.save_state();
        const size_t cuts[] = {before.size() - 1, before.size() - 16,
                               before.size() / 2, size_t(20), size_t(0)};
        for (size_t cut : cuts) {
            std::vector<uint8_t> bad(before.begin(),
                                     before.begin() + std::ptrdiff_t(cut));
            CHECK(!gb.load_state(bad, &error));
            CHECK(gb.save_state() == before);
        }
    }

    // Truncated delta in the rewind ring: forward/back over the cut delta
    // fails cleanly, the cursor, current state and hashes stay unchanged.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        CHECK_EQ(gb.set_rewind_length(8), 8);
        setup_apu(gb);
        for (int i = 0; i < 6; ++i) {
            frame_writes(gb, i);
            gb.clear_audio_samples();
            gb.run_frame();
        }
        CHECK_EQ(gb.rewind_frames(), 7);
        CHECK_EQ(gb.rewind_entry_delta_size(0), size_t(0));  // seed keyframe
        const size_t delta6 = gb.rewind_entry_delta_size(6);
        const size_t delta3 = gb.rewind_entry_delta_size(3);
        CHECK(delta6 > 0);
        CHECK(delta3 > 0);
        CHECK_EQ(gb.rewind_entry_delta_size(-1), size_t(0));
        CHECK_EQ(gb.rewind_entry_delta_size(99), size_t(0));

        // Invalid arguments.
        CHECK(!gb.rewind_truncate_delta(0, 0));     // keyframe
        CHECK(!gb.rewind_truncate_delta(99, 0));    // out of range
        CHECK(!gb.rewind_truncate_delta(-1, 0));
        CHECK(!gb.rewind_truncate_delta(6, delta6 + 1));

        // Cut the newest delta in half, walk back to the seed (does not need
        // entry 6), then try to walk forward over the cut delta.
        CHECK(gb.rewind_truncate_delta(6, delta6 / 2));
        CHECK_EQ(gb.rewind_entry_delta_size(6), delta6 / 2);
        const uint64_t newest_hash = gb.rewind_hash();
        CHECK_EQ(gb.rewind_back(6), 6);
        CHECK_EQ(gb.rewind_position(), 0);
        const uint64_t seed_hash = gb.rewind_hash();
        const std::vector<uint8_t> seed_state = gb.save_state();
        CHECK_EQ(gb.rewind_forward(6), 0);  // rejected, not a partial jump
        CHECK_EQ(gb.rewind_position(), 0);
        CHECK_EQ(gb.rewind_hash(), seed_hash);
        CHECK(gb.save_state() == seed_state);

        // Cut an intermediate delta down to 3 bytes (inside the run header):
        // reaching entries after it fails, entries before it still work.
        CHECK(gb.rewind_truncate_delta(3, 3));
        CHECK_EQ(gb.rewind_entry_delta_size(3), size_t(3));
        CHECK_EQ(gb.rewind_forward(3), 0);
        CHECK_EQ(gb.rewind_position(), 0);
        CHECK_EQ(gb.rewind_hash(), seed_hash);
        CHECK(gb.save_state() == seed_state);
        CHECK_EQ(gb.rewind_back(1), 0);
        CHECK_EQ(gb.rewind_position(), 0);
        CHECK_EQ(gb.rewind_hash(), seed_hash);
        (void)newest_hash;

        // A fresh ring after load_state() works again (no stuck state).
        CHECK(gb.load_state(gb.save_state(), &error));
        CHECK_EQ(gb.rewind_frames(), 1);
        CHECK_EQ(gb.rewind_position(), 0);
    }
}
