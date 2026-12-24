#include "polycore/gb/timer.hpp"

namespace polycore::gb {

namespace {
// Counter bits selected by TAC bits 0-1 (4096 Hz, 262144 Hz, 65536 Hz, 16384 Hz).
constexpr int kClockBits[4] = {9, 3, 5, 7};
}  // namespace

Timer::Timer(IrqSink* irq) : irq_(irq) { reset(); }

void Timer::reset(bool post_boot) {
    // Post-boot value of DIV is 0xAB on DMG/CGB hardware; a boot ROM starts
    // from the power-on value 0.
    counter_ = post_boot ? 0xABCC : 0x0000;
    tima_ = 0;
    tma_ = 0;
    tac_ = 0;
    overflow_delay_ = 0;
    reload_cycle_ = 0;
    prev_signal_ = 0;
}

uint8_t Timer::selected_bit() const {
    return uint8_t((counter_ >> kClockBits[tac_ & 0x03]) & 1);
}

uint8_t Timer::read(uint8_t reg) const {
    switch (reg) {
        case 0: return uint8_t(counter_ >> 8);
        case 1: return tima_;
        case 2: return tma_;
        case 3: return uint8_t(0xF8 | tac_);
        default: return 0xFF;
    }
}

void Timer::write(uint8_t reg, uint8_t value) {
    switch (reg) {
        case 0: {
            // Resetting DIV can create a falling edge on the TAC-selected bit
            // and clock TIMA once (same effect as a normal counter edge).
            const bool was_high = (tac_ & 0x04) != 0 && selected_bit() != 0;
            counter_ = 0;
            if (was_high) increment_tima();
            prev_signal_ = 0;
            break;
        }
        case 1:
            if (reload_cycle_ != 0) {
                // Cycle B: the write is ignored; TIMA keeps copying TMA until
                // the end of the cycle (Pan Docs rule 2; SameBoy memory.c
                // GB_IO_TIMA ignores writes while tima_reload_state is
                // GB_TIMA_RELOADED).
                break;
            }
            // Cycle A (overflow_delay_ > 0): writing TIMA cancels the reload
            // and the timer IF flag; the written value stays (Pan Docs rule
            // 1). Outside the overflow window this is a normal write.
            tima_ = value;
            overflow_delay_ = 0;
            break;
        case 2:
            tma_ = value;
            if (reload_cycle_ != 0) {
                // Cycle B: TIMA constantly copies TMA, so a TMA write reaches
                // TIMA in the same cycle (Pan Docs rule 3; SameBoy memory.c
                // GB_IO_TMA copies when the state is not GB_TIMA_RUNNING).
                tima_ = value;
            }
            break;
        case 3: {
            // Pan Docs "Timer Obscure Behaviour" + SameBoy Core/timing.c
            // GB_emulate_timer_glitch. On DMG the AND gate sits before the
            // falling-edge detector, so disabling TAC (or switching to a bit
            // reading 0) while the old selected bit is 1 sends one tick. On
            // CGB the detector sits after the mux and the enable AND gates
            // its output: disabling never ticks ("This does not happen on
            // Color models"), while a clock-select 1->0 transition with the
            // timer enabled still ticks. Enabling never ticks at the write
            // itself (first tick at the next falling edge); for the Color
            // case of enabling with a clock change while the old bit was 1,
            // Pan Docs says "may or may not" tick. MODEL VALUE: no tick,
            // matching SameBoy's old-TAC-enabled guard.
            const bool old_enabled = (tac_ & 0x04) != 0;
            const bool old_bit = selected_bit() != 0;
            const bool old_signal = old_enabled && old_bit;
            tac_ = uint8_t(value & 0x07);
            const bool new_enabled = (tac_ & 0x04) != 0;
            const bool new_bit = selected_bit() != 0;
            const bool new_signal = new_enabled && new_bit;
            if (cgb_) {
                if (old_enabled && new_enabled && old_bit && !new_bit) {
                    increment_tima();
                }
            } else if (old_signal && !new_signal) {
                increment_tima();
            }
            prev_signal_ = new_signal ? 1 : 0;
            break;
        }
        default:
            break;
    }
}

void Timer::increment_tima() {
    if (tima_ == 0xFF) {
        tima_ = 0x00;
        overflow_delay_ = 4;  // cycle A begins: TIMA reads $00 for one M-cycle
        reload_cycle_ = 0;
    } else {
        ++tima_;
    }
}

void Timer::tick_one() {
    // Cycle B: for four T-cycles after the reload TIMA copies its input (TMA,
    // or a pending CPU write). SameBoy timing.c models the reload as a four
    // T-cycle state. Writing TIMA in this window is ignored (write()), so the
    // force at the end of the cycle keeps TIMA at TMA.
    if (reload_cycle_ != 0) {
        --reload_cycle_;
        if (reload_cycle_ == 0) tima_ = tma_;
    }
    // Cycle A: reload + IF exactly one M-cycle after the overflow tick.
    if (overflow_delay_ != 0) {
        --overflow_delay_;
        if (overflow_delay_ == 0) {
            tima_ = tma_;
            reload_cycle_ = 4;
            if (irq_) irq_->request_irq(kIrqTimer);
        }
    }

    const uint16_t old_counter = counter_;
    ++counter_;

    if (tac_ & 0x04) {
        // First tick after enabling follows the next falling edge of the
        // selected counter bit (system counter keeps its phase; no reset on
        // TAC writes). Pan Docs "Timer Obscure Behaviour" mux/edge detector;
        // SameBoy timing.c advances the internal divider counter freely.
        const int bit = kClockBits[tac_ & 0x03];
        const uint8_t signal = uint8_t((counter_ >> bit) & 1);
        (void)old_counter;
        if (prev_signal_ && !signal) {
            increment_tima();
        }
        prev_signal_ = signal;
    }
}

void Timer::tick(int t_cycles) {
    for (int i = 0; i < t_cycles; ++i) {
        tick_one();
    }
}

void Timer::serialize(StateIO& s) {
    s.value(counter_);
    s.value(tima_);
    s.value(tma_);
    s.value(tac_);
    s.value(overflow_delay_);
    s.value(prev_signal_);
}

void Timer::serialize_round33(StateIO& s) {
    s.value(reload_cycle_);
}

}  // namespace polycore::gb
