#pragma once

#include <cstdint>

namespace polycore::gb {

// Symbolic SM83 bus cycle table (round 37).
//
// Every one of the 512 base opcodes and every 0xCB-prefixed opcode has an
// explicit entry: the real number of M-cycles (4 T-cycles each) and the
// symbolic address/kind of the bus access in every M-cycle. The C++ test
// tests/test_round37.cpp executes every opcode with a tracing bus and checks
// the recorded read/write/internal sequence against this table.
//
// BusAddr values are resolved against the state at instruction start:
//   Pc        opcode fetch at PC (M1)
//   Pc1/Pc2   first/second operand byte at PC+1 / PC+2
//   CbOpcode  second opcode byte of a 0xCB-prefixed instruction at PC+1
//   Bc, De, Hl, HlInc, HlDec   register address (HlInc/HlDec use the old HL
//             and then post-increment / post-decrement HL during the cycle)
//   HighC     0xFF00 + C
//   HighImm   0xFF00 + byte at PC+1
//   Imm16     little-endian 16-bit immediate at PC+1/PC+2
//   Imm16Plus1 Imm16 + 1
//   Sp, SpPlus1  stack pop low byte at SP, high byte at SP+1
//   SpMinus1  push high byte at SP-1
//   SpMinus2  push low byte at SP-2
//
// Conditional instructions store the not-taken path in cycles/ops and the
// taken path in taken_cycles/taken_ops. 0x10 STOP stores the normal 2-byte
// path in cycles/ops and the IE&IF-pending 1-byte path in taken_*. The 0xCB
// entry is a marker: its real cycles and bus order depend on the second byte
// and are listed in kCbOpcodeCycles[256] (each entry includes both fetches).
// The 11 undefined opcodes have illegal=true: they fetch once and then lock
// the CPU in an internal M-cycle loop (no further bus accesses).

enum class BusOp : uint8_t { Internal, Read, Write };

enum class BusAddr : uint8_t {
    None,
    Pc,
    Pc1,
    Pc2,
    CbOpcode,
    Bc,
    De,
    Hl,
    HlInc,
    HlDec,
    HighC,
    HighImm,
    Imm16,
    Imm16Plus1,
    Sp,
    SpPlus1,
    SpMinus1,
    SpMinus2,
};

struct BusCycle {
    BusOp op;
    BusAddr addr;
};

struct OpcodeCycles {
    uint8_t cycles;        // M-cycles (not taken / only path)
    uint8_t taken_cycles;  // M-cycles when taken (0 = same as cycles)
    bool cb_prefix;        // 0xCB prefix marker, see kCbOpcodeCycles
    bool illegal;          // undefined opcode, CPU locks after the fetch
    uint8_t op_count;
    BusCycle ops[6];
    uint8_t taken_count;   // 0 = use ops; otherwise taken_ops
    BusCycle taken_ops[6];
};

constexpr BusCycle kInternalCycle{BusOp::Internal, BusAddr::None};

// Interrupt dispatch (5 M-cycles): M1 reads the opcode at PC without
// incrementing PC (DI check / dummy fetch), M2 internal, M3 pushes PC high at
// SP-1, M4 pushes PC low at SP-2, M5 internal. IE is sampled after M3 and IF
// after M4. IME is cleared before M2; PC is loaded with the vector after M5.
inline constexpr BusCycle kInterruptCycles[5] = {
    {BusOp::Read, BusAddr::Pc},
    {BusOp::Internal, BusAddr::None},
    {BusOp::Write, BusAddr::SpMinus1},
    {BusOp::Write, BusAddr::SpMinus2},
    {BusOp::Internal, BusAddr::None},
};

extern const OpcodeCycles kOpcodeCycles[256];
extern const OpcodeCycles kCbOpcodeCycles[256];

}  // namespace polycore::gb
