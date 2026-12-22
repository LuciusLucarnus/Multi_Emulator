#include "polycore/gb/serial.hpp"

namespace polycore::gb {

Serial::Serial(IrqSink* irq) : irq_(irq) { reset(); }

Serial::~Serial() { disconnect(); }

void Serial::reset() {
    sb_ = 0;
    sc_ = 0;
    bits_left_ = 0;
    shift_out_ = 0;
    timer_ = 0;
    log_.clear();
    // Callbacks and the link peer are host connections and survive a reset.
}

void Serial::connect(Serial* peer) {
    if (peer == this) peer = nullptr;
    if (peer_ == peer) return;
    disconnect();
    if (!peer) return;
    peer->disconnect();
    peer_ = peer;
    peer->peer_ = this;
}

void Serial::disconnect() {
    if (peer_) {
        if (peer_->peer_ == this) peer_->peer_ = nullptr;
        peer_ = nullptr;
    }
}

uint8_t Serial::read_sc() const {
    // Unused bits read as 1. SC bit 1 is only writable on CGB.
    uint8_t v = uint8_t(0x7C | (sc_ & 0x81));
    v |= cgb_ ? uint8_t(sc_ & 0x02) : uint8_t(0x02);
    return v;
}

void Serial::start_transfer() {
    bits_left_ = 8;
    shift_out_ = 0;
    timer_ = (sc_ & 0x01) ? int16_t(bit_period()) : 0;
}

void Serial::write_sc(uint8_t value) {
    // SC bit 1 (CGB fast clock) is only writable on CGB hardware.
    const uint8_t next = uint8_t(value & (cgb_ ? 0x83 : 0x81));
    const bool was_active = bits_left_ != 0;
    const bool was_internal = (sc_ & 0x01) != 0;
    if ((next & 0x80) == 0) {
        // Clearing bit 7 aborts a running or pending transfer.
        bits_left_ = 0;
        shift_out_ = 0;
        timer_ = 0;
        sc_ = next;
        return;
    }
    sc_ = next;
    if (!was_active) {
        start_transfer();
        return;
    }
    // Writing SC during an active transfer keeps the remaining bits but
    // switches the clock source/timer when bit 0 changed.
    const bool now_internal = (next & 0x01) != 0;
    if (now_internal && !was_internal) {
        timer_ = int16_t(bit_period());
    } else if (!now_internal && was_internal) {
        timer_ = 0;
    }
}

void Serial::shift_bit(uint8_t in_bit, uint8_t out_bit) {
    shift_out_ = uint8_t((shift_out_ << 1) | (out_bit & 1));
    sb_ = uint8_t((sb_ << 1) | (in_bit & 1));
    if (bits_left_ > 0) --bits_left_;
}

void Serial::complete_transfer() {
    bits_left_ = 0;
    timer_ = 0;
    sc_ &= uint8_t(~0x80);
    log_.push_back(shift_out_);
    if (callbacks_.on_transfer) {
        callbacks_.on_transfer(callbacks_.user, shift_out_, sb_);
    }
    if (irq_) irq_->request_irq(kIrqSerial);
}

uint8_t Serial::clock_from_peer(uint8_t in_bit) {
    // Called by a connected internal-clock master on each bit clock while this
    // port is in external-clock mode. Returns this port's outgoing bit.
    const uint8_t out_bit = uint8_t((sb_ >> 7) & 1);
    shift_bit(in_bit, out_bit);
    if (bits_left_ == 0) complete_transfer();
    return out_bit;
}

void Serial::skip_bit_internal() {
    const uint8_t out_bit = uint8_t((sb_ >> 7) & 1);
    uint8_t in_bit = 1;  // no partner / partner idle: line floats high
    if (peer_ && peer_->external_clock_pending()) {
        in_bit = peer_->clock_from_peer(out_bit);
    }
    shift_bit(in_bit, out_bit);
    if (bits_left_ == 0) complete_transfer();
}

void Serial::tick(int t_cycles) {
    if (bits_left_ == 0 || (sc_ & 0x01) == 0) return;  // idle or external clock
    timer_ = int16_t(timer_ - t_cycles);
    while (bits_left_ > 0 && timer_ <= 0) {
        timer_ = int16_t(timer_ + bit_period());
        skip_bit_internal();
    }
}

bool Serial::send_byte(uint8_t value) {
    if (!external_clock_pending()) return false;
    for (int i = 7; i >= 0 && bits_left_ > 0; --i) {
        const uint8_t out_bit = uint8_t((sb_ >> 7) & 1);
        shift_bit(uint8_t((value >> i) & 1), out_bit);
    }
    if (bits_left_ == 0) complete_transfer();
    return true;
}

void Serial::serialize(StateIO& s) {
    s.value(sb_);
    s.value(sc_);
    s.value(bits_left_);
    s.value(shift_out_);
    s.value(timer_);
    // The log, callback and link peer are host state, not machine state;
    // loading a state starts a fresh log.
    if (s.reading()) log_.clear();
}

}  // namespace polycore::gb
