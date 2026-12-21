#include "test_bus.hpp"
#include "test_framework.hpp"
#include "polycore/gb/timer.hpp"

using namespace polycore::gb;

GB_TEST(timer_reset_state) {
    Timer timer;
    CHECK_EQ(timer.read(0), 0xAB);  // post-boot DIV
    CHECK_EQ(timer.read(1), 0x00);
    CHECK_EQ(timer.read(2), 0x00);
    CHECK_EQ(timer.read(3), 0xF8);  // TAC disabled, upper bits read 1
    CHECK_EQ(timer.system_counter(), 0xABCC);
}

GB_TEST(timer_div_increments) {
    TestIrqSink irq;
    Timer timer(&irq);
    timer.write(0, 0);  // reset DIV
    CHECK_EQ(timer.read(0), 0x00);
    timer.tick(255);
    CHECK_EQ(timer.read(0), 0x00);
    timer.tick(1);
    CHECK_EQ(timer.read(0), 0x01);
    timer.tick(256 * 10);
    CHECK_EQ(timer.read(0), 0x0B);

    // Writing DIV resets the counter
    timer.write(0, 0x42);
    CHECK_EQ(timer.read(0), 0x00);
    CHECK_EQ(timer.system_counter(), 0);
    CHECK_EQ(irq.count, 0);
}

GB_TEST(timer_div_reset_falling_edge) {
    TestIrqSink irq;
    Timer timer(&irq);
    timer.write(0, 0);
    timer.write(1, 0);
    timer.write(3, 0x07);  // enable, bit 7 (divider 256)
    timer.tick(128);       // counter = 0x80: selected bit rises to 1
    CHECK_EQ(timer.read(1), 0x00);
    timer.write(0, 0x42);  // DIV reset creates the falling edge 1 -> 0
    CHECK_EQ(timer.read(1), 0x01);
    CHECK_EQ(timer.system_counter(), 0);

    // With TAC disabled a DIV reset does not touch TIMA.
    timer.write(3, 0x00);
    timer.write(0, 0);
    timer.tick(128);
    timer.write(0, 0);
    CHECK_EQ(timer.read(1), 0x01);
}

GB_TEST(timer_tima_frequencies) {
    TestIrqSink irq;
    Timer timer(&irq);
    // TAC modes: 0 -> bit 9 (period 1024), 1 -> bit 3 (16),
    //            2 -> bit 5 (64),    3 -> bit 7 (256)
    const int periods[4] = {1024, 16, 64, 256};
    for (int mode = 0; mode < 4; ++mode) {
        timer.write(0, 0);       // counter = 0
        timer.write(1, 0);       // TIMA = 0
        timer.write(3, static_cast<uint8_t>(0x04 | mode));  // enable
        CHECK_EQ(timer.read(3), 0xFC | mode);
        timer.tick(periods[mode] - 1);
        CHECK_EQ(timer.read(1), 0x00);
        timer.tick(1);
        CHECK_EQ(timer.read(1), 0x01);
        timer.tick(periods[mode] * 5);
        CHECK_EQ(timer.read(1), 0x06);
        timer.write(3, 0x00);  // disable
    }
    CHECK_EQ(irq.count, 0);
}

GB_TEST(timer_disabled_does_not_count) {
    TestIrqSink irq;
    Timer timer(&irq);
    timer.write(0, 0);
    timer.write(1, 0x10);
    timer.write(3, 0x00);  // disabled, mode 0
    timer.tick(5000);
    CHECK_EQ(timer.read(1), 0x10);
    CHECK_EQ(timer.read(0), (5000 / 256) & 0xFF);  // DIV still runs

    // Re-enabling starts from the current counter without a spurious increment
    timer.write(0, 0);
    timer.write(3, 0x05);  // enable, mode 1
    timer.tick(15);
    CHECK_EQ(timer.read(1), 0x10);
    timer.tick(1);
    CHECK_EQ(timer.read(1), 0x11);
}

GB_TEST(timer_overflow_reload_and_irq) {
    TestIrqSink irq;
    Timer timer(&irq);
    timer.write(0, 0);
    timer.write(2, 0x42);  // TMA
    timer.write(1, 0xFE);  // TIMA
    timer.write(3, 0x05);  // enable, mode 1 (16 T-cycles)

    timer.tick(16);
    CHECK_EQ(timer.read(1), 0xFF);
    CHECK_EQ(irq.count, 0);

    timer.tick(15);
    CHECK_EQ(timer.read(1), 0xFF);
    CHECK_EQ(irq.count, 0);

    timer.tick(1);  // 0xFF -> 0x00: overflow, reload starts after 4 T-cycles
    CHECK_EQ(timer.read(1), 0x00);
    CHECK_EQ(irq.count, 0);
    CHECK(timer.reload_pending());

    timer.tick(3);
    CHECK_EQ(timer.read(1), 0x00);
    CHECK_EQ(irq.count, 0);

    timer.tick(1);  // reload TIMA = TMA and raise the IRQ
    CHECK(!timer.reload_pending());
    CHECK_EQ(irq.count, 1);
    CHECK_EQ(irq.bits & (1u << kIrqTimer), 1u << kIrqTimer);
    CHECK_EQ(timer.read(1), 0x42);

    // The timer keeps running after the reload: the next increment happens at
    // T-cycle 48 (12 cycles after the reload at T-cycle 36).
    timer.tick(11);
    CHECK_EQ(timer.read(1), 0x42);
    timer.tick(1);
    CHECK_EQ(timer.read(1), 0x43);
}

GB_TEST(timer_tima_write_cancels_reload) {
    TestIrqSink irq;
    Timer timer(&irq);
    timer.write(0, 0);
    timer.write(2, 0x99);
    timer.write(1, 0xFF);
    timer.write(3, 0x05);  // enable, mode 1
    timer.tick(16);        // overflow: TIMA = 0, reload pending (4 cycles)
    CHECK_EQ(timer.read(1), 0x00);
    timer.tick(2);
    timer.write(1, 0x10);  // cancels the reload and the interrupt
    CHECK(!timer.reload_pending());
    timer.tick(10);
    CHECK_EQ(irq.count, 0);
    CHECK_EQ(timer.read(1), 0x10);
}

GB_TEST(timer_tma_write_used_for_later_reload) {
    TestIrqSink irq;
    Timer timer(&irq);
    timer.write(0, 0);
    timer.write(2, 0x11);
    timer.write(1, 0xFF);
    timer.write(3, 0x05);
    timer.tick(16);        // overflow
    timer.write(2, 0x77);  // TMA updated during the delay window
    timer.tick(4);
    CHECK_EQ(irq.count, 1);
    CHECK_EQ(timer.read(1), 0x77);
}

GB_TEST(timer_serialize) {
    TestIrqSink irq;
    Timer timer(&irq);
    timer.write(0, 0);
    timer.write(2, 0x33);
    timer.write(1, 0xFE);
    timer.write(3, 0x05);
    timer.tick(20);

    StateIO out;
    timer.serialize(out);
    std::vector<uint8_t> blob = out.take();
    CHECK(blob.size() > 0);

    Timer restored;
    StateIO in = StateIO::reader(blob);
    restored.serialize(in);
    CHECK(in.ok());
    CHECK_EQ(restored.read(1), timer.read(1));
    CHECK_EQ(restored.read(2), 0x33);
    CHECK_EQ(restored.read(3), timer.read(3));
    CHECK_EQ(restored.system_counter(), timer.system_counter());
}
