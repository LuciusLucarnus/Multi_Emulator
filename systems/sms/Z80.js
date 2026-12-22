// Z80 CPU core (documented instruction set + CB/DD/FD/ED/DDCB/FDCB).
// Pure ES module, no dependencies. Cycle counts are T-states.

export const FLAG = { C: 0x01, N: 0x02, PV: 0x04, X: 0x08, H: 0x10, Y: 0x20, Z: 0x40, S: 0x80 };

const PARITY = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let x = i, p = 0;
  while (x) { p ^= x & 1; x >>= 1; }
  PARITY[i] = p ? 0 : 4;
}

const rNames = ['b', 'c', 'd', 'e', 'h', 'l', null, 'a'];

export class Z80 {
  constructor(bus) {
    this.bus = bus;
    this.reset();
  }

  reset() {
    this.a = 0; this.f = 0;
    this.b = 0; this.c = 0; this.d = 0; this.e = 0; this.h = 0; this.l = 0;
    this.a2 = 0; this.f2 = 0;
    this.b2 = 0; this.c2 = 0; this.d2 = 0; this.e2 = 0; this.h2 = 0; this.l2 = 0;
    this.ix = 0; this.iy = 0;
    this.sp = 0xffff; this.pc = 0;
    this.i = 0; this.r = 0;
    this.iff1 = false; this.iff2 = false;
    this.im = 0;
    this.halted = false;
    this.eiDelay = false;
    this.irqLine = false;
    this.nmiPending = false;
    this.nmiLine = false; // true while /NMI is held low (active edge consumed)
    this.cycles = 0;
    this.lastMCycles = [];
    this.lastContention = 0;
    this._recording = false;
    this._suppressLog = false;
  }

  // ---- bus helpers ----
  // Every bus access is recorded as an M-cycle in lastMCycles while an
  // instruction is stepped: M1=4T, memory read/write=3T, I/O=4T. An optional
  // bus.contend(addr, kind) callback may return extra wait T-states for that
  // bus cycle (never for internal/INT cycles). Leftover T-states are recorded
  // as an INT cycle so the trace always sums to the returned cycle count.
  logCycle(kind, addr, tStates) {
    if (!this._recording || this._suppressLog) return;
    let extra = 0;
    if (this.bus && typeof this.bus.contend === 'function') {
      const c = this.bus.contend(addr & 0xffff, kind);
      if (typeof c === 'number' && c > 0 && Number.isFinite(c)) extra = Math.floor(c);
    }
    const entry = { kind, addr: addr & 0xffff, tStates: tStates + extra };
    if (extra) { entry.baseTStates = tStates; entry.contention = extra; }
    this.lastMCycles.push(entry);
    this.lastContention += extra;
  }
  read8(addr) {
    const a = addr & 0xffff;
    const v = this.bus.read8(a) & 0xff;
    this.logCycle('MR', a, 3);
    return v;
  }
  write8(addr, val) {
    const a = addr & 0xffff;
    this.bus.write8(a, val & 0xff);
    this.logCycle('MW', a, 3);
  }
  in8(port) {
    const p = port & 0xffff;
    const v = this.bus.in8(p) & 0xff;
    this.logCycle('IOR', p, 4);
    return v;
  }
  out8(port, val) {
    const p = port & 0xffff;
    this.bus.out8(p, val & 0xff);
    this.logCycle('IOW', p, 4);
  }
  fetch8() { const v = this.read8(this.pc); this.pc = (this.pc + 1) & 0xffff; return v; }
  fetchOpcode() {
    const addr = this.pc;
    this.r = (this.r & 0x80) | ((this.r + 1) & 0x7f);
    const prev = this._suppressLog;
    this._suppressLog = true;
    const v = this.read8(addr);
    this._suppressLog = prev;
    this.pc = (this.pc + 1) & 0xffff;
    this.logCycle('M1', addr, 4);
    return v;
  }
  fetch16() { const lo = this.fetch8(); const hi = this.fetch8(); return lo | (hi << 8); }
  fetchDisp() { const d = this.fetch8(); return d < 0x80 ? d : d - 256; }
  push16(v) {
    this.sp = (this.sp - 1) & 0xffff; this.write8(this.sp, (v >> 8) & 0xff);
    this.sp = (this.sp - 1) & 0xffff; this.write8(this.sp, v & 0xff);
  }
  pop16() {
    const lo = this.read8(this.sp); this.sp = (this.sp + 1) & 0xffff;
    const hi = this.read8(this.sp); this.sp = (this.sp + 1) & 0xffff;
    return lo | (hi << 8);
  }

  // ---- register access ----
  getR(i) {
    switch (i) {
      case 0: return this.b; case 1: return this.c; case 2: return this.d; case 3: return this.e;
      case 4: return this.h; case 5: return this.l; case 7: return this.a;
      default: return 0;
    }
  }
  setR(i, v) {
    v &= 0xff;
    switch (i) {
      case 0: this.b = v; break; case 1: this.c = v; break; case 2: this.d = v; break; case 3: this.e = v; break;
      case 4: this.h = v; break; case 5: this.l = v; break; case 7: this.a = v; break;
    }
  }
  getRP(i, idx) {
    switch (i) {
      case 0: return (this.b << 8) | this.c;
      case 1: return (this.d << 8) | this.e;
      case 2: return idx === 'ix' ? this.ix : idx === 'iy' ? this.iy : (this.h << 8) | this.l;
      default: return this.sp;
    }
  }
  setRP(i, v, idx) {
    v &= 0xffff;
    switch (i) {
      case 0: this.b = v >> 8; this.c = v & 0xff; break;
      case 1: this.d = v >> 8; this.e = v & 0xff; break;
      case 2: if (idx === 'ix') this.ix = v; else if (idx === 'iy') this.iy = v; else { this.h = v >> 8; this.l = v & 0xff; } break;
      default: this.sp = v;
    }
  }
  getIndexReg(idx) { return idx === 'ix' ? this.ix : this.iy; }
  setIndexReg(idx, v) { v &= 0xffff; if (idx === 'ix') this.ix = v; else this.iy = v; }

  // indexed register access for undocumented IXH/IXL forms
  getIdxR(i, idx) {
    if (i === 4) return this.getIndexReg(idx) >> 8;
    if (i === 5) return this.getIndexReg(idx) & 0xff;
    return this.getR(i);
  }
  setIdxR(i, idx, v) {
    v &= 0xff;
    if (i === 4) this.setIndexReg(idx, (this.getIndexReg(idx) & 0x00ff) | (v << 8));
    else if (i === 5) this.setIndexReg(idx, (this.getIndexReg(idx) & 0xff00) | v);
    else this.setR(i, v);
  }
  getAddr(idx, d) {
    if (idx) return (this.getIndexReg(idx) + d) & 0xffff;
    return (this.h << 8) | this.l;
  }

  // ---- flag helpers ----
  getFlag(m) { return (this.f & m) !== 0; }
  // S, Z, P/V and the undocumented X/Y bits (bits 3 and 5) come from v.
  szp(v) { return (v & 0x80) | (v === 0 ? 0x40 : 0) | (v & 0x28) | PARITY[v & 0xff]; }
  cond(i) {
    switch (i) {
      case 0: return !this.getFlag(FLAG.Z);
      case 1: return this.getFlag(FLAG.Z);
      case 2: return !this.getFlag(FLAG.C);
      case 3: return this.getFlag(FLAG.C);
      case 4: return !this.getFlag(FLAG.PV);
      case 5: return this.getFlag(FLAG.PV);
      case 6: return !this.getFlag(FLAG.S);
      default: return this.getFlag(FLAG.S);
    }
  }

  aluAdd(v, carry = 0) {
    const a = this.a, res = a + v + carry, r = res & 0xff;
    const h = (a & 0x0f) + (v & 0x0f) + carry > 0x0f;
    const ov = (~(a ^ v) & (a ^ r) & 0x80) !== 0;
    this.a = r;
    this.f = (r & 0x80) | (r === 0 ? 0x40 : 0) | (r & 0x28) | (h ? 0x10 : 0) | (ov ? 0x04 : 0) | (res > 0xff ? 0x01 : 0);
  }
  aluSub(v, carry = 0, store = true) {
    const a = this.a, res = a - v - carry, r = res & 0xff;
    const h = (a & 0x0f) - (v & 0x0f) - carry < 0;
    const ov = ((a ^ v) & (a ^ r) & 0x80) !== 0;
    if (store) this.a = r;
    this.f = (r & 0x80) | (r === 0 ? 0x40 : 0) | (r & 0x28) | (h ? 0x10 : 0) | (ov ? 0x04 : 0) | 0x02 | (res < 0 ? 0x01 : 0);
  }
  aluAnd(v) { this.a &= v; this.f = this.szp(this.a) | 0x10; }
  aluXor(v) { this.a ^= v; this.f = this.szp(this.a); }
  aluOr(v) { this.a |= v; this.f = this.szp(this.a); }
  aluOp(op, v) {
    switch (op) {
      case 0: this.aluAdd(v); break;
      case 1: this.aluAdd(v, this.getFlag(FLAG.C) ? 1 : 0); break;
      case 2: this.aluSub(v); break;
      case 3: this.aluSub(v, this.getFlag(FLAG.C) ? 1 : 0); break;
      case 4: this.aluAnd(v); break;
      case 5: this.aluXor(v); break;
      case 6: this.aluOr(v); break;
      case 7: this.aluSub(v, 0, false); break;
    }
  }
  inc8(v) {
    const r = (v + 1) & 0xff;
    this.f = (this.f & FLAG.C) | (r & 0x80) | (r === 0 ? 0x40 : 0) | (r & 0x28) | ((v & 0x0f) === 0x0f ? 0x10 : 0) | (v === 0x7f ? 0x04 : 0);
    return r;
  }
  dec8(v) {
    const r = (v - 1) & 0xff;
    this.f = (this.f & FLAG.C) | (r & 0x80) | (r === 0 ? 0x40 : 0) | (r & 0x28) | ((v & 0x0f) === 0 ? 0x10 : 0) | (v === 0x80 ? 0x04 : 0) | 0x02;
    return r;
  }
  add16(a, b, idx) {
    const res = a + b;
    const r = res & 0xffff;
    const h = ((a & 0x0fff) + (b & 0x0fff)) > 0x0fff;
    const c = res > 0xffff;
    this.f = (this.f & (FLAG.S | FLAG.Z | FLAG.PV)) | ((r >> 8) & 0x28) | (h ? 0x10 : 0) | (c ? 0x01 : 0);
    this.setRP(2, r, idx);
  }
  adc16(a, b, idx, sub = false) {
    const cy = this.getFlag(FLAG.C) ? 1 : 0;
    let res, r, h, ov, c;
    if (sub) {
      res = a - b - cy; r = res & 0xffff;
      h = (a & 0x0fff) - (b & 0x0fff) - cy < 0;
      ov = ((a ^ b) & (a ^ r) & 0x8000) !== 0;
      c = res < 0;
      this.setRP(2, r, idx);
      this.f = (r & 0x8000 ? 0x80 : 0) | (r === 0 ? 0x40 : 0) | ((r >> 8) & 0x28) | (h ? 0x10 : 0) | (ov ? 0x04 : 0) | 0x02 | (c ? 0x01 : 0);
    } else {
      res = a + b + cy; r = res & 0xffff;
      h = (a & 0x0fff) + (b & 0x0fff) + cy > 0x0fff;
      ov = (~(a ^ b) & (a ^ r) & 0x8000) !== 0;
      c = res > 0xffff;
      this.setRP(2, r, idx);
      this.f = (r & 0x8000 ? 0x80 : 0) | (r === 0 ? 0x40 : 0) | (r >> 8 & 0x28) | (h ? 0x10 : 0) | (ov ? 0x04 : 0) | (c ? 0x01 : 0);
    }
  }
  daa() {
    const a = this.a;
    let corr = 0, c = this.getFlag(FLAG.C);
    if (this.getFlag(FLAG.H) || (a & 0x0f) > 9) corr |= 0x06;
    if (c || a > 0x99) { corr |= 0x60; c = true; }
    const r = this.getFlag(FLAG.N) ? (a - corr) & 0xff : (a + corr) & 0xff;
    const h = ((a ^ r) & 0x10) !== 0;
    this.a = r;
    this.f = (r & 0x80) | (r === 0 ? 0x40 : 0) | (r & 0x28) | (h ? 0x10 : 0) | PARITY[r] | (this.getFlag(FLAG.N) ? 2 : 0) | (c ? 1 : 0);
  }

  // CB-prefix operation. Returns { result, write } and updates flags.
  cbOp(op, value) {
    const group = op >> 6;
    const y = (op >> 3) & 7;
    if (group === 0) {
      let r = 0, c = 0;
      const oldC = this.getFlag(FLAG.C) ? 1 : 0;
      switch (y) {
        case 0: c = value >> 7; r = ((value << 1) | c) & 0xff; break; // RLC
        case 1: c = value & 1; r = ((value >> 1) | (c << 7)) & 0xff; break; // RRC
        case 2: c = value >> 7; r = ((value << 1) | oldC) & 0xff; break; // RL
        case 3: c = value & 1; r = ((value >> 1) | (oldC << 7)) & 0xff; break; // RR
        case 4: c = value >> 7; r = (value << 1) & 0xff; break; // SLA
        case 5: c = value & 1; r = (value >> 1) | (value & 0x80); break; // SRA
        case 6: c = value >> 7; r = ((value << 1) | 1) & 0xff; break; // SLL
        default: c = value & 1; r = value >> 1; break; // SRL
      }
      this.f = this.szp(r) | (c ? 1 : 0);
      return { result: r, write: true };
    }
    if (group === 1) {
      const bit = 1 << y;
      const z = (value & bit) === 0;
      this.f = (this.f & FLAG.C) | 0x10 | (value & 0x28) | (z ? 0x44 : 0) | (y === 7 && (value & 0x80) ? 0x80 : 0);
      return { result: value, write: false };
    }
    if (group === 2) return { result: value & ~(1 << y), write: true }; // RES
    return { result: value | (1 << y), write: true }; // SET
  }

  // ---- ED prefix ----
  execED() {
    const op = this.fetchOpcode();
    switch (op) {
      case 0x40: case 0x48: case 0x50: case 0x58: case 0x60: case 0x68: case 0x70: case 0x78: {
        const reg = (op >> 3) & 7;
        const v = this.in8((this.b << 8) | this.c);
        if (reg !== 6) this.setR(reg, v);
        this.f = (this.f & FLAG.C) | this.szp(v);
        return 12;
      }
      case 0x41: case 0x49: case 0x51: case 0x59: case 0x61: case 0x69: case 0x79: {
        const reg = (op >> 3) & 7;
        this.out8((this.b << 8) | this.c, this.getR(reg));
        return 12;
      }
      case 0x71: this.out8((this.b << 8) | this.c, 0); return 12; // OUT (C),0 undocumented
      case 0x42: this.adc16((this.h << 8) | this.l, (this.b << 8) | this.c, null, true); return 15;
      case 0x52: this.adc16((this.h << 8) | this.l, (this.d << 8) | this.e, null, true); return 15;
      case 0x62: this.adc16((this.h << 8) | this.l, (this.h << 8) | this.l, null, true); return 15;
      case 0x72: this.adc16((this.h << 8) | this.l, this.sp, null, true); return 15;
      case 0x4a: this.adc16((this.h << 8) | this.l, (this.b << 8) | this.c, null, false); return 15;
      case 0x5a: this.adc16((this.h << 8) | this.l, (this.d << 8) | this.e, null, false); return 15;
      case 0x6a: this.adc16((this.h << 8) | this.l, (this.h << 8) | this.l, null, false); return 15;
      case 0x7a: this.adc16((this.h << 8) | this.l, this.sp, null, false); return 15;
      case 0x43: case 0x53: case 0x63: case 0x73: {
        const nn = this.fetch16();
        const rp = ((op >> 4) & 3) === 2 ? ((this.h << 8) | this.l) : ((op >> 4) & 3) === 0 ? ((this.b << 8) | this.c) : ((this.d << 8) | this.e);
        const val = ((op >> 4) & 3) === 3 ? this.sp : rp;
        this.write8(nn, val & 0xff); this.write8((nn + 1) & 0xffff, val >> 8);
        return 20;
      }
      case 0x4b: case 0x5b: case 0x6b: case 0x7b: {
        const nn = this.fetch16();
        const lo = this.read8(nn), hi = this.read8((nn + 1) & 0xffff);
        const val = lo | (hi << 8);
        const rp = (op >> 4) & 3;
        if (rp === 0) { this.b = hi; this.c = lo; }
        else if (rp === 1) { this.d = hi; this.e = lo; }
        else if (rp === 2) { this.h = hi; this.l = lo; }
        else this.sp = val;
        return 20;
      }
      case 0x44: case 0x4c: case 0x54: case 0x5c: case 0x64: case 0x6c: case 0x74: case 0x7c: {
        const a = this.a; this.a = 0; this.aluSub(a, 0, true); return 8;
      }
      case 0x45: case 0x55: case 0x65: case 0x75: case 0x5d: case 0x6d: case 0x7d: // RETN
        this.iff1 = this.iff2; this.pc = this.pop16(); return 14;
      case 0x4d: this.iff1 = this.iff2; this.pc = this.pop16(); return 14; // RETI
      case 0x46: case 0x4e: case 0x66: case 0x6e: this.im = 0; return 8;
      case 0x56: case 0x76: this.im = 1; return 8;
      case 0x5e: case 0x7e: this.im = 2; return 8;
      case 0x47: this.i = this.a; return 9;
      case 0x4f: this.r = this.a; return 9;
      case 0x57: { const v = this.i; this.a = v; this.f = (this.f & FLAG.C) | (v & 0x80) | (v === 0 ? 0x40 : 0) | (v & 0x28) | (this.iff2 ? 4 : 0); return 9; }
      case 0x5f: { const v = this.r; this.a = v; this.f = (this.f & FLAG.C) | (v & 0x80) | (v === 0 ? 0x40 : 0) | (v & 0x28) | (this.iff2 ? 4 : 0); return 9; }
      case 0x67: { // RRD
        const hl = (this.h << 8) | this.l; const m = this.read8(hl); const al = this.a & 0x0f;
        this.write8(hl, (m >> 4) | (al << 4));
        this.a = (this.a & 0xf0) | (m & 0x0f);
        this.f = (this.f & FLAG.C) | this.szp(this.a);
        return 18;
      }
      case 0x6f: { // RLD
        const hl = (this.h << 8) | this.l; const m = this.read8(hl); const al = this.a & 0x0f;
        this.write8(hl, ((m << 4) | al) & 0xff);
        this.a = (this.a & 0xf0) | (m >> 4);
        this.f = (this.f & FLAG.C) | this.szp(this.a);
        return 18;
      }
      case 0xa0: case 0xa8: case 0xb0: case 0xb8: return this.blockLd(op);
      case 0xa1: case 0xa9: case 0xb1: case 0xb9: return this.blockCp(op);
      case 0xa2: case 0xaa: case 0xb2: case 0xba: return this.blockIn(op);
      case 0xa3: case 0xab: case 0xb3: case 0xbb: return this.blockOut(op);
      default: return 8; // undocumented ED opcodes behave as NOP
    }
  }

  blockLd(op) {
    const dir = (op & 0x08) ? -1 : 1;
    const rep = (op & 0x10) !== 0;
    const hl = (this.h << 8) | this.l, de = (this.d << 8) | this.e;
    this.write8(de, this.read8(hl));
    this.h = ((hl + dir) >> 8) & 0xff; this.l = (hl + dir) & 0xff;
    this.d = ((de + dir) >> 8) & 0xff; this.e = (de + dir) & 0xff;
    let bc = (((this.b << 8) | this.c) - 1) & 0xffff;
    this.b = bc >> 8; this.c = bc & 0xff;
    this.f = (this.f & (FLAG.S | FLAG.Z | FLAG.C)) | (this.a & 0x28) | (bc !== 0 ? 0x04 : 0);
    if (rep && bc !== 0) { this.pc = (this.pc - 2) & 0xffff; return 21; }
    return 16;
  }
  blockCp(op) {
    const dir = (op & 0x08) ? -1 : 1;
    const rep = (op & 0x10) !== 0;
    const hl = (this.h << 8) | this.l;
    const v = this.read8(hl);
    this.h = ((hl + dir) >> 8) & 0xff; this.l = (hl + dir) & 0xff;
    let bc = (((this.b << 8) | this.c) - 1) & 0xffff;
    this.b = bc >> 8; this.c = bc & 0xff;
    const res = (this.a - v) & 0xff;
    const h = (this.a & 0x0f) - (v & 0x0f) < 0;
    const c = this.a < v;
    this.f = (this.f & FLAG.C) | (res & 0x80) | (res === 0 ? 0x40 : 0) | (res & 0x28) | (h ? 0x10 : 0) | (bc !== 0 ? 0x04 : 0) | 0x02 | (c ? 0x01 : 0);
    if (rep && bc !== 0 && res !== 0) { this.pc = (this.pc - 2) & 0xffff; return 21; }
    return 16;
  }
  // Undocumented flag behaviour for INI/IND/INIR/INDR and OUTI/OUTD/OTIR/OTDR:
  // S,Z,5,3 from B after decrement; N = bit 7 of the transferred byte;
  // H=C=carry of (value + C+1 / C-1 for IN, value + L after HL change for OUT);
  // P/V = parity(((k & 7) xor B_after)).
  blockIoFlags(value, k) {
    const b = this.b;
    this.f = (b & 0x80) | (b === 0 ? 0x40 : 0) | (b & 0x28) |
      (value & 0x80 ? 0x02 : 0) | (k > 0xff ? 0x11 : 0) |
      PARITY[((k & 7) ^ b) & 0xff];
  }
  blockIn(op) {
    const dir = (op & 0x08) ? -1 : 1;
    const rep = (op & 0x10) !== 0;
    const v = this.in8((this.b << 8) | this.c);
    const hl = (this.h << 8) | this.l;
    this.write8(hl, v);
    this.h = ((hl + dir) >> 8) & 0xff; this.l = (hl + dir) & 0xff;
    this.b = (this.b - 1) & 0xff;
    const k = v + ((this.c + dir) & 0xff);
    this.blockIoFlags(v, k);
    if (rep && this.b !== 0) { this.pc = (this.pc - 2) & 0xffff; return 21; }
    return 16;
  }
  blockOut(op) {
    const dir = (op & 0x08) ? -1 : 1;
    const rep = (op & 0x10) !== 0;
    const hl = (this.h << 8) | this.l;
    const v = this.read8(hl);
    this.out8((this.b << 8) | this.c, v);
    this.b = (this.b - 1) & 0xff;
    this.h = ((hl + dir) >> 8) & 0xff; this.l = (hl + dir) & 0xff;
    const k = v + this.l;
    this.blockIoFlags(v, k);
    if (rep && this.b !== 0) { this.pc = (this.pc - 2) & 0xffff; return 21; }
    return 16;
  }

  // ---- CB prefix ----
  execCB() {
    const op = this.fetchOpcode();
    const reg = op & 7;
    const isMem = reg === 6;
    const addr = (this.h << 8) | this.l;
    const value = isMem ? this.read8(addr) : this.getR(reg);
    const out = this.cbOp(op, value);
    if (out.write) {
      if (isMem) this.write8(addr, out.result); else this.setR(reg, out.result);
    }
    return isMem ? ((op >> 6) === 1 ? 12 : 15) : 8;
  }

  // ---- DD/FD prefixes ----
  execIndexed(idx) {
    const op = this.fetchOpcode();
    if (op === 0xcb) return this.execIndexCB(idx);
    if (op === 0xed) return this.execED() + 4;
    if (op === 0xdd) return this.execIndexed('ix') + 4;
    if (op === 0xfd) return this.execIndexed('iy') + 4;
    const ix = () => this.getIndexReg(idx);
    const setIx = (v) => this.setIndexReg(idx, v);
    const dispAddr = () => (ix() + this.fetchDisp()) & 0xffff;
    switch (op) {
      case 0x09: case 0x19: case 0x29: case 0x39:
        this.add16(ix(), this.getRP((op >> 4) & 3, idx), idx);
        return 15;
      case 0x21: setIx(this.fetch16()); return 14;
      case 0x22: { const nn = this.fetch16(); const v = ix(); this.write8(nn, v & 0xff); this.write8((nn + 1) & 0xffff, v >> 8); return 20; }
      case 0x2a: { const nn = this.fetch16(); setIx(this.read8(nn) | (this.read8((nn + 1) & 0xffff) << 8)); return 20; }
      case 0x23: setIx(ix() + 1); return 10;
      case 0x2b: setIx(ix() - 1); return 10;
      case 0x34: { const a = dispAddr(); this.write8(a, this.inc8(this.read8(a))); return 23; }
      case 0x35: { const a = dispAddr(); this.write8(a, this.dec8(this.read8(a))); return 23; }
      case 0x36: { const a = dispAddr(); const n = this.fetch8(); this.write8(a, n); return 19; }
      case 0x46: case 0x4e: case 0x56: case 0x5e: case 0x66: case 0x6e: case 0x7e: {
        const a = dispAddr(); const v = this.read8(a); this.setR((op >> 3) & 7, v); return 19;
      }
      case 0x70: case 0x71: case 0x72: case 0x73: case 0x74: case 0x75: case 0x77: {
        const a = dispAddr(); this.write8(a, this.getR(op & 7)); return 19;
      }
      case 0x76: this.halted = true; return 8; // DD/FD prefix + HALT (two M1)
      case 0x86: case 0x8e: case 0x96: case 0x9e: case 0xa6: case 0xae: case 0xb6: case 0xbe: {
        const a = dispAddr(); this.aluOp((op >> 3) & 7, this.read8(a)); return 19;
      }
      case 0xe1: setIx(this.pop16()); return 14;
      case 0xe3: { // EX (SP),IX
        const sp = this.sp;
        const lo = this.read8(sp), hi = this.read8((sp + 1) & 0xffff);
        const v = ix();
        this.write8(sp, v & 0xff); this.write8((sp + 1) & 0xffff, v >> 8);
        setIx(lo | (hi << 8));
        return 23;
      }
      case 0xe5: this.push16(ix()); return 15;
      case 0xe9: this.pc = ix(); return 8;
      case 0xf9: this.sp = ix(); return 10;
    }
    // Undocumented IXH/IXL forms and unaffected instructions.
    if (op >= 0x40 && op <= 0x7f) {
      const dst = (op >> 3) & 7, src = op & 7;
      if (dst !== 6 && src !== 6) {
        const v = this.getIdxR(src, idx); this.setIdxR(dst, idx, v);
        return 8;
      }
    }
    if (op >= 0x80 && op <= 0xbf) {
      const src = op & 7;
      const v = src === 6 ? 0 : this.getIdxR(src, idx);
      if (src !== 6) { this.aluOp((op >> 3) & 7, v); return 8; }
    }
    const r = (op >> 3) & 7;
    if (op >= 0x04 && op <= 0x3d && (op & 7) === 4) { // INC r
      if (r === 6) return 0; // handled above
      if (r === 4 || r === 5) { this.setIdxR(r, idx, this.inc8(this.getIdxR(r, idx))); return 8; }
      this.setR(r, this.inc8(this.getR(r))); return 8;
    }
    if (op >= 0x05 && op <= 0x3d && (op & 7) === 5) { // DEC r
      if (r === 6) return 0;
      if (r === 4 || r === 5) { this.setIdxR(r, idx, this.dec8(this.getIdxR(r, idx))); return 8; }
      this.setR(r, this.dec8(this.getR(r))); return 8;
    }
    if (op >= 0x06 && op <= 0x3e && (op & 7) === 6) { // LD r,n
      const n = this.fetch8();
      if (r === 4 || r === 5) { this.setIdxR(r, idx, n); return 11; }
      this.setR(r, n); return 11;
    }
    return this.execMain(op, null, null) + 4;
  }

  execIndexCB(idx) {
    const d = this.fetchDisp();
    // DDCB/FDCB: only the DD/FD and CB bytes are M1 (R+2); displacement and
    // sub-opcode are normal memory reads and do not increment R.
    const op = this.fetch8();
    const addr = (this.getIndexReg(idx) + d) & 0xffff;
    const value = this.read8(addr);
    const out = this.cbOp(op, value);
    const group = op >> 6;
    const reg = op & 7;
    if (group === 1) {
      // BIT: tests memory only; undocumented copy variants also do not copy.
      return 20;
    }
    this.write8(addr, out.result);
    if (reg !== 6) this.setR(reg, out.result);
    return 23;
  }

  // ---- main opcode table (non-indexed or fallback) ----
  execMain(op, idx, d) {
    if (op >= 0x40 && op <= 0x7f) {
      if (op === 0x76) { this.halted = true; return 4; }
      const dst = (op >> 3) & 7, src = op & 7;
      const hl = (this.h << 8) | this.l;
      if (dst === 6) { this.write8(hl, this.getR(src)); return 7; }
      if (src === 6) { this.setR(dst, this.read8(hl)); return 7; }
      this.setR(dst, this.getR(src));
      return 4;
    }
    if (op >= 0x80 && op <= 0xbf) {
      const src = op & 7;
      const v = src === 6 ? this.read8((this.h << 8) | this.l) : this.getR(src);
      this.aluOp((op >> 3) & 7, v);
      return src === 6 ? 7 : 4;
    }
    switch (op) {
      case 0x00: return 4;
      case 0x08: { // EX AF,AF'
        let t = this.a; this.a = this.a2; this.a2 = t;
        t = this.f; this.f = this.f2; this.f2 = t; return 4;
      }
      case 0x10: { const e = this.fetchDisp(); this.b = (this.b - 1) & 0xff; if (this.b !== 0) { this.pc = (this.pc + e) & 0xffff; return 13; } return 8; }
      case 0x18: { const e = this.fetchDisp(); this.pc = (this.pc + e) & 0xffff; return 12; }
      case 0x20: case 0x28: case 0x30: case 0x38: {
        const e = this.fetchDisp();
        if (this.cond((op >> 3) & 3)) { this.pc = (this.pc + e) & 0xffff; return 12; } return 7;
      }
      case 0x01: case 0x11: case 0x21: case 0x31: this.setRP((op >> 4) & 3, this.fetch16()); return 10;
      case 0x09: case 0x19: case 0x29: case 0x39: this.add16((this.h << 8) | this.l, this.getRP((op >> 4) & 3), null); return 11;
      case 0x02: this.write8((this.b << 8) | this.c, this.a); return 7;
      case 0x12: this.write8((this.d << 8) | this.e, this.a); return 7;
      case 0x22: { const nn = this.fetch16(); this.write8(nn, this.l); this.write8((nn + 1) & 0xffff, this.h); return 16; }
      case 0x32: this.write8(this.fetch16(), this.a); return 13;
      case 0x0a: this.a = this.read8((this.b << 8) | this.c); return 7;
      case 0x1a: this.a = this.read8((this.d << 8) | this.e); return 7;
      case 0x2a: { const nn = this.fetch16(); this.l = this.read8(nn); this.h = this.read8((nn + 1) & 0xffff); return 16; }
      case 0x3a: this.a = this.read8(this.fetch16()); return 13;
      case 0x03: case 0x13: case 0x23: case 0x33: this.setRP((op >> 4) & 3, this.getRP((op >> 4) & 3) + 1); return 6;
      case 0x0b: case 0x1b: case 0x2b: case 0x3b: this.setRP((op >> 4) & 3, this.getRP((op >> 4) & 3) - 1); return 6;
      case 0x04: case 0x0c: case 0x14: case 0x1c: case 0x24: case 0x2c: case 0x34: case 0x3c: {
        const r = (op >> 3) & 7;
        if (r === 6) { const a = (this.h << 8) | this.l; this.write8(a, this.inc8(this.read8(a))); return 11; }
        this.setR(r, this.inc8(this.getR(r))); return 4;
      }
      case 0x05: case 0x0d: case 0x15: case 0x1d: case 0x25: case 0x2d: case 0x35: case 0x3d: {
        const r = (op >> 3) & 7;
        if (r === 6) { const a = (this.h << 8) | this.l; this.write8(a, this.dec8(this.read8(a))); return 11; }
        this.setR(r, this.dec8(this.getR(r))); return 4;
      }
      case 0x06: case 0x0e: case 0x16: case 0x1e: case 0x26: case 0x2e: case 0x36: case 0x3e: {
        const r = (op >> 3) & 7; const n = this.fetch8();
        if (r === 6) { this.write8((this.h << 8) | this.l, n); return 10; }
        this.setR(r, n); return 7;
      }
      case 0x07: { const c = this.a >> 7; this.a = ((this.a << 1) | c) & 0xff; this.f = (this.f & (FLAG.S | FLAG.Z | FLAG.PV)) | (this.a & 0x28) | (c ? 1 : 0); return 4; }
      case 0x0f: { const c = this.a & 1; this.a = (this.a >> 1) | (c << 7); this.f = (this.f & (FLAG.S | FLAG.Z | FLAG.PV)) | (this.a & 0x28) | (c ? 1 : 0); return 4; }
      case 0x17: { const c = this.a >> 7; this.a = ((this.a << 1) | (this.getFlag(FLAG.C) ? 1 : 0)) & 0xff; this.f = (this.f & (FLAG.S | FLAG.Z | FLAG.PV)) | (this.a & 0x28) | (c ? 1 : 0); return 4; }
      case 0x1f: { const c = this.a & 1; this.a = (this.a >> 1) | (this.getFlag(FLAG.C) ? 0x80 : 0); this.f = (this.f & (FLAG.S | FLAG.Z | FLAG.PV)) | (this.a & 0x28) | (c ? 1 : 0); return 4; }
      case 0x27: this.daa(); return 4;
      case 0x2f: this.a = (~this.a) & 0xff; this.f = (this.f & (FLAG.S | FLAG.Z | FLAG.PV | FLAG.C)) | (this.a & 0x28) | 0x12; return 4;
      case 0x37: this.f = (this.f & (FLAG.S | FLAG.Z | FLAG.PV)) | (this.a & 0x28) | 0x01; return 4;
      case 0x3f: { const c = this.getFlag(FLAG.C); this.f = (this.f & (FLAG.S | FLAG.Z | FLAG.PV)) | (this.a & 0x28) | (c ? 0x10 : 0) | (c ? 0 : 0x01); return 4; }
      case 0xc0: case 0xc8: case 0xd0: case 0xd8: case 0xe0: case 0xe8: case 0xf0: case 0xf8:
        if (this.cond((op >> 3) & 7)) { this.pc = this.pop16(); return 11; } return 5;
      case 0xc9: case 0xd9: if (op === 0xc9) { this.pc = this.pop16(); return 10; } else { const t = this.b; this.b = this.b2; this.b2 = t; const t2 = this.c; this.c = this.c2; this.c2 = t2; const t3 = this.d; this.d = this.d2; this.d2 = t3; const t4 = this.e; this.e = this.e2; this.e2 = t4; const t5 = this.h; this.h = this.h2; this.h2 = t5; const t6 = this.l; this.l = this.l2; this.l2 = t6; return 4; }
      case 0xc1: { const v = this.pop16(); this.b = v >> 8; this.c = v & 0xff; return 10; }
      case 0xd1: { const v = this.pop16(); this.d = v >> 8; this.e = v & 0xff; return 10; }
      case 0xe1: { const v = this.pop16(); this.h = v >> 8; this.l = v & 0xff; return 10; }
      case 0xf1: { const v = this.pop16(); this.a = v >> 8; this.f = v & 0xff; return 10; }
      case 0xc5: this.push16((this.b << 8) | this.c); return 11;
      case 0xd5: this.push16((this.d << 8) | this.e); return 11;
      case 0xe5: this.push16((this.h << 8) | this.l); return 11;
      case 0xf5: this.push16((this.a << 8) | this.f); return 11;
      case 0xc2: case 0xca: case 0xd2: case 0xda: case 0xe2: case 0xea: case 0xf2: case 0xfa: {
        const nn = this.fetch16();
        if (this.cond((op >> 3) & 7)) this.pc = nn;
        return 10;
      }
      case 0xc3: this.pc = this.fetch16(); return 10;
      case 0xcd: { const nn = this.fetch16(); this.push16(this.pc); this.pc = nn; return 17; }
      case 0xc4: case 0xcc: case 0xd4: case 0xdc: case 0xe4: case 0xec: case 0xf4: case 0xfc: {
        const nn = this.fetch16();
        if (this.cond((op >> 3) & 7)) { this.push16(this.pc); this.pc = nn; return 17; }
        return 10;
      }
      case 0xc6: case 0xce: case 0xd6: case 0xde: case 0xe6: case 0xee: case 0xf6: case 0xfe:
        this.aluOp((op >> 3) & 7, this.fetch8()); return 7;
      case 0xc7: case 0xcf: case 0xd7: case 0xdf: case 0xe7: case 0xef: case 0xf7: case 0xff:
        this.push16(this.pc); this.pc = op & 0x38; return 11;
      case 0xd3: { const n = this.fetch8(); this.out8((this.a << 8) | n, this.a); return 11; }
      case 0xdb: { const n = this.fetch8(); this.a = this.in8((this.a << 8) | n); return 11; }
      case 0xe3: { // EX (SP),HL
        const sp = this.sp;
        const lo = this.read8(sp), hi = this.read8((sp + 1) & 0xffff);
        this.write8(sp, this.l); this.write8((sp + 1) & 0xffff, this.h);
        this.l = lo; this.h = hi; return 19;
      }
      case 0xe9: this.pc = (this.h << 8) | this.l; return 4;
      case 0xeb: { const t = this.d; this.d = this.h; this.h = t; const t2 = this.e; this.e = this.l; this.l = t2; return 4; }
      case 0xf3: this.iff1 = false; this.iff2 = false; this.eiDelay = false; return 4;
      case 0xfb: this.eiDelay = true; return 4;
      case 0xf9: this.sp = (this.h << 8) | this.l; return 6;
      default:
        // 0xCB/0xDD/0xED/0xFD are dispatched by step(); undefined gaps behave as NOP.
        return 4;
    }
  }

  // ---- interrupts ----
  acceptInterrupt() {
    if (this.nmiPending) {
      this.nmiPending = false;
      this.halted = false;
      this.iff1 = false;
      this.r = (this.r & 0x80) | ((this.r + 1) & 0x7f);
      this.push16(this.pc);
      this.pc = 0x0066;
      return 11;
    }
    if (this.irqLine && this.iff1) {
      this.halted = false;
      this.iff1 = false; this.iff2 = false;
      this.r = (this.r & 0x80) | ((this.r + 1) & 0x7f);
      if (this.im === 2) {
        this.push16(this.pc);
        const addr = (this.i << 8) | 0xff;
        const lo = this.read8(addr), hi = this.read8((addr + 1) & 0xffff);
        this.pc = lo | (hi << 8);
        return 19;
      }
      // IM0 (SMS data bus $FF -> RST 38h) and IM1 both vector to $0038.
      this.push16(this.pc);
      this.pc = 0x0038;
      return 13;
    }
    return 0;
  }
  // /NMI is edge-triggered: only a high-to-low transition (line released,
  // then asserted) sets nmiPending. Holding the line low does not queue a
  // second NMI, even after the first one has been accepted.
  setNmi(asserted) {
    asserted = !!asserted;
    if (asserted && !this.nmiLine) this.nmiPending = true;
    this.nmiLine = asserted;
  }
  nmi() { this.setNmi(true); }
  releaseNmi() { this.setNmi(false); }
  setIrq(line) { this.irqLine = !!line; }

  // Finish one instruction: leftover T-states become an internal (INT) cycle;
  // contention wait states added to bus cycles increase the returned total.
  finishCycles(nominal) {
    let nominalBus = 0;
    for (const e of this.lastMCycles) nominalBus += e.tStates - (e.contention || 0);
    const rem = nominal - nominalBus;
    if (rem > 0) this.lastMCycles.push({ kind: 'INT', addr: 0, tStates: rem });
    this._recording = false;
    const total = nominal + this.lastContention;
    this.cycles += total;
    return total;
  }

  // Interrupts are sampled at an instruction boundary before the next opcode
  // fetch (real Z80 timing). EI enables interrupts only after the instruction
  // that follows EI. While halted, a step without an accepted interrupt takes
  // 4 T-states; an accepted interrupt takes 11 (NMI) / 13 (IRQ) / 19 (IM2)
  // without an extra HALT NOP cycle.
  step() {
    this.lastMCycles = [];
    this.lastContention = 0;
    this._recording = true;
    const ic = this.acceptInterrupt();
    if (ic) return this.finishCycles(ic);
    if (this.halted) {
      this._recording = false;
      this.lastMCycles.push({ kind: 'INT', addr: 0, tStates: 4 });
      this.cycles += 4;
      return 4;
    }
    const eiAtStart = this.eiDelay;
    const op = this.fetchOpcode();
    let cycles;
    if (op === 0xcb) cycles = this.execCB();
    else if (op === 0xed) cycles = this.execED();
    else if (op === 0xdd) cycles = this.execIndexed('ix');
    else if (op === 0xfd) cycles = this.execIndexed('iy');
    else cycles = this.execMain(op, null, null);
    if (eiAtStart && this.eiDelay) {
      this.eiDelay = false;
      this.iff1 = true; this.iff2 = true;
    }
    return this.finishCycles(cycles);
  }
}

export default Z80;
