// Round 20: link cable over a 2-port ring (60+ frames of full-duplex bytes,
// bit accuracy, cable-delay offset, clock polarity/role swap, partner off
// mid-transfer), CPU STOP/HALT wake-up by timer and serial port (low-power
// STOP freezes the internal serial clock; only external-clock SIO keeps
// shifting, round 40), and CGB normal/double speed switching at the exact
// boundary points.
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <initializer_list>
#include <string>
#include <utility>
#include <vector>

#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/serial.hpp"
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

int ppu_pos(const GameBoy& gb) {
    return gb.ppu().line() * 456 + gb.ppu().dot();
}

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

struct GbCpuFixture {
    GameBoy gb;

    bool load(const std::vector<uint8_t>& rom, std::initializer_list<uint8_t> code,
              uint16_t pc = 0xC000) {
        std::string err;
        if (!gb.load_rom(rom, &err)) return false;
        gb.ppu().write_reg(0x40, 0x00);  // LCD off unless a test enables it
        gb.write(0xFF00, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFFFF, 0x00);
        uint16_t a = pc;
        for (uint8_t b : code) gb.write(a++, b);
        CPU& c = gb.cpu();
        c.pc = pc;
        c.sp = 0xFFFE;
        c.a = 0;
        c.ime = false;
        c.ei_pending = false;
        c.halted = false;
        c.halt_bug = false;
        c.stop_halt = false;
        c.stop_wait = 0;
        return true;
    }
};

struct LinkByte {
    uint8_t sent = 0;
    uint8_t received = 0;
};

struct LinkCapture {
    std::vector<LinkByte> bytes;
};

void capture_link(void* user, uint8_t sent, uint8_t received) {
    static_cast<LinkCapture*>(user)->bytes.push_back({sent, received});
}

Serial::Callbacks capture_callbacks(LinkCapture* capture) {
    Serial::Callbacks callbacks;
    callbacks.user = capture;
    callbacks.on_transfer = capture_link;
    return callbacks;
}

uint8_t master_stream_tx(uint32_t index) {
    return uint8_t(0x40u + index * 0x1Du);
}

uint8_t slave_stream_tx(uint32_t index) {
    return uint8_t(0x9Eu + index * 0x3Bu);
}

uint16_t read16(GameBoy& gb, uint16_t addr) {
    return uint16_t(gb.read(addr) | (uint16_t(gb.read(uint16_t(addr + 1))) << 8));
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. Link cable: 2-core ring, 60+ frames full duplex, bit accuracy
// ---------------------------------------------------------------------------

GB_TEST(round20_link_ring_stream_exchange_60_frames) {
    const std::vector<uint8_t> master_rom = read_file(rom_dir() + "/link_stream_master.gb");
    const std::vector<uint8_t> slave_rom = read_file(rom_dir() + "/link_stream_slave.gb");
    CHECK_MSG(!master_rom.empty(), "run `make roms` first (link_stream_master.gb missing)");
    CHECK_MSG(!slave_rom.empty(), "run `make roms` first (link_stream_slave.gb missing)");
    if (master_rom.empty() || slave_rom.empty()) return;

    GameBoy master, slave;
    std::string error;
    CHECK_MSG(master.load_rom(master_rom, &error), error);
    CHECK_MSG(slave.load_rom(slave_rom, &error), error);
    LinkCapture master_capture, slave_capture;
    master.set_serial_callbacks(capture_callbacks(&master_capture));
    slave.set_serial_callbacks(capture_callbacks(&slave_capture));

    // Couple both cores in a 2-port ring (port 0 <-> port 1) with the default
    // cable delay. Master drives the clock (SC.0 = 1), slave listens (SC.0 = 0).
    GameBoy::connect_serial_ring({&master, &slave});
    CHECK_EQ(master.serial_cable_delay(), Serial::kDefaultLinkDelay);
    CHECK_EQ(slave.serial_cable_delay(), Serial::kDefaultLinkDelay);

    const uint64_t target_cycles = uint64_t(GameBoy::kCyclesPerFrame) * 60;
    uint64_t master_cycles = 0;
    uint64_t slave_cycles = 0;
    int guard = 0;
    bool checkpoint = false;
    while (guard++ < 6000000) {
        master_cycles += uint64_t(master.step_instruction());
        slave_cycles += uint64_t(slave.step_instruction());
        if (master_cycles >= target_cycles && slave_cycles >= target_cycles) {
            // Stop at a clean transfer boundary: both sides finished the same
            // number of bytes and are armed for the next one.
            const uint16_t mc = read16(master, 0xC000);
            const uint16_t sc = read16(slave, 0xC000);
            if (mc == sc && mc > 0 && master.read(0xC004) == 0 && slave.read(0xC004) == 0 &&
                master.serial().transferring() && slave.serial().transferring()) {
                checkpoint = true;
                break;
            }
        }
    }
    CHECK(guard < 6000000);
    CHECK(checkpoint);
    CHECK(master_cycles >= target_cycles);
    CHECK(slave_cycles >= target_cycles);
    CHECK(master_cycles / uint64_t(GameBoy::kCyclesPerFrame) >= 60);
    CHECK(slave_cycles / uint64_t(GameBoy::kCyclesPerFrame) >= 60);

    const uint32_t count = read16(master, 0xC000);
    CHECK_EQ(uint32_t(read16(slave, 0xC000)), count);
    CHECK_MSG(count >= 500, "only " + std::to_string(count) +
                                " bytes in 60 frames (expected >= 500)");
    CHECK_EQ(int(master.read(0xC002)), 0);  // in-ROM mismatch counter
    CHECK_EQ(int(slave.read(0xC002)), 0);
    CHECK_EQ(int(master.read(0xC003)), int(slave_stream_tx(count - 1)));
    CHECK_EQ(int(slave.read(0xC003)), int(master_stream_tx(count - 1)));
    CHECK_EQ(int(master.read(0xC005)), int(master_stream_tx(count)));
    CHECK_EQ(int(slave.read(0xC005)), int(slave_stream_tx(count)));
    CHECK_EQ(int(master.read(0xC006)), int(slave_stream_tx(count)));
    CHECK_EQ(int(slave.read(0xC006)), int(master_stream_tx(count)));

    CHECK_EQ(master.serial_log().size(), size_t(count));
    CHECK_EQ(slave.serial_log().size(), size_t(count));
    CHECK_EQ(master_capture.bytes.size(), size_t(count));
    CHECK_EQ(slave_capture.bytes.size(), size_t(count));
    int bad = 0;
    for (uint32_t i = 0; i < count; ++i) {
        const uint8_t m_tx = master_stream_tx(i);
        const uint8_t s_tx = slave_stream_tx(i);
        if (master.serial_log()[i] != m_tx || slave.serial_log()[i] != s_tx) ++bad;
        if (master_capture.bytes[i].sent != m_tx ||
            master_capture.bytes[i].received != s_tx) ++bad;
        if (slave_capture.bytes[i].sent != s_tx ||
            slave_capture.bytes[i].received != m_tx) ++bad;
    }
    CHECK_EQ(bad, 0);
    // Clock polarity: the master still owns the internal clock, the slave is
    // armed on external clock for the next byte.
    CHECK(master.serial().internal_clock());
    CHECK(slave.serial().external_clock_pending());
    CHECK(!slave.serial().internal_clock());
}

// ---------------------------------------------------------------------------
// 2. Link cable ring: callable delay offset, clock polarity and role swap
// ---------------------------------------------------------------------------

GB_TEST(round20_link_ring_delay_and_clock_polarity) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    std::string error;

    GameBoy a, b;
    CHECK_MSG(a.load_rom(rom, &error), error);
    CHECK_MSG(b.load_rom(rom, &error), error);
    GameBoy::connect_serial_ring({&a, &b});
    CHECK_EQ(a.serial_cable_delay(), Serial::kDefaultLinkDelay);
    CHECK_EQ(b.serial_cable_delay(), Serial::kDefaultLinkDelay);
    CHECK_EQ(Serial::kDefaultLinkDelay, 8);
    a.write(0xFF0F, 0x00);
    b.write(0xFF0F, 0x00);

    // A = clock master (internal, SC.0 = 1), B = external clock (SC.0 = 0).
    a.write(0xFF01, 0xA5);
    b.write(0xFF01, 0x5A);
    CHECK_EQ(int(a.read(0xFF02) & 0x03), 0x02);  // post-boot SC: bit1 reads 1, bit0 = external
    b.write(0xFF02, 0x80);
    a.write(0xFF02, 0x81);
    CHECK(a.serial().internal_clock());
    CHECK(!a.serial().external_clock_pending());
    CHECK(b.serial().external_clock_pending());
    CHECK(!b.serial().internal_clock());
    CHECK_EQ(int(a.read(0xFF02) & 0x81), 0x81);
    CHECK_EQ(int(b.read(0xFF02) & 0x81), 0x80);

    // External-clock polarity: B alone never produces clock edges, so it stays
    // armed with its SB untouched no matter how long it ticks.
    for (int i = 0; i < 2000; ++i) b.tick();
    CHECK(b.serial().transferring());
    CHECK_EQ(int(b.read(0xFF01)), 0x5A);
    CHECK_EQ(b.serial_log().size(), size_t(0));
    CHECK_EQ(int(b.read(0xFF0F) & 0x08), 0x00);

    // Lockstep ticks (one M-cycle = 4 T): A shifts the first bit at M-cycle
    // 128 (512 T / 4) and reads B's MSB (0) immediately; B gets the edge
    // 8 T (two M-cycles) later and shifts in A's MSB (1).
    for (int i = 0; i < 128; ++i) {
        a.tick();
        b.tick();
    }
    CHECK(a.serial().transferring());
    CHECK(b.serial().transferring());
    CHECK_EQ(int(a.read(0xFF01)), 0x4A);  // 0xA5 << 1 | 0
    CHECK_EQ(int(b.read(0xFF01)), 0x5A);  // no edge delivered yet
    a.tick();
    b.tick();
    CHECK_EQ(int(a.read(0xFF01)), 0x4A);
    CHECK_EQ(int(b.read(0xFF01)), 0xB5);  // 0x5A << 1 | 1

    // Up to the master's final bit at M-cycle 1024 (4096 T): A completes, B's
    // last clock edge is still on the cable (8 T delay).
    for (int i = 129; i < 1024; ++i) {
        a.tick();
        b.tick();
    }
    CHECK(!a.serial().transferring());
    CHECK(b.serial().transferring());
    CHECK_EQ(int(a.read(0xFF01)), 0x5A);
    CHECK_EQ(a.serial_log().size(), size_t(1));
    CHECK_EQ(int(a.serial_log()[0]), 0xA5);
    CHECK_EQ(a.read(0xFF0F) & 0x08, 0x08);
    CHECK_EQ(b.serial_log().size(), size_t(0));
    CHECK_EQ(int(b.read(0xFF0F) & 0x08), 0x00);

    // One more lockstep tick delivers the delayed edge: the slave completes
    // exactly Serial::kDefaultLinkDelay = 8 T after the master clock edge.
    a.tick();
    b.tick();
    CHECK(!a.serial().transferring());
    CHECK(!b.serial().transferring());
    CHECK_EQ(int(b.read(0xFF01)), 0xA5);
    CHECK_EQ(b.serial_log().size(), size_t(1));
    CHECK_EQ(int(b.serial_log()[0]), 0x5A);
    CHECK_EQ(b.read(0xFF0F) & 0x08, 0x08);

    // Swap clock polarity: B now drives the internal clock, A waits for the
    // external clock. Both sides exchange fresh bytes with the same offset.
    a.clear_serial_log();
    b.clear_serial_log();
    a.write(0xFF0F, 0x00);
    b.write(0xFF0F, 0x00);
    a.write(0xFF01, 0x3C);
    b.write(0xFF01, 0xC3);
    a.write(0xFF02, 0x80);
    b.write(0xFF02, 0x81);
    CHECK(!a.serial().internal_clock());
    CHECK(a.serial().external_clock_pending());
    CHECK(b.serial().internal_clock());
    for (int i = 0; i < 1024; ++i) {
        a.tick();
        b.tick();
    }
    CHECK(!b.serial().transferring());
    CHECK(a.serial().transferring());
    CHECK_EQ(int(b.read(0xFF01)), 0x3C);
    // A ticks before B in the loop, so its delayed last edge arrives on its
    // second following tick (8 T = two M-cycles after B's clock edge).
    for (int i = 0; i < 2; ++i) {
        a.tick();
        b.tick();
    }
    CHECK(!a.serial().transferring());
    CHECK_EQ(int(a.read(0xFF01)), 0xC3);
    CHECK_EQ(int(b.read(0xFF01)), 0x3C);
    CHECK_EQ(int(a.serial_log()[0]), 0x3C);
    CHECK_EQ(int(b.serial_log()[0]), 0xC3);

    // Explicit zero cable delay removes the offset: both complete together.
    a.clear_serial_log();
    b.clear_serial_log();
    a.write(0xFF0F, 0x00);
    b.write(0xFF0F, 0x00);
    a.set_serial_cable_delay(0);
    b.set_serial_cable_delay(0);
    GameBoy::connect_serial_ring({&a, &b});
    CHECK_EQ(a.serial_cable_delay(), 0);
    CHECK_EQ(b.serial_cable_delay(), 0);
    a.write(0xFF01, 0x69);
    b.write(0xFF01, 0x96);
    a.write(0xFF02, 0x80);
    b.write(0xFF02, 0x81);
    for (int i = 0; i < 1024; ++i) {
        a.tick();
        b.tick();
    }
    CHECK(!a.serial().transferring());
    CHECK(!b.serial().transferring());
    CHECK_EQ(int(a.read(0xFF01)), 0x96);
    CHECK_EQ(int(b.read(0xFF01)), 0x69);
}

// ---------------------------------------------------------------------------
// 3. Link cable ring: a partner switches off mid-transfer
// ---------------------------------------------------------------------------

GB_TEST(round20_link_ring_partner_disconnect_mid_transfer) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;
    std::string error;

    // Case 1: the external-clock partner B disconnects after 3 of 8 bits.
    {
        GameBoy a, b;
        CHECK_MSG(a.load_rom(rom, &error), error);
        CHECK_MSG(b.load_rom(rom, &error), error);
        LinkCapture cap_a, cap_b;
        a.set_serial_callbacks(capture_callbacks(&cap_a));
        b.set_serial_callbacks(capture_callbacks(&cap_b));
        GameBoy::connect_serial_ring({&a, &b});
        a.write(0xFF0F, 0x00);
        b.write(0xFF0F, 0x00);
        a.write(0xFF01, 0xC3);
        b.write(0xFF01, 0x3C);
        b.write(0xFF02, 0x80);
        a.write(0xFF02, 0x81);
        // 385 lockstep M-cycles: 3 bits shifted on both sides (the third
        // delayed edge has just arrived at B).
        for (int i = 0; i < 385; ++i) {
            a.tick();
            b.tick();
        }
        CHECK(a.serial().transferring());
        CHECK(b.serial().transferring());
        CHECK_EQ(a.serial_log().size(), size_t(0));
        CHECK_EQ(b.serial_log().size(), size_t(0));
        const uint8_t master_partial = a.read(0xFF01);
        const uint8_t slave_partial = b.read(0xFF01);
        CHECK_EQ(int(master_partial), 0x19);  // 3 bits of 0x3C (001) shifted in
        CHECK_EQ(int(slave_partial), 0xE6);   // 3 bits of 0xC3 (110) shifted in

        // B switches off: the ring and all pending cable edges are dropped.
        b.disconnect_serial();
        CHECK(b.serial().external_clock_pending());
        CHECK(a.serial().internal_clock());
        CHECK_EQ(a.serial_log().size(), size_t(0));
        CHECK_EQ(b.serial_log().size(), size_t(0));

        // The surviving clock master keeps its internal clock, reads the
        // floating-high line for the remaining 5 bits and finishes normally.
        for (int i = 0; i < 1024; ++i) {
            a.tick();
            b.tick();
        }
        const uint8_t expected = uint8_t((master_partial << 5) | 0x1F);
        CHECK_EQ(expected, 0x3F);
        CHECK(!a.serial().transferring());
        CHECK_EQ(int(a.read(0xFF01)), int(expected));
        CHECK_EQ(a.serial_log().size(), size_t(1));
        CHECK_EQ(int(a.serial_log()[0]), 0xC3);
        CHECK_EQ(a.read(0xFF0F) & 0x08, 0x08);
        CHECK_EQ(cap_a.bytes.size(), size_t(1));
        CHECK_EQ(int(cap_a.bytes[0].sent), 0xC3);
        CHECK_EQ(int(cap_a.bytes[0].received), int(expected));

        // The unplugged slave hangs on external clock with its partial shift
        // register, no completion, no interrupt and no log entry.
        CHECK(b.serial().transferring());
        CHECK(b.serial().external_clock_pending());
        CHECK_EQ(int(b.read(0xFF01)), int(slave_partial));
        CHECK_EQ(b.serial_log().size(), size_t(0));
        CHECK_EQ(b.read(0xFF0F) & 0x08, 0x00);
        CHECK_EQ(cap_b.bytes.size(), size_t(0));

        // Recover: abort the slave transfer, reconnect the ring and exchange
        // a fresh byte cleanly.
        b.write(0xFF02, 0x00);
        CHECK(!b.serial().transferring());
        a.clear_serial_log();
        b.clear_serial_log();
        a.write(0xFF0F, 0x00);
        b.write(0xFF0F, 0x00);
        GameBoy::connect_serial_ring({&a, &b});
        a.write(0xFF01, 0x55);
        b.write(0xFF01, 0xAA);
        b.write(0xFF02, 0x80);
        a.write(0xFF02, 0x81);
        for (int i = 0; i < 1024; ++i) {
            a.tick();
            b.tick();
        }
        CHECK(!a.serial().transferring());
        CHECK(b.serial().transferring());
        a.tick();
        b.tick();
        CHECK(!b.serial().transferring());
        CHECK_EQ(int(a.read(0xFF01)), 0xAA);
        CHECK_EQ(int(b.read(0xFF01)), 0x55);
    }

    // Case 2: the clock master A switches off mid-transfer; its own byte still
    // finishes with 1s, the slave stays armed and never completes.
    {
        GameBoy a, b;
        CHECK_MSG(a.load_rom(rom, &error), error);
        CHECK_MSG(b.load_rom(rom, &error), error);
        GameBoy::connect_serial_ring({&a, &b});
        a.write(0xFF0F, 0x00);
        b.write(0xFF0F, 0x00);
        a.write(0xFF01, 0x96);
        b.write(0xFF01, 0x81);
        b.write(0xFF02, 0x80);
        a.write(0xFF02, 0x81);
        for (int i = 0; i < 385; ++i) {
            a.tick();
            b.tick();
        }
        const uint8_t partial = a.read(0xFF01);
        CHECK_EQ(int(partial), 0xB4);  // 3 bits of 0x81 (100) shifted in
        a.disconnect_serial();
        CHECK(a.serial().transferring());
        CHECK(b.serial().external_clock_pending());
        for (int i = 0; i < 1024; ++i) {
            a.tick();
            b.tick();
        }
        CHECK(!a.serial().transferring());
        CHECK_EQ(int(a.read(0xFF01)), int(uint8_t((partial << 5) | 0x1F)));
        CHECK_EQ(a.serial_log().size(), size_t(1));
        CHECK_EQ(int(a.serial_log()[0]), 0x96);
        CHECK(b.serial().external_clock_pending());
        CHECK_EQ(b.serial_log().size(), size_t(0));
        CHECK_EQ(int(b.read(0xFF01)), 0x0C);  // 3 bits of 0x96 (100) shifted in
    }
}

// ---------------------------------------------------------------------------
// 4. CPU halt/stop wake-up: timer and serial port
// ---------------------------------------------------------------------------

GB_TEST(round20_cpu_halt_wake_by_timer) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    // IME=0: HALT wakes on the timer interrupt flag without servicing it.
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0x76, 0x3C, 0x3C}));  // HALT; INC A; INC A
        f.gb.write(0xFFFF, 0x04);                // IE: timer
        f.gb.write(0xFF0F, 0x00);
        f.gb.write(0xFF06, 0x80);                // TMA
        f.gb.write(0xFF05, 0xFF);                // TIMA: next increment overflows
        f.gb.write(0xFF07, 0x05);                // TAC: enable + 262144 Hz
        CHECK_EQ(f.gb.step_instruction(), 4);    // HALT
        CHECK(f.gb.cpu().halted);
        CHECK_EQ(f.gb.cpu().pc, 0xC001);
        const uint16_t counter_at_halt = f.gb.timer().system_counter();
        int guard = 0;
        while ((f.gb.read(0xFF0F) & 0x04) == 0 && guard++ < 1000) {
            CHECK_EQ(f.gb.step_instruction(), 4);  // internal halt cycle
            CHECK(f.gb.cpu().halted);
            CHECK_EQ(f.gb.cpu().pc, 0xC001);
        }
        CHECK(guard < 1000);
        CHECK(guard > 0);
        // The timer kept running while the CPU was halted.
        CHECK(uint16_t(f.gb.timer().system_counter() - counter_at_halt) > 0);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x04);
        CHECK(f.gb.cpu().halted);  // flag rose during the cycle, wake comes next
        CHECK_EQ(f.gb.step_instruction(), 4);  // wake and execute INC A in one step
        CHECK(!f.gb.cpu().halted);
        CHECK_EQ(f.gb.cpu().pc, 0xC002);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x04);  // IME=0: still pending
        CHECK_EQ(int(f.gb.cpu().a), 1);
        CHECK_EQ(int(f.gb.read(0xFF05)), 0x80);  // TIMA reloaded from TMA
        CHECK_EQ(f.gb.step_instruction(), 4);
        CHECK_EQ(int(f.gb.cpu().a), 2);
    }

    // IME=1: the timer interrupt wakes HALT and is dispatched directly with
    // return address = instruction after HALT.
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0x76, 0x3C}));  // HALT; INC A
        f.gb.write(0xFFFF, 0x04);
        f.gb.write(0xFF0F, 0x00);
        f.gb.write(0xFF06, 0x00);
        f.gb.write(0xFF05, 0xFF);
        f.gb.write(0xFF07, 0x05);
        f.gb.cpu().ime = true;
        CHECK_EQ(f.gb.step_instruction(), 4);  // HALT
        CHECK(f.gb.cpu().halted);
        int guard = 0;
        while ((f.gb.read(0xFF0F) & 0x04) == 0 && guard++ < 1000) {
            CHECK_EQ(f.gb.step_instruction(), 4);
            CHECK(f.gb.cpu().halted);
        }
        CHECK(guard < 1000);
        CHECK_EQ(f.gb.step_instruction(), 20);  // 5 M-cycle interrupt dispatch
        CHECK(!f.gb.cpu().halted);
        CHECK(!f.gb.cpu().ime);
        CHECK_EQ(int(f.gb.cpu().pc), 0x0050);  // timer vector
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x00);
        CHECK_EQ(int(f.gb.read(0xFFFD)), 0xC0);  // pushed return C001
        CHECK_EQ(int(f.gb.read(0xFFFC)), 0x01);
        CHECK_EQ(int(f.gb.cpu().a), 0);  // INC A not reached yet
    }
}

GB_TEST(round20_cpu_halt_wake_by_serial) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    // IME=0: an internal-clock transfer runs while the CPU is halted and its
    // completion (exactly 4096 T = 1024 M-cycles after SC.7 was set) wakes it.
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0x76, 0x3C}));  // HALT; INC A
        f.gb.write(0xFFFF, 0x08);          // IE: serial
        f.gb.write(0xFF0F, 0x00);
        f.gb.write(0xFF01, 0xA5);
        f.gb.write(0xFF02, 0x81);          // internal clock, 8192 Hz, no partner
        int m_cycles = 0;
        CHECK_EQ(f.gb.step_instruction(), 4);  // HALT
        ++m_cycles;
        CHECK(f.gb.cpu().halted);
        CHECK(f.gb.serial().transferring());
        int guard = 0;
        while ((f.gb.read(0xFF0F) & 0x08) == 0 && guard++ < 2000) {
            CHECK_EQ(f.gb.step_instruction(), 4);
            ++m_cycles;
            CHECK(f.gb.cpu().halted);
            CHECK_EQ(f.gb.cpu().pc, 0xC001);
        }
        CHECK(guard < 2000);
        CHECK_EQ(m_cycles, 1024);  // serial keeps running during HALT
        CHECK_EQ(int(f.gb.read(0xFF01)), 0xFF);  // no partner: line high
        CHECK_EQ(f.gb.serial_log().size(), size_t(1));
        CHECK_EQ(int(f.gb.serial_log()[0]), 0xA5);
        CHECK_EQ(f.gb.read(0xFF0F) & 0x08, 0x08);
        CHECK(f.gb.cpu().halted);  // IF rose during the cycle, wake comes next
        CHECK_EQ(f.gb.step_instruction(), 4);  // wake and execute INC A in one step
        CHECK(!f.gb.cpu().halted);
        CHECK_EQ(f.gb.cpu().pc, 0xC002);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x08), 0x08);  // IME=0: still pending
        CHECK_EQ(int(f.gb.cpu().a), 1);
    }

    // IME=1: a partner byte completing an external-clock transfer wakes HALT
    // and the serial interrupt is dispatched (vector 0x0058, return C001).
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0x76, 0x3C}));  // HALT; INC A
        f.gb.write(0xFFFF, 0x08);
        f.gb.write(0xFF0F, 0x00);
        f.gb.write(0xFF01, 0x3C);
        f.gb.write(0xFF02, 0x80);  // external clock
        f.gb.cpu().ime = true;
        CHECK_EQ(f.gb.step_instruction(), 4);  // HALT
        CHECK(f.gb.cpu().halted);
        CHECK(f.gb.serial().external_clock_pending());
        // Host partner delivers a byte: the transfer completes while halted.
        CHECK(f.gb.serial_send_byte(0xA5));
        CHECK_EQ(int(f.gb.read(0xFF01)), 0xA5);
        CHECK_EQ(f.gb.serial_log().size(), size_t(1));
        CHECK_EQ(int(f.gb.serial_log()[0]), 0x3C);
        CHECK_EQ(f.gb.read(0xFF0F) & 0x08, 0x08);
        CHECK(f.gb.cpu().halted);
        CHECK_EQ(f.gb.step_instruction(), 20);  // serial interrupt dispatch
        CHECK(!f.gb.cpu().halted);
        CHECK(!f.gb.cpu().ime);
        CHECK_EQ(int(f.gb.cpu().pc), 0x0058);  // serial vector
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x08), 0x00);
        CHECK_EQ(int(f.gb.read(0xFFFD)), 0xC0);  // pushed return C001
        CHECK_EQ(int(f.gb.read(0xFFFC)), 0x01);
        CHECK_EQ(int(f.gb.cpu().a), 0);  // INC A not reached yet
    }
}

GB_TEST(round20_cpu_stop_low_power_serial_wake_and_frozen_timer) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    // IME=0: STOP resets and freezes the timer and the internal serial clock
    // (Nintendo Game Boy Programming Manual p.23: all operation halts except
    // the SIO external clock; SameBoy timers_run stops while stopped). The
    // internal-clock transfer pauses mid-byte during STOP; after the joypad
    // wake it resumes and completes with the regular bit timing.
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0x10, 0x00, 0x3C, 0x3C}));  // STOP 0; INC A; INC A
        f.gb.write(0xFFFF, 0x08);  // IE: serial only (timer is not enabled)
        f.gb.write(0xFF0F, 0x00);
        f.gb.write(0xFF06, 0x00);
        f.gb.write(0xFF05, 0x10);
        f.gb.write(0xFF07, 0x05);  // timer running before STOP
        f.gb.write(0xFF01, 0xA5);
        f.gb.write(0xFF02, 0x81);  // serial internal clock, 1024 M-cycles
        CHECK_EQ(f.gb.step_instruction(), 8);  // STOP opcode + padding
        CHECK(f.gb.stop_halted());
        CHECK(!f.gb.stop_switching());
        CHECK_EQ(int(f.gb.timer().system_counter()), 0);  // STOP resets DIV
        CHECK(f.gb.serial().transferring());
        const int tima_after_stop = f.gb.read(0xFF05);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x08), 0x00);
        // 2000 stopped steps: internal serial stays frozen (old model ran it
        // to completion and raised IF during STOP).
        for (int i = 0; i < 2000; ++i) {
            CHECK_EQ(f.gb.step_instruction(), 4);
            CHECK(f.gb.stop_halted());
            CHECK_EQ(int(f.gb.timer().system_counter()), 0);
            CHECK_EQ(int(f.gb.read(0xFF05)), int(tima_after_stop));
            CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        }
        CHECK(f.gb.serial().transferring());
        CHECK_EQ(int(f.gb.read(0xFF01)), 0xA5);
        CHECK_EQ(int(f.gb.read(0xFF02) & 0x80), 0x80);
        CHECK(f.gb.serial_log().empty());
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x08), 0x00);
        // Only a joypad edge ends STOP; serial resumes from its frozen timer
        // and needs the remaining 4088 T = 1022 M-cycles (8 T already ran in
        // the two STOP fetch/padding M-cycles).
        f.gb.set_buttons(buttons::kA);
        CHECK_EQ(f.gb.step_instruction(), 4);  // STOP wake cycle (no serial tick)
        CHECK(!f.gb.stop_halted());
        CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        CHECK(f.gb.serial().transferring());
        int resumed = 0;
        while (f.gb.serial().transferring() && resumed++ < 1100) {
            f.gb.step_instruction();
        }
        CHECK_EQ(resumed, 1022);
        CHECK(f.gb.serial_log().size() == 1 && f.gb.serial_log()[0] == 0xA5);
        CHECK_EQ(int(f.gb.read(0xFF01)), 0xFF);
        CHECK_EQ(int(f.gb.read(0xFF02) & 0x80), 0x00);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x08), 0x08);
        CHECK(f.gb.timer().system_counter() > 0);
        CHECK_EQ(int(f.gb.cpu().a), 2);  // both INC A executed while resuming
        CHECK_EQ(int(f.gb.cpu().pc), 0xC400);  // 1022 instructions = 1022 M-cycles
    }

    // IME=1: the SIO external-clock path keeps shifting during low-power STOP
    // (Nintendo manual exception). A host byte completes the armed slave and
    // sets IF while the CPU stays halted; after the joypad wake the pending
    // serial interrupt is dispatched with return address C002.
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0x10, 0x00, 0x3C}));  // STOP 0; INC A
        f.gb.write(0xFFFF, 0x08);
        f.gb.write(0xFF0F, 0x00);
        f.gb.cpu().ime = true;
        f.gb.write(0xFF01, 0x5A);
        f.gb.write(0xFF02, 0x80);  // external clock armed before STOP
        CHECK_EQ(f.gb.step_instruction(), 8);  // STOP opcode + padding
        CHECK(f.gb.stop_halted());
        CHECK(f.gb.serial().external_clock_pending());
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x08), 0x00);
        CHECK(f.gb.serial_send_byte(0xA5));  // external clocks during STOP
        CHECK_EQ(int(f.gb.read(0xFF01)), 0xA5);
        CHECK_EQ(int(f.gb.read(0xFF02) & 0x80), 0x00);
        CHECK(f.gb.serial_log().size() == 1 && f.gb.serial_log()[0] == 0x5A);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x08), 0x08);
        CHECK(f.gb.stop_halted());  // serial IF does NOT end low-power STOP
        for (int i = 0; i < 20; ++i) {
            CHECK_EQ(f.gb.step_instruction(), 4);
            CHECK(f.gb.stop_halted());
            CHECK_EQ(int(f.gb.timer().system_counter()), 0);
        }
        CHECK_EQ(f.gb.cpu().pc, 0xC002);
        f.gb.set_buttons(buttons::kA);
        CHECK_EQ(f.gb.step_instruction(), 4);  // joypad wake cycle
        CHECK(!f.gb.stop_halted());
        CHECK_EQ(f.gb.cpu().pc, 0xC002);
        CHECK_EQ(f.gb.step_instruction(), 20);  // serial interrupt dispatch
        CHECK_EQ(int(f.gb.cpu().pc), 0x0058);
        CHECK(!f.gb.cpu().ime);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x08), 0x00);
        CHECK_EQ(int(f.gb.read(0xFFFD)), 0xC0);
        CHECK_EQ(int(f.gb.read(0xFFFC)), 0x02);
        CHECK_EQ(int(f.gb.cpu().a), 0);
    }

    // A hand-written pending interrupt flag and the frozen timer do not wake
    // STOP (only a joypad edge does); the timer stays frozen and cannot raise
    // a request while the CPU is stopped.
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0x10, 0x00, 0x3C}));  // STOP 0; INC A
        f.gb.write(0xFFFF, 0x05);  // VBlank + timer enabled
        f.gb.write(0xFF0F, 0x00);
        f.gb.write(0xFF06, 0x00);
        f.gb.write(0xFF05, 0xFF);
        f.gb.write(0xFF07, 0x05);
        CHECK_EQ(f.gb.step_instruction(), 8);  // STOP
        CHECK(f.gb.stop_halted());
        const int tima_after_stop = f.gb.read(0xFF05);
        f.gb.write(0xFF0F, 0x05);  // software-written IF bits: no wake
        for (int i = 0; i < 40; ++i) {
            CHECK_EQ(f.gb.step_instruction(), 4);
            CHECK(f.gb.stop_halted());
            CHECK_EQ(int(f.gb.timer().system_counter()), 0);
            CHECK_EQ(int(f.gb.read(0xFF05)), int(tima_after_stop));
            CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        }
        // Joypad falling edge still wakes STOP and then the pending interrupt
        // is serviced (IME=0 here: the instruction after STOP runs instead).
        f.gb.set_buttons(buttons::kA);
        CHECK_EQ(f.gb.step_instruction(), 4);  // wake-up cycle
        CHECK(!f.gb.stop_halted());
        CHECK_EQ(f.gb.cpu().pc, 0xC002);
        CHECK_EQ(f.gb.step_instruction(), 4);  // INC A
        CHECK_EQ(int(f.gb.cpu().a), 1);
    }
}

// ---------------------------------------------------------------------------
// 5. CGB normal <-> double speed switching at the boundary points
// ---------------------------------------------------------------------------

GB_TEST(round20_cpu_speed_switch_boundaries) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK(!rom.empty());
    if (rom.empty()) return;

    // Normal -> double: the speed flips at STOP; the pause is 32770 M-cycles
    // at the new speed (2 base dots each = 65540 dots), then the next
    // instruction runs at double speed (2 base dots per cycle).
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0x10, 0x00, 0x3C}));  // STOP 0; INC A
        f.gb.write(0xFF40, 0x91);  // LCD on so base-clock dots are visible
        const int pos0 = ppu_pos(f.gb);
        f.gb.write(0xFF4D, 0x01);
        CHECK_EQ(int(f.gb.read(0xFF4D) & 0x81), 0x01);
        CHECK(!f.gb.double_speed());
        CHECK_EQ(f.gb.step_instruction(), 8);  // STOP opcode + padding (4 dots)
        CHECK_EQ(ppu_pos(f.gb), (pos0 + 8) % 70224);
        CHECK(f.gb.stop_waiting());
        CHECK(f.gb.stop_switching());
        CHECK(f.gb.double_speed());  // new speed already active
        CHECK(f.gb.serial().double_speed());
        CHECK_EQ(int(f.gb.read(0xFF4D) & 0x81), 0x80);
        CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        for (int i = 0; i < 32769; ++i) {
            CHECK_EQ(f.gb.step_instruction(), 4);
            CHECK(f.gb.stop_waiting());
            CHECK(f.gb.double_speed());
            CHECK_EQ(int(f.gb.read(0xFF4D) & 0x81), 0x80);
            CHECK_EQ(int(f.gb.timer().system_counter()), ((i + 1) * 4) & 0xFFFF);
            CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        }
        CHECK_EQ(ppu_pos(f.gb), (pos0 + 8 + 32769 * 2) % 70224);
        CHECK_EQ(f.gb.step_instruction(), 4);  // 32770th wait cycle, double speed
        CHECK_EQ(ppu_pos(f.gb), (pos0 + 8 + 32770 * 2) % 70224);
        CHECK(!f.gb.stop_waiting());
        CHECK(!f.gb.stop_switching());
        CHECK(f.gb.double_speed());
        CHECK(f.gb.serial().double_speed());
        CHECK_EQ(int(f.gb.read(0xFF4D) & 0x81), 0x80);
        CHECK_EQ(int(f.gb.timer().system_counter()), 8);
        CHECK_EQ(int(f.gb.cpu().pc), 0xC002);  // STOP still completed only
        // Next instruction executes at double speed: 1 M-cycle = 2 base dots.
        CHECK_EQ(f.gb.step_instruction(), 4);
        CHECK_EQ(ppu_pos(f.gb), (pos0 + 8 + 32770 * 2 + 2) % 70224);
        CHECK_EQ(int(f.gb.cpu().a), 1);
        CHECK_EQ(int(f.gb.cpu().pc), 0xC003);
        CHECK_EQ(int(f.gb.timer().system_counter()), 12);  // timer kept running
    }

    // An enabled interrupt requested during the wait ends the HALT-style wait
    // early (SameBoy/Pan Docs STOP chart). Here it is set with one wait cycle
    // left, so the 32770th step ends the wait and the interrupt is dispatched
    // next with 5 double-speed M-cycles (10 base dots) and return address
    // after STOP.
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0x10, 0x00, 0x3C}));
        f.gb.write(0xFF40, 0x91);
        const int pos0 = ppu_pos(f.gb);
        f.gb.write(0xFFFF, 0x04);  // IE timer
        f.gb.write(0xFF0F, 0x00);
        f.gb.cpu().ime = true;
        f.gb.write(0xFF4D, 0x01);
        CHECK_EQ(f.gb.step_instruction(), 8);  // STOP
        CHECK(f.gb.stop_waiting());
        CHECK(f.gb.double_speed());
        for (int i = 0; i < 32769; ++i) {
            CHECK_EQ(f.gb.step_instruction(), 4);
            CHECK(f.gb.stop_waiting());
        }
        CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        f.gb.write(0xFF0F, 0x04);  // pending timer flag during the wait
        CHECK_EQ(f.gb.step_instruction(), 4);  // 32770th wait cycle
        CHECK(!f.gb.stop_waiting());
        CHECK(f.gb.double_speed());
        CHECK_EQ(int(f.gb.cpu().pc), 0xC002);  // not dispatched before wait end
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x04);
        const int pos_before = ppu_pos(f.gb);
        CHECK_EQ(f.gb.step_instruction(), 20);  // 5 M-cycles at double speed
        CHECK_EQ(ppu_pos(f.gb), (pos_before + 10) % 70224);
        CHECK_EQ(int(f.gb.cpu().pc), 0x0050);
        CHECK(!f.gb.cpu().ime);
        CHECK_EQ(int(f.gb.read(0xFF0F) & 0x04), 0x00);
        CHECK_EQ(int(f.gb.read(0xFFFD)), 0xC0);
        CHECK_EQ(int(f.gb.read(0xFFFC)), 0x02);
        CHECK_EQ(ppu_pos(f.gb), (pos0 + 8 + 32770 * 2 + 10) % 70224);
    }

    // Double -> normal: the speed flips at STOP and the pause is 32770
    // M-cycles at the new (normal) speed (4 base dots each = 131080 dots).
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0x10, 0x00, 0x3C}));  // STOP 0; INC A
        f.gb.write(0xFF40, 0x91);
        // Enter double speed via KEY1 + STOP wait.
        f.gb.write(0xFF4D, 0x01);
        f.gb.cpu_stop();
        finish_stop_wait(f.gb);
        CHECK(f.gb.double_speed());
        CHECK_EQ(f.gb.cpu().pc, 0xC000);  // code not executed yet
        f.gb.write(0xFFFF, 0x00);
        f.gb.write(0xFF0F, 0x00);
        f.gb.write(0xFF4D, 0x01);  // prepare switch back
        CHECK_EQ(int(f.gb.read(0xFF4D) & 0x81), 0x81);
        const int pos0 = ppu_pos(f.gb);
        CHECK_EQ(f.gb.step_instruction(), 8);  // STOP: 2 M-cycles × 2 dots
        CHECK_EQ(ppu_pos(f.gb), (pos0 + 4) % 70224);
        CHECK(f.gb.stop_waiting());
        CHECK(f.gb.stop_switching());
        CHECK(!f.gb.double_speed());  // new speed already active
        CHECK(!f.gb.serial().double_speed());
        CHECK_EQ(int(f.gb.read(0xFF4D) & 0x81), 0x00);
        CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        for (int i = 0; i < 32769; ++i) {
            CHECK_EQ(f.gb.step_instruction(), 4);
            CHECK(f.gb.stop_waiting());
            CHECK(!f.gb.double_speed());
            CHECK_EQ(int(f.gb.timer().system_counter()), ((i + 1) * 4) & 0xFFFF);
            CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        }
        CHECK_EQ(ppu_pos(f.gb), (pos0 + 4 + 32769 * 4) % 70224);
        CHECK_EQ(f.gb.step_instruction(), 4);  // 32770th wait cycle, normal speed
        CHECK_EQ(ppu_pos(f.gb), (pos0 + 4 + 32770 * 4) % 70224);
        CHECK(!f.gb.stop_waiting());
        CHECK(!f.gb.stop_switching());
        CHECK(!f.gb.double_speed());
        CHECK(!f.gb.serial().double_speed());
        CHECK_EQ(int(f.gb.read(0xFF4D) & 0x81), 0x00);
        CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        // Next instruction at normal speed: 1 M-cycle = 4 base dots.
        CHECK_EQ(f.gb.step_instruction(), 4);
        CHECK_EQ(ppu_pos(f.gb), (pos0 + 4 + 32770 * 4 + 4) % 70224);
        CHECK_EQ(int(f.gb.cpu().a), 1);
        CHECK_EQ(int(f.gb.cpu().pc), 0xC003);
        CHECK_EQ(int(f.gb.timer().system_counter()), 12);
    }

    // STOP without prepare while in double speed is a low-power halt that
    // keeps the double-speed clock; a joypad edge wakes it and the next
    // instruction still runs at double speed.
    {
        GbCpuFixture f;
        CHECK(f.load(rom, {0x10, 0x00, 0x3C}));  // STOP 0; INC A
        f.gb.write(0xFF40, 0x91);
        f.gb.write(0xFF4D, 0x01);
        f.gb.cpu_stop();
        finish_stop_wait(f.gb);
        CHECK(f.gb.double_speed());
        f.gb.write(0xFFFF, 0x00);
        f.gb.write(0xFF0F, 0x00);
        f.gb.write(0xFF4D, 0x00);  // prepare cleared
        const int pos0 = ppu_pos(f.gb);
        CHECK_EQ(f.gb.step_instruction(), 8);  // STOP at double speed
        CHECK_EQ(ppu_pos(f.gb), (pos0 + 4) % 70224);
        CHECK(f.gb.stop_halted());
        CHECK(!f.gb.stop_waiting());
        CHECK(f.gb.double_speed());
        CHECK_EQ(int(f.gb.read(0xFF4D) & 0x81), 0x80);
        CHECK_EQ(int(f.gb.timer().system_counter()), 0);  // STOP reset+frozen
        for (int i = 0; i < 10; ++i) {
            CHECK_EQ(f.gb.step_instruction(), 4);
            CHECK(f.gb.stop_halted());
            CHECK_EQ(int(f.gb.timer().system_counter()), 0);
        }
        CHECK_EQ(ppu_pos(f.gb), (pos0 + 4 + 10 * 2) % 70224);
        f.gb.set_buttons(buttons::kA);
        CHECK_EQ(f.gb.step_instruction(), 4);  // wake-up cycle at double speed
        CHECK(!f.gb.stop_halted());
        CHECK_EQ(ppu_pos(f.gb), (pos0 + 4 + 11 * 2) % 70224);
        CHECK(f.gb.double_speed());
        CHECK_EQ(int(f.gb.cpu().pc), 0xC002);
        CHECK_EQ(f.gb.step_instruction(), 4);  // INC A at double speed
        CHECK_EQ(ppu_pos(f.gb), (pos0 + 4 + 11 * 2 + 2) % 70224);
        CHECK_EQ(int(f.gb.cpu().a), 1);
        CHECK_EQ(int(f.gb.cpu().pc), 0xC003);
        CHECK(f.gb.double_speed());
    }

    // Serial transfer spanning the speed switch: the port keeps running
    // during the wait; in double speed its bit period takes half the
    // base-clock time (2048 dots per byte instead of 4096), so 8 bits still
    // span 1024 CPU M-cycles (now double-speed cycles = 2 dots each).
    {
        GameBoy gb;
        std::string error;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        gb.write(0xFFFF, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xFF01, 0xA5);
        gb.write(0xFF02, 0x81);  // internal clock, 8192 Hz, no partner
        gb.write(0xFF4D, 0x01);
        const int pos0 = ppu_pos(gb);
        gb.cpu_stop();
        CHECK(gb.stop_waiting());
        CHECK(gb.double_speed());
        CHECK(gb.serial().double_speed());
        CHECK(gb.serial().transferring());
        int done_step = 0;
        for (int i = 1; i <= 32769; ++i) {
            CHECK_EQ(gb.step_instruction(), 4);
            CHECK(gb.double_speed());
            if (done_step == 0 && !gb.serial().transferring()) done_step = i;
        }
        CHECK_EQ(done_step, 1024);  // 8 bits × 128 double-speed M-cycles
        CHECK_EQ(int(gb.read(0xFF01)), 0xFF);
        CHECK_EQ(gb.serial_log().size(), size_t(1));
        CHECK_EQ(int(gb.serial_log()[0]), 0xA5);
        CHECK_EQ(gb.read(0xFF0F) & 0x08, 0x08);
        CHECK_EQ(ppu_pos(gb), (pos0 + 32769 * 2) % 70224);
        CHECK_EQ(gb.step_instruction(), 4);  // 32770th wait cycle
        CHECK(!gb.stop_waiting());
        CHECK(gb.double_speed());
        CHECK(gb.serial().double_speed());
        CHECK_EQ(ppu_pos(gb), (pos0 + 32770 * 2) % 70224);
        // Second transfer in double speed, advanced tick by tick (CPU idle
        // in its wait loop is not needed: gb.tick() is one M-cycle).
        gb.write(0xFF0F, 0x00);
        gb.write(0xFF01, 0x3C);
        gb.write(0xFF02, 0x81);
        const int pos1 = ppu_pos(gb);
        int ticks = 0;
        while (gb.serial().transferring() && ticks < 2000) {
            gb.tick();
            ++ticks;
        }
        CHECK_EQ(ticks, 1024);
        CHECK_EQ(ppu_pos(gb), (pos1 + 1024 * 2) % 70224);
        CHECK_EQ(gb.serial_log().size(), size_t(2));
        CHECK_EQ(int(gb.serial_log()[1]), 0x3C);
    }
}
