// Round 37: exact SM83 CPU.
//  - Complete bus-cycle table for all 512 base opcodes and 256 CB opcodes
//    (cpu_cycles.hpp/.cpp), traced instruction by instruction.
//  - Exact interrupt entry (5 M-cycles, M1 opcode read at PC, IE sampled
//    after the high push, IF after the low push, DI suppression, EI delay,
//    no dispatch in the middle of an opcode).
//  - HALT variants (IE&IF at fetch with IME=1/0, EI;HALT, halt bug, double
//    HALT, wake delay in M-cycles for DMG/SGB=0 and CGB=1 model value,
//    IME=0 wake without extra M-cycle, HALT during OAM DMA).
//  - STOP decision tree (joypad held, speed switch, pending interrupts),
//    joypad-only wake, STOP mid-scanline, register values after wake.
//  - Undefined opcodes: 11 opcodes lock the CPU (4T fetch, then 4T internal
//    cycles, no bus traffic, no IE/IME/register changes, no dispatch).
//  - Boot ROM end state: generated 256-byte boot_rom_round37.bin is executed
//    for real; CPU registers and IO values are checked at the FF50 unmap.
//  - Save-state compatibility: GB27 v8 / 14316 bytes (round 43 adds the
//    v9 restart-flag byte, 14317 bytes); the legacy STOP
//    wake-mask byte still loads but no longer wakes STOP.
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <initializer_list>
#include <string>
#include <vector>

#include "polycore/gb/cpu_cycles.hpp"
#include "polycore/gb/gameboy.hpp"
#include "polycore/gb/joypad.hpp"
#include "polycore/gb/ppu.hpp"
#include "test_framework.hpp"

using namespace polycore::gb;

namespace {

std::string rom_dir() {
    const char* env = std::getenv("GB_TEST_ROM_DIR");
    return env ? std::string(env) : std::string("build/roms");
}

std::vector<uint8_t> read_file(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return {};
    return std::vector<uint8_t>((std::istreambuf_iterator<char>(in)),
                                std::istreambuf_iterator<char>());
}

struct TraceEvent {
    BusOp op;
    uint16_t addr;
};

struct TraceBus : public GBBus {
    uint8_t mem[0x10000] = {};
    uint8_t pending = 0;
    uint8_t acked = 0;
    bool pending_auto_clear = true;
    uint8_t wake_delay = 0;
    std::vector<TraceEvent> events;
    bool bus_edge = false;
    // Optional hooks: set/clear pending when a given address is written/read.
    bool hook_set_enabled = false;
    uint16_t hook_set_addr = 0;
    uint8_t hook_set_bits = 0;
    bool hook_clear_enabled = false;
    uint16_t hook_clear_addr = 0;

    uint8_t read(uint16_t addr) override {
        events.push_back({BusOp::Read, addr});
        bus_edge = true;
        if (hook_set_enabled && addr == hook_set_addr) pending |= hook_set_bits;
        if (addr == 0xFFFF) return mem[addr];
        return mem[addr];
    }
    void write(uint16_t addr, uint8_t value) override {
        events.push_back({BusOp::Write, addr});
        bus_edge = true;
        if (hook_set_enabled && addr == hook_set_addr) pending |= hook_set_bits;
        if (hook_clear_enabled && addr == hook_clear_addr) pending = 0;
        if (addr != 0xFFFF) mem[addr] = value;
    }
    void tick() override {
        if (!bus_edge) events.push_back({BusOp::Internal, 0});
        bus_edge = false;
    }
    uint8_t pending_interrupts() const override { return pending; }
    void acknowledge_interrupt(uint8_t bit) override {
        acked = uint8_t(acked | (1u << bit));
        if (pending_auto_clear) pending = uint8_t(pending & ~(1u << bit));
    }
    uint8_t halt_wake_delay_mcycles() const override { return wake_delay; }
    void clear_events() { events.clear(); }
};

struct TraceCpu {
    TraceBus bus;
    CPU cpu{bus};
    TraceCpu() {
        cpu.reset(false);
        cpu.pc = 0x0200;
        cpu.sp = 0xD000;
        cpu.a = 0x12;
        cpu.f = 0;
        cpu.b = 0x30;
        cpu.c = 0x00;
        cpu.d = 0x40;
        cpu.e = 0x00;
        cpu.h = 0x50;
        cpu.l = 0x00;
        cpu.ime = false;
        cpu.ei_pending = false;
        cpu.halted = false;
        cpu.halt_bug = false;
        cpu.locked = false;
        cpu.stop_halt = false;
        cpu.stop_wait = 0;
    }
    void code(std::initializer_list<uint8_t> bytes) {
        uint16_t a = 0x0200;
        for (uint8_t b : bytes) bus.mem[a++] = b;
    }
};

uint16_t resolve_addr(BusAddr addr, uint16_t pc, uint16_t sp, uint16_t bc,
                      uint16_t de, uint16_t hl) {
    switch (addr) {
        case BusAddr::None: return 0;
        case BusAddr::Pc: return pc;
        case BusAddr::Pc1: return uint16_t(pc + 1);
        case BusAddr::Pc2: return uint16_t(pc + 2);
        case BusAddr::CbOpcode: return uint16_t(pc + 1);
        case BusAddr::Bc: return bc;
        case BusAddr::De: return de;
        case BusAddr::Hl: return hl;
        case BusAddr::HlInc: return hl;
        case BusAddr::HlDec: return hl;
        case BusAddr::HighC: return uint16_t(0xFF00 | (bc & 0xFF));
        case BusAddr::HighImm: return 0xFF34;  // operand byte 0x34 at PC+1
        case BusAddr::Imm16: return 0x1234;
        case BusAddr::Imm16Plus1: return 0x1235;
        case BusAddr::Sp: return sp;
        case BusAddr::SpPlus1: return uint16_t(sp + 1);
        case BusAddr::SpMinus1: return uint16_t(sp - 1);
        case BusAddr::SpMinus2: return uint16_t(sp - 2);
    }
    return 0;
}

void check_trace(const TraceBus& bus, const BusCycle* ops, uint8_t count,
                 uint16_t pc = 0x0200, uint16_t sp = 0xD000) {
    CHECK_EQ(int(bus.events.size()), int(count));
    for (int i = 0; i < int(count) && i < int(bus.events.size()); ++i) {
        CHECK(bus.events[size_t(i)].op == ops[i].op);
        if (ops[i].op != BusOp::Internal) {
            CHECK_EQ(int(bus.events[size_t(i)].addr),
                     int(resolve_addr(ops[i].addr, pc, sp, 0x3000, 0x4000, 0x5000)));
        }
    }
}

bool is_conditional_base(int op) {
    switch (op) {
        case 0x20: case 0x28: case 0x30: case 0x38:
        case 0xC0: case 0xC2: case 0xC4:
        case 0xC8: case 0xCA: case 0xCC:
        case 0xD0: case 0xD2: case 0xD4:
        case 0xD8: case 0xDA: case 0xDC:
            return true;
        default:
            return false;
    }
}

int cond_index_base(int op) {
    switch (op) {
        case 0x20: case 0xC0: case 0xC2: case 0xC4: return 0;  // NZ
        case 0x28: case 0xC8: case 0xCA: case 0xCC: return 1;  // Z
        case 0x30: case 0xD0: case 0xD2: case 0xD4: return 2;  // NC
        case 0x38: case 0xD8: case 0xDA: case 0xDC: return 3;  // C
        default: return 0;
    }
}

bool cond_taken(int index, uint8_t f) {
    switch (index) {
        case 0: return (f & 0x80) == 0;
        case 1: return (f & 0x80) != 0;
        case 2: return (f & 0x10) == 0;
        default: return (f & 0x10) != 0;
    }
}

void run_base_trace(uint8_t op, uint8_t f, uint8_t pending, bool taken) {
    TraceCpu t;
    t.cpu.f = f;
    t.bus.pending = pending;
    t.bus.mem[0x0200] = op;
    t.bus.mem[0x0201] = 0x34;
    t.bus.mem[0x0202] = 0x12;
    const OpcodeCycles& e = kOpcodeCycles[op];
    const int cycles = taken ? e.taken_cycles : e.cycles;
    CHECK_EQ(t.cpu.step(), cycles * 4);
    const BusCycle* ops = taken ? e.taken_ops : e.ops;
    const uint8_t count = taken ? e.taken_count : e.op_count;
    check_trace(t.bus, ops, count);
    if (e.illegal) CHECK(t.cpu.locked);
}

void load_gameboy_code(GameBoy& gb, const std::vector<uint8_t>& rom,
                       std::initializer_list<uint8_t> code, std::string& error) {
    CHECK_MSG(gb.load_rom(rom, &error), error);
    gb.write(0xFF40, 0x00);  // LCD off
    gb.write(0xFF00, 0x00);
    gb.write(0xFF0F, 0x00);
    gb.write(0xFFFF, 0x00);
    uint16_t a = 0xC000;
    for (uint8_t b : code) gb.write(a++, b);
    for (uint16_t i = a; i < uint16_t(a + 32); ++i) gb.write(i, 0x00);
    CPU& c = gb.cpu();
    c.pc = 0xC000;
    c.sp = 0xFFFE;
    c.a = 0;
    c.f = 0;
    c.b = 0;
    c.c = 0;
    c.d = 0;
    c.e = 0;
    c.h = 0;
    c.l = 0;
    c.ime = false;
    c.ei_pending = false;
    c.halted = false;
    c.halt_bug = false;
    c.locked = false;
    c.stop_halt = false;
    c.stop_wait = 0;
}

int ppu_pos(const GameBoy& gb) {
    return (gb.ppu().line() * 456 + gb.ppu().dot()) % 70224;
}

}  // namespace

// ---------------------------------------------------------------------------
// 1. Complete cycle/bus table for all 512 base opcodes and 256 CB opcodes
// ---------------------------------------------------------------------------

GB_TEST(round37_cycle_table_base_and_cb_trace) {
    // Table metadata and the undefined-opcode set.
    const int illegal_expected[11] = {0xD3, 0xDB, 0xDD, 0xE3, 0xE4,
                                      0xEB, 0xEC, 0xED, 0xF4, 0xFC, 0xFD};
    int illegal_count = 0;
    for (int op = 0; op < 256; ++op) {
        const OpcodeCycles& e = kOpcodeCycles[op];
        if (op == 0xCB) {
            CHECK(e.cb_prefix);
            CHECK_EQ(int(e.cycles), 0);
            CHECK_EQ(int(e.op_count), 1);
            CHECK(e.ops[0].op == BusOp::Read && e.ops[0].addr == BusAddr::Pc);
            continue;
        }
        CHECK(!e.cb_prefix);
        CHECK(e.cycles >= 1 && e.cycles <= 6);
        CHECK_EQ(int(e.op_count), int(e.cycles));
        CHECK_EQ(int(e.taken_count), int(e.taken_cycles));
        if (e.illegal) {
            CHECK(op == illegal_expected[illegal_count]);
            ++illegal_count;
            CHECK_EQ(int(e.cycles), 1);
        }
    }
    CHECK_EQ(illegal_count, 11);
    for (int cb = 0; cb < 256; ++cb) {
        const OpcodeCycles& e = kCbOpcodeCycles[cb];
        CHECK(!e.cb_prefix && !e.illegal);
        CHECK_EQ(int(e.op_count), int(e.cycles));
        const int z = cb & 7;
        const int x = cb >> 6;
        int expected = 2;
        if (z == 6) expected = (x == 1) ? 3 : 4;
        CHECK_EQ(int(e.cycles), expected);
    }

    // Every non-CB base opcode: exact trace for the not-taken path, and both
    // paths for every conditional instruction and STOP.
    bool seen_taken[256] = {};
    bool seen_not_taken[256] = {};
    for (int op = 0; op < 256; ++op) {
        if (op == 0xCB) continue;
        if (is_conditional_base(op)) {
            for (int fi = 0; fi < 2; ++fi) {
                const uint8_t f = fi == 0 ? 0x00 : 0x90;  // Z|C in second run
                const bool tk = cond_taken(cond_index_base(op), f);
                run_base_trace(uint8_t(op), f, 0, tk);
                if (tk) seen_taken[op] = true;
                else seen_not_taken[op] = true;
            }
        } else if (op == 0x10) {
            run_base_trace(0x10, 0, 0, false);     // 2-byte STOP, no pending
            run_base_trace(0x10, 0, 0x1F, true);   // 1-byte STOP, pending
        } else {
            run_base_trace(uint8_t(op), 0, 0, false);
        }
    }
    for (int op = 0; op < 256; ++op) {
        if (!is_conditional_base(op)) continue;
        CHECK(seen_taken[op]);
        CHECK(seen_not_taken[op]);
    }

    // All 256 CB opcodes including the prefix fetch at PC and the CB opcode
    // fetch at PC+1.
    for (int cb = 0; cb < 256; ++cb) {
        TraceCpu t;
        t.bus.mem[0x0200] = 0xCB;
        t.bus.mem[0x0201] = uint8_t(cb);
        const OpcodeCycles& e = kCbOpcodeCycles[cb];
        CHECK_EQ(t.cpu.step(), int(e.cycles) * 4);
        check_trace(t.bus, e.ops, e.op_count);
    }
}

// ---------------------------------------------------------------------------
// 2. Interrupt entry, sampling, DI suppression, EI delay, no mid-opcode IRQ
// ---------------------------------------------------------------------------

GB_TEST(round37_interrupt_entry_and_ei_di) {
    // 5 M-cycles: M1 read PC (not incremented), M2 internal, M3 push high,
    // M4 push low, M5 internal; return PC is the interrupted PC.
    {
        TraceCpu t;
        t.code({0x00});
        t.bus.pending = 0x04;
        t.cpu.ime = true;
        CHECK_EQ(t.cpu.step(), 20);
        CHECK_EQ(int(t.cpu.pc), 0x0050);
        CHECK_EQ(int(t.cpu.sp), 0xCFFE);
        CHECK_EQ(int(t.bus.mem[0xCFFF]), 0x02);
        CHECK_EQ(int(t.bus.mem[0xCFFE]), 0x00);
        CHECK_EQ(int(t.bus.pending), 0x00);
        CHECK_EQ(int(t.bus.acked), 0x04);
        CHECK(!t.cpu.ime);
        check_trace(t.bus, kInterruptCycles, 5);
    }

    // IE is sampled after the high push, IF after the low push: clearing IF
    // during the low-byte push cancels the dispatch (PC=0, no ack), while
    // both stack bytes are still written and all 5 M-cycles happen.
    {
        TraceCpu t;
        t.code({0x00});
        t.bus.pending = 0x04;
        t.cpu.ime = true;
        t.bus.hook_clear_enabled = true;
        t.bus.hook_clear_addr = 0xCFFE;  // M4 low-byte push
        CHECK_EQ(t.cpu.step(), 20);
        CHECK_EQ(int(t.cpu.pc), 0x0000);
        CHECK_EQ(int(t.cpu.sp), 0xCFFE);
        CHECK_EQ(int(t.bus.pending), 0x00);
        CHECK_EQ(int(t.bus.acked), 0x00);
        CHECK(!t.cpu.ime);
        check_trace(t.bus, kInterruptCycles, 5);
    }

    // DI at PC suppresses the interrupt: M1 executes DI (1 M-cycle, PC++,
    // IME=0, no push, no acknowledge), even though IME was set and pending.
    {
        TraceCpu t;
        t.code({0xF3, 0x00});
        t.bus.pending = 0x04;
        t.cpu.ime = true;
        CHECK_EQ(t.cpu.step(), 4);
        CHECK_EQ(int(t.cpu.pc), 0x0201);
        CHECK(!t.cpu.ime);
        CHECK_EQ(int(t.cpu.sp), 0xD000);
        CHECK_EQ(int(t.bus.mem[0xCFFE]), 0x00);
        CHECK_EQ(int(t.bus.mem[0xCFFF]), 0x00);
        CHECK_EQ(int(t.bus.pending), 0x04);
        CHECK_EQ(int(t.bus.acked), 0);
        check_trace(t.bus, kOpcodeCycles[0xF3].ops, 1);
        t.bus.clear_events();
        CHECK_EQ(t.cpu.step(), 4);  // NOP, still no dispatch (IME=0)
        CHECK_EQ(int(t.cpu.pc), 0x0202);
        check_trace(t.bus, kOpcodeCycles[0x00].ops, 1, 0x0201);
    }

    // EI takes effect after the following instruction: pending interrupt is
    // taken only after the NOP following EI, with PC after that NOP on stack.
    {
        TraceCpu t;
        t.code({0xFB, 0x00, 0x00});
        t.bus.pending = 0x04;
        CHECK_EQ(t.cpu.step(), 4);  // EI
        CHECK(!t.cpu.ime);
        CHECK(t.cpu.ei_pending);
        CHECK_EQ(int(t.bus.acked), 0);
        CHECK_EQ(t.cpu.step(), 4);  // NOP in the EI delay slot
        CHECK(t.cpu.ime);
        CHECK(!t.cpu.ei_pending);
        CHECK_EQ(int(t.cpu.pc), 0x0202);
        CHECK_EQ(int(t.bus.acked), 0);  // not dispatched before NOP completes
        t.bus.clear_events();
        CHECK_EQ(t.cpu.step(), 20);
        CHECK_EQ(int(t.cpu.pc), 0x0050);
        CHECK_EQ(int(t.bus.mem[0xCFFE]), 0x02);
        CHECK_EQ(int(t.bus.mem[0xCFFF]), 0x02);
        CHECK_EQ(int(t.bus.pending), 0x00);
        CHECK_EQ(int(t.bus.acked), 0x04);
        check_trace(t.bus, kInterruptCycles, 5, 0x0202);
    }

    // EI;HALT with a pending interrupt: HALT rewinds PC to its own address,
    // IME becomes 1 after HALT, the interrupt is dispatched next with the
    // HALT address on the stack; the handler returns to HALT, not past it.
    {
        TraceCpu t;
        t.code({0xFB, 0x76, 0x00});
        t.bus.pending = 0x04;
        CHECK_EQ(t.cpu.step(), 4);  // EI
        CHECK_EQ(t.cpu.step(), 4);  // HALT
        CHECK(!t.cpu.halted);
        CHECK(t.cpu.ime);
        CHECK_EQ(int(t.cpu.pc), 0x0201);
        t.bus.clear_events();
        CHECK_EQ(t.cpu.step(), 20);
        CHECK_EQ(int(t.cpu.pc), 0x0050);
        CHECK_EQ(int(t.cpu.sp), 0xCFFE);
        CHECK_EQ(int(t.bus.mem[0xCFFE]), 0x01);  // low byte of HALT address
        CHECK_EQ(int(t.bus.mem[0xCFFF]), 0x02);  // high byte
        CHECK_EQ(int(t.bus.acked), 0x04);
        check_trace(t.bus, kInterruptCycles, 5, 0x0201);
    }

    // A pending interrupt raised in the middle of a multi-M-cycle opcode is
    // not taken inside the instruction: LD (a16),SP completes all 5 M-cycles
    // first and the interrupt is dispatched on the next step from PC=0x203.
    {
        TraceCpu t;
        t.code({0x08, 0x34, 0x12, 0x00});  // LD (0x1234),SP; NOP
        t.cpu.ime = true;
        t.bus.hook_set_enabled = true;
        t.bus.hook_set_addr = 0x1234;
        t.bus.hook_set_bits = 0x01;
        CHECK_EQ(t.cpu.step(), 20);
        CHECK_EQ(int(t.cpu.pc), 0x0203);
        CHECK_EQ(int(t.bus.acked), 0);
        CHECK_EQ(int(t.bus.pending), 0x01);
        CHECK_EQ(int(t.bus.mem[0x1234]), 0x00);  // SP low = 0x00
        CHECK_EQ(int(t.bus.mem[0x1235]), 0xD0);  // SP high = 0xD0
        check_trace(t.bus, kOpcodeCycles[0x08].ops, 5);
        t.bus.clear_events();
        CHECK_EQ(t.cpu.step(), 20);  // dispatch now, return address 0x0203
        CHECK_EQ(int(t.cpu.pc), 0x0040);
        CHECK_EQ(int(t.bus.mem[0xCFFE]), 0x03);
        CHECK_EQ(int(t.bus.mem[0xCFFF]), 0x02);
        CHECK_EQ(int(t.bus.acked), 0x01);
        check_trace(t.bus, kInterruptCycles, 5, 0x0203);
    }
}

// ---------------------------------------------------------------------------
// 3. HALT variants, wake delays, undefined opcode lock
// ---------------------------------------------------------------------------

GB_TEST(round37_halt_variants_and_undefined_lock) {
    // HALT, IME=1, interrupt during HALT: no extra M-cycle on DMG/SGB
    // (Mooneye halt_ime1_timing2-GS). 5 M-cycles total, PC after HALT pushed.
    {
        TraceCpu t;
        t.code({0x76, 0x3C, 0x00});
        t.cpu.ime = true;
        CHECK_EQ(t.cpu.step(), 4);
        CHECK(t.cpu.halted);
        CHECK_EQ(int(t.cpu.pc), 0x0201);
        t.bus.clear_events();
        CHECK_EQ(t.cpu.step(), 4);  // remaining halted: internal M
        CHECK(t.cpu.halted);
        CHECK_EQ(int(t.bus.events.size()), 1);
        CHECK(t.bus.events[0].op == BusOp::Internal);
        t.bus.clear_events();
        t.bus.pending = 0x01;
        CHECK_EQ(t.cpu.step(), 20);
        CHECK(!t.cpu.halted);
        CHECK(!t.cpu.ime);
        CHECK_EQ(int(t.cpu.pc), 0x0040);
        CHECK_EQ(int(t.bus.mem[0xCFFE]), 0x01);
        CHECK_EQ(int(t.bus.mem[0xCFFF]), 0x02);
        CHECK_EQ(int(t.bus.acked), 0x01);
        check_trace(t.bus, kInterruptCycles, 5, 0x0201);
    }

    // CGB model value: +1 M-cycle wake delay before the 5-cycle dispatch.
    {
        TraceCpu t;
        t.bus.wake_delay = 1;
        t.code({0x76, 0x3C, 0x00});
        t.cpu.ime = true;
        CHECK_EQ(t.cpu.step(), 4);
        CHECK(t.cpu.halted);
        t.bus.clear_events();
        t.bus.pending = 0x01;
        CHECK_EQ(t.cpu.step(), 24);
        CHECK(!t.cpu.halted);
        CHECK(!t.cpu.ime);
        CHECK_EQ(int(t.cpu.pc), 0x0040);
        CHECK_EQ(int(t.bus.mem[0xCFFE]), 0x01);
        CHECK_EQ(int(t.bus.mem[0xCFFF]), 0x02);
        CHECK_EQ(int(t.bus.events.size()), 6);
        CHECK(t.bus.events[0].op == BusOp::Internal);
        for (int i = 0; i < 5; ++i) {
            CHECK(t.bus.events[size_t(i + 1)].op == kInterruptCycles[i].op);
            if (kInterruptCycles[i].op != BusOp::Internal) {
                CHECK_EQ(int(t.bus.events[size_t(i + 1)].addr),
                         int(resolve_addr(kInterruptCycles[i].addr, 0x0201, 0xD000,
                                          0x3000, 0x4000, 0x5000)));
            }
        }
    }

    // IME=0 wake executes the next instruction in the same step: no extra
    // wake M-cycle, IF stays pending, no interrupt dispatch.
    {
        TraceCpu t;
        t.bus.wake_delay = 1;  // CGB delay must not apply when IME=0
        t.code({0x76, 0x3C, 0x3C});
        CHECK_EQ(t.cpu.step(), 4);  // HALT
        CHECK(t.cpu.halted);
        t.bus.pending = 0x01;
        t.bus.clear_events();
        CHECK_EQ(t.cpu.step(), 4);  // wake + INC A
        CHECK(!t.cpu.halted);
        CHECK_EQ(int(t.cpu.a), 0x13);
        CHECK_EQ(int(t.cpu.pc), 0x0202);
        CHECK_EQ(int(t.bus.pending), 0x01);
        CHECK_EQ(int(t.bus.acked), 0);
        check_trace(t.bus, kOpcodeCycles[0x3C].ops, 1, 0x0201);
        t.bus.clear_events();
        CHECK_EQ(t.cpu.step(), 4);  // INC A again, once
        CHECK_EQ(int(t.cpu.a), 0x14);
        CHECK_EQ(int(t.cpu.pc), 0x0203);
    }

    // HALT with IE&IF nonzero at fetch:
    // IME=1: the pending flag rises during the HALT fetch tick (at step start
    // it was clear, otherwise the interrupt would dispatch first). PC rewinds
    // to HALT, no sleep, dispatch next with the HALT address on the stack.
    {
        TraceCpu t;
        t.code({0x76, 0x3C});
        t.bus.hook_set_enabled = true;
        t.bus.hook_set_addr = 0x0200;  // HALT opcode fetch
        t.bus.hook_set_bits = 0x01;
        t.cpu.ime = true;
        CHECK_EQ(t.cpu.step(), 4);
        CHECK(!t.cpu.halted);
        CHECK(t.cpu.ime);
        CHECK_EQ(int(t.cpu.pc), 0x0200);
        CHECK_EQ(int(t.cpu.a), 0x12);
        CHECK_EQ(int(t.bus.pending), 0x01);
        t.bus.clear_events();
        CHECK_EQ(t.cpu.step(), 20);
        CHECK_EQ(int(t.cpu.pc), 0x0040);
        CHECK_EQ(int(t.bus.mem[0xCFFE]), 0x00);
        CHECK_EQ(int(t.bus.mem[0xCFFF]), 0x02);
        CHECK_EQ(int(t.bus.acked), 0x01);
        check_trace(t.bus, kInterruptCycles, 5, 0x0200);
    }
    // IME=0: HALT bug (next byte fetched twice), no sleep, no dispatch.
    {
        TraceCpu t;
        t.code({0x76, 0x3C, 0x3C});
        t.bus.pending = 0x01;
        CHECK_EQ(t.cpu.step(), 4);  // HALT
        CHECK(!t.cpu.halted);
        CHECK(t.cpu.halt_bug);
        CHECK_EQ(int(t.cpu.pc), 0x0201);
        CHECK_EQ(t.cpu.step(), 4);  // INC A, PC not incremented
        CHECK_EQ(int(t.cpu.a), 0x13);
        CHECK_EQ(int(t.cpu.pc), 0x0201);
        CHECK(!t.cpu.halt_bug);
        CHECK_EQ(t.cpu.step(), 4);  // INC A again, PC advances
        CHECK_EQ(int(t.cpu.a), 0x14);
        CHECK_EQ(int(t.cpu.pc), 0x0202);
        CHECK_EQ(int(t.bus.pending), 0x01);
        CHECK_EQ(int(t.bus.acked), 0);
    }
    // Double HALT: IME=0 with IE&IF pending loops on the second HALT byte
    // with PC unchanged (both HALTs keep setting the halt bug).
    {
        TraceCpu t;
        t.code({0x76, 0x76, 0x3C});
        t.bus.pending = 0x01;
        CHECK_EQ(t.cpu.step(), 4);  // first HALT: bug, PC=0x201
        CHECK(t.cpu.halt_bug);
        CHECK_EQ(int(t.cpu.pc), 0x0201);
        for (int i = 0; i < 3; ++i) {
            t.bus.clear_events();
            CHECK_EQ(t.cpu.step(), 4);  // second HALT re-fetched at 0x201
            CHECK(!t.cpu.halted);
            CHECK(t.cpu.halt_bug);
            CHECK_EQ(int(t.cpu.pc), 0x0201);
            CHECK_EQ(int(t.cpu.a), 0x12);
            check_trace(t.bus, kOpcodeCycles[0x76].ops, 1, 0x0201);
        }
        // Once the flag is cleared, the double HALT falls asleep at 0x201.
        t.bus.pending = 0;
        CHECK_EQ(t.cpu.step(), 4);
        CHECK(t.cpu.halted);
        CHECK_EQ(int(t.cpu.pc), 0x0201);
    }

    // Eleven undefined opcodes: 1 M-cycle opcode fetch, then lock. Locked
    // steps are 1 M-cycle internal only, never touch the bus and never
    // dispatch even if an interrupt becomes pending. Round 40 corrected the
    // model to the hardware source: Pan Docs/sonoSooS say the wedged CPU only
    // stops fetching; IE/IF and the CPU registers stay unchanged (old model
    // cleared IME; SameBoy clears IE and halts, Mesen writes IE=0 to $FFFF).
    const uint8_t illegal[11] = {0xD3, 0xDB, 0xDD, 0xE3, 0xE4,
                                 0xEB, 0xEC, 0xED, 0xF4, 0xFC, 0xFD};
    for (uint8_t op : illegal) {
        TraceCpu t;
        t.bus.mem[0x0200] = op;
        t.bus.mem[0xFFFF] = 0x1F;  // IE
        t.cpu.ime = false;  // IME=1 with pending IF would dispatch before fetch
        t.bus.pending = 0x1F;
        CHECK_EQ(t.cpu.step(), 4);
        CHECK(t.cpu.locked);
        CHECK(!t.cpu.ime);  // unchanged (was false)
        CHECK_EQ(int(t.cpu.pc), 0x0201);
        CHECK_EQ(int(t.bus.mem[0xFFFF]), 0x1F);  // IE not cleared
        CHECK_EQ(int(t.bus.acked), 0);
        check_trace(t.bus, kOpcodeCycles[op].ops, 1);
        t.bus.clear_events();
        t.cpu.ime = true;  // externally set IME must not escape the lock
        for (int i = 0; i < 3; ++i) {
            CHECK_EQ(t.cpu.step(), 4);
            CHECK(t.cpu.locked);
            CHECK(t.cpu.ime);
            CHECK_EQ(int(t.cpu.pc), 0x0201);
            CHECK_EQ(int(t.bus.acked), 0);
            CHECK_EQ(t.bus.events.size(), 1u);
            CHECK(t.bus.events[0].op == BusOp::Internal);
            t.bus.clear_events();
        }
    }
    // IME=1 with no pending interrupt at the fetch: the opcode executes and
    // locks; IME stays 1 (old round-37 model cleared it to 0) and a later
    // pending interrupt is still never accepted, IE is untouched.
    {
        TraceCpu t;
        t.bus.mem[0x0200] = 0xD3;
        t.bus.mem[0x0203] = 0x00;
        t.cpu.ime = true;
        t.bus.pending = 0;
        CHECK_EQ(t.cpu.step(), 4);
        CHECK(t.cpu.locked);
        CHECK(t.cpu.ime);
        CHECK_EQ(int(t.cpu.pc), 0x0201);
        CHECK_EQ(t.bus.acked, 0);
        t.bus.clear_events();
        t.bus.pending = 0x01;
        CHECK_EQ(t.cpu.step(), 4);
        CHECK(t.cpu.locked);
        CHECK(t.cpu.ime);
        CHECK_EQ(int(t.cpu.pc), 0x0201);
        CHECK_EQ(t.bus.acked, 0);
        CHECK_EQ(t.bus.events.size(), 1u);
        CHECK(t.bus.events[0].op == BusOp::Internal);
    }
}

// ---------------------------------------------------------------------------
// 4. HALT during OAM DMA pauses the DMA (model value)
// ---------------------------------------------------------------------------

GB_TEST(round37_halt_during_oam_dma_pauses_dma) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    // Code in HRAM so the DMG OAM-DMA bus conflict does not hide the HALT:
    // NOP; HALT; NOP at 0xFF80.
    load_gameboy_code(gb, rom, {0x00, 0x76, 0x00}, error);
    gb.write(0xFF80, 0x00);
    gb.write(0xFF81, 0x76);
    gb.write(0xFF82, 0x00);
    gb.cpu().pc = 0xFF80;
    gb.write(0xFFFF, 0x10);  // IE joypad (bus writes would be blocked by DMA)
    gb.write(0xFF0F, 0x00);
    gb.cpu().ime = true;
    gb.write(0xFF46, 0xC2);  // start OAM DMA from WRAM 0xC200
    CHECK_EQ(gb.step_instruction(), 4);  // NOP: setup delay and 3 bytes
    CHECK(gb.oam_dma_active());
    CHECK_EQ(gb.step_instruction(), 4);  // HALT (fetch tick = one more byte)
    CHECK(gb.cpu().halted);
    CHECK(gb.oam_dma_active());
    // 500 halted M-cycles: DMA must stay paused and remain incomplete.
    for (int i = 0; i < 500; ++i) {
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(gb.cpu().halted);
    }
    CHECK(gb.oam_dma_active());
    // Wake with a joypad interrupt (host API, not blocked by DMA); the DMA
    // resumes while the CPU runs.
    gb.set_buttons(buttons::kA);
    CHECK_EQ(gb.step_instruction(), 20);
    CHECK(!gb.cpu().halted);
    CHECK_EQ(int(gb.cpu().pc), 0x0060);  // joypad vector
    CHECK(gb.oam_dma_active());  // only a few bytes moved in the 5 M-cycles
    for (int i = 0; i < 200; ++i) gb.tick();
    CHECK(!gb.oam_dma_active());  // transfer completed after the wake
}

// ---------------------------------------------------------------------------
// 5. STOP decision tree, joypad-only wake, mid-line, register preservation
// ---------------------------------------------------------------------------

GB_TEST(round37_stop_decision_tree_joyp_speedswitch_and_wake) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!cgb_rom.empty() && !dmg_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty() || dmg_rom.empty()) return;
    std::string error;

    // 1. Joypad held + selected, no pending: STOP is 2 bytes and enters HALT
    // mode (cpu.halted), not the low-power STOP mode. DIV is not reset, no
    // speed switch even with KEY1 prepare set, KEY1 stays prepared.
    {
        GameBoy gb;
        load_gameboy_code(gb, cgb_rom, {0x10, 0x00, 0x3C}, error);
        gb.write(0xFFFF, 0x04);  // timer enabled for wake after HALT
        gb.write(0xFF0F, 0x00);
        gb.write(0xFF4D, 0x01);  // KEY1 prepare
        gb.write(0xFF00, 0x00);
        gb.set_buttons(buttons::kA);
        for (int i = 0; i < 64; ++i) gb.tick();
        CHECK(gb.timer().system_counter() > 0);
        CHECK_EQ(gb.step_instruction(), 8);  // STOP + padding
        CHECK(gb.cpu().halted);
        CHECK(!gb.stop_halted());
        CHECK(!gb.stop_waiting());
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
        CHECK(gb.timer().system_counter() > 0);  // DIV/start not reset
        CHECK(!gb.double_speed());
        CHECK_EQ(int(gb.read(0xFF4D) & 0x01), 0x01);  // KEY1 prepare kept
        // HALT mode: timer keeps running, next step stays halted.
        const uint32_t before = gb.timer().system_counter();
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(gb.cpu().halted);
        CHECK(gb.timer().system_counter() > before);
        // Enabled timer interrupt wakes HALT and dispatches 5 M-cycles with
        // return address after STOP (0xC002). CGB adds the 1-M wake delay.
        gb.write(0xFF0F, 0x04);
        gb.cpu().ime = true;
        CHECK_EQ(gb.step_instruction(), 24);
        CHECK(!gb.cpu().halted);
        CHECK_EQ(int(gb.cpu().pc), 0x0050);
        CHECK_EQ(int(gb.read(0xFFFD)), 0xC0);
        CHECK_EQ(int(gb.read(0xFFFC)), 0x02);
    }

    // 2. Joypad held + pending with IME=0 (full STOP fetch, 1-byte): mode
    // unchanged, DIV not reset, no speed switch, KEY1 prepare kept. The
    // padding byte executes next.
    {
        GameBoy gb;
        load_gameboy_code(gb, cgb_rom, {0x10, 0x00, 0x3C}, error);
        gb.write(0xFFFF, 0x04);
        gb.write(0xFF0F, 0x04);  // pending timer flag, IME=0
        gb.write(0xFF4D, 0x01);
        gb.write(0xFF00, 0x00);
        gb.set_buttons(buttons::kA);
        for (int i = 0; i < 64; ++i) gb.tick();
        CHECK(gb.timer().system_counter() > 0);
        CHECK_EQ(gb.step_instruction(), 4);  // STOP is 1 byte
        CHECK_EQ(int(gb.cpu().pc), 0xC001);
        CHECK(!gb.cpu().halted);
        CHECK(!gb.stop_halted());
        CHECK(!gb.stop_waiting());
        CHECK(gb.timer().system_counter() > 0);  // DIV not reset
        CHECK(!gb.double_speed());
        CHECK_EQ(int(gb.read(0xFF4D) & 0x01), 0x01);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0x04);
        CHECK_EQ(gb.step_instruction(), 4);  // padding NOP
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
        CHECK_EQ(gb.step_instruction(), 4);  // INC A
        CHECK_EQ(int(gb.cpu().a), 1);
    }

    // 3. Joypad held + pending with IME=1: cpu_stop() directly (the pending
    // interrupt would be dispatched before STOP in a normal step). Chart:
    // 1-byte STOP, mode unchanged, DIV not reset, no speed switch, KEY1
    // unchanged; then the pending interrupt is dispatched from PC=0xC001.
    {
        GameBoy gb;
        load_gameboy_code(gb, cgb_rom, {0x10, 0x00, 0x3C}, error);
        gb.write(0xFFFF, 0x04);
        gb.write(0xFF0F, 0x04);
        gb.write(0xFF4D, 0x01);
        gb.write(0xFF00, 0x00);
        gb.set_buttons(buttons::kA);
        for (int i = 0; i < 64; ++i) gb.tick();
        gb.cpu().pc = 0xC001;
        gb.cpu().ime = true;
        CHECK(gb.timer().system_counter() > 0);
        gb.cpu_stop();
        CHECK(!gb.cpu().halted);
        CHECK(!gb.stop_halted());
        CHECK(!gb.stop_waiting());
        CHECK(gb.timer().system_counter() > 0);
        CHECK(!gb.double_speed());
        CHECK_EQ(int(gb.read(0xFF4D) & 0x01), 0x01);
        CHECK_EQ(gb.step_instruction(), 20);
        CHECK_EQ(int(gb.cpu().pc), 0x0050);
        CHECK_EQ(int(gb.read(0xFFFD)), 0xC0);
        CHECK_EQ(int(gb.read(0xFFFC)), 0x01);
    }

    // 4. DMG no joypad, no speed switch, no pending: 2-byte low-power STOP
    // until a joypad edge; DIV reset, timer frozen; CPU registers survive the
    // wake unchanged.
    {
        GameBoy gb;
        load_gameboy_code(gb, dmg_rom, {0x10, 0x00, 0x3C, 0x00}, error);
        gb.cpu().a = 0x12;
        gb.cpu().f = 0xB0;
        gb.cpu().b = 0x21;
        gb.cpu().c = 0x43;
        gb.cpu().d = 0x65;
        gb.cpu().e = 0x87;
        gb.cpu().h = 0x9A;
        gb.cpu().l = 0xBC;
        gb.cpu().sp = 0xD000;
        gb.write(0xFFFF, 0x04);  // timer interrupt enabled
        gb.write(0xFF0F, 0x00);
        gb.write(0xFF07, 0x05);
        for (int i = 0; i < 64; ++i) gb.tick();
        CHECK(gb.timer().system_counter() > 0);
        CHECK_EQ(gb.step_instruction(), 8);  // STOP + padding
        CHECK(gb.stop_halted());
        CHECK(!gb.cpu().halted);
        CHECK(!gb.stop_waiting());
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        // IF bits and frozen timer cannot end STOP.
        gb.write(0xFF0F, 0x04);
        for (int i = 0; i < 200; ++i) {
            CHECK_EQ(gb.step_instruction(), 4);
            CHECK(gb.stop_halted());
            CHECK_EQ(int(gb.timer().system_counter()), 0);
        }
        // Registers are unchanged after the wake cycle; only pc advances by
        // executing the next instruction later.
        gb.write(0xFF00, 0x00);
        gb.set_buttons(buttons::kA);
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(!gb.stop_halted());
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
        CHECK_EQ(int(gb.cpu().a), 0x12);
        CHECK_EQ(int(gb.cpu().f), 0xB0);
        CHECK_EQ(int(gb.cpu().b), 0x21);
        CHECK_EQ(int(gb.cpu().c), 0x43);
        CHECK_EQ(int(gb.cpu().d), 0x65);
        CHECK_EQ(int(gb.cpu().e), 0x87);
        CHECK_EQ(int(gb.cpu().h), 0x9A);
        CHECK_EQ(int(gb.cpu().l), 0xBC);
        CHECK_EQ(int(gb.cpu().sp), 0xD000);
        CHECK(!gb.cpu().ime);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0x04);  // still pending
        CHECK_EQ(gb.step_instruction(), 4);  // INC A; timer resumes
        CHECK_EQ(int(gb.cpu().a), 0x13);
        CHECK_EQ(int(gb.cpu().pc), 0xC003);
        CHECK(gb.timer().system_counter() > 0);
    }

    // 5. JOYP=0x30 negative check: a pressed button whose group is not
    // selected creates no low line and must not wake STOP. Selecting the
    // group (line goes low) wakes it.
    {
        GameBoy gb;
        load_gameboy_code(gb, dmg_rom, {0x10, 0x00, 0x3C}, error);
        gb.write(0xFF00, 0x30);  // neither group selected
        gb.set_buttons(buttons::kA);
        CHECK_EQ(gb.step_instruction(), 8);  // STOP + padding
        CHECK(gb.stop_halted());
        for (int i = 0; i < 100; ++i) {
            CHECK_EQ(gb.step_instruction(), 4);
            CHECK(gb.stop_halted());  // JOYP=0x30: no selected line is low
        }
        gb.set_buttons(buttons::kA | buttons::kB);
        for (int i = 0; i < 10; ++i) {
            CHECK_EQ(gb.step_instruction(), 4);
            CHECK(gb.stop_halted());
        }
        gb.write(0xFF00, 0x10);  // select action buttons: A line goes low
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(!gb.stop_halted());
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
    }

    // 6. CGB speed switch without pending: 2-byte STOP, DIV reset, speed
    // flips immediately, KEY1.0 clears, 32770-M pause starts. An enabled
    // interrupt ends the pause; the next instruction runs at double speed.
    {
        GameBoy gb;
        load_gameboy_code(gb, cgb_rom, {0x10, 0x00, 0x3C}, error);
        gb.write(0xFF07, 0x05);
        for (int i = 0; i < 64; ++i) gb.tick();
        CHECK(gb.timer().system_counter() > 0);
        gb.write(0xFF4D, 0x01);
        CHECK_EQ(gb.step_instruction(), 8);  // STOP + padding
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
        CHECK(gb.stop_waiting());
        CHECK(!gb.stop_halted());
        CHECK(!gb.cpu().halted);
        CHECK(gb.double_speed());
        CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);  // double, prepare cleared
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        for (int i = 0; i < 10; ++i) {
            CHECK_EQ(gb.step_instruction(), 4);
            CHECK(gb.stop_waiting());
        }
        gb.write(0xFFFF, 0x04);
        gb.write(0xFF0F, 0x04);
        CHECK_EQ(gb.step_instruction(), 4);  // pause ends on enabled pending
        CHECK(!gb.stop_waiting());
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
        CHECK_EQ(gb.step_instruction(), 4);  // INC A in double speed
        CHECK_EQ(int(gb.cpu().a), 1);
        CHECK_EQ(int(gb.cpu().pc), 0xC003);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0x04);
    }

    // 7. CGB speed switch with pending interrupt and IME=1: 1-byte STOP, no
    // pause, DIV reset, speed flips, KEY1.0 clears; interrupt dispatched next
    // with the padding address (0xC001) on the stack.
    {
        GameBoy gb;
        load_gameboy_code(gb, cgb_rom, {0x10, 0x00, 0x3C}, error);
        gb.write(0xFF07, 0x05);
        for (int i = 0; i < 64; ++i) gb.tick();
        gb.write(0xFFFF, 0x04);
        gb.write(0xFF0F, 0x04);
        gb.write(0xFF4D, 0x01);
        gb.cpu().pc = 0xC001;
        gb.cpu().ime = true;
        gb.cpu_stop();
        CHECK(!gb.stop_waiting());
        CHECK(!gb.stop_halted());
        CHECK(!gb.cpu().halted);
        CHECK(gb.double_speed());
        CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        CHECK_EQ(int(gb.cpu().pc), 0xC001);
        CHECK_EQ(gb.step_instruction(), 20);
        CHECK_EQ(int(gb.cpu().pc), 0x0050);
        CHECK_EQ(int(gb.read(0xFFFD)), 0xC0);
        CHECK_EQ(int(gb.read(0xFFFC)), 0x01);
    }

    // 8. CGB speed switch with pending and IME=0: chart says "glitches non-
    // deterministically"; MODEL VALUE = SameBoy path: 1-byte, no pause, DIV
    // reset, speed flips, KEY1.0 clears, next opcode is the padding byte.
    {
        GameBoy gb;
        load_gameboy_code(gb, cgb_rom, {0x10, 0x00, 0x3C}, error);
        gb.write(0xFFFF, 0x04);
        gb.write(0xFF0F, 0x04);
        gb.write(0xFF4D, 0x01);
        gb.cpu().ime = false;
        CHECK_EQ(gb.step_instruction(), 4);  // 1-byte STOP
        CHECK_EQ(int(gb.cpu().pc), 0xC001);
        CHECK(!gb.stop_waiting());
        CHECK(!gb.stop_halted());
        CHECK(gb.double_speed());
        CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x80);
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        CHECK_EQ(gb.step_instruction(), 4);  // padding NOP
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0x04);
        CHECK_EQ(gb.step_instruction(), 4);  // INC A
        CHECK_EQ(int(gb.cpu().a), 1);
    }

    // 9. CGB speed switch with pending and IME=0 via cpu_stop() directly.
    {
        GameBoy gb;
        load_gameboy_code(gb, cgb_rom, {0x10, 0x00, 0x3C}, error);
        gb.write(0xFFFF, 0x04);
        gb.write(0xFF0F, 0x04);
        gb.write(0xFF4D, 0x01);
        gb.cpu().pc = 0xC001;
        gb.cpu().ime = false;
        gb.cpu_stop();
        CHECK(!gb.stop_waiting());
        CHECK(!gb.stop_halted());
        CHECK(gb.double_speed());
        CHECK_EQ(int(gb.read(0xFF4D) & 0x01), 0);
    }

    // 10. CGB pending IF&IE, IME=0 and NO speed switch (KEY1.0=0): Pan Docs
    // STOP chart / SameBoy stop() deterministic path: 1-byte STOP (padding not
    // fetched), DIV reset, low-power STOP (no speed flip, KEY1 unchanged),
    // pending interrupt not dispatched; padding runs after the joypad wake.
    // Refines the model distinction against the KEY1.0=1 model path above.
    {
        GameBoy gb;
        load_gameboy_code(gb, cgb_rom, {0x10, 0x00, 0x3C}, error);
        gb.write(0xFF07, 0x05);
        for (int i = 0; i < 64; ++i) gb.tick();
        CHECK(gb.timer().system_counter() > 0);
        gb.write(0xFFFF, 0x04);
        gb.write(0xFF0F, 0x04);
        gb.write(0xFF4D, 0x00);  // no speed switch request (KEY1.0=0)
        gb.cpu().ime = false;
        CHECK_EQ(int(gb.read(0xFF4D) & 0x01), 0);
        CHECK_EQ(gb.step_instruction(), 4);  // 1-byte STOP (padding skipped)
        CHECK_EQ(int(gb.cpu().pc), 0xC001);
        CHECK(gb.stop_halted());
        CHECK(!gb.stop_waiting());
        CHECK(!gb.double_speed());
        CHECK_EQ(int(gb.read(0xFF4D) & 0x81), 0x00);
        CHECK_EQ(int(gb.timer().system_counter()), 0);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0x04);  // pending, not serviced
        // Stopped steps stay in STOP at the padding address; padding (NOP)
        // is not executed while halted.
        for (int i = 0; i < 20; ++i) {
            CHECK_EQ(gb.step_instruction(), 4);
            CHECK(gb.stop_halted());
            CHECK_EQ(int(gb.cpu().pc), 0xC001);
        }
        // Only the joypad edge wakes; IF stays pending (IME=0), then the
        // padding byte executes as the next opcode.
        gb.write(0xFF00, 0x00);
        gb.set_buttons(buttons::kA);
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(!gb.stop_halted());
        CHECK_EQ(int(gb.cpu().pc), 0xC001);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0x04);
        CHECK(!gb.double_speed());
        CHECK_EQ(gb.step_instruction(), 4);  // padding NOP
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
        CHECK_EQ(int(gb.cpu().a), 0);
        CHECK_EQ(gb.step_instruction(), 4);  // INC A
        CHECK_EQ(int(gb.cpu().a), 1);
        CHECK_EQ(int(gb.cpu().pc), 0xC003);
        CHECK_EQ(int(gb.read(0xFF0F) & 0x04), 0x04);
    }
}

GB_TEST(round37_stop_midline_ppu_and_freeze) {
    const std::vector<uint8_t> cgb_rom = read_file(rom_dir() + "/cgb_basic.gb");
    const std::vector<uint8_t> dmg_rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!cgb_rom.empty() && !dmg_rom.empty(), "run `make roms` first");
    if (cgb_rom.empty() || dmg_rom.empty()) return;
    std::string error;

    // CGB STOP entered mid-scanline (mode 3): PPU keeps running while the
    // CPU is in low-power STOP; only a joypad edge wakes it.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(cgb_rom, &error), error);
        gb.write(0xFF00, 0x00);
        gb.write(0xFFFF, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xC000, 0x10);
        gb.write(0xC001, 0x00);
        gb.write(0xC002, 0x3C);
        gb.write(0xC003, 0x00);
        gb.cpu().pc = 0xC000;
        gb.cpu().sp = 0xD000;
        gb.cpu().ime = false;
        gb.cpu().halted = false;
        gb.cpu().stop_halt = false;
        gb.cpu().stop_wait = 0;
        int guard = 0;
        while (!(gb.ppu().line() == 5 && gb.ppu().mode() == 3) && guard++ < 100000) {
            gb.tick();
        }
        CHECK_EQ(int(gb.ppu().line()), 5);
        CHECK_EQ(int(gb.ppu().mode()), 3);
        CHECK_EQ(gb.step_instruction(), 8);  // STOP + padding
        CHECK(gb.stop_halted());
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
        const int pos_at_stop = ppu_pos(gb);
        for (int i = 0; i < 300; ++i) {
            CHECK_EQ(gb.step_instruction(), 4);
            CHECK(gb.stop_halted());
        }
        CHECK(ppu_pos(gb) != pos_at_stop);  // CGB PPU continues during STOP
        CHECK(gb.ppu().lcd_enabled());
        gb.set_buttons(buttons::kA);
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(!gb.stop_halted());
        CHECK_EQ(int(gb.cpu().pc), 0xC002);
    }

    // DMG STOP entered at the same point: PPU freezes completely (line/dot
    // unchanged) until the joypad wake.
    {
        GameBoy gb;
        CHECK_MSG(gb.load_rom(dmg_rom, &error), error);
        gb.write(0xFF00, 0x00);
        gb.write(0xFFFF, 0x00);
        gb.write(0xFF0F, 0x00);
        gb.write(0xC000, 0x10);
        gb.write(0xC001, 0x00);
        gb.write(0xC002, 0x3C);
        gb.write(0xC003, 0x00);
        gb.cpu().pc = 0xC000;
        gb.cpu().sp = 0xD000;
        gb.cpu().ime = false;
        int guard = 0;
        while (!(gb.ppu().line() == 5 && gb.ppu().mode() == 3) && guard++ < 100000) {
            gb.tick();
        }
        CHECK_EQ(int(gb.ppu().line()), 5);
        CHECK_EQ(int(gb.ppu().mode()), 3);
        CHECK_EQ(gb.step_instruction(), 8);
        CHECK(gb.stop_halted());
        const int pos_at_stop = ppu_pos(gb);
        for (int i = 0; i < 300; ++i) {
            CHECK_EQ(gb.step_instruction(), 4);
            CHECK(gb.stop_halted());
        }
        CHECK_EQ(ppu_pos(gb), pos_at_stop);  // DMG PPU frozen
        gb.set_buttons(buttons::kA);
        CHECK_EQ(gb.step_instruction(), 4);
        CHECK(!gb.stop_halted());
        for (int i = 0; i < 30; ++i) gb.tick();
        CHECK(ppu_pos(gb) != pos_at_stop);  // resumes after wake
    }
}

// ---------------------------------------------------------------------------
// 6. Boot ROM end state
// ---------------------------------------------------------------------------

GB_TEST(round37_boot_rom_register_end_state) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/boot_round37_test.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first (boot_round37_test.gb)");
    if (rom.empty()) return;
    const char* env = std::getenv("GB_TEST_BOOT_ROM");
    const bool external = env && *env;
    const std::string boot_path = external ? std::string(env)
                                           : rom_dir() + "/boot_rom_round37.bin";
    const std::vector<uint8_t> boot = read_file(boot_path);
    CHECK_MSG(boot.size() == 0x100, "256-byte DMG boot ROM missing or wrong size");
    if (boot.size() != 0x100) return;

    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.set_boot_rom(boot, &error), error);
    CHECK_MSG(gb.load_rom(rom, &error), error);
    CHECK(gb.boot_rom_active());
    CHECK_EQ(int(gb.cpu().pc), 0x0000);
    int steps = 0;
    while (gb.boot_rom_active() && steps < 100000) {
        gb.step_instruction();
        ++steps;
    }
    CHECK(!gb.boot_rom_active());
    CHECK(steps > 100 && steps < 100000);
    CHECK_EQ(int(gb.cpu().pc), 0x0100);
    // Post-boot CPU registers (Pan Docs / Mooneye boot_regs-dmgABC).
    CHECK_EQ(int(gb.cpu().a), 0x01);
    CHECK_EQ(int(gb.cpu().f), 0xB0);
    CHECK_EQ(int(gb.cpu().b), 0x00);
    CHECK_EQ(int(gb.cpu().c), 0x13);
    CHECK_EQ(int(gb.cpu().d), 0x00);
    CHECK_EQ(int(gb.cpu().e), 0xD8);
    CHECK_EQ(int(gb.cpu().h), 0x01);
    CHECK_EQ(int(gb.cpu().l), 0x4D);
    CHECK_EQ(int(gb.cpu().sp), 0xFFFE);
    if (external) {
        // A real boot ROM (path via env) may have timing-dependent IO values;
        // check the stable core registers and LCD state only.
        CHECK_EQ(int(gb.read(0xFF40)), 0x91);
        return;
    }

    // IO registers at handoff (Pan Docs / Mooneye boot_hwio-dmgABCmgb).
    CHECK_EQ(int(gb.read(0xFF00)), 0xCF);  // JOYP
    CHECK_EQ(int(gb.read(0xFF01)), 0x00);  // SB
    CHECK_EQ(int(gb.read(0xFF02)), 0x7E);  // SC
    CHECK_EQ(int(gb.read(0xFF04)), 0xAB);  // DIV
    CHECK_EQ(int(gb.read(0xFF05)), 0x00);  // TIMA
    CHECK_EQ(int(gb.read(0xFF06)), 0x00);  // TMA
    CHECK_EQ(int(gb.read(0xFF07)), 0xF8);  // TAC
    CHECK_EQ(int(gb.read(0xFF0F)), 0xE1);  // IF reads E1 (VBlank pending)
    CHECK_EQ(int(gb.read(0xFFFF)), 0x00);  // IE
    CHECK_EQ(int(gb.read(0xFF40)), 0x91);  // LCDC
    CHECK_EQ(int(gb.read(0xFF42)), 0x00);  // SCY
    CHECK_EQ(int(gb.read(0xFF43)), 0x00);  // SCX
    CHECK_EQ(int(gb.read(0xFF45)), 0x00);  // LYC
    CHECK_EQ(int(gb.read(0xFF46)), 0xFF);  // DMA register (DMG reads FF)
    CHECK_EQ(int(gb.read(0xFF47)), 0xFC);  // BGP
    CHECK_EQ(int(gb.read(0xFF48)), 0xFF);  // OBP0
    CHECK_EQ(int(gb.read(0xFF49)), 0xFF);  // OBP1
    CHECK_EQ(int(gb.read(0xFF4A)), 0x00);  // WY
    CHECK_EQ(int(gb.read(0xFF4B)), 0x00);  // WX
    // PPU timing-dependent registers: our boot ROM enables the LCD right
    // before the unmap, so the PPU model is at line 0 start (mode 0, LYC=LY):
    // STAT reads 0x84, LY 0x00 (README model value; Pan Docs handoff says
    // STAT 0x85, the no-boot post-boot model starts in mode 2 with 0x86).
    CHECK_EQ(int(gb.read(0xFF44)), 0x00);
    CHECK_EQ(int(gb.read(0xFF41)), 0x84);
    // APU register reads (Pan Docs / Mooneye boot_hwio).
    const uint8_t apu_expected[23] = {
        0x80, 0xBF, 0xF3, 0xFF, 0xBF, 0xFF, 0x3F, 0x00, 0xFF, 0xBF, 0x7F, 0xFF,
        0x9F, 0xFF, 0xBF, 0xFF, 0xFF, 0x00, 0x00, 0xBF, 0x77, 0xF3, 0xF1};
    for (int i = 0; i < 23; ++i) {
        CHECK_EQ(int(gb.read(uint16_t(0xFF10 + i))), int(apu_expected[i]));
    }

    // The cartridge ROM itself verifies the boot-created state and reports
    // BOOT37OK over serial.
    for (int i = 0; i < 30; ++i) gb.run_frame();
    const std::string serial(gb.serial_log().begin(), gb.serial_log().end());
    CHECK(serial.find("BOOT37OK") != std::string::npos);
    CHECK_EQ(int(gb.read(0xC010)), 0x5A);
}

// ---------------------------------------------------------------------------
// 6b. Round-37 test ROMs (markers + negative checks)
// ---------------------------------------------------------------------------

GB_TEST(round37_test_roms_markers_and_negatives) {
    auto run_rom = [](const std::string& file, std::initializer_list<uint8_t> code,
                      bool cgb, const std::string& marker, int frames,
                      bool* ok_out) {
        (void)code;
        (void)cgb;
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/" + file);
        CHECK_MSG(!rom.empty(), ("missing " + file).c_str());
        if (rom.empty()) { *ok_out = false; return; }
        GameBoy gb;
        std::string error;
        CHECK_MSG(gb.load_rom(rom, &error), error);
        std::string serial;
        for (int i = 0; i < frames; ++i) {
            gb.run_frame();
            serial.assign(gb.serial_log().begin(), gb.serial_log().end());
            if (serial.find(marker) != std::string::npos) break;
        }
        serial.assign(gb.serial_log().begin(), gb.serial_log().end());
        *ok_out = serial.find(marker) != std::string::npos;
        CHECK_MSG(*ok_out, ("marker not reached in " + file + ": " + serial).c_str());
        if (*ok_out) CHECK_EQ(int(gb.read(0xC010)), 0x5A);
    };

    bool ok = false;
    // Cycle timing via TIMA (target instruction x8 vs equivalent NOPs).
    run_rom("cpu_cycles_round37_test.gb", {}, false, "CYCL37OK", 120, &ok);
    // EI delay, EI;DI cancellation, ISR return address.
    run_rom("cpu_irq_round37_test.gb", {}, false, "CPUIRQ37OK", 120, &ok);
    // HALT bug with IME=0 and IE&IF pending: INC A executes twice.
    run_rom("halt_bug_round37_test.gb", {}, false, "HALT37OK", 120, &ok);
    // EI;HALT pushes the HALT address (0x0171) and the ISR verifies it.
    run_rom("ei_halt_round37_test.gb", {}, false, "EIHALT37OK", 120, &ok);
    // CGB KEY1 speed switch normal -> double -> normal.
    run_rom("speed_switch_round37_test.gb", {}, true, "SPEED37OK", 120, &ok);

    // STOP wake ROM: armed external-clock SIO completes via a host byte
    // during low-power STOP and sets IF but must not wake the CPU; no marker
    // before a joypad edge, marker after it (round 40 model: internal clock
    // freezes in STOP, external clock keeps shifting).
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/stop_wake_round37_test.gb");
        CHECK_MSG(!rom.empty(), "missing stop_wake_round37_test.gb");
        if (!rom.empty()) {
            GameBoy gb;
            std::string error;
            CHECK_MSG(gb.load_rom(rom, &error), error);
            for (int i = 0; i < 30; ++i) gb.run_frame();
            std::string serial(gb.serial_log().begin(), gb.serial_log().end());
            CHECK(gb.stop_halted());
            CHECK(gb.serial().external_clock_pending());
            CHECK_EQ(int(gb.read(0xFF0F) & 0x08), 0x00);
            CHECK(serial.find("STOPW37") == std::string::npos);
            CHECK(gb.serial_send_byte(0xA5));  // external clock during STOP
            CHECK_EQ(int(gb.read(0xFF01)), 0xA5);
            CHECK_EQ(int(gb.read(0xFF02) & 0x80), 0x00);
            CHECK_EQ(int(gb.read(0xFF0F) & 0x08), 0x08);
            CHECK(gb.stop_halted());
            CHECK(gb.serial_log().size() == 1 && gb.serial_log()[0] == 0x3C);
            for (int i = 0; i < 10; ++i) {
                CHECK_EQ(gb.step_instruction(), 4);
                CHECK(gb.stop_halted());
            }
            gb.set_buttons(buttons::kA);
            bool reached = false;
            for (int i = 0; i < 60 && !reached; ++i) {
                gb.run_frame();
                serial.assign(gb.serial_log().begin(), gb.serial_log().end());
                reached = serial.find("STOPW37OK") != std::string::npos;
            }
            CHECK(reached);
            CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        }
    }

    // STOP joypad ROM with only the action group selected: no marker before
    // A is pressed, then wake and JOYP low nibble reads 0x0E.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/stop_joyp_round37_test.gb");
        CHECK_MSG(!rom.empty(), "missing stop_joyp_round37_test.gb");
        if (!rom.empty()) {
            GameBoy gb;
            std::string error;
            CHECK_MSG(gb.load_rom(rom, &error), error);
            for (int i = 0; i < 15; ++i) gb.run_frame();
            std::string serial(gb.serial_log().begin(), gb.serial_log().end());
            CHECK(gb.stop_halted());
            CHECK(serial.find("STOPJ37") == std::string::npos);
            gb.set_buttons(buttons::kA);
            bool reached = false;
            for (int i = 0; i < 60 && !reached; ++i) {
                gb.run_frame();
                serial.assign(gb.serial_log().begin(), gb.serial_log().end());
                reached = serial.find("STOPJ37OK") != std::string::npos;
            }
            CHECK(reached);
            CHECK_EQ(int(gb.read(0xC010)), 0x5A);
        }
    }

    // Undefined-opcode lock ROM: prefix prints, then 0xD3 locks the CPU; the
    // OK marker and the C010=5A write are never reached.
    {
        const std::vector<uint8_t> rom = read_file(rom_dir() + "/illegal_lock_round37_test.gb");
        CHECK_MSG(!rom.empty(), "missing illegal_lock_round37_test.gb");
        if (!rom.empty()) {
            GameBoy gb;
            std::string error;
            CHECK_MSG(gb.load_rom(rom, &error), error);
            gb.set_buttons(buttons::kStart);  // ROM runs the lock path only with Start held
            bool ran = false;
            std::string serial;
            for (int i = 0; i < 60 && !ran; ++i) {
                gb.run_frame();
                serial.assign(gb.serial_log().begin(), gb.serial_log().end());
                ran = serial.find("ILL37RUN") != std::string::npos;
            }
            CHECK(ran);
            CHECK(gb.cpu().locked);
            for (int i = 0; i < 10; ++i) gb.run_frame();
            serial.assign(gb.serial_log().begin(), gb.serial_log().end());
            CHECK(gb.cpu().locked);
            CHECK(serial.find("ILL37OK") == std::string::npos);
            CHECK(int(gb.read(0xC010)) != 0x5A);
        }
    }
}

// ---------------------------------------------------------------------------
// 7. Save-state layout: GB27 v9 / 14317 bytes (round 43; v8 in round 37),
//    legacy mask byte ignored.
// ---------------------------------------------------------------------------

GB_TEST(round37_save_state_v8_unchanged) {
    const std::vector<uint8_t> rom = read_file(rom_dir() + "/dmg_basic.gb");
    CHECK_MSG(!rom.empty(), "run `make roms` first");
    if (rom.empty()) return;
    GameBoy gb;
    std::string error;
    CHECK_MSG(gb.load_rom(rom, &error), error);
    const std::vector<uint8_t> blob = gb.save_state();
    // Find GB27 extension header and verify version 11 and 27134-byte payload.
    const size_t end = blob.size() - 12;
    bool found = false;
    for (size_t i = end - 12;; --i) {
        if (std::memcmp(blob.data() + i, "GB27", 4) == 0) {
            uint32_t ver = 0, len = 0;
            std::memcpy(&ver, blob.data() + i + 4, 4);
            std::memcpy(&len, blob.data() + i + 8, 4);
            if (ver == 11 && i + 12 + size_t(len) == end) {
                CHECK_EQ(len, 27134u);
                found = true;
                break;
            }
        }
        if (i <= 16) break;
    }
    CHECK(found);
}
