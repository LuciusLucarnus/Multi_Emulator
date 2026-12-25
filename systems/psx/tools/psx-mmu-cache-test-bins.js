#!/usr/bin/env node
/**
 * Builds PolyCore's Round-44 PSX MMU/TLB and cache test programs into
 * tests/psx/programs/*.hex.
 *
 * Every program is self-checking: it writes a pass bitmask to 8001F000h and
 * marker 600Dh to 8001F004h, logs values at 8001F010h+ and (for exception
 * programs) uses the general exception handler at 80000080h, which records
 * Cause/EPC/BadVAddr/Context/Status/EntryHi at 8001E000h, counts exceptions
 * at 8001E030h and resumes at the address stored in 8001E044h (or EPC+4).
 * Expected values follow the documented Round-44 TLB/cache model in
 * systems/psx/README.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assembleMips } from './asm-mips.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
export const ROUND44_OUT_DIR = join(ROOT, 'tests', 'psx', 'programs');
export const ROUND44_ORIGIN = 0x80000000;
export const ROUND44_MAIN = 0x80000400;
export const ROUND44_HANDLER = 0x80000080;
export const ROUND44_LOG_BASE = 0x8001f000;
export const ROUND44_HANDLER_LOG_BASE = 0x8001e000;
export const ROUND44_EXCEPTION_COUNT = 0x8001e030;
export const ROUND44_RESUME_SLOT = 0x8001e044;

export const ROUND44_TLB_FLAGS = Object.freeze({
  G: 0x100,
  V: 0x200,
  D: 0x400,
  N: 0x800,
  RW: 0x700,
  RO: 0x300,
  RW_UNCACHED: 0xf00,
});

export const ROUND44_FIXTURES = Object.freeze({
  biosWord0: 0x11223344,
  biosWordLast: 0x99aabbcc,
  expansionWord0: 0xa1b2c3d4,
  expansionWord100: 0x10203040,
  hwRegisterBase: 0x1f801000,
  hwRegisterEnd: 0x1f80101f,
  hwRegisterDefault: 0,
});

export const ROUND44_HANDLER_SOURCE = `_exception_handler:
  lui $k1, 0x8001
  ori $k1, $k1, 0xE000
  mfc0 $k0, $cause
  nop
  sw $k0, 0($k1)
  mfc0 $k0, $epc
  nop
  sw $k0, 4($k1)
  mfc0 $k0, $badvaddr
  nop
  sw $k0, 8($k1)
  mfc0 $k0, $context
  nop
  sw $k0, 12($k1)
  mfc0 $k0, $status
  nop
  sw $k0, 16($k1)
  mfc0 $k0, $entryhi
  nop
  sw $k0, 20($k1)
  lw $k0, 0x30($k1)
  nop
  addiu $k0, $k0, 1
  sw $k0, 0x30($k1)
  addiu $k1, $k1, 0x44
  lw $k0, 0($k1)
  nop
  beq $k0, $zero, _handler_epc_plus4
  nop
  sw $zero, 0($k1)
  jr $k0
  rfe
_handler_epc_plus4:
  mfc0 $k0, $epc
  nop
  addiu $k0, $k0, 4
  jr $k0
  rfe`;

function hex32(value) {
  return `0x${(Number(value) >>> 0).toString(16).padStart(8, '0')}`;
}

class Builder {
  constructor(name, options = {}) {
    this.name = name;
    this.handler = !!options.handler;
    this.lines = [];
    this.sections = [];
    this.checks = 0;
    this.logOffset = 0x10;
    this.logs = {};
    this.uid = 0;
  }

  emit(line) {
    this.lines.push(line);
  }

  li(reg, value) {
    this.emit(`  li ${reg}, ${typeof value === 'string' ? value : hex32(value)}`);
  }

  nop() {
    this.emit('  nop');
  }

  setCop0(name, value) {
    this.li('$t0', value);
    this.emit(`  mtc0 $t0, $${name}`);
  }

  readCop0(reg, name) {
    this.emit(`  mfc0 ${reg}, $${name}`);
    this.nop();
  }

  setResume(label) {
    this.li('$t0', label);
    this.li('$t1', ROUND44_RESUME_SLOT);
    this.emit('  sw $t0, 0($t1)');
  }

  setupTlb({ index, entryHi = 0, entryLo0 = 0, entryLo1 = 0, pageMask = 0 }) {
    this.setCop0('entryhi', entryHi);
    this.setCop0('entrylo0', entryLo0);
    this.setCop0('entrylo1', entryLo1);
    this.setCop0('pagemask', pageMask);
    this.setCop0('index', ((index & 0x3f) << 8) >>> 0);
    this.emit('  tlbwi');
    this.nop();
  }

  initBcc(reg = '$s0') {
    this.li(reg, 0xfffe0130);
  }

  writeBcc(value, reg = '$s0') {
    this.li('$t0', value);
    this.emit(`  sw $t0, 0(${reg})`);
  }

  setIsC(enabled) {
    this.emit('  mfc0 $t0, $status');
    this.nop();
    if (enabled) {
      this.li('$t1', 0x00010000);
      this.emit('  or $t0, $t0, $t1');
    } else {
      this.li('$t1', 0xfffeffff);
      this.emit('  and $t0, $t0, $t1');
    }
    this.emit('  mtc0 $t0, $status');
  }

  flushICache() {
    const id = this.uid++;
    const tagLoop = `_flush_tag_${id}`;
    const dataLoop = `_flush_data_${id}`;
    this.writeBcc(0x00000804);
    this.setIsC(true);
    this.li('$a0', 0);
    this.li('$a1', 0x1000);
    this.emit(`${tagLoop}:`);
    this.emit('  sw $zero, 0($a0)');
    this.emit('  addiu $a0, $a0, 16');
    this.emit(`  bne $a0, $a1, ${tagLoop}`);
    this.nop();
    this.setIsC(false);
    this.writeBcc(0x00000800);
    this.setIsC(true);
    this.li('$a0', 0);
    this.li('$a1', 0x1000);
    this.emit(`${dataLoop}:`);
    this.emit('  sw $zero, 0($a0)');
    this.emit('  addiu $a0, $a0, 4');
    this.emit(`  bne $a0, $a1, ${dataLoop}`);
    this.nop();
    this.setIsC(false);
    this.writeBcc(0x0001e988);
  }

  section(org, fn) {
    const saved = this.lines;
    this.lines = [];
    fn();
    const sectionLines = this.lines;
    this.lines = saved;
    this.sections.push(`.org ${hex32(org)}`, ...sectionLines);
  }

  _compareT1({ expected = null, label = null, mask = 0xffffffff } = {}) {
    if (this.checks >= 32) throw new Error(`${this.name}: more than 32 checks`);
    const bit = this.checks++;
    const fullMask = (mask >>> 0) === 0xffffffff;
    if (!fullMask) {
      this.li('$t2', mask);
      this.emit('  and $t1, $t1, $t2');
    }
    if (label) {
      this.li('$t3', label);
      if (!fullMask) this.emit('  and $t3, $t3, $t2');
    } else {
      const masked = ((Number(expected) >>> 0) & (Number(mask) >>> 0)) >>> 0;
      this.li('$t3', masked);
    }
    this.emit('  xor $t4, $t1, $t3');
    this.emit('  sltiu $t4, $t4, 1');
    this.emit(`  sll $t4, $t4, ${bit}`);
    this.emit('  or $s6, $s6, $t4');
  }

  checkReg(reg, expected, mask = 0xffffffff) {
    this.emit(`  or $t1, ${reg}, $zero`);
    this._compareT1({ expected, mask });
  }

  checkRegLabel(reg, label, mask = 0xffffffff) {
    this.emit(`  or $t1, ${reg}, $zero`);
    this._compareT1({ label, mask });
  }

  checkCop0(name, expected, mask = 0xffffffff) {
    this.emit(`  mfc0 $t1, $${name}`);
    this.nop();
    this._compareT1({ expected, mask });
  }

  checkMem(address, expected, mask = 0xffffffff) {
    this.li('$t1', address);
    this.emit('  lw $t1, 0($t1)');
    this.nop();
    this._compareT1({ expected, mask });
  }

  checkMemLabel(address, label, mask = 0xffffffff) {
    this.li('$t1', address);
    this.emit('  lw $t1, 0($t1)');
    this.nop();
    this._compareT1({ label, mask });
  }

  _logSlot(key) {
    if (Object.prototype.hasOwnProperty.call(this.logs, key)) throw new Error(`${this.name}: duplicate log ${key}`);
    const offset = this.logOffset;
    this.logOffset += 4;
    this.logs[key] = { offset };
    return offset;
  }

  logReg(key, reg) {
    const offset = this._logSlot(key);
    this.emit(`  sw ${reg}, ${hex32(offset)}($s7)`);
  }

  /** Log a register value while Status.IsC is set: briefly leave isolation for the RAM store. */
  logRegIso(key, reg) {
    this.setIsC(false);
    this.logReg(key, reg);
    this.setIsC(true);
  }

  logCop0(key, name) {
    const offset = this._logSlot(key);
    this.emit(`  mfc0 $t1, $${name}`);
    this.nop();
    this.emit(`  sw $t1, ${hex32(offset)}($s7)`);
  }

  logMem(key, address) {
    const offset = this._logSlot(key);
    this.li('$t1', address);
    this.emit('  lw $t1, 0($t1)');
    this.nop();
    this.emit(`  sw $t1, ${hex32(offset)}($s7)`);
  }

  logMemReg(key, baseReg, offsetInBase = 0) {
    const offset = this._logSlot(key);
    this.emit(`  lw $t1, ${offsetInBase}(${baseReg})`);
    this.nop();
    this.emit(`  sw $t1, ${hex32(offset)}($s7)`);
  }

  logSymbol(key, label) {
    const offset = this._logSlot(key);
    this.li('$t1', label);
    this.emit(`  sw $t1, ${hex32(offset)}($s7)`);
  }

  build() {
    const lines = [
      `; PolyCore Round 44 MMU/cache test program: ${this.name}`,
      '_start:',
      `  li $s7, ${hex32(ROUND44_LOG_BASE)}`,
      '  li $s6, 0',
      '  j _main',
      '  nop',
    ];
    if (this.handler) {
      lines.push(`.org ${hex32(ROUND44_HANDLER)}`, ROUND44_HANDLER_SOURCE);
    }
    lines.push(`.org ${hex32(ROUND44_MAIN)}`, '_main:');
    lines.push('  mtc0 $zero, $status');
    if (this.handler) {
      lines.push(
        '  li $t0, 0x8001E030',
        '  sw $zero, 0($t0)',
        '  sw $zero, 0x14($t0)',
      );
    }
    lines.push(...this.lines);
    lines.push(
      '_finish:',
      '  sw $s6, 0($s7)',
      '  li $t0, 0x600d',
      '  sw $t0, 4($s7)',
      '_halt:',
      '  j _halt',
      '  nop',
    );
    lines.push(...this.sections, '');
    const source = lines.join('\n');
    const passMask = this.checks === 32 ? 0xffffffff : ((2 ** this.checks - 1) >>> 0);
    return {
      filename: `${this.name}.hex`,
      origin: ROUND44_ORIGIN,
      source,
      checks: this.checks,
      passMask,
      logs: this.logs,
    };
  }
}

// 1. TLB register masks, TLBR/TLBWI round trip, Index/Context/BadVAddr, Random, SwC.
function programTlbRegisters() {
  const p = new Builder('tlb-registers');
  p.checkCop0('entryhi', 0);
  p.checkCop0('entrylo0', 0);
  p.checkCop0('entrylo1', 0);
  p.checkCop0('pagemask', 0);
  p.checkCop0('index', 0);
  p.checkCop0('context', 0);
  p.checkCop0('badvaddr', 0);

  p.setCop0('entryhi', 0xffffffff);
  p.checkCop0('entryhi', 0xfffff0ff);
  p.logCop0('entryhi_mask', 'entryhi');
  p.setCop0('entrylo0', 0xffffffff);
  p.checkCop0('entrylo0', 0xffffff07);
  p.logCop0('entrylo0_mask', 'entrylo0');
  p.setCop0('entrylo1', 0xffffffff);
  p.checkCop0('entrylo1', 0xffffff07);
  p.logCop0('entrylo1_mask', 'entrylo1');
  p.setCop0('pagemask', 0xffffffff);
  p.checkCop0('pagemask', 0x01ffe000);
  p.logCop0('pagemask_mask', 'pagemask');

  p.setCop0('index', 0xffffffff);
  p.checkCop0('index', 0x00003f00);
  p.logCop0('index_mask', 'index');
  p.setCop0('index', 0x00000005);
  p.checkCop0('index', 0);

  p.setCop0('context', 0xffffffff);
  p.checkCop0('context', 0xffe00000);
  p.setCop0('context', 0x80000000);
  p.checkCop0('context', 0x80000000);
  p.logCop0('context_base', 'context');

  p.setCop0('badvaddr', 0x12345678);
  p.checkCop0('badvaddr', 0);

  p.readCop0('$s0', 'random');
  p.checkReg('$s0', 0, 0xffffc0ff);
  p.logReg('random', '$s0');

  p.setupTlb({
    index: 5,
    entryHi: 0xfffff0ff,
    entryLo0: 0xffffff07,
    entryLo1: 0x12345600,
    pageMask: 0x01ffe000,
  });
  p.setCop0('entryhi', 0);
  p.setCop0('entrylo0', 0);
  p.setCop0('entrylo1', 0);
  p.setCop0('pagemask', 0);
  p.emit('  tlbr');
  p.nop();
  p.checkCop0('entryhi', 0xfffff0ff);
  p.checkCop0('entrylo0', 0xffffff07);
  p.checkCop0('entrylo1', 0x12345600);
  p.checkCop0('pagemask', 0x01ffe000);
  p.checkCop0('index', 0x00000500);
  p.logCop0('tlb_entryhi', 'entryhi');
  p.logCop0('tlb_entrylo0', 'entrylo0');
  p.logCop0('tlb_entrylo1', 'entrylo1');
  p.logCop0('tlb_pagemask', 'pagemask');

  p.setupTlb({
    index: 63,
    entryHi: 0x0000e000,
    entryLo0: 0x00100000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0,
    pageMask: 0,
  });
  p.setCop0('index', 63 << 8);
  p.emit('  tlbr');
  p.nop();
  p.checkCop0('entryhi', 0x0000e000);
  p.logCop0('tlb63_entryhi', 'entryhi');

  p.li('$v0', 0);
  p.emit('  swc');
  p.emit('  addiu $v0, $v0, 1');
  p.checkReg('$v0', 1);
  return p.build();
}

// 2. TLBP hit/miss/PID/global/entry 63 and duplicate first-hit-wins.
function programTlbProbe() {
  const p = new Builder('tlb-probe');
  p.setupTlb({
    index: 2,
    entryHi: 0x00004000 | 5,
    entryLo0: 0x00100000 | 0x600,
    entryLo1: 0x00101000 | 0x600,
  });
  p.setupTlb({
    index: 9,
    entryHi: 0x00006000,
    entryLo0: 0x00102000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0x00103000 | ROUND44_TLB_FLAGS.RW,
  });
  p.setupTlb({
    index: 63,
    entryHi: 0x0000e000 | 5,
    entryLo0: 0x00104000 | 0x600,
    entryLo1: 0x00105000 | 0x600,
  });
  p.setupTlb({
    index: 5,
    entryHi: 0x0000a000,
    entryLo0: 0x0010a000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0,
  });
  p.setupTlb({
    index: 10,
    entryHi: 0x0000a000,
    entryLo0: 0x0010b000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0,
  });

  const probe = (key, expected, logKey = null) => {
    p.setCop0('entryhi', key);
    p.emit('  tlbp');
    p.checkCop0('index', expected);
    if (logKey) p.logCop0(logKey, 'index');
  };
  probe(0x00004000 | 5, 2 << 8, 'probe_hit');
  probe(0x00004000 | 6, 0x80000000, 'probe_pid_miss');
  probe(0x00006000 | 6, 9 << 8, 'probe_global');
  probe(0x0000e000 | 5, 63 << 8, 'probe_entry63');
  probe(0x0000f000 | 5, 63 << 8, 'probe_entry63_odd');
  probe(0x0000a000, 5 << 8, 'probe_duplicate');
  probe(0x00002000 | 7, 0x80000000, 'probe_miss');

  // Duplicate translation: entry 5 (lower index) must win over entry 10.
  p.setCop0('entryhi', 0);
  p.li('$t0', 0x0000a010);
  p.li('$t1', 0x12345678);
  p.emit('  sw $t1, 0($t0)');
  p.li('$t0', 0x8010a010);
  p.emit('  lw $v0, 0($t0)');
  p.nop();
  p.checkReg('$v0', 0x12345678);
  p.checkMem(0x8010b010, 0);
  p.logReg('translation_first', '$v0');
  return p.build();
}

// 3. Random countdown and TLBWR random slot (wired entries 0..7 stay).
function programTlbRandom() {
  const p = new Builder('tlb-random');
  p.setCop0('entryhi', 0x00020000);
  p.setCop0('entrylo0', 0x0010c000 | ROUND44_TLB_FLAGS.RW);
  p.setCop0('entrylo1', 0);
  p.setCop0('pagemask', 0);
  p.setCop0('index', 0);
  p.emit('  tlbwi');
  p.nop();
  p.setupTlb({
    index: 7,
    entryHi: 0x00022000,
    entryLo0: 0x0010e000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0,
  });

  p.readCop0('$s0', 'random');
  p.readCop0('$s1', 'random');
  p.emit('  subu $s2, $s0, $s1');
  p.logReg('random1', '$s0');
  p.logReg('random2', '$s1');
  p.logReg('random_diff', '$s2');
  p.checkReg('$s2', 0x200);
  p.checkReg('$s0', 0, 0xffffc0ff);

  p.setCop0('entryhi', 0x00024000);
  p.setCop0('entrylo0', 0x0010d000 | ROUND44_TLB_FLAGS.RW);
  p.setCop0('entrylo1', 0);
  p.setCop0('pagemask', 0);
  p.emit('  tlbwr');
  p.nop();
  p.emit('  tlbp');
  p.checkCop0('index', 0, 0xffffc0ff); // only bits [13:8], P bit clear
  p.readCop0('$s3', 'index');
  p.logReg('tlbwr_index', '$s3');

  p.emit('  tlbr');
  p.nop();
  p.checkCop0('entryhi', 0x00024000);
  p.checkCop0('entrylo0', 0x0010d000 | ROUND44_TLB_FLAGS.RW);
  p.checkCop0('pagemask', 0);
  p.logCop0('tlbwr_entryhi', 'entryhi');
  p.logCop0('tlbwr_entrylo0', 'entrylo0');

  p.setCop0('index', 0);
  p.emit('  tlbr');
  p.nop();
  p.checkCop0('entryhi', 0x00020000);
  p.logCop0('locked0_entryhi', 'entryhi');
  p.setCop0('index', 7 << 8);
  p.emit('  tlbr');
  p.nop();
  p.checkCop0('entryhi', 0x00022000);
  p.logCop0('locked7_entryhi', 'entryhi');
  return p.build();
}

// 4. KUSEG TLB mapping to RAM, aliases, byte/half stores, N-bit mapping.
function programTlbMapRam() {
  const p = new Builder('tlb-map-ram');
  p.setupTlb({
    index: 0,
    entryHi: 0x00010000,
    entryLo0: 0x00100000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0x00101000 | ROUND44_TLB_FLAGS.RW,
  });
  p.setupTlb({
    index: 1,
    entryHi: 0x00012000,
    entryLo0: 0x00102000 | ROUND44_TLB_FLAGS.RW_UNCACHED,
    entryLo1: 0x00103000 | ROUND44_TLB_FLAGS.RW_UNCACHED,
  });

  p.li('$t5', 0x11112222);
  p.li('$t6', 0x00010040);
  p.emit('  sw $t5, 0($t6)');
  p.emit('  lw $v0, 0($t6)');
  p.nop();
  p.checkReg('$v0', 0x11112222);
  p.logReg('tlb_word_virtual', '$v0');
  p.li('$a0', 0x80100040);
  p.emit('  lw $v1, 0($a0)');
  p.nop();
  p.checkReg('$v1', 0x11112222);
  p.logReg('tlb_word_physical', '$v1');

  p.li('$t5', 0xaa);
  p.emit('  sb $t5, 1($t6)');
  p.li('$t5', 0xbbcc);
  p.emit('  sh $t5, 2($t6)');
  p.emit('  lw $v0, 0($t6)');
  p.nop();
  p.checkReg('$v0', 0xbbccaa22);
  p.emit('  lw $v1, 0($a0)');
  p.nop();
  p.checkReg('$v1', 0xbbccaa22);
  p.logReg('tlb_halfword', '$v0');

  p.li('$t5', 0x33334444);
  p.li('$t6', 0x00011010);
  p.emit('  sw $t5, 0($t6)');
  p.emit('  lw $v0, 0($t6)');
  p.nop();
  p.checkReg('$v0', 0x33334444);
  p.li('$a0', 0x80101010);
  p.emit('  lw $v1, 0($a0)');
  p.nop();
  p.checkReg('$v1', 0x33334444);
  p.logReg('tlb_odd_page', '$v1');

  p.li('$t6', 0x00010020);
  p.li('$t5', 0xaaaa0001);
  p.emit('  sw $t5, 0($t6)');
  p.li('$t6', 0x00011020);
  p.li('$t5', 0xbbbb0002);
  p.emit('  sw $t5, 0($t6)');
  p.checkMem(0x80100020, 0xaaaa0001);
  p.checkMem(0x80101020, 0xbbbb0002);

  p.li('$a0', 0xa0102000);
  p.li('$t5', 0x55667788);
  p.emit('  sw $t5, 0($a0)');
  p.li('$t6', 0x00012000);
  p.emit('  lw $v0, 0($t6)');
  p.nop();
  p.checkReg('$v0', 0x55667788);
  p.logReg('noncacheable_load', '$v0');
  p.li('$t6', 0x00013000);
  p.li('$t5', 0x99aabbcc);
  p.emit('  sw $t5, 0($t6)');
  p.li('$a0', 0xa0103000);
  p.emit('  lw $v1, 0($a0)');
  p.nop();
  p.checkReg('$v1', 0x99aabbcc);
  p.logReg('noncacheable_store', '$v1');
  return p.build();
}

// 5. EntryLo0/EntryLo1 pair, ASID mismatch probe, single-page odd EntryHi bit 12.
function programTlbMapPair() {
  const p = new Builder('tlb-map-pair');
  p.setupTlb({
    index: 2,
    entryHi: 0x00020000 | 5,
    entryLo0: 0x00110000 | 0x600,
    entryLo1: 0x00111000 | 0x600,
  });
  p.setCop0('entryhi', 0x00020005);
  p.li('$t5', 0xaaaa0001);
  p.li('$t6', 0x00020040);
  p.emit('  sw $t5, 0($t6)');
  p.li('$t5', 0xbbbb0002);
  p.li('$t6', 0x00021040);
  p.emit('  sw $t5, 0($t6)');
  p.emit('  lw $v0, 0($t6)');
  p.nop();
  p.checkReg('$v0', 0xbbbb0002);
  p.li('$t6', 0x00020040);
  p.emit('  lw $v0, 0($t6)');
  p.nop();
  p.checkReg('$v0', 0xaaaa0001);
  p.checkMem(0x80110040, 0xaaaa0001);
  p.checkMem(0x80111040, 0xbbbb0002);
  p.logMem('pair_even_phys', 0x80110040);
  p.logMem('pair_odd_phys', 0x80111040);

  p.setupTlb({
    index: 3,
    entryHi: 0x00025000,
    entryLo0: 0x00112000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0,
  });
  p.li('$t5', 0xcccc0003);
  p.li('$t6', 0x00025080);
  p.emit('  sw $t5, 0($t6)');
  p.emit('  lw $v0, 0($t6)');
  p.nop();
  p.checkReg('$v0', 0xcccc0003);
  p.checkMem(0x80112080, 0xcccc0003);
  p.setCop0('index', 3 << 8);
  p.emit('  tlbr');
  p.nop();
  p.checkCop0('entryhi', 0x00025000);
  p.logCop0('single_page_entryhi', 'entryhi');
  p.logReg('single_page_virtual', '$v0');

  p.setCop0('entryhi', 0x00020006);
  p.emit('  tlbp');
  p.checkCop0('index', 0x80000000);
  p.logCop0('asid_miss_index', 'index');
  return p.build();
}

// 6. PageMask 16 KiB / 64 KiB paired pages and TLBP ignoring pair offset bits.
function programTlbPageMask() {
  const p = new Builder('tlb-page-mask');
  p.setupTlb({
    index: 5,
    entryHi: 0x00040000,
    entryLo0: 0x00110000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0x00114000 | ROUND44_TLB_FLAGS.RW,
    pageMask: 0x00006000,
  });
  p.setupTlb({
    index: 6,
    entryHi: 0x00080000,
    entryLo0: 0x00120000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0x00130000 | ROUND44_TLB_FLAGS.RW,
    pageMask: 0x0001e000,
  });
  p.checkCop0('pagemask', 0x0001e000);
  p.logCop0('pagemask_64k', 'pagemask');

  const storeCheck = (vaddr, value, physAddr, logKey) => {
    p.li('$t5', vaddr);
    p.li('$t6', value);
    p.emit('  sw $t6, 0($t5)');
    p.emit('  lw $v0, 0($t5)');
    p.nop();
    p.checkReg('$v0', value);
    p.checkMem(physAddr, value);
    if (logKey) p.logReg(logKey, '$v0');
  };
  storeCheck(0x00041234, 0x11110001, 0x80111234, 'page16k_even');
  storeCheck(0x00045234, 0x22220002, 0x80115234, 'page16k_odd');
  storeCheck(0x00081234, 0x33330003, 0x80121234, 'page64k_even');
  storeCheck(0x00091234, 0x44440004, 0x80131234, 'page64k_odd');

  const probe = (key, expected, logKey) => {
    p.setCop0('entryhi', key);
    p.emit('  tlbp');
    p.checkCop0('index', expected);
    p.logCop0(logKey, 'index');
  };
  probe(0x00040000, 5 << 8, 'probe_16k_even');
  probe(0x00044000, 5 << 8, 'probe_16k_odd');
  probe(0x00080000, 6 << 8, 'probe_64k_even');
  probe(0x00090000, 6 << 8, 'probe_64k_odd');
  return p.build();
}

// 7. Context/BadVAddr on refill faults and PTEBase preservation.
function programTlbContext() {
  const p = new Builder('tlb-context', { handler: true });
  p.setCop0('context', 0x80000000);
  p.logCop0('context_pte_base', 'context');

  p.li('$t5', 0x00001234);
  p.emit('_fault1:');
  p.emit('  lw $v0, 0($t5)');
  p.checkMem(0x8001e000, 2 << 2, 0x0000007c);
  p.checkMem(0x8001e000, 0, 0x80000000);
  p.checkMemLabel(0x8001e004, '_fault1');
  p.checkMem(0x8001e008, 0x00001234);
  p.checkMem(0x8001e00c, 0x80000004);
  p.logMem('fault1_badvaddr', 0x8001e008);
  p.logMem('fault1_context', 0x8001e00c);

  p.li('$t5', 0x00023454);
  p.li('$t6', 0x55556666);
  p.emit('_fault2:');
  p.emit('  sw $t6, 0($t5)');
  p.checkMem(0x8001e000, 3 << 2, 0x0000007c);
  p.checkMemLabel(0x8001e004, '_fault2');
  p.checkMem(0x8001e008, 0x00023454);
  p.checkMem(0x8001e00c, 0x8000008c);
  p.logMem('fault2_context', 0x8001e00c);

  p.setCop0('context', 0x20000000);
  p.checkCop0('context', 0x2000008c);
  p.logCop0('context_rebased', 'context');

  p.li('$t5', 0x00034568);
  p.emit('_fault3:');
  p.emit('  lw $v0, 0($t5)');
  p.checkMem(0x8001e000, 2 << 2, 0x0000007c);
  p.checkMemLabel(0x8001e004, '_fault3');
  p.checkMem(0x8001e008, 0x00034568);
  p.checkMem(0x8001e00c, 0x200000d0);
  p.logMem('fault3_context', 0x8001e00c);
  p.checkMem(0x8001e030, 3);
  return p.build();
}

// 8. Refill faults: TLBL/TLBS, EPC, BadVAddr, Context, no store side effect.
function programTlbExceptionRefill() {
  const p = new Builder('tlb-exception-refill', { handler: true });
  p.li('$t5', 0x00003020);
  p.emit('_load_fault:');
  p.emit('  lw $v0, 0($t5)');
  p.checkMem(0x8001e000, 2 << 2, 0x0000007c);
  p.checkMem(0x8001e000, 0, 0x80000000);
  p.checkMemLabel(0x8001e004, '_load_fault');
  p.checkMem(0x8001e008, 0x00003020);
  p.checkMem(0x8001e00c, 0x0000000c);
  p.logMem('load_cause', 0x8001e000);
  p.logMem('load_badvaddr', 0x8001e008);

  p.li('$t5', 0x00004044);
  p.li('$t6', 0xdeadbeef);
  p.emit('_store_fault:');
  p.emit('  sw $t6, 0($t5)');
  p.checkMem(0x8001e000, 3 << 2, 0x0000007c);
  p.checkMem(0x8001e000, 0, 0x80000000);
  p.checkMemLabel(0x8001e004, '_store_fault');
  p.checkMem(0x8001e008, 0x00004044);
  p.checkMem(0x8001e00c, 0x00000010);
  p.checkMem(0x80004044, 0);
  p.logMem('store_cause', 0x8001e000);
  p.logMem('store_badvaddr', 0x8001e008);

  p.setResume('_resume_fetch');
  p.li('$t5', 0x00005000);
  p.emit('  jr $t5');
  p.nop();
  p.emit('_resume_fetch:');
  p.checkMem(0x8001e000, 2 << 2, 0x0000007c);
  p.checkMem(0x8001e000, 0, 0x80000000);
  p.checkMem(0x8001e004, 0x00005000);
  p.checkMem(0x8001e008, 0x00005000);
  p.checkMem(0x8001e00c, 0x00000014);
  p.logMem('fetch_cause', 0x8001e000);
  p.logMem('fetch_epc', 0x8001e004);
  p.checkMem(0x8001e030, 3);
  return p.build();
}

// 9. Invalid entries (V=0) raise TLBL/TLBS on even/odd pages.
function programTlbExceptionInvalid() {
  const p = new Builder('tlb-exception-invalid', { handler: true });
  p.setupTlb({
    index: 0,
    entryHi: 0x00010000,
    entryLo0: 0x00100000 | ROUND44_TLB_FLAGS.D,
    entryLo1: 0x00101000 | ROUND44_TLB_FLAGS.RW,
  });
  p.li('$t5', 0x00010010);
  p.emit('_invalid_load:');
  p.emit('  lw $v0, 0($t5)');
  p.checkMem(0x8001e000, 2 << 2, 0x0000007c);
  p.checkMemLabel(0x8001e004, '_invalid_load');
  p.checkMem(0x8001e008, 0x00010010);
  p.logMem('invalid_load_cause', 0x8001e000);

  p.li('$t5', 0x00010020);
  p.li('$t6', 0x12345678);
  p.emit('_invalid_store:');
  p.emit('  sw $t6, 0($t5)');
  p.checkMem(0x8001e000, 3 << 2, 0x0000007c);
  p.checkMemLabel(0x8001e004, '_invalid_store');
  p.checkMem(0x8001e008, 0x00010020);
  p.checkMem(0x80100020, 0);
  p.logMem('invalid_store_cause', 0x8001e000);

  p.li('$t5', 0x00011030);
  p.li('$t6', 0x1234abcd);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x1234abcd);
  p.checkMem(0x80101030, 0x1234abcd);

  p.setupTlb({
    index: 1,
    entryHi: 0x00012000,
    entryLo0: 0x00102000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0x00103000 | ROUND44_TLB_FLAGS.D,
  });
  p.li('$t5', 0x00013040);
  p.emit('_invalid_odd:');
  p.emit('  lw $v0, 0($t5)');
  p.checkMem(0x8001e000, 2 << 2, 0x0000007c);
  p.checkMemLabel(0x8001e004, '_invalid_odd');
  p.checkMem(0x8001e008, 0x00013040);
  p.logMem('invalid_odd_cause', 0x8001e000);

  p.li('$t5', 0x00012050);
  p.li('$t6', 0x55667788);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x55667788);
  p.checkMem(0x80102050, 0x55667788);
  p.checkMem(0x8001e030, 3);
  return p.build();
}

// 10. Modified entries (D=0) raise MOD=1 on store; load works; D=1 succeeds.
function programTlbExceptionModified() {
  const p = new Builder('tlb-exception-modified', { handler: true });
  p.li('$a0', 0xa0106040);
  p.li('$t5', 0x11223344);
  p.emit('  sw $t5, 0($a0)');
  p.setupTlb({
    index: 0,
    entryHi: 0x00014000,
    entryLo0: 0x00106000 | 0x300,
    entryLo1: 0x00107000 | ROUND44_TLB_FLAGS.RW,
  });
  p.li('$t5', 0x00014040);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x11223344);
  p.logReg('modified_load_ok', '$v0');

  p.li('$t5', 0x00014044);
  p.li('$t6', 0xcafebabe);
  p.emit('_modified_store:');
  p.emit('  sw $t6, 0($t5)');
  p.checkMem(0x8001e000, 1 << 2, 0x0000007c);
  p.checkMemLabel(0x8001e004, '_modified_store');
  p.checkMem(0x8001e008, 0x00014044);
  p.checkMem(0x80106044, 0);
  p.logMem('modified_cause', 0x8001e000);
  p.logMem('modified_badvaddr', 0x8001e008);

  p.setupTlb({
    index: 0,
    entryHi: 0x00014000,
    entryLo0: 0x00106000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0x00107000 | ROUND44_TLB_FLAGS.RW,
  });
  p.li('$t5', 0x00014044);
  p.li('$t6', 0xcafebabe);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0xcafebabe);
  p.checkMem(0x80106044, 0xcafebabe);
  p.logReg('modified_after_dirty', '$v0');

  p.li('$t5', 0x00015044);
  p.li('$t6', 0x0badf00d);
  p.emit('  sw $t6, 0($t5)');
  p.checkMem(0x80107044, 0x0badf00d);

  p.setupTlb({
    index: 1,
    entryHi: 0x00016000,
    entryLo0: 0x00108000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0x00109000 | 0x300,
  });
  p.li('$t5', 0x00017080);
  p.li('$t6', 0x12345678);
  p.emit('_modified_odd:');
  p.emit('  sw $t6, 0($t5)');
  p.checkMem(0x8001e000, 1 << 2, 0x0000007c);
  p.checkMemLabel(0x8001e004, '_modified_odd');
  p.checkMem(0x8001e008, 0x00017080);
  p.checkMem(0x80109080, 0);
  p.logMem('modified_odd_cause', 0x8001e000);
  p.checkMem(0x8001e030, 2);
  return p.build();
}

// 11. Refill fault in branch delay slots: BD/BT, EPC=branch, BadVAddr.
function programTlbExceptionDelay() {
  const p = new Builder('tlb-exception-delay', { handler: true });
  p.setResume('_after_taken');
  p.li('$t0', 1);
  p.li('$t1', 1);
  p.li('$s0', 0x00020040);
  p.emit('_branch_taken:');
  p.emit('  beq $t0, $t1, _after_taken');
  p.emit('  lw $v0, 0($s0)');
  p.emit('_after_taken:');
  p.checkMem(0x8001e000, 2 << 2, 0x0000007c);
  p.checkMem(0x8001e000, 0xc0000000, 0xc0000000);
  p.checkMemLabel(0x8001e004, '_branch_taken');
  p.checkMem(0x8001e008, 0x00020040);
  p.logMem('delay_taken_cause', 0x8001e000);
  p.logMem('delay_taken_epc', 0x8001e004);

  p.setResume('_after_nottaken');
  p.li('$t0', 1);
  p.li('$t1', 1);
  p.li('$s0', 0x00021040);
  p.emit('_branch_nottaken:');
  p.emit('  bne $t0, $t1, _after_nottaken');
  p.emit('  lw $v0, 0($s0)');
  p.emit('_after_nottaken:');
  p.checkMem(0x8001e000, 2 << 2, 0x0000007c);
  p.checkMem(0x8001e000, 0x80000000, 0xc0000000);
  p.checkMemLabel(0x8001e004, '_branch_nottaken');
  p.checkMem(0x8001e008, 0x00021040);
  p.logMem('delay_nottaken_cause', 0x8001e000);
  p.logMem('delay_nottaken_epc', 0x8001e004);
  p.checkMem(0x8001e030, 2);
  return p.build();
}

// 12. KSEG0/KSEG1 direct maps without TLB, KSEG1 scratchpad bypass, KSEG2 BCC.
function programKsegAccess() {
  const p = new Builder('kseg-access');
  p.li('$t5', 0x80030500);
  p.li('$t6', 0x11112222);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x11112222);
  p.logReg('kseg0_value', '$v0');
  p.li('$t7', 0xa0030500);
  p.emit('  lw $v1, 0($t7)');
  p.nop();
  p.checkReg('$v1', 0x11112222);
  p.logReg('kseg1_value', '$v1');

  p.li('$t5', 0xa0030504);
  p.li('$t6', 0x33334444);
  p.emit('  sw $t6, 0($t5)');
  p.li('$t7', 0x80030504);
  p.emit('  lw $v0, 0($t7)');
  p.nop();
  p.checkReg('$v0', 0x33334444);

  p.li('$t5', 0x9f800000);
  p.li('$t6', 0x12345678);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x12345678);
  p.li('$t7', 0xbf800000);
  p.emit('  lw $v1, 0($t7)');
  p.nop();
  p.checkReg('$v1', 0);
  p.li('$t6', 0x55667788);
  p.emit('  sw $t6, 0($t7)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x12345678);
  p.logReg('scratchpad_kseg0', '$v0');

  p.li('$t5', 0x9ffffffc);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.li('$t5', 0xbffffffc);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);

  p.li('$t5', 0xfffe0130);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x0001e988);
  p.logReg('bcc_default', '$v0');
  p.li('$t5', 0xfffe0100);
  p.li('$t6', 0x12345678);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  return p.build();
}

// 13. RAM mirror across first 8 MiB, wrap, outside mirror reads 0 / ignores writes.
function programMemoryRamMirror() {
  const p = new Builder('memory-ram-mirror');
  p.li('$t5', 0xa0010400);
  p.li('$t6', 0x11223344);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x11223344);
  for (const address of [0xa0210400, 0xa0410400, 0xa0610400, 0x80210400]) {
    p.li('$t5', address);
    p.emit('  lw $v0, 0($t5)');
    p.nop();
    p.checkReg('$v0', 0x11223344);
  }
  p.logMem('mirror_4m', 0xa0210400);
  p.logMem('mirror_6m', 0xa0610400);

  p.li('$t5', 0x80610404);
  p.li('$t6', 0x55667788);
  p.emit('  sw $t6, 0($t5)');
  p.checkMem(0xa0010404, 0x55667788);
  p.checkMem(0x80010404, 0x55667788);
  p.checkMem(0xa0010400, 0x11223344);

  p.li('$t5', 0xa01ffffc);
  p.li('$t6', 0x99aabbcc);
  p.emit('  sw $t6, 0($t5)');
  p.checkMem(0xa03ffffc, 0x99aabbcc);
  p.checkMem(0x803ffffc, 0x99aabbcc);
  p.logMem('mirror_last_word', 0xa03ffffc);

  p.li('$t5', 0x80800000);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.li('$t6', 0xdeadbeef);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.li('$t5', 0xa0800000);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.li('$t5', 0x9e000000);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.li('$t5', 0xbe000000);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.logReg('outside_read', '$v0');
  return p.build();
}

// 14. Scratchpad 1 KiB via KSEG0 and TLB, boundaries, KSEG1 alias, BCC disable.
function programMemoryScratchpad() {
  const p = new Builder('memory-scratchpad');
  p.setupTlb({
    index: 0,
    entryHi: 0x00030000,
    entryLo0: 0x1f800000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0,
  });
  p.initBcc();
  p.li('$t5', 0x9f800000);
  p.li('$t6', 0x11223344);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x11223344);
  p.li('$t7', 0x00030000);
  p.emit('  lw $v1, 0($t7)');
  p.nop();
  p.checkReg('$v1', 0x11223344);
  p.logReg('scratchpad_tlb_read', '$v1');

  p.li('$t6', 0xee);
  p.emit('  sb $t6, 1($t5)');
  p.emit('  lw $v0, 0($t7)');
  p.nop();
  p.checkReg('$v0', 0x1122ee44);
  p.li('$t6', 0x7788);
  p.emit('  sh $t6, 2($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x7788ee44);
  p.logReg('scratchpad_halfword', '$v0');

  p.li('$t7', 0x000303fc);
  p.li('$t6', 0xaabbccdd);
  p.emit('  sw $t6, 0($t7)');
  p.emit('  lw $v0, 0($t7)');
  p.nop();
  p.checkReg('$v0', 0xaabbccdd);
  p.checkMem(0x9f8003fc, 0xaabbccdd);
  p.logMem('scratchpad_last_word', 0x9f8003fc);

  p.li('$t5', 0x9f800400);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.li('$t6', 0x12345678);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.li('$t7', 0x00030400);
  p.emit('  lw $v0, 0($t7)');
  p.nop();
  p.checkReg('$v0', 0);

  p.li('$t7', 0xbf800000);
  p.emit('  lw $v0, 0($t7)');
  p.nop();
  p.checkReg('$v0', 0);
  p.li('$t6', 0x55667788);
  p.emit('  sw $t6, 0($t7)');
  p.li('$t5', 0x9f800000);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x7788ee44);

  p.writeBcc(0x0001e908);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.li('$t6', 0xdeadbeef);
  p.emit('  sw $t6, 0($t5)');
  p.writeBcc(0x0001e988);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x7788ee44);
  p.logReg('scratchpad_after_disable', '$v0');
  return p.build();
}

// 15. HW register window via KSEG1/KSEG0/KUSEG-TLB and unpopulated IO gap.
function programMemoryHwRegister() {
  const p = new Builder('memory-hw-register');
  p.setupTlb({
    index: 0,
    entryHi: 0x00050000,
    entryLo0: 0x1f801000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0,
  });
  p.li('$t5', 0xbf801004);
  p.li('$t6', 0x12345678);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x12345678);
  p.logReg('hw_kseg1_read', '$v0');
  p.li('$t7', 0x9f801004);
  p.emit('  lw $v0, 0($t7)');
  p.nop();
  p.checkReg('$v0', 0x12345678);
  p.li('$a0', 0x00050004);
  p.emit('  lw $v1, 0($a0)');
  p.nop();
  p.checkReg('$v1', 0x12345678);
  p.logReg('hw_tlb_read', '$v1');

  p.li('$t6', 0xcafebabe);
  p.emit('  sw $t6, 0($a0)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0xcafebabe);

  p.li('$t5', 0xbf801008);
  p.li('$t6', 0x0badf00d);
  p.emit('  sw $t6, 0($t5)');
  p.li('$a0', 0x00050008);
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0x0badf00d);

  p.li('$t5', 0xbf801030);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.li('$t6', 0x12345678);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.li('$a0', 0x00050030);
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0);
  p.logReg('hw_gap_read', '$v0');
  return p.build();
}

// 16. BIOS ROM reads via KSEG1/KSEG0/KUSEG-TLB, write ignore, boundary.
function programMemoryBios() {
  const p = new Builder('memory-bios');
  p.setupTlb({
    index: 0,
    entryHi: 0x00060000,
    entryLo0: 0x1fc00000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0,
  });
  p.li('$t5', 0xbfc00000);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', ROUND44_FIXTURES.biosWord0);
  p.logReg('bios_word0', '$v0');
  p.li('$t7', 0x9fc00000);
  p.emit('  lw $v1, 0($t7)');
  p.nop();
  p.checkReg('$v1', ROUND44_FIXTURES.biosWord0);
  p.li('$a0', 0x00060000);
  p.emit('  lw $v1, 0($a0)');
  p.nop();
  p.checkReg('$v1', ROUND44_FIXTURES.biosWord0);
  p.logReg('bios_tlb_read', '$v1');

  p.li('$t5', 0xbfc7fffc);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', ROUND44_FIXTURES.biosWordLast);
  p.checkMem(0x9fc7fffc, ROUND44_FIXTURES.biosWordLast);

  p.li('$t5', 0xbfc00000);
  p.li('$t6', 0xdeadbeef);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', ROUND44_FIXTURES.biosWord0);
  p.li('$a0', 0x00060000);
  p.li('$t6', 0xcafebabe);
  p.emit('  sw $t6, 0($a0)');
  p.emit('  lw $v1, 0($a0)');
  p.nop();
  p.checkReg('$v1', ROUND44_FIXTURES.biosWord0);

  p.li('$t5', 0xbfc80000);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.checkMem(0x9fc80000, 0);
  p.logReg('bios_outside', '$v0');
  return p.build();
}

// 17. Expansion 1 backing read/write via KSEG1/KSEG0/TLB, last word, expansion2/3 empty.
function programMemoryExpansion() {
  const p = new Builder('memory-expansion');
  p.setupTlb({
    index: 0,
    entryHi: 0x00070000,
    entryLo0: 0x1f000000 | ROUND44_TLB_FLAGS.RW,
    entryLo1: 0x1f001000 | ROUND44_TLB_FLAGS.RW,
  });
  p.li('$t5', 0xbf000000);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', ROUND44_FIXTURES.expansionWord0);
  p.logReg('expansion_word0', '$v0');
  p.li('$t7', 0x9f000000);
  p.emit('  lw $v1, 0($t7)');
  p.nop();
  p.checkReg('$v1', ROUND44_FIXTURES.expansionWord0);
  p.li('$a0', 0x00070000);
  p.emit('  lw $v1, 0($a0)');
  p.nop();
  p.checkReg('$v1', ROUND44_FIXTURES.expansionWord0);
  p.li('$t5', 0xbf000100);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', ROUND44_FIXTURES.expansionWord100);

  p.li('$t5', 0xbf001000);
  p.li('$t6', 0x55667788);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x55667788);
  p.checkMem(0x9f001000, 0x55667788);
  p.li('$a0', 0x00071000);
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0x55667788);
  p.logReg('expansion_write', '$v0');

  p.li('$t5', 0xbf7ffffc);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.li('$t6', 0x13579bdf);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x13579bdf);
  p.logReg('expansion_last_word', '$v0');

  for (const address of [0xbf802000, 0xbfa00000]) {
    p.li('$t5', address);
    p.emit('  lw $v0, 0($t5)');
    p.nop();
    p.checkReg('$v0', 0);
    p.li('$t6', 0x2468ace0);
    p.emit('  sw $t6, 0($t5)');
    p.emit('  lw $v0, 0($t5)');
    p.nop();
    p.checkReg('$v0', 0);
  }
  p.logReg('expansion_empty', '$v0');
  return p.build();
}

// 18. Unmapped physical gaps: reads return 0, writes ignored, no exception.
function programMemoryUnmapped() {
  const p = new Builder('memory-unmapped');
  const addresses = [
    ['gap_ram_mirror_end', 0x80800000],
    ['gap_physical_1e', 0x9e000000],
    ['gap_physical_1e_uncached', 0xbe000000],
    ['gap_scratchpad_end', 0x9f800400],
    ['gap_io', 0xbf801030],
    ['empty_expansion2', 0xbf802000],
    ['empty_expansion3', 0xbfa00000],
    ['bios_outside', 0xbfc80000],
    ['physical_end', 0xbffffffc],
  ];
  for (const [key, address] of addresses) {
    p.li('$t5', address);
    p.emit('  lw $v0, 0($t5)');
    p.nop();
    p.checkReg('$v0', 0);
    p.li('$t6', 0x12345678);
    p.emit('  sw $t6, 0($t5)');
    p.emit('  lw $v0, 0($t5)');
    p.nop();
    p.checkReg('$v0', 0);
    p.logReg(key, '$v0');
  }
  return p.build();
}

// 19. Cache-Control masks, KSEG2 internal window, I-cache IBLKSZ=1 vs 0 fill.
function programCacheControl() {
  const p = new Builder('cache-control');
  p.initBcc();
  p.li('$t5', 0xfffe0130);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x0001e988);
  p.logReg('bcc_default', '$v0');
  p.li('$t6', 0xffffffff);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0xfffffbbf);
  p.logReg('bcc_write_mask', '$v0');
  p.writeBcc(0x0001e988);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x0001e988);
  p.writeBcc(0x00000440);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.writeBcc(0x0001e988);

  p.li('$t5', 0xfffe0100);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.li('$t6', 0x12345678);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);

  p.flushICache();
  p.emit('  jal _routine_full');
  p.nop();
  p.checkReg('$v0', 0x1112);
  p.logReg('routine_full_return', '$v0');
  p.writeBcc(0x00000804);
  p.setIsC(true);
  p.emit('  lw $v0, 0($zero)');
  p.nop();
  p.checkReg('$v0', 0x0f);
  p.logRegIso('tag_full_valid', '$v0');
  p.setIsC(false);
  p.writeBcc(0x0001e988);

  p.flushICache();
  p.writeBcc(0x0001e888);
  p.emit('  jal _routine_partial');
  p.nop();
  p.emit('_main_after_partial:');
  p.li('$t5', 0xfffe0130);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x0001e988);
  p.logReg('bcc_restored', '$v0');

  p.section(0x80001000, () => {
    p.emit('_routine_full:');
    p.emit('  addiu $v0, $zero, 0x1111');
    p.emit('  addiu $v0, $v0, 1');
    p.emit('  jr $ra');
    p.nop();
  });
  p.section(0x80001200, () => {
    p.emit('_routine_partial:');
    p.emit('  j _partial_observe');
    p.nop();
  });
  p.section(0x80001400, () => {
    p.emit('_partial_observe:');
    p.writeBcc(0x00000804);
    p.setIsC(true);
    p.emit('  lw $v0, 0x200($zero)');
    p.nop();
    p.checkReg('$v0', 0x03);
    p.logRegIso('tag_partial_valid', '$v0');
    p.setIsC(false);
    p.writeBcc(0x0001e988);
    p.emit('  j _main_after_partial');
    p.nop();
  });
  return p.build();
}

// 20. Self-modifying code: I-cache stale instruction, flush via IsC/TAG/IS1, KSEG1 bypass.
function programCacheIcache() {
  const p = new Builder('cache-icache');
  p.initBcc();
  p.writeBcc(0x0001e988);
  p.flushICache();
  p.emit('  jal _patch_target');
  p.nop();
  p.checkReg('$v0', 1);
  p.logReg('first_call', '$v0');

  p.li('$t0', 0x80002000);
  p.li('$t1', 0x24020002);
  p.emit('  sw $t1, 0($t0)');
  p.emit('  jal _patch_target');
  p.nop();
  p.checkReg('$v0', 1);
  p.logReg('stale_after_patch2', '$v0');

  p.flushICache();
  p.emit('  jal _patch_target');
  p.nop();
  p.checkReg('$v0', 2);
  p.logReg('flushed_patch2', '$v0');

  p.li('$t0', 0x80002000);
  p.li('$t1', 0x24020003);
  p.emit('  sw $t1, 0($t0)');
  p.emit('  jal _patch_target');
  p.nop();
  p.checkReg('$v0', 2);
  p.logReg('stale_after_patch3', '$v0');

  p.li('$t0', 0xa0002000);
  p.emit('  jalr $t0');
  p.nop();
  p.checkReg('$v0', 3);
  p.logReg('kseg1_call', '$v0');

  p.flushICache();
  p.emit('  jal _patch_target');
  p.nop();
  p.checkReg('$v0', 3);
  p.logReg('flushed_patch3', '$v0');

  p.section(0x80002000, () => {
    p.emit('_patch_target:');
    p.emit('  addiu $v0, $zero, 1');
    p.emit('  jr $ra');
    p.nop();
  });
  return p.build();
}

// 21. IsC isolation bypasses TLB and peripherals; restored TLB refill; D-cache CM.
function programCacheIsolate() {
  const p = new Builder('cache-isolate', { handler: true });
  p.initBcc();
  p.writeBcc(0x0001e988);

  p.li('$t0', 0xbf801074);
  p.li('$t1', 0x0005);
  p.emit('  sw $t1, 0($t0)');
  p.emit('  lw $v0, 0($t0)');
  p.nop();
  p.checkReg('$v0', 0x0005);
  p.logReg('intc_before', '$v0');

  p.li('$t2', 0x80000100);
  p.emit('  sw $zero, 0($t2)');
  p.setIsC(true);
  p.li('$a0', 0x00000100);
  p.li('$a1', 0xcafebabe);
  p.emit('  sw $a1, 0($a0)');
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0xcafebabe);
  p.logRegIso('isolated_value', '$v0');
  p.li('$a0', 0x00000200);
  p.li('$a1', 0x12345678);
  p.emit('  sw $a1, 0($a0)');
  p.emit('  lw $v1, 0($a0)');
  p.nop();
  p.checkReg('$v1', 0x12345678);
  p.li('$t2', 0xbf801074);
  p.li('$t3', 0xffff);
  p.emit('  sw $t3, 0($t2)');
  p.setIsC(false);

  p.li('$t2', 0x80000100);
  p.emit('  lw $v0, 0($t2)');
  p.nop();
  p.checkReg('$v0', 0);
  p.logReg('ram_after_isolation', '$v0');
  p.li('$t2', 0xbf801074);
  p.emit('  lw $v0, 0($t2)');
  p.nop();
  p.checkReg('$v0', 0x0005);
  p.logReg('intc_after_isolation', '$v0');

  p.setResume('_after_refill');
  p.li('$t2', 0x00000100);
  p.emit('_refill_site:');
  p.emit('  lw $v0, 0($t2)');
  p.emit('_after_refill:');
  p.checkMem(0x8001e000, 2 << 2, 0x0000007c);
  p.checkMemLabel(0x8001e004, '_refill_site');
  p.checkMem(0x8001e008, 0x00000100);
  p.checkMem(0x8001e030, 1);
  p.logMem('refill_cause', 0x8001e000);

  p.writeBcc(0x00000080);
  p.setIsC(true);
  p.li('$a0', 0x00000040);
  p.li('$a1', 0xa1b2c3d4);
  p.emit('  sw $a1, 0($a0)');
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0xa1b2c3d4);
  p.checkCop0('status', 0, 0x00080000);
  p.li('$a0', 0x00000044);
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkCop0('status', 0x00080000, 0x00080000);
  p.logRegIso('dcache_isolated', '$v0');
  p.setIsC(false);
  p.writeBcc(0x0001e988);
  p.li('$t2', 0x80000040);
  p.emit('  lw $v0, 0($t2)');
  p.nop();
  p.checkReg('$v0', 0);
  return p.build();
}

// 22. I/D-cache tag store/read, tag flush, code-word flush, separate tags, CM invalidation.
function programCacheTagFlush() {
  const p = new Builder('cache-tag-flush');
  p.initBcc();
  p.writeBcc(0x0001e988);
  p.flushICache();
  p.emit('  jal _tag_target');
  p.nop();
  p.checkReg('$v0', 0x55);
  p.logReg('tag_target_first', '$v0');

  p.writeBcc(0x00000804);
  p.setIsC(true);
  p.emit('  lw $v0, 0x400($zero)');
  p.nop();
  p.checkReg('$v0', 0x0f);
  p.logRegIso('tag_read_full', '$v0');
  p.li('$a0', 0x00000400);
  p.li('$a1', 0x00000009);
  p.emit('  sw $a1, 0($a0)');
  p.emit('  lw $v0, 0x400($zero)');
  p.nop();
  p.checkReg('$v0', 0x19);
  p.logRegIso('tag_read_stored', '$v0');

  p.li('$a0', 0);
  p.li('$a1', 0x1000);
  p.emit('_tag_flush_loop:');
  p.emit('  sw $zero, 0($a0)');
  p.emit('  addiu $a0, $a0, 16');
  p.emit('  bne $a0, $a1, _tag_flush_loop');
  p.nop();
  p.emit('  lw $v0, 0($zero)');
  p.nop();
  p.checkReg('$v0', 0x10);
  p.emit('  lw $v0, 0x400($zero)');
  p.nop();
  p.checkReg('$v0', 0x10);
  p.emit('  lw $v0, 0xff0($zero)');
  p.nop();
  p.checkReg('$v0', 0x10);
  p.logRegIso('tag_cleared', '$v0');

  p.setIsC(false);
  p.writeBcc(0x00000800);
  p.setIsC(true);
  p.li('$a0', 0x00000100);
  p.li('$a1', 0xdeadbeef);
  p.emit('  sw $a1, 0($a0)');
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0xdeadbeef);
  p.logRegIso('iso_code_word', '$v0');
  p.li('$a0', 0x00000100);
  p.emit('  sw $zero, 0($a0)');
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0);

  p.setIsC(false);
  p.writeBcc(0x00000080);
  p.setIsC(true);
  p.li('$a0', 0x00000040);
  p.li('$a1', 0x12345678);
  p.emit('  sw $a1, 0($a0)');
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0x12345678);
  p.checkCop0('status', 0, 0x00080000);
  p.li('$a0', 0x00000040);
  p.li('$t0', 0xaa);
  p.emit('  sb $t0, 0($a0)');
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0x123456aa);
  p.checkCop0('status', 0x00080000, 0x00080000);
  p.logRegIso('dcache_partial', '$v0');

  p.setIsC(false);
  p.writeBcc(0x00000804);
  p.setIsC(true);
  p.emit('  lw $v0, 0x400($zero)');
  p.nop();
  p.checkReg('$v0', 0x10);
  p.setIsC(false);
  p.writeBcc(0x0001e988);
  p.emit('  jal _tag_target');
  p.nop();
  p.checkReg('$v0', 0x55);
  p.logReg('tag_target_refilled', '$v0');

  p.section(0x80002400, () => {
    p.emit('_tag_target:');
    p.emit('  addiu $v0, $zero, 0x55');
    p.emit('  jr $ra');
    p.nop();
  });
  return p.build();
}

// 23. D-cache normal mode (RAM=0, DS=1): tags, write-through, stale hit, subword, off.
function programCacheDcache() {
  const p = new Builder('cache-dcache');
  p.initBcc();
  p.writeBcc(0x00000080);

  p.li('$t5', 0xa0120000);
  p.li('$t6', 0x11111111);
  p.emit('  sw $t6, 0($t5)');
  p.li('$a0', 0x80120000);
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0x11111111);
  p.logReg('dcache_fill', '$v0');

  p.li('$t6', 0x22222222);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0x11111111);
  p.logReg('dcache_stale_hit', '$v0');
  p.li('$t5', 0xa0120000);
  p.emit('  lw $v1, 0($t5)');
  p.nop();
  p.checkReg('$v1', 0x22222222);

  p.writeBcc(0x0001e988);
  p.li('$a0', 0x80120000);
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0x22222222);
  p.logReg('dcache_disabled_read', '$v0');

  p.writeBcc(0x00000080);
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0x11111111);
  p.logReg('dcache_reenabled_stale', '$v0');
  p.li('$t6', 0x33333333);
  p.emit('  sw $t6, 0($a0)');
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0x33333333);
  p.li('$t5', 0xa0120000);
  p.emit('  lw $v1, 0($t5)');
  p.nop();
  p.checkReg('$v1', 0x33333333);

  p.li('$t5', 0x80120001);
  p.li('$t6', 0xaa);
  p.emit('  sb $t6, 0($t5)');
  p.emit('  lw $v0, 0($a0)');
  p.nop();
  p.checkReg('$v0', 0x3333aa33);
  p.logReg('dcache_subword', '$v0');
  p.li('$t5', 0xa0120000);
  p.emit('  lw $v1, 0($t5)');
  p.nop();
  p.checkReg('$v1', 0x3333aa33);

  p.writeBcc(0x00000000);
  p.li('$t5', 0x9f800100);
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.li('$t6', 0x12345678);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0);
  p.logReg('scratchpad_off', '$v0');

  p.writeBcc(0x0001e988);
  p.li('$t5', 0x9f800100);
  p.li('$t6', 0x44332211);
  p.emit('  sw $t6, 0($t5)');
  p.emit('  lw $v0, 0($t5)');
  p.nop();
  p.checkReg('$v0', 0x44332211);
  p.logReg('scratchpad_on_again', '$v0');

  p.writeBcc(0x00000080);
  p.li('$t5', 0xa0120004);
  p.li('$t6', 0x44444444);
  p.emit('  sw $t6, 0($t5)');
  p.li('$a1', 0x80120004);
  p.emit('  lw $v0, 0($a1)');
  p.nop();
  p.checkReg('$v0', 0x44444444);
  p.writeBcc(0x0001e988);
  return p.build();
}

// 24. Cache-fill from RAM works; the JS test additionally executes from a
// side-effect device alias to prove the fill only peeks.
function programCacheFillSideeffect() {
  const p = new Builder('cache-fill-sideeffect');
  p.initBcc();
  p.writeBcc(0x0001e988);
  p.emit('  jal _fill_target');
  p.nop();
  p.checkReg('$v0', 0x77);
  p.logReg('fill_return', '$v0');
  p.writeBcc(0x00000804);
  p.setIsC(true);
  p.emit('  lw $v0, 0x600($zero)');
  p.nop();
  p.checkReg('$v0', 0x0f);
  p.logRegIso('fill_tag', '$v0');
  p.setIsC(false);
  p.writeBcc(0x0001e988);
  p.section(0x80002600, () => {
    p.emit('_fill_target:');
    p.emit('  addiu $v0, $zero, 0x77');
    p.emit('  jr $ra');
    p.nop();
  });
  return p.build();
}

export const ROUND44_TEST_SOURCES = Object.fromEntries(
  [
    programTlbRegisters(),
    programTlbProbe(),
    programTlbRandom(),
    programTlbMapRam(),
    programTlbMapPair(),
    programTlbPageMask(),
    programTlbContext(),
    programTlbExceptionRefill(),
    programTlbExceptionInvalid(),
    programTlbExceptionModified(),
    programTlbExceptionDelay(),
    programKsegAccess(),
    programMemoryRamMirror(),
    programMemoryScratchpad(),
    programMemoryHwRegister(),
    programMemoryBios(),
    programMemoryExpansion(),
    programMemoryUnmapped(),
    programCacheControl(),
    programCacheIcache(),
    programCacheIsolate(),
    programCacheTagFlush(),
    programCacheDcache(),
    programCacheFillSideeffect(),
  ].map((spec) => [spec.filename, spec]),
);

export function buildRound44TestBinaries() {
  const built = {};
  for (const [filename, spec] of Object.entries(ROUND44_TEST_SOURCES)) {
    built[filename] = assembleMips(spec.source, {
      origin: spec.origin,
      title: `PolyCore PSX R44 MMU/cache test: ${filename}`,
    });
  }
  return built;
}

export function writeRound44TestBinaries(outputDir = ROUND44_OUT_DIR) {
  mkdirSync(outputDir, { recursive: true });
  const built = buildRound44TestBinaries();
  const written = [];
  for (const [filename, binary] of Object.entries(built)) {
    const target = join(outputDir, filename);
    writeFileSync(target, binary.hex, 'utf8');
    written.push({ filename, path: target, bytes: Buffer.byteLength(binary.hex) });
  }
  return { built, written, outputDir };
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
  const round44 = writeRound44TestBinaries();
  for (const item of round44.written) {
    console.log(`${item.filename}: ${item.bytes} bytes -> ${item.path}`);
  }
  console.log(`Wrote ${round44.written.length} PSX Round 44 MMU/cache programs to ${round44.outputDir}`);
}
