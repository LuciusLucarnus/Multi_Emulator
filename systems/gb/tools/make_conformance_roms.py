#!/usr/bin/env python3
"""Builds the PolyCore Game Boy conformance ROM suite (round 39).

Every ROM and every expected value in this file is written from the
documented SM83 behaviour (Pan Docs "CPU Instruction Set", the gbdev opcode
table, SameBoy/Mooneye notes for HALT/STOP) and is independent of the
emulator implementation. No Nintendo ROM, BIOS or boot ROM data is used.

Usage: make_conformance_roms.py [output_dir]
Writes conformance_*.gb and conformance_manifest.json into output_dir
(default: systems/gb/build/roms relative to the repository root).
"""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from make_test_roms import Asm, build_rom  # noqa: E402

# ---------------------------------------------------------------------------
# Fixed RAM layout shared by all conformance ROMs
# ---------------------------------------------------------------------------
MARKER = 0xC010      # 0x5A = finished
VERSION = 0xC011     # 1
CASES = 0xC012       # u16 LE executed cases
ERRORS = 0xC014      # u16 LE total mismatches
STORED = 0xC016      # u16 LE stored mismatch records (max 512)
PTR = 0xC018         # u16 LE saved table pointer
CASE_IDX = 0xC01A    # u16 LE current case index
TMP_EXP = 0xC020
TMP_ACT = 0xC021
TMP_FIELD = 0xC022
BUF = 0xC040         # copied table entry
SNAP = 0xC060        # saved SP / scratch
CODE = 0xC100        # instruction execution buffer (data harness)
TRAMP = 0xC180       # bus-trace return trampoline
MEM = 0xC800         # default memory operand
TRACE_SP = 0xC400    # stack for bus-trace RET/CALL/RST cases
ERR_LIST = 0xC900    # 512 x 4-byte records: id_lo, id_hi, actual, expected
STACK = 0xE000       # harness stack

Z, N, H, C = 0x80, 0x40, 0x20, 0x10


def flags(z=0, n=0, h=0, c=0):
    return (Z if z else 0) | (N if n else 0) | (H if h else 0) | (C if c else 0)


# ---------------------------------------------------------------------------
# Assembler with the extra SM83 instructions used by the conformance harness
# ---------------------------------------------------------------------------
class CAsm(Asm):
    def ld_a_b(self): self.db(0x78)
    def ld_a_c(self): self.db(0x79)
    def ld_a_d(self): self.db(0x7A)
    def ld_a_e(self): self.db(0x7B)
    def ld_a_h(self): self.db(0x7C)
    def ld_a_l(self): self.db(0x7D)
    def ld_b_a(self): self.db(0x47)
    def ld_c_a(self): self.db(0x4F)
    def ld_d_a(self): self.db(0x57)
    def ld_e_a(self): self.db(0x5F)
    def ld_h_a(self): self.db(0x67)
    def ld_l_a(self): self.db(0x6F)
    def ld_a_hl(self): self.db(0x7E)
    def ld_hl_a(self): self.db(0x77)
    def ld_a_de(self): self.db(0x1A)
    def ld_de_a(self): self.db(0x12)
    def ld_a_hl_inc(self): self.db(0x2A)
    def ld_hl_inc_a(self): self.db(0x22)
    def ld_a_hl_dec(self): self.db(0x3A)
    def ld_hl_dec_a(self): self.db(0x32)
    def ld_hl_n(self, n): self.db(0x36, n)
    def ld_hl_sp_plus(self, n): self.db(0xF8, n & 0xFF)
    def add_sp(self, n): self.db(0xE8, n & 0xFF)
    def push_af(self): self.db(0xF5)
    def push_bc(self): self.db(0xC5)
    def push_de(self): self.db(0xD5)
    def push_hl(self): self.db(0xE5)
    def pop_af(self): self.db(0xF1)
    def pop_bc(self): self.db(0xC1)
    def pop_de(self): self.db(0xD1)
    def pop_hl(self): self.db(0xE1)
    def inc_hl_mem(self): self.db(0x34)
    def dec_hl_mem(self): self.db(0x35)
    def inc_bc(self): self.db(0x03)
    def inc_de(self): self.db(0x13)
    def inc_hl(self): self.db(0x23)
    def inc_sp(self): self.db(0x33)
    def dec_bc(self): self.db(0x0B)
    def dec_de(self): self.db(0x1B)
    def dec_hl(self): self.db(0x2B)
    def dec_sp(self): self.db(0x3B)
    def add_hl_bc(self): self.db(0x09)
    def add_hl_de(self): self.db(0x19)
    def add_hl_hl(self): self.db(0x29)
    def add_hl_sp(self): self.db(0x39)
    def cp_b(self): self.db(0xB8)
    def cp_c(self): self.db(0xB9)
    def cp_d(self): self.db(0xBA)
    def cp_e(self): self.db(0xBB)
    def cp_hl(self): self.db(0xBE)
    def cp_hl_mem(self): self.db(0xBE)
    def or_b(self): self.db(0xB0)
    def or_c(self): self.db(0xB1)
    def cp_n(self, n): self.db(0xFE, n)
    def ld_h_n(self, n): self.db(0x26, n)
    def ld_l_n(self, n): self.db(0x2E, n)
    def swap_a(self): self.db(0xCB, 0x37)
    def sla_c(self): self.db(0xCB, 0x21)
    def rl_b(self): self.db(0xCB, 0x10)
    def daa(self): self.db(0x27)
    def cpl(self): self.db(0x2F)
    def scf(self): self.db(0x37)
    def ccf(self): self.db(0x3F)
    def rlca(self): self.db(0x07)
    def rrca(self): self.db(0x0F)
    def rla(self): self.db(0x17)
    def rra(self): self.db(0x1F)
    def inc_a(self): self.db(0x3C)
    def dec_a(self): self.db(0x3D)
    def inc_b(self): self.db(0x04)
    def dec_b(self): self.db(0x05)
    def inc_c(self): self.db(0x0C)
    def dec_c(self): self.db(0x0D)
    def inc_d(self): self.db(0x14)
    def dec_d(self): self.db(0x15)
    def inc_e(self): self.db(0x1C)
    def dec_e(self): self.db(0x1D)
    def inc_h(self): self.db(0x24)
    def dec_h(self): self.db(0x25)
    def inc_l(self): self.db(0x2C)
    def dec_l(self): self.db(0x2D)
    def ret_z(self): self.db(0xC8)
    def ret_nz(self): self.db(0xC0)
    def ret_nc(self): self.db(0xD0)
    def ret_c(self): self.db(0xD8)
    def jp_hl(self): self.db(0xE9)

    def _label_load(self, op, target):
        self.db(op)
        self.fixups.append((len(self.buf), "abs", target))
        self.dw(0)

    def ld_bc_l(self, target): self._label_load(0x01, target)
    def ld_de_l(self, target): self._label_load(0x11, target)
    def ld_hl_l(self, target): self._label_load(0x21, target)

    def call_nz(self, target): self._label_call(0xC4, target)
    def call_z(self, target): self._label_call(0xCC, target)
    def call_nc(self, target): self._label_call(0xD4, target)
    def call_c(self, target): self._label_call(0xDC, target)

    def _label_call(self, op, target):
        self.db(op)
        self.fixups.append((len(self.buf), "abs", target))
        self.dw(0)

    def jr_fwd(self, op, label):
        # forward JR to a label (always emitted before the label)
        self._rel(op, label)


# ---------------------------------------------------------------------------
# Shared test-ROM helpers
# ---------------------------------------------------------------------------
def emit_init(a, clear_end=0xC040):
    a.di()
    a.ld_sp_nn(0xFFFE)
    a.xor_a()
    a.ldh_to(0x40)   # LCD off
    a.ldh_to(0x0F)   # IF = 0
    a.ldh_to(0x07)   # TAC = 0
    a.ldh_to(0x00)   # JOYP: select both groups, no buttons
    a.ld_nn_a(0xFFFF)  # IE = 0
    a.ld_hl_nn(MARKER)
    a.ld_b_n(clear_end - MARKER)
    a.label("clr_hdr_loop")
    a.ld_hl_inc_a()  # LD (HL+),A with A=0
    a.dec_b()
    a.jr_nz("clr_hdr_loop")


def emit_record_error(a, prefix="re"):
    a.label(prefix + "_record_error")
    a.ld_nn_a(TMP_EXP)
    a.ld_a_b()
    a.ld_nn_a(TMP_ACT)
    a.ld_a_c()
    a.ld_nn_a(TMP_FIELD)
    a.push_bc()
    a.push_de()
    a.push_hl()
    # total errors += 1
    a.ld_hl_nn(ERRORS)
    a.inc_hl_mem()
    a.jr_nz(prefix + "_no_total_carry")
    a.inc_hl()
    a.inc_hl_mem()
    a.label(prefix + "_no_total_carry")
    # stored < 512 ? (high byte < 2)
    a.ld_a_nn(STORED + 1)
    a.cp_n(2)
    a.jr_nc(prefix + "_skip_store")
    # HL = ERR_LIST + stored*4
    a.ld_a_nn(STORED)
    a.ld_l_a()
    a.ld_a_nn(STORED + 1)
    a.ld_h_a()
    a.add_hl_hl()
    a.add_hl_hl()
    a.ld_de_nn(ERR_LIST)
    a.add_hl_de()
    # BC = case_index << 4
    a.ld_a_nn(CASE_IDX)
    a.ld_c_a()
    a.ld_a_nn(CASE_IDX + 1)
    a.ld_b_a()
    for _ in range(4):
        a.sla_c()
        a.rl_b()
    # C |= field & 0x0F
    a.ld_a_nn(TMP_FIELD)
    a.and_n(0x0F)
    a.or_c()
    a.ld_c_a()
    a.ld_a_c()
    a.ld_hl_inc_a()  # id lo
    a.ld_a_b()
    a.ld_hl_inc_a()  # id hi
    a.ld_a_nn(TMP_ACT)
    a.ld_hl_inc_a()
    a.ld_a_nn(TMP_EXP)
    a.ld_hl_inc_a()
    # stored += 1
    a.ld_hl_nn(STORED)
    a.inc_hl_mem()
    a.jr_nz(prefix + "_skip_store")
    a.inc_hl()
    a.inc_hl_mem()
    a.label(prefix + "_skip_store")
    a.pop_hl()
    a.pop_de()
    a.pop_bc()
    a.ret()


def emit_finish(a):
    a.ld_a_n(1)
    a.ld_nn_a(VERSION)
    a.ld_a_n(0x5A)
    a.ld_nn_a(MARKER)
    a.label("conf_done")
    a.jr("conf_done")


def emit_inc_u16(a, addr, prefix):
    a.ld_hl_nn(addr)
    a.inc_hl_mem()
    a.jr_nz(prefix + "_nc")
    a.inc_hl()
    a.inc_hl_mem()
    a.label(prefix + "_nc")


def emit_begin_case(a, case_id, prefix):
    a.ld_a_n(case_id & 0xFF)
    a.ld_nn_a(CASE_IDX)
    a.ld_a_n((case_id >> 8) & 0xFF)
    a.ld_nn_a(CASE_IDX + 1)
    emit_inc_u16(a, CASES, prefix + "_cases")


def emit_set_af(a, aval, fval):
    a.ld_bc_nn(((aval & 0xFF) << 8) | (fval & 0xF0))
    a.push_bc()
    a.pop_af()


def emit_get_f_to_a(a):
    a.push_af()
    a.pop_bc()
    a.ld_a_c()


def emit_expect_a(a, expected, field, tag):
    """Actual value is in A; A, B, C are clobbered only on mismatch."""
    a.cp_n(expected & 0xFF)
    a.jr_z(tag + "_ok")
    a.ld_b_a()
    a.ld_a_n(expected & 0xFF)
    a.ld_c_n(field)
    a.call("re_record_error")
    a.label(tag + "_ok")


def emit_expect_mem(a, addr, expected, field, tag):
    a.ld_a_nn(addr)
    emit_expect_a(a, expected, field, tag)


def emit_expect_f(a, expected, field, tag):
    emit_get_f_to_a(a)
    emit_expect_a(a, expected, field, tag)


def emit_expect_af(a, aval, fval, tag, field_a=0, field_f=1):
    emit_expect_f(a, fval, field_f, tag + "_f")
    # A was not changed by emit_get_f_to_a (push/pop bc only)
    emit_expect_a(a, aval, field_a, tag + "_a")


# ---------------------------------------------------------------------------
# Data-driven harness: executes one instruction from WRAM and compares state
# Entry layout (26 bytes):
#   0..2 instr bytes (NOP padded), 3 F, 4 A, 5 C, 6 B, 7 E, 8 D, 9 L, 10 H,
#   11 init_mem, 12..19 expected memory snapshot DFF8..DFFF = L,H,E,D,C,B,F,A,
#   20 exp_mem, 21..22 mem_addr, 23 exp_sp_lo, 24 exp_sp_hi, 25 pad
# Error fields: 0..7 = L,H,E,D,C,B,F,A; 8 = mem; 9 = SP low; 10 = SP high.
# ---------------------------------------------------------------------------
ENTRY_SIZE = 26
SNAP_FIELDS = ["L", "H", "E", "D", "C", "B", "F", "A", "mem", "SP_lo", "SP_hi"]


def make_vector(instr, init=None, exp=None, mem_addr=MEM, init_mem=0,
                exp_mem=None, exp_sp=STACK):
    """Builds a data-harness vector from documented register values."""
    regs = {"a": 0x11, "f": 0x00, "b": 0x22, "c": 0x33, "d": 0x44,
            "e": 0x55, "h": 0x66, "l": 0x77}
    if init:
        regs.update(init)
    expected = dict(regs)
    if exp:
        expected.update(exp)
    if exp_mem is None:
        exp_mem = init_mem
    ib = list(instr) + [0x00] * (3 - len(instr))
    assert len(instr) <= 3
    row = bytearray()
    row += bytes(ib[:3])
    row += bytes([regs["f"] & 0xF0, regs["a"] & 0xFF, regs["c"] & 0xFF,
                  regs["b"] & 0xFF, regs["e"] & 0xFF, regs["d"] & 0xFF,
                  regs["l"] & 0xFF, regs["h"] & 0xFF])
    row.append(init_mem & 0xFF)
    # snapshot order L,H,E,D,C,B,F,A
    row += bytes([expected["l"] & 0xFF, expected["h"] & 0xFF,
                  expected["e"] & 0xFF, expected["d"] & 0xFF,
                  expected["c"] & 0xFF, expected["b"] & 0xFF,
                  expected["f"] & 0xF0, expected["a"] & 0xFF])
    row.append(exp_mem & 0xFF)
    row += bytes([mem_addr & 0xFF, (mem_addr >> 8) & 0xFF])
    row += bytes([exp_sp & 0xFF, (exp_sp >> 8) & 0xFF, 0x00])
    assert len(row) == ENTRY_SIZE
    return bytes(row)


def build_data_rom(title, vectors, names, *, cgb=False, model=False):
    """Builds a ROM that runs every vector through the data harness."""
    a = CAsm()
    emit_init(a)
    # put RET at CODE+4
    a.ld_a_n(0xC9)
    a.ld_nn_a(CODE + 4)
    a.ld_hl_l("table")
    a.ld_a_h()
    a.ld_nn_a(PTR + 1)
    a.ld_a_l()
    a.ld_nn_a(PTR)

    a.label("case_loop")
    # copy ENTRY_SIZE bytes (HL) -> BUF
    a.ld_de_nn(BUF)
    a.ld_b_n(ENTRY_SIZE)
    a.label("copy_loop")
    a.ld_a_hl_inc()
    a.ld_de_a()
    a.inc_de()
    a.dec_b()
    a.jr_nz("copy_loop")
    # save next pointer
    a.ld_a_h()
    a.ld_nn_a(PTR + 1)
    a.ld_a_l()
    a.ld_nn_a(PTR)
    # init_mem -> [mem_addr]
    a.ld_a_nn(BUF + 21)
    a.ld_l_a()
    a.ld_a_nn(BUF + 22)
    a.ld_h_a()
    a.ld_a_nn(BUF + 11)
    a.ld_hl_a()
    # copy instruction bytes to CODE (C100..C102)
    for i in range(3):
        a.ld_a_nn(BUF + i)
        a.ld_nn_a(CODE + i)
    # load registers from BUF+3: F,A,C,B,E,D,L,H
    a.ld_sp_nn(BUF + 3)
    a.pop_af()
    a.pop_bc()
    a.pop_de()
    a.pop_hl()
    a.ld_sp_nn(STACK)
    a.call_addr(CODE)
    # save SP and registers
    a.ld_nn_sp(SNAP)
    a.push_af()
    a.push_bc()
    a.push_de()
    a.push_hl()
    # compare 8 snapshot bytes DFF8..DFFF with BUF+12..BUF+19
    a.ld_hl_nn(0xDFF8)
    a.ld_de_nn(BUF + 12)
    a.ld_c_n(0)
    a.label("snap_loop")
    a.ld_a_de()
    a.ld_nn_a(0xC068)
    a.ld_a_hl()
    a.ld_b_a()
    a.ld_a_nn(0xC068)
    a.cp_b()
    a.jr_z("snap_ok")
    a.call("re_record_error")
    a.label("snap_ok")
    a.inc_hl()
    a.inc_de()
    a.inc_c()
    a.ld_a_c()
    a.cp_n(8)
    a.jr_nz("snap_loop")
    # memory at mem_addr
    a.ld_a_nn(BUF + 21)
    a.ld_l_a()
    a.ld_a_nn(BUF + 22)
    a.ld_h_a()
    a.ld_a_hl()
    a.ld_b_a()
    a.ld_a_nn(BUF + 20)
    a.ld_c_n(8)
    a.cp_b()
    a.jr_z("mem_ok")
    a.call("re_record_error")
    a.label("mem_ok")
    # SP low/high
    a.ld_a_nn(SNAP)
    a.ld_b_a()
    a.ld_a_nn(BUF + 23)
    a.ld_c_n(9)
    a.cp_b()
    a.jr_z("spl_ok")
    a.call("re_record_error")
    a.label("spl_ok")
    a.ld_a_nn(SNAP + 1)
    a.ld_b_a()
    a.ld_a_nn(BUF + 24)
    a.ld_c_n(10)
    a.cp_b()
    a.jr_z("sph_ok")
    a.call("re_record_error")
    a.label("sph_ok")
    # next case
    emit_inc_u16(a, CASES, "next_cases")
    emit_inc_u16(a, CASE_IDX, "next_idx")
    a.ld_a_nn(PTR + 1)
    a.ld_h_a()
    a.ld_a_nn(PTR)
    a.ld_l_a()
    a.ld_de_l("table_end")
    a.ld_a_h()
    a.cp_d()
    a.jp_nz("case_loop")
    a.ld_a_l()
    a.cp_e()
    a.jp_nz("case_loop")
    emit_finish(a)
    emit_record_error(a)

    a.label("table")
    for v in vectors:
        for byte in v:
            a.db(byte)
    a.label("table_end")
    code = a.link()
    rom = build_rom(32768, title=title, cart_type=0x00, rom_size_code=0x00,
                    ram_size_code=0x00, cgb_flag=0x80 if cgb else 0x00,
                    code=code, code_limit=0x8000)
    meta = {"kind": "standard", "model": bool(model), "title": title,
            "caseCount": len(vectors), "caseNames": names,
            "fields": SNAP_FIELDS}
    return rom, meta


# ---------------------------------------------------------------------------
# Documented SM83 reference semantics (Pan Docs / gbdev opcode table)
# ---------------------------------------------------------------------------
def alu_ref(op, a, v, cin=0):
    if op == 0:  # ADD
        r = a + v + cin
        return r & 0xFF, flags((r & 0xFF) == 0, 0, (a & 15) + (v & 15) + cin > 15, r > 0xFF)
    if op == 1:  # ADC
        r = a + v + cin
        return r & 0xFF, flags((r & 0xFF) == 0, 0, (a & 15) + (v & 15) + cin > 15, r > 0xFF)
    if op == 2:  # SUB
        d = a - v - cin
        return d & 0xFF, flags((d & 0xFF) == 0, 1, (a & 15) < (v & 15) + cin, d < 0)
    if op == 3:  # SBC
        d = a - v - cin
        return d & 0xFF, flags((d & 0xFF) == 0, 1, (a & 15) < (v & 15) + cin, d < 0)
    if op == 4:  # AND
        r = a & v
        return r, flags(r == 0, 0, 1, 0)
    if op == 5:  # XOR
        r = a ^ v
        return r, flags(r == 0, 0, 0, 0)
    if op == 6:  # OR
        r = a | v
        return r, flags(r == 0, 0, 0, 0)
    # CP
    d = a - v - cin
    return a, flags((d & 0xFF) == 0, 1, (a & 15) < (v & 15) + cin, d < 0)


def inc8_ref(v, f_in):
    r = (v + 1) & 0xFF
    return r, (f_in & C) | (Z if r == 0 else 0) | (H if (v & 15) == 15 else 0)


def dec8_ref(v, f_in):
    r = (v - 1) & 0xFF
    return r, (f_in & C) | N | (Z if r == 0 else 0) | (H if (v & 15) == 0 else 0)


def add_hl_ref(hl, val, f_in):
    total = hl + val
    h = ((hl & 0xFFF) + (val & 0xFFF)) > 0xFFF
    c = total > 0xFFFF
    return total & 0xFFFF, (f_in & Z) | (H if h else 0) | (C if c else 0)


def add_sp_ref(sp, e8, f_in):
    e = e8 & 0xFF
    off = e - 256 if e >= 128 else e
    res = (sp + off) & 0xFFFF
    h = ((sp & 0x0F) + (e & 0x0F)) > 0x0F
    c = ((sp & 0xFF) + e) > 0xFF
    return res, (H if h else 0) | (C if c else 0)  # Z=0, N=0


def daa_ref(a, f_in):
    n = bool(f_in & N)
    h = bool(f_in & H)
    c = bool(f_in & C)
    adj = 0
    if not n:
        if h or (a & 0x0F) > 0x09:
            adj |= 0x06
        if c or a > 0x99:
            adj |= 0x60
            c = True
        a = (a + adj) & 0xFF
    else:
        if h:
            adj |= 0x06
        if c:
            adj |= 0x60
        a = (a - adj) & 0xFF
    return a, (Z if a == 0 else 0) | (N if n else 0) | (C if c else 0)


def cb_ref(op, v, f_in):
    x = op >> 6
    y = (op >> 3) & 7
    z = op & 7
    if x == 0:
        cin = 1 if (f_in & C) else 0
        if y == 0:  # RLC
            out = (v >> 7) & 1
            r = ((v << 1) | out) & 0xFF
        elif y == 1:  # RRC
            out = v & 1
            r = ((v >> 1) | (out << 7)) & 0xFF
        elif y == 2:  # RL
            out = (v >> 7) & 1
            r = ((v << 1) | cin) & 0xFF
        elif y == 3:  # RR
            out = v & 1
            r = ((v >> 1) | (cin << 7)) & 0xFF
        elif y == 4:  # SLA
            out = (v >> 7) & 1
            r = (v << 1) & 0xFF
        elif y == 5:  # SRA
            out = v & 1
            r = ((v >> 1) | (v & 0x80)) & 0xFF
        elif y == 6:  # SWAP
            out = 0
            r = ((v >> 4) | (v << 4)) & 0xFF
        else:  # SRL
            out = v & 1
            r = v >> 1
        return r, flags(r == 0, 0, 0, out)
    if x == 1:  # BIT y,r
        f = (f_in & C) | H | (Z if (v & (1 << y)) == 0 else 0)
        return v, f
    if x == 2:  # RES
        return v & ~(1 << y) & 0xFF, f_in & 0xF0
    # SET
    return v | (1 << y), f_in & 0xF0


# ---------------------------------------------------------------------------
# Base opcode data vectors (all non-control, non-stack base opcodes)
# ---------------------------------------------------------------------------
REG_NAMES = ["b", "c", "d", "e", "h", "l", None, "a"]  # None = (HL)


def gen_misc_opcode_vectors():
    vectors = []
    names = []

    def add(instr, desc, init=None, exp=None, **kw):
        vectors.append(make_vector(instr, init, exp, **kw))
        names.append(desc)

    # NOP
    add([0x00], "NOP", {"f": 0xB0})
    # LD rp,d16
    for op, rp, rr in [(0x01, "bc", ("b", "c")), (0x11, "de", ("d", "e")),
                       (0x21, "hl", ("h", "l"))]:
        for val in (0x0000, 0xFFFF, 0x1234):
            add([op, val & 0xFF, val >> 8], f"LD {rp.upper()},${val:04X}",
                {"f": 0xB0},
                {rr[0]: val >> 8, rr[1]: val & 0xFF})
    # memory stores/loads through BC/DE/HL+/-/HL
    add([0x02], "LD (BC),A", {"a": 0x5A, "b": 0xC8, "c": 0x12, "f": 0xB0},
        mem_addr=0xC812, init_mem=0x11, exp_mem=0x5A)
    add([0x12], "LD (DE),A", {"a": 0xA5, "d": 0xC8, "e": 0x13, "f": 0xB0},
        mem_addr=0xC813, init_mem=0x22, exp_mem=0xA5)
    add([0x22], "LD (HL+),A", {"a": 0x5A, "h": 0xC8, "l": 0x14, "f": 0xB0},
        mem_addr=0xC814, init_mem=0x33, exp_mem=0x5A,
        exp={"h": 0xC8, "l": 0x15})
    add([0x32], "LD (HL-),A", {"a": 0xA5, "h": 0xC8, "l": 0x14, "f": 0xB0},
        mem_addr=0xC814, init_mem=0x44, exp_mem=0xA5,
        exp={"h": 0xC8, "l": 0x13})
    add([0x0A], "LD A,(BC)", {"b": 0xC8, "c": 0x12, "f": 0xB0},
        mem_addr=0xC812, init_mem=0x9C, exp={"a": 0x9C})
    add([0x1A], "LD A,(DE)", {"d": 0xC8, "e": 0x13, "f": 0xB0},
        mem_addr=0xC813, init_mem=0x6E, exp={"a": 0x6E})
    add([0x2A], "LD A,(HL+)", {"h": 0xC8, "l": 0x14, "f": 0xB0},
        mem_addr=0xC814, init_mem=0x3C,
        exp={"a": 0x3C, "h": 0xC8, "l": 0x15})
    add([0x3A], "LD A,(HL-)", {"h": 0xC8, "l": 0x14, "f": 0xB0},
        mem_addr=0xC814, init_mem=0xC3,
        exp={"a": 0xC3, "h": 0xC8, "l": 0x13})
    # INC/DEC rp
    for op, rp, hi, lo in [(0x03, "BC", "b", "c"), (0x13, "DE", "d", "e"),
                           (0x23, "HL", "h", "l"), (0x0B, "BC", "b", "c"),
                           (0x1B, "DE", "d", "e"), (0x2B, "HL", "h", "l")]:
        is_inc = op in (0x03, 0x13, 0x23)
        for val in (0xFFFF, 0x00FF, 0x0100, 0x0000):
            res = (val + (1 if is_inc else -1)) & 0xFFFF
            add([op], f"{'INC' if is_inc else 'DEC'} {rp} (${val:04X})",
                {"f": 0xF0, hi: val >> 8, lo: val & 0xFF},
                {"f": 0xF0, hi: res >> 8, lo: res & 0xFF})
    # ADD HL,rp
    for op, rp, src in [(0x09, "BC", ("b", "c")), (0x19, "DE", ("d", "e")),
                        (0x39, "SP", None), (0x29, "HL", ("h", "l"))]:
        cases = [(0x0FFF, 0x0001, 0x80), (0xFFFF, 0x0001, 0x00),
                 (0x8000, 0x8000, 0xF0), (0x1234, 0x4321, 0x40)]
        for hl, val, f_in in cases:
            if rp == "HL":
                val = hl
            res, f_out = add_hl_ref(hl, val, f_in)
            init = {"f": f_in, "h": hl >> 8, "l": hl & 0xFF}
            exp = {"f": f_out, "h": res >> 8, "l": res & 0xFF}
            if src is None:  # SP used as operand: fixed harness SP is DFFE during target
                val = 0xDFFE
                res, f_out = add_hl_ref(hl, val, f_in)
                exp = {"f": f_out, "h": res >> 8, "l": res & 0xFF}
            elif rp != "HL":
                init[src[0]] = val >> 8
                init[src[1]] = val & 0xFF
            add([op], f"ADD HL,{rp} (${hl:04X}+${val:04X})", init, exp)
    # INC/DEC r and (HL)
    for idx, rname in enumerate(["b", "c", "d", "e", "h", "l", None, "a"]):
        if rname is None:
            continue
        for op, fn in [(0x04 + idx * 8, inc8_ref), (0x05 + idx * 8, dec8_ref)]:
            for v, f_in in [(0x00, 0x10), (0x0F, 0xF0), (0xFF, 0x00),
                            (0x7F, 0xE0), (0x10, 0xF0), (0x01, 0xF0)]:
                r, f_out = fn(v, f_in)
                add([op], f"{'INC' if fn is inc8_ref else 'DEC'} {rname} (${v:02X})",
                    {rname: v, "f": f_in}, {rname: r, "f": f_out})
    for op, fn in [(0x34, inc8_ref), (0x35, dec8_ref)]:
        for v, f_in in [(0x00, 0x10), (0x0F, 0xF0), (0xFF, 0x00), (0x10, 0xF0)]:
            r, f_out = fn(v, f_in)
            add([op], f"{'INC' if fn is inc8_ref else 'DEC'} (HL) (${v:02X})",
                {"h": 0xC8, "l": 0x20, "f": f_in}, {"f": f_out},
                mem_addr=0xC820, init_mem=v, exp_mem=r)
    # LD r,d8
    for idx, rname in enumerate(["b", "c", "d", "e", "h", "l", None, "a"]):
        op = 0x06 + idx * 8
        if rname is None:
            add([op, 0xA5], "LD (HL),$A5", {"h": 0xC8, "l": 0x20, "f": 0xB0},
                mem_addr=0xC820, init_mem=0x00, exp_mem=0xA5)
        else:
            add([op, 0xA5], f"LD {rname.upper()},$A5", {rname: 0x00, "f": 0xB0},
                {rname: 0xA5})
    # LD r,r' (0x40..0x7F except 0x76 HALT)
    sentinel = {"a": 0x11, "b": 0x22, "c": 0x33, "d": 0x44, "e": 0x55,
                "h": 0x66, "l": 0x77, "f": 0x50}
    for op in range(0x40, 0x80):
        if op == 0x76:
            continue
        y = (op >> 3) & 7
        z = op & 7
        if y == 6 or z == 6:
            init = dict(sentinel, h=0xC8, l=0x20)
            exp = dict(init)
            if z == 6:
                # source is (HL) = 0x88
                if y == 6:
                    raise AssertionError("0x76 is HALT")
                exp[REG_NAMES[y]] = 0x88
                add([op], f"LD {REG_NAMES[y].upper()},(HL)",
                    init, exp, mem_addr=0xC820, init_mem=0x88)
            else:
                # destination is (HL), source register z
                val = init[REG_NAMES[z]]
                add([op], f"LD (HL),{REG_NAMES[z].upper()}",
                    init, exp, mem_addr=0xC820, init_mem=0x00, exp_mem=val)
        else:
            init = dict(sentinel)
            exp = dict(init)
            exp[REG_NAMES[y]] = init[REG_NAMES[z]]
            add([op], f"LD {REG_NAMES[y].upper()},{REG_NAMES[z].upper()}",
                init, exp)
    # Rotates A (RLCA/RRCA/RLA/RRA)
    def rot_ref(kind, a, cin):
        if kind == 0:  # RLCA
            out = (a >> 7) & 1
            r = ((a << 1) | out) & 0xFF
        elif kind == 1:  # RRCA
            out = a & 1
            r = ((a >> 1) | (out << 7)) & 0xFF
        elif kind == 2:  # RLA
            out = (a >> 7) & 1
            r = ((a << 1) | cin) & 0xFF
        else:  # RRA
            out = a & 1
            r = ((a >> 1) | (cin << 7)) & 0xFF
        return r, flags(0, 0, 0, out)

    for op, kind, nm in [(0x07, 0, "RLCA"), (0x0F, 1, "RRCA"),
                         (0x17, 2, "RLA"), (0x1F, 3, "RRA")]:
        for a in (0x00, 0x01, 0x80, 0x81, 0xFF, 0x55):
            carries = (0, 1) if kind >= 2 else (1,)
            for cin in carries:
                f_in = flags(1, 1, 1, cin)
                r, f_out = rot_ref(kind, a, cin)
                add([op], f"{nm} A=${a:02X} C={cin}", {"a": a, "f": f_in},
                    {"a": r, "f": f_out})
    # CPL, SCF, CCF
    for a, f_in in [(0x00, 0x90), (0x55, 0x00), (0xAA, 0x80), (0xFF, 0x50)]:
        add([0x2F], f"CPL A=${a:02X} F=${f_in:02X}", {"a": a, "f": f_in},
            {"a": (~a) & 0xFF, "f": (f_in & (Z | C)) | N | H})
    for f_in in (0x80, 0xF0, 0x40, 0x00):
        add([0x37], f"SCF F=${f_in:02X}", {"f": f_in},
            {"f": (f_in & Z) | C})
    for f_in in (0xE0, 0xF0, 0x00, 0x40, 0x90):
        add([0x3F], f"CCF F=${f_in:02X}", {"f": f_in},
            {"f": (f_in & Z) | ((f_in & C) ^ C)})
    # LD (a16),A / LD A,(a16)
    add([0xEA, 0x23, 0xC8], "LD ($C823),A", {"a": 0x5A, "f": 0xB0},
        mem_addr=0xC823, init_mem=0x00, exp_mem=0x5A)
    add([0xFA, 0x23, 0xC8], "LD A,($C823)", {"f": 0xB0},
        mem_addr=0xC823, init_mem=0xA5, exp={"a": 0xA5})
    # LDH (a8),A / LDH A,(a8)
    add([0xE0, 0x80], "LDH ($80),A", {"a": 0x7C, "f": 0xB0},
        mem_addr=0xFF80, init_mem=0x00, exp_mem=0x7C)
    add([0xF0, 0x80], "LDH A,($80)", {"f": 0xB0},
        mem_addr=0xFF80, init_mem=0x9E, exp={"a": 0x9E})
    # LD (C),A / LD A,(C)
    add([0xE2], "LD (C),A", {"a": 0x3D, "c": 0x80, "f": 0xB0},
        mem_addr=0xFF80, init_mem=0x00, exp_mem=0x3D)
    add([0xF2], "LD A,(C)", {"c": 0x80, "f": 0xB0},
        mem_addr=0xFF80, init_mem=0x47, exp={"a": 0x47})
    return vectors, names


# ---------------------------------------------------------------------------
# ALU vectors (all 8 ALU operations, register and immediate forms)
# ---------------------------------------------------------------------------
ALU_VECTORS = {
    0: [(0x00, 0x00, 0), (0x0F, 0x01, 0), (0x10, 0x01, 0), (0xFF, 0x01, 0),
        (0x80, 0x80, 0), (0x0F, 0x0F, 0), (0x7F, 0x7F, 0)],
    1: [(0x00, 0x00, 0), (0x00, 0x00, 1), (0x0F, 0x00, 1), (0x0F, 0x0F, 1),
        (0xFF, 0x00, 1), (0xFF, 0xFF, 1), (0x7F, 0x00, 1), (0xFF, 0xFF, 0)],
    2: [(0x00, 0x00, 0), (0x10, 0x01, 0), (0x00, 0x01, 0), (0x05, 0x05, 0),
        (0xFF, 0xFF, 0), (0x80, 0x01, 0), (0x0F, 0x10, 0)],
    3: [(0x00, 0x00, 0), (0x00, 0x01, 0), (0x00, 0x00, 1), (0x0F, 0x00, 1),
        (0x05, 0x05, 1), (0x05, 0x05, 0), (0x10, 0x00, 1), (0xFF, 0x00, 1)],
    4: [(0x00, 0x00, 0), (0xF0, 0x0F, 0), (0xFF, 0x55, 0), (0x80, 0x80, 0),
        (0xFF, 0x00, 0), (0x0F, 0x0F, 0)],
    5: [(0x00, 0x00, 0), (0xAA, 0xAA, 0), (0xFF, 0x55, 0), (0x00, 0x80, 0),
        (0x0F, 0xF0, 0), (0x80, 0x01, 0)],
    6: [(0x00, 0x00, 0), (0xF0, 0x0F, 0), (0x00, 0x80, 0), (0x55, 0xAA, 0),
        (0x10, 0x01, 0)],
    7: [(0x00, 0x00, 0), (0x10, 0x01, 0), (0x00, 0x01, 0), (0x05, 0x05, 0),
        (0xFF, 0x01, 0), (0x80, 0x7F, 0)],
}
ALU_NAMES = ["ADD", "ADC", "SUB", "SBC", "AND", "XOR", "OR", "CP"]
A_OPERAND_VECTORS = {
    0: [(0x00, 0), (0x01, 0), (0x0F, 0), (0x80, 0), (0xFF, 0)],
    1: [(0x00, 0), (0x00, 1), (0xFF, 0), (0xFF, 1), (0x0F, 0), (0x0F, 1)],
    2: [(0x00, 0), (0x01, 0), (0x0F, 0), (0x80, 0), (0xFF, 0)],
    3: [(0x00, 0), (0x00, 1), (0xFF, 0), (0xFF, 1), (0x0F, 0), (0x0F, 1)],
    4: [(0x00, 0), (0x01, 0), (0x0F, 0), (0x80, 0), (0xFF, 0)],
    5: [(0x00, 0), (0x01, 0), (0x0F, 0), (0x80, 0), (0xFF, 0)],
    6: [(0x00, 0), (0x01, 0), (0x0F, 0), (0x80, 0), (0xFF, 0)],
    7: [(0x00, 0), (0x01, 0), (0x0F, 0), (0x80, 0), (0xFF, 0)],
}


def gen_alu_vectors():
    vectors = []
    names = []
    sentinel = {"a": 0x11, "b": 0x22, "c": 0x33, "d": 0x44, "e": 0x55,
                "h": 0x66, "l": 0x77}
    for y in range(8):
        opname = ALU_NAMES[y]
        for z in range(8):
            op = 0x80 | (y << 3) | z
            if z == 6:
                for a, v, cin in ALU_VECTORS[y]:
                    init = dict(sentinel, a=a, f=flags(1, 1, 1, cin),
                                h=0xC8, l=0x20)
                    ra, rf = alu_ref(y, a, v, cin)
                    exp = {"a": ra, "f": rf}
                    vectors.append(make_vector([op], init, exp, mem_addr=0xC820,
                                               init_mem=v, exp_mem=v))
                    names.append(f"{opname} A,(HL) A=${a:02X} (HL)=${v:02X} C={cin}")
            elif z == 7:
                for a, cin in A_OPERAND_VECTORS[y]:
                    init = dict(sentinel, a=a, f=flags(1, 1, 1, cin))
                    ra, rf = alu_ref(y, a, a, cin)
                    vectors.append(make_vector([op], init, {"a": ra, "f": rf}))
                    names.append(f"{opname} A,A A=${a:02X} C={cin}")
            else:
                rname = REG_NAMES[z]
                for a, v, cin in ALU_VECTORS[y]:
                    init = dict(sentinel, a=a, f=flags(1, 1, 1, cin))
                    init[rname] = v
                    ra, rf = alu_ref(y, a, v, cin)
                    vectors.append(make_vector([op], init, {"a": ra, "f": rf}))
                    names.append(f"{opname} A,{rname.upper()} A=${a:02X} "
                                 f"{rname.upper()}=${v:02X} C={cin}")
        # immediate form
        for a, v, cin in ALU_VECTORS[y]:
            init = dict(sentinel, a=a, f=flags(1, 1, 1, cin))
            ra, rf = alu_ref(y, a, v, cin)
            op = 0xC6 + (y << 3)
            vectors.append(make_vector([op, v], init, {"a": ra, "f": rf}))
            names.append(f"{opname} A,${v:02X} A=${a:02X} C={cin}")
    return vectors, names


# ---------------------------------------------------------------------------
# CB vectors (all 256 CB opcodes)
# ---------------------------------------------------------------------------
def gen_cb_vectors():
    vectors = []
    names = []
    sentinel = {"a": 0x11, "b": 0x22, "c": 0x33, "d": 0x44, "e": 0x55,
                "h": 0x66, "l": 0x77}
    opnames_rot = ["RLC", "RRC", "RL", "RR", "SLA", "SRA", "SWAP", "SRL"]

    def emit(op, z, v, f_in, desc):
        r, f_out = cb_ref(op, v, f_in)
        if z == 6:
            init = dict(sentinel, h=0xC8, l=0x20, f=f_in)
            vectors.append(make_vector([0xCB, op], init, {"f": f_out},
                                       mem_addr=0xC820, init_mem=v, exp_mem=r))
        else:
            rname = REG_NAMES[z]
            init = dict(sentinel, f=f_in)
            init[rname] = v
            vectors.append(make_vector([0xCB, op], init,
                                       {rname: r, "f": f_out}))
        names.append(desc)

    for z in range(8):
        zname = "(HL)" if z == 6 else REG_NAMES[z].upper()
        for y in range(8):
            op = (y << 3) | z
            if y in (0, 1, 4, 5, 6, 7):
                for v in (0x00, 0x01, 0x80, 0x81, 0xFF, 0x55):
                    emit(op, z, v, 0xF0, f"{opnames_rot[y]} {zname} (${v:02X})")
            else:
                for v in (0x00, 0x80, 0x81, 0xFF):
                    for cin in (0, 1):
                        emit(op, z, v, flags(0, 1, 1, cin),
                             f"{opnames_rot[y]} {zname} (${v:02X}) C={cin}")
    for y in range(8):
        for z in range(8):
            op = 0x40 | (y << 3) | z
            zname = "(HL)" if z == 6 else REG_NAMES[z].upper()
            emit(op, z, 1 << y, 0x10,
                 f"BIT {y},{zname} set (${(1 << y):02X}) C=1")
            emit(op, z, 0xFF ^ (1 << y), 0x00,
                 f"BIT {y},{zname} clear (${(0xFF ^ (1 << y)):02X}) C=0")
    for y in range(8):
        for z in range(8):
            zname = "(HL)" if z == 6 else REG_NAMES[z].upper()
            op_res = 0x80 | (y << 3) | z
            emit(op_res, z, 0xFF, 0xF0, f"RES {y},{zname} ($FF)")
            emit(op_res, z, 0xA5, 0xF0, f"RES {y},{zname} ($A5)")
            op_set = 0xC0 | (y << 3) | z
            emit(op_set, z, 0x00, 0xF0, f"SET {y},{zname} ($00)")
            emit(op_set, z, 0xA5, 0xF0, f"SET {y},{zname} ($A5)")
    return vectors, names


# ---------------------------------------------------------------------------
# Exhaustive DAA ROM (all 256 A values x 8 N/H/C combinations)
# ---------------------------------------------------------------------------
def build_daa_rom():
    a = CAsm()
    emit_init(a)
    a.ld_de_l("daa_table")
    a.label("daa_loop")
    # copy F, A to C040/C041
    a.ld_a_de()
    a.ld_nn_a(0xC040)
    a.inc_de()
    a.ld_a_de()
    a.ld_nn_a(0xC041)
    a.inc_de()
    a.ld_sp_nn(0xC040)
    a.pop_af()
    a.daa()
    a.push_af()
    a.pop_bc()          # B = result A, C = result F
    a.ld_sp_nn(0xFFFE)
    a.ld_a_b()
    a.ld_nn_a(0xC047)   # keep actual result A safe across error recording
    # expected F then A from table
    a.ld_a_de()
    a.ld_nn_a(0xC044)
    a.inc_de()
    a.ld_a_de()
    a.ld_nn_a(0xC045)
    a.inc_de()
    # check F (field 1)
    a.ld_a_c()
    a.ld_nn_a(0xC046)
    a.ld_a_nn(0xC044)
    a.ld_hl_nn(0xC046)
    a.cp_hl()
    a.jr_z("daa_f_ok")
    # reload actual into B, expected remains in A
    a.ld_a_nn(0xC046)
    a.ld_b_a()
    a.ld_a_nn(0xC044)
    a.ld_c_n(1)
    a.call("re_record_error")
    a.label("daa_f_ok")
    # check A (field 0): actual result A was saved at C047
    a.ld_a_nn(0xC047)
    a.ld_nn_a(0xC046)
    a.ld_a_nn(0xC045)
    a.ld_hl_nn(0xC046)
    a.cp_hl()
    a.jr_z("daa_a_ok")
    a.ld_a_nn(0xC046)
    a.ld_b_a()
    a.ld_a_nn(0xC045)
    a.ld_c_n(0)
    a.call("re_record_error")
    a.label("daa_a_ok")
    emit_inc_u16(a, CASES, "daa_cases")
    emit_inc_u16(a, CASE_IDX, "daa_idx")
    a.ld_hl_l("daa_table_end")
    a.ld_a_h()
    a.cp_d()
    a.jr_nz("daa_loop")
    a.ld_a_l()
    a.cp_e()
    a.jr_nz("daa_loop")
    emit_finish(a)
    emit_record_error(a)
    a.label("daa_table")
    names = []
    for combo in range(8):
        f_in = ((combo & 4) << 4) | ((combo & 2) << 4) | ((combo & 1) << 4)
        # combo bits: N=4, H=2, C=1
        for av in range(256):
            _, f_out = daa_ref(av, f_in)
            ra, _ = daa_ref(av, f_in)
            a.db(f_in, av, f_out, ra)
            names.append(f"DAA A=${av:02X} F=${f_in:02X}")
    a.label("daa_table_end")
    code = a.link()
    rom = build_rom(32768, title="POLY CONFDAA", cart_type=0x00,
                    rom_size_code=0x00, ram_size_code=0x00, cgb_flag=0x00,
                    code=code, code_limit=0x8000)
    meta = {"kind": "standard", "model": False, "title": "POLY CONFDAA",
            "caseCount": len(names), "caseNames": names,
            "fields": ["A", "F"]}
    return rom, meta


# ---------------------------------------------------------------------------
# Documented bus-order table (Pan Docs / gbdev opcode table)
# kind: 0 read, 1 write, 2 internal; target is a symbolic address or None
# ---------------------------------------------------------------------------
R_, W_, N_ = 0, 1, 2
ILLEGAL_OPS = [0xD3, 0xDB, 0xDD, 0xE3, 0xE4, 0xEB, 0xEC, 0xED, 0xF4, 0xFC, 0xFD]


def _base_bus_ops(op, taken=True):
    pc, pc1, pc2 = "pc", "pc1", "pc2"
    if op == 0x00:
        return [(R_, pc)]
    if op in (0x01, 0x11, 0x21, 0x31):
        return [(R_, pc), (R_, pc1), (R_, pc2)]
    if op == 0x02:
        return [(R_, pc), (W_, "bc")]
    if op == 0x12:
        return [(R_, pc), (W_, "de")]
    if op in (0x22, 0x32):
        return [(R_, pc), (W_, "hl")]
    if op in (0x0A,):
        return [(R_, pc), (R_, "bc")]
    if op in (0x1A,):
        return [(R_, pc), (R_, "de")]
    if op in (0x2A, 0x3A):
        return [(R_, pc), (R_, "hl")]
    if op in (0x03, 0x13, 0x23, 0x33, 0x0B, 0x1B, 0x2B, 0x3B):
        return [(R_, pc), (N_, None)]
    if op in (0x04, 0x0C, 0x14, 0x1C, 0x24, 0x2C, 0x3C,
              0x05, 0x0D, 0x15, 0x1D, 0x25, 0x2D, 0x3D):
        return [(R_, pc)]
    if op in (0x34, 0x35):
        return [(R_, pc), (R_, "hl"), (W_, "hl")]
    if op in (0x06, 0x0E, 0x16, 0x1E, 0x26, 0x2E, 0x3E):
        return [(R_, pc), (R_, pc1)]
    if op == 0x36:
        return [(R_, pc), (R_, pc1), (W_, "hl")]
    if op == 0x08:
        return [(R_, pc), (R_, pc1), (R_, pc2), (W_, "imm16"), (W_, "imm16p1")]
    if op in (0x09, 0x19, 0x29, 0x39):
        return [(R_, pc), (N_, None)]
    if op in (0x07, 0x0F, 0x17, 0x1F, 0x27, 0x2F, 0x37, 0x3F):
        return [(R_, pc)]
    if op == 0x10:
        return [(R_, pc), (R_, pc1)]
    if op == 0x18:
        return [(R_, pc), (R_, pc1), (N_, None)]
    if op in (0x20, 0x28, 0x30, 0x38):
        return [(R_, pc), (R_, pc1)] + ([(N_, None)] if taken else [])
    if 0x40 <= op <= 0x7F:
        if op == 0x76:
            return [(R_, pc)]
        y, z = (op >> 3) & 7, op & 7
        if z == 6:
            return [(R_, pc), (R_, "hl")]
        if y == 6:
            return [(R_, pc), (W_, "hl")]
        return [(R_, pc)]
    if 0x80 <= op <= 0xBF:
        if (op & 7) == 6:
            return [(R_, pc), (R_, "hl")]
        return [(R_, pc)]
    if op in (0xC0, 0xC8, 0xD0, 0xD8):
        return [(R_, pc), (N_, None)] + ([(R_, "sp"), (R_, "sp1"), (N_, None)] if taken else [])
    if op in (0xC1, 0xD1, 0xE1, 0xF1):
        return [(R_, pc), (R_, "sp"), (R_, "sp1")]
    if op in (0xC2, 0xCA, 0xD2, 0xDA):
        return [(R_, pc), (R_, pc1), (R_, pc2)] + ([(N_, None)] if taken else [])
    if op == 0xC3:
        return [(R_, pc), (R_, pc1), (R_, pc2), (N_, None)]
    if op in (0xC4, 0xCC, 0xD4, 0xDC):
        ops = [(R_, pc), (R_, pc1), (R_, pc2)]
        if taken:
            ops += [(N_, None), (W_, "spm1"), (W_, "spm2")]
        return ops
    if op in (0xC5, 0xD5, 0xE5, 0xF5):
        return [(R_, pc), (N_, None), (W_, "spm1"), (W_, "spm2")]
    if op in (0xC6, 0xCE, 0xD6, 0xDE, 0xE6, 0xEE, 0xF6, 0xFE):
        return [(R_, pc), (R_, pc1)]
    if op in (0xC7, 0xCF, 0xD7, 0xDF, 0xE7, 0xEF, 0xF7, 0xFF):
        return [(R_, pc), (N_, None), (W_, "spm1"), (W_, "spm2")]
    if op == 0xC9:
        return [(R_, pc), (R_, "sp"), (R_, "sp1"), (N_, None)]
    if op == 0xD9:
        return [(R_, pc), (R_, "sp"), (R_, "sp1"), (N_, None)]
    if op == 0xCD:
        return [(R_, pc), (R_, pc1), (R_, pc2), (N_, None), (W_, "spm1"), (W_, "spm2")]
    if op == 0xE0:
        return [(R_, pc), (R_, pc1), (W_, "highimm")]
    if op == 0xF0:
        return [(R_, pc), (R_, pc1), (R_, "highimm")]
    if op == 0xE2:
        return [(R_, pc), (W_, "highc")]
    if op == 0xF2:
        return [(R_, pc), (R_, "highc")]
    if op == 0xE8:
        return [(R_, pc), (R_, pc1), (N_, None), (N_, None)]
    if op == 0xEA:
        return [(R_, pc), (R_, pc1), (R_, pc2), (W_, "imm16")]
    if op == 0xFA:
        return [(R_, pc), (R_, pc1), (R_, pc2), (R_, "imm16")]
    if op in (0xF3, 0xFB, 0xE9):
        return [(R_, pc)]
    if op == 0xF8:
        return [(R_, pc), (R_, pc1), (N_, None)]
    if op == 0xF9:
        return [(R_, pc), (N_, None)]
    raise AssertionError(f"no bus rule for 0x{op:02X}")


def _cb_bus_ops(cb):
    ops = [(R_, "pc"), (R_, "pc1")]
    x, z = cb >> 6, cb & 7
    if z == 6:
        if x == 1:
            ops.append((R_, "hl"))
        else:
            ops += [(R_, "hl"), (W_, "hl")]
    return ops


def _resolve_bus(ops, init):
    base = {"pc": 0xC100, "pc1": 0xC101, "pc2": 0xC102, "sp": TRACE_SP,
            "sp1": TRACE_SP + 1, "spm1": TRACE_SP - 1, "spm2": TRACE_SP - 2,
            "bc": (init["b"] << 8) | init["c"],
            "de": (init["d"] << 8) | init["e"],
            "hl": (init["h"] << 8) | init["l"],
            "highc": 0xFF00 | init["c"], "highimm": 0xFF80,
            "imm16": MEM, "imm16p1": MEM + 1}
    out = []
    for kind, sym in ops:
        addr = 0 if sym is None else base[sym]
        out.append([kind, addr])
    return out


def _trace_init_for(op, cb, taken):
    init = {"f": 0x00, "a": 0x11, "b": 0x22, "c": 0x33, "d": 0x44,
            "e": 0x55, "h": 0x66, "l": 0x77}
    if cb is not None:
        if (cb & 7) == 6:
            init["h"], init["l"] = 0xC8, 0x00
        return init
    if op == 0x02:
        init["b"], init["c"] = 0xC8, 0x00
    elif op == 0x12:
        init["d"], init["e"] = 0xC8, 0x00
    elif op in (0x22, 0x32, 0x2A, 0x3A, 0x34, 0x35, 0x36):
        init["h"], init["l"] = 0xC8, 0x00
    elif op == 0x0A:
        init["b"], init["c"] = 0xC8, 0x00
    elif op == 0x1A:
        init["d"], init["e"] = 0xC8, 0x00
    elif 0x40 <= op <= 0x7F and op != 0x76:
        if ((op >> 3) & 7) == 6 or (op & 7) == 6:
            init["h"], init["l"] = 0xC8, 0x00
    elif 0x80 <= op <= 0xBF:
        if (op & 7) == 6:
            init["h"], init["l"] = 0xC8, 0x00
    if op in (0xE2, 0xF2):
        init["c"] = 0x80
    if op == 0xE9:
        init["h"], init["l"] = 0xC1, 0x80
    if op == 0xF9:
        init["h"], init["l"] = 0xC3, 0x00
    nz_ops = (0x20, 0xC2, 0xC4, 0xC0)
    z_ops = (0x28, 0xCA, 0xCC, 0xC8)
    nc_ops = (0x30, 0xD2, 0xD4, 0xD0)
    c_ops = (0x38, 0xDA, 0xDC, 0xD8)
    if op in nz_ops + z_ops + nc_ops + c_ops:
        zf = 0x80 if op in z_ops else 0
        cf = 0x10 if op in c_ops else 0
        if taken:
            init["f"] = zf | cf
        else:
            init["f"] = (0x80 ^ zf if op in nz_ops + z_ops else 0) | \
                        (0x10 ^ cf if op in nc_ops + c_ops else 0)
    return init


def _trace_instr(op, cb, taken):
    """Returns (bytes, special) for the bus-trace target at 0xC100."""
    if cb is not None:
        return [0xCB, cb, 0x00], 0
    if op == 0x76:
        return [0x76, 0x00, 0x00], 1
    if op == 0x10:
        return [0x10, 0x00, 0x00], 0
    if op in (0x18, 0x20, 0x28, 0x30, 0x38):
        return [op, 0x7E], 0  # JR to 0xC180 (C102 + 0x7E)
    if op in (0xC2, 0xCA, 0xD2, 0xDA, 0xC3, 0xC4, 0xCC, 0xD4, 0xDC, 0xCD):
        return [op, 0x80, 0xC1], 0
    if op == 0x08 or op == 0xEA or op == 0xFA:
        return [op, MEM & 0xFF, MEM >> 8], 0
    if op in (0xE0, 0xF0):
        return [op, 0x80], 0
    if op == 0xE8 or op == 0xF8:
        return [op, 0x01], 0
    if op in (0x01, 0x11, 0x21, 0x31):
        return [op, 0x34, 0x12], 0
    if op in (0x06, 0x0E, 0x16, 0x1E, 0x26, 0x2E, 0x36, 0x3E,
              0xC6, 0xCE, 0xD6, 0xDE, 0xE6, 0xEE, 0xF6, 0xFE):
        return [op, 0xA5], 0
    return [op], 0


def build_trace_rom():
    a = CAsm()
    emit_init(a)
    # clear C800..C81F and C400..C401
    a.xor_a()
    a.ld_hl_nn(MEM)
    a.ld_b_n(0x20)
    a.label("tr_clr")
    a.ld_hl_inc_a()
    a.dec_b()
    a.jr_nz("tr_clr")
    # write trampoline bytes to C180 (jump over the inline data bytes)
    a.jr("tr_after_tramp")
    a.label("tramp_src")
    a.db(0x08)
    a.dw(0xC030)  # LD (C030),SP
    a.ld_sp_nn(STACK)
    a.db(0xC3)
    pos = len(a.buf)
    a.fixups.append((pos, "abs", "trace_continue"))
    a.dw(0)
    a.label("tr_after_tramp")
    a.ld_hl_l("tramp_src")
    a.ld_de_nn(TRAMP)
    a.ld_b_n(9)
    a.label("tr_copy_tramp")
    a.ld_a_hl_inc()
    a.ld_de_a()
    a.inc_de()
    a.dec_b()
    a.jr_nz("tr_copy_tramp")
    a.ld_hl_l("trace_table")
    a.ld_a_h()
    a.ld_nn_a(PTR + 1)
    a.ld_a_l()
    a.ld_nn_a(PTR)

    a.label("trace_case_loop")
    a.di()
    a.ld_a_nn(PTR + 1)
    a.ld_h_a()
    a.ld_a_nn(PTR)
    a.ld_l_a()
    # copy 16 bytes to BUF
    a.ld_de_nn(BUF)
    a.ld_b_n(16)
    a.label("tr_copy_entry")
    a.ld_a_hl_inc()
    a.ld_de_a()
    a.inc_de()
    a.dec_b()
    a.jr_nz("tr_copy_entry")
    a.ld_a_h()
    a.ld_nn_a(PTR + 1)
    a.ld_a_l()
    a.ld_nn_a(PTR)
    # instr bytes to C100..C102
    for i in range(3):
        a.ld_a_nn(BUF + i)
        a.ld_nn_a(CODE + i)
    # JP TRAMP placed at C100 + len
    a.ld_a_nn(BUF + 3)
    a.ld_l_a()
    a.ld_h_n(0x00)
    a.ld_de_nn(CODE)
    a.add_hl_de()
    a.ld_a_n(0xC3)
    a.db(0x77)  # LD (HL),A
    a.inc_hl()
    a.ld_a_n(TRAMP & 0xFF)
    a.db(0x77)
    a.inc_hl()
    a.ld_a_n(TRAMP >> 8)
    a.db(0x77)
    # stack target TRAMP at C400/C401
    a.ld_a_n(TRAMP & 0xFF)
    a.ld_nn_a(TRACE_SP)
    a.ld_a_n(TRAMP >> 8)
    a.ld_nn_a(TRACE_SP + 1)
    # clear IE/IF every case; special sets both pending
    a.xor_a()
    a.ld_nn_a(0xFFFF)
    a.ldh_to(0x0F)
    a.ld_a_nn(BUF + 12)
    a.cp_n(0)
    a.jr_z("tr_no_special")
    a.ld_a_n(0x04)
    a.ld_nn_a(0xFFFF)
    a.ldh_to(0x0F)
    a.label("tr_no_special")
    # load registers from BUF+4 (F,A,C,B,E,D,L,H)
    a.ld_sp_nn(BUF + 4)
    a.pop_af()
    a.pop_bc()
    a.pop_de()
    a.pop_hl()
    a.ld_sp_nn(TRACE_SP)
    a.db(0xC3)
    a.dw(CODE)

    a.label("trace_continue")
    emit_inc_u16(a, CASES, "tr_cases")
    emit_inc_u16(a, CASE_IDX, "tr_idx")
    a.ld_a_nn(PTR + 1)
    a.ld_h_a()
    a.ld_a_nn(PTR)
    a.ld_l_a()
    a.ld_de_l("trace_table_end")
    a.ld_a_h()
    a.cp_d()
    a.jp_nz("trace_case_loop")
    a.ld_a_l()
    a.cp_e()
    a.jp_nz("trace_case_loop")
    emit_finish(a)
    emit_record_error(a)

    # All non-illegal non-CB base opcodes plus both paths of conditionals,
    # then all 256 CB opcodes.
    base_ops = []
    for op in range(256):
        if op == 0xCB or op in ILLEGAL_OPS:
            continue
        if op in (0x20, 0x28, 0x30, 0x38, 0xC0, 0xC8, 0xD0, 0xD8,
                  0xC2, 0xCA, 0xD2, 0xDA, 0xC4, 0xCC, 0xD4, 0xDC):
            base_ops.append((op, True))
            base_ops.append((op, False))
        else:
            base_ops.append((op, True))
    entries = []
    names = []
    traces = []
    for op, taken in base_ops:
        init = _trace_init_for(op, None, taken)
        instr, special = _trace_instr(op, None, taken)
        ops = _base_bus_ops(op, taken)
        traces.append(_resolve_bus(ops, init))
        row = bytes(instr + [0] * (3 - len(instr))) + bytes([
            len(instr), init["f"], init["a"], init["c"], init["b"],
            init["e"], init["d"], init["l"], init["h"], special, 0, 0, 0])
        entries.append(row)
        names.append(f"{op:02X} {'taken' if taken else 'not-taken'}")
    for cb in range(256):
        init = _trace_init_for(0xCB, cb, True)
        instr, special = _trace_instr(0xCB, cb, True)
        traces.append(_resolve_bus(_cb_bus_ops(cb), init))
        row = bytes(instr + [0] * (3 - len(instr))) + bytes([
            len(instr), init["f"], init["a"], init["c"], init["b"],
            init["e"], init["d"], init["l"], init["h"], special, 0, 0, 0])
        entries.append(row)
        names.append(f"CB {cb:02X}")

    a.label("trace_table")
    for row in entries:
        for byte in row:
            a.db(byte)
    a.label("trace_table_end")
    code = a.link()
    rst_blobs = {}
    for vec in range(0, 0x40, 8):
        rst_blobs[vec] = bytes([0xC3, TRAMP & 0xFF, TRAMP >> 8])
    rom = build_rom(32768, title="POLY CONFBUS", cart_type=0x00,
                    rom_size_code=0x00, ram_size_code=0x00, cgb_flag=0x00,
                    code=code, code_limit=0x8000, extra=rst_blobs)
    meta = {"kind": "trace", "model": False, "title": "POLY CONFBUS",
            "caseCount": len(entries), "caseNames": names,
            "fields": ["trace"], "traces": traces}
    return rom, meta


# ---------------------------------------------------------------------------
# Branch / call / return / RST behaviour and timing (TIMA relative to NOPs)
# ---------------------------------------------------------------------------
COND_INFO = [
    # name, z_required, c_required, jr_op, jp_op, call_op, ret_op, rst_marker
    ("NZ", False, None, 0x20, 0xC2, 0xC4, 0xC0),
    ("Z", True, None, 0x28, 0xCA, 0xCC, 0xC8),
    ("NC", None, False, 0x30, 0xD2, 0xD4, 0xD0),
    ("C", None, True, 0x38, 0xDA, 0xDC, 0xD8),
]


def _cond_taken(cond_name, z, c):
    return {"NZ": not z, "Z": z, "NC": not c, "C": c}[cond_name]


def _measure_start(a):
    a.xor_a()
    a.ldh_to(0x07)
    a.xor_a()
    a.ldh_to(0x04)
    a.xor_a()
    a.ldh_to(0x05)
    a.ld_a_n(0x05)
    a.ldh_to(0x07)


def _measure_end(a, addr):
    a.ldh_from(0x05)
    a.ld_nn_a(addr)
    a.xor_a()
    a.ldh_to(0x07)


def build_branches_rom():
    a = CAsm()
    emit_init(a)
    names = []

    def begin(desc):
        cid = len(names)
        names.append(desc)
        emit_begin_case(a, cid, f"br{cid}")
        return cid, f"br{cid}"

    def expect_f(val, tag):
        emit_get_f_to_a(a)
        emit_expect_a(a, val, 1, tag + "_f")

    def expect_mem(addr, val, tag, field=0):
        emit_expect_mem(a, addr, val, field, tag + "_m")

    def cond_of(op):
        cond = op & 0x18
        return ["NZ", "Z", "NC", "C"][cond >> 3]

    def timed(desc, target, nops, setup=None):
        cid, tag = begin(desc)
        for run in (0, 1):
            _measure_start(a)
            if setup:
                setup(tag + f"_s{run}")
            if run == 0:
                target(tag + "_t")
            else:
                for _ in range(nops):
                    a.nop()
            _measure_end(a, 0xC020 if run == 0 else 0xC021)
        a.ld_a_nn(0xC021)
        a.ld_b_a()
        a.ld_a_nn(0xC020)
        a.ld_c_n(2)
        a.cp_b()
        a.jr_z(tag + "_tok")
        a.call("re_record_error")
        a.label(tag + "_tok")
        return cid

    # --- conditional JR/JP/CALL/RET: 4 conditions x 4 flag combinations ---
    for cname, _, _, jr_op, jp_op, call_op, ret_op in COND_INFO:
        for z in (0, 1):
            for cf in (0, 1):
                taken = _cond_taken(cname, z, cf)
                fval = (0x80 if z else 0) | (0x10 if cf else 0) | 0x60
                # JR cc,+2 skips LD A,1 when taken (A stays 0), else A=1
                cid, tag = begin(f"JR {cname} Z={z} C={cf} -> {'taken' if taken else 'not taken'}")
                emit_set_af(a, 0x00, fval)
                a.db(jr_op, 0x02)
                a.ld_a_n(1)
                a.ld_nn_a(0xC820)
                expect_f(fval, tag)
                expect_mem(0xC820, 0 if taken else 1, tag)
                # JP cc skips LD A,1 when taken (A stays 0), else A=1
                cid, tag = begin(f"JP {cname} Z={z} C={cf} -> {'taken' if taken else 'not taken'}")
                emit_set_af(a, 0x00, fval)
                jp_helpers = {"NZ": a.jp_nz, "Z": a.jp_z, "NC": a.jp_nc, "C": a.jp_c}
                jp_helpers[cname](tag + "_taken")
                a.ld_a_n(1)
                a.jr(tag + "_after")
                a.label(tag + "_taken")
                a.ld_a_n(0)
                a.label(tag + "_after")
                a.ld_nn_a(0xC820)
                expect_f(fval, tag)
                expect_mem(0xC820, 0 if taken else 1, tag)
                # CALL cc, stub sets marker 1 and returns
                cid, tag = begin(f"CALL {cname} Z={z} C={cf} -> {'taken' if taken else 'not taken'}")
                a.ld_a_n(0)
                a.ld_nn_a(0xC820)
                emit_set_af(a, 0x11, fval)
                call_helpers = {"NZ": a.call_nz, "Z": a.call_z, "NC": a.call_nc, "C": a.call_c}
                call_helpers[cname](tag + "_sub")
                a.jr(tag + "_after")
                a.label(tag + "_sub")
                a.ld_a_n(1)
                a.ld_nn_a(0xC820)
                a.ret()
                a.label(tag + "_after")
                expect_f(fval, tag)
                expect_mem(0xC820, 1 if taken else 0, tag)
                # RET cc inside a called routine
                cid, tag = begin(f"RET {cname} Z={z} C={cf} -> {'taken' if taken else 'not taken'}")
                a.ld_a_n(0)
                a.ld_nn_a(0xC820)
                emit_set_af(a, 0x11, fval)
                a.call(tag + "_routine")
                a.label(tag + "_back")
                expect_f(fval, tag)
                expect_mem(0xC820, 0 if taken else 1, tag)
                a.jr(tag + "_skip")
                a.label(tag + "_routine")
                a.db(ret_op)
                a.ld_a_n(1)
                a.ld_nn_a(0xC820)
                a.ret()
                a.label(tag + "_skip")

    # --- unconditional JR/JP/CALL/RET/JP HL/RST behaviour ---
    cid, tag = begin("JR e8 unconditional")
    emit_set_af(a, 0x11, 0x50)
    a.jr(tag + "_target")
    a.ld_a_n(0xEE)
    a.label(tag + "_target")
    expect_f(0x50, tag)
    a.ld_a_n(1)
    a.ld_nn_a(0xC820)
    expect_mem(0xC820, 1, tag)

    cid, tag = begin("JP a16 unconditional")
    emit_set_af(a, 0x11, 0x50)
    a.jp(tag + "_target")
    a.ld_a_n(0xEE)
    a.label(tag + "_target")
    expect_f(0x50, tag)
    a.ld_a_n(1)
    a.ld_nn_a(0xC820)
    expect_mem(0xC820, 1, tag)

    cid, tag = begin("CALL a16 / RET")
    a.ld_a_n(0)
    a.ld_nn_a(0xC820)
    emit_set_af(a, 0x11, 0x50)
    a.call(tag + "_sub")
    a.jr(tag + "_after")
    a.label(tag + "_sub")
    a.ld_a_n(7)
    a.ld_nn_a(0xC820)
    a.ret()
    a.label(tag + "_after")
    expect_f(0x50, tag)
    expect_mem(0xC820, 7, tag)

    cid, tag = begin("JP HL")
    a.ld_hl_l(tag + "_target")
    emit_set_af(a, 0x11, 0x50)
    a.jp_hl()
    a.ld_a_n(0xEE)
    a.ld_nn_a(0xC820)
    a.label(tag + "_target")
    expect_f(0x50, tag)
    a.ld_a_n(1)
    a.ld_nn_a(0xC820)
    expect_mem(0xC820, 1, tag)

    # RST vectors: each vector at v*8 holds LD A,marker; JP handler
    rst_ops = [0xC7, 0xCF, 0xD7, 0xDF, 0xE7, 0xEF, 0xF7, 0xFF]
    for idx, op in enumerate(rst_ops):
        cid, tag = begin(f"RST ${idx * 8:02X}")
        a.ld_a_n(0)
        a.ld_nn_a(0xC820)
        a.ld_sp_nn(STACK)
        rst_addr = a.pc() + 1
        a.db(op)
        a.label(tag + "_after")
        expect_mem(0xC820, idx + 1, tag)
        expect_mem(0xC822, (STACK - 2) & 0xFF, tag + "spl")
        expect_mem(0xC823, (STACK - 2) >> 8, tag + "sph")
        expect_mem(0xC824, rst_addr & 0xFF, tag + "relo")
        expect_mem(0xC825, rst_addr >> 8, tag + "rehi")
        a.ld_nn_sp(SNAP)
        expect_mem(SNAP, STACK & 0xFF, tag + "retl")
        expect_mem(SNAP + 1, STACK >> 8, tag + "reth")

    # --- timing: target repeated 8x compared to the same M-cycles of NOPs ---
    def rep(bytes_or_call, n=8):
        for _ in range(n):
            bytes_or_call()

    # JR unconditional: 8 x 3M = 24 NOPs
    timed("timing JR 8x (3M each)", lambda t: rep(lambda: a.db(0x18, 0x00)), 24)
    # JP unconditional to next: 8 x 4M = 32 NOPs
    def jp_chain(tag):
        for i in range(8):
            a.jp(f"{tag}_{i}")
            a.label(f"{tag}_{i}")
    timed("timing JP 8x (4M each)", jp_chain, 32)

    for cname, _, _, jr_op, jp_op, call_op, ret_op in COND_INFO:
        jp_helpers = {"NZ": a.jp_nz, "Z": a.jp_z, "NC": a.jp_nc, "C": a.jp_c}
        call_helpers = {"NZ": a.call_nz, "Z": a.call_z, "NC": a.call_nc, "C": a.call_c}

        def setup_taken(tag, cname=cname):
            f = 0x80 if cname in ("Z",) else (0x10 if cname in ("C",) else 0)
            emit_set_af(a, 0x11, f)

        def setup_not(tag, cname=cname):
            f = 0x80 if cname == "NZ" else (0x10 if cname == "NC" else 0)
            emit_set_af(a, 0x11, f)

        # JR taken / not taken (e8=0)
        timed(f"timing JR {cname} taken 8x (3M)",
              lambda t, op=jr_op: rep(lambda: a.db(op, 0x00)), 24, setup_taken)
        timed(f"timing JR {cname} not-taken 8x (2M)",
              lambda t, op=jr_op: rep(lambda: a.db(op, 0x00)), 16, setup_not)

        # JP taken / not taken
        def jp_taken(tag, cname=cname):
            fn = {"NZ": a.jp_nz, "Z": a.jp_z, "NC": a.jp_nc, "C": a.jp_c}[cname]
            for i in range(8):
                fn(f"{tag}_{i}")
                a.label(f"{tag}_{i}")
        timed(f"timing JP {cname} taken 8x (4M)", jp_taken, 32, setup_taken)
        timed(f"timing JP {cname} not-taken 8x (3M)", jp_taken, 24, setup_not)

        # CALL cc to shared RET stub: taken = 6M + RET 4M = 10M each
        def call_cc_loop(tag, cname=cname):
            fn = {"NZ": a.call_nz, "Z": a.call_z, "NC": a.call_nc, "C": a.call_c}[cname]
            for _ in range(8):
                fn("br_ret_stub")
        timed(f"timing CALL {cname} taken 8x (6M+4M)", call_cc_loop, 80, setup_taken)
        timed(f"timing CALL {cname} not-taken 8x (3M)", call_cc_loop, 24, setup_not)

        # RET cc routine: CALL 6M + RETcc taken 5M = 11M; not taken: CALL 6 +
        # RETcc 2 + RET 4 = 12M
        routine_labels = {}
        for variant in ("t", "n"):
            routine_labels[variant] = f"br_retcc_{cname}_{variant}"
        def ret_loop_t(tag, cname=cname):
            for _ in range(8):
                a.call(f"br_retcc_{cname}_t")
        def ret_loop_n(tag, cname=cname):
            for _ in range(8):
                a.call(f"br_retcc_{cname}_n")
        timed(f"timing RET {cname} taken 8x (6M+5M)", ret_loop_t, 88, setup_taken)
        timed(f"timing RET {cname} not-taken 8x (6M+2M+4M)", ret_loop_n, 96, setup_not)

    # unconditional CALL+RET: 8 x 10M = 80 NOPs
    timed("timing CALL 8x (6M+4M)",
          lambda t: rep(lambda: a.call("br_ret_stub")), 80)
    # RST $08: RST 4M + vector stub 6M + handler 29M = 39M x 8
    timed("timing RST $08 + RET 8x (39M)",
          lambda t: rep(lambda: a.db(0xCF)), 312)
    # JP HL: 8 x (LD HL,d16 3M + JP HL 1M) = 32 NOPs
    def jphl_loop(tag):
        for i in range(8):
            a.ld_hl_l(f"{tag}_{i}")
            a.jp_hl()
            a.label(f"{tag}_{i}")
    timed("timing LD HL + JP HL 8x (3M+1M)", jphl_loop, 32)

    emit_finish(a)
    emit_record_error(a)

    # shared RET stub and RET cc routines live outside the measured flow
    a.label("br_ret_stub")
    a.ret()
    for cname, _, _, _, _, _, ret_op in COND_INFO:
        a.label(f"br_retcc_{cname}_t")
        a.db(ret_op)
        a.ret()
        a.label(f"br_retcc_{cname}_n")
        a.db(ret_op)
        a.ret()
    # RST handler
    a.label("br_rst_handler")
    a.ld_nn_a(0xC820)
    a.ld_nn_sp(0xC822)
    a.ld_a_nn(0xDFFE)
    a.ld_nn_a(0xC824)
    a.ld_a_nn(0xDFFF)
    a.ld_nn_a(0xC825)
    a.ret()
    code = a.link()
    rst_blobs = {}
    for idx in range(8):
        target = a.labels["br_rst_handler"]
        rst_blobs[idx * 8] = bytes([0x3E, idx + 1, 0xC3, target & 0xFF, target >> 8])
    rom = build_rom(32768, title="POLY CONFBRA", cart_type=0x00,
                    rom_size_code=0x00, ram_size_code=0x00, cgb_flag=0x00,
                    code=code, code_limit=0x8000, extra=rst_blobs)
    meta = {"kind": "standard", "model": False, "title": "POLY CONFBRA",
            "caseCount": len(names), "caseNames": names,
            "fields": ["marker", "F", "TIMA"]}
    return rom, meta


# ---------------------------------------------------------------------------
# Stack, push/pop order, SP arithmetic and timing
# ---------------------------------------------------------------------------
STACK_FIELDS = ["A", "F", "SP_lo", "SP_hi", "HL_lo", "HL_hi", "TIMA"]


def build_stack_rom():
    a = CAsm()
    emit_init(a)
    names = []

    def begin(desc):
        cid = len(names)
        names.append(desc)
        emit_begin_case(a, cid, f"st{cid}")
        return cid, f"st{cid}"

    def restore_stack():
        a.ld_sp_nn(STACK)

    def save_f():
        # Capture F into C848 and restore A without touching flags.
        emit_get_f_to_a(a)
        a.ld_nn_a(0xC848)
        a.ld_a_b()

    # PUSH rr order and guard bytes
    for name, opfn, hi, lo in [
        ("BC", a.push_bc, "b", "c"), ("DE", a.push_de, "d", "e"),
        ("HL", a.push_hl, "h", "l"), ("AF", a.push_af, "a", "f"),
    ]:
        cid, tag = begin(f"PUSH {name} order/guard")
        a.ld_a_n(0xAA)
        a.ld_nn_a(0xCFFD)
        a.ld_nn_a(0xD000)
        a.ld_a_n(0x12)
        a.ld_b_n(0x34)
        a.ld_c_n(0x56)
        a.ld_d_n(0x78)
        a.ld_e_n(0x9A)
        a.ld_h_n(0xBC)
        a.ld_l_n(0xDE)
        if name == "AF":
            emit_set_af(a, 0x12, 0xB0)
        a.ld_sp_nn(0xD000)
        opfn()
        a.ld_nn_sp(SNAP)
        restore_stack()
        emit_expect_mem(a, SNAP, 0xFE, 2, tag + "_spl")
        emit_expect_mem(a, SNAP + 1, 0xCF, 3, tag + "_sph")
        if name == "BC":
            vlo, vhi = 0x56, 0x34
        elif name == "DE":
            vlo, vhi = 0x9A, 0x78
        elif name == "HL":
            vlo, vhi = 0xDE, 0xBC
        else:
            vlo, vhi = 0xB0, 0x12
        emit_expect_mem(a, 0xCFFE, vlo, 0, tag + "_lo")
        emit_expect_mem(a, 0xCFFF, vhi, 0, tag + "_hi")
        emit_expect_mem(a, 0xCFFD, 0xAA, 0, tag + "_g1")
        emit_expect_mem(a, 0xD000, 0xAA, 0, tag + "_g2")

    # POP rr order (D000 = low byte, D001 = high byte)
    for name, opfn, lo, hi, checks in [
        ("BC", a.pop_bc, 0x56, 0x34, [("c", 0x56), ("b", 0x34)]),
        ("DE", a.pop_de, 0x9A, 0x78, [("e", 0x9A), ("d", 0x78)]),
        ("HL", a.pop_hl, 0xDE, 0xBC, [("l", 0xDE), ("h", 0xBC)]),
    ]:
        cid, tag = begin(f"POP {name} order")
        a.ld_a_n(lo)
        a.ld_nn_a(0xD000)
        a.ld_a_n(hi)
        a.ld_nn_a(0xD001)
        a.ld_sp_nn(0xD000)
        opfn()
        a.ld_nn_sp(SNAP)
        restore_stack()
        for reg, val in checks:
            getattr(a, "ld_a_" + reg)()
            emit_expect_a(a, val, 0, tag + "_" + reg)
        emit_expect_mem(a, SNAP, 0x02, 2, tag + "_spl")
        emit_expect_mem(a, SNAP + 1, 0xD0, 3, tag + "_sph")

    # POP AF masks the low nibble of F
    cid, tag = begin("POP AF masks F low nibble")
    a.ld_a_n(0xFF)
    a.ld_nn_a(0xD000)
    a.ld_a_n(0x12)
    a.ld_nn_a(0xD001)
    a.ld_sp_nn(0xD000)
    a.pop_af()
    a.ld_nn_sp(SNAP)
    restore_stack()
    save_f()
    emit_expect_a(a, 0x12, 0, tag + "_a")
    emit_expect_mem(a, 0xC848, 0xF0, 1, tag + "_f")
    emit_expect_mem(a, SNAP, 0x02, 2, tag + "_spl")
    emit_expect_mem(a, SNAP + 1, 0xD0, 3, tag + "_sph")

    # LD (a16),SP
    cid, tag = begin("LD ($C830),SP")
    emit_set_af(a, 0x11, 0xB0)
    a.ld_sp_nn(0xD000)
    a.ld_nn_sp(0xC830)
    a.ld_nn_sp(SNAP)
    restore_stack()
    save_f()
    emit_expect_a(a, 0x11, 0, tag + "_a")
    emit_expect_mem(a, 0xC848, 0xB0, 1, tag + "_f")
    emit_expect_mem(a, 0xC830, 0x00, 2, tag + "_lo")
    emit_expect_mem(a, 0xC831, 0xD0, 3, tag + "_hi")
    emit_expect_mem(a, SNAP, 0x00, 2, tag + "_spl")
    emit_expect_mem(a, SNAP + 1, 0xD0, 3, tag + "_sph")

    # LD SP,d16 / INC SP / DEC SP / LD SP,HL
    cid, tag = begin("LD SP,$C123")
    emit_set_af(a, 0x11, 0xB0)
    a.ld_sp_nn(0xC123)
    a.ld_nn_sp(SNAP)
    restore_stack()
    save_f()
    emit_expect_a(a, 0x11, 0, tag + "_a")
    emit_expect_mem(a, 0xC848, 0xB0, 1, tag + "_f")
    emit_expect_mem(a, SNAP, 0x23, 2, tag + "_lo")
    emit_expect_mem(a, SNAP + 1, 0xC1, 3, tag + "_hi")

    cid, tag = begin("INC SP")
    emit_set_af(a, 0x11, 0xB0)
    a.ld_sp_nn(0xD000)
    a.inc_sp()
    a.ld_nn_sp(SNAP)
    restore_stack()
    save_f()
    emit_expect_a(a, 0x11, 0, tag + "_a")
    emit_expect_mem(a, 0xC848, 0xB0, 1, tag + "_f")
    emit_expect_mem(a, SNAP, 0x01, 2, tag + "_lo")
    emit_expect_mem(a, SNAP + 1, 0xD0, 3, tag + "_hi")

    cid, tag = begin("DEC SP wrap")
    emit_set_af(a, 0x11, 0xB0)
    a.ld_sp_nn(0xD000)
    a.dec_sp()
    a.ld_nn_sp(SNAP)
    restore_stack()
    save_f()
    emit_expect_a(a, 0x11, 0, tag + "_a")
    emit_expect_mem(a, 0xC848, 0xB0, 1, tag + "_f")
    emit_expect_mem(a, SNAP, 0xFF, 2, tag + "_lo")
    emit_expect_mem(a, SNAP + 1, 0xCF, 3, tag + "_hi")

    cid, tag = begin("LD SP,HL")
    emit_set_af(a, 0x11, 0xB0)
    a.ld_hl_nn(0xC123)
    a.db(0xF9)
    a.ld_nn_sp(SNAP)
    restore_stack()
    save_f()
    emit_expect_a(a, 0x11, 0, tag + "_a")
    emit_expect_mem(a, 0xC848, 0xB0, 1, tag + "_f")
    emit_expect_mem(a, SNAP, 0x23, 2, tag + "_lo")
    emit_expect_mem(a, SNAP + 1, 0xC1, 3, tag + "_hi")

    # ADD SP,e8
    sp_cases = [
        (0xD000, 0x00), (0xD000, 0x01), (0xD000, 0xFF), (0xD00F, 0x01),
        (0xD00F, 0x10), (0xD0FF, 0x01), (0xD0FF, 0xFF), (0xDFFF, 0x80),
        (0x0001, 0xFF), (0xFFFF, 0x01), (0xD000, 0x7F), (0xDF00, 0x7F),
    ]
    for sp, e8 in sp_cases:
        res, f_out = add_sp_ref(sp, e8, 0xFF)  # Z forced 0, N 0
        cid, tag = begin(f"ADD SP,${e8:02X} SP=${sp:04X}")
        a.ld_sp_nn(STACK)
        emit_set_af(a, 0x11, 0xF0)
        a.ld_sp_nn(sp)
        a.add_sp(e8)
        a.ld_nn_sp(SNAP)
        restore_stack()
        save_f()
        emit_expect_a(a, 0x11, 0, tag + "_a")
        emit_expect_mem(a, 0xC848, f_out, 1, tag + "_f")
        emit_expect_mem(a, SNAP, res & 0xFF, 2, tag + "_lo")
        emit_expect_mem(a, SNAP + 1, res >> 8, 3, tag + "_hi")

    # LD HL,SP+e8
    for sp, e8 in sp_cases:
        res, f_out = add_sp_ref(sp, e8, 0xFF)
        cid, tag = begin(f"LD HL,SP+${e8:02X} SP=${sp:04X}")
        a.ld_sp_nn(STACK)
        emit_set_af(a, 0x11, 0xF0)
        a.ld_sp_nn(sp)
        a.ld_hl_sp_plus(e8)
        a.ld_nn_sp(SNAP)
        restore_stack()
        save_f()
        emit_expect_a(a, 0x11, 0, tag + "_a")
        emit_expect_mem(a, 0xC848, f_out, 1, tag + "_f")
        a.ld_a_h()
        a.ld_nn_a(0xC840)
        a.ld_a_l()
        a.ld_nn_a(0xC841)
        emit_expect_mem(a, SNAP, sp & 0xFF, 2, tag + "_spl")
        emit_expect_mem(a, SNAP + 1, sp >> 8, 3, tag + "_sph")
        emit_expect_mem(a, 0xC840, res >> 8, 5, tag + "_hlh")
        emit_expect_mem(a, 0xC841, res & 0xFF, 4, tag + "_hll")

    # CALL pushed return address + SP
    cid, tag = begin("CALL pushes return address (high at SP-1, low at SP-2)")
    a.ld_sp_nn(0xD000)
    ret_addr = a.pc() + 3  # address after the CALL below
    a.call("st_call_target")
    a.label("st_call_back")
    restore_stack()
    emit_expect_mem(a, 0xC070, ret_addr & 0xFF, 0, tag + "_lo")
    emit_expect_mem(a, 0xC071, ret_addr >> 8, 0, tag + "_hi")
    emit_expect_mem(a, 0xC072, 0xFE, 2, tag + "_spl")
    emit_expect_mem(a, 0xC073, 0xCF, 3, tag + "_sph")

    # RST pushed return address + SP (RST $28 via vector JP)
    cid, tag = begin("RST pushes return address (high at SP-1, low at SP-2)")
    a.ld_sp_nn(0xD000)
    rst_addr = a.pc() + 1
    a.db(0xEF)  # RST $28
    a.label("st_rst_back")
    restore_stack()
    emit_expect_mem(a, 0xC070, rst_addr & 0xFF, 0, tag + "_lo")
    emit_expect_mem(a, 0xC071, rst_addr >> 8, 0, tag + "_hi")
    emit_expect_mem(a, 0xC072, 0xFE, 2, tag + "_spl")
    emit_expect_mem(a, 0xC073, 0xCF, 3, tag + "_sph")

    # timing pairs
    def timed(desc, target, nops, setup=None):
        cid, tag = begin(desc)
        for run in (0, 1):
            _measure_start(a)
            if setup:
                setup()
            if run == 0:
                target(tag + "_t")
            else:
                for _ in range(nops):
                    a.nop()
            _measure_end(a, 0xC020 if run == 0 else 0xC021)
        a.ld_a_nn(0xC021)
        a.ld_b_a()
        a.ld_a_nn(0xC020)
        a.ld_c_n(6)
        a.cp_b()
        a.jr_z(tag + "_tok")
        a.call("re_record_error")
        a.label(tag + "_tok")
        restore_stack()

    def set_sp_df00():
        a.ld_sp_nn(0xDF00)

    timed("timing PUSH BC 8x (4M)",
          lambda t: [a.push_bc() for _ in range(8)], 32, set_sp_df00)
    timed("timing POP BC 8x (3M)",
          lambda t: [a.pop_bc() for _ in range(8)], 24, set_sp_df00)
    timed("timing LD ($C860),SP 8x (5M)",
          lambda t: [a.ld_nn_sp(0xC860) for _ in range(8)], 40, set_sp_df00)
    timed("timing ADD SP,0 8x (4M)",
          lambda t: [a.add_sp(0) for _ in range(8)], 32, set_sp_df00)
    timed("timing LD HL,SP+0 8x (3M)",
          lambda t: [a.ld_hl_sp_plus(0) for _ in range(8)], 24, set_sp_df00)
    timed("timing LD SP,HL 8x (2M)",
          lambda t: [a.db(0xF9) for _ in range(8)], 16,
          lambda: a.ld_hl_nn(0xDF00))
    timed("timing LD SP,d16 8x (3M)",
          lambda t: [a.ld_sp_nn(0xDF00) for _ in range(8)], 24)
    timed("timing INC SP 8x (2M)",
          lambda t: [a.inc_sp() for _ in range(8)], 16, set_sp_df00)
    timed("timing DEC SP 8x (2M)",
          lambda t: [a.dec_sp() for _ in range(8)], 16, set_sp_df00)

    # deadline branch helper code
    emit_finish(a)
    emit_record_error(a)
    a.label("st_call_target")
    a.ld_nn_sp(0xC072)
    a.ld_a_nn(0xCFFE)
    a.ld_nn_a(0xC070)
    a.ld_a_nn(0xCFFF)
    a.ld_nn_a(0xC071)
    a.ret()
    a.label("st_rst_target")
    a.ld_nn_sp(0xC072)
    a.ld_a_nn(0xCFFE)
    a.ld_nn_a(0xC070)
    a.ld_a_nn(0xCFFF)
    a.ld_nn_a(0xC071)
    a.ret()
    code = a.link()
    rom = build_rom(32768, title="POLY CONFSTK", cart_type=0x00,
                    rom_size_code=0x00, ram_size_code=0x00, cgb_flag=0x00,
                    code=code, code_limit=0x8000,
                    extra={0x28: bytes([0xC3, a.labels["st_rst_target"] & 0xFF,
                                       a.labels["st_rst_target"] >> 8])})
    meta = {"kind": "standard", "model": False, "title": "POLY CONFSTK",
            "caseCount": len(names), "caseNames": names,
            "fields": STACK_FIELDS}
    return rom, meta


# ---------------------------------------------------------------------------
# Interrupt acknowledge timing and EI delay
# ---------------------------------------------------------------------------
INTERRUPT_FIELDS = ["count", "slot0", "slot1", "slot2", "slot3", "slot4",
                    "entryA", "earlyA", "id", "IF", "extra", "TIMA"]
ISR_BODY_CYCLES = 63  # documented M-cycles of the ISR body below


def _emit_interrupt_isr(a, label, bit, vid):
    """ISR body with documented 63 M-cycles and a read-modify-write of IF."""
    a.label(label)
    a.push_af()                # 4
    a.push_hl()                # 4
    a.ld_nn_a(0xC838)          # LD (C838),A  4  (A at entry)
    a.ld_a_n(vid)              # 2
    a.ld_nn_a(0xC839)          # 4
    a.ld_a_nn(0xC830)          # LD A,(C830)  4
    a.ld_nn_a(0xC831)          # 4
    a.ld_hl_nn(0xC840)         # 3
    a.inc_hl_mem()             # 3
    a.ld_a_hl()                # 2
    a.ld_hl_nn(0xC850)         # 3
    a.db(0x85)                 # ADD A,L      1
    a.db(0x6F)                 # LD L,A       1
    a.ld_a_nn(0xC839)          # 4
    a.ld_hl_a()                # LD (HL),A    2
    a.ldh_from(0x0F)           # LDH A,(0F)   3
    a.and_n(0x1F ^ (1 << bit))  # 2
    a.ldh_to(0x0F)             # 3
    a.pop_hl()                 # 3
    a.pop_af()                 # 3
    a.reti()                   # 4


def build_interrupts_rom():
    a = CAsm()
    emit_init(a)
    names = []

    def begin(desc):
        cid = len(names)
        names.append(desc)
        tag = f"in{cid}"
        emit_begin_case(a, cid, tag)
        return cid, tag

    def clear_range(tag):
        a.xor_a()
        a.ld_hl_nn(0xC830)
        a.ld_b_n(0x30)
        a.label(tag + "_clr")
        a.ld_hl_inc_a()
        a.dec_b()
        a.jr_nz(tag + "_clr")

    def clear_irq():
        a.di()
        a.xor_a()
        a.ldh_to(0x0F)
        a.ld_nn_a(0xFFFF)

    # --- priority chain: IE = IF = 0x1F, lowest bit first ---
    cid, tag = begin("priority chain IE=IF=$1F -> VBlank,STAT,Timer,Serial,Joypad")
    clear_range(tag)
    a.di()
    a.ld_a_n(0x1F)
    a.ldh_to(0x0F)
    a.ld_a_n(0x1F)
    a.ld_nn_a(0xFFFF)
    a.ei()
    a.nop()
    for _ in range(8):
        a.nop()
    a.di()
    emit_expect_mem(a, 0xC840, 5, 0, tag + "_cnt")
    for i in range(5):
        emit_expect_mem(a, 0xC851 + i, i + 1, 1 + i, tag + f"_slot{i}")
    emit_expect_mem(a, 0xC850, 0, 10, tag + "_unused")
    a.ldh_from(0x0F)
    a.and_n(0x1F)
    emit_expect_a(a, 0, 9, tag + "_if")
    clear_irq()

    # --- EI delay: instruction after EI runs before the interrupt ---
    cid, tag = begin("EI delay: LD A,$77 executes before IRQ (A logged, marker 0)")
    clear_range(tag)
    a.di()
    a.ld_a_n(0x04)
    a.ldh_to(0x0F)
    a.ld_a_n(0x04)
    a.ld_nn_a(0xFFFF)
    a.ei()
    a.ld_a_n(0x77)
    a.ld_nn_a(0xC830)
    a.nop()
    a.nop()
    a.di()
    emit_expect_mem(a, 0xC840, 1, 0, tag + "_cnt")
    emit_expect_mem(a, 0xC851, 3, 1, tag + "_slot")
    emit_expect_mem(a, 0xC838, 0x77, 6, tag + "_entryA")
    emit_expect_mem(a, 0xC831, 0x00, 7, tag + "_earlyA")
    emit_expect_mem(a, 0xC839, 3, 8, tag + "_id")
    emit_expect_mem(a, 0xC830, 0x77, 10, tag + "_marker")
    a.ldh_from(0x0F)
    a.and_n(0x1F)
    emit_expect_a(a, 0, 9, tag + "_if")
    clear_irq()

    # --- EI;DI cancels the delayed enable ---
    cid, tag = begin("EI;DI cancels enable (pending IRQ stays unserviced)")
    clear_range(tag)
    a.di()
    a.xor_a()
    a.ldh_to(0x0F)
    a.ld_a_n(0x04)
    a.ld_nn_a(0xFFFF)
    a.ld_a_n(0x04)
    a.ldh_to(0x0F)
    a.ei()
    a.di()
    a.nop()
    a.nop()
    a.di()
    emit_expect_mem(a, 0xC840, 0, 0, tag + "_cnt")
    emit_expect_mem(a, 0xC851, 0, 1, tag + "_slot")
    a.ldh_from(0x0F)
    a.and_n(0x1F)
    emit_expect_a(a, 0x04, 9, tag + "_if")
    clear_irq()

    # --- interrupt dispatch + ISR timing: 86M vs 86 NOPs per block, 8x ---
    cid, tag = begin("IRQ timing: dispatch 5M + vector JP 4M + ISR 63M vs NOPs (8x)")
    clear_range(tag)
    clear_irq()
    _measure_start(a)
    for _ in range(8):
        a.di()
        a.ld_a_n(0x04)
        a.ldh_to(0x0F)
        a.ld_a_n(0x04)
        a.ld_nn_a(0xFFFF)
        a.ei()
        a.nop()
        a.nop()  # dispatch happens BEFORE this NOP, so the M1 probe is not DI
    _measure_end(a, 0xC020)
    clear_irq()
    _measure_start(a)
    for _ in range(8):
        a.di()
        a.ld_a_n(0x04)
        a.ldh_to(0x0F)
        a.ld_a_n(0x00)
        a.ld_nn_a(0xFFFF)
        a.ei()
        a.nop()
        a.nop()
        for _ in range(5 + 4 + ISR_BODY_CYCLES):
            a.nop()
    _measure_end(a, 0xC021)
    clear_irq()
    # compare baseline TIMA (C021, expected) with target TIMA (C020, actual)
    a.ld_a_nn(0xC021)
    a.ld_nn_a(0xC022)
    a.ld_a_nn(0xC020)
    a.ld_nn_a(0xC023)
    a.ld_a_nn(0xC023)
    a.ld_b_a()
    a.ld_a_nn(0xC022)
    a.ld_c_n(11)
    a.cp_b()
    a.jr_z(tag + "_tok")
    a.call("re_record_error")
    a.label(tag + "_tok")

    emit_finish(a)
    emit_record_error(a)
    for bit in range(5):
        _emit_interrupt_isr(a, f"isr_v{bit}", bit, bit + 1)
    code = a.link()
    extra = {}
    for bit in range(5):
        target = a.labels[f"isr_v{bit}"]
        extra[0x40 + bit * 8] = bytes([0xC3, target & 0xFF, target >> 8])
    rom = build_rom(32768, title="POLY CONFINT", cart_type=0x00,
                    rom_size_code=0x00, ram_size_code=0x00, cgb_flag=0x00,
                    code=code, code_limit=0x8000, extra=extra)
    meta = {"kind": "standard", "model": False, "title": "POLY CONFINT",
            "caseCount": len(names), "caseNames": names,
            "fields": INTERRUPT_FIELDS}
    return rom, meta


# ---------------------------------------------------------------------------
# HALT cases (DMG, documented) and low-power STOP wake by joypad
# ---------------------------------------------------------------------------
HALT_FIELDS = ["B", "count", "IF", "A", "F", "SP_lo", "SP_hi"]


def build_halt_stop_rom():
    a = CAsm()
    emit_init(a)
    names = []

    def begin(desc):
        cid = len(names)
        names.append(desc)
        tag = f"hl{cid}"
        emit_begin_case(a, cid, tag)
        return cid, tag

    # --- HALT bug: IME=0, pending IRQ, next instruction executes twice ---
    cid, tag = begin("HALT bug: IME=0 + pending IRQ -> next opcode read twice (B=2)")
    a.di()
    a.xor_a()
    a.ld_nn_a(0xC840)
    a.ld_nn_a(0xC83F)
    a.ld_a_n(0x04)
    a.ldh_to(0x0F)
    a.ld_a_n(0x04)
    a.ld_nn_a(0xFFFF)
    a.ld_b_n(0)
    a.halt()
    a.inc_b()
    a.ld_a_b()
    emit_expect_a(a, 2, 0, tag + "_b")
    emit_expect_mem(a, 0xC840, 0, 1, tag + "_cnt")
    a.ldh_from(0x0F)
    a.and_n(0x1F)
    emit_expect_a(a, 0x04, 2, tag + "_if")
    a.di()
    a.xor_a()
    a.ldh_to(0x0F)
    a.ld_nn_a(0xFFFF)
    a.ldh_to(0x07)

    # --- HALT, IME=0, wake by timer without ISR ---
    cid, tag = begin("HALT wake IME=0 via Timer IF (no ISR, next insn once)")
    a.di()
    a.xor_a()
    a.ldh_to(0x0F)
    a.ld_nn_a(0xFFFF)
    a.ld_nn_a(0xC840)
    a.ld_nn_a(0xC83F)
    a.ld_a_n(0x04)
    a.ld_nn_a(0xFFFF)
    a.ld_a_n(0xFE)
    a.ldh_to(0x05)
    a.ld_a_n(0x05)
    a.ldh_to(0x07)
    a.ld_b_n(0)
    a.halt()
    a.inc_b()
    a.di()
    a.xor_a()
    a.ldh_to(0x07)
    a.ld_a_b()
    emit_expect_a(a, 1, 0, tag + "_b")
    emit_expect_mem(a, 0xC840, 0, 1, tag + "_cnt")
    a.ldh_from(0x0F)
    a.and_n(0x1F)
    emit_expect_a(a, 0x04, 2, tag + "_if")
    a.xor_a()
    a.ldh_to(0x0F)
    a.ld_nn_a(0xFFFF)

    # --- HALT, IME=1, wake by timer -> ISR returns after HALT ---
    cid, tag = begin("HALT wake IME=1 via Timer -> ISR, return to insn after HALT")
    a.di()
    a.xor_a()
    a.ldh_to(0x0F)
    a.ld_nn_a(0xFFFF)
    a.ld_nn_a(0xC840)
    a.ld_nn_a(0xC83F)
    a.ld_a_n(0x04)
    a.ld_nn_a(0xFFFF)
    a.ld_a_n(0xFD)
    a.ldh_to(0x05)
    a.ld_a_n(0x05)
    a.ldh_to(0x07)
    a.ei()
    a.ld_b_n(0)
    a.halt()
    a.inc_b()
    a.di()
    a.xor_a()
    a.ldh_to(0x07)
    a.ld_a_b()
    emit_expect_a(a, 1, 0, tag + "_b")
    emit_expect_mem(a, 0xC840, 1, 1, tag + "_cnt")
    a.ldh_from(0x0F)
    a.and_n(0x1F)
    emit_expect_a(a, 0, 2, tag + "_if")
    a.xor_a()
    a.ldh_to(0x0F)
    a.ld_nn_a(0xFFFF)

    # --- EI;HALT with pending IRQ: rewind PC, dispatch, handler skips HALT ---
    cid, tag = begin("EI;HALT with pending IRQ: PC rewind, IRQ taken, return to HALT+1")
    a.di()
    a.xor_a()
    a.ldh_to(0x0F)
    a.ld_nn_a(0xFFFF)
    a.ld_nn_a(0xC840)
    a.ld_a_n(1)
    a.ld_nn_a(0xC83F)
    a.ld_a_n(0x04)
    a.ld_nn_a(0xFFFF)
    a.ld_a_n(0x04)
    a.ldh_to(0x0F)
    a.ld_b_n(0)
    a.ei()
    a.halt()
    a.inc_b()
    a.di()
    a.xor_a()
    a.ld_nn_a(0xC83F)
    a.ld_a_b()
    emit_expect_a(a, 1, 0, tag + "_b")
    emit_expect_mem(a, 0xC840, 1, 1, tag + "_cnt")
    a.ldh_from(0x0F)
    a.and_n(0x1F)
    emit_expect_a(a, 0, 2, tag + "_if")
    a.xor_a()
    a.ldh_to(0x0F)
    a.ld_nn_a(0xFFFF)

    emit_finish(a)
    emit_record_error(a)
    a.label("halt_isr")
    a.push_af()
    a.push_hl()
    a.ld_a_nn(0xC83F)
    a.or_a()
    a.jr_z("halt_no_skip")
    a.ld_hl_sp_plus(4)
    a.inc_hl_mem()  # increment low byte of stacked return address
    a.label("halt_no_skip")
    a.ld_hl_nn(0xC840)
    a.inc_hl_mem()
    a.ldh_from(0x0F)
    a.and_n(0x1B)
    a.ldh_to(0x0F)
    a.pop_hl()
    a.pop_af()
    a.reti()
    code = a.link()
    target = a.labels["halt_isr"]
    extra = {0x50: bytes([0xC3, target & 0xFF, target >> 8])}
    rom = build_rom(32768, title="POLY CONFHALT", cart_type=0x00,
                    rom_size_code=0x00, ram_size_code=0x00, cgb_flag=0x00,
                    code=code, code_limit=0x8000, extra=extra)
    meta = {"kind": "standard", "model": False, "title": "POLY CONFHALT",
            "caseCount": len(names), "caseNames": names,
            "fields": HALT_FIELDS}
    return rom, meta


STOP_FIELDS = ["preDIV_nonzero", "DIV_after", "L", "H", "E", "D", "C", "B",
               "F", "A", "SP_lo", "SP_hi", "IF_joypad"]


def build_stop_rom():
    a = CAsm()
    emit_init(a)
    names = ["STOP 0: DIV reset, joypad A wake, regs/F/SP preserved"]
    emit_begin_case(a, 0, "stp0")
    # wait until DIV is non-zero
    a.ld_b_n(0)
    a.label("stp_div_wait")
    a.ldh_from(0x04)
    a.or_a()
    a.jr_nz("stp_div_ok")
    a.dec_b()
    a.jr_nz("stp_div_wait")
    a.label("stp_div_ok")
    a.ld_nn_a(0xC020)
    emit_set_af(a, 0x5A, 0xB0)
    a.ld_bc_nn(0x1234)
    a.ld_de_nn(0x5678)
    a.ld_hl_nn(0x9ABC)
    a.ld_sp_nn(STACK)
    a.db(0x10, 0x00)  # STOP 0: test harness presses A while STOPPED
    # saved state right after wake (before any read clobbers A)
    a.ld_nn_sp(0xC022)
    a.push_af()
    a.push_bc()
    a.push_de()
    a.push_hl()
    a.ld_sp_nn(STACK)
    # DIV after wake, IF joypad flag
    a.ldh_from(0x04)
    a.ld_nn_a(0xC021)
    a.ldh_from(0x0F)
    a.and_n(0x1F)
    a.ld_nn_a(0xC024)
    # pre-stop DIV was non-zero
    a.ld_a_nn(0xC020)
    a.or_a()
    a.jr_nz("stp_pre_ok")
    a.ld_b_a()
    a.ld_a_n(1)
    a.ld_c_n(0)
    a.call("re_record_error")
    a.label("stp_pre_ok")
    emit_expect_mem(a, 0xC021, 0x00, 1, "stp_div_after")
    emit_expect_mem(a, 0xDFF8, 0xBC, 2, "stp_l")
    emit_expect_mem(a, 0xDFF9, 0x9A, 3, "stp_h")
    emit_expect_mem(a, 0xDFFA, 0x78, 4, "stp_e")
    emit_expect_mem(a, 0xDFFB, 0x56, 5, "stp_d")
    emit_expect_mem(a, 0xDFFC, 0x34, 6, "stp_c")
    emit_expect_mem(a, 0xDFFD, 0x12, 7, "stp_b")
    emit_expect_mem(a, 0xDFFE, 0xB0, 8, "stp_f")
    emit_expect_mem(a, 0xDFFF, 0x5A, 9, "stp_a")
    emit_expect_mem(a, 0xC022, 0x00, 10, "stp_spl")
    emit_expect_mem(a, 0xC023, 0xE0, 11, "stp_sph")
    emit_expect_mem(a, 0xC024, 0x10, 12, "stp_if")
    emit_finish(a)
    emit_record_error(a)
    code = a.link()
    rom = build_rom(32768, title="POLY CONFSTP", cart_type=0x00,
                    rom_size_code=0x00, ram_size_code=0x00, cgb_flag=0x00,
                    code=code, code_limit=0x8000)
    meta = {"kind": "stop", "model": False, "title": "POLY CONFSTP",
            "caseCount": len(names), "caseNames": names,
            "fields": STOP_FIELDS}
    return rom, meta


# ---------------------------------------------------------------------------
# Illegal opcodes (model: SameBoy/Pan Docs undefined opcode lock)
# ---------------------------------------------------------------------------
ILLEGAL_MODEL_SOURCE = (
    "MODEL: Pan Docs calls $D3/$DB/$DD/$E3/$E4/$EB/$EC/$ED/$F4/$FC/$FD undefined "
    "opcodes and says they hard-lock the CPU until power-off; the decode ROM "
    "never fetches again (sonoSooS, linked from Pan Docs). gbdev's opcode table "
    "gives 1 byte / 4 T (the fetch). The model keeps that fetch and parks the "
    "CPU: every later step is 1 internal M-cycle (4 T), no bus access, no IRQ "
    "acceptance. Unlike SameBoy ill() (clears IE and halts) and Mesen InvalidOp "
    "(writes IE=0 to $FFFF and halts), IE/IF, IME/EI and all registers stay "
    "unchanged. The 4 T per wedged step is a model value (the cycle count of "
    "the wedge is not measurable on silicon; README round 40, rechecked round "
    "42: no source measures the wedge cycle count, so the 4 T step stays an "
    "own model value)."
)


def build_illegal_rom():
    a = CAsm()
    emit_init(a)
    a.ld_a_n(0x11)
    a.ld_nn_a(MARKER)
    a.ld_a_nn(0xC0F0)
    a.ld_e_a()
    a.ld_d_n(0)
    a.ld_hl_l("ill_table")
    a.db(0x19)  # ADD HL,DE
    a.jp_hl()
    a.label("ill_table")
    for op in ILLEGAL_OPS:
        a.db(op)
    code = a.link()
    rom = build_rom(32768, title="POLY CONFILL", cart_type=0x00,
                    rom_size_code=0x00, ram_size_code=0x00, cgb_flag=0x00,
                    code=code, code_limit=0x8000)
    meta = {"kind": "illegal", "model": False, "title": "POLY CONFILL",
            "caseCount": len(ILLEGAL_OPS),
            "caseNames": [f"Undefined opcode ${op:02X}" for op in ILLEGAL_OPS],
            "fields": ["marker", "errors", "version"],
            "selectors": list(ILLEGAL_OPS),
            "modelSource": ILLEGAL_MODEL_SOURCE}
    return rom, meta


# ---------------------------------------------------------------------------
# CGB model-value ROMs (not green: reported as MODEL)
# ---------------------------------------------------------------------------
CGB_HALT_MODEL_SOURCE = (
    "MODEL: CGB HALT interrupt wake with IME=1 adds +1 M-cycle (24 T-cycles total: "
    "1 wake M-cycle + M1 read + 4 dispatch M-cycles) vs 20 T-cycles on DMG. No "
    "primary source gives a CGB-specific +4 T delay: Mooneye "
    "halt_ime1_timing2-GS only reports pass/fail (DMG/MGB/SGB/SGB2 pass, "
    "CGB/AGB/AGS fail); TCAGBD 3.4 documents 20 T dispatch + 4 T extra in "
    "HALT mode (same rule on all models); SameBoy GB_cpu_run uses a 4 T "
    "halted step on CGB vs a 2+2 T centered sample on DMG; Mesen "
    "GbCpu::ProcessNextCycleStart checks IRQ before ExecCpuCycle on CGB and "
    "after 1 master cycle on DMG. Round 42 recheck found no source with a "
    "measured exact CGB T-cycle count; the +1 M-cycle (24 T) stays a "
    "PolyCore model value (README round 42)."
)


def build_cgb_halt_rom():
    a = CAsm()
    emit_init(a)
    emit_begin_case(a, 0, "cgh")
    a.xor_a()
    a.ld_nn_a(0xC800)
    a.ld_nn_a(0xC801)
    a.ld_a_n(0x04)
    a.ld_nn_a(0xFFFF)
    a.xor_a()
    a.ldh_to(0x0F)
    a.di()
    a.ei()
    a.nop()
    a.halt()
    a.ld_a_n(1)
    a.ld_nn_a(0xC801)
    emit_finish(a)
    a.label("cgbhalt_isr")
    a.ld_hl_nn(0xC800)
    a.inc_hl_mem()
    a.ldh_from(0x0F)
    a.and_n(0x1B)
    a.ldh_to(0x0F)
    a.reti()
    code = a.link()
    target = a.labels["cgbhalt_isr"]
    extra = {0x50: bytes([0xC3, target & 0xFF, target >> 8])}
    rom = build_rom(32768, title="POLY CONFCGH", cart_type=0x00,
                    rom_size_code=0x00, ram_size_code=0x00, cgb_flag=0x80,
                    code=code, code_limit=0x8000, extra=extra)
    meta = {"kind": "cgbhalt", "model": False, "title": "POLY CONFCGH",
            "caseCount": 1, "caseNames": ["CGB HALT wake +1M (24T)"],
            "fields": ["cycles", "C800", "C801", "marker", "errors"],
            "modelSource": CGB_HALT_MODEL_SOURCE}
    return rom, meta


CGB_STOP_MODEL_SOURCE = (
    "MODEL: CGB STOP with pending IF&IE, IME=0 and KEY1.0=1 (speed switch "
    "requested) follows the SameBoy stop() path: 1-byte STOP (padding not "
    "fetched, later executed as the next opcode), DIV reset, speed flips, KEY1 "
    "clears, no pause, pending IRQ not dispatched. Pan Docs STOP chart calls "
    "this combination non-deterministic ('glitches'); the deterministic "
    "no-speed-switch pending path (KEY1.0=0) is pinned in C++ (round 40). "
    "Round 42 recheck confirmed SameBoy sm83_cpu.c stop()/gb.c STOP path "
    "(1-byte STOP, DIV reset, speed flip, KEY1 clear, no pause, padding as "
    "next opcode) and Pan Docs 'glitches non-deterministically'; no "
    "deterministic hardware target exists, so it stays an own model value "
    "(README round 42)."
)


def build_cgb_stop_rom():
    a = CAsm()
    emit_init(a)
    emit_begin_case(a, 0, "cgs")
    a.ld_a_n(0x04)
    a.ldh_to(0x0F)
    a.ld_a_n(0x04)
    a.ld_nn_a(0xFFFF)
    a.di()
    a.ld_a_n(0x01)
    a.ldh_to(0x4D)
    a.db(0x10, 0x00)  # SameBoy path: 1-byte STOP, padding pending at PC
    a.ldh_from(0x4D)
    a.and_n(0x81)
    a.ld_nn_a(0xC020)
    a.ldh_from(0x04)
    a.ld_nn_a(0xC021)
    a.ldh_from(0x0F)
    a.and_n(0x1F)
    a.ld_nn_a(0xC022)
    emit_expect_mem(a, 0xC020, 0x80, 0, "cgs_key1")
    emit_expect_mem(a, 0xC021, 0x00, 1, "cgs_div")
    emit_expect_mem(a, 0xC022, 0x04, 2, "cgs_if")
    a.xor_a()
    a.ldh_to(0x0F)
    a.ld_nn_a(0xFFFF)
    a.ldh_to(0x07)
    a.di()
    emit_finish(a)
    emit_record_error(a)
    code = a.link()
    rom = build_rom(32768, title="POLY CONFCGS", cart_type=0x00,
                    rom_size_code=0x00, ram_size_code=0x00, cgb_flag=0x80,
                    code=code, code_limit=0x8000)
    meta = {"kind": "standard", "model": False, "title": "POLY CONFCGS",
            "caseCount": 1,
            "caseNames": ["CGB STOP pending IF&IE, IME=0 (SameBoy path)"],
            "fields": ["KEY1"],
            "modelSource": CGB_STOP_MODEL_SOURCE}
    return rom, meta


# ---------------------------------------------------------------------------
# APU model-value threshold ROMs (round 46)
# ---------------------------------------------------------------------------
# These ROMs do not compare single register values; they drive the APU and
# the conformance runner checks the generated 44.1 kHz PCM against threshold
# bands. The bands are derived from the documented model values in apu.hpp:
#   LPF: one RC pole, first-order response gain 1/sqrt(1+(f/fc)^2) with
#        fc = 33 kHz (DMG, kLpfCutoffDmgHz) and fc = 24 kHz (CGB,
#        kLpfCutoffCgbHz). No primary source gives these corners (GBSOUND
#        only says "above 22050 Hz?", schematics lack the load), so they are
#        MODEL VALUES. A 16384 Hz square wave (freq 0x7F8) is measured: the
#        expected RMS with full volume is ~6889 (DMG) and ~6202 (CGB), and
#        the CGB output is clearly quieter than DMG at the same tone.
#   DAC fade: kDacFadeCycles = 1024 base clocks (Pan Docs says the fade is
#        non-deterministic/model-dependent, SameBoy 20000, Mesen 25000). A
#        constant CH3 level is switched off; the HPF output pulse peaks about
#        1024 / (4194304/44100) = 10.77 samples after DAC-off. MODEL VALUE.
APU_READY = 0xC0FF  # ROM writes 0xC0 after APU setup; runner clears audio

APU_LPF_MODEL_SOURCE = (
    "MODEL: APU low-pass corner values kLpfCutoffDmgHz = 33 kHz and "
    "kLpfCutoffCgbHz = 24 kHz are PolyCore model values (apu.hpp). Sources: "
    "GBSOUND.txt says only 'a lowpass filter with a cutoff somewhere above "
    "22050hz?'; DMG-CPU-06/MGB-CPU schematics show 47 nF output capacitors "
    "with 510 ohm series resistors but no documented amplifier output "
    "impedance/load, so the pole cannot be computed; holycater's 96 kHz "
    "capture still measures DMG pulse tones up to 32.765 kHz. Threshold check: "
    "a 16384 Hz square wave must have the first-order RC RMS (~6889 DMG, "
    "~6202 CGB at full volume) inside the manifest band, and DMG must be "
    "louder than CGB at that frequency."
)

APU_DAC_FADE_MODEL_SOURCE = (
    "MODEL: APU DAC-off fade kDacFadeCycles = 1024 base clocks is a PolyCore "
    "model value (apu.hpp). Pan Docs says the fade time is non-deterministic "
    "and model-dependent without a number; SameBoy uses a 50 us exponential "
    "discharge (DAC_DECAY_SPEED 20000) and Mesen 100 x 250 = 25000 clocks. "
    "Threshold check: after switching off a settled constant CH3 DAC level "
    "the HPF output pulse peaks about 1024 / 95.1 = 10.8 PCM samples after "
    "DAC-off (manifest band) and not at once (hard cut)."
)


def build_apu_lpf_rom(cgb):
    a = CAsm()
    emit_init(a)
    a.xor_a()
    a.ld_nn_a(APU_READY)
    emit_begin_case(a, 0, "apl")
    a.ld_a_n(0x80)
    a.ldh_to(0x26)  # NR52: APU power on
    a.ld_a_n(0x77)
    a.ldh_to(0x24)  # NR50: max volume both sides
    a.ld_a_n(0x22)
    a.ldh_to(0x25)  # NR51: CH2 left + right
    a.ld_a_n(0x80)
    a.ldh_to(0x16)  # NR21: duty 50%
    a.ld_a_n(0xF0)
    a.ldh_to(0x17)  # NR22: volume 15, DAC on
    a.ld_a_n(0xF8)
    a.ldh_to(0x18)  # NR23: freq low 0xF8
    a.ld_a_n(0x87)
    a.ldh_to(0x19)  # NR24: trigger, freq high 7 -> freq 0x7F8 = 16384 Hz
    a.ld_a_n(0xC0)
    a.ld_nn_a(APU_READY)
    # 24000 iterations x 28 T = 672000 T (~0.16 s, ~7056 stereo samples).
    a.ld_bc_nn(24000)
    a.label("apl_loop")
    a.dec_bc()
    a.ld_a_b()
    a.or_c()
    a.jr_nz("apl_loop")
    emit_finish(a)
    code = a.link()
    rom = build_rom(32768, title="POLY CONFAPL", cart_type=0x00,
                    rom_size_code=0x00, ram_size_code=0x00,
                    cgb_flag=0x80 if cgb else 0x00,
                    code=code, code_limit=0x8000)
    meta = {"kind": "apu", "model": True, "title": "POLY CONFAPL",
            "probe": "lpf", "caseCount": 1,
            "caseNames": ["APU LPF 33 kHz DMG / 24 kHz CGB model threshold"],
            "fields": ["rms"],
            "thresholds": {"rmsMin": 6400, "rmsMax": 7400} if not cgb else
                          {"rmsMin": 5750, "rmsMax": 6650},
            "modelSource": APU_LPF_MODEL_SOURCE}
    return rom, meta


def build_apu_dac_fade_rom():
    a = CAsm()
    emit_init(a)
    a.xor_a()
    a.ld_nn_a(APU_READY)
    emit_begin_case(a, 0, "adf")
    a.ld_a_n(0x80)
    a.ldh_to(0x26)  # NR52: APU power on
    a.ld_a_n(0x77)
    a.ldh_to(0x24)  # NR50: max volume
    a.ld_a_n(0x44)
    a.ldh_to(0x25)  # NR51: CH3 left + right
    # Wave RAM: every sample 0xFF -> constant digital 15 output.
    a.ld_hl_nn(0xFF30)
    a.ld_b_n(16)
    a.ld_a_n(0xFF)
    a.label("adf_wave")
    a.ld_hl_inc_a()
    a.dec_b()
    a.jr_nz("adf_wave")
    a.ld_a_n(0x80)
    a.ldh_to(0x1A)  # NR30: DAC on
    a.xor_a()
    a.ldh_to(0x1B)  # NR31: length 0
    a.ldh_to(0x1D)  # NR33: freq low
    a.ld_a_n(0x20)
    a.ldh_to(0x1C)  # NR32: 100%
    a.ld_a_n(0x87)
    a.ldh_to(0x1E)  # NR34: trigger, freq high 7
    # 15000 x 28 T = 420000 T (~0.1 s) lets the HPF settle near silence.
    a.ld_bc_nn(15000)
    a.label("adf_settle")
    a.dec_bc()
    a.ld_a_b()
    a.or_c()
    a.jr_nz("adf_settle")
    a.ld_a_n(0xC0)
    a.ld_nn_a(APU_READY)
    a.nop()
    a.nop()
    a.xor_a()
    a.ldh_to(0x1A)  # NR30 = 0: DAC off starts the 1024-clock fade
    # 300 x 28 T = 8400 T (~88 PCM samples) so the runner sees the whole
    # 1024-clock fade pulse before the finish marker is written.
    a.ld_bc_nn(300)
    a.label("adf_tail")
    a.dec_bc()
    a.ld_a_b()
    a.or_c()
    a.jr_nz("adf_tail")
    emit_finish(a)
    code = a.link()
    rom = build_rom(32768, title="POLY CONFADF", cart_type=0x00,
                    rom_size_code=0x00, ram_size_code=0x00, cgb_flag=0x00,
                    code=code, code_limit=0x8000)
    meta = {"kind": "apu", "model": True, "title": "POLY CONFADF",
            "probe": "fade", "caseCount": 1,
            "caseNames": ["APU DAC fade 1024 base clocks model threshold"],
            "fields": ["peakIndex", "peak"],
            "thresholds": {"peakMin": 6000, "peakMax": 9000,
                            "indexMin": 6, "indexMax": 18},
            "modelSource": APU_DAC_FADE_MODEL_SOURCE}
    return rom, meta


def main():
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
    out_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, "systems", "gb", "build", "roms")
    os.makedirs(out_dir, exist_ok=True)
    manifest = []

    def add_rom(file_name, rom_meta):
        rom, meta = rom_meta
        with open(os.path.join(out_dir, file_name), "wb") as handle:
            handle.write(rom)
        entry = {"file": file_name}
        entry.update(meta)
        entry["romBytes"] = len(rom)
        if meta.get("model"):
            entry.setdefault("modelSource", "")
        manifest.append(entry)

    misc = gen_misc_opcode_vectors()
    add_rom("conformance_opcodes.gb",
            build_data_rom("POLY CONFOPC", misc[0], misc[1]))
    alu = gen_alu_vectors()
    add_rom("conformance_alu.gb",
            build_data_rom("POLY CONFALU", alu[0], alu[1]))
    cb = gen_cb_vectors()
    add_rom("conformance_cb.gb",
            build_data_rom("POLY CONFCB", cb[0], cb[1]))
    add_rom("conformance_daa.gb", build_daa_rom())
    add_rom("conformance_branches.gb", build_branches_rom())
    add_rom("conformance_stack.gb", build_stack_rom())
    add_rom("conformance_interrupts.gb", build_interrupts_rom())
    add_rom("conformance_halt_stop.gb", build_halt_stop_rom())
    add_rom("conformance_stop.gb", build_stop_rom())
    add_rom("conformance_trace.gb", build_trace_rom())
    add_rom("conformance_illegal.gb", build_illegal_rom())
    add_rom("conformance_model_cgb_halt.gb", build_cgb_halt_rom())
    add_rom("conformance_model_cgb_stop.gb", build_cgb_stop_rom())
    add_rom("conformance_apu_lpf_dmg.gb", build_apu_lpf_rom(False))
    add_rom("conformance_apu_lpf_cgb.gb", build_apu_lpf_rom(True))
    add_rom("conformance_apu_dac_fade.gb", build_apu_dac_fade_rom())

    with open(os.path.join(out_dir, "conformance_manifest.json"), "w") as handle:
        json.dump({"version": 1, "roms": manifest}, handle, indent=1)
        handle.write("\n")
    total_cases = sum(entry["caseCount"] for entry in manifest)
    print(f"conformance: wrote {len(manifest)} ROMs, {total_cases} cases to {out_dir}")


if __name__ == "__main__":
    main()
