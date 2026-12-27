#include "polycore/gb/cpu.hpp"

namespace polycore::gb {

CPU::CPU(GBBus& bus) : bus_(bus) {
    set_post_boot_registers(false);
}

void CPU::set_post_boot_registers(bool cgb, bool compat) {
    if (cgb) {
        a = 0x11;
        f = 0x80;
        b = 0x00;
        c = 0x00;
        d = 0xFF;
        e = 0x56;
        h = 0x00;
        l = 0x0D;
    } else if (compat) {
        // CGB hardware in DMG compatibility mode (Pan Docs): A=$11, F=$80,
        // C=$00, D=$00, E=$08. B and HL depend on the cartridge header/boot
        // ROM; without a boot ROM use deterministic B=$00 and HL=$007C.
        a = 0x11;
        f = 0x80;
        b = 0x00;
        c = 0x00;
        d = 0x00;
        e = 0x08;
        h = 0x00;
        l = 0x7C;
    } else {
        a = 0x01;
        f = 0xB0;
        b = 0x00;
        c = 0x13;
        d = 0x00;
        e = 0xD8;
        h = 0x01;
        l = 0x4D;
    }
    sp = 0xFFFE;
    pc = 0x0100;
    ime = false;
    ei_pending = false;
    halted = false;
    halt_bug = false;
    locked = false;
    stop_halt = false;
    stop_wait = 0;
    cycles_ = 0;
}

void CPU::reset(bool cgb, bool compat) {
    set_post_boot_registers(cgb, compat);
}

void CPU::power_on_reset() {
    a = 0;
    f = 0;
    b = 0;
    c = 0;
    d = 0;
    e = 0;
    h = 0;
    l = 0;
    sp = 0;
    pc = 0;
    ime = false;
    ei_pending = false;
    halted = false;
    halt_bug = false;
    locked = false;
    stop_halt = false;
    stop_wait = 0;
    cycles_ = 0;
}

// ---------------------------------------------------------------------------
// Bus helpers
// ---------------------------------------------------------------------------

uint8_t CPU::fetch_opcode() {
    const uint8_t v = bus_.read(pc);
    if (halt_bug) {
        halt_bug = false;  // PC is not incremented for this fetch
    } else {
        ++pc;
    }
    bus_.tick();
    cycles_ += 4;
    return v;
}

uint8_t CPU::fetch_byte() {
    const uint8_t v = bus_.read(pc);
    ++pc;
    bus_.tick();
    cycles_ += 4;
    return v;
}

uint16_t CPU::fetch_word() {
    const uint16_t lo = fetch_byte();
    const uint16_t hi = fetch_byte();
    return uint16_t(lo | (hi << 8));
}

uint8_t CPU::read8(uint16_t addr) {
    const uint8_t v = bus_.read(addr);
    bus_.tick();
    cycles_ += 4;
    return v;
}

void CPU::write8(uint16_t addr, uint8_t value) {
    bus_.write(addr, value);
    bus_.tick();
    cycles_ += 4;
}

void CPU::internal() {
    bus_.tick();
    cycles_ += 4;
}

uint16_t CPU::pop16() {
    const uint8_t lo = read8(sp++);
    const uint8_t hi = read8(sp++);
    return uint16_t(lo | (hi << 8));
}

void CPU::push16(uint16_t value) {
    --sp;
    write8(sp, uint8_t(value >> 8));
    --sp;
    write8(sp, uint8_t(value & 0xFF));
}

// ---------------------------------------------------------------------------
// Register helpers
// ---------------------------------------------------------------------------

uint8_t CPU::get_r(int index) {
    switch (index) {
        case 0: return b;
        case 1: return c;
        case 2: return d;
        case 3: return e;
        case 4: return h;
        case 5: return l;
        case 6: return read8(hl());
        default: return a;
    }
}

void CPU::set_r(int index, uint8_t value) {
    switch (index) {
        case 0: b = value; break;
        case 1: c = value; break;
        case 2: d = value; break;
        case 3: e = value; break;
        case 4: h = value; break;
        case 5: l = value; break;
        case 6: write8(hl(), value); break;
        default: a = value; break;
    }
}

uint16_t CPU::get_rp(int index) const {
    switch (index) {
        case 0: return bc();
        case 1: return de();
        case 2: return hl();
        default: return sp;
    }
}

void CPU::set_rp(int index, uint16_t value) {
    switch (index) {
        case 0: set_bc(value); break;
        case 1: set_de(value); break;
        case 2: set_hl(value); break;
        default: sp = value; break;
    }
}

uint16_t CPU::get_rp2(int index) const {
    switch (index) {
        case 0: return bc();
        case 1: return de();
        case 2: return hl();
        default: return af();
    }
}

void CPU::set_rp2(int index, uint16_t value) {
    switch (index) {
        case 0: set_bc(value); break;
        case 1: set_de(value); break;
        case 2: set_hl(value); break;
        default: set_af(value); break;
    }
}

// ---------------------------------------------------------------------------
// Flags and ALU
// ---------------------------------------------------------------------------

void CPU::set_flag(uint8_t flag, bool on) {
    if (on) f |= flag;
    else f = uint8_t(f & ~flag);
}

void CPU::set_flags(bool z, bool n, bool h, bool c) {
    f = uint8_t((z ? kFlagZ : 0) | (n ? kFlagN : 0) | (h ? kFlagH : 0) | (c ? kFlagC : 0));
}

bool CPU::condition(int index) const {
    switch (index & 3) {
        case 0: return (f & kFlagZ) == 0;  // NZ
        case 1: return (f & kFlagZ) != 0;  // Z
        case 2: return (f & kFlagC) == 0;  // NC
        default: return (f & kFlagC) != 0; // C
    }
}

void CPU::alu(int op, uint8_t value) {
    switch (op) {
        case 0:
            alu_add(value, false);
            break;
        case 1:
            alu_add(value, (f & kFlagC) != 0);
            break;
        case 2:
            alu_sub(value, false, true);
            break;
        case 3:
            alu_sub(value, (f & kFlagC) != 0, true);
            break;
        case 4:
            a = uint8_t(a & value);
            set_flags(a == 0, false, true, false);
            break;
        case 5:
            a = uint8_t(a ^ value);
            set_flags(a == 0, false, false, false);
            break;
        case 6:
            a = uint8_t(a | value);
            set_flags(a == 0, false, false, false);
            break;
        default:
            alu_sub(value, false, false);  // CP
            break;
    }
}

void CPU::alu_add(uint8_t value, bool carry_in) {
    const int cin = carry_in ? 1 : 0;
    const uint16_t sum = uint16_t(a) + uint16_t(value) + uint16_t(cin);
    const uint8_t res = uint8_t(sum & 0xFF);
    const bool h = ((a & 0x0F) + (value & 0x0F) + cin) > 0x0F;
    const bool c = sum > 0xFF;
    a = res;
    set_flags(res == 0, false, h, c);
}

void CPU::alu_sub(uint8_t value, bool carry_in, bool store) {
    const int cin = carry_in ? 1 : 0;
    const int diff = int(a) - int(value) - cin;
    const uint8_t res = uint8_t(diff & 0xFF);
    const bool h = int(a & 0x0F) < int(value & 0x0F) + cin;
    const bool c = diff < 0;
    if (store) a = res;
    set_flags(res == 0, true, h, c);
}

void CPU::add_hl(uint16_t value) {
    const uint32_t hl_value = hl();
    const uint32_t sum = hl_value + value;
    const bool h = ((hl_value & 0x0FFF) + (value & 0x0FFF)) > 0x0FFF;
    const bool c = sum > 0xFFFF;
    set_hl(uint16_t(sum));
    set_flag(kFlagN, false);
    set_flag(kFlagH, h);
    set_flag(kFlagC, c);
}

void CPU::add_sp_signed(int8_t offset) {
    const uint16_t sp_value = sp;
    const uint8_t u = uint8_t(offset);
    const uint16_t result = uint16_t(sp_value + offset);
    set_flag(kFlagZ, false);
    set_flag(kFlagN, false);
    set_flag(kFlagH, ((sp_value & 0x0F) + (u & 0x0F)) > 0x0F);
    set_flag(kFlagC, ((sp_value & 0xFF) + u) > 0xFF);
    sp = result;
    internal();
    internal();
}

void CPU::daa() {
    int result = a;
    bool carry = (f & kFlagC) != 0;
    if ((f & kFlagN) == 0) {
        if ((f & kFlagH) || (result & 0x0F) > 0x09) result += 0x06;
        if (carry || result > 0x9F) {
            result += 0x60;
            carry = true;
        }
    } else {
        if (f & kFlagH) result = (result - 0x06) & 0xFF;
        if (carry) result -= 0x60;
    }
    a = uint8_t(result & 0xFF);
    set_flag(kFlagZ, a == 0);
    set_flag(kFlagH, false);
    set_flag(kFlagC, carry);
}

// ---------------------------------------------------------------------------
// CB prefix
// ---------------------------------------------------------------------------

void CPU::cb_instruction() {
    const uint8_t cb = fetch_byte();
    const int x = cb >> 6;
    const int y = (cb >> 3) & 7;
    const int z = cb & 7;

    const uint8_t v = get_r(z);
    uint8_t r = v;

    switch (x) {
        case 0:
            switch (y) {
                case 0: {  // RLC
                    const uint8_t bit7 = uint8_t((v >> 7) & 1);
                    r = uint8_t((v << 1) | bit7);
                    set_flags(r == 0, false, false, bit7 != 0);
                    break;
                }
                case 1: {  // RRC
                    const uint8_t bit0 = uint8_t(v & 1);
                    r = uint8_t((v >> 1) | (bit0 << 7));
                    set_flags(r == 0, false, false, bit0 != 0);
                    break;
                }
                case 2: {  // RL
                    const uint8_t old_c = (f & kFlagC) ? 1 : 0;
                    const uint8_t bit7 = uint8_t((v >> 7) & 1);
                    r = uint8_t((v << 1) | old_c);
                    set_flags(r == 0, false, false, bit7 != 0);
                    break;
                }
                case 3: {  // RR
                    const uint8_t old_c = (f & kFlagC) ? 0x80 : 0;
                    const uint8_t bit0 = uint8_t(v & 1);
                    r = uint8_t((v >> 1) | old_c);
                    set_flags(r == 0, false, false, bit0 != 0);
                    break;
                }
                case 4: {  // SLA
                    const uint8_t bit7 = uint8_t((v >> 7) & 1);
                    r = uint8_t(v << 1);
                    set_flags(r == 0, false, false, bit7 != 0);
                    break;
                }
                case 5: {  // SRA
                    const uint8_t bit0 = uint8_t(v & 1);
                    r = uint8_t((v >> 1) | (v & 0x80));
                    set_flags(r == 0, false, false, bit0 != 0);
                    break;
                }
                case 6: {  // SWAP
                    r = uint8_t((v >> 4) | (v << 4));
                    set_flags(r == 0, false, false, false);
                    break;
                }
                default: {  // SRL
                    const uint8_t bit0 = uint8_t(v & 1);
                    r = uint8_t(v >> 1);
                    set_flags(r == 0, false, false, bit0 != 0);
                    break;
                }
            }
            set_r(z, r);
            break;
        case 1:  // BIT y, r
            set_flag(kFlagZ, (v & (1u << y)) == 0);
            set_flag(kFlagN, false);
            set_flag(kFlagH, true);
            break;
        case 2:  // RES y, r
            r = uint8_t(v & ~(1u << y));
            set_r(z, r);
            break;
        default:  // SET y, r
            r = uint8_t(v | (1u << y));
            set_r(z, r);
            break;
    }
}

// ---------------------------------------------------------------------------
// Interrupts and step
// ---------------------------------------------------------------------------

void CPU::handle_interrupt(uint8_t bit) {
    (void)bit;
    // M1 is a dummy opcode read at PC (PC is not incremented and the read
    // byte is not executed; DI after a HALT wake does not suppress the IRQ).
    read8(pc);
    dispatch_interrupt_after_m1();
}

void CPU::dispatch_interrupt_after_m1() {
    // M1 (read PC) has already been performed. M2 internal, M3 push high,
    // M4 push low, M5 internal: 5 M-cycles in total.
    internal();
    --sp;
    write8(sp, uint8_t(pc >> 8));
    // Mooneye interrupts/ie_push: IE is sampled after the high push. If the
    // push wrote IE and cleared the last enabled source, the dispatch is
    // cancelled (PC = $0000, IF unchanged, IME = 0). IF is sampled after the
    // low push; a change during the low push only affects the final check.
    const uint8_t ie_after_high = uint8_t(bus_.interrupt_enable() & 0x1F);
    --sp;
    write8(sp, uint8_t(pc & 0xFF));
    const uint8_t pending = uint8_t(ie_after_high & bus_.interrupt_flag() & 0x1F);
    internal();
    if (pending == 0) {
        pc = 0x0000;
        return;
    }
    uint8_t chosen = 0;
    while (chosen < 5 && (pending & (1u << chosen)) == 0) ++chosen;
    bus_.acknowledge_interrupt(chosen);
    pc = uint16_t(0x0040 + chosen * 8);
}

void CPU::lock(uint8_t opcode) {
    (void)opcode;
    // Undefined opcode (round 40 sources): Pan Docs lists $D3/$DB/$DD/$E3/
    // $E4/$EB/$EC/$ED/$F4/$FC/$FD as invalid and says they hard-lock the CPU
    // until power-off; the decode ROM never fetches again (SonoSooS, linked
    // from Pan Docs) and the gbdev table gives 1 byte / 4 T (the fetch).
    // SameBoy's ill() forces IE=0 and halts; Mesen writes IE=0 to $FFFF and
    // halts. Neither is a bus-visible hardware effect: the wedged CPU does
    // no further accesses. The model therefore leaves IE/IF, IME/EI state
    // and all registers unchanged and only parks the CPU: every later step
    // is one internal M-cycle (4 T), no bus access, no IRQ acceptance. The
    // 4 T per wedged step is a model value (the cycle count of the wedge is
    // not measurable on silicon; see README round 40).
    locked = true;
}

static_assert(CPU::kIllegalLockStepTCycles == 4, "illegal lock step model value");
static_assert(CPU::kHaltWakeTotalTCyclesDmg == 20, "DMG HALT wake");
static_assert(CPU::kHaltWakeTotalTCyclesCgb == 24, "CGB HALT wake model value");

int CPU::step() {
    cycles_ = 0;
    if (locked) {
        // Undefined-opcode wedge: kIllegalLockStepMCycles = 1 internal
        // M-cycle = kIllegalLockStepTCycles (4 T), no bus access, no IRQ.
        internal();
        return cycles_;
    }

    // STOP wait (CGB speed switch) / STOP low-power halt: the CPU executes no
    // instructions while stopped. Each step advances the rest of the machine
    // by one M-cycle. The 32770-M-cycle wait is a HALT-style countdown:
    // SameBoy sm83_cpu.c/timing.c and the Pan Docs STOP chart end it early
    // when an enabled interrupt becomes pending (IE & IF). The flag is sampled
    // before this step's M-cycle advances, so an interrupt raised during the
    // cycle ends the wait on the following step (SameBoy samples its
    // interrupt_queue before GB_advance_cycles).
    if (stop_wait != 0) {
        const bool interrupt_wake = bus_.pending_interrupts() != 0;
        internal();
        if (interrupt_wake) {
            stop_wait = 0;
            bus_.cpu_stop_wait_done();
        } else {
            --stop_wait;
            if (stop_wait == 0) bus_.cpu_stop_wait_done();
        }
        return cycles_;
    }
    if (stop_halt) {
        internal();
        if (bus_.stop_wake_requested()) stop_halt = false;
        return cycles_;
    }

    const uint8_t pending = bus_.pending_interrupts();
    if (halted) {
        if (pending == 0) {
            internal();
            return cycles_;
        }
        if (!ime) {
            // IME=0 wake: no extra wake M-cycle (Mooneye halt_ime0_nointr_timing
            // passes on all models); execute the next instruction immediately.
            halted = false;
        } else {
            // IME=1 wake: dispatch goes through M1 read + 4 more M-cycles
            // (kHaltWakeDispatchMCycles). DMG/SGB add no wake cycle; CGB adds
            // kHaltWakeExtraMCyclesCgb = 1 M-cycle -> 24 T (MODEL VALUE).
            const uint8_t wake_delay = bus_.halt_wake_delay_mcycles();
            for (uint8_t i = 0; i < wake_delay; ++i) internal();
            halted = false;
            ime = false;
            ei_pending = false;
            handle_interrupt(0);
            return cycles_;
        }
    }

    if (pending != 0 && ime) {
        // M1 of the interrupt sequence is the opcode read at PC without
        // incrementing PC. If that byte is DI, DI executes instead of the
        // interrupt (Mooneye di_timing-GS, DMG/MGB/SGB).
        const uint8_t opcode = read8(pc);
        if (opcode == 0xF3) {
            ++pc;
            ime = false;
            ei_pending = false;
            return cycles_;
        }
        ime = false;
        ei_pending = false;
        halted = false;
        dispatch_interrupt_after_m1();
        return cycles_;
    }

    // Capture whether an EI is already in its one-instruction delay slot. A
    // second EI in that slot must not extend the delay (EI;EI enables IME
    // after the second EI; Mooneye ei_sequence).
    const bool ei_was_pending = ei_pending;
    const uint8_t op = fetch_opcode();
    execute(op);

    if (ei_was_pending && op != 0xF3) {  // DI cancels the delayed enable
        ime = true;
        ei_pending = false;
    }
    return cycles_;
}

void CPU::execute(uint8_t op) {
    const int x = op >> 6;
    const int y = (op >> 3) & 7;
    const int z = op & 7;
    const int p = y >> 1;
    const int q = y & 1;

    switch (x) {
        case 0:
            switch (z) {
                case 0:
                    switch (y) {
                        case 0:  // NOP
                            break;
                        case 1: {  // LD (a16), SP
                            const uint16_t addr = fetch_word();
                            write8(addr, uint8_t(sp & 0xFF));
                            write8(uint16_t(addr + 1), uint8_t(sp >> 8));
                            break;
                        }
                        case 2:  // STOP
                            // SameBoy sm83_cpu.c stop(): the padding byte is
                            // consumed only when no enabled interrupt is
                            // pending (IE & IF). With a pending interrupt STOP
                            // is a 1-byte opcode
                            // (kStopPendingSpeedSwitchOpcodeBytes) and the
                            // next CPU check handles the interrupt (return
                            // address points at the padding byte). Normal STOP
                            // consumes kStopNormalOpcodeBytes = 2 bytes.
                            if (bus_.pending_interrupts() == 0) fetch_byte();
                            bus_.cpu_stop();
                            break;
                        case 3: {  // JR e8
                            const int8_t e = int8_t(fetch_byte());
                            internal();
                            pc = uint16_t(pc + e);
                            break;
                        }
                        default: {  // JR cc, e8
                            const int8_t e = int8_t(fetch_byte());
                            if (condition(y - 4)) {
                                internal();
                                pc = uint16_t(pc + e);
                            }
                            break;
                        }
                    }
                    break;
                case 1:
                    if (q == 0) {  // LD rp[p], d16
                        set_rp(p, fetch_word());
                    } else {  // ADD HL, rp[p]
                        internal();
                        add_hl(get_rp(p));
                    }
                    break;
                case 2:
                    if (q == 0) {
                        switch (p) {
                            case 0:  // LD (BC), A
                                write8(bc(), a);
                                break;
                            case 1:  // LD (DE), A
                                write8(de(), a);
                                break;
                            case 2:  // LD (HL+), A
                                write8(hl(), a);
                                set_hl(uint16_t(hl() + 1));
                                break;
                            default:  // LD (HL-), A
                                write8(hl(), a);
                                set_hl(uint16_t(hl() - 1));
                                break;
                        }
                    } else {
                        switch (p) {
                            case 0:  // LD A, (BC)
                                a = read8(bc());
                                break;
                            case 1:  // LD A, (DE)
                                a = read8(de());
                                break;
                            case 2:  // LD A, (HL+)
                                a = read8(hl());
                                set_hl(uint16_t(hl() + 1));
                                break;
                            default:  // LD A, (HL-)
                                a = read8(hl());
                                set_hl(uint16_t(hl() - 1));
                                break;
                        }
                    }
                    break;
                case 3:
                    internal();
                    if (q == 0) {
                        set_rp(p, uint16_t(get_rp(p) + 1));  // INC rp
                    } else {
                        set_rp(p, uint16_t(get_rp(p) - 1));  // DEC rp
                    }
                    break;
                case 4: {  // INC r[y]
                    const uint8_t v = get_r(y);
                    const uint8_t r = uint8_t(v + 1);
                    set_r(y, r);
                    set_flag(kFlagZ, r == 0);
                    set_flag(kFlagN, false);
                    set_flag(kFlagH, (v & 0x0F) == 0x0F);
                    break;
                }
                case 5: {  // DEC r[y]
                    const uint8_t v = get_r(y);
                    const uint8_t r = uint8_t(v - 1);
                    set_r(y, r);
                    set_flag(kFlagZ, r == 0);
                    set_flag(kFlagN, true);
                    set_flag(kFlagH, (v & 0x0F) == 0x00);
                    break;
                }
                case 6: {  // LD r[y], d8
                    const uint8_t v = fetch_byte();
                    set_r(y, v);
                    break;
                }
                default:  // z == 7
                    switch (y) {
                        case 0: {  // RLCA
                            const uint8_t bit7 = uint8_t((a >> 7) & 1);
                            a = uint8_t((a << 1) | bit7);
                            set_flags(false, false, false, bit7 != 0);
                            break;
                        }
                        case 1: {  // RRCA
                            const uint8_t bit0 = uint8_t(a & 1);
                            a = uint8_t((a >> 1) | (bit0 << 7));
                            set_flags(false, false, false, bit0 != 0);
                            break;
                        }
                        case 2: {  // RLA
                            const uint8_t old_c = (f & kFlagC) ? 1 : 0;
                            const uint8_t bit7 = uint8_t((a >> 7) & 1);
                            a = uint8_t((a << 1) | old_c);
                            set_flags(false, false, false, bit7 != 0);
                            break;
                        }
                        case 3: {  // RRA
                            const uint8_t old_c = (f & kFlagC) ? 0x80 : 0;
                            const uint8_t bit0 = uint8_t(a & 1);
                            a = uint8_t((a >> 1) | old_c);
                            set_flags(false, false, false, bit0 != 0);
                            break;
                        }
                        case 4:  // DAA
                            daa();
                            break;
                        case 5:  // CPL
                            a = uint8_t(~a);
                            set_flag(kFlagN, true);
                            set_flag(kFlagH, true);
                            break;
                        case 6:  // SCF
                            set_flag(kFlagN, false);
                            set_flag(kFlagH, false);
                            set_flag(kFlagC, true);
                            break;
                        default:  // CCF
                            set_flag(kFlagN, false);
                            set_flag(kFlagH, false);
                            set_flag(kFlagC, (f & kFlagC) == 0);
                            break;
                    }
                    break;
            }
            break;

        case 1:
            if (op == 0x76) {  // HALT
                if (bus_.pending_interrupts() != 0) {
                    if (ime || ei_pending) {
                        // IME=1 pending (or EI;HALT with pending): do not
                        // sleep; rewind PC to the HALT so the pending interrupt
                        // is serviced with the HALT address on the stack and
                        // the handler returns to the HALT (SameBoy halt()).
                        pc = uint16_t(pc - 1);
                        halted = false;
                    } else {
                        // IME=0 and pending: HALT bug, the next opcode byte is
                        // fetched twice (PC not incremented on the first fetch).
                        halt_bug = true;
                        halted = false;
                    }
                } else {
                    halted = true;
                }
            } else {  // LD r[y], r[z]
                set_r(y, get_r(z));
            }
            break;

        case 2:
            alu(y, get_r(z));  // ALU A, r[z]
            break;

        default:  // x == 3
            switch (z) {
                case 0:
                    switch (y) {
                        case 0:
                        case 1:
                        case 2:
                        case 3: {  // RET cc
                            internal();
                            if (condition(y)) {
                                pc = pop16();
                                internal();
                            }
                            break;
                        }
                        case 4: {  // LDH (a8), A
                            const uint16_t addr = uint16_t(0xFF00 | fetch_byte());
                            write8(addr, a);
                            break;
                        }
                        case 5: {  // ADD SP, e8
                            const int8_t e = int8_t(fetch_byte());
                            add_sp_signed(e);
                            break;
                        }
                        case 6: {  // LDH A, (a8)
                            const uint16_t addr = uint16_t(0xFF00 | fetch_byte());
                            a = read8(addr);
                            break;
                        }
                        default: {  // LD HL, SP+e8
                            const int8_t e = int8_t(fetch_byte());
                            const uint16_t sp_value = sp;
                            const uint16_t result = uint16_t(sp_value + e);
                            const uint8_t u = uint8_t(e);
                            set_flag(kFlagZ, false);
                            set_flag(kFlagN, false);
                            set_flag(kFlagH, ((sp_value & 0x0F) + (u & 0x0F)) > 0x0F);
                            set_flag(kFlagC, ((sp_value & 0xFF) + u) > 0xFF);
                            internal();
                            set_hl(result);
                            break;
                        }
                    }
                    break;
                case 1:
                    if (q == 0) {  // POP rp2[p]
                        set_rp2(p, pop16());
                    } else {
                        switch (p) {
                            case 0:  // RET
                                pc = pop16();
                                internal();
                                break;
                            case 1:  // RETI
                                pc = pop16();
                                internal();
                                ime = true;
                                break;
                            case 2:  // JP HL
                                pc = hl();
                                break;
                            default:  // LD SP, HL
                                internal();
                                sp = hl();
                                break;
                        }
                    }
                    break;
                case 2:
                    switch (y) {
                        case 0:
                        case 1:
                        case 2:
                        case 3: {  // JP cc, a16
                            const uint16_t addr = fetch_word();
                            if (condition(y)) {
                                internal();
                                pc = addr;
                            }
                            break;
                        }
                        case 4:  // LD (C), A
                            write8(uint16_t(0xFF00 | c), a);
                            break;
                        case 5: {  // LD (a16), A
                            const uint16_t addr = fetch_word();
                            write8(addr, a);
                            break;
                        }
                        case 6:  // LD A, (C)
                            a = read8(uint16_t(0xFF00 | c));
                            break;
                        default: {  // LD A, (a16)
                            const uint16_t addr = fetch_word();
                            a = read8(addr);
                            break;
                        }
                    }
                    break;
                case 3:
                    switch (y) {
                        case 0: {  // JP a16
                            const uint16_t addr = fetch_word();
                            internal();
                            pc = addr;
                            break;
                        }
                        case 1:  // CB prefix
                            cb_instruction();
                            break;
                        case 6:  // DI
                            ime = false;
                            ei_pending = false;
                            break;
                        case 7:  // EI
                            ei_pending = true;
                            break;
                        default:  // 0xD3, 0xDB, 0xE3, 0xEB: undefined
                            lock(op);
                            break;
                    }
                    break;
                case 4:
                    if (y < 4) {  // CALL cc, a16
                        const uint16_t addr = fetch_word();
                        if (condition(y)) {
                            internal();
                            push16(pc);
                            pc = addr;
                        }
                    } else {
                        lock(op);  // 0xE4, 0xEC, 0xF4, 0xFC: undefined
                    }
                    break;
                case 5:
                    if (q == 0) {  // PUSH rp2[p]
                        internal();
                        push16(get_rp2(p));
                    } else if (p == 0) {  // CALL a16
                        const uint16_t addr = fetch_word();
                        internal();
                        push16(pc);
                        pc = addr;
                    } else {
                        lock(op);  // 0xDD, 0xED, 0xFD: undefined
                    }
                    break;
                case 6:  // ALU A, d8
                    alu(y, fetch_byte());
                    break;
                default:  // RST y*8
                    internal();
                    push16(pc);
                    pc = uint16_t(y * 8);
                    break;
            }
            break;
    }
}

void CPU::serialize(StateIO& s) {
    s.value(a);
    s.value(f);
    s.value(b);
    s.value(c);
    s.value(d);
    s.value(e);
    s.value(h);
    s.value(l);
    s.value(sp);
    s.value(pc);
    s.boolean(ime);
    s.boolean(ei_pending);
    s.boolean(halted);
    s.boolean(halt_bug);
    s.boolean(locked);
    s.boolean(stop_halt);
    s.value(stop_wait);
}

void CPU::deserialize_legacy(StateIO& s, int layout) {
    s.value(a);
    s.value(f);
    s.value(b);
    s.value(c);
    s.value(d);
    s.value(e);
    s.value(h);
    s.value(l);
    s.value(sp);
    s.value(pc);
    s.boolean(ime);
    s.boolean(ei_pending);
    s.boolean(halted);
    s.boolean(halt_bug);
    s.boolean(locked);
    if (layout == 4) {
        s.boolean(stop_halt);
        s.value(stop_wait);
    } else {
        stop_halt = false;
        stop_wait = 0;
    }
}

}  // namespace polycore::gb
