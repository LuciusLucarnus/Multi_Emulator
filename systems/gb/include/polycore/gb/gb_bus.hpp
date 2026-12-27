#pragma once

#include <cstdint>

namespace polycore::gb {

// Bit positions in the IF / IE registers.
enum InterruptBit : uint8_t {
    kIrqVBlank = 0,
    kIrqStat = 1,
    kIrqTimer = 2,
    kIrqSerial = 3,
    kIrqJoypad = 4,
};

// Small sink for components that raise interrupts (PPU, timer, serial, joypad).
class IrqSink {
public:
    virtual ~IrqSink() = default;
    virtual void request_irq(uint8_t bit) = 0;
};

// Everything the SM83 CPU needs from the rest of the machine.
// The GameBoy class implements this; unit tests use a small flat-memory bus.
class GBBus {
public:
    virtual ~GBBus() = default;
    virtual uint8_t read(uint16_t addr) = 0;
    virtual void write(uint16_t addr, uint8_t value) = 0;
    // Advance the rest of the machine by one CPU machine cycle (4 T-cycles).
    virtual void tick() = 0;
    // IE & IF & 0x1F.
    virtual uint8_t pending_interrupts() const = 0;
    // Separate IE and IF views used by the exact dispatch sampling: IE is
    // read after the high PC push (M3), IF after the low PC push (M4).
    virtual uint8_t interrupt_enable() const { return pending_interrupts(); }
    virtual uint8_t interrupt_flag() const { return pending_interrupts(); }
    // Extra M-cycles before an IME=1 interrupt dispatch from HALT. DMG/SGB
    // have none (CPU::kHaltWakeExtraMCyclesDmg = 0, 20 T total; Mooneye
    // halt_ime1_timing2-GS passes); CGB adds CPU::kHaltWakeExtraMCyclesCgb =
    // 1 M-cycle (24 T total; TCAGBD +4 clocks, Mooneye fails on CGB). MODEL
    // VALUE for CGB (see systems/gb/MODEL.md).
    virtual uint8_t halt_wake_delay_mcycles() const { return 0; }  // CPU::kHaltWakeExtraMCyclesDmg
    // Clear the serviced bit in IF.
    virtual void acknowledge_interrupt(uint8_t bit) = 0;
    // Called after the STOP opcode (and its padding byte) was fetched.
    virtual void cpu_stop() {}
    // Called when a CGB STOP speed-switch wait time has elapsed.
    virtual void cpu_stop_wait_done() {}
    // True when a joypad falling edge terminates a DMG/STOP low-power halt.
    virtual bool stop_wake_requested() { return false; }
};

}  // namespace polycore::gb
