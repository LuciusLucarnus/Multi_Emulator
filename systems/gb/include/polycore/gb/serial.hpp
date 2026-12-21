#pragma once

#include <cstdint>
#include <vector>

#include "polycore/gb/gb_bus.hpp"
#include "polycore/gb/state.hpp"

namespace polycore::gb {

// Serial port stub for the Game Boy link port.
// Internal-clock transfers shift SB out (shifting in 1s) at 8192 Hz
// (or 262144 Hz on CGB when SC bit 1 is set) and raise the serial interrupt
// after 8 bits. External-clock transfers stay pending because there is no
// link partner; they can be aborted by clearing SC bit 7.
class Serial {
public:
    explicit Serial(IrqSink* irq = nullptr);

    void set_irq_sink(IrqSink* irq) { irq_ = irq; }
    void set_cgb(bool cgb) { cgb_ = cgb; }
    void reset();

    void tick(int t_cycles);

    uint8_t read_sb() const { return sb_; }
    uint8_t read_sc() const;
    void write_sb(uint8_t value) { sb_ = value; }
    void write_sc(uint8_t value);

    bool transferring() const { return (sc_ & 0x80) != 0 && bits_left_ > 0; }

    // Completed transfers (bytes shifted out of SB), for test ROMs/debugging.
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
    std::vector<uint8_t> log_;

    int bit_period() const { return (sc_ & 0x02) ? 16 : 512; }
};

}  // namespace polycore::gb
