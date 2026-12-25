#include "polycore/gb/serial.hpp"

#include <algorithm>

namespace polycore::gb {

namespace {
constexpr size_t kMaxBufferedEdges = 8;  // one byte of clock edges
constexpr size_t kMaxInflightEdges = 64;
}  // namespace

Serial::Serial(IrqSink* irq) : irq_(irq) { reset(); }

Serial::~Serial() { disconnect(); }

void Serial::reset() {
    if (device_pending_ && device_) device_->abort_byte();
    sb_ = 0;
    sc_ = 0;
    bits_left_ = 0;
    shift_out_ = 0;
    timer_ = 0;
    device_pending_ = false;
    device_in_ = 0;
    log_.clear();
    clear_link_buffers();
    // Callbacks, cable delay, double-speed setting and the link peer/ring are
    // host connections and survive a reset.
}

void Serial::clear_link_buffers() {
    inflight_.clear();
    buffered_.clear();
}

void Serial::clear_ring() {
    if (ring_.empty()) return;
    std::vector<Serial*> members = ring_;
    ring_.clear();
    for (Serial* p : members) {
        if (p) p->ring_.clear();
    }
}

void Serial::connect(Serial* peer) {
    if (peer == this) peer = nullptr;
    if (peer_ == peer && ring_.empty()) return;
    disconnect();
    if (!peer) return;
    peer->disconnect();
    peer_ = peer;
    peer->peer_ = this;
}

void Serial::connect_ring(std::initializer_list<Serial*> ports) {
    connect_ring(std::vector<Serial*>(ports));
}

void Serial::connect_ring(const std::vector<Serial*>& ports) {
    std::vector<Serial*> list;
    for (Serial* p : ports) {
        if (p && std::find(list.begin(), list.end(), p) == list.end()) list.push_back(p);
    }
    if (list.size() < 2) return;
    // Drop every old connection (including rings and pending edges).
    for (Serial* p : list) p->disconnect();
    for (Serial* p : list) p->ring_ = list;
}

void Serial::disconnect() {
    clear_link_buffers();
    if (peer_) {
        if (peer_->peer_ == this) {
            peer_->peer_ = nullptr;
            peer_->clear_link_buffers();
        }
        peer_ = nullptr;
    }
    if (!ring_.empty()) {
        std::vector<Serial*> members = ring_;
        ring_.clear();
        for (Serial* p : members) {
            if (p) {
                p->ring_.clear();
                p->clear_link_buffers();
            }
        }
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
    device_pending_ = false;
    if ((sc_ & 0x01) != 0) {
        // Round 40: a new internal-clock transfer does not consume external
        // clock pulses that arrived while the port was unarmed; drop them so
        // they cannot leak into a later external-clock transfer.
        buffered_.clear();
    }
    if ((sc_ & 0x01) && device_ && device_->device_connected() &&
        !peer_ && ring_.empty()) {
        device_in_ = device_->start_byte(sb_);
        device_pending_ = true;
    }
}

void Serial::write_sc(uint8_t value) {
    // SC bit 1 (CGB fast clock) is only writable on CGB hardware.
    const uint8_t next = uint8_t(value & (cgb_ ? 0x83 : 0x81));
    const bool was_active = bits_left_ != 0;
    const bool was_internal = (sc_ & 0x01) != 0;
    if ((next & 0x80) == 0) {
        // Clearing bit 7 aborts a running or pending transfer.
        if (device_pending_ && device_) device_->abort_byte();
        device_pending_ = false;
        bits_left_ = 0;
        shift_out_ = 0;
        timer_ = 0;
        sc_ = next;
        return;
    }
    sc_ = next;
    if (!was_active) {
        start_transfer();
        // Clock edges that arrived before the slave was armed are applied now.
        if ((sc_ & 0x01) == 0) drain_buffered_edges();
        return;
    }
    // Writing SC during an active transfer keeps the remaining bits but
    // switches the clock source/timer when bit 0 changed.
    const bool now_internal = (next & 0x01) != 0;
    if (now_internal && !was_internal) {
        timer_ = int16_t(bit_period());
    } else if (!now_internal && was_internal) {
        timer_ = 0;
        drain_buffered_edges();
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

uint8_t Serial::line_out_bit() const {
    if (!external_clock_pending()) return 1;
    const size_t queued = inflight_.size();
    if (queued >= bits_left_) return 1;
    return uint8_t((sb_ >> (7 - queued)) & 1);
}

uint8_t Serial::clock_from_peer(uint8_t in_bit) {
    // Called by a connected internal-clock master on each bit clock while this
    // port is in external-clock mode. Returns this port's outgoing bit.
    const uint8_t out_bit = uint8_t((sb_ >> 7) & 1);
    shift_bit(in_bit, out_bit);
    if (bits_left_ == 0) complete_transfer();
    return out_bit;
}

bool Serial::link_clock_allowed(const Serial* peer) const {
    // Pan Docs: DMG external-clock inputs recognize up to 500 kHz. A CGB
    // master in fast mode and normal speed clocks at 262144 Hz (works with a
    // DMG partner), but in double speed it reaches 524288 Hz, above the DMG
    // limit. In that one combination the DMG partner is not clocked.
    if (peer && peer->cgb_) return true;
    if (cgb_ && (sc_ & 0x02) && double_speed_) return false;
    return true;
}

void Serial::schedule_clock_edge(uint8_t in_bit, int delay) {
    // The delay is the host-configurable clock-path latency (default 8 T on
    // GameBoy links = Serial::kDefaultLinkDelay, an explicit ESTIMATE/Schätzung
    // with no measured hardware source; see serial.hpp; re-confirmed in round
    // 33). Data is sampled from the peer at edge delivery, so only clock edges
    // are delayed and analog cable effects are outside this model.
    if (delay <= 0) {
        deliver_clock_edge(in_bit);
        return;
    }
    if (inflight_.size() >= kMaxInflightEdges) return;
    ClockEdge edge;
    edge.bit = in_bit;
    edge.delay = delay;
    inflight_.push_back(edge);
}

void Serial::deliver_clock_edge(uint8_t in_bit) {
    if (!accepts_external_clock()) {
        // Internal clock selected: external clock pulses are ignored and not
        // buffered (round 40; avoids stale edges from a second internal-clock
        // master corrupting a later external-clock transfer).
        return;
    }
    if (external_clock_pending()) {
        const uint8_t out_bit = uint8_t((sb_ >> 7) & 1);
        shift_bit(in_bit, out_bit);
        if (bits_left_ == 0) complete_transfer();
    } else if (buffered_.size() < kMaxBufferedEdges) {
        // The port is not armed yet: keep the clock edge for later (round 13
        // model; hardware ignores pulses while SC.7 = 0, see README round 40).
        buffered_.push_back(in_bit);
    }
}

void Serial::advance_edges(int t_cycles) {
    size_t i = 0;
    while (i < inflight_.size()) {
        inflight_[i].delay -= t_cycles;
        if (inflight_[i].delay <= 0) {
            const uint8_t bit = inflight_[i].bit;
            inflight_.erase(inflight_.begin() + std::ptrdiff_t(i));
            deliver_clock_edge(bit);
        } else {
            ++i;
        }
    }
}

void Serial::drain_buffered_edges() {
    while (!buffered_.empty() && external_clock_pending()) {
        const uint8_t bit = buffered_.front();
        buffered_.erase(buffered_.begin());
        deliver_clock_edge(bit);
    }
}

void Serial::skip_bit_internal() {
    const uint8_t out_bit = uint8_t((sb_ >> 7) & 1);
    uint8_t in_bit = 1;  // no partner / partner idle: line floats high
    if (!ring_.empty()) {
        // Ring: capture every port's outgoing bit before any port shifts.
        const size_t n = ring_.size();
        std::vector<uint8_t> out_bits(n, 1);
        size_t self_index = n;
        for (size_t i = 0; i < n; ++i) {
            Serial* p = ring_[i];
            if (p == this) self_index = i;
            if (p == this) out_bits[i] = out_bit;
            else out_bits[i] = p->line_out_bit();
        }
        if (self_index < n) {
            in_bit = out_bits[(self_index + n - 1) % n];
            for (size_t i = 0; i < n; ++i) {
                if (i == self_index) continue;
                Serial* target = ring_[i];
                if (!target->accepts_external_clock() || !link_clock_allowed(target)) continue;
                target->schedule_clock_edge(out_bits[(i + n - 1) % n], cable_delay_);
            }
        }
    } else if (peer_) {
        if (peer_->accepts_external_clock() && link_clock_allowed(peer_)) {
            in_bit = peer_->line_out_bit();
            peer_->schedule_clock_edge(out_bit, cable_delay_);
        }
    } else if (device_pending_) {
        const int shifted = 8 - int(bits_left_);
        in_bit = uint8_t((device_in_ >> (7 - shifted)) & 1);
    }
    shift_bit(in_bit, out_bit);
    if (bits_left_ == 0) {
        if (device_pending_) {
            device_pending_ = false;
            if (device_) device_->end_byte(shift_out_);
        }
        complete_transfer();
    }
}

void Serial::tick(int t_cycles) {
    if (t_cycles <= 0) return;
    if (!inflight_.empty()) advance_edges(t_cycles);
    if (external_clock_pending() && !buffered_.empty()) drain_buffered_edges();
    if (bits_left_ == 0 || (sc_ & 0x01) == 0) return;  // idle or external clock
    timer_ = int16_t(timer_ - t_cycles);
    while (bits_left_ > 0 && timer_ <= 0) {
        timer_ = int16_t(timer_ + bit_period());
        skip_bit_internal();
    }
}

void Serial::tick_stopped(int t_cycles) {
    if (t_cycles <= 0) return;
    // Round 40: in low-power STOP only the external-clock cable path runs.
    // Delayed clock edges from a running partner are still delivered (and can
    // complete an armed slave, raising IF without waking STOP); the internal
    // clock timer stays frozen with the system clock.
    if (!inflight_.empty()) advance_edges(t_cycles);
    if (external_clock_pending() && !buffered_.empty()) drain_buffered_edges();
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
    // The log, callback, link peer/ring, cable delay and pending link edges
    // are host state, not machine state; loading starts a fresh log and drops
    // stale link edges.
    if (s.reading()) {
        log_.clear();
        clear_link_buffers();
        device_pending_ = false;
        device_in_ = 0;
    }
}

}  // namespace polycore::gb
