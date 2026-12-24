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
// Mooneye tests do not read IF in that case).
//
// Round 34 accuracy area: CGB timer TAC quirks (Pan Docs "Timer Obscure
// Behaviour", SameBoy Core/timing.c GB_emulate_timer_glitch).
//  - Monochrome consoles tick TIMA once when TAC is disabled (or switched to
//    another clock bit) while the old selected bit is 1 -> 0. Color models
//    do NOT emit the disable tick (Pan Docs: "This does not happen on Color
//    models"; falling-edge detector after the mux on CGB). set_cgb(true)
//    selects that CGB-model behavior, including CGB DMG-compatibility mode.
//  - Changing clock select while enabled ticks on a 1 -> 0 transition on
//    both models (Pan Docs bullet 2; SameBoy GB_emulate_timer_glitch).
//  - Enabling TAC never ticks at the write itself; the first tick follows the
//    next falling edge of the selected counter bit. If enabling also changes
//    the clock select while the old selected bit is 1, Pan Docs says Color
//    models "may or may not" tick ("varies between individual consoles").
//    MODEL VALUE: no tick, matching SameBoy GB_emulate_timer_glitch (returns
//    when the old TAC was disabled; old_signal gating). This model value is
//    explicitly tested against the rejected tick-on-enable variant.
//  - TAC writes during overflow cycle A/B do not cancel reload/IF (already
//    modelled in round 33); on CGB they also never add the disable tick.
class Timer {
public:
    explicit Timer(IrqSink* irq = nullptr);

    void set_irq_sink(IrqSink* irq) { irq_ = irq; }
    // Selects the timer hardware model: false = monochrome (DMG disable
    // tick), true = Color (no disable tick). Derived by GameBoy from
    // hardware_cgb_ (so CGB in DMG compatibility mode is still CGB hardware);
    // not a separate save-state field.
    void set_cgb(bool cgb) { cgb_ = cgb; }
    bool cgb_mode() const { return cgb_; }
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
    bool cgb_ = false;            // Color hardware timer model (not serialized)

    void tick_one();
    void increment_tima();
    uint8_t selected_bit() const;
};

}  // namespace polycore::gb
