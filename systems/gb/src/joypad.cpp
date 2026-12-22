#include "polycore/gb/joypad.hpp"

namespace polycore::gb {

Joypad::Joypad(IrqSink* irq) : irq_(irq) { reset(); }

void Joypad::reset() {
    // Post-boot P1 = $CF: both button groups selected, no button pressed.
    select_ = 0x00;
    buttons_ = 0;
    line_low_ = 0;
    wake_edge_ = false;
}

uint8_t Joypad::lines() const {
    uint8_t result = 0x0F;
    if ((select_ & 0x10) == 0) {
        // Direction keys selected: bit0 Right, bit1 Left, bit2 Up, bit3 Down.
        if (buttons_ & buttons::kRight) result &= uint8_t(~0x01);
        if (buttons_ & buttons::kLeft) result &= uint8_t(~0x02);
        if (buttons_ & buttons::kUp) result &= uint8_t(~0x04);
        if (buttons_ & buttons::kDown) result &= uint8_t(~0x08);
    }
    if ((select_ & 0x20) == 0) {
        // Action buttons selected: bit0 A, bit1 B, bit2 Select, bit3 Start.
        if (buttons_ & buttons::kA) result &= uint8_t(~0x01);
        if (buttons_ & buttons::kB) result &= uint8_t(~0x02);
        if (buttons_ & buttons::kSelect) result &= uint8_t(~0x04);
        if (buttons_ & buttons::kStart) result &= uint8_t(~0x08);
    }
    return result;
}

uint8_t Joypad::read() const {
    return uint8_t(0xC0 | (select_ & 0x30) | lines());
}

void Joypad::update_irq() {
    const uint8_t low = (lines() != 0x0F) ? 1 : 0;
    if (low && !line_low_) {
        wake_edge_ = true;
        if (irq_) irq_->request_irq(kIrqJoypad);
    }
    line_low_ = low;
}

void Joypad::write(uint8_t value) {
    select_ = uint8_t(value & 0x30);
    update_irq();
}

void Joypad::set_buttons(uint8_t mask) {
    buttons_ = mask;
    update_irq();
}

void Joypad::serialize(StateIO& s) {
    s.value(select_);
    s.value(buttons_);
    s.value(line_low_);
    s.boolean(wake_edge_);
}

void Joypad::deserialize_legacy(StateIO& s, int layout) {
    s.value(select_);
    s.value(buttons_);
    s.value(line_low_);
    if (layout == 4) {
        s.boolean(wake_edge_);
    } else {
        wake_edge_ = false;
    }
}

}  // namespace polycore::gb
