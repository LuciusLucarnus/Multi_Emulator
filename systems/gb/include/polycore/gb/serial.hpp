#pragma once

#include <cstdint>
#include <vector>

#include "polycore/gb/gb_bus.hpp"
#include "polycore/gb/state.hpp"

namespace polycore::gb {

// Game Boy link port (serial): SB/SC, shift register, internal clock
// (8192 Hz, or 262144 Hz on CGB with SC bit 1) and external clock.
//
// Internal-clock transfers shift SB out and shift in the serial-in line
// (1 = 0xFF without a partner, or the connected peer's outgoing bit).
// External-clock transfers wait for clock pulses from a partner: they can be
// clocked bit-by-bit by a connected Serial (internal clock on the other side)
// or completed in one call by the host via send_byte(). A transfer shifts
// exactly 8 bits; at the end SC bit 7 clears, the sent byte is logged and the
// optional completion callback + serial interrupt fire.
//
// Two ports in the same process can be coupled with connect()/disconnect();
// a connected peer's internal-clock transfer clocks this port when it is in
// external-clock mode, exchanging one bit per bit clock (full duplex).
class Serial {
public:
    struct Callbacks {
        void* user = nullptr;
        // Called for each completed 8-bit transfer: sent = byte shifted out,
        // received = byte shifted in (what SB held at completion).
        void (*on_transfer)(void* user, uint8_t sent, uint8_t received) = nullptr;
    };

    explicit Serial(IrqSink* irq = nullptr);
    ~Serial();

    void set_irq_sink(IrqSink* irq) { irq_ = irq; }
    void set_cgb(bool cgb) { cgb_ = cgb; }
    void set_callbacks(Callbacks callbacks) { callbacks_ = callbacks; }
    void reset();

    void tick(int t_cycles);

    uint8_t read_sb() const { return sb_; }
    uint8_t read_sc() const;
    void write_sb(uint8_t value) { sb_ = value; }
    void write_sc(uint8_t value);

    // True while SC bit 7 is set (a transfer is active, internal or external).
    bool transferring() const { return (sc_ & 0x80) != 0 && bits_left_ > 0; }
    bool internal_clock() const { return transferring() && (sc_ & 0x01) != 0; }
    bool external_clock_pending() const { return transferring() && (sc_ & 0x01) == 0; }

    // Host interface: deliver a byte from a virtual link partner. Clocks an
    // active external-clock transfer with the byte's 8 bits (MSB first) and
    // completes it; returns false when no external-clock transfer is pending
    // (or the port is coupled to a peer that drives the clock).
    bool send_byte(uint8_t value);

    // Couple this port with another one (nullptr disconnects both sides).
    // The peer is a host connection, not part of the save-state.
    void connect(Serial* peer);
    void disconnect();

    // Completed transfers (bytes shifted out of SB), for test ROMs/debugging.
    // The log is debug output and not part of the save-state.
    const std::vector<uint8_t>& log() const { return log_; }
    void clear_log() { log_.clear(); }

    void serialize(StateIO& s);

private:
    IrqSink* irq_;
    uint8_t sb_ = 0;
    uint8_t sc_ = 0;  // stored bits: 7 (enable/active), 1 (CGB fast clock), 0 (internal clock)
    uint8_t bits_left_ = 0;
    uint8_t shift_out_ = 0;
    int16_t timer_ = 0;
    bool cgb_ = false;
    Callbacks callbacks_;
    Serial* peer_ = nullptr;
    std::vector<uint8_t> log_;

    int bit_period() const { return (cgb_ && (sc_ & 0x02)) ? 16 : 512; }
    void start_transfer();
    void shift_bit(uint8_t in_bit, uint8_t out_bit);
    void skip_bit_internal();
    void complete_transfer();
    uint8_t clock_from_peer(uint8_t in_bit);
};

}  // namespace polycore::gb
