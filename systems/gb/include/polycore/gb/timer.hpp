#pragma once

#include <cstdint>

#include "polycore/gb/gb_bus.hpp"
#include "polycore/gb/state.hpp"

namespace polycore::gb {

// Sharp SM83 timer: DIV (FF04), TIMA (FF05), TMA (FF06), TAC (FF07).
// Runs at the CPU clock (T-cycles). TIMA is incremented on the falling edge
// of a selectable bit of the internal 16-bit counter. An overflow reloads
// TIMA from TMA and raises the timer interrupt 4 T-cycles later.
class Timer {
public:
    explicit Timer(IrqSink* irq = nullptr);

    void set_irq_sink(IrqSink* irq) { irq_ = irq; }
    // post_boot = false starts from power-on (DIV counter = 0) for boot ROMs.
    void reset(bool post_boot = true);
    void tick(int t_cycles);

    uint8_t read(uint8_t reg) const;  // 0=DIV, 1=TIMA, 2=TMA, 3=TAC
    void write(uint8_t reg, uint8_t value);

    // Raw 16-bit internal counter (DIV = counter >> 8).
    uint16_t system_counter() const { return counter_; }
    bool reload_pending() const { return overflow_delay_ != 0; }

    void serialize(StateIO& s);

private:
    IrqSink* irq_;
    uint16_t counter_ = 0;
    uint8_t tima_ = 0;
    uint8_t tma_ = 0;
    uint8_t tac_ = 0;             // only the low 3 bits are stored
    uint8_t overflow_delay_ = 0;  // T-cycles left until the TIMA reload (0 = none)
    uint8_t prev_signal_ = 0;     // previous level of the selected counter bit

    void tick_one();
    void increment_tima();
    uint8_t selected_bit() const;
};

}  // namespace polycore::gb
