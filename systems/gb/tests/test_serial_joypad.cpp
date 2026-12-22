#include <vector>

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

    // External clock without a partner/host stays pending, no completion
    s.write_sc(0x80);
    CHECK_EQ(s.read_sc() & 0x80, 0x80);
    CHECK(s.transferring());
    CHECK(s.external_clock_pending());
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

namespace {

struct SerialProbe {
    int count = 0;
    uint8_t sent = 0;
    uint8_t received = 0;
};

void serial_probe_cb(void* user, uint8_t sent, uint8_t received) {
    SerialProbe* probe = static_cast<SerialProbe*>(user);
    probe->count++;
    probe->sent = sent;
    probe->received = received;
}

}  // namespace

GB_TEST(serial_host_send_byte_and_callback) {
    TestIrqSink irq;
    Serial s(&irq);
    SerialProbe probe;
    Serial::Callbacks cbs;
    cbs.user = &probe;
    cbs.on_transfer = serial_probe_cb;
    s.set_callbacks(cbs);

    // Host interface: complete an external-clock transfer with one byte.
    s.write_sb(0xA5);
    s.write_sc(0x80);
    CHECK(s.external_clock_pending());
    CHECK(s.send_byte(0x3C));
    CHECK_EQ(s.read_sb(), 0x3C);
    CHECK_EQ(s.read_sc() & 0x80, 0x00);
    CHECK(!s.transferring());
    CHECK_EQ(irq.count, 1);
    CHECK_EQ(probe.count, 1);
    CHECK_EQ(int(probe.sent), 0xA5);
    CHECK_EQ(int(probe.received), 0x3C);
    CHECK_EQ(s.log().size(), 1u);
    CHECK_EQ(int(s.log()[0]), 0xA5);

    // Nothing pending: send_byte is ignored.
    CHECK(!s.send_byte(0x11));
    CHECK_EQ(irq.count, 1);
    CHECK_EQ(probe.count, 1);

    // Aborted external transfer can no longer be completed by the host.
    s.write_sc(0x80);
    s.write_sc(0x00);
    CHECK(!s.send_byte(0x22));
    CHECK_EQ(irq.count, 1);

    // Internal clock without a partner reads 0xFF and also uses the callback.
    s.write_sb(0x81);
    s.write_sc(0x81);
    s.tick(8 * 512);
    CHECK_EQ(probe.count, 2);
    CHECK_EQ(int(probe.sent), 0x81);
    CHECK_EQ(int(probe.received), 0xFF);
    CHECK_EQ(s.read_sb(), 0xFF);
    CHECK_EQ(irq.count, 2);
}

GB_TEST(serial_peer_coupling_full_duplex) {
    TestIrqSink irq_m, irq_s;
    Serial master(&irq_m), slave(&irq_s);
    SerialProbe pm, ps;
    Serial::Callbacks cm{&pm, serial_probe_cb};
    Serial::Callbacks cs{&ps, serial_probe_cb};
    master.set_callbacks(cm);
    slave.set_callbacks(cs);
    master.connect(&slave);

    master.write_sb(0x96);
    slave.write_sb(0x3A);
    slave.write_sc(0x80);  // slave: external clock waiting for the master
    CHECK(slave.external_clock_pending());
    master.write_sc(0x81);  // master: internal clock, 8192 Hz

    // After 3 bits both shift registers hold the partially exchanged bytes.
    master.tick(3 * 512);
    CHECK_EQ(master.read_sb(), 0xB1);
    CHECK_EQ(slave.read_sb(), 0xD4);
    CHECK(master.transferring());
    CHECK(slave.transferring());
    CHECK_EQ(irq_m.count, 0);
    CHECK_EQ(irq_s.count, 0);

    master.tick(5 * 512);
    CHECK(!master.transferring());
    CHECK(!slave.transferring());
    CHECK_EQ(master.read_sb(), 0x3A);
    CHECK_EQ(slave.read_sb(), 0x96);
    CHECK_EQ(master.read_sc() & 0x80, 0x00);
    CHECK_EQ(slave.read_sc() & 0x80, 0x00);
    CHECK_EQ(master.log().size(), 1u);
    CHECK_EQ(int(master.log()[0]), 0x96);
    CHECK_EQ(slave.log().size(), 1u);
    CHECK_EQ(int(slave.log()[0]), 0x3A);
    CHECK_EQ(irq_m.count, 1);
    CHECK_EQ(irq_s.count, 1);
    CHECK_EQ(pm.count, 1);
    CHECK_EQ(int(pm.sent), 0x96);
    CHECK_EQ(int(pm.received), 0x3A);
    CHECK_EQ(ps.count, 1);
    CHECK_EQ(int(ps.sent), 0x3A);
    CHECK_EQ(int(ps.received), 0x96);

    // Without the slave being in external-clock mode, the master reads 0xFF.
    master.write_sb(0x12);
    master.write_sc(0x81);
    master.tick(8 * 512);
    CHECK_EQ(master.read_sb(), 0xFF);
    CHECK_EQ(slave.log().size(), 1u);

    // Disconnect: slave pending transfer is no longer clocked by the master.
    master.connect(&slave);
    master.disconnect();
    slave.write_sb(0x77);
    slave.write_sc(0x80);
    master.write_sb(0x34);
    master.write_sc(0x81);
    master.tick(8 * 512);
    CHECK_EQ(master.read_sb(), 0xFF);
    CHECK(slave.external_clock_pending());
    CHECK_EQ(slave.read_sb(), 0x77);
}

GB_TEST(serial_serialize_mid_transfer) {
    TestIrqSink irq;
    Serial s(&irq);
    s.write_sb(0xA5);
    s.write_sc(0x81);
    s.tick(3 * 512 + 100);

    StateIO out;
    s.serialize(out);
    const std::vector<uint8_t> blob = out.take();
    TestIrqSink irq2;
    Serial restored(&irq2);
    StateIO in = StateIO::reader(blob);
    restored.serialize(in);
    CHECK(in.ok());
    CHECK(restored.transferring());
    CHECK(restored.internal_clock());
    CHECK_EQ(restored.read_sb(), s.read_sb());
    CHECK_EQ(restored.read_sc(), s.read_sc());

    s.tick(5 * 512 - 100);
    restored.tick(5 * 512 - 100);
    CHECK_EQ(restored.read_sb(), 0xFF);
    CHECK_EQ(restored.read_sc() & 0x80, 0x00);
    CHECK_EQ(restored.log().size(), 1u);
    CHECK_EQ(int(restored.log()[0]), 0xA5);
    CHECK_EQ(irq2.count, 1);

    // External-clock pending transfer also survives the round trip.
    Serial ext(&irq);
    ext.write_sb(0x55);
    ext.write_sc(0x80);
    StateIO eout;
    ext.serialize(eout);
    Serial ext2(&irq2);
    StateIO ein = StateIO::reader(eout.take());
    ext2.serialize(ein);
    CHECK(ein.ok());
    CHECK(ext2.external_clock_pending());
    CHECK(ext2.send_byte(0x42));
    CHECK_EQ(ext2.read_sb(), 0x42);
    CHECK_EQ(int(ext2.log()[0]), 0x55);
}

// ---------------------------------------------------------------------------
// Joypad
// ---------------------------------------------------------------------------

GB_TEST(joypad_selection_and_irq) {
    TestIrqSink irq;
    Joypad j(&irq);
    CHECK_EQ(j.read(), 0xCF);  // post-boot select = 0x00: both groups, none pressed
    CHECK_EQ(irq.count, 0);

    // Deselect both groups: inputs read high
    j.write(0x30);
    CHECK_EQ(j.read(), 0xFF);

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
