#include <initializer_list>

#include "test_bus.hpp"
#include "test_framework.hpp"
#include "polycore/gb/cpu.hpp"

using namespace polycore::gb;

namespace {

constexpr uint8_t FZ = CPU::kFlagZ;
constexpr uint8_t FN = CPU::kFlagN;
constexpr uint8_t FH = CPU::kFlagH;
constexpr uint8_t FC = CPU::kFlagC;

struct CpuFixture {
    TestBus bus;
    CPU cpu{bus};

    CpuFixture() {
        cpu.reset(false);
        cpu.sp = 0xD000;
    }

    void load(std::initializer_list<uint8_t> code, uint16_t addr = 0x0100) {
        uint16_t a = addr;
        for (uint8_t b : code) bus.mem[a++] = b;
        cpu.pc = addr;
    }

    int step() { return cpu.step(); }
    void run(int steps) {
        for (int i = 0; i < steps; ++i) cpu.step();
    }
};

}  // namespace

// ---------------------------------------------------------------------------
// Loads and basic moves
// ---------------------------------------------------------------------------

GB_TEST(cpu_nop_and_ld) {
    CpuFixture t;
    t.load({0x00});
    CHECK_EQ(t.step(), 4);
    CHECK_EQ(t.cpu.pc, 0x0101);

    t.load({0x06, 0x42});  // LD B, 0x42
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.b, 0x42);
    CHECK_EQ(t.cpu.pc, 0x0102);

    t.load({0x50});  // LD D, B
    CHECK_EQ(t.step(), 4);
    CHECK_EQ(t.cpu.d, 0x42);

    t.load({0x01, 0x34, 0x12});  // LD BC, 0x1234
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.bc(), 0x1234);

    t.cpu.set_hl(0xC000);
    t.cpu.a = 0x7B;
    t.load({0x77});  // LD (HL), A
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.bus.mem[0xC000], 0x7B);

    t.cpu.a = 0x00;
    t.load({0x7E});  // LD A, (HL)
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.a, 0x7B);

    // LD (HL+), A / LD A, (HL+)
    t.cpu.set_hl(0xC000);
    t.cpu.a = 0x11;
    t.load({0x22});  // LD (HL+), A
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.bus.mem[0xC000], 0x11);
    CHECK_EQ(t.cpu.hl(), 0xC001);
    t.cpu.a = 0x22;
    t.load({0x32});  // LD (HL-), A
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.bus.mem[0xC001], 0x22);
    CHECK_EQ(t.cpu.hl(), 0xC000);
    t.cpu.a = 0;
    t.load({0x2A});  // LD A, (HL+)
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.a, 0x11);
    CHECK_EQ(t.cpu.hl(), 0xC001);
    t.cpu.a = 0;
    t.load({0x3A});  // LD A, (HL-)
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.a, 0x22);
    CHECK_EQ(t.cpu.hl(), 0xC000);

    // LD (BC), A and LD A, (DE)
    t.cpu.set_bc(0xC100);
    t.cpu.set_de(0xC200);
    t.cpu.a = 0x5E;
    t.load({0x02});  // LD (BC), A
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.bus.mem[0xC100], 0x5E);
    t.bus.mem[0xC200] = 0x6F;
    t.load({0x1A});  // LD A, (DE)
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.a, 0x6F);

    // LD (a16), SP
    t.cpu.sp = 0xABCD;
    t.load({0x08, 0x23, 0xC1});
    CHECK_EQ(t.step(), 20);
    CHECK_EQ(t.bus.mem[0xC123], 0xCD);
    CHECK_EQ(t.bus.mem[0xC124], 0xAB);
}

GB_TEST(cpu_ld_high_ram_and_direct) {
    CpuFixture t;
    t.cpu.a = 0x99;
    t.load({0xE0, 0x80});  // LDH (0x80), A
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.bus.mem[0xFF80], 0x99);

    t.cpu.a = 0;
    t.load({0xF0, 0x80});  // LDH A, (0x80)
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.a, 0x99);

    t.cpu.c = 0x42;
    t.cpu.a = 0x77;
    t.load({0xE2});  // LD (C), A
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.bus.mem[0xFF42], 0x77);
    t.cpu.a = 0;
    t.load({0xF2});  // LD A, (C)
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.a, 0x77);

    t.cpu.a = 0x5A;
    t.load({0xEA, 0x00, 0xC3});  // LD (0xC300), A
    CHECK_EQ(t.step(), 16);
    CHECK_EQ(t.bus.mem[0xC300], 0x5A);
    t.cpu.a = 0;
    t.load({0xFA, 0x00, 0xC3});  // LD A, (0xC300)
    CHECK_EQ(t.step(), 16);
    CHECK_EQ(t.cpu.a, 0x5A);
}

GB_TEST(cpu_sp_arithmetic) {
    CpuFixture t;
    // LD HL, SP+e8 with positive offset
    t.cpu.sp = 0xFFF8;
    t.load({0xF8, 0xFC});  // LD HL, SP-4
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.hl(), 0xFFF4);
    CHECK_EQ(t.cpu.f, FH | FC);

    t.cpu.sp = 0x0000;
    t.cpu.f = FZ | FN | FH | FC;
    t.load({0xF8, 0x01});  // LD HL, SP+1
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.hl(), 0x0001);
    CHECK_EQ(t.cpu.f, 0x00);

    t.cpu.sp = 0x0001;
    t.load({0xF8, 0x0F});  // H from low nibble, no carry
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.hl(), 0x0010);
    CHECK_EQ(t.cpu.f, FH);

    // ADD SP, e8
    t.cpu.sp = 0xFFF0;
    t.load({0xE8, 0xF0});  // ADD SP, -16
    CHECK_EQ(t.step(), 16);
    CHECK_EQ(t.cpu.sp, 0xFFE0);
    CHECK_EQ(t.cpu.f, FC);

    t.cpu.sp = 0x1000;
    t.load({0xE8, 0x01});
    CHECK_EQ(t.step(), 16);
    CHECK_EQ(t.cpu.sp, 0x1001);
    CHECK_EQ(t.cpu.f, 0x00);

    // LD SP, HL
    t.cpu.set_hl(0xC123);
    t.load({0xF9});
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.sp, 0xC123);
}

// ---------------------------------------------------------------------------
// 8-bit ALU and flags
// ---------------------------------------------------------------------------

GB_TEST(cpu_add_flags) {
    CpuFixture t;
    // 0x0F + 0x01 = 0x10: half carry only
    t.cpu.a = 0x0F;
    t.cpu.b = 0x01;
    t.load({0x80});  // ADD A, B
    CHECK_EQ(t.step(), 4);
    CHECK_EQ(t.cpu.a, 0x10);
    CHECK_EQ(t.cpu.f, FH);

    // 0xFF + 0x01 = 0x00: Z, H, C
    t.cpu.a = 0xFF;
    t.cpu.b = 0x01;
    t.load({0x80});
    t.step();
    CHECK_EQ(t.cpu.a, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FH | FC);

    // 0x80 + 0x80 = 0x00: Z, C, no H
    t.cpu.a = 0x80;
    t.cpu.b = 0x80;
    t.load({0x80});
    t.step();
    CHECK_EQ(t.cpu.a, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FC);

    // 0x12 + 0x34 = 0x46: no flags
    t.cpu.a = 0x12;
    t.cpu.b = 0x34;
    t.load({0x80});
    t.step();
    CHECK_EQ(t.cpu.a, 0x46);
    CHECK_EQ(t.cpu.f, 0x00);

    // ADC with carry in
    t.cpu.a = 0x00;
    t.cpu.b = 0x00;
    t.cpu.f = FC;
    t.load({0x88});  // ADC A, B
    t.step();
    CHECK_EQ(t.cpu.a, 0x01);
    CHECK_EQ(t.cpu.f, 0x00);

    t.cpu.a = 0x0F;
    t.cpu.b = 0x00;
    t.cpu.f = FC;
    t.load({0x88});
    t.step();
    CHECK_EQ(t.cpu.a, 0x10);
    CHECK_EQ(t.cpu.f, FH);

    t.cpu.a = 0xFF;
    t.cpu.b = 0xFF;
    t.cpu.f = FC;
    t.load({0x88});
    t.step();
    CHECK_EQ(t.cpu.a, 0xFF);
    CHECK_EQ(t.cpu.f, FH | FC);

    // ADD A, (HL) and ADD A, d8
    t.cpu.a = 0x01;
    t.cpu.set_hl(0xC000);
    t.bus.mem[0xC000] = 0x0F;
    t.load({0x86});  // ADD A, (HL)
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.a, 0x10);
    CHECK_EQ(t.cpu.f, FH);

    t.cpu.a = 0x01;
    t.load({0xC6, 0xFF});  // ADD A, 0xFF
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.a, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FH | FC);
}

GB_TEST(cpu_sub_flags) {
    CpuFixture t;
    // 0x10 - 0x01 = 0x0F: N, H
    t.cpu.a = 0x10;
    t.cpu.b = 0x01;
    t.load({0x90});  // SUB B
    CHECK_EQ(t.step(), 4);
    CHECK_EQ(t.cpu.a, 0x0F);
    CHECK_EQ(t.cpu.f, FN | FH);

    // 0x00 - 0x01 = 0xFF: N, H, C
    t.cpu.a = 0x00;
    t.cpu.b = 0x01;
    t.load({0x90});
    t.step();
    CHECK_EQ(t.cpu.a, 0xFF);
    CHECK_EQ(t.cpu.f, FN | FH | FC);

    // 0x10 - 0x10 = 0x00: Z, N
    t.cpu.a = 0x10;
    t.cpu.b = 0x10;
    t.load({0x90});
    t.step();
    CHECK_EQ(t.cpu.a, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FN);

    // SBC with carry in
    t.cpu.a = 0x00;
    t.cpu.b = 0x00;
    t.cpu.f = FC;
    t.load({0x98});  // SBC A, B
    t.step();
    CHECK_EQ(t.cpu.a, 0xFF);
    CHECK_EQ(t.cpu.f, FN | FH | FC);

    t.cpu.a = 0x10;
    t.cpu.b = 0x05;
    t.cpu.f = FC;
    t.load({0x98});
    t.step();
    CHECK_EQ(t.cpu.a, 0x0A);
    CHECK_EQ(t.cpu.f, FN | FH);

    t.cpu.a = 0x05;
    t.cpu.b = 0x03;
    t.cpu.f = FC;
    t.load({0x98});
    t.step();
    CHECK_EQ(t.cpu.a, 0x01);
    CHECK_EQ(t.cpu.f, FN);  // result is non-zero and not half-borrowed, no carry

    // CP compares without storing
    t.cpu.a = 0x10;
    t.cpu.b = 0x10;
    t.load({0xB8});  // CP B
    t.step();
    CHECK_EQ(t.cpu.a, 0x10);
    CHECK_EQ(t.cpu.f, FZ | FN);

    t.cpu.a = 0x10;
    t.cpu.b = 0x20;
    t.load({0xB8});
    t.step();
    CHECK_EQ(t.cpu.a, 0x10);
    CHECK_EQ(t.cpu.f, FN | FC);

    t.cpu.a = 0x20;
    t.cpu.b = 0x10;
    t.load({0xFE, 0x10});  // CP 0x10
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.f, FN);  // 0x20 - 0x10 = 0x10: N only
}

GB_TEST(cpu_logic_flags) {
    CpuFixture t;
    t.cpu.a = 0xF0;
    t.cpu.b = 0x3C;
    t.load({0xA0});  // AND B
    t.step();
    CHECK_EQ(t.cpu.a, 0x30);
    CHECK_EQ(t.cpu.f, FH);  // AND always sets H

    t.cpu.a = 0x0F;
    t.cpu.b = 0xF0;
    t.load({0xA8});  // XOR B
    t.step();
    CHECK_EQ(t.cpu.a, 0xFF);
    CHECK_EQ(t.cpu.f, 0x00);

    t.cpu.a = 0xAA;
    t.cpu.b = 0xAA;
    t.load({0xE6, 0xFF});  // AND 0xFF (keeps 0xAA), then XOR test below
    t.step();
    CHECK_EQ(t.cpu.a, 0xAA);

    t.cpu.a = 0xAA;
    t.load({0xEE, 0xAA});  // XOR 0xAA
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.a, 0x00);
    CHECK_EQ(t.cpu.f, FZ);

    t.cpu.a = 0x0F;
    t.load({0xB1});  // OR C
    t.cpu.c = 0xF0;
    t.cpu.f = FZ | FN | FH | FC;
    t.step();
    CHECK_EQ(t.cpu.a, 0xFF);
    CHECK_EQ(t.cpu.f, 0x00);

    t.load({0xF6, 0x00});  // OR 0: F = Z
    t.cpu.a = 0x00;
    t.step();
    CHECK_EQ(t.cpu.f, FZ);
}

GB_TEST(cpu_inc_dec) {
    CpuFixture t;
    // INC preserves carry
    t.cpu.a = 0x0F;
    t.cpu.f = FC;
    t.load({0x3C});  // INC A
    CHECK_EQ(t.step(), 4);
    CHECK_EQ(t.cpu.a, 0x10);
    CHECK_EQ(t.cpu.f, FH | FC);

    t.cpu.a = 0xFF;
    t.cpu.f = FC;
    t.load({0x3C});
    t.step();
    CHECK_EQ(t.cpu.a, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FH | FC);

    t.cpu.a = 0x12;
    t.cpu.f = FZ;
    t.load({0x3C});
    t.step();
    CHECK_EQ(t.cpu.a, 0x13);
    CHECK_EQ(t.cpu.f, 0x00);

    // DEC preserves carry
    t.cpu.a = 0x10;
    t.cpu.f = FC;
    t.load({0x3D});  // DEC A
    t.step();
    CHECK_EQ(t.cpu.a, 0x0F);
    CHECK_EQ(t.cpu.f, FN | FH | FC);

    t.cpu.a = 0x01;
    t.cpu.f = 0;
    t.load({0x3D});
    t.step();
    CHECK_EQ(t.cpu.a, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FN);

    // INC (HL) / DEC (HL): 12 cycles each
    t.cpu.set_hl(0xC000);
    t.bus.mem[0xC000] = 0x0F;
    t.load({0x34});  // INC (HL)
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.bus.mem[0xC000], 0x10);

    t.cpu.f = FC;
    t.load({0x35});  // DEC (HL)
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.bus.mem[0xC000], 0x0F);
    CHECK_EQ(t.cpu.f, FN | FH | FC);

    // INC B / DEC C registers
    t.cpu.b = 0xFF;
    t.cpu.c = 0x01;
    t.load({0x04, 0x0D});  // INC B; DEC C
    t.step();
    CHECK_EQ(t.cpu.b, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FH | FC);  // carry from before is preserved
    t.step();
    CHECK_EQ(t.cpu.c, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FN | FC);  // 0x01 -> 0x00: no half-borrow, carry kept
}

// ---------------------------------------------------------------------------
// 16-bit arithmetic
// ---------------------------------------------------------------------------

GB_TEST(cpu_add_hl) {
    CpuFixture t;
    t.cpu.set_hl(0x0FFF);
    t.cpu.set_bc(0x0001);
    t.cpu.f = FZ | FC;
    t.load({0x09});  // ADD HL, BC
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.hl(), 0x1000);
    CHECK_EQ(t.cpu.f, FZ | FH);  // Z preserved, N=0, H=1, C=0

    t.cpu.set_hl(0xFFFF);
    t.cpu.sp = 0x0001;
    t.load({0x39});  // ADD HL, SP
    t.step();
    CHECK_EQ(t.cpu.hl(), 0x0000);
    CHECK_EQ(t.cpu.f, FZ | FH | FC);

    t.cpu.set_hl(0x1234);
    t.cpu.set_de(0x1111);
    t.cpu.f = 0;
    t.load({0x19});  // ADD HL, DE
    t.step();
    CHECK_EQ(t.cpu.hl(), 0x2345);
    CHECK_EQ(t.cpu.f, 0x00);
}

GB_TEST(cpu_16bit_inc_dec_pairs) {
    CpuFixture t;
    t.cpu.set_bc(0xFFFF);
    t.cpu.set_de(0x0000);
    t.cpu.set_hl(0x7FFF);
    t.cpu.sp = 0xFFFF;
    t.cpu.f = FZ | FN | FH | FC;

    t.load({0x03});  // INC BC
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.bc(), 0x0000);
    CHECK_EQ(t.cpu.f, FZ | FN | FH | FC);  // no flags affected

    t.load({0x1B});  // DEC DE
    t.step();
    CHECK_EQ(t.cpu.de(), 0xFFFF);
    CHECK_EQ(t.cpu.f, FZ | FN | FH | FC);

    t.load({0x23, 0x2B, 0x33, 0x3B});  // INC HL, DEC HL, INC SP, DEC SP
    t.step();
    CHECK_EQ(t.cpu.hl(), 0x8000);
    t.step();
    CHECK_EQ(t.cpu.hl(), 0x7FFF);
    t.step();
    CHECK_EQ(t.cpu.sp, 0x0000);
    t.step();
    CHECK_EQ(t.cpu.sp, 0xFFFF);
}

// ---------------------------------------------------------------------------
// DAA
// ---------------------------------------------------------------------------

GB_TEST(cpu_daa_after_add_sub) {
    CpuFixture t;
    // 0x15 + 0x27 = 0x3C -> DAA = 0x42
    t.cpu.a = 0x15;
    t.cpu.b = 0x27;
    t.load({0x80, 0x27});  // ADD A, B; DAA
    t.step();
    CHECK_EQ(t.cpu.a, 0x3C);
    CHECK_EQ(t.step(), 4);
    CHECK_EQ(t.cpu.a, 0x42);
    CHECK_EQ(t.cpu.f, 0x00);

    // 0x99 + 0x01 = 0x9A -> DAA = 0x00, Z + C
    t.cpu.a = 0x99;
    t.cpu.b = 0x01;
    t.load({0x80, 0x27});
    t.step();
    CHECK_EQ(t.cpu.a, 0x9A);
    t.step();
    CHECK_EQ(t.cpu.a, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FC);

    // 0x42 + 0x38 = 0x7A -> DAA = 0x80
    t.cpu.a = 0x42;
    t.cpu.b = 0x38;
    t.load({0x80, 0x27});
    t.step();
    t.step();
    CHECK_EQ(t.cpu.a, 0x80);
    CHECK_EQ(t.cpu.f, 0x00);

    // 0x42 - 0x15 = 0x2D -> DAA = 0x27, N kept
    t.cpu.a = 0x42;
    t.cpu.b = 0x15;
    t.load({0x90, 0x27});  // SUB B; DAA
    t.step();
    CHECK_EQ(t.cpu.a, 0x2D);
    t.step();
    CHECK_EQ(t.cpu.a, 0x27);
    CHECK_EQ(t.cpu.f, FN);

    // 0x10 - 0x20 = 0xF0 (N, C) -> DAA = 0x90 (N, C)
    t.cpu.a = 0x10;
    t.cpu.b = 0x20;
    t.load({0x90, 0x27});
    t.step();
    CHECK_EQ(t.cpu.a, 0xF0);
    t.step();
    CHECK_EQ(t.cpu.a, 0x90);
    CHECK_EQ(t.cpu.f, FN | FC);
}

GB_TEST(cpu_daa_direct_states) {
    CpuFixture t;
    // A=0x9A, N=0,H=0,C=0 -> 0x00, Z|C
    t.cpu.a = 0x9A;
    t.cpu.f = 0;
    t.load({0x27});
    CHECK_EQ(t.step(), 4);
    CHECK_EQ(t.cpu.a, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FC);

    // A=0xFA -> 0x60, C (must not wrap in 8 bits)
    t.cpu.a = 0xFA;
    t.cpu.f = 0;
    t.load({0x27});
    t.step();
    CHECK_EQ(t.cpu.a, 0x60);
    CHECK_EQ(t.cpu.f, FC);

    // A=0x00 with C=1, N=0 -> 0x60, C kept
    t.cpu.a = 0x00;
    t.cpu.f = FC;
    t.load({0x27});
    t.step();
    CHECK_EQ(t.cpu.a, 0x60);
    CHECK_EQ(t.cpu.f, FC);

    // A=0x00 with N=1,H=1 -> 0xFA, N kept, C=0
    t.cpu.a = 0x00;
    t.cpu.f = FN | FH;
    t.load({0x27});
    t.step();
    CHECK_EQ(t.cpu.a, 0xFA);
    CHECK_EQ(t.cpu.f, FN);

    // A=0x70 with N=1,C=1 -> 0x10, N|C
    t.cpu.a = 0x70;
    t.cpu.f = FN | FC;
    t.load({0x27});
    t.step();
    CHECK_EQ(t.cpu.a, 0x10);
    CHECK_EQ(t.cpu.f, FN | FC);

    // A=0x90 with N=1,H=1,C=1 -> (0x90-6-0x60)=0x2A, N|C
    t.cpu.a = 0x90;
    t.cpu.f = FN | FH | FC;
    t.load({0x27});
    t.step();
    CHECK_EQ(t.cpu.a, 0x2A);
    CHECK_EQ(t.cpu.f, FN | FC);

    // A=0x55 with H=1, N=0 -> 0x5B, C=0
    t.cpu.a = 0x55;
    t.cpu.f = FH;
    t.load({0x27});
    t.step();
    CHECK_EQ(t.cpu.a, 0x5B);
    CHECK_EQ(t.cpu.f, 0x00);
}

// ---------------------------------------------------------------------------
// Accumulator rotates and misc flag ops
// ---------------------------------------------------------------------------

GB_TEST(cpu_accumulator_rotates) {
    CpuFixture t;
    t.cpu.a = 0x85;
    t.load({0x07});  // RLCA
    CHECK_EQ(t.step(), 4);
    CHECK_EQ(t.cpu.a, 0x0B);
    CHECK_EQ(t.cpu.f, FC);  // Z is always 0

    t.cpu.a = 0x00;
    t.cpu.f = FZ | FN | FH;
    t.load({0x07});
    t.step();
    CHECK_EQ(t.cpu.a, 0x00);
    CHECK_EQ(t.cpu.f, 0x00);

    t.cpu.a = 0x01;
    t.load({0x0F});  // RRCA
    t.step();
    CHECK_EQ(t.cpu.a, 0x80);
    CHECK_EQ(t.cpu.f, FC);

    t.cpu.a = 0x81;
    t.load({0x0F});
    t.step();
    CHECK_EQ(t.cpu.a, 0xC0);
    CHECK_EQ(t.cpu.f, FC);

    t.cpu.a = 0x80;
    t.cpu.f = 0;
    t.load({0x17});  // RLA
    t.step();
    CHECK_EQ(t.cpu.a, 0x00);
    CHECK_EQ(t.cpu.f, FC);

    t.cpu.a = 0x00;
    t.cpu.f = FC;
    t.load({0x17});
    t.step();
    CHECK_EQ(t.cpu.a, 0x01);
    CHECK_EQ(t.cpu.f, 0x00);

    t.cpu.a = 0x80;
    t.cpu.f = FC;
    t.load({0x17});
    t.step();
    CHECK_EQ(t.cpu.a, 0x01);
    CHECK_EQ(t.cpu.f, FC);

    t.cpu.a = 0x01;
    t.cpu.f = 0;
    t.load({0x1F});  // RRA
    t.step();
    CHECK_EQ(t.cpu.a, 0x00);
    CHECK_EQ(t.cpu.f, FC);

    t.cpu.a = 0x00;
    t.cpu.f = FC;
    t.load({0x1F});
    t.step();
    CHECK_EQ(t.cpu.a, 0x80);
    CHECK_EQ(t.cpu.f, 0x00);
}

GB_TEST(cpu_misc_flags) {
    CpuFixture t;
    // CPL
    t.cpu.a = 0x55;
    t.cpu.f = FZ | FC;
    t.load({0x2F});
    CHECK_EQ(t.step(), 4);
    CHECK_EQ(t.cpu.a, 0xAA);
    CHECK_EQ(t.cpu.f, FZ | FN | FH | FC);

    // SCF
    t.cpu.f = FZ | FN | FH;
    t.load({0x37});
    t.step();
    CHECK_EQ(t.cpu.f, FZ | FC);

    // CCF
    t.cpu.f = FZ | FN | FH | FC;
    t.load({0x3F});
    t.step();
    CHECK_EQ(t.cpu.f, FZ);

    t.cpu.f = FZ | FN | FH;
    t.load({0x3F});
    t.step();
    CHECK_EQ(t.cpu.f, FZ | FC);
}

// ---------------------------------------------------------------------------
// CB-prefixed instructions
// ---------------------------------------------------------------------------

GB_TEST(cpu_cb_rotates_and_shifts) {
    CpuFixture t;
    t.cpu.b = 0x80;
    t.load({0xCB, 0x00});  // RLC B
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.b, 0x01);
    CHECK_EQ(t.cpu.f, FC);

    t.cpu.b = 0x00;
    t.load({0xCB, 0x00});
    t.step();
    CHECK_EQ(t.cpu.b, 0x00);
    CHECK_EQ(t.cpu.f, FZ);

    t.cpu.b = 0x01;
    t.load({0xCB, 0x08});  // RRC B
    t.step();
    CHECK_EQ(t.cpu.b, 0x80);
    CHECK_EQ(t.cpu.f, FC);

    t.cpu.b = 0x80;
    t.cpu.f = FC;
    t.load({0xCB, 0x10});  // RL B
    t.step();
    CHECK_EQ(t.cpu.b, 0x01);
    CHECK_EQ(t.cpu.f, FC);

    t.cpu.b = 0x80;
    t.cpu.f = 0;
    t.load({0xCB, 0x10});
    t.step();
    CHECK_EQ(t.cpu.b, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FC);

    t.cpu.b = 0x01;
    t.cpu.f = FC;
    t.load({0xCB, 0x18});  // RR B
    t.step();
    CHECK_EQ(t.cpu.b, 0x80);
    CHECK_EQ(t.cpu.f, FC);

    t.cpu.b = 0x01;
    t.cpu.f = 0;
    t.load({0xCB, 0x18});
    t.step();
    CHECK_EQ(t.cpu.b, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FC);

    t.cpu.b = 0x80;
    t.load({0xCB, 0x20});  // SLA B
    t.step();
    CHECK_EQ(t.cpu.b, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FC);

    t.cpu.b = 0x41;
    t.load({0xCB, 0x20});
    t.step();
    CHECK_EQ(t.cpu.b, 0x82);
    CHECK_EQ(t.cpu.f, 0x00);

    t.cpu.b = 0x81;
    t.load({0xCB, 0x28});  // SRA B
    t.step();
    CHECK_EQ(t.cpu.b, 0xC0);
    CHECK_EQ(t.cpu.f, FC);

    t.cpu.b = 0x01;
    t.load({0xCB, 0x28});
    t.step();
    CHECK_EQ(t.cpu.b, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FC);

    t.cpu.b = 0xAB;
    t.load({0xCB, 0x30});  // SWAP B
    t.step();
    CHECK_EQ(t.cpu.b, 0xBA);
    CHECK_EQ(t.cpu.f, 0x00);

    t.cpu.b = 0x00;
    t.load({0xCB, 0x30});
    t.step();
    CHECK_EQ(t.cpu.f, FZ);

    t.cpu.b = 0x81;
    t.load({0xCB, 0x38});  // SRL B
    t.step();
    CHECK_EQ(t.cpu.b, 0x40);
    CHECK_EQ(t.cpu.f, FC);

    t.cpu.b = 0x01;
    t.load({0xCB, 0x38});
    t.step();
    CHECK_EQ(t.cpu.b, 0x00);
    CHECK_EQ(t.cpu.f, FZ | FC);

    // CB rotate on (HL): 16 cycles
    t.cpu.set_hl(0xC000);
    t.bus.mem[0xC000] = 0x80;
    t.load({0xCB, 0x06});  // RLC (HL)
    CHECK_EQ(t.step(), 16);
    CHECK_EQ(t.bus.mem[0xC000], 0x01);
    CHECK_EQ(t.cpu.f, FC);
}

GB_TEST(cpu_cb_bit_set_res) {
    CpuFixture t;
    t.cpu.a = 0x80;
    t.cpu.f = FC;
    t.load({0xCB, 0x7F});  // BIT 7, A
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.f, FH | FC);  // Z=0, N=0, H=1, C unchanged

    t.cpu.a = 0x7F;
    t.cpu.f = FC;
    t.load({0xCB, 0x7F});
    t.step();
    CHECK_EQ(t.cpu.f, FZ | FH | FC);

    t.load({0xCB, 0xD8});  // SET 3, B
    t.cpu.b = 0x00;
    t.cpu.f = FZ;
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.b, 0x08);
    CHECK_EQ(t.cpu.f, FZ);  // flags untouched

    t.load({0xCB, 0x80});  // RES 0, B
    t.cpu.b = 0xFF;
    t.step();
    CHECK_EQ(t.cpu.b, 0xFE);

    t.cpu.set_hl(0xC000);
    t.bus.mem[0xC000] = 0x00;
    t.load({0xCB, 0xCE});  // SET 1, (HL)
    CHECK_EQ(t.step(), 16);
    CHECK_EQ(t.bus.mem[0xC000], 0x02);

    t.load({0xCB, 0x86});  // RES 0, (HL)
    t.step();
    CHECK_EQ(t.bus.mem[0xC000], 0x02);

    t.cpu.f = 0;
    t.load({0xCB, 0x46});  // BIT 0, (HL) with 0x02 -> bit clear -> Z
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.f, FZ | FH);

    t.bus.mem[0xC000] = 0x03;
    t.load({0xCB, 0x46});  // BIT 0, (HL) -> not zero
    t.step();
    CHECK_EQ(t.cpu.f, FH);
}

// ---------------------------------------------------------------------------
// Jumps, calls, stack
// ---------------------------------------------------------------------------

GB_TEST(cpu_jr_and_jp) {
    CpuFixture t;
    // JR +2: 0x100 -> 0x104
    t.load({0x18, 0x02});
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.pc, 0x0104);

    // JR -2: jumps to itself
    t.load({0x18, 0xFE});
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.pc, 0x0100);

    // JR NZ not taken (Z set)
    t.cpu.f = FZ;
    t.load({0x20, 0x05});
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.pc, 0x0102);

    // JR NZ taken
    t.cpu.f = 0;
    t.load({0x20, 0x05});
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.pc, 0x0107);

    // JR Z taken / not
    t.cpu.f = FZ;
    t.load({0x28, 0x02});
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.pc, 0x0104);
    t.cpu.f = 0;
    t.load({0x28, 0x02});
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.pc, 0x0102);

    // JR C / JR NC
    t.cpu.f = FC;
    t.load({0x38, 0x04});
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.pc, 0x0106);
    t.cpu.f = 0;
    t.load({0x30, 0x04});
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.pc, 0x0106);

    // JP a16
    t.load({0xC3, 0x00, 0x02});
    CHECK_EQ(t.step(), 16);
    CHECK_EQ(t.cpu.pc, 0x0200);

    // JP NZ not taken: 12 cycles
    t.cpu.f = FZ;
    t.load({0xC2, 0x00, 0x02});
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.pc, 0x0103);

    // JP Z taken: 16 cycles
    t.load({0xCA, 0x34, 0x12});
    CHECK_EQ(t.step(), 16);
    CHECK_EQ(t.cpu.pc, 0x1234);

    // JP NC not taken (C set), JP C taken
    t.cpu.f = FC;
    t.load({0xD2, 0x00, 0x02});
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.pc, 0x0103);
    t.load({0xDA, 0x78, 0x56});
    CHECK_EQ(t.step(), 16);
    CHECK_EQ(t.cpu.pc, 0x5678);

    // JP HL
    t.cpu.set_hl(0xC456);
    t.load({0xE9});
    CHECK_EQ(t.step(), 4);
    CHECK_EQ(t.cpu.pc, 0xC456);
}

GB_TEST(cpu_calls_returns_rst) {
    CpuFixture t;
    // CALL a16: 24 cycles, pushes return address
    t.cpu.sp = 0xD000;
    t.load({0xCD, 0x34, 0x12});
    CHECK_EQ(t.step(), 24);
    CHECK_EQ(t.cpu.pc, 0x1234);
    CHECK_EQ(t.cpu.sp, 0xCFFE);
    CHECK_EQ(t.bus.mem[0xCFFE], 0x03);
    CHECK_EQ(t.bus.mem[0xCFFF], 0x01);

    // CALL NZ not taken (Z set): 12 cycles
    t.cpu.f = FZ;
    t.cpu.sp = 0xD000;
    t.load({0xC4, 0x56, 0x78});
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.pc, 0x0103);
    CHECK_EQ(t.cpu.sp, 0xD000);

    // CALL Z taken
    t.cpu.sp = 0xD000;
    t.load({0xCC, 0x56, 0x78});
    CHECK_EQ(t.step(), 24);
    CHECK_EQ(t.cpu.pc, 0x7856);

    // RET: 16 cycles
    t.cpu.sp = 0xD000;
    t.bus.mem[0xD000] = 0x34;
    t.bus.mem[0xD001] = 0x12;
    t.load({0xC9});
    CHECK_EQ(t.step(), 16);
    CHECK_EQ(t.cpu.pc, 0x1234);
    CHECK_EQ(t.cpu.sp, 0xD002);

    // RET cc not taken: 8 cycles
    t.cpu.f = FZ;
    t.cpu.sp = 0xD000;
    t.load({0xC0});  // RET NZ
    CHECK_EQ(t.step(), 8);
    CHECK_EQ(t.cpu.pc, 0x0101);
    CHECK_EQ(t.cpu.sp, 0xD000);

    // RET cc taken: 20 cycles
    t.load({0xC8});  // RET Z
    CHECK_EQ(t.step(), 20);
    CHECK_EQ(t.cpu.pc, 0x1234);
    CHECK_EQ(t.cpu.sp, 0xD002);

    // RST 0x28: 16 cycles
    t.cpu.sp = 0xD000;
    t.load({0xEF});
    CHECK_EQ(t.step(), 16);
    CHECK_EQ(t.cpu.pc, 0x0028);
    CHECK_EQ(t.cpu.sp, 0xCFFE);
    CHECK_EQ(t.bus.mem[0xCFFE], 0x01);
    CHECK_EQ(t.bus.mem[0xCFFF], 0x01);
    
    // RETI sets IME immediately
    t.cpu.ime = false;
    t.cpu.sp = 0xD000;
    t.bus.mem[0xD000] = 0x00;
    t.bus.mem[0xD001] = 0x02;
    t.load({0xD9});
    CHECK_EQ(t.step(), 16);
    CHECK_EQ(t.cpu.pc, 0x0200);
    CHECK(t.cpu.ime);
}

GB_TEST(cpu_push_pop) {
    CpuFixture t;
    t.cpu.set_bc(0x1234);
    t.cpu.sp = 0xD000;
    t.load({0xC5});  // PUSH BC
    CHECK_EQ(t.step(), 16);
    CHECK_EQ(t.cpu.sp, 0xCFFE);
    CHECK_EQ(t.bus.mem[0xCFFE], 0x34);
    CHECK_EQ(t.bus.mem[0xCFFF], 0x12);

    t.load({0xD1});  // POP DE
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.de(), 0x1234);
    CHECK_EQ(t.cpu.sp, 0xD000);

    // PUSH AF / POP BC masks the lower nibble of F
    t.cpu.a = 0xAB;
    t.cpu.f = 0x3F;
    t.load({0xF5, 0xC1});  // PUSH AF; POP BC
    CHECK_EQ(t.step(), 16);
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.b, 0xAB);
    CHECK_EQ(t.cpu.c, 0x30);

    // POP AF masks the lower nibble
    t.cpu.sp = 0xD000;
    t.bus.mem[0xD000] = 0xFF;
    t.bus.mem[0xD001] = 0x12;
    t.load({0xF1});  // POP AF
    CHECK_EQ(t.step(), 12);
    CHECK_EQ(t.cpu.a, 0x12);
    CHECK_EQ(t.cpu.f, 0xF0);
}

// ---------------------------------------------------------------------------
// Interrupts, EI/DI, HALT
// ---------------------------------------------------------------------------

GB_TEST(cpu_interrupt_dispatch) {
    CpuFixture t;
    t.cpu.ime = true;
    t.cpu.pc = 0x0200;
    t.cpu.sp = 0xD000;
    t.bus.pending = 0x04;  // timer
    const int cycles = t.step();
    CHECK_EQ(cycles, 20);
    CHECK_EQ(t.cpu.pc, 0x0050);
    CHECK_EQ(t.cpu.sp, 0xCFFE);
    CHECK_EQ(t.bus.mem[0xCFFE], 0x00);
    CHECK_EQ(t.bus.mem[0xCFFF], 0x02);
    CHECK(!t.cpu.ime);
    CHECK_EQ(t.bus.acked, 0x04);
    CHECK_EQ(t.bus.pending, 0x00);

    // Priority: VBlank before timer
    t.cpu.ime = true;
    t.cpu.pc = 0x0300;
    t.cpu.sp = 0xD000;
    t.bus.pending = 0x05;
    t.bus.acked = 0;
    CHECK_EQ(t.step(), 20);
    CHECK_EQ(t.cpu.pc, 0x0040);
    CHECK_EQ(t.bus.acked, 0x01);
    CHECK_EQ(t.bus.pending, 0x04);

    // IME = 0: no dispatch, the next instruction runs
    t.cpu.ime = false;
    t.bus.pending = 0x01;
    t.load({0x00});
    CHECK_EQ(t.step(), 4);
    CHECK_EQ(t.cpu.pc, 0x0101);

    // All five vectors
    for (int bit = 0; bit < 5; ++bit) {
        t.cpu.ime = true;
        t.cpu.pc = 0x0200;
        t.cpu.sp = 0xD000;
        t.bus.pending = static_cast<uint8_t>(1u << bit);
        t.bus.acked = 0;
        t.step();
        CHECK_EQ(t.cpu.pc, 0x0040 + bit * 8);
        CHECK_EQ(t.bus.acked, 1u << bit);
    }
}

GB_TEST(cpu_ei_delay) {
    CpuFixture t;
    // EI ; NOP ; NOP with a pending interrupt: IME becomes active after the NOP,
    // and the interrupt is taken before the second NOP.
    t.cpu.ime = false;
    t.bus.pending = 0x01;
    t.cpu.sp = 0xD000;
    t.load({0xFB, 0x00, 0x00});
    CHECK_EQ(t.step(), 4);  // EI
    CHECK(!t.cpu.ime);
    CHECK(t.cpu.ei_pending);
    CHECK_EQ(t.cpu.pc, 0x0101);

    CHECK_EQ(t.step(), 4);  // NOP (interrupt not yet enabled at its start)
    CHECK(t.cpu.ime);
    CHECK_EQ(t.cpu.pc, 0x0102);

    CHECK_EQ(t.step(), 20);  // interrupt serviced
    CHECK_EQ(t.cpu.pc, 0x0040);
    CHECK_EQ(t.bus.mem[0xCFFE], 0x02);  // returns to 0x0102
    CHECK_EQ(t.bus.mem[0xCFFF], 0x01);
    CHECK(!t.cpu.ime);

    // EI ; DI: DI cancels the pending enable
    t.cpu.ime = false;
    t.cpu.ei_pending = false;
    t.bus.pending = 0x01;
    t.load({0xFB, 0xF3, 0x00});
    t.step();
    t.step();
    CHECK(!t.cpu.ime);
    CHECK(!t.cpu.ei_pending);
    CHECK_EQ(t.step(), 4);  // NOP runs, no interrupt
    CHECK_EQ(t.cpu.pc, 0x0103);

    // EI ; EI ; NOP: the second EI does not extend the delay; IME is enabled
    // right after the second EI (Mooneye ei_sequence), so the pending interrupt
    // is serviced instead of the following NOP.
    t.cpu.ime = false;
    t.cpu.ei_pending = false;
    t.bus.pending = 0x01;
    t.load({0xFB, 0xFB, 0x00, 0x00});
    t.step();  // EI
    t.step();  // EI
    CHECK(t.cpu.ime);
    CHECK_EQ(t.cpu.pc, 0x0102);
    CHECK_EQ(t.step(), 20);  // interrupt serviced
    CHECK_EQ(t.cpu.pc, 0x0040);
    CHECK_EQ(t.bus.mem[0xCFFE], 0x02);
    CHECK_EQ(t.bus.mem[0xCFFF], 0x01);
}

GB_TEST(cpu_halt_wake) {
    CpuFixture t;
    t.cpu.ime = true;
    t.bus.pending = 0;
    t.cpu.sp = 0xD000;
    t.load({0x76, 0x3C, 0x00});  // HALT; INC A; NOP
    t.cpu.a = 0x01;
    CHECK_EQ(t.step(), 4);
    CHECK(t.cpu.halted);
    CHECK_EQ(t.cpu.pc, 0x0101);

    // Still halted: only an internal cycle passes
    CHECK_EQ(t.step(), 4);
    CHECK(t.cpu.halted);
    CHECK_EQ(t.cpu.pc, 0x0101);

    // Interrupt wakes the CPU and is serviced directly
    t.bus.pending = 0x01;
    CHECK_EQ(t.step(), 20);
    CHECK(!t.cpu.halted);
    CHECK_EQ(t.cpu.pc, 0x0040);
    CHECK_EQ(t.bus.mem[0xCFFE], 0x01);  // return address = instruction after HALT
    CHECK_EQ(t.bus.mem[0xCFFF], 0x01);

    // HALT with IME=0 and no pending: wakes on a pending flag, continues at PC
    t.cpu.ime = false;
    t.bus.pending = 0;
    t.cpu.halted = false;
    t.load({0x76, 0x3C});  // HALT; INC A
    t.cpu.a = 0x01;
    t.step();
    CHECK(t.cpu.halted);
    t.bus.pending = 0x02;
    CHECK_EQ(t.step(), 4);  // wake and execute INC A in one step (no extra M)
    CHECK(!t.cpu.halted);
    CHECK_EQ(t.cpu.a, 0x02);
    CHECK_EQ(t.cpu.pc, 0x0102);
    CHECK_EQ(t.step(), 4);  // next NOP executes once
    CHECK_EQ(t.cpu.a, 0x02);
    CHECK_EQ(t.cpu.pc, 0x0103);
}

GB_TEST(cpu_halt_bug) {
    CpuFixture t;
    // IME=0 with a pending interrupt: HALT does not sleep, the next byte is
    // fetched twice.
    t.cpu.ime = false;
    t.bus.pending = 0x01;
    t.load({0x76, 0x3C, 0x00});  // HALT; INC A; NOP
    t.cpu.a = 0x01;
    CHECK_EQ(t.step(), 4);  // HALT
    CHECK(!t.cpu.halted);
    CHECK(t.cpu.halt_bug);
    CHECK_EQ(t.cpu.pc, 0x0101);

    CHECK_EQ(t.step(), 4);  // INC A, PC not incremented
    CHECK_EQ(t.cpu.a, 0x02);
    CHECK_EQ(t.cpu.pc, 0x0101);
    CHECK(!t.cpu.halt_bug);

    CHECK_EQ(t.step(), 4);  // INC A again, now PC advances
    CHECK_EQ(t.cpu.a, 0x03);
    CHECK_EQ(t.cpu.pc, 0x0102);

    CHECK_EQ(t.step(), 4);  // NOP
    CHECK_EQ(t.cpu.pc, 0x0103);
}

GB_TEST(cpu_undefined_opcode_locks) {
    CpuFixture t;
    t.load({0xD3, 0x00});
    CHECK_EQ(t.step(), 4);
    CHECK(t.cpu.locked);
    CHECK_EQ(t.cpu.pc, 0x0101);
    const int ticks_before = t.bus.ticks;
    CHECK_EQ(t.step(), 4);
    CHECK_EQ(t.bus.ticks, ticks_before + 1);
    CHECK_EQ(t.cpu.pc, 0x0101);  // stays locked on the same spot
}

// ---------------------------------------------------------------------------
// Cycle counts
// ---------------------------------------------------------------------------

GB_TEST(cpu_cycle_counts) {
    CpuFixture t;
    struct Case {
        std::initializer_list<uint8_t> code;
        int cycles;
    };
    const Case cases[] = {
        {{0x00}, 4},                 // NOP
        {{0x06, 0x00}, 8},           // LD B, d8
        {{0x01, 0x00, 0x00}, 12},    // LD BC, d16
        {{0x77}, 8},                 // LD (HL), A
        {{0x7E}, 8},                 // LD A, (HL)
        {{0x34}, 12},                // INC (HL)
        {{0x36, 0x00}, 12},          // LD (HL), d8
        {{0x09}, 8},                 // ADD HL, BC
        {{0x03}, 8},                 // INC BC
        {{0x80}, 4},                 // ADD A, B
        {{0x86}, 8},                 // ADD A, (HL)
        {{0xC6, 0x00}, 8},           // ADD A, d8
        {{0xE0, 0x00}, 12},          // LDH (a8), A
        {{0xF0, 0x00}, 12},          // LDH A, (a8)
        {{0xEA, 0x00, 0xC0}, 16},    // LD (a16), A
        {{0xFA, 0x00, 0xC0}, 16},    // LD A, (a16)
        {{0xC3, 0x00, 0x02}, 16},    // JP a16
        {{0xC2, 0x00, 0x02}, 12},    // JP NZ, a16 (not taken)
        {{0x18, 0x00}, 12},          // JR e8
        {{0x20, 0x00}, 8},           // JR NZ (not taken)
        {{0xC5}, 16},                // PUSH BC
        {{0xD1}, 12},                // POP DE
        {{0xC9}, 16},                // RET
        {{0xC0}, 8},                 // RET NZ (not taken)
        {{0xEF}, 16},                // RST 28h
        {{0xCB, 0x00}, 8},           // RLC B
        {{0xCB, 0x06}, 16},          // RLC (HL)
        {{0xCB, 0x46}, 12},          // BIT 0, (HL)
        {{0xF3}, 4},                 // DI
        {{0xFB}, 4},                 // EI
        {{0xE9}, 4},                 // JP HL
        {{0xF9}, 8},                 // LD SP, HL
        {{0xE8, 0x00}, 16},          // ADD SP, e8
        {{0xF8, 0x00}, 12},          // LD HL, SP+e8
    };
    for (const auto& c : cases) {
        t.cpu.reset(false);
        t.cpu.sp = 0xD000;
        t.cpu.set_hl(0xC000);
        t.cpu.f = FZ;  // make conditional jumps/returns "not taken"
        t.bus.pending = 0;
        t.load(c.code);
        const int cycles = t.step();
        CHECK_EQ(cycles, c.cycles);
    }
}
