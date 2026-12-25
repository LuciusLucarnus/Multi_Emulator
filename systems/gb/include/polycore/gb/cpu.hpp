#pragma once

#include <cstdint>

#include "polycore/gb/gb_bus.hpp"
#include "polycore/gb/state.hpp"

namespace polycore::gb {

// Sharp SM83 (LR35902) CPU.
// All documented instructions (base opcodes and 0xCB prefix) with exact flags.
// Every memory access and internal machine cycle calls GBBus::tick() once per
// M-cycle, so timers, PPU and APU advance at M-cycle granularity.
// Undefined opcodes lock the CPU (real hardware behaviour).
class CPU {
public:
    // Flag bits in F.
    static constexpr uint8_t kFlagZ = 0x80;
    static constexpr uint8_t kFlagN = 0x40;
    static constexpr uint8_t kFlagH = 0x20;
    static constexpr uint8_t kFlagC = 0x10;

    explicit CPU(GBBus& bus);

    // Sets the post-boot register values (Game Boy without boot ROM).
    // cgb = full CGB mode, compat = CGB hardware in DMG compatibility mode.
    void reset(bool cgb, bool compat = false);
    void set_post_boot_registers(bool cgb, bool compat = false);
    // Power-on state used when a boot ROM is mapped (PC = 0, registers 0).
    void power_on_reset();

    // Executes one instruction (or services an interrupt). Returns T-cycles.
    int step();

    // Registers (public for tests and the debugger).
    uint8_t a = 0x01;
    uint8_t f = 0xB0;
    uint8_t b = 0x00;
    uint8_t c = 0x13;
    uint8_t d = 0x00;
    uint8_t e = 0xD8;
    uint8_t h = 0x01;
    uint8_t l = 0x4D;
    uint16_t sp = 0xFFFE;
    uint16_t pc = 0x0100;
    bool ime = false;
    bool ei_pending = false;
    bool halted = false;
    bool halt_bug = false;
    bool locked = false;
    // STOP state: either a CGB speed-switch wait time (M-cycles remaining)
    // or a low-power halt that ends on a joypad falling edge.
    bool stop_halt = false;
    uint16_t stop_wait = 0;  // remaining CPU M-cycles of the STOP wait

    bool stopped() const { return stop_halt || stop_wait != 0; }
    void begin_stop_wait(uint16_t mcycles) {
        stop_halt = false;
        stop_wait = mcycles;
    }
    void begin_stop_halt() {
        stop_halt = true;
        stop_wait = 0;
    }

    uint16_t af() const { return uint16_t((a << 8) | (f & 0xF0)); }
    uint16_t bc() const { return uint16_t((b << 8) | c); }
    uint16_t de() const { return uint16_t((d << 8) | e); }
    uint16_t hl() const { return uint16_t((h << 8) | l); }
    void set_af(uint16_t v) {
        a = uint8_t(v >> 8);
        f = uint8_t(v & 0xF0);
    }
    void set_bc(uint16_t v) {
        b = uint8_t(v >> 8);
        c = uint8_t(v);
    }
    void set_de(uint16_t v) {
        d = uint8_t(v >> 8);
        e = uint8_t(v);
    }
    void set_hl(uint16_t v) {
        h = uint8_t(v >> 8);
        l = uint8_t(v);
    }

    void serialize(StateIO& s);
    // Loads the CPU part of save-state layouts 1/2/31-33/4.
    void deserialize_legacy(StateIO& s, int layout);

private:
    GBBus& bus_;
    int cycles_ = 0;  // T-cycles consumed by the current step()

    // Bus helpers (each adds the M-cycle ticks).
    uint8_t fetch_opcode();  // opcode fetch, honours the HALT bug
    uint8_t fetch_byte();    // operand fetch
    uint16_t fetch_word();
    uint8_t read8(uint16_t addr);
    void write8(uint16_t addr, uint8_t value);
    void internal();         // one internal M-cycle
    uint16_t pop16();
    void push16(uint16_t value);

    // Register helpers
    uint8_t get_r(int index);
    void set_r(int index, uint8_t value);
    uint16_t get_rp(int index) const;   // BC, DE, HL, SP
    void set_rp(int index, uint16_t value);
    uint16_t get_rp2(int index) const;  // BC, DE, HL, AF
    void set_rp2(int index, uint16_t value);

    // Execution
    void execute(uint8_t opcode);
    void cb_instruction();
    void handle_interrupt(uint8_t bit);
    void dispatch_interrupt_after_m1();
    void lock(uint8_t opcode);
    bool condition(int index) const;
    void set_flag(uint8_t flag, bool on);
    void set_flags(bool z, bool n, bool h, bool c);
    void alu(int op, uint8_t value);
    void alu_add(uint8_t value, bool carry_in);
    void alu_sub(uint8_t value, bool carry_in, bool store);
    void add_hl(uint16_t value);
    void add_sp_signed(int8_t offset);
    void daa();
};

}  // namespace polycore::gb
