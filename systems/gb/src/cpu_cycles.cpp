#include "polycore/gb/cpu_cycles.hpp"

namespace polycore::gb {

namespace {
constexpr BusCycle N() { return {BusOp::Internal, BusAddr::None}; }
constexpr BusCycle R(BusAddr a) { return {BusOp::Read, a}; }
constexpr BusCycle W(BusAddr a) { return {BusOp::Write, a}; }
}  // namespace

const OpcodeCycles kOpcodeCycles[256] = {
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x00
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2)}, 0, {}},  // 0x01
    {2, 0, false, false, 2, {R(BusAddr::Pc), W(BusAddr::Bc)}, 0, {}},  // 0x02
    {2, 0, false, false, 2, {R(BusAddr::Pc), N()}, 0, {}},  // 0x03
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x04
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x05
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0x06
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x07
    {5, 0, false, false, 5, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2), W(BusAddr::Imm16), W(BusAddr::Imm16Plus1)}, 0, {}},  // 0x08
    {2, 0, false, false, 2, {R(BusAddr::Pc), N()}, 0, {}},  // 0x09
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Bc)}, 0, {}},  // 0x0A
    {2, 0, false, false, 2, {R(BusAddr::Pc), N()}, 0, {}},  // 0x0B
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x0C
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x0D
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0x0E
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x0F
    {2, 1, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 1, {R(BusAddr::Pc)}},  // 0x10
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2)}, 0, {}},  // 0x11
    {2, 0, false, false, 2, {R(BusAddr::Pc), W(BusAddr::De)}, 0, {}},  // 0x12
    {2, 0, false, false, 2, {R(BusAddr::Pc), N()}, 0, {}},  // 0x13
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x14
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x15
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0x16
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x17
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), N()}, 0, {}},  // 0x18
    {2, 0, false, false, 2, {R(BusAddr::Pc), N()}, 0, {}},  // 0x19
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::De)}, 0, {}},  // 0x1A
    {2, 0, false, false, 2, {R(BusAddr::Pc), N()}, 0, {}},  // 0x1B
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x1C
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x1D
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0x1E
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x1F
    {2, 3, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), N()}},  // 0x20
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2)}, 0, {}},  // 0x21
    {2, 0, false, false, 2, {R(BusAddr::Pc), W(BusAddr::HlInc)}, 0, {}},  // 0x22
    {2, 0, false, false, 2, {R(BusAddr::Pc), N()}, 0, {}},  // 0x23
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x24
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x25
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0x26
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x27
    {2, 3, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), N()}},  // 0x28
    {2, 0, false, false, 2, {R(BusAddr::Pc), N()}, 0, {}},  // 0x29
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::HlInc)}, 0, {}},  // 0x2A
    {2, 0, false, false, 2, {R(BusAddr::Pc), N()}, 0, {}},  // 0x2B
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x2C
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x2D
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0x2E
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x2F
    {2, 3, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), N()}},  // 0x30
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2)}, 0, {}},  // 0x31
    {2, 0, false, false, 2, {R(BusAddr::Pc), W(BusAddr::HlDec)}, 0, {}},  // 0x32
    {2, 0, false, false, 2, {R(BusAddr::Pc), N()}, 0, {}},  // 0x33
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // 0x34
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // 0x35
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), W(BusAddr::Hl)}, 0, {}},  // 0x36
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x37
    {2, 3, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), N()}},  // 0x38
    {2, 0, false, false, 2, {R(BusAddr::Pc), N()}, 0, {}},  // 0x39
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::HlDec)}, 0, {}},  // 0x3A
    {2, 0, false, false, 2, {R(BusAddr::Pc), N()}, 0, {}},  // 0x3B
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x3C
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x3D
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0x3E
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x3F
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x40
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x41
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x42
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x43
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x44
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x45
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0x46
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x47
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x48
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x49
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x4A
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x4B
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x4C
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x4D
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0x4E
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x4F
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x50
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x51
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x52
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x53
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x54
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x55
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0x56
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x57
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x58
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x59
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x5A
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x5B
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x5C
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x5D
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0x5E
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x5F
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x60
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x61
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x62
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x63
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x64
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x65
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0x66
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x67
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x68
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x69
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x6A
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x6B
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x6C
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x6D
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0x6E
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x6F
    {2, 0, false, false, 2, {R(BusAddr::Pc), W(BusAddr::Hl)}, 0, {}},  // 0x70
    {2, 0, false, false, 2, {R(BusAddr::Pc), W(BusAddr::Hl)}, 0, {}},  // 0x71
    {2, 0, false, false, 2, {R(BusAddr::Pc), W(BusAddr::Hl)}, 0, {}},  // 0x72
    {2, 0, false, false, 2, {R(BusAddr::Pc), W(BusAddr::Hl)}, 0, {}},  // 0x73
    {2, 0, false, false, 2, {R(BusAddr::Pc), W(BusAddr::Hl)}, 0, {}},  // 0x74
    {2, 0, false, false, 2, {R(BusAddr::Pc), W(BusAddr::Hl)}, 0, {}},  // 0x75
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x76
    {2, 0, false, false, 2, {R(BusAddr::Pc), W(BusAddr::Hl)}, 0, {}},  // 0x77
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x78
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x79
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x7A
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x7B
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x7C
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x7D
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0x7E
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x7F
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x80
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x81
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x82
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x83
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x84
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x85
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0x86
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x87
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x88
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x89
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x8A
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x8B
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x8C
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x8D
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0x8E
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x8F
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x90
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x91
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x92
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x93
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x94
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x95
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0x96
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x97
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x98
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x99
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x9A
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x9B
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x9C
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x9D
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0x9E
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0x9F
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xA0
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xA1
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xA2
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xA3
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xA4
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xA5
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0xA6
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xA7
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xA8
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xA9
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xAA
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xAB
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xAC
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xAD
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0xAE
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xAF
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xB0
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xB1
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xB2
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xB3
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xB4
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xB5
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0xB6
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xB7
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xB8
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xB9
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xBA
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xBB
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xBC
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xBD
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Hl)}, 0, {}},  // 0xBE
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xBF
    {2, 5, false, false, 2, {R(BusAddr::Pc), N()}, 5, {R(BusAddr::Pc), N(), R(BusAddr::Sp), R(BusAddr::SpPlus1), N()}},  // 0xC0
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Sp), R(BusAddr::SpPlus1)}, 0, {}},  // 0xC1
    {3, 4, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2)}, 4, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2), N()}},  // 0xC2
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2), N()}, 0, {}},  // 0xC3
    {3, 6, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2)}, 6, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}},  // 0xC4
    {4, 0, false, false, 4, {R(BusAddr::Pc), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}, 0, {}},  // 0xC5
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0xC6
    {4, 0, false, false, 4, {R(BusAddr::Pc), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}, 0, {}},  // 0xC7
    {2, 5, false, false, 2, {R(BusAddr::Pc), N()}, 5, {R(BusAddr::Pc), N(), R(BusAddr::Sp), R(BusAddr::SpPlus1), N()}},  // 0xC8
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::Sp), R(BusAddr::SpPlus1), N()}, 0, {}},  // 0xC9
    {3, 4, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2)}, 4, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2), N()}},  // 0xCA
    {0, 0, true, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xCB
    {3, 6, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2)}, 6, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}},  // 0xCC
    {6, 0, false, false, 6, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}, 0, {}},  // 0xCD
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0xCE
    {4, 0, false, false, 4, {R(BusAddr::Pc), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}, 0, {}},  // 0xCF
    {2, 5, false, false, 2, {R(BusAddr::Pc), N()}, 5, {R(BusAddr::Pc), N(), R(BusAddr::Sp), R(BusAddr::SpPlus1), N()}},  // 0xD0
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Sp), R(BusAddr::SpPlus1)}, 0, {}},  // 0xD1
    {3, 4, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2)}, 4, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2), N()}},  // 0xD2
    {1, 0, false, true, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xD3
    {3, 6, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2)}, 6, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}},  // 0xD4
    {4, 0, false, false, 4, {R(BusAddr::Pc), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}, 0, {}},  // 0xD5
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0xD6
    {4, 0, false, false, 4, {R(BusAddr::Pc), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}, 0, {}},  // 0xD7
    {2, 5, false, false, 2, {R(BusAddr::Pc), N()}, 5, {R(BusAddr::Pc), N(), R(BusAddr::Sp), R(BusAddr::SpPlus1), N()}},  // 0xD8
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::Sp), R(BusAddr::SpPlus1), N()}, 0, {}},  // 0xD9
    {3, 4, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2)}, 4, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2), N()}},  // 0xDA
    {1, 0, false, true, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xDB
    {3, 6, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2)}, 6, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}},  // 0xDC
    {1, 0, false, true, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xDD
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0xDE
    {4, 0, false, false, 4, {R(BusAddr::Pc), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}, 0, {}},  // 0xDF
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), W(BusAddr::HighImm)}, 0, {}},  // 0xE0
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Sp), R(BusAddr::SpPlus1)}, 0, {}},  // 0xE1
    {2, 0, false, false, 2, {R(BusAddr::Pc), W(BusAddr::HighC)}, 0, {}},  // 0xE2
    {1, 0, false, true, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xE3
    {1, 0, false, true, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xE4
    {4, 0, false, false, 4, {R(BusAddr::Pc), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}, 0, {}},  // 0xE5
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0xE6
    {4, 0, false, false, 4, {R(BusAddr::Pc), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}, 0, {}},  // 0xE7
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::Pc1), N(), N()}, 0, {}},  // 0xE8
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xE9
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2), W(BusAddr::Imm16)}, 0, {}},  // 0xEA
    {1, 0, false, true, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xEB
    {1, 0, false, true, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xEC
    {1, 0, false, true, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xED
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0xEE
    {4, 0, false, false, 4, {R(BusAddr::Pc), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}, 0, {}},  // 0xEF
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::HighImm)}, 0, {}},  // 0xF0
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Sp), R(BusAddr::SpPlus1)}, 0, {}},  // 0xF1
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::HighC)}, 0, {}},  // 0xF2
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xF3
    {1, 0, false, true, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xF4
    {4, 0, false, false, 4, {R(BusAddr::Pc), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}, 0, {}},  // 0xF5
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0xF6
    {4, 0, false, false, 4, {R(BusAddr::Pc), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}, 0, {}},  // 0xF7
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::Pc1), N()}, 0, {}},  // 0xF8
    {2, 0, false, false, 2, {R(BusAddr::Pc), N()}, 0, {}},  // 0xF9
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::Pc1), R(BusAddr::Pc2), R(BusAddr::Imm16)}, 0, {}},  // 0xFA
    {1, 0, false, false, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xFB
    {1, 0, false, true, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xFC
    {1, 0, false, true, 1, {R(BusAddr::Pc)}, 0, {}},  // 0xFD
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::Pc1)}, 0, {}},  // 0xFE
    {4, 0, false, false, 4, {R(BusAddr::Pc), N(), W(BusAddr::SpMinus1), W(BusAddr::SpMinus2)}, 0, {}},  // 0xFF
};

const OpcodeCycles kCbOpcodeCycles[256] = {
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 00
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 01
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 02
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 03
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 04
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 05
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB 06
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 07
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 08
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 09
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 0A
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 0B
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 0C
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 0D
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB 0E
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 0F
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 10
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 11
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 12
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 13
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 14
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 15
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB 16
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 17
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 18
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 19
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 1A
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 1B
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 1C
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 1D
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB 1E
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 1F
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 20
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 21
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 22
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 23
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 24
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 25
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB 26
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 27
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 28
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 29
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 2A
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 2B
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 2C
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 2D
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB 2E
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 2F
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 30
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 31
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 32
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 33
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 34
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 35
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB 36
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 37
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 38
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 39
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 3A
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 3B
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 3C
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 3D
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB 3E
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 3F
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 40
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 41
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 42
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 43
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 44
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 45
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl)}, 0, {}},  // CB 46
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 47
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 48
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 49
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 4A
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 4B
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 4C
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 4D
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl)}, 0, {}},  // CB 4E
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 4F
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 50
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 51
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 52
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 53
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 54
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 55
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl)}, 0, {}},  // CB 56
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 57
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 58
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 59
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 5A
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 5B
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 5C
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 5D
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl)}, 0, {}},  // CB 5E
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 5F
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 60
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 61
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 62
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 63
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 64
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 65
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl)}, 0, {}},  // CB 66
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 67
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 68
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 69
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 6A
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 6B
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 6C
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 6D
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl)}, 0, {}},  // CB 6E
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 6F
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 70
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 71
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 72
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 73
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 74
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 75
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl)}, 0, {}},  // CB 76
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 77
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 78
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 79
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 7A
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 7B
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 7C
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 7D
    {3, 0, false, false, 3, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl)}, 0, {}},  // CB 7E
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 7F
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 80
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 81
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 82
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 83
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 84
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 85
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB 86
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 87
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 88
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 89
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 8A
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 8B
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 8C
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 8D
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB 8E
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 8F
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 90
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 91
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 92
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 93
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 94
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 95
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB 96
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 97
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 98
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 99
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 9A
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 9B
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 9C
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 9D
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB 9E
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB 9F
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB A0
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB A1
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB A2
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB A3
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB A4
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB A5
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB A6
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB A7
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB A8
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB A9
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB AA
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB AB
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB AC
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB AD
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB AE
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB AF
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB B0
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB B1
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB B2
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB B3
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB B4
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB B5
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB B6
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB B7
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB B8
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB B9
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB BA
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB BB
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB BC
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB BD
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB BE
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB BF
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB C0
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB C1
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB C2
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB C3
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB C4
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB C5
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB C6
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB C7
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB C8
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB C9
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB CA
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB CB
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB CC
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB CD
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB CE
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB CF
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB D0
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB D1
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB D2
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB D3
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB D4
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB D5
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB D6
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB D7
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB D8
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB D9
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB DA
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB DB
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB DC
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB DD
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB DE
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB DF
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB E0
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB E1
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB E2
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB E3
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB E4
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB E5
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB E6
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB E7
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB E8
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB E9
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB EA
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB EB
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB EC
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB ED
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB EE
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB EF
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB F0
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB F1
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB F2
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB F3
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB F4
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB F5
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB F6
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB F7
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB F8
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB F9
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB FA
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB FB
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB FC
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB FD
    {4, 0, false, false, 4, {R(BusAddr::Pc), R(BusAddr::CbOpcode), R(BusAddr::Hl), W(BusAddr::Hl)}, 0, {}},  // CB FE
    {2, 0, false, false, 2, {R(BusAddr::Pc), R(BusAddr::CbOpcode)}, 0, {}},  // CB FF
};

}  // namespace polycore::gb
