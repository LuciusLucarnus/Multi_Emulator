#pragma once

#include <cstdint>

#include "polycore/gb/gb_bus.hpp"
#include "polycore/gb/state.hpp"

namespace polycore::gb {

// Sharp SM83 timer: DIV (FF04), TIMA (FF05), TMA (FF06), TAC (FF07).
// Runs at the CPU clock (T-cycles). TIMA is incremented on the falling edge
// of a selectable bit of the internal 16-bit counter. An overflow reloads
// TIMA from TMA and raises the timer interrupt 4 T-cycles later.
//
// Round 33 accuracy area: timer write timing in the overflow window.
// Sources: Pan Docs "Timer Obscure Behaviour" (overflow on cycle A leaves
// TIMA=$00 and delays reload + IF to cycle B one M-cycle later; TIMA write in
// A cancels reload and IF; TIMA write in B is ignored; TMA write in B is
// copied to TIMA in the same cycle; DIV/TAC writes do not stop reload/IF),
// Mooneye tima_reload / tima_write_reloading / tma_write_reloading /
// rapid_toggle (known TIMA values), and SameBoy Core/timing.c + Core/memory.c
// (GB_IO_TIMA ignores writes while GB_TIMA_RELOADED, GB_IO_TMA copies to TIMA
// outside GB_TIMA_RUNNING, 4 T reload delay). Pan Docs is followed for the
// IF suppression on a TIMA write in cycle A; SameBoy sets IF anyway (the
// Mooneye tests do not read IF in that case). The CGB TAC-disable quirk and
// the console-specific TAC-enable tick are not modelled (Pan Docs: varies
// between individual consoles).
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
    // Cycle A pending: overflow happened, reload + IF are 1..4 T away.
    bool reload_pending() const { return overflow_delay_ != 0; }
    // Cycle B active: TIMA was reloaded, 1..4 T of the reload M-cycle remain.
    bool reload_cycle_active() const { return reload_cycle_ != 0; }

    // PGB1 v5 body layout (6 bytes); unchanged since round 14.
    void serialize(StateIO& s);
    // GB27 v6 extension tail: cycle-B countdown.
    void serialize_round33(StateIO& s);
    void reset_round33_state() { reload_cycle_ = 0; }

private:
    IrqSink* irq_;
    uint16_t counter_ = 0;
    uint8_t tima_ = 0;
    uint8_t tma_ = 0;
    uint8_t tac_ = 0;             // only the low 3 bits are stored
    uint8_t overflow_delay_ = 0;  // cycle A: T-cycles left until the TIMA reload
    uint8_t reload_cycle_ = 0;    // cycle B: T-cycles left copying TMA -> TIMA
    uint8_t prev_signal_ = 0;     // previous level of the selected counter bit

    void tick_one();
    void increment_tima();
    uint8_t selected_bit() const;
};

}  // namespace polycore::gb
