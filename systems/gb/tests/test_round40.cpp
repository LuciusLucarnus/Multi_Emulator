// Round 40: link-cable edge cases.
//  - Double-speed timing matrix (slow/fast clock x normal/double speed x
//    cable skew 0/8 T), bit-by-bit SB evolution and completion ticks.
//  - Clock polarity/role swap in the middle of a byte at double speed.
//  - SC register masks, active/abort behavior, no overflow/error bits, the
//    8-edge buffer cap and the discarded 9th clock edge.
//  - Disconnect/reconnect mid-byte (aligned, one lost in-flight edge, fresh
//    partner) with exact partial shift registers.
//  - Simultaneous start of two internal-clock masters (both read 0xFF, no
//    stale buffered clock edges, clean next external transfer).
//  - Partner in HALT (serial keeps running), partner in low-power STOP
//    (external-clock SIO keeps shifting, internal clock freezes), ROM pairs
//    for the double-speed stream, SC register and STOP partner.
#include <cstdint>
#include <cstdlib>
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

void finish_stop_wait(GameBoy& gb) {
    int guard = 0;
    while (gb.stop_waiting() && guard++ < 40000) gb.step_instruction();
}

void enter_double_speed(GameBoy& gb) {
    gb.write(0xFF4D, 0x01);  // KEY1 prepare
    gb.cpu_stop();
    finish_stop_wait(gb);
}

void load_gb_code(GameBoy& gb, const std::vector<uint8_t>& rom,
                  std::initializer_list<uint8_t> code, std::string& error) {
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.write(0xFF40, 0x00);  // LCD off
    gb.write(0xFF00, 0x00);
    gb.write(0xFF0F, 0x00);
    gb.write(0xFFFF, 0x00);
    uint16_t a = 0xC000;
    for (uint8_t b : code) gb.write(a++, b);
    for (uint16_t i = a; i < uint16_t(a + 64); ++i) gb.write(i, 0x00);
    CPU& c = gb.cpu();
    c.pc = 0xC000;
    c.sp = 0xFFFE;
    c.a = 0;
    c.f = 0;
    c.ime = false;
    c.ei_pending = false;
    c.halted = false;
    c.halt_bug = false;
    c.locked = false;
    c.stop_halt = false;
    c.stop_wait = 0;
}

uint16_t read16(GameBoy& gb, uint16_t addr) {
    return uint16_t(gb.read(addr) | (uint16_t(gb.read(uint16_t(addr + 1))) << 8));
}

// SB after n shifted bits: shift register starts at tx, receives n MSB-first
// bits of rx.
uint8_t partial_byte(uint8_t tx, uint8_t rx, int n) {
    if (n <= 0) return tx;
    const uint32_t value = (uint32_t(tx) << n) | (uint32_t(rx) >> (8 - n));
    return uint8_t(value & 0xFF);
}

void tick_both_serial(Serial& a, Serial& b, int ticks) {
    for (int i = 0; i < ticks; ++i) {
        a.tick(4);
        b.tick(4);
    }
}

std::string log_string(const GameBoy& gb) {
    return std::string(gb.serial_log().begin(), gb.serial_log().end());
}

uint8_t double_master_tx(uint32_t k) { return uint8_t(0x40u + k * 0x1Du); }
uint8_t double_slave_tx(uint32_t k) { return uint8_t(0x9Eu + k * 0x3Bu); }

}  // namespace

// ---------------------------------------------------------------------------
// 1. Double-speed matrix: bit timing, real bit duration, skew, polarity
// ---------------------------------------------------------------------------

GB_TEST(round40_link_speed_matrix_bit_timing_and_skew) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (cgb_basic.gb missing)");
    if (rom.empty()) return;
    std::string error;

    // Expected real bit duration in base clocks (4.194304 MHz):
    // normal slow 512 (8192 Hz), normal fast 16 (262144 Hz), double slow
    // 256 (16384 Hz), double fast 8 (524288 Hz). GameBoy::tick() feeds the
    // serial port 4 T-cycles per CPU M-cycle; a double-speed M-cycle is 2
    // base clocks, so the same serial bit period takes half the real time.
    for (int dbl = 0; dbl < 2; ++dbl) {
        for (int fast = 0; fast < 2; ++fast) {
            for (int delay : {0, 8}) {
                GameBoy master, slave;
                CHECK_MSG(master.load_rom(rom, &error), error);
                CHECK_MSG(slave.load_rom(rom, &error), error);
                if (dbl) {
                    enter_double_speed(master);
                    enter_double_speed(slave);
                }
                CHECK_EQ(master.double_speed(), dbl != 0);
                CHECK_EQ(slave.double_speed(), dbl != 0);
                GameBoy::connect_serial_ring({&master, &slave});
                master.set_serial_cable_delay(delay);
                slave.set_serial_cable_delay(delay);
                master.write(0xFF0F, 0x00);
                slave.write(0xFF0F, 0x00);

                master.write(0xFF01, 0xA5);
                slave.write(0xFF01, 0x5A);
                slave.write(0xFF02, 0x80);  // external clock
                master.write(0xFF02, uint8_t(fast ? 0x83 : 0x81));  // internal
                CHECK(master.serial().internal_clock());
                CHECK(slave.serial().external_clock_pending());

                const int bit_ticks = fast ? 4 : 128;  // tick() = 4 serial T
                const int total = 8 * bit_ticks;
                const int slave_extra = delay ? 1 : 0;

                for (int t = 1; t <= total + 2; ++t) {
                    master.tick();
                    slave.tick();
                    int em = t / bit_ticks;
                    if (em > 8) em = 8;
                    int es = delay ? (t - 1) / bit_ticks : em;
                    if (es > 8) es = 8;
                    if (es < 0) es = 0;
                    CHECK_EQ(int(master.read(0xFF01)),
                             int(partial_byte(0xA5, 0x5A, em)));
                    CHECK_EQ(int(slave.read(0xFF01)),
                             int(partial_byte(0x5A, 0xA5, es)));
                    CHECK_EQ(master.serial().transferring(), t < total);
                    CHECK_EQ(slave.serial().transferring(),
                             t < total + slave_extra);
                    CHECK_EQ((master.read(0xFF0F) & 0x08) != 0, t >= total);
                    CHECK_EQ((slave.read(0xFF0F) & 0x08) != 0,
                             t >= total + slave_extra);
                    // Skew: while the last edge is on the cable, only the
                    // master has completed and shifted the final bit.
                    if (delay && t == total) {
                        CHECK_EQ(int(slave.read(0xFF01)),
                                 int(partial_byte(0x5A, 0xA5, 7)));
                    }
                }
                CHECK_EQ(int(master.read(0xFF01)), 0x5A);
                CHECK_EQ(int(slave.read(0xFF01)), 0xA5);
                CHECK_EQ(master.serial_log().size(), size_t(1));
                CHECK_EQ(slave.serial_log().size(), size_t(1));
                CHECK_EQ(int(master.serial_log()[0]), 0xA5);
                CHECK_EQ(int(slave.serial_log()[0]), 0x5A);
                CHECK_EQ(int(master.read(0xFF0F) & 0x08), 0x08);
                CHECK_EQ(int(slave.read(0xFF0F) & 0x08), 0x08);
                // SC: enable auto-cleared; clock-select and CGB fast bits stay.
                CHECK_EQ(int(master.read(0xFF02)), fast ? 0x7F : 0x7D);
                CHECK_EQ(int(slave.read(0xFF02)), 0x7C);

                const int base_per_tick = dbl ? 2 : 4;
                const int bit_base = bit_ticks * base_per_tick;
                const int expected_bit_base =
                    fast ? (dbl ? 8 : 16) : (dbl ? 256 : 512);
                CHECK_EQ(bit_base, expected_bit_base);
                CHECK_EQ(total * base_per_tick,
                         8 * expected_bit_base);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 2. Polarity/role swap in the middle of a byte at CGB double speed
// ---------------------------------------------------------------------------

GB_TEST(round40_link_polarity_swap_mid_byte_double_speed) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first");
    if (rom.empty()) return;
    std::string error;
    GameBoy master, slave;
    CHECK_MSG(master.load_rom(rom, &error), error);
    CHECK_MSG(slave.load_rom(rom, &error), error);
    enter_double_speed(master);
    enter_double_speed(slave);
    GameBoy::connect_serial_ring({&master, &slave});
    master.set_serial_cable_delay(8);
    slave.set_serial_cable_delay(8);
    master.write(0xFF0F, 0x00);
    slave.write(0xFF0F, 0x00);

    master.write(0xFF01, 0xA5);
    slave.write(0xFF01, 0x5A);
    slave.write(0xFF02, 0x80);  // external
    master.write(0xFF02, 0x83);  // internal fast at double speed (16 T/bit)
    CHECK(master.serial().internal_clock());
    CHECK(slave.serial().external_clock_pending());

    // 3 bits = 12 ticks on the master, the 3rd edge arrives 8 T (2 ticks)
    // after it was scheduled: one lockstep tick later (tick 13).
    for (int i = 0; i < 13; ++i) {
        master.tick();
        slave.tick();
    }
    CHECK_EQ(int(master.read(0xFF01)), int(partial_byte(0xA5, 0x5A, 3)));
    CHECK_EQ(int(slave.read(0xFF01)), int(partial_byte(0x5A, 0xA5, 3)));
    CHECK_EQ(int(master.read(0xFF02)), 0xFF);
    CHECK_EQ(int(slave.read(0xFF02)), 0xFC);

    // Swap clock roles mid-byte with 5 bits left on both sides.
    master.write(0xFF02, 0x80);  // external, remaining 5 bits kept
    slave.write(0xFF02, 0x83);   // internal fast, remaining 5 bits kept
    CHECK(master.serial().external_clock_pending());
    CHECK(!master.serial().internal_clock());
    CHECK(slave.serial().internal_clock());
    CHECK(!slave.serial().external_clock_pending());
    CHECK(master.serial().transferring());
    CHECK(slave.serial().transferring());

    // The new master (slave) needs 5 * 4 = 20 ticks and completes at tick 33.
    // It ticks after the new slave (master) in each lockstep iteration, so
    // its last clock edge is scheduled after the master's tick: the 8 T
    // cable delay is delivered by the master ticks at tick 35 (two further
    // lockstep iterations).
    for (int t = 14; t <= 32; ++t) {
        master.tick();
        slave.tick();
    }
    CHECK(slave.serial().transferring());
    CHECK(master.serial().transferring());
    master.tick();
    slave.tick();  // tick 33: new master completes
    CHECK(!slave.serial().transferring());
    CHECK(master.serial().transferring());
    CHECK_EQ(int(slave.read(0xFF01)), 0xA5);  // full original master byte
    CHECK_EQ(int(master.read(0xFF01)), int(partial_byte(0xA5, 0x5A, 7)));
    CHECK_EQ(int(slave.read(0xFF0F) & 0x08), 0x08);
    CHECK_EQ(int(master.read(0xFF0F) & 0x08), 0x00);
    master.tick();
    slave.tick();  // tick 34: delay reduced to 4 T, no delivery yet
    CHECK(master.serial().transferring());
    CHECK_EQ(int(master.read(0xFF01)), int(partial_byte(0xA5, 0x5A, 7)));
    master.tick();
    slave.tick();  // tick 35: delayed final edge delivers
    CHECK(!master.serial().transferring());
    CHECK_EQ(int(master.read(0xFF01)), 0x5A);  // full original slave byte
    CHECK_EQ(int(master.read(0xFF0F) & 0x08), 0x08);
    CHECK_EQ(master.serial_log().size(), size_t(1));
    CHECK_EQ(slave.serial_log().size(), size_t(1));
    CHECK_EQ(int(master.serial_log()[0]), 0xA5);
    CHECK_EQ(int(slave.serial_log()[0]), 0x5A);
}

// ---------------------------------------------------------------------------
// 3. SC masks, abort, no overflow/error bits, 8-edge buffer cap, 9th dropped
// ---------------------------------------------------------------------------

GB_TEST(round40_link_sc_bits_abort_and_no_overflow_flags) {
    TestIrqSink irq_dmg, irq_cgb, irq_m, irq_s;
    Serial dmg(&irq_dmg), cgb(&irq_cgb);
    cgb.set_cgb(true);

    // Reset and write masks: bits 6..2 read 1; DMG bit 1 reads 1 and is not
    // writable; CGB bit 1 is writable; bit 0 = clock select; bit 7 = enable.
    CHECK_EQ(int(dmg.read_sc()), 0x7E);
    dmg.write_sc(0xFF);
    CHECK_EQ(int(dmg.read_sc()), 0xFF);
    dmg.write_sc(0x00);
    CHECK_EQ(int(dmg.read_sc()), 0x7E);
    dmg.write_sc(0x02);
    CHECK_EQ(int(dmg.read_sc()), 0x7E);  // DMG ignores the fast-clock bit
    CHECK_EQ(int(cgb.read_sc()), 0x7C);
    cgb.write_sc(0x02);
    CHECK_EQ(int(cgb.read_sc()), 0x7E);
    cgb.write_sc(0x01);
    CHECK_EQ(int(cgb.read_sc()), 0x7D);
    cgb.write_sc(0x80);
    CHECK_EQ(int(cgb.read_sc()), 0xFC);  // active external arm
    cgb.write_sc(0x00);
    CHECK_EQ(int(cgb.read_sc()), 0x7C);

    // Completion auto-clears bit 7, keeps clock-select and fast bits, one IRQ.
    dmg.clear_log();
    irq_dmg.clear();
    dmg.write_sb(0x96);
    dmg.write_sc(0x81);
    CHECK_EQ(int(dmg.read_sc()), 0xFF);
    dmg.tick(4096);
    CHECK(!dmg.transferring());
    CHECK_EQ(int(dmg.read_sb()), 0xFF);
    CHECK_EQ(int(dmg.read_sc()), 0x7F);
    CHECK_EQ(dmg.log().size(), size_t(1));
    CHECK_EQ(int(dmg.log()[0]), 0x96);
    CHECK_EQ(irq_dmg.count, 1);
    CHECK_EQ(int(irq_dmg.bits), 0x08);

    cgb.clear_log();
    irq_cgb.clear();
    cgb.write_sb(0x3C);
    cgb.write_sc(0x83);  // internal fast
    CHECK_EQ(int(cgb.read_sc()), 0xFF);
    cgb.tick(128);
    CHECK(!cgb.transferring());
    CHECK_EQ(int(cgb.read_sb()), 0xFF);
    CHECK_EQ(int(cgb.read_sc()), 0x7F);
    CHECK_EQ(irq_cgb.count, 1);

    // Slow CGB completion keeps bit 0 only.
    cgb.clear_log();
    irq_cgb.clear();
    cgb.write_sb(0x00);
    cgb.write_sc(0x81);
    CHECK_EQ(int(cgb.read_sc()), 0xFD);
    cgb.tick(4096);
    CHECK_EQ(int(cgb.read_sc()), 0x7D);
    CHECK_EQ(int(cgb.read_sb()), 0xFF);
    CHECK_EQ(irq_cgb.count, 1);

    // Abort internal transfer mid-byte: SB keeps shifted contents, SC.7
    // clears, no log entry, no IRQ, and no later completion.
    cgb.clear_log();
    irq_cgb.clear();
    cgb.write_sb(0xA5);
    cgb.write_sc(0x81);
    cgb.tick(600);  // one bit shifted (512 T)
    CHECK(cgb.transferring());
    CHECK_EQ(int(cgb.read_sb()), 0x4B);  // (0xA5 << 1) | 1
    cgb.write_sc(0x00);
    CHECK(!cgb.transferring());
    CHECK_EQ(int(cgb.read_sc()), 0x7C);
    CHECK_EQ(int(cgb.read_sb()), 0x4B);
    CHECK(cgb.log().empty());
    CHECK_EQ(irq_cgb.count, 0);
    cgb.tick(5000);
    CHECK(cgb.log().empty());
    CHECK_EQ(irq_cgb.count, 0);
    cgb.write_sb(0x3C);
    cgb.write_sc(0x83);
    cgb.tick(128);
    CHECK_EQ(int(cgb.read_sb()), 0xFF);
    CHECK(cgb.log().size() == 1 && cgb.log()[0] == 0x3C);
    CHECK_EQ(irq_cgb.count, 1);

    // Abort external arm: SB untouched, no completion.
    cgb.clear_log();
    irq_cgb.clear();
    cgb.write_sb(0x5A);
    cgb.write_sc(0x80);
    CHECK(cgb.external_clock_pending());
    cgb.write_sc(0x00);
    CHECK(!cgb.transferring());
    CHECK_EQ(int(cgb.read_sb()), 0x5A);
    CHECK(cgb.log().empty());
    CHECK_EQ(irq_cgb.count, 0);

    // Overflow / error bits: none documented (bits 6..2 always read 1).
    // While idle/unarmed, clock edges are buffered up to 8 (round-13 model);
    // a 9th edge is discarded and there is no overflow flag or extra
    // completion when the port is later armed.
    Serial master(&irq_m), slave(&irq_s);
    master.connect(&slave);
    slave.write_sb(0x5A);
    CHECK_EQ(int(slave.read_sc()), 0x7E);
    master.write_sb(0xA5);
    master.write_sc(0x81);
    master.tick(4096);
    CHECK(!master.transferring());
    CHECK(!slave.transferring());
    CHECK(slave.has_pending_activity());  // 8 buffered edges
    CHECK_EQ(int(slave.read_sc()), 0x7E);  // no flags in bits 6..2
    CHECK(slave.log().empty());
    CHECK_EQ(irq_s.count, 0);

    // 9th clock edge from the start of the next master byte: discarded.
    master.write_sb(0x80);
    master.write_sc(0x81);
    master.tick(512);
    CHECK(master.transferring());  // 7 bits left on the master
    CHECK(!slave.transferring());
    // Arm the slave: exactly the first 8 buffered edges (0xA5) complete one
    // byte; the 9th edge was not stored, so a re-armed transfer stays pending.
    slave.write_sc(0x80);
    CHECK(!slave.transferring());
    CHECK_EQ(int(slave.read_sb()), 0xA5);
    CHECK_EQ(int(slave.read_sc()), 0x7E);  // DMG: bit 1 reads 1, no flags
    CHECK(slave.log().size() == 1 && slave.log()[0] == 0x5A);
    CHECK_EQ(irq_s.count, 1);
    CHECK_EQ(int(irq_s.bits), 0x08);
    slave.clear_log();
    irq_s.clear();
    slave.write_sb(0x11);
    slave.write_sc(0x80);
    CHECK(slave.transferring());
    CHECK(slave.external_clock_pending());
    CHECK_EQ(int(slave.read_sb()), 0x11);
    slave.tick(4096);
    CHECK(slave.transferring());  // no stale 9th edge completed anything
    CHECK(slave.log().empty());
    CHECK_EQ(irq_s.count, 0);

    // Starting an internal-clock transfer drops clock edges that were
    // buffered while the port was unarmed (round 40; the old model kept them
    // and completed the next external arm immediately with stale data).
    {
        TestIrqSink irq_m2, irq_s2;
        Serial m2(&irq_m2), s2(&irq_s2);
        m2.connect(&s2);
        m2.write_sb(0x5A);
        m2.write_sc(0x81);
        m2.tick(4096);  // 8 clock edges buffered in unarmed s2
        CHECK(!m2.transferring());
        CHECK(s2.has_pending_activity());
        CHECK(!s2.transferring());
        s2.write_sb(0xC3);
        s2.write_sc(0x81);  // internal start clears the stale buffer
        CHECK(s2.internal_clock());
        CHECK_EQ(int(s2.read_sb()), 0xC3);
        s2.tick(4096);  // completes with 0xFF
        CHECK(!s2.transferring());
        CHECK_EQ(int(s2.read_sb()), 0xFF);
        s2.clear_log();
        irq_s2.clear();
        s2.write_sb(0x11);
        s2.write_sc(0x80);  // external arm: no stale edge may complete it
        CHECK(s2.transferring());
        CHECK(s2.external_clock_pending());
        CHECK_EQ(int(s2.read_sb()), 0x11);
        CHECK(s2.log().empty());
        CHECK_EQ(irq_s2.count, 0);
    }
}

// ---------------------------------------------------------------------------
// 4. Disconnect / reconnect in the middle of a byte
// ---------------------------------------------------------------------------

GB_TEST(round40_link_disconnect_reconnect_mid_byte) {
    // Case A1: aligned reconnect, delay 0. All 3 shifted bits were delivered
    // before the unplug; reconnect and finish the remaining 5 bits cleanly.
    {
        TestIrqSink irq_m, irq_s;
        Serial master(&irq_m), slave(&irq_s);
        master.connect(&slave);
        slave.write_sb(0x5A);
        master.write_sb(0xA5);
        slave.write_sc(0x80);
        master.write_sc(0x81);
        tick_both_serial(master, slave, 384);
        CHECK_EQ(int(master.read_sb()), int(partial_byte(0xA5, 0x5A, 3)));
        CHECK_EQ(int(slave.read_sb()), int(partial_byte(0x5A, 0xA5, 3)));
        CHECK_EQ(int(master.read_sb()), 0x2A);
        CHECK_EQ(int(slave.read_sb()), 0xD5);
        master.disconnect();
        CHECK(master.transferring());
        CHECK(slave.transferring());
        CHECK(master.has_pending_activity());
        CHECK(slave.has_pending_activity());
        master.connect(&slave);
        tick_both_serial(master, slave, 640);
        CHECK(!master.transferring());
        CHECK(!slave.transferring());
        CHECK_EQ(int(master.read_sb()), 0x5A);
        CHECK_EQ(int(slave.read_sb()), 0xA5);
        CHECK(master.log().size() == 1 && master.log()[0] == 0xA5);
        CHECK(slave.log().size() == 1 && slave.log()[0] == 0x5A);
        CHECK_EQ(irq_m.count, 1);
        CHECK_EQ(irq_s.count, 1);
    }

    // Case A2: aligned reconnect with the 8 T cable delay. All 3 edges have
    // arrived (385 ticks); reconnect, master completes at tick 1024, slave
    // one lockstep tick later at 1025, all bits intact.
    {
        TestIrqSink irq_m, irq_s;
        Serial master(&irq_m), slave(&irq_s);
        master.connect(&slave);
        master.set_cable_delay(8);
        slave.set_cable_delay(8);
        slave.write_sb(0x5A);
        master.write_sb(0xA5);
        slave.write_sc(0x80);
        master.write_sc(0x81);
        tick_both_serial(master, slave, 385);
        CHECK_EQ(int(master.read_sb()), int(partial_byte(0xA5, 0x5A, 3)));
        CHECK_EQ(int(slave.read_sb()), int(partial_byte(0x5A, 0xA5, 3)));
        master.disconnect();
        master.connect(&slave);
        tick_both_serial(master, slave, 639);  // total tick 1024
        CHECK(!master.transferring());
        CHECK(slave.transferring());
        tick_both_serial(master, slave, 1);    // tick 1025
        CHECK(!slave.transferring());
        CHECK_EQ(int(master.read_sb()), 0x5A);
        CHECK_EQ(int(slave.read_sb()), 0xA5);
        CHECK(master.log().size() == 1 && master.log()[0] == 0xA5);
        CHECK(slave.log().size() == 1 && slave.log()[0] == 0x5A);
        CHECK_EQ(irq_m.count, 1);
        CHECK_EQ(irq_s.count, 1);
    }

    // Case B: disconnect while the 3rd clock edge is still in flight (delay
    // 8). The disconnect drops the in-flight edge: master completes with the
    // duplicated slave bit 3 (0x4D); slave is one bit short, 7 bits shifted
    // (0x45), no completion/IRQ. Abort + fresh restart is clean.
    {
        TestIrqSink irq_m, irq_s;
        Serial master(&irq_m), slave(&irq_s);
        master.connect(&slave);
        master.set_cable_delay(8);
        slave.set_cable_delay(8);
        slave.write_sb(0x5A);
        master.write_sb(0xA5);
        slave.write_sc(0x80);
        master.write_sc(0x81);
        tick_both_serial(master, slave, 384);
        CHECK_EQ(int(master.read_sb()), 0x2A);  // 3 bits shifted
        CHECK_EQ(int(slave.read_sb()), 0x6A);   // only 2 bits arrived
        CHECK(master.transferring());
        CHECK(slave.transferring());
        master.disconnect();  // clears the in-flight 3rd edge
        master.connect(&slave);
        tick_both_serial(master, slave, 640);  // tick 1024: master finishes
        CHECK(!master.transferring());
        CHECK(slave.transferring());
        CHECK_EQ(int(master.read_sb()), 0x4D);  // duplicate bit 3, no bit 8
        CHECK(master.log().size() == 1 && master.log()[0] == 0xA5);
        CHECK_EQ(irq_m.count, 1);
        CHECK(slave.log().empty());
        CHECK_EQ(irq_s.count, 0);
        tick_both_serial(master, slave, 1);    // tick 1025: 7th slave bit
        CHECK(slave.transferring());
        CHECK_EQ(int(slave.read_sb()), 0x45);  // 7 received bits
        CHECK_EQ(int(slave.read_sc()), 0xFE);  // still armed external (DMG)
        tick_both_serial(master, slave, 10);
        CHECK(slave.transferring());
        CHECK_EQ(int(slave.read_sb()), 0x45);
        CHECK(slave.log().empty());
        CHECK_EQ(irq_s.count, 0);
        // Abort the stuck slave and restart a fresh byte cleanly.
        slave.write_sc(0x00);
        CHECK(!slave.transferring());
        CHECK_EQ(int(slave.read_sc()), 0x7E);
        master.clear_log();
        slave.clear_log();
        irq_m.clear();
        irq_s.clear();
        slave.write_sb(0x11);
        master.write_sb(0x22);
        slave.write_sc(0x80);
        master.write_sc(0x81);
        tick_both_serial(master, slave, 1024);
        CHECK(!master.transferring());
        CHECK(slave.transferring());
        tick_both_serial(master, slave, 1);
        CHECK(!slave.transferring());
        CHECK_EQ(int(master.read_sb()), 0x11);
        CHECK_EQ(int(slave.read_sb()), 0x22);
        CHECK_EQ(irq_m.count, 1);
        CHECK_EQ(irq_s.count, 1);
    }

    // Case C: master reconnects a fresh partner mid-byte (4 bits left). The
    // fresh slave receives only those 4 bits and stays armed (4 bits short);
    // the master completes with 4 old + 4 fresh received bits.
    {
        TestIrqSink irq_m, irq_old, irq_new;
        Serial master(&irq_m), old_slave(&irq_old), fresh(&irq_new);
        master.connect(&old_slave);
        old_slave.write_sb(0x5A);
        master.write_sb(0xA5);
        old_slave.write_sc(0x80);
        master.write_sc(0x81);
        tick_both_serial(master, old_slave, 512);
        CHECK_EQ(int(master.read_sb()), int(partial_byte(0xA5, 0x5A, 4)));
        CHECK_EQ(int(master.read_sb()), 0x55);
        master.disconnect();
        fresh.write_sb(0xC3);
        fresh.write_sc(0x80);
        master.connect(&fresh);
        tick_both_serial(master, fresh, 512);  // remaining 4 bits
        CHECK(!master.transferring());
        CHECK(fresh.transferring());
        CHECK_EQ(int(master.read_sb()), 0x5C);  // 0x5 from old + 0xC fresh
        CHECK(master.log().size() == 1 && master.log()[0] == 0xA5);
        CHECK_EQ(int(fresh.read_sb()), 0x35);  // fresh's lower nibble 3 | 0x5
        CHECK(fresh.external_clock_pending());
        CHECK(fresh.log().empty());
        CHECK_EQ(irq_new.count, 0);
        fresh.write_sc(0x00);
        CHECK(!fresh.transferring());
        CHECK_EQ(int(fresh.read_sc()), 0x7E);
    }
}

// ---------------------------------------------------------------------------
// 5. Simultaneous start of two internal-clock masters
// ---------------------------------------------------------------------------

GB_TEST(round40_link_simultaneous_internal_masters) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/cgb_basic.gb");
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!rom.empty() && !dmg_rom.empty(), "run `make roms` first");
    if (rom.empty() || dmg_rom.empty()) return;
    std::string error;

    // Both CGB cores at double speed, both arm fast internal clock at the
    // same time. No port drives external clocks, so both receive 0xFF and
    // finish in their own clock domain at 32 ticks. The round-37 model
    // buffered the peer's clock edges while internal clock was selected,
    // which left pending edges and corrupted a later external transfer.
    {
        GameBoy a, b;
        CHECK_MSG(a.load_rom(rom, &error), error);
        CHECK_MSG(b.load_rom(rom, &error), error);
        enter_double_speed(a);
        enter_double_speed(b);
        GameBoy::connect_serial_ring({&a, &b});  // default 8 T delay
        a.write(0xFF0F, 0x00);
        b.write(0xFF0F, 0x00);
        a.write(0xFF01, 0xA5);
        b.write(0xFF01, 0x5A);
        a.write(0xFF02, 0x83);
        b.write(0xFF02, 0x83);
        CHECK(a.serial().internal_clock());
        CHECK(b.serial().internal_clock());
        CHECK(!a.serial().accepts_external_clock());
        CHECK(!b.serial().accepts_external_clock());
        for (int t = 1; t <= 33; ++t) {
            a.tick();
            b.tick();
            if (t < 32) {
                CHECK(a.serial().transferring());
                CHECK(b.serial().transferring());
            } else {
                CHECK(!a.serial().transferring());
                CHECK(!b.serial().transferring());
            }
        }
        CHECK_EQ(int(a.read(0xFF01)), 0xFF);
        CHECK_EQ(int(b.read(0xFF01)), 0xFF);
        CHECK(a.serial_log().size() == 1 && a.serial_log()[0] == 0xA5);
        CHECK(b.serial_log().size() == 1 && b.serial_log()[0] == 0x5A);
        CHECK_EQ(int(a.read(0xFF0F) & 0x08), 0x08);
        CHECK_EQ(int(b.read(0xFF0F) & 0x08), 0x08);
        CHECK(!a.serial().has_pending_activity());  // no stale buffered edges
        CHECK(!b.serial().has_pending_activity());
        CHECK_EQ(int(a.read(0xFF02)), 0x7F);
        CHECK_EQ(int(b.read(0xFF02)), 0x7F);

        // Next transfer: A external, B internal fast. Must start cleanly and
        // not complete immediately from stale edges.
        a.clear_serial_log();
        b.clear_serial_log();
        a.write(0xFF0F, 0x00);
        b.write(0xFF0F, 0x00);
        a.write(0xFF01, 0x11);
        b.write(0xFF01, 0x22);
        a.write(0xFF02, 0x80);
        CHECK(a.serial().external_clock_pending());
        CHECK(a.serial().external_clock_pending());
        CHECK(a.serial().transferring());
        CHECK_EQ(int(a.read(0xFF0F) & 0x08), 0x00);
        b.write(0xFF02, 0x83);
        CHECK(b.serial().internal_clock());
        for (int t = 1; t <= 32; ++t) {
            a.tick();
            b.tick();
            if (t <= 31) {
                CHECK(a.serial().transferring());
                CHECK(b.serial().transferring());
            }
        }
        CHECK(b.serial().transferring() == false);
        CHECK(a.serial().transferring());
        a.tick();
        b.tick();  // tick 33: B scheduled the last edge after A's tick
        CHECK(a.serial().transferring());
        a.tick();
        b.tick();  // tick 34: delayed last edge arrives at A
        CHECK(!a.serial().transferring());
        CHECK_EQ(int(a.read(0xFF01)), 0x22);
        CHECK_EQ(int(b.read(0xFF01)), 0x11);
        CHECK(a.serial_log().size() == 1 && a.serial_log()[0] == 0x11);
        CHECK(b.serial_log().size() == 1 && b.serial_log()[0] == 0x22);
        CHECK_EQ(int(a.read(0xFF0F) & 0x08), 0x08);
        CHECK_EQ(int(b.read(0xFF0F) & 0x08), 0x08);
    }

    // Staggered simultaneous start on DMG slow internal clocks: both finish
    // at their own 1024-tick mark, both read 0xFF, and a later role change is
    // clean.
    {
        GameBoy a, b;
        CHECK_MSG(a.load_rom(dmg_rom, &error), error);
        CHECK_MSG(b.load_rom(dmg_rom, &error), error);
        GameBoy::connect_serial_ring({&a, &b});
        a.write(0xFF0F, 0x00);
        b.write(0xFF0F, 0x00);
        a.write(0xFF01, 0x12);
        b.write(0xFF01, 0x34);
        a.write(0xFF02, 0x81);
        for (int i = 0; i < 5; ++i) a.tick();  // B starts 5 ticks later
        b.write(0xFF02, 0x81);
        for (int i = 0; i < 1018; ++i) {
            a.tick();
            b.tick();
        }
        CHECK(a.serial().transferring());  // 1023 ticks on A
        CHECK(b.serial().transferring());
        a.tick();
        b.tick();  // A: 1024, B: 1019
        CHECK(!a.serial().transferring());
        CHECK(b.serial().transferring());
        CHECK_EQ(int(a.read(0xFF01)), 0xFF);
        for (int i = 0; i < 4; ++i) {
            a.tick();
            b.tick();
        }
        CHECK(b.serial().transferring());  // B at 1023
        a.tick();
        b.tick();
        CHECK(!b.serial().transferring());
        CHECK_EQ(int(b.read(0xFF01)), 0xFF);
        CHECK(!a.serial().has_pending_activity());
        CHECK(!b.serial().has_pending_activity());
        // Clean follow-up: A external, B internal.
        a.clear_serial_log();
        b.clear_serial_log();
        a.write(0xFF0F, 0x00);
        b.write(0xFF0F, 0x00);
        a.write(0xFF01, 0x55);
        b.write(0xFF01, 0xAA);
        a.write(0xFF02, 0x80);
        b.write(0xFF02, 0x81);
        for (int i = 0; i < 1024; ++i) {
            a.tick();
            b.tick();
        }
        CHECK(!b.serial().transferring());
        CHECK(a.serial().transferring());  // last edge scheduled after A tick
        a.tick();
        b.tick();
        CHECK(a.serial().transferring());
        a.tick();
        b.tick();
        CHECK(!a.serial().transferring());
        CHECK(!b.serial().transferring());
        CHECK_EQ(int(a.read(0xFF01)), 0xAA);
        CHECK_EQ(int(b.read(0xFF01)), 0x55);
        CHECK(a.serial_log().size() == 1 && a.serial_log()[0] == 0x55);
        CHECK(b.serial_log().size() == 1 && b.serial_log()[0] == 0xAA);
    }
}

// ---------------------------------------------------------------------------
// 6. Partner in HALT / low-power STOP
// ---------------------------------------------------------------------------

GB_TEST(round40_link_partner_halt_and_stop) {
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    CHECK_MSG(!dmg_rom.empty() && !cgb_rom.empty(), "run `make roms` first");
    if (dmg_rom.empty() || cgb_rom.empty()) return;
    std::string error;

    // A. Slave CPU in HALT (GM halted state): HALT does not stop peripherals,
    // the external-clock serial transfer still completes, sets IF and wakes
    // the CPU on the following step (IME=0: executes the next instruction).
    {
        GameBoy master, slave;
        load_gb_code(master, dmg_rom, {0x00}, error);
        load_gb_code(slave, dmg_rom, {0x76, 0x3C}, error);  // HALT; INC A
        GameBoy::connect_serial_ring({&master, &slave});
        master.write(0xFF0F, 0x00);
        slave.write(0xFF0F, 0x00);
        master.write(0xFFFF, 0x00);
        slave.write(0xFFFF, 0x08);  // IE serial
        slave.write(0xFF01, 0x5A);
        slave.write(0xFF02, 0x80);
        master.write(0xFF01, 0xA5);
        master.write(0xFF02, 0x81);
        CHECK_EQ(master.step_instruction(), 4);  // NOP
        CHECK_EQ(slave.step_instruction(), 4);   // HALT
        CHECK(slave.cpu().halted);
        int guard = 0;
        while ((master.serial_log().empty() || slave.serial_log().empty()) &&
               guard++ < 1200) {
            master.step_instruction();
            slave.step_instruction();
        }
        CHECK(guard < 1200);
        CHECK_EQ(int(master.read(0xFF01)), 0x5A);
        CHECK_EQ(int(slave.read(0xFF01)), 0xA5);
        CHECK_EQ(master.serial_log().size(), size_t(1));
        CHECK_EQ(int(master.serial_log()[0]), 0xA5);
        CHECK_EQ(slave.serial_log().size(), size_t(1));
        CHECK_EQ(int(slave.serial_log()[0]), 0x5A);
        CHECK_EQ(int(master.read(0xFF0F) & 0x08), 0x08);
        CHECK_EQ(int(slave.read(0xFF0F) & 0x08), 0x08);
        CHECK(slave.cpu().halted);  // flag rose this cycle, wake comes next
        CHECK_EQ(slave.step_instruction(), 4);  // wake + INC A
        CHECK(!slave.cpu().halted);
        CHECK_EQ(int(slave.cpu().pc), 0xC002);
        CHECK_EQ(int(slave.cpu().a), 1);
        CHECK_EQ(int(slave.read(0xFF0F) & 0x08), 0x08);  // IME=0 pending
    }

    // B. Master CPU in HALT with an internal-clock transfer: serial keeps
    // running during HALT, completes, sets IF and wakes the master.
    {
        GameBoy master, slave;
        load_gb_code(master, dmg_rom, {0x76, 0x3C}, error);  // HALT; INC A
        load_gb_code(slave, dmg_rom, {0x00}, error);
        GameBoy::connect_serial_ring({&master, &slave});
        master.write(0xFF0F, 0x00);
        slave.write(0xFF0F, 0x00);
        master.write(0xFFFF, 0x08);
        slave.write(0xFFFF, 0x00);
        slave.write(0xFF01, 0x5A);
        slave.write(0xFF02, 0x80);
        master.write(0xFF01, 0xA5);
        master.write(0xFF02, 0x81);
        CHECK_EQ(master.step_instruction(), 4);  // HALT
        CHECK(master.cpu().halted);
        CHECK_EQ(slave.step_instruction(), 4);
        int guard = 0;
        while ((master.serial_log().empty() || slave.serial_log().empty()) &&
               guard++ < 1200) {
            // Stop stepping the master once it completed so its HALT state
            // and pending IF can be observed before the wake step.
            if (master.serial_log().empty()) master.step_instruction();
            slave.step_instruction();
        }
        CHECK(guard < 1200);
        CHECK_EQ(int(master.read(0xFF01)), 0x5A);
        CHECK_EQ(int(slave.read(0xFF01)), 0xA5);
        CHECK(master.cpu().halted);
        CHECK_EQ(int(master.read(0xFF0F) & 0x08), 0x08);
        CHECK_EQ(master.step_instruction(), 4);  // wake + INC A
        CHECK(!master.cpu().halted);
        CHECK_EQ(int(master.cpu().pc), 0xC002);
        CHECK_EQ(int(master.cpu().a), 1);
    }

    // C. Master in low-power STOP with internal clock: system clock halts,
    // so the internal serial timer freezes; the slave stays armed and neither
    // side shifts until a joypad edge wakes the master. After the wake the
    // transfer resumes with the remaining 4088 T and completes.
    {
        GameBoy master, slave;
        load_gb_code(master, dmg_rom, {0x10, 0x00, 0x3C}, error);  // STOP; INC A
        load_gb_code(slave, dmg_rom, {0x00}, error);
        GameBoy::connect_serial_ring({&master, &slave});
        master.write(0xFF0F, 0x00);
        slave.write(0xFF0F, 0x00);
        slave.write(0xFF01, 0x5A);
        slave.write(0xFF02, 0x80);
        master.write(0xFF01, 0xA5);
        master.write(0xFF02, 0x81);
        CHECK_EQ(master.step_instruction(), 8);  // STOP opcode + padding
        CHECK(master.stop_halted());
        CHECK(master.serial().transferring());
        CHECK(master.serial().internal_clock());
        CHECK_EQ(int(master.read(0xFF01)), 0xA5);  // 8 T ran, 0 bits shifted
        for (int i = 0; i < 1500; ++i) {
            CHECK_EQ(master.step_instruction(), 4);
            CHECK_EQ(slave.step_instruction(), 4);
            CHECK(master.stop_halted());
        }
        CHECK(master.serial().transferring());
        CHECK(slave.serial().transferring());
        CHECK_EQ(int(master.read(0xFF01)), 0xA5);
        CHECK_EQ(int(slave.read(0xFF01)), 0x5A);
        CHECK(master.serial_log().empty());
        CHECK(slave.serial_log().empty());
        CHECK_EQ(int(master.read(0xFF0F) & 0x08), 0x00);
        CHECK_EQ(int(slave.read(0xFF0F) & 0x08), 0x00);
        master.set_buttons(buttons::kA);
        CHECK_EQ(master.step_instruction(), 4);  // joypad wake cycle
        CHECK(!master.stop_halted());
        CHECK_EQ(int(master.cpu().pc), 0xC002);
        CHECK(master.serial().transferring());
        int guard = 0;
        while ((master.serial_log().empty() || slave.serial_log().empty()) &&
               guard++ < 1200) {
            master.step_instruction();
            slave.step_instruction();
        }
        CHECK(guard < 1200);
        CHECK_EQ(int(master.read(0xFF01)), 0x5A);
        CHECK_EQ(int(slave.read(0xFF01)), 0xA5);
        CHECK(master.serial_log().size() == 1 && master.serial_log()[0] == 0xA5);
        CHECK(slave.serial_log().size() == 1 && slave.serial_log()[0] == 0x5A);
        CHECK_EQ(int(master.read(0xFF0F) & 0x08), 0x08);
        CHECK_EQ(int(slave.read(0xFF0F) & 0x08), 0x08);
        CHECK_EQ(int(master.cpu().a), 1);  // INC A executed after the wake
    }

    // D. Slave in low-power STOP with an armed external-clock port: the
    // running master clocks the SIO external path during STOP (Nintendo
    // manual p.23). The slave receives the byte, clears SC.7 and raises IF,
    // but stays halted until a joypad edge; then it runs the instruction
    // after STOP with the pending IF.
    {
        GameBoy master, slave;
        load_gb_code(master, dmg_rom, {0x00}, error);
        load_gb_code(slave, dmg_rom, {0x10, 0x00, 0x3C}, error);  // STOP; INC A
        GameBoy::connect_serial_ring({&master, &slave});
        master.write(0xFF0F, 0x00);
        slave.write(0xFF0F, 0x00);
        master.write(0xFFFF, 0x00);
        slave.write(0xFFFF, 0x08);
        slave.write(0xFF01, 0x5A);
        slave.write(0xFF02, 0x80);
        master.write(0xFF01, 0xA5);
        master.write(0xFF02, 0x81);
        CHECK_EQ(master.step_instruction(), 4);
        CHECK_EQ(slave.step_instruction(), 8);  // STOP opcode + padding
        CHECK(slave.stop_halted());
        CHECK(slave.serial().external_clock_pending());
        int guard = 0;
        while ((master.serial_log().empty() || slave.serial_log().empty()) &&
               guard++ < 1200) {
            master.step_instruction();
            slave.step_instruction();
            CHECK(slave.stop_halted());
        }
        CHECK(guard < 1200);
        CHECK(slave.stop_halted());  // serial IF does not wake low-power STOP
        CHECK_EQ(int(slave.read(0xFF01)), 0xA5);
        CHECK_EQ(int(slave.read(0xFF02)), 0x7E);  // SC.7 cleared, external kept
        CHECK_EQ(int(slave.read(0xFF0F) & 0x08), 0x08);
        CHECK(slave.serial_log().size() == 1 && slave.serial_log()[0] == 0x5A);
        CHECK(master.serial_log().size() == 1 && master.serial_log()[0] == 0xA5);
        CHECK_EQ(int(master.read(0xFF01)), 0x5A);
        slave.set_buttons(buttons::kA);
        CHECK_EQ(slave.step_instruction(), 4);  // joypad wake cycle
        CHECK(!slave.stop_halted());
        CHECK_EQ(int(slave.cpu().pc), 0xC002);
        CHECK_EQ(int(slave.read(0xFF0F) & 0x08), 0x08);  // IME=0 pending
        CHECK_EQ(slave.step_instruction(), 4);  // INC A
        CHECK_EQ(int(slave.cpu().a), 1);
        CHECK_EQ(int(slave.cpu().pc), 0xC003);
    }
}

// ---------------------------------------------------------------------------
// 7. Test ROMs: double-speed stream, SC masks, STOP partner
// ---------------------------------------------------------------------------

GB_TEST(round40_link_double_speed_rom_stream) {
    const std::vector<uint8_t> master_rom =
        read_file(rom_dir() + "/link_double_round40_master.gb");
    const std::vector<uint8_t> slave_rom =
        read_file(rom_dir() + "/link_double_round40_slave.gb");
    CHECK_MSG(!master_rom.empty(), "run `make roms` first (link_double_round40_master.gb)");
    CHECK_MSG(!slave_rom.empty(), "run `make roms` first (link_double_round40_slave.gb)");
    if (master_rom.empty() || slave_rom.empty()) return;
    GameBoy master, slave;
    std::string error;
    CHECK_MSG(master.load_rom(master_rom, &error), error);
    CHECK_MSG(slave.load_rom(slave_rom, &error), error);
    CHECK(master.is_cgb());
    CHECK(slave.is_cgb());
    GameBoy::connect_serial_ring({&master, &slave});  // default 8 T delay

    uint64_t cpu_cycles = 0;
    int guard = 0;
    while (guard++ < 3000000 &&
           (master.read(0xC010) == 0 || slave.read(0xC010) == 0)) {
        cpu_cycles += uint64_t(master.step_instruction());
        slave.step_instruction();
    }
    CHECK(guard < 3000000);
    CHECK(master.double_speed());
    CHECK(slave.double_speed());
    CHECK_EQ(int(master.read(0xC010)), 0x5A);
    CHECK_EQ(int(slave.read(0xC010)), 0x5A);
    CHECK_EQ(int(read16(master, 0xC000)), 512);
    CHECK_EQ(int(read16(slave, 0xC000)), 512);
    CHECK_EQ(int(master.read(0xC002)), 0);
    CHECK_EQ(int(slave.read(0xC002)), 0);
    // Double-speed CPU T-cycles: a frame lasts 2 * kCyclesPerFrame CPU
    // T-cycles; the 512-byte stream must span several frames.
    CHECK(cpu_cycles / uint64_t(2 * GameBoy::kCyclesPerFrame) >= 2);

    // Let both ROMs finish printing their markers.
    guard = 0;
    while (guard++ < 100000 &&
           (master.serial_log().size() < 520 || slave.serial_log().size() < 520)) {
        master.step_instruction();
        slave.step_instruction();
    }
    CHECK(guard < 100000);
    CHECK(log_string(master).find("DSPD40OK") != std::string::npos);
    CHECK(log_string(slave).find("DSPD40OK") != std::string::npos);
    CHECK(log_string(master).find("DSPD40NO") == std::string::npos);
    CHECK(log_string(slave).find("DSPD40NO") == std::string::npos);
    CHECK(master.serial_log().size() >= 512 + 8);
    CHECK(slave.serial_log().size() >= 512 + 8);
    int bad = 0;
    for (uint32_t k = 0; k < 512; ++k) {
        if (master.serial_log()[k] != double_master_tx(k)) ++bad;
        if (slave.serial_log()[k] != double_slave_tx(k)) ++bad;
    }
    CHECK_EQ(bad, 0);
    // Last received byte checked by each ISR (C003).
    CHECK_EQ(int(master.read(0xC003)), int(double_slave_tx(511)));
    CHECK_EQ(int(slave.read(0xC003)), int(double_master_tx(511)));
}

GB_TEST(round40_link_sc_rom_masks_abort_completion) {
    const std::vector<uint8_t> rom =
        read_file(rom_dir() + "/link_sc_round40_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (link_sc_round40_test.gb)");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.is_cgb());
    CHECK(!gb.double_speed());
    int guard = 0;
    while (guard++ < 400 && !gb.stop_halted() &&
           log_string(gb).find("SC40OK") == std::string::npos &&
           log_string(gb).find("SC40NO") == std::string::npos) {
        gb.run_frame();
    }
    CHECK(guard < 400);
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    const std::string out = log_string(gb);
    CHECK(out.find("SC40OK") != std::string::npos);
    CHECK(out.find("SC40NO") == std::string::npos);
}

GB_TEST(round40_link_stop_rom_stop_slave_wakes_only_on_joypad) {
    const std::vector<uint8_t> master_rom =
        read_file(rom_dir() + "/link_stop_round40_master.gb");
    const std::vector<uint8_t> slave_rom =
        read_file(rom_dir() + "/link_stop_round40_slave.gb");
    CHECK_MSG(!master_rom.empty(), "run `make roms` first (link_stop_round40_master.gb)");
    CHECK_MSG(!slave_rom.empty(), "run `make roms` first (link_stop_round40_slave.gb)");
    if (master_rom.empty() || slave_rom.empty()) return;
    GameBoy master, slave;
    std::string error;
    CHECK_MSG(master.load_rom(master_rom, &error), error);
    CHECK_MSG(slave.load_rom(slave_rom, &error), error);
    GameBoy::connect_serial_ring({&master, &slave});

    // Step both until the master has printed its marker; the slave must have
    // stayed in low-power STOP while receiving, and must not print anything.
    int guard = 0;
    while (guard++ < 300000 && master.serial_log().size() < 10) {
        master.step_instruction();
        slave.step_instruction();
    }
    CHECK(guard < 300000);
    CHECK(log_string(master).find("MSTOP40OK") != std::string::npos);
    CHECK(log_string(master).find("MSTOP40NO") == std::string::npos);
    CHECK_EQ(int(master.read(0xC010)), 0x5A);
    CHECK(!master.serial_log().empty());
    CHECK_EQ(int(master.serial_log()[0]), 0xA5);

    CHECK(slave.stop_halted());
    CHECK_EQ(int(slave.read(0xC010)), 0x00);
    CHECK_EQ(int(slave.read(0xFF01)), 0xA5);
    CHECK_EQ(int(slave.read(0xFF02) & 0x80), 0x00);
    CHECK_EQ(int(slave.read(0xFF0F) & 0x08), 0x08);
    CHECK(slave.serial_log().size() == 1);
    CHECK_EQ(int(slave.serial_log()[0]), 0x3C);
    CHECK(log_string(slave).find("STOPL40") == std::string::npos);

    // Joypad A wakes the slave; it verifies IF/SB/SC, prints STOPL40OK.
    slave.set_buttons(buttons::kA);
    guard = 0;
    while (guard++ < 300000 && slave.serial_log().size() < 10) {
        master.step_instruction();
        slave.step_instruction();
    }
    CHECK(guard < 300000);
    CHECK(!slave.stop_halted());
    CHECK_EQ(int(slave.read(0xC010)), 0x5A);
    CHECK(log_string(slave).find("STOPL40OK") != std::string::npos);
    CHECK(log_string(slave).find("STOPL40NO") == std::string::npos);
}
