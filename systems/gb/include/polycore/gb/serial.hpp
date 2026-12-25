#pragma once

#include <cstdint>
#include <initializer_list>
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
// Three or four ports can be coupled in a ring with connect_ring(); on every
// clock edge each port sends its outgoing bit to the next port and receives
// the previous port's bit. Clock edges that arrive while a port is not yet
// armed in external-clock mode are buffered (up to one byte) and applied as
// soon as SC.7 is set. A configurable cable delay (in Serial::tick() ticks)
// delays delivery of clock edges to the other port(s).
// Optional bit-level device on the link port (Game Boy Printer). The host
// clocks transfers; the device supplies one response byte per internal-clock
// transfer and receives the byte after all 8 bits shifted.
class SerialDevice {
public:
    virtual ~SerialDevice() = default;
    virtual bool device_connected() const = 0;
    virtual uint8_t start_byte(uint8_t outgoing) = 0;
    virtual void end_byte(uint8_t sent) = 0;
    virtual void abort_byte() {}
};

class Serial {
public:
    // Default propagation delay used by GameBoy::connect_serial()/ring()
    // unless the host sets a delay explicitly.
    //
    // ESTIMATE, NOT A SOURCED HARDWARE VALUE: Pan Docs specifies the serial
    // clock rates (8192 Hz, 16384 Hz in double speed, 262144 Hz CGB fast,
    // 524288 Hz CGB fast double speed) and requires the external-clock side to
    // arm before the master clocks, but no primary source (Pan Docs, SameBoy,
    // or a published measurement) gives a numeric cable/logic propagation
    // delay in T-cycles. 8 T-cycles (two M-cycles) is chosen as an explicit
    // modelling value: it is shorter than the fastest bit period (16 T at
    // 524288 Hz = half a bit, 2 M-cycles) and makes the slave complete one
    // M-cycle after the master at that rate.
    //
    // MODEL LIMIT: only clock edges from the clocking port to its peer(s) are
    // delayed; the data line is sampled from the peer when the edge arrives,
    // so the return path has no separate delay. Analog effects (rise time,
    // pull-up/disconnect ~20 us, cable length and board revision) are not
    // modelled. A host can override the value with set_cable_delay(0..65535).
    // Round 33 keeps this explicitly as a SCHÄTZUNG/estimate: test_round33
    // pins the 8 T default behavior against the 0-T alternative.
    static constexpr int kDefaultLinkDelay = 8;

    struct Callbacks {
        void* user = nullptr;
        // Called for each completed 8-bit transfer: sent = byte shifted out,
        // received = byte shifted in (what SB held at completion).
        void (*on_transfer)(void* user, uint8_t sent, uint8_t received) = nullptr;
    };

    explicit Serial(IrqSink* irq = nullptr);
    ~Serial();

    void set_irq_sink(IrqSink* irq) { irq_ = irq; }
    void set_device(SerialDevice* device) {
        if (device_ == device) return;
        device_ = device;
        device_pending_ = false;
    }
    SerialDevice* device() const { return device_; }
    // GB27 extension state for a transfer that is mid-byte during a save.
    bool device_pending() const { return device_pending_; }
    uint8_t device_in_byte() const { return device_in_; }
    void restore_device_state(bool pending, uint8_t byte) {
        device_pending_ = pending && device_ != nullptr && device_->device_connected();
        device_in_ = byte;
    }
    void set_cgb(bool cgb) { cgb_ = cgb; }
    // CGB double-speed mode: serial shifts twice as fast in real time (the
    // GameBoy ticks the port every CPU M-cycle, so Serial sees the same
    // bit_period() but the CPU runs twice as many M-cycles per PPU dot).
    void set_double_speed(bool fast) { double_speed_ = fast; }
    bool double_speed() const { return double_speed_; }
    void set_callbacks(Callbacks callbacks) { callbacks_ = callbacks; }
    void reset();

    void tick(int t_cycles);
    // Advances only the cable side (delayed clock edges and buffered
    // pulses), not the internal clock timer. Used during low-power STOP: the
    // system clock and oscillator halt, so an internal-clock transfer freezes,
    // but the SIO external-clock path still shifts incoming clocks (Nintendo
    // Game Boy Programming Manual p.23: "all operation is halted except that
    // of the SIO external clock"; SameBoy timers_run returns while stopped,
    // GB_serial_set_data_bit still shifts).
    void tick_stopped(int t_cycles);

    uint8_t read_sb() const { return sb_; }
    uint8_t read_sc() const;
    void write_sb(uint8_t value) { sb_ = value; }
    void write_sc(uint8_t value);

    // True while SC bit 7 is set (a transfer is active, internal or external).
    bool transferring() const { return (sc_ & 0x80) != 0 && bits_left_ > 0; }
    bool internal_clock() const { return transferring() && (sc_ & 0x01) != 0; }
    bool external_clock_pending() const { return transferring() && (sc_ & 0x01) == 0; }
    // True when the port selects the external clock (SC.0 = 0). A port with
    // the internal clock selected ignores external clock pulses (Nintendo
    // Game Boy Programming Manual: select the clock before setting SC.7;
    // SameBoy GB_serial_set_data_bit returns while SC.0 is set). Round 40:
    // two simultaneous internal-clock masters therefore do not buffer each
    // other's clocks; both complete with 0xFF input (SameBoy/libretro model).
    bool accepts_external_clock() const { return (sc_ & 0x01) == 0; }
    // True while a transfer or a delayed/buffered clock edge is pending.
    bool has_pending_activity() const {
        return transferring() || !inflight_.empty() || !buffered_.empty();
    }

    // Host interface: deliver a byte from a virtual link partner. Clocks an
    // active external-clock transfer with the byte's 8 bits (MSB first) and
    // completes it; returns false when no external-clock transfer is pending
    // (or the port is coupled to a peer that drives the clock).
    bool send_byte(uint8_t value);

    // Bit this port puts on the data line for its next external clock edge.
    // Returns 1 when the port is not armed or its transfer finishes before
    // that edge; otherwise it looks past already queued clock edges so a
    // partner that runs ahead still samples the correct outgoing bit.
    uint8_t line_out_bit() const;

    // Host interface: cable delay in Serial::tick() ticks (low-level default
    // 0; GameBoy links default to the estimated kDefaultLinkDelay = 8 T).
    // The clock-emitting port delays each edge sent to its peer(s) by this
    // amount; only the clock path is delayed (see kDefaultLinkDelay).
    void set_cable_delay(int t_cycles) { cable_delay_ = t_cycles < 0 ? 0 : t_cycles; }
    int cable_delay() const { return cable_delay_; }

    // Couple this port with another one (nullptr disconnects both sides).
    // The peer is a host connection, not part of the save-state.
    void connect(Serial* peer);
    void disconnect();

    // Couple 3-4 ports in a ring: port i sends to port (i+1) % N and receives
    // from port (i+N-1) % N. One port in the ring must generate the internal
    // clock; the others use external clock. Existing connections are dropped.
    static void connect_ring(std::initializer_list<Serial*> ports);
    static void connect_ring(const std::vector<Serial*>& ports);

    // Completed transfers (bytes shifted out of SB), for test ROMs/debugging.
    // The log is debug output and not part of the save-state.
    const std::vector<uint8_t>& log() const { return log_; }
    void clear_log() { log_.clear(); }

    void serialize(StateIO& s);

private:
    struct ClockEdge {
        uint8_t bit = 0;
        int delay = 0;
    };

    IrqSink* irq_;
    uint8_t sb_ = 0;
    uint8_t sc_ = 0;  // stored bits: 7 (enable/active), 1 (CGB fast clock), 0 (internal clock)
    uint8_t bits_left_ = 0;
    uint8_t shift_out_ = 0;
    int16_t timer_ = 0;
    bool cgb_ = false;
    bool double_speed_ = false;
    int cable_delay_ = 0;
    Callbacks callbacks_;
    Serial* peer_ = nullptr;
    SerialDevice* device_ = nullptr;  // host link-port device (not serialized)
    uint8_t device_in_ = 0;
    bool device_pending_ = false;
    std::vector<Serial*> ring_;  // shared ring membership (not serialized)
    std::vector<ClockEdge> inflight_;  // delayed cable clock edges
    std::vector<uint8_t> buffered_;    // edges received before SC.7 was set
    std::vector<uint8_t> log_;

    int bit_period() const { return (cgb_ && (sc_ & 0x02)) ? 16 : 512; }
    void start_transfer();
    void shift_bit(uint8_t in_bit, uint8_t out_bit);
    void skip_bit_internal();
    void complete_transfer();
    uint8_t clock_from_peer(uint8_t in_bit);
    void clear_ring();
    void clear_link_buffers();
    bool link_clock_allowed(const Serial* peer) const;
    void schedule_clock_edge(uint8_t in_bit, int delay);
    void deliver_clock_edge(uint8_t in_bit);
    void advance_edges(int t_cycles);
    void drain_buffered_edges();
};

}  // namespace polycore::gb
