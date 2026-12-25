#!/usr/bin/env node
/**
 * Builds PolyCore's Round-45 PSX GTE -> GPU test programs into
 * tests/psx/programs/3d-*.hex.
 *
 * Every program is a self-checking MIPS R3000A program that:
 * - initialises the GPU through GP1/GP0 (background fill, draw area, display),
 * - configures the GTE through CTC2/MTC2, projects vertices with RTPS/RTPT,
 *   reads SXY/SZ/MAC/IR results with MFC2 and writes them into GP0 polygon
 *   commands (direct GP0 writes or RAM packets sent via DMA2),
 * - writes a pass bitmask to 8001F000h, marker 600Dh to 8001F004h and logged
 *   values to 8001F010h+.
 *
 * No test-only shortcut exists: the chain uses the normal COP2, CPU, RAM,
 * GP0 and DMA2 paths of the emulated PlayStation.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assembleMips } from './asm-mips.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
export const ROUND45_OUT_DIR = join(ROOT, 'tests', 'psx', 'programs');
export const ROUND45_ORIGIN = 0x80000000;
export const ROUND45_LOG_BASE = 0x8001f000;
export const ROUND45_DATA_ORIGIN = 0x80003000;
export const ROUND45_CUBE_MARKER_ADDR = 0x8001f100;
export const ROUND45_CUBE_KEPT_ADDR = 0x8001f040;
export const ROUND45_ORDER_OT_ADDR = 0x80014000;
export const ROUND45_PACKET_A_ADDR = 0x80014100;
export const ROUND45_PACKET_B_ADDR = 0x80014120;
export const ROUND45_DMA_PACKET_ADDR = 0x80014000;

const pack16 = (low, high) => (((low & 0xffff) | ((high & 0xffff) << 16)) >>> 0);
const sxyWord = (x, y) => pack16(x & 0xffff, y & 0xffff);

const D = {
  VXY0: 0, VZ0: 1, VXY1: 2, VZ1: 3, VXY2: 4, VZ2: 5, RGBC: 6, OTZ: 7,
  IR0: 8, IR1: 9, IR2: 10, IR3: 11,
  SXY0: 12, SXY1: 13, SXY2: 14, SXYP: 15,
  SZ0: 16, SZ1: 17, SZ2: 18, SZ3: 19,
  RGB0: 20, RGB1: 21, RGB2: 22, RES1: 23,
  MAC0: 24, MAC1: 25, MAC2: 26, MAC3: 27,
  IRGB: 28, ORGB: 29, LZCS: 30, LZCR: 31,
};

const C = {
  RT11_RT12: 0, RT13_RT21: 1, RT22_RT23: 2, RT31_RT32: 3, RT33: 4,
  TRX: 5, TRY: 6, TRZ: 7,
  OFX: 24, OFY: 25, H: 26, DQA: 27, DQB: 28, ZSF3: 29, ZSF4: 30, FLAG: 31,
};

const RTPS_SF = 0x00080001;
const RTPT_SF = 0x00080030;
const NCLIP = 0x00000006;

const TEXTURE_DATA = Object.freeze([
  0xfedcba98, 0x76543210, 0x01234567, 0x89abcdef,
  0xaaaaaaaa, 0x55555555, 0x13579bdf, 0x02468ace,
]);
const CLUT_DATA = Object.freeze([
  0x8000 | 0x001f, // 1 red
  0x8000 | 0x03e0, // 2 green
  0x8000 | 0x7c00, // 3 blue
  0x8000 | 0x03ff, // 4 yellow
  0x8000 | 0x7c1f, // 5 magenta
  0x8000 | 0x7fff, // 6 white
  0x8000 | 0x4210, // 7 grey
  0x8000 | 0x2104, // 8 dark brown
  0x8000 | 0x5294, // 9 mid grey
  0x8000 | 0x1ce7, // 10 cyan-dark
  0x8000 | 0x2d6b, // 11 green-dark
  0x8000 | 0x3def, // 12 blue-dark
  0x8000 | 0x6318, // 13 orange
  0x8000 | 0x7fe0, // 14 yellow-green
  0x8000 | 0x7e1f, // 15 pink
]);
// Entry 0 is transparent (0000h); entries 1..15 are the CLUT_DATA colours with STP=1.
const CLUT_TABLE = Object.freeze([0, ...CLUT_DATA]);
// Rebuild the 8 upload words from CLUT_TABLE (two halfwords per word, low first).
const CLUT_UPLOAD_WORDS = Object.freeze(Array.from({ length: 8 }, (_, i) => (
  ((CLUT_TABLE[i * 2] & 0xffff) | ((CLUT_TABLE[i * 2 + 1] & 0xffff) << 16)) >>> 0
)));

export const ROUND45_FIXTURES = Object.freeze({
  background: 0x101010,
  clutX: 16,
  clutY: 8,
  clutAttr: 0x0201,
  textureTpage: 0,
  wrongTpage: 5,
  textureData: TEXTURE_DATA,
  clutWords: CLUT_UPLOAD_WORDS,
});

function hex32(value) {
  return `0x${(Number(value) >>> 0).toString(16).padStart(8, '0')}`;
}

class Builder {
  constructor(name) {
    this.name = name;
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
    this.emit(`  li ${reg}, ${hex32(value)}`);
  }

  label(prefix = 'L') {
    this.uid += 1;
    return `_${prefix}_${this.uid}`;
  }

  setD(reg, value) {
    this.li('$t0', value);
    this.emit(`  mtc2 $t0, $${reg}`);
  }

  setC(reg, value) {
    this.li('$t0', value);
    this.emit(`  ctc2 $t0, $${reg}`);
  }

  cmd(word) {
    this.emit(`  cop2 ${hex32(word)}`);
  }

  readD(reg, dest) {
    this.emit(`  mfc2 ${dest}, $${reg}`);
    this.emit('  nop');
  }

  readC(reg, dest) {
    this.emit(`  cfc2 ${dest}, $${reg}`);
    this.emit('  nop');
  }

  _compareT1({ expected = null, reg = null, mask = 0xffffffff } = {}) {
    if (this.checks >= 32) throw new Error(`${this.name}: more than 32 checks`);
    const bit = this.checks++;
    const fullMask = (mask >>> 0) === 0xffffffff;
    if (!fullMask) {
      this.li('$t2', mask);
      this.emit('  and $t1, $t1, $t2');
    }
    if (reg) {
      this.emit(`  or $t3, ${reg}, $zero`);
      if (!fullMask) this.emit('  and $t3, $t3, $t2');
    } else {
      this.li('$t3', Number(expected) >>> 0);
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

  checkD(reg, expected, mask = 0xffffffff) {
    this.emit(`  mfc2 $t1, $${reg}`);
    this.emit('  nop');
    this._compareT1({ expected, mask });
  }

  checkC(reg, expected, mask = 0xffffffff) {
    this.emit(`  cfc2 $t1, $${reg}`);
    this.emit('  nop');
    this._compareT1({ expected, mask });
  }

  checkMem(address, expected, mask = 0xffffffff) {
    this.li('$t1', address);
    this.emit('  lw $t1, 0($t1)');
    this.emit('  nop');
    this._compareT1({ expected, mask });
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

  logD(key, reg) {
    const offset = this._logSlot(key);
    this.emit(`  mfc2 $t1, $${reg}`);
    this.emit('  nop');
    this.emit(`  sw $t1, ${hex32(offset)}($s7)`);
  }

  logC(key, reg) {
    const offset = this._logSlot(key);
    this.emit(`  cfc2 $t1, $${reg}`);
    this.emit('  nop');
    this.emit(`  sw $t1, ${hex32(offset)}($s7)`);
  }

  logMem(key, address) {
    const offset = this._logSlot(key);
    this.li('$t1', address);
    this.emit('  lw $t1, 0($t1)');
    this.emit('  nop');
    this.emit(`  sw $t1, ${hex32(offset)}($s7)`);
  }

  data(lines) {
    this.sections.push(`.org ${hex32(ROUND45_DATA_ORIGIN)}`, ...lines);
  }

  // ---- hardware helpers ----------------------------------------------------

  initGpu(background = 0x101010) {
    this.li('$s5', 0xbf801810);
    this.emit('  sw $zero, 4($s5)'); // GP1(00h) reset
    for (const value of [0x03000000, 0x05000000, 0x08000001, 0x06c58258, 0x07040010]) {
      this.li('$t0', value);
      this.emit('  sw $t0, 4($s5)');
    }
    this.li('$t0', 0xe3000000); // draw area TL (0,0)
    this.emit('  sw $t0, 0($s5)');
    this.li('$t0', 0xe403bd3f); // draw area BR (319,239)
    this.emit('  sw $t0, 0($s5)');
    this.li('$t0', 0xe1000000); // draw mode 0
    this.emit('  sw $t0, 0($s5)');
    this.fill(background);
  }

  fill(background = 0x101010) {
    this.li('$t0', 0x02000000 | (background & 0xffffff));
    this.emit('  sw $t0, 0($s5)');
    this.emit('  sw $zero, 0($s5)'); // (0,0)
    this.li('$t0', 0x00f00140); // 320x240
    this.emit('  sw $t0, 0($s5)');
  }

  initGte({
    h = 128, trz = 128, trx = 0, try: tryY = 0,
    ofx = 160 << 16, ofy = 120 << 16, dqa = 0, dqb = 0x2000,
  } = {}) {
    this.setC(C.RT11_RT12, 0x00001000);
    this.setC(C.RT13_RT21, 0);
    this.setC(C.RT22_RT23, 0x00001000);
    this.setC(C.RT31_RT32, 0);
    this.setC(C.RT33, 0x00001000);
    this.setC(C.TRX, trx >>> 0);
    this.setC(C.TRY, tryY >>> 0);
    this.setC(C.TRZ, trz >>> 0);
    this.setC(C.OFX, ofx >>> 0);
    this.setC(C.OFY, ofy >>> 0);
    this.setC(C.H, h & 0xffff);
    this.setC(C.DQA, dqa & 0xffff);
    this.setC(C.DQB, dqb >>> 0);
  }

  setVertex(index, x, y, z = 0) {
    this.setD(index * 2, pack16(x & 0xffff, y & 0xffff));
    this.setD(index * 2 + 1, z & 0xffff);
  }

  rtps() {
    this.cmd(RTPS_SF);
  }

  rtpt() {
    this.cmd(RTPT_SF);
  }

  nclip() {
    this.cmd(NCLIP);
  }

  emitGp0Reg(reg) {
    this.emit(`  sw ${reg}, 0($s5)`);
  }

  emitGp0(value) {
    this.li('$t0', value);
    this.emit('  sw $t0, 0($s5)');
  }

  emitGp0Or(base, reg) {
    this.li('$t0', base);
    this.emit(`  or $t0, $t0, ${reg}`);
    this.emit('  sw $t0, 0($s5)');
  }

  buildColorFromMac(dest) {
    this.emit('  mfc2 $t0, $25');
    this.emit('  nop');
    this.emit('  andi $t0, $t0, 0xff');
    this.emit('  mfc2 $t1, $26');
    this.emit('  nop');
    this.emit('  andi $t1, $t1, 0xff');
    this.emit('  sll $t1, $t1, 8');
    this.emit('  mfc2 $t2, $27');
    this.emit('  nop');
    this.emit('  andi $t2, $t2, 0xff');
    this.emit('  sll $t2, $t2, 16');
    this.emit('  or $t0, $t0, $t1');
    this.emit(`  or ${dest}, $t0, $t2`);
  }

  buildColorFromIr(dest) {
    this.emit('  mfc2 $t0, $9');
    this.emit('  nop');
    this.emit('  andi $t0, $t0, 0xff');
    this.emit('  mfc2 $t1, $10');
    this.emit('  nop');
    this.emit('  andi $t1, $t1, 0xff');
    this.emit('  sll $t1, $t1, 8');
    this.emit('  mfc2 $t2, $11');
    this.emit('  nop');
    this.emit('  andi $t2, $t2, 0xff');
    this.emit('  sll $t2, $t2, 16');
    this.emit('  or $t0, $t0, $t1');
    this.emit(`  or ${dest}, $t0, $t2`);
  }

  uploadTexture() {
    this.emitGp0(0xa0000000);
    this.emit('  sw $zero, 0($s5)'); // dest (0,0)
    this.li('$t0', 0x00080002); // 2 halfwords x 8 rows
    this.emit('  sw $t0, 0($s5)');
    const texLoop = this.label('tex_upload');
    this.emit('  la $a0, tex_data');
    this.li('$a1', 8);
    this.emit(`${texLoop}:`);
    this.emit('  lw $t0, 0($a0)');
    this.emit('  nop');
    this.emit('  sw $t0, 0($s5)');
    this.emit('  addiu $a0, $a0, 4');
    this.emit('  addiu $a1, $a1, -1');
    this.emit(`  bne $a1, $zero, ${texLoop}`);
    this.emit('  nop');
    this.emitGp0(0xa0000000);
    this.li('$t0', 0x00080010); // CLUT dest (16,8)
    this.emit('  sw $t0, 0($s5)');
    this.li('$t0', 0x00010010); // 16 halfwords x 1 row
    this.emit('  sw $t0, 0($s5)');
    const clutLoop = this.label('clut_upload');
    this.emit('  la $a0, clut_data');
    this.li('$a1', 8);
    this.emit(`${clutLoop}:`);
    this.emit('  lw $t0, 0($a0)');
    this.emit('  nop');
    this.emit('  sw $t0, 0($s5)');
    this.emit('  addiu $a0, $a0, 4');
    this.emit('  addiu $a1, $a1, -1');
    this.emit(`  bne $a1, $zero, ${clutLoop}`);
    this.emit('  nop');
  }

  addTextureData() {
    this.data([
      'tex_data:',
      ...TEXTURE_DATA.map((word) => `  .word ${hex32(word)}`),
      'clut_data:',
      ...CLUT_UPLOAD_WORDS.map((word) => `  .word ${hex32(word)}`),
    ]);
  }

  build() {
    const lines = [
      `; PolyCore Round 45 GTE->GPU test program: ${this.name}`,
      '_start:',
      `  li $s7, ${hex32(ROUND45_LOG_BASE)}`,
      '  li $s6, 0',
      '  j _main',
      '  nop',
      '_main:',
      ...this.lines,
      '_finish:',
      '  sw $s6, 0($s7)',
      '  li $t0, 0x600d',
      '  sw $t0, 4($s7)',
      '_halt:',
      '  j _halt',
      '  nop',
      ...this.sections,
      '',
    ];
    const source = lines.join('\n');
    const passMask = this.checks === 32 ? 0xffffffff : ((2 ** this.checks - 1) >>> 0);
    return {
      filename: `${this.name}.hex`,
      origin: ROUND45_ORIGIN,
      source,
      checks: this.checks,
      passMask,
      logs: this.logs,
    };
  }
}

// ---------------------------------------------------------------------------
// 1. Flat triangle from RTPT output (GP0 20h)
function programFlat() {
  const p = new Builder('3d-flat');
  p.initGpu();
  p.initGte();
  p.setVertex(0, -60, -40);
  p.setVertex(1, 60, -40);
  p.setVertex(2, 0, 60);
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.checkReg('$a0', sxyWord(100, 80));
  p.checkReg('$a1', sxyWord(220, 80));
  p.checkReg('$a2', sxyWord(160, 180));
  p.checkD(D.SZ3, 128);
  p.checkD(D.MAC0, 0x2000);
  p.checkC(C.FLAG, 0);
  p.emitGp0(0x200000ff); // flat triangle, red
  p.emitGp0Reg('$a0');
  p.emitGp0Reg('$a1');
  p.emitGp0Reg('$a2');
  p.logReg('sxy0', '$a0');
  p.logReg('sxy1', '$a1');
  p.logReg('sxy2', '$a2');
  p.logD('sz1', D.SZ1);
  p.logD('sz2', D.SZ2);
  p.logD('sz3', D.SZ3);
  p.logD('mac0', D.MAC0);
  p.logD('mac1', D.MAC1);
  p.logD('mac2', D.MAC2);
  p.logD('mac3', D.MAC3);
  p.logD('ir0', D.IR0);
  p.logD('ir1', D.IR1);
  p.logD('ir2', D.IR2);
  p.logD('ir3', D.IR3);
  p.logC('flag', C.FLAG);
  return p.build();
}

// 2. Flat quad (GP0 28h): RTPT v0..v2, RTPS v3; SZ FIFO populated.
function programFlatQuad() {
  const p = new Builder('3d-flat-quad');
  p.initGpu();
  p.initGte();
  p.setVertex(0, -70, -50);
  p.setVertex(1, 70, -50);
  p.setVertex(2, 70, 50);
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.setVertex(0, -70, 50);
  p.rtps();
  p.readD(D.SXY2, '$a3');
  p.checkReg('$a0', sxyWord(90, 70));
  p.checkReg('$a1', sxyWord(230, 70));
  p.checkReg('$a2', sxyWord(230, 170));
  p.checkReg('$a3', sxyWord(90, 170));
  p.checkD(D.SZ0, 128);
  p.checkC(C.FLAG, 0);
  p.emitGp0(0x2800ff00); // flat quad, green
  for (const reg of ['$a0', '$a1', '$a2', '$a3']) p.emitGp0Reg(reg);
  p.logReg('sxy0', '$a0');
  p.logReg('sxy1', '$a1');
  p.logReg('sxy2', '$a2');
  p.logReg('sxy3', '$a3');
  p.logD('sz0', D.SZ0);
  p.logD('sz1', D.SZ1);
  p.logD('sz2', D.SZ2);
  p.logD('sz3', D.SZ3);
  p.logC('flag', C.FLAG);
  return p.build();
}

// 3. Gouraud triangle (GP0 30h), colours from MAC1-3 low bytes per vertex.
function programGouraud() {
  const p = new Builder('3d-gouraud');
  p.initGpu();
  p.initGte();
  const vertices = [[-60, -40], [60, -40], [0, 60]];
  const sxyRegs = ['$a0', '$a1', '$a2'];
  const colorRegs = ['$s0', '$s1', '$s2'];
  for (let i = 0; i < 3; i++) {
    p.setVertex(0, vertices[i][0], vertices[i][1]);
    p.rtps();
    p.readD(D.SXY2, sxyRegs[i]);
    p.buildColorFromMac(colorRegs[i]);
  }
  p.checkReg('$a0', sxyWord(100, 80));
  p.checkReg('$a1', sxyWord(220, 80));
  p.checkReg('$a2', sxyWord(160, 180));
  p.checkReg('$s0', 0x0080d8c4);
  p.checkReg('$s1', 0x0080d83c);
  p.checkReg('$s2', 0x00803c00);
  p.checkC(C.FLAG, 0);
  p.emitGp0Or(0x30000000, '$s0');
  p.emitGp0Reg('$a0');
  p.emitGp0Reg('$s1');
  p.emitGp0Reg('$a1');
  p.emitGp0Reg('$s2');
  p.emitGp0Reg('$a2');
  p.logReg('sxy0', '$a0');
  p.logReg('sxy1', '$a1');
  p.logReg('sxy2', '$a2');
  p.logReg('color0', '$s0');
  p.logReg('color1', '$s1');
  p.logReg('color2', '$s2');
  p.logD('mac1', D.MAC1);
  p.logD('mac2', D.MAC2);
  p.logD('mac3', D.MAC3);
  p.logD('ir1', D.IR1);
  p.logD('ir2', D.IR2);
  p.logD('ir3', D.IR3);
  p.logD('mac0', D.MAC0);
  p.logD('ir0', D.IR0);
  p.logC('flag', C.FLAG);
  return p.build();
}

// 4. Gouraud quad (GP0 38h), four RTPS vertices with MAC colours.
function programGouraudQuad() {
  const p = new Builder('3d-gouraud-quad');
  p.initGpu();
  p.initGte();
  const vertices = [[-70, -50], [70, -50], [70, 50], [-70, 50]];
  const sxyRegs = ['$a0', '$a1', '$a2', '$a3'];
  const colorRegs = ['$s0', '$s1', '$s2'];
  // Reserve $s3 for the fourth colour (no DMA base in this program).
  colorRegs.push('$s3');
  for (let i = 0; i < 4; i++) {
    p.setVertex(0, vertices[i][0], vertices[i][1]);
    p.rtps();
    p.readD(D.SXY2, sxyRegs[i]);
    p.buildColorFromMac(colorRegs[i]);
  }
  const expectedSxy = [sxyWord(90, 70), sxyWord(230, 70), sxyWord(230, 170), sxyWord(90, 170)];
  const expectedColors = [0x0080ceba, 0x0080ce46, 0x00803246, 0x008032ba];
  for (let i = 0; i < 4; i++) p.checkReg(sxyRegs[i], expectedSxy[i]);
  for (let i = 0; i < 4; i++) p.checkReg(colorRegs[i], expectedColors[i]);
  p.checkC(C.FLAG, 0);
  p.emitGp0Or(0x38000000, '$s0');
  p.emitGp0Reg('$a0');
  p.emitGp0Reg('$s1');
  p.emitGp0Reg('$a1');
  p.emitGp0Reg('$s2');
  p.emitGp0Reg('$a2');
  p.emitGp0Reg('$s3');
  p.emitGp0Reg('$a3');
  for (let i = 0; i < 4; i++) p.logReg(`sxy${i}`, sxyRegs[i]);
  for (let i = 0; i < 4; i++) p.logReg(`color${i}`, colorRegs[i]);
  p.logD('mac1', D.MAC1);
  p.logD('mac2', D.MAC2);
  p.logD('mac3', D.MAC3);
  p.logC('flag', C.FLAG);
  return p.build();
}

// 5. Textured triangle (GP0 24h), GTE RTPT vertices + UV + own CLUT.
function programTextured() {
  const p = new Builder('3d-textured');
  p.initGpu();
  p.uploadTexture();
  p.initGte();
  p.setVertex(0, -60, -40);
  p.setVertex(1, 60, -40);
  p.setVertex(2, 0, 60);
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.li('$s0', 0x02010000); // v0: CLUT attr 0201h, UV (0,0)
  p.li('$s1', 0x00000007); // v1: tpage 0, UV (7,0)
  p.li('$s2', 0x00000703); // v2: UV (3,7)
  p.checkReg('$a0', sxyWord(100, 80));
  p.checkReg('$a1', sxyWord(220, 80));
  p.checkReg('$a2', sxyWord(160, 180));
  p.checkReg('$s0', 0x02010000);
  p.checkReg('$s1', 0x00000007);
  p.checkReg('$s2', 0x00000703);
  p.checkC(C.FLAG, 0);
  p.emitGp0(0x24808080); // textured flat triangle, neutral colour
  p.emitGp0Reg('$a0');
  p.emitGp0Reg('$s0');
  p.emitGp0Reg('$a1');
  p.emitGp0Reg('$s1');
  p.emitGp0Reg('$a2');
  p.emitGp0Reg('$s2');
  p.logReg('sxy0', '$a0');
  p.logReg('sxy1', '$a1');
  p.logReg('sxy2', '$a2');
  p.logReg('uv0', '$s0');
  p.logReg('uv1', '$s1');
  p.logReg('uv2', '$s2');
  p.logD('sz3', D.SZ3);
  p.logD('mac0', D.MAC0);
  p.logC('flag', C.FLAG);
  p.addTextureData();
  return p.build();
}

// Helper: project three vertices with RTPT, then a fourth with RTPS.
function projectQuad(p, vertices) {
  p.setVertex(0, vertices[0][0], vertices[0][1]);
  p.setVertex(1, vertices[1][0], vertices[1][1]);
  p.setVertex(2, vertices[2][0], vertices[2][1]);
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.setVertex(0, vertices[3][0], vertices[3][1]);
  p.rtps();
  p.readD(D.SXY2, '$a3');
}

// 6. Textured quads: GP0 2Ch (opaque) and 2Eh (semi-transparent).
function programTexturedQuad() {
  const p = new Builder('3d-textured-quad');
  p.initGpu();
  p.uploadTexture();
  p.initGte();
  const quadA = [[-140, -90], [-40, -90], [-40, 10], [-140, 10]];
  projectQuad(p, quadA);
  p.checkReg('$a0', sxyWord(20, 30));
  p.checkReg('$a1', sxyWord(120, 30));
  p.checkReg('$a2', sxyWord(120, 130));
  p.checkReg('$a3', sxyWord(20, 130));
  p.logReg('a_sxy0', '$a0');
  p.logReg('a_sxy1', '$a1');
  p.logReg('a_sxy2', '$a2');
  p.logReg('a_sxy3', '$a3');
  const uv = [0x02010000, 0x00000007, 0x00000707, 0x00000700];
  const uvRegs = ['$s0', '$s1', '$s2', '$s3'];
  for (let i = 0; i < 4; i++) p.li(uvRegs[i], uv[i]);
  p.emitGp0(0x2c808080);
  p.emitGp0Reg('$a0');
  p.emitGp0Reg('$s0');
  p.emitGp0Reg('$a1');
  p.emitGp0Reg('$s1');
  p.emitGp0Reg('$a2');
  p.emitGp0Reg('$s2');
  p.emitGp0Reg('$a3');
  p.emitGp0Reg('$s3');
  const quadB = [[-60, -60], [40, -60], [40, 40], [-60, 40]];
  projectQuad(p, quadB);
  p.checkReg('$a0', sxyWord(100, 60));
  p.checkReg('$a1', sxyWord(200, 60));
  p.checkReg('$a2', sxyWord(200, 160));
  p.checkReg('$a3', sxyWord(100, 160));
  p.checkC(C.FLAG, 0);
  p.logReg('b_sxy0', '$a0');
  p.logReg('b_sxy1', '$a1');
  p.logReg('b_sxy2', '$a2');
  p.logReg('b_sxy3', '$a3');
  p.emitGp0(0x2e808080); // semi-transparent textured quad
  p.emitGp0Reg('$a0');
  p.emitGp0Reg('$s0');
  p.emitGp0Reg('$a1');
  p.emitGp0Reg('$s1');
  p.emitGp0Reg('$a2');
  p.emitGp0Reg('$s2');
  p.emitGp0Reg('$a3');
  p.emitGp0Reg('$s3');
  p.logC('flag', C.FLAG);
  p.addTextureData();
  return p.build();
}

// 7. Textured Gouraud triangle: GP0 34h and 36h over the same GTE triangle.
function programTexturedGouraud() {
  const p = new Builder('3d-textured-gouraud');
  p.initGpu();
  p.uploadTexture();
  p.initGte();
  const vertices = [[-60, -40], [60, -40], [0, 60]];
  const sxyRegs = ['$a0', '$a1', '$a2'];
  const colorRegs = ['$s0', '$s1', '$s2'];
  for (let i = 0; i < 3; i++) {
    p.setVertex(0, vertices[i][0], vertices[i][1]);
    p.rtps();
    p.readD(D.SXY2, sxyRegs[i]);
    p.buildColorFromMac(colorRegs[i]);
  }
  p.checkReg('$a0', sxyWord(100, 80));
  p.checkReg('$a1', sxyWord(220, 80));
  p.checkReg('$a2', sxyWord(160, 180));
  p.checkReg('$s0', 0x0080d8c4);
  p.checkReg('$s1', 0x0080d83c);
  p.checkReg('$s2', 0x00803c00);
  p.checkC(C.FLAG, 0);
  const emitTexturedGouraud = (base) => {
    p.emitGp0Or(base, '$s0');
    p.emitGp0Reg('$a0');
    p.emitGp0(0x02010000);
    p.emitGp0Reg('$s1');
    p.emitGp0Reg('$a1');
    p.emitGp0(0x00000007);
    p.emitGp0Reg('$s2');
    p.emitGp0Reg('$a2');
    p.emitGp0(0x00000703);
  };
  emitTexturedGouraud(0x34000000);
  emitTexturedGouraud(0x36000000); // semi-transparent pass over the same triangle
  p.logReg('sxy0', '$a0');
  p.logReg('sxy1', '$a1');
  p.logReg('sxy2', '$a2');
  p.logReg('color0', '$s0');
  p.logReg('color1', '$s1');
  p.logReg('color2', '$s2');
  p.logD('sz3', D.SZ3);
  p.logD('mac0', D.MAC0);
  p.logC('flag', C.FLAG);
  p.addTextureData();
  return p.build();
}

// 8. Textured Gouraud quad: GP0 3Ch and 3Eh over the same GTE quad.
function programTexturedGouraudQuad() {
  const p = new Builder('3d-textured-gouraud-quad');
  p.initGpu();
  p.uploadTexture();
  p.initGte();
  const vertices = [[-70, -50], [70, -50], [70, 50], [-70, 50]];
  const sxyRegs = ['$a0', '$a1', '$a2', '$a3'];
  const colorRegs = ['$s0', '$s1', '$s2', '$s3'];
  for (let i = 0; i < 4; i++) {
    p.setVertex(0, vertices[i][0], vertices[i][1]);
    p.rtps();
    p.readD(D.SXY2, sxyRegs[i]);
    p.buildColorFromMac(colorRegs[i]);
  }
  const expectedSxy = [sxyWord(90, 70), sxyWord(230, 70), sxyWord(230, 170), sxyWord(90, 170)];
  const expectedColors = [0x0080ceba, 0x0080ce46, 0x00803246, 0x008032ba];
  for (let i = 0; i < 4; i++) p.checkReg(sxyRegs[i], expectedSxy[i]);
  for (let i = 0; i < 4; i++) p.checkReg(colorRegs[i], expectedColors[i]);
  p.checkC(C.FLAG, 0);
  const uv = [0x02010000, 0x00000007, 0x00000707, 0x00000700];
  const emitTexturedGouraudQuad = (base) => {
    p.emitGp0Or(base, '$s0');
    p.emitGp0Reg('$a0');
    p.emitGp0(uv[0]);
    p.emitGp0Reg('$s1');
    p.emitGp0Reg('$a1');
    p.emitGp0(uv[1]);
    p.emitGp0Reg('$s2');
    p.emitGp0Reg('$a2');
    p.emitGp0(uv[2]);
    p.emitGp0Reg('$s3');
    p.emitGp0Reg('$a3');
    p.emitGp0(uv[3]);
  };
  emitTexturedGouraudQuad(0x3c000000);
  emitTexturedGouraudQuad(0x3e000000);
  for (let i = 0; i < 4; i++) p.logReg(`sxy${i}`, sxyRegs[i]);
  for (let i = 0; i < 4; i++) p.logReg(`color${i}`, colorRegs[i]);
  p.logC('flag', C.FLAG);
  p.addTextureData();
  return p.build();
}

// 9. All GTE outputs to RAM packet + DMA2 block mode -> GP0. SZ0-3 FIFO with
//    four RTPS depths (128, 256, 512, 1024) and IR0 depth cue (DQA=1).
function programMacIr() {
  const p = new Builder('3d-mac-ir');
  p.initGpu();
  p.initGte({ dqa: 1, dqb: 0 });
  const pushes = [
    { trz: 128, x: -60, y: -40 },
    { trz: 256, x: 120, y: 80 },
    { trz: 512, x: -240, y: 160 },
    { trz: 1024, x: 0, y: -320 },
  ];
  for (const push of pushes) {
    p.setC(C.TRZ, push.trz);
    p.setVertex(0, push.x, push.y);
    p.rtps();
  }
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.buildColorFromIr('$s0');
  p.checkReg('$a0', sxyWord(220, 160));
  p.checkReg('$a1', sxyWord(100, 160));
  p.checkReg('$a2', sxyWord(160, 80));
  p.checkReg('$s0', 0x0000c000);
  p.checkD(D.SZ0, 128);
  p.checkD(D.SZ1, 256);
  p.checkD(D.SZ2, 512);
  p.checkD(D.SZ3, 1024);
  p.checkD(D.MAC0, 0x2000);
  p.checkD(D.IR0, 2);
  p.checkC(C.FLAG, 0);
  // Build the 4-word GP0 packet at 80014000h (normal RAM command buffer).
  p.li('$t0', ROUND45_DMA_PACKET_ADDR);
  p.li('$t1', 0x20000000);
  p.emit('  or $t1, $t1, $s0');
  p.emit('  sw $t1, 0($t0)');
  p.emit('  sw $a0, 4($t0)');
  p.emit('  sw $a1, 8($t0)');
  p.emit('  sw $a2, 12($t0)');
  // DMA channel 2 block mode, 4 words, RAM -> GPU.
  p.li('$s3', 0xbf801080);
  p.li('$t0', 0x04000002); // GP1(04h) DMA direction WFEP
  p.emit('  sw $t0, 4($s5)');
  p.li('$t0', 0x07654b21); // DPCR: ch2 master enable
  p.emit('  sw $t0, 0x70($s3)');
  p.li('$t0', 0x00840000); // DICR: master + ch2 mask
  p.emit('  sw $t0, 0x74($s3)');
  p.li('$t0', ROUND45_DMA_PACKET_ADDR);
  p.emit('  sw $t0, 0x20($s3)');
  p.li('$t0', 0x00010004); // BA=1, BS=4 words
  p.emit('  sw $t0, 0x24($s3)');
  p.li('$t0', 0x01000201); // start, block mode, RAM->GPU
  p.emit('  sw $t0, 0x28($s3)');
  p.emit('  lw $v0, 0x28($s3)');
  p.emit('  nop');
  p.emit('  lw $v1, 0x20($s3)');
  p.emit('  nop');
  p.checkReg('$v0', 0x00000201);
  p.checkReg('$v1', (ROUND45_DMA_PACKET_ADDR & 0xffffff) + 16);
  p.logReg('sxy0', '$a0');
  p.logReg('sxy1', '$a1');
  p.logReg('sxy2', '$a2');
  p.logReg('color', '$s0');
  p.logD('sz0', D.SZ0);
  p.logD('sz1', D.SZ1);
  p.logD('sz2', D.SZ2);
  p.logD('sz3', D.SZ3);
  p.logD('mac0', D.MAC0);
  p.logD('mac1', D.MAC1);
  p.logD('mac2', D.MAC2);
  p.logD('mac3', D.MAC3);
  p.logD('ir0', D.IR0);
  p.logD('ir1', D.IR1);
  p.logD('ir2', D.IR2);
  p.logD('ir3', D.IR3);
  p.logReg('dma_chcr', '$v0');
  p.logReg('dma_madr', '$v1');
  p.logC('flag', C.FLAG);
  return p.build();
}

// 10. SX2/SY2 saturation and screen-edge clipping.
function programClip() {
  const p = new Builder('3d-clip');
  p.initGpu();
  p.initGte();
  // Positive saturation: 160+1200 -> 3FFh, 120+1200 -> 3FFh.
  p.setVertex(0, 1200, 1200);
  p.rtps();
  p.readD(D.SXY2, '$s0');
  p.readC(C.FLAG, '$s1');
  p.checkReg('$s0', 0x03ff03ff);
  p.checkReg('$s1', 0x80006000);
  // Negative saturation: 160-1200 -> -400h, 120-1200 -> -400h.
  p.setVertex(0, -1200, -1200);
  p.rtps();
  p.readD(D.SXY2, '$s2');
  p.readC(C.FLAG, '$s3');
  p.checkReg('$s2', 0xfc00fc00);
  p.checkReg('$s3', 0x80006000);
  // Clipped triangle: partly outside the 320x240 screen/draw area.
  p.setVertex(0, -260, -80);
  p.setVertex(1, 260, -80);
  p.setVertex(2, 0, 180);
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.checkReg('$a0', sxyWord(-100, 40));
  p.checkReg('$a1', sxyWord(420, 40));
  p.checkReg('$a2', sxyWord(160, 300));
  p.checkC(C.FLAG, 0);
  p.emitGp0(0x20ff0000); // blue
  p.emitGp0Reg('$a0');
  p.emitGp0Reg('$a1');
  p.emitGp0Reg('$a2');
  p.logReg('sat_pos_sxy', '$s0');
  p.logReg('sat_neg_sxy', '$s2');
  p.logReg('sat_flag', '$s1');
  p.logReg('clip_sxy0', '$a0');
  p.logReg('clip_sxy1', '$a1');
  p.logReg('clip_sxy2', '$a2');
  p.logD('sz3', D.SZ3);
  p.logC('flag', C.FLAG);
  return p.build();
}

// 11. Completely offscreen triangle: GTE projects it, GPU clips everything.
function programOffscreen() {
  const p = new Builder('3d-offscreen');
  p.initGpu();
  p.initGte();
  p.setVertex(0, 180, -70);
  p.setVertex(1, 280, -70);
  p.setVertex(2, 230, 60);
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.checkReg('$a0', sxyWord(340, 50));
  p.checkReg('$a1', sxyWord(440, 50));
  p.checkReg('$a2', sxyWord(390, 180));
  p.checkC(C.FLAG, 0);
  p.emitGp0(0x200000ff); // red, fully offscreen
  p.emitGp0Reg('$a0');
  p.emitGp0Reg('$a1');
  p.emitGp0Reg('$a2');
  p.logReg('sxy0', '$a0');
  p.logReg('sxy1', '$a1');
  p.logReg('sxy2', '$a2');
  p.logD('sz3', D.SZ3);
  p.logC('flag', C.FLAG);
  return p.build();
}

// 12. NCLIP backface filter: negative MAC0 -> triangle never reaches GP0.
function programBackface() {
  const p = new Builder('3d-backface');
  p.initGpu();
  p.initGte();
  p.setVertex(0, -60, -40);
  p.setVertex(1, 0, 60);
  p.setVertex(2, 60, -40);
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.nclip();
  p.readD(D.MAC0, '$s0');
  p.li('$s1', 0);
  const skip = p.label('backface_skip');
  p.emit('  bltz $s0, ' + skip);
  p.emit('  nop');
  p.emitGp0(0x200000ff);
  p.emitGp0Reg('$a0');
  p.emitGp0Reg('$a1');
  p.emitGp0Reg('$a2');
  p.emit('  addiu $s1, $s1, 1');
  p.emit(`${skip}:`);
  p.checkReg('$s0', (-12000) >>> 0);
  p.checkReg('$s1', 0);
  p.checkReg('$a0', sxyWord(100, 80));
  p.checkReg('$a1', sxyWord(160, 180));
  p.checkReg('$a2', sxyWord(220, 80));
  p.checkC(C.FLAG, 0);
  p.logReg('nclip_mac0', '$s0');
  p.logReg('emitted', '$s1');
  p.logReg('sxy0', '$a0');
  p.logReg('sxy1', '$a1');
  p.logReg('sxy2', '$a2');
  p.logD('mac1', D.MAC1);
  p.logD('mac2', D.MAC2);
  p.logD('mac3', D.MAC3);
  p.logC('flag', C.FLAG);
  return p.build();
}

// 13. Degenerate triangles: zero area and duplicate vertices reach GP0 but
//     the rasteriser draws nothing (area == 0).
function programDegenerate() {
  const p = new Builder('3d-degenerate');
  p.initGpu();
  p.initGte();
  // Collinear triangle.
  p.setVertex(0, -80, -60);
  p.setVertex(1, 0, 0);
  p.setVertex(2, 80, 60);
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.nclip();
  p.readD(D.MAC0, '$s0');
  p.checkReg('$a0', sxyWord(80, 60));
  p.checkReg('$a1', sxyWord(160, 120));
  p.checkReg('$a2', sxyWord(240, 180));
  p.checkReg('$s0', 0);
  p.emitGp0(0x200000ff);
  p.emitGp0Reg('$a0');
  p.emitGp0Reg('$a1');
  p.emitGp0Reg('$a2');
  p.logReg('col_sxy0', '$a0');
  p.logReg('col_sxy1', '$a1');
  p.logReg('col_sxy2', '$a2');
  p.logReg('col_mac0', '$s0');
  // Duplicate vertices 0 and 1.
  p.setVertex(0, -60, -20);
  p.setVertex(1, -60, -20);
  p.setVertex(2, 40, -20);
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.nclip();
  p.readD(D.MAC0, '$s0');
  p.checkReg('$a0', sxyWord(100, 100));
  p.checkReg('$a1', sxyWord(100, 100));
  p.checkReg('$a2', sxyWord(200, 100));
  p.checkReg('$s0', 0);
  p.checkC(C.FLAG, 0);
  p.emitGp0(0x2000ff00);
  p.emitGp0Reg('$a0');
  p.emitGp0Reg('$a1');
  p.emitGp0Reg('$a2');
  p.logReg('dup_sxy0', '$a0');
  p.logReg('dup_sxy1', '$a1');
  p.logReg('dup_sxy2', '$a2');
  p.logReg('dup_mac0', '$s0');
  p.logC('flag', C.FLAG);
  return p.build();
}

// 14. Divide edge cases: H == SZ3, H < SZ3, H >= 2*SZ3 (overflow), SZ3 = 0,
//     negative SZ3. Then a normal triangle shows the chain still draws.
function programDivide() {
  const p = new Builder('3d-divide');
  p.initGpu();
  p.initGte();
  const caseResult = (label, trz, vertex, expectedSxy, expectedFlag, expectedMac0 = 0x2000) => {
    p.setC(C.TRZ, trz);
    p.setVertex(0, vertex[0], vertex[1], vertex[2] ?? 0);
    p.rtps();
    p.readD(D.SXY2, '$s0');
    p.readC(C.FLAG, '$s1');
    p.readD(D.MAC0, '$s2');
    p.checkReg('$s0', expectedSxy);
    p.checkReg('$s1', expectedFlag);
    p.logReg(`${label}_sxy`, '$s0');
    p.logReg(`${label}_flag`, '$s1');
    p.logReg(`${label}_mac0`, '$s2');
    p.checkReg('$s2', expectedMac0);
  };
  caseResult('eq', 128, [40, 20], sxyWord(200, 140), 0);
  caseResult('lt', 256, [120, 80], sxyWord(220, 160), 0);
  caseResult('over', 64, [40, 20], 0x009f00ef, 0x80020000);
  caseResult('zero', 0, [40, 20], 0x009f00ef, 0x80020000);
  caseResult('neg', 0, [40, 20, -50], 0x009f00ef, 0x80060000);
  // Normal draw after all divide corners.
  p.setC(C.TRZ, 128);
  p.setVertex(0, -40, -30);
  p.setVertex(1, 40, -30);
  p.setVertex(2, 0, 30);
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.checkReg('$a0', sxyWord(120, 90));
  p.checkReg('$a1', sxyWord(200, 90));
  p.checkReg('$a2', sxyWord(160, 150));
  p.checkC(C.FLAG, 0);
  p.emitGp0(0x2000ff00);
  p.emitGp0Reg('$a0');
  p.emitGp0Reg('$a1');
  p.emitGp0Reg('$a2');
  p.logReg('draw_sxy0', '$a0');
  p.logReg('draw_sxy1', '$a1');
  p.logReg('draw_sxy2', '$a2');
  p.logD('draw_sz3', D.SZ3);
  p.logC('flag', C.FLAG);
  return p.build();
}

// 15. Wrong texture page: one correct triangle (tpage 0) and one triangle
//     whose vertex-1 tpage attribute points to empty VRAM (page 5).
function programWrongTpage() {
  const p = new Builder('3d-wrong-tpage');
  p.initGpu();
  p.uploadTexture();
  p.initGte();
  // Correct triangle on the left.
  p.setVertex(0, -140, -60);
  p.setVertex(1, -40, -60);
  p.setVertex(2, -90, 40);
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.checkReg('$a0', sxyWord(20, 60));
  p.checkReg('$a2', sxyWord(70, 160));
  p.emitGp0(0x24808080);
  p.emitGp0Reg('$a0');
  p.emitGp0(0x02010000);
  p.emitGp0Reg('$a1');
  p.emitGp0(0x00000007); // tpage 0
  p.emitGp0Reg('$a2');
  p.emitGp0(0x00000703);
  p.logReg('good_sxy0', '$a0');
  p.logReg('good_sxy1', '$a1');
  p.logReg('good_sxy2', '$a2');
  // Wrong triangle on the right: tpage 5 => empty texture page.
  p.setVertex(0, 10, -60);
  p.setVertex(1, 110, -60);
  p.setVertex(2, 60, 40);
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.checkReg('$a0', sxyWord(170, 60));
  p.checkReg('$a2', sxyWord(220, 160));
  p.checkC(C.FLAG, 0);
  p.li('$s0', 0x00050007); // wrong tpage 5 in vertex-1 UV word
  p.checkReg('$s0', 0x00050007);
  p.emitGp0(0x24808080);
  p.emitGp0Reg('$a0');
  p.emitGp0(0x02010000);
  p.emitGp0Reg('$a1');
  p.emitGp0Reg('$s0');
  p.emitGp0Reg('$a2');
  p.emitGp0(0x00000703);
  p.logReg('bad_sxy0', '$a0');
  p.logReg('bad_sxy1', '$a1');
  p.logReg('bad_sxy2', '$a2');
  p.logReg('tpage_good', '$s0');
  p.logC('flag', C.FLAG);
  p.addTextureData();
  return p.build();
}

// 16. Ordering table + OTC (DMA6) + linked list (DMA2): larger SZ3 is placed
//     at a lower OT slot so DMA2 emits it later; it wins the overlap.
function programOrderOt() {
  const p = new Builder('3d-order-ot');
  p.initGpu();
  p.li('$s3', 0xbf801080);
  p.li('$t0', 0x04000002); // GP1(04h) DMA direction WFEP
  p.emit('  sw $t0, 4($s5)');
  p.li('$t0', 0x0f654b21); // DPCR: ch2 + ch6 master enable
  p.emit('  sw $t0, 0x70($s3)');
  p.li('$t0', 0x00c40000); // DICR: master + ch2/ch6 mask
  p.emit('  sw $t0, 0x74($s3)');
  p.li('$t0', ROUND45_ORDER_OT_ADDR + 60);
  p.emit('  sw $t0, 0x60($s3)'); // D6_MADR last entry (physical low 24)
  p.li('$t0', 16);
  p.emit('  sw $t0, 0x64($s3)'); // D6_BCR 16 entries
  p.li('$t0', 0x11000002);
  p.emit('  sw $t0, 0x68($s3)'); // D6_CHCR start + trigger
  p.initGte();
  // Triangle A: TRZ 128 (scale 1), SZ3 = 128, slot 15 - (128>>5) = 11.
  p.setVertex(0, -100, -50);
  p.setVertex(1, 60, -50);
  p.setVertex(2, -20, 70);
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.readD(D.SZ3, '$s0');
  p.checkReg('$s0', 128);
  p.checkReg('$a0', sxyWord(60, 70));
  p.checkReg('$a1', sxyWord(220, 70));
  p.checkReg('$a2', sxyWord(140, 190));
  p.logReg('a_sxy0', '$a0');
  p.logReg('a_sxy1', '$a1');
  p.logReg('a_sxy2', '$a2');
  p.logD('sz_a', D.SZ3);
  // slot = 15 - min(15, SZ3 >> 5)
  const slotCode = (szReg, slotReg, label) => {
    const ok = p.label(`${label}_ok`);
    p.emit(`  srl $t0, ${szReg}, 5`);
    p.li('$t1', 16);
    p.emit('  sltu $t2, $t0, $t1');
    p.emit(`  bne $t2, $zero, ${ok}`);
    p.emit('  nop');
    p.li('$t0', 15);
    p.emit(`${ok}:`);
    p.li('$t1', 15);
    p.emit(`  subu ${slotReg}, $t1, $t0`);
  };
  slotCode('$s0', '$s1', 'slot_a');
  p.checkReg('$s1', 11);
  p.logReg('slot_a', '$s1');
  const insertPacket = (slotReg, pktAddr, colorWord, sxyRegs) => {
    p.emit(`  sll $t0, ${slotReg}, 2`);
    p.li('$t1', ROUND45_ORDER_OT_ADDR);
    p.emit('  addu $t0, $t1, $t0'); // OT slot address (KSEG0)
    p.emit('  lw $t1, 0($t0)');
    p.emit('  nop');
    p.li('$t2', 0x04000000); // DC=4 data words
    p.emit('  or $t2, $t2, $t1');
    p.li('$t3', pktAddr);
    p.emit('  sw $t2, 0($t3)'); // linked-list header
    p.li('$t2', colorWord);
    p.emit('  sw $t2, 4($t3)'); // GP0 command
    p.emit(`  sw ${sxyRegs[0]}, 8($t3)`);
    p.emit(`  sw ${sxyRegs[1]}, 12($t3)`);
    p.emit(`  sw ${sxyRegs[2]}, 16($t3)`);
    p.li('$t2', pktAddr & 0xffffff);
    p.emit('  sw $t2, 0($t0)'); // OT slot points to packet (physical)
  };
  insertPacket('$s1', ROUND45_PACKET_A_ADDR, 0x200000ff, ['$a0', '$a1', '$a2']);
  // Triangle B: TRZ 256 (scale 0.5), SZ3 = 256, slot 15 - (256>>5) = 7.
  p.setC(C.TRZ, 256);
  p.setVertex(0, -120, -140);
  p.setVertex(1, 200, -140);
  p.setVertex(2, 40, 100);
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.readD(D.SZ3, '$s0');
  p.checkReg('$s0', 256);
  p.checkReg('$a0', sxyWord(100, 50));
  p.checkReg('$a1', sxyWord(260, 50));
  p.checkReg('$a2', sxyWord(180, 170));
  p.logReg('b_sxy0', '$a0');
  p.logReg('b_sxy1', '$a1');
  p.logReg('b_sxy2', '$a2');
  p.logD('sz_b', D.SZ3);
  slotCode('$s0', '$s1', 'slot_b');
  p.checkReg('$s1', 7);
  p.logReg('slot_b', '$s1');
  insertPacket('$s1', ROUND45_PACKET_B_ADDR, 0x2000ff00, ['$a0', '$a1', '$a2']);
  // Start DMA2 linked list at OT entry 15.
  p.li('$t0', ROUND45_ORDER_OT_ADDR + 60);
  p.emit('  sw $t0, 0x20($s3)'); // D2_MADR
  p.emit('  sw $zero, 0x24($s3)'); // D2_BCR (unused in list mode)
  p.li('$t0', 0x01000401); // D2_CHCR: start, linked list, RAM->GPU
  p.emit('  sw $t0, 0x28($s3)');
  p.emit('  lw $s2, 0x28($s3)');
  p.emit('  nop');
  p.emit('  lw $s4, 0x20($s3)');
  p.emit('  nop');
  p.checkReg('$s2', 0x00000401);
  p.checkReg('$s4', 0x00ffffff);
  p.logReg('dma_chcr', '$s2');
  p.logReg('dma_madr', '$s4');
  p.logReg('sz_b_log', '$s0');
  p.logC('flag', C.FLAG);
  return p.build();
}

// 17. Rotating cube: 8 vertices, 12 triangles, 5 frames. Per frame the
//     rotation matrix is loaded, every triangle is projected with RTPT,
//     culled with NCLIP (<0 discarded) and drawn with GP0 20h. The program
//     stores frame+1 at 8001F100h after each frame so the test can hash the
//     framebuffer per frame.
const CUBE_HALF = 36;
const CUBE_VERTICES = Object.freeze([
  [-CUBE_HALF, -CUBE_HALF, -CUBE_HALF],
  [CUBE_HALF, -CUBE_HALF, -CUBE_HALF],
  [-CUBE_HALF, CUBE_HALF, -CUBE_HALF],
  [CUBE_HALF, CUBE_HALF, -CUBE_HALF],
  [-CUBE_HALF, -CUBE_HALF, CUBE_HALF],
  [CUBE_HALF, -CUBE_HALF, CUBE_HALF],
  [-CUBE_HALF, CUBE_HALF, CUBE_HALF],
  [CUBE_HALF, CUBE_HALF, CUBE_HALF],
].map((v) => Object.freeze(v)));
const CUBE_FACES = Object.freeze([
  [0, 1, 3], [0, 3, 2], // z = -half
  [4, 7, 5], [4, 6, 7], // z = +half
  [1, 0, 4], [1, 4, 5], // y = -half
  [2, 3, 7], [2, 7, 6], // y = +half
  [0, 2, 6], [0, 6, 4], // x = -half
  [3, 1, 5], [3, 5, 7], // x = +half
]);
const CUBE_COLORS = Object.freeze([
  0x20ff0000, 0x2000aaff, 0x2000ff00, 0x2000aa00,
  0x200000ff, 0x20aa00aa, 0x20ff00ff, 0x20aa00ff,
  0x20ffff00, 0x20aaff00, 0x2000ffff, 0x2000aaff,
]);
const CUBE_ANGLES_DEG = Object.freeze([0, 18, 36, 54, 72]);
const CUBE_TILT_DEG = 20;
const CUBE_EXPECTED_KEPT = Object.freeze([4, 6, 6, 6, 6]);

function fixedMatrix(angleDeg, tiltDeg) {
  const m = (a) => Math.round(a * 4096);
  const cy = Math.cos((angleDeg * Math.PI) / 180);
  const sy = Math.sin((angleDeg * Math.PI) / 180);
  const cx = Math.cos((tiltDeg * Math.PI) / 180);
  const sx = Math.sin((tiltDeg * Math.PI) / 180);
  // R = Rx(tilt) * Ry(angle) (row-major).
  const r = [
    [cy, 0, sy],
    [sx * sy, cx, -sx * cy],
    [-cx * sy, sx, cx * cy],
  ];
  return r.map((row) => row.map(m));
}

function matrixWords(matrix) {
  const rt = (row, col) => matrix[row][col] & 0xffff;
  return [
    ((rt(0, 0)) | (rt(0, 1) << 16)) >>> 0,
    ((rt(0, 2)) | (rt(1, 0) << 16)) >>> 0,
    ((rt(1, 1)) | (rt(1, 2) << 16)) >>> 0,
    ((rt(2, 0)) | (rt(2, 1) << 16)) >>> 0,
    rt(2, 2) >>> 0,
  ];
}

const CUBE_MATRICES = Object.freeze(CUBE_ANGLES_DEG.map((angle) => fixedMatrix(angle, CUBE_TILT_DEG)));
const CUBE_MATRIX_WORDS = Object.freeze(CUBE_MATRICES.map(matrixWords));

function programCube() {
  const p = new Builder('3d-cube');
  p.initGpu();
  p.initGte({ h: 192, trz: 192 });
  p.li('$s0', 0); // frame index 0..4
  p.li('$s1', 0); // total kept triangles across all frames
  p.li('$s2', 0x80003000); // rotation table pointer
  p.li('$s3', 0x80003100); // triangle index table pointer
  p.li('$s4', 0x80003200); // colour table pointer
  const frameLoop = p.label('frame');
  const triLoop = p.label('tri');
  const skip = p.label('cull');
  p.emit(`${frameLoop}:`);
  // Load the 5 rotation matrix words for this frame into control 0..4.
  for (let reg = 0; reg < 5; reg++) {
    p.emit(`  lw $t0, ${reg * 4}($s2)`);
    p.emit('  nop');
    p.emit(`  ctc2 $t0, $${reg}`);
  }
  // Clear the background each frame.
  p.li('$t0', 0x02101010);
  p.emit('  sw $t0, 0($s5)');
  p.emit('  sw $zero, 0($s5)');
  p.li('$t0', 0x00f00140);
  p.emit('  sw $t0, 0($s5)');
  p.li('$t8', 0); // kept this frame
  p.li('$t9', 12); // triangles left
  const thisFrame = p.label('this_frame');
  p.emit('  move $v0, $s3'); // tri pointer
  p.emit(`${thisFrame}:`);
  // Load three vertex indices.
  p.emit('  lw $t0, 0($v0)');
  p.emit('  nop');
  p.emit('  lw $t1, 4($v0)');
  p.emit('  nop');
  p.emit('  lw $t2, 8($v0)');
  p.emit('  nop');
  // Vertex 0: vxy = table[index], vz = table[index]; table entries 4 bytes.
  const loadVertex = (which, idxReg) => {
    const vxyBase = 0x80003300;
    const vzBase = 0x80003340;
    p.emit(`  sll $t3, ${idxReg}, 2`);
    p.li('$t4', vxyBase);
    p.emit('  addu $t4, $t4, $t3');
    p.emit('  lw $t5, 0($t4)');
    p.emit('  nop');
    p.li('$t4', vzBase);
    p.emit('  addu $t4, $t4, $t3');
    p.emit('  lw $t6, 0($t4)');
    p.emit('  nop');
    p.emit(`  mtc2 $t5, $${which * 2}`);
    p.emit(`  mtc2 $t6, $${which * 2 + 1}`);
  };
  loadVertex(0, '$t0');
  loadVertex(1, '$t1');
  loadVertex(2, '$t2');
  p.rtpt();
  p.readD(D.SXY0, '$a0');
  p.readD(D.SXY1, '$a1');
  p.readD(D.SXY2, '$a2');
  p.nclip();
  p.readD(D.MAC0, '$v1');
  p.emit('  bltz $v1, ' + skip);
  p.emit('  nop');
  // Load the palette word for this triangle (index = (v0 - triBase)/12).
  p.emit('  subu $t0, $v0, $s3');
  p.li('$t1', 12);
  p.emit('  divu $t0, $t1');
  p.emit('  mflo $t0');
  p.emit('  sll $t0, $t0, 2');
  p.emit('  addu $t0, $t0, $s4');
  p.emit('  lw $t1, 0($t0)');
  p.emit('  nop');
  p.emit('  sw $t1, 0($s5)');
  p.emit('  sw $a0, 0($s5)');
  p.emit('  sw $a1, 0($s5)');
  p.emit('  sw $a2, 0($s5)');
  p.emit('  addiu $t8, $t8, 1');
  p.emit(`${skip}:`);
  p.emit('  addiu $v0, $v0, 12');
  p.emit('  addiu $t9, $t9, -1');
  const triDone = p.label('tri_done');
  p.emit(`  bne $t9, $zero, ${thisFrame}`);
  p.emit('  nop');
  // Store per-frame kept count at 8001F040h + frame*4.
  p.li('$t0', ROUND45_CUBE_KEPT_ADDR);
  p.emit('  sll $t1, $s0, 2');
  p.emit('  addu $t0, $t0, $t1');
  p.emit('  sw $t8, 0($t0)');
  p.emit('  addu $s1, $s1, $t8');
  // Store frame marker frame+1 at 8001F100h.
  p.li('$t0', ROUND45_CUBE_MARKER_ADDR);
  p.emit('  addiu $t1, $s0, 1');
  p.emit('  sw $t1, 0($t0)');
  p.emit('  addiu $s2, $s2, 20');
  p.emit('  addiu $s0, $s0, 1');
  p.li('$t1', CUBE_ANGLES_DEG.length);
  p.emit('  bne $s0, $t1, ' + frameLoop);
  p.emit('  nop');
  // Self checks after the frame loop.
  p.checkMem(ROUND45_CUBE_MARKER_ADDR, CUBE_ANGLES_DEG.length);
  for (let i = 0; i < CUBE_EXPECTED_KEPT.length; i++) {
    p.checkMem(ROUND45_CUBE_KEPT_ADDR + i * 4, CUBE_EXPECTED_KEPT[i]);
  }
  p.checkReg('$s1', CUBE_EXPECTED_KEPT.reduce((a, b) => a + b, 0));
  p.logReg('total_kept', '$s1');
  p.logMem('frame_marker', ROUND45_CUBE_MARKER_ADDR);
  p.logMem('kept_frame4', ROUND45_CUBE_KEPT_ADDR + 16);
  p.logC('flag', C.FLAG);
  p.data([
    'cube_rot_table:',
    ...CUBE_MATRIX_WORDS.flat().map((word) => `  .word ${hex32(word)}`),
    '  .org 0x80003100',
    'cube_tri_table:',
    ...CUBE_FACES.flat().map((index) => `  .word ${hex32(index)}`),
    '  .org 0x80003200',
    'cube_color_table:',
    ...CUBE_COLORS.map((word) => `  .word ${hex32(word)}`),
    '  .org 0x80003300',
    'cube_vxy_table:',
    ...CUBE_VERTICES.map(([x, y]) => `  .word ${hex32(pack16(x, y))}`),
    '  .org 0x80003340',
    'cube_vz_table:',
    ...CUBE_VERTICES.map(([, , z]) => `  .word ${hex32(z & 0xffff)}`),
  ]);
  return p.build();
}

export const ROUND45_TEST_SOURCES = Object.freeze({
  '3d-flat.hex': programFlat(),
  '3d-flat-quad.hex': programFlatQuad(),
  '3d-gouraud.hex': programGouraud(),
  '3d-gouraud-quad.hex': programGouraudQuad(),
  '3d-textured.hex': programTextured(),
  '3d-textured-quad.hex': programTexturedQuad(),
  '3d-textured-gouraud.hex': programTexturedGouraud(),
  '3d-textured-gouraud-quad.hex': programTexturedGouraudQuad(),
  '3d-mac-ir.hex': programMacIr(),
  '3d-clip.hex': programClip(),
  '3d-offscreen.hex': programOffscreen(),
  '3d-backface.hex': programBackface(),
  '3d-degenerate.hex': programDegenerate(),
  '3d-divide.hex': programDivide(),
  '3d-wrong-tpage.hex': programWrongTpage(),
  '3d-order-ot.hex': programOrderOt(),
  '3d-cube.hex': programCube(),
});

export function buildRound45TestBinaries() {
  const built = {};
  for (const [filename, spec] of Object.entries(ROUND45_TEST_SOURCES)) {
    built[filename] = assembleMips(spec.source, {
      origin: spec.origin,
      title: `PolyCore PSX R45 GTE->GPU test: ${filename}`,
    });
  }
  return built;
}

export function writeRound45TestBinaries(outputDir = ROUND45_OUT_DIR) {
  mkdirSync(outputDir, { recursive: true });
  const built = buildRound45TestBinaries();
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
  const result = writeRound45TestBinaries();
  console.log(`Wrote ${result.written.length} Round-45 PSX GTE->GPU programs to ${result.outputDir}`);
}
