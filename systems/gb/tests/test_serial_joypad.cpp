#include "test_bus.hpp"
#include "test_framework.hpp"
#include "polycore/gb/joypad.hpp"
#include "polycore/gb/serial.hpp"

using namespace polycore::gb;

// ---------------------------------------------------------------------------
// Serial stub
// ---------------------------------------------------------------------------

GB_TEST(serial_reset_and_masks) {
    Serial s;
    CHECK_EQ(s.read_sb(), 0x00);
    CHECK_EQ(s.read_sc(), 0x7E);  // DMG: bit 1 reads 1, bits 2-6 read 1

    Serial cgb;
    cgb.set_cgb(true);
    CHECK_EQ(cgb.read_sc(), 0x7C);  // CGB: bit 1 is the clock speed bit (0 = normal)
    cgb.write_sc(0x02);
    CHECK_EQ(cgb.read_sc(), 0x7E);
    cgb.write_sc(0x00);
    CHECK_EQ(cgb.read_sc(), 0x7C);

    // Writes to SB/SC bits that are not implemented are dropped
    s.write_sb(0xAB);
    CHECK_EQ(s.read_sb(), 0xAB);
}

GB_TEST(serial_internal_clock_transfer) {
    TestIrqSink irq;
    Serial s(&irq);
    s.write_sb(0x47);  // 'G'
    s.write_sc(0x81);  // start + internal clock (8192 Hz -> 512 T-cycles per bit)
    CHECK(s.transferring());
    CHECK_EQ(s.read_sc() & 0x80, 0x80);

    // 7 bits complete after 7 * 512 cycles; transfer still running
    s.tick(7 * 512 - 1);
    CHECK(s.transferring());
    CHECK_EQ(irq.count, 0);
    s.tick(1);
    CHECK(s.transferring());
    CHECK_EQ(s.read_sb(), 0xFF);  // 7 ones shifted in
    CHECK_EQ(s.log().size(), 0u);

    // 8th bit completes: bit 7 of SC cleared, serial IRQ, byte logged
    s.tick(512);
    CHECK(!s.transferring());
    CHECK_EQ(s.read_sb(), 0xFF);
    CHECK_EQ(s.read_sc() & 0x80, 0x00);
    CHECK_EQ(irq.count, 1);
    CHECK_EQ(irq.bits & (1u << kIrqSerial), 1u << kIrqSerial);
    CHECK_EQ(s.log().size(), 1u);
    CHECK_EQ(int(s.log()[0]), 0x47);
}

GB_TEST(serial_abort_and_external_clock) {
    TestIrqSink irq;
    Serial s(&irq);

    // Internal transfer aborted by clearing SC bit 7
    s.write_sb(0xFF);
    s.write_sc(0x81);
    s.tick(1000);
    s.write_sc(0x01);  // bit 7 cleared
    s.tick(10000);
    CHECK_EQ(irq.count, 0);
    CHECK_EQ(s.log().size(), 0u);

    // External clock: stub stays pending, no completion
    s.write_sc(0x80);
    CHECK_EQ(s.read_sc() & 0x80, 0x80);
    CHECK(!s.transferring());
    s.tick(100000);
    CHECK_EQ(irq.count, 0);
    CHECK_EQ(s.read_sc() & 0x80, 0x80);

    // Fast clock (CGB): 16 T-cycles per bit -> 128 T-cycles total
    Serial fast(&irq);
    fast.set_cgb(true);
    fast.write_sb(0x00);
    fast.write_sc(0x83);
    fast.tick(127);
    CHECK_EQ(fast.log().size(), 0u);
    fast.tick(1);
    CHECK_EQ(fast.log().size(), 1u);
    CHECK_EQ(int(fast.log()[0]), 0x00);
    CHECK_EQ(fast.read_sb(), 0xFF);
    CHECK_EQ(irq.count, 1);
}

// ---------------------------------------------------------------------------
// Joypad
// ---------------------------------------------------------------------------

GB_TEST(joypad_selection_and_irq) {
    TestIrqSink irq;
    Joypad j(&irq);
    CHECK_EQ(j.read(), 0xFF);  // select = 0x30: no group selected, inputs high

    // Select both groups (bits 4 and 5 low): no button pressed
    j.write(0x00);
    CHECK_EQ(j.read(), 0xCF);
    CHECK_EQ(irq.count, 0);
}

GB_TEST(joypad_buttons) {
    TestIrqSink irq;
    Joypad j(&irq);
    j.write(0x00);  // select both groups
    CHECK_EQ(j.read(), 0xCF);

    // Press A: action group bit 0 goes low, joypad IRQ raised once
    j.set_buttons(buttons::kA);
    CHECK_EQ(j.read(), 0xCE);
    CHECK_EQ(irq.count, 1);
    CHECK_EQ(irq.bits & (1u << kIrqJoypad), 1u << kIrqJoypad);
    j.set_buttons(buttons::kA);  // no new edge
    CHECK_EQ(irq.count, 1);

    // Select d-pad only (bit 4 low, bit 5 high): A is not visible
    j.write(0x20);
    CHECK_EQ(j.read(), 0xEF);
    j.set_buttons(buttons::kA | buttons::kRight);
    CHECK_EQ(j.read(), 0xEE);  // Right = bit 0 low
    CHECK_EQ(irq.count, 2);

    // Switching from "selected with pressed button (low)" to another group
    // that is also low does not create a new falling edge...
    irq.clear();
    j.set_buttons(buttons::kRight | buttons::kA | buttons::kB);
    j.write(0x10);  // select action buttons only
    CHECK_EQ(j.read(), 0xDC);  // A (bit0) and B (bit1) low
    // ...but the line was already low, so no extra IRQ
    CHECK_EQ(irq.count, 0);

    // Release all: line high again, then press B -> new IRQ
    j.set_buttons(0);
    CHECK_EQ(j.read(), 0xDF);
    CHECK_EQ(irq.count, 0);
    j.set_buttons(buttons::kB);
    CHECK_EQ(j.read(), 0xDD);
    CHECK_EQ(irq.count, 1);

    // D-pad mapping: Up=bit2, Down=bit3, Left=bit1
    j.write(0x20);
    j.set_buttons(buttons::kUp | buttons::kDown | buttons::kLeft);
    CHECK_EQ(j.read() & 0x0F, 0x01);  // only Right bit stays high
    CHECK_EQ(j.read() & 0x30, 0x20);
    CHECK_EQ(j.read() & 0xC0, 0xC0);
}

GB_TEST(joypad_serialize) {
    Joypad j;
    j.write(0x10);
    j.set_buttons(buttons::kStart);
    StateIO out;
    j.serialize(out);
    Joypad k;
    StateIO in = StateIO::reader(out.take());
    k.serialize(in);
    CHECK(in.ok());
    CHECK_EQ(k.read(), j.read());
    CHECK_EQ(k.buttons(), buttons::kStart);
}
