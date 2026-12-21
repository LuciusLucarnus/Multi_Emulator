#include "polycore/gb/serial.hpp"

namespace polycore::gb {

Serial::Serial(IrqSink* irq) : irq_(irq) { reset(); }

void Serial::reset() {
    sb_ = 0;
    sc_ = 0;
    bits_left_ = 0;
    shift_out_ = 0;
    timer_ = 0;
    log_.clear();
}

uint8_t Serial::read_sc() const {
    // Unused bits read as 1. SC bit 1 is only writable on CGB.
    uint8_t v = uint8_t(0x7C | (sc_ & 0x81));
    v |= cgb_ ? uint8_t(sc_ & 0x02) : uint8_t(0x02);
    return v;
}

void Serial::write_sc(uint8_t value) {
    const uint8_t next = uint8_t(value & 0x83);
    if ((next & 0x80) == 0) {
        // Clearing bit 7 aborts a running or pending transfer.
        bits_left_ = 0;
        sc_ = next;
        return;
    }
    sc_ = next;
    if (bits_left_ == 0 && (next & 0x01)) {
        // Internal clock: start shifting 8 bits.
        bits_left_ = 8;
        timer_ = int16_t(bit_period());
    }
    // External clock (bit 0 = 0): stub stays pending, nothing completes it.
}

void Serial::tick(int t_cycles) {
    if (bits_left_ == 0) return;
    timer_ = int16_t(timer_ - t_cycles);
    while (bits_left_ > 0 && timer_ <= 0) {
        timer_ = int16_t(timer_ + bit_period());
        shift_out_ = uint8_t((shift_out_ << 1) | ((sb_ >> 7) & 1));
        sb_ = uint8_t((sb_ << 1) | 1);
        if (--bits_left_ == 0) {
            sc_ &= uint8_t(~0x80);
            log_.push_back(shift_out_);
            if (irq_) irq_->request_irq(kIrqSerial);
        }
    }
}

void Serial::serialize(StateIO& s) {
    s.value(sb_);
    s.value(sc_);
    s.value(bits_left_);
    s.value(shift_out_);
    s.value(timer_);
    if (s.reading()) log_.clear();
}

}  // namespace polycore::gb
