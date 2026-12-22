#pragma once

#include <cstdint>

#include "polycore/gb/gb_bus.hpp"
#include "polycore/gb/state.hpp"

namespace polycore::gb {

// Button bit masks used by set_buttons() / buttons().
namespace buttons {
constexpr uint8_t kRight = 0x01;
constexpr uint8_t kLeft = 0x02;
constexpr uint8_t kUp = 0x04;
constexpr uint8_t kDown = 0x08;
constexpr uint8_t kA = 0x10;
constexpr uint8_t kB = 0x20;
constexpr uint8_t kSelect = 0x40;
constexpr uint8_t kStart = 0x80;
}  // namespace buttons

// Joypad register P1/JOYP (FF00) and joypad interrupt.
class Joypad {
public:
    explicit Joypad(IrqSink* irq = nullptr);

    void set_irq_sink(IrqSink* irq) { irq_ = irq; }
    void reset();

    uint8_t read() const;
    void write(uint8_t value);
    void set_buttons(uint8_t mask);
    uint8_t buttons() const { return buttons_; }

    // Falling edge (high -> low) of the selected input lines: consumes and
    // returns the wake flag used to terminate a DMG STOP low-power halt.
    bool take_wake_edge() {
        const bool v = wake_edge_;
        wake_edge_ = false;
        return v;
    }

    void serialize(StateIO& s);
    // Loads joypad state from old layouts (wake edge exists from layout 4).
    void deserialize_legacy(StateIO& s, int layout);

private:
    IrqSink* irq_;
    uint8_t select_ = 0x30;   // bits 4-5 of P1 (1 = group not selected)
    uint8_t buttons_ = 0;     // pressed buttons, see namespace buttons
    uint8_t line_low_ = 0;    // previous state of the selected input lines
    bool wake_edge_ = false;  // falling edge seen since the last consume

    uint8_t lines() const;
    void update_irq();
};

}  // namespace polycore::gb
