import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Sms, parseSmsRom, createSmsSystem, SMS_BUTTONS, CPU_CLOCK_NTSC
} from '../../systems/sms/index.js';

function rawRom(size = 0x8000, fill = 0) {
  return new Uint8Array(size).fill(fill);
}

function headerRom({ regionCode = 4, sizeCode = 0x0c, product = [0x12, 0x34, 0x00], checksum = 0x1234 } = {}) {
  const rom = rawRom(0x8000);
  const sig = 'TMR SEGA';
  for (let i = 0; i < 8; i++) rom[0x7ff0 + i] = sig.charCodeAt(i);
  rom[0x7ff8] = 0x20; rom[0x7ff9] = 0x20;
  rom[0x7ffa] = checksum & 0xff; rom[0x7ffb] = (checksum >> 8) & 0xff;
  rom[0x7ffc] = product[0]; rom[0x7ffd] = product[1]; rom[0x7ffe] = product[2];
  rom[0x7fff] = (regionCode << 4) | sizeCode;
  return rom;
}

test('SMS ROM parser: header, model detection, copier header and model override', () => {
  const smsRom = headerRom({ regionCode: 4, sizeCode: 0x0c, product: [0x12, 0x34, 0x02], checksum: 0xbeef });
  let cart = parseSmsRom(smsRom);
  assert.equal(cart.model, 'sms');
  assert.equal(cart.header.signature, 'TMR SEGA');
  assert.equal(cart.header.regionCode, 4);
  assert.equal(cart.header.sizeCode, 0x0c);
  assert.equal(cart.header.region, 'export');
  assert.equal(cart.header.checksum, 0xbeef);
  assert.equal(cart.header.productCode, 1234);
  assert.equal(cart.header.version, 2);
  assert.equal(cart.prgRom.length, 0x8000);

  const ggRom = headerRom({ regionCode: 6, product: [0x56, 0x78, 0x00] });
  cart = parseSmsRom(ggRom);
  assert.equal(cart.model, 'gg');
  assert.equal(cart.header.model, 'gg');
  assert.equal(cart.header.productCode, 5678);

  const jpGg = parseSmsRom(headerRom({ regionCode: 5 }));
  assert.equal(jpGg.model, 'gg');

  // Model option, region option
  cart = parseSmsRom(ggRom, { model: 'sms', region: 'pal' });
  assert.equal(cart.model, 'sms');
  assert.equal(cart.region, 'pal');

  // No header -> default SMS, manual GG option
  const raw = rawRom(0x8000);
  assert.equal(parseSmsRom(raw).model, 'sms');
  assert.equal(parseSmsRom(raw, { model: 'gg' }).model, 'gg');
  assert.equal(parseSmsRom(raw).header, null);

  // Optional 512-byte copier header is stripped
  const withCopier = new Uint8Array(0x8000 + 512);
  withCopier.set(smsRom, 512);
  cart = parseSmsRom(withCopier);
  assert.equal(cart.prgRom.length, 0x8000);
  assert.equal(cart.header.signature, 'TMR SEGA');
  assert.equal(cart.prgRom[0x7ff0], 'T'.charCodeAt(0));
});

test('SMS: unified core provides SMS and Game Gear models with correct sizes', () => {
  const rom = rawRom(0x8000);
  const sms = createSmsSystem(rom);
  assert.equal(sms.model, 'sms');
  assert.equal(sms.width, 256);
  assert.equal(sms.height, 192);
  assert.equal(sms.framebuffer.length, 256 * 192 * 4);
  assert.equal(sms.cpuClock, CPU_CLOCK_NTSC);
  assert.equal(sms.vdp.pal, 'ntsc');

  const gg = createSmsSystem(rom, { model: 'gg' });
  assert.equal(gg.model, 'gg');
  assert.equal(gg.width, 160);
  assert.equal(gg.height, 144);
  assert.equal(gg.framebuffer.length, 160 * 144 * 4);

  // A GG-header ROM selects Game Gear automatically without boot ROM
  const ggAuto = createSmsSystem(headerRom({ regionCode: 6 }));
  assert.equal(ggAuto.model, 'gg');
  assert.equal(ggAuto.width, 160);

  // Same class / core: explicit SMS model on the same GG ROM runs in SMS mode
  const smsMode = new Sms(parseSmsRom(headerRom({ regionCode: 6 })), { model: 'sms' });
  assert.equal(smsMode.model, 'sms');
  assert.equal(smsMode.width, 256);

  // PAL timing option
  const pal = createSmsSystem(rom, { region: 'pal' });
  assert.equal(pal.vdp.linesPerFrame, 313);
  assert.equal(pal.vdp.pal, 'pal');
});

test('SMS: controller ports $DC/$DD and I/O mirroring', () => {
  const sys = new Sms(rawRom());
  assert.equal(sys.ioRead(0xdc), 0xff);
  assert.equal(sys.ioRead(0xdd), 0xff);
  sys.setButtons(0, SMS_BUTTONS.UP | SMS_BUTTONS.RIGHT | SMS_BUTTONS.BUTTON1);
  // Up=bit0, Right=bit3, TL/Button1=bit4 cleared (active low)
  assert.equal(sys.ioRead(0xdc), 0xff & ~(0x01 | 0x08 | 0x10));
  // Port mirrors every 8 ports and ignores the upper address byte
  assert.equal(sys.ioRead(0xdc | (0x12 << 8)), 0xff & ~(0x01 | 0x08 | 0x10));
  // Player 2: Up/Down on $DC bits 6/7, Left/Right/Button1/Button2 on $DD bits 0-3
  sys.setButtons(1, SMS_BUTTONS.UP | SMS_BUTTONS.DOWN | SMS_BUTTONS.LEFT | SMS_BUTTONS.RIGHT | SMS_BUTTONS.BUTTON1 | SMS_BUTTONS.BUTTON2);
  assert.equal(sys.ioRead(0xdc), 0xff & ~(0x01 | 0x08 | 0x10 | 0x40 | 0x80));
  assert.equal(sys.ioRead(0xdd), 0xff & ~0x0f);
  // TH/reset defaults remain high (bit4=reset not pressed, bit5=1)
  sys.setButtons(1, 0);
  assert.equal(sys.ioRead(0xdd), 0xff);
  // Clear all buttons
  sys.setButtons(0, 0);
  assert.equal(sys.ioRead(0xdc), 0xff);
  // Upper address byte is ignored (Z80 IN A,(n) puts A in the high byte)
  sys.setButtons(0, SMS_BUTTONS.DOWN);
  assert.equal(sys.ioRead(0x55dc), 0xff & ~0x02);
});

test('SMS: PSG/VDP port decoding and open bus values', () => {
  const sys = new Sms(rawRom());
  // PSG write through $7F mirrors ($40-$7F all write PSG)
  sys.ioWrite(0x7f, 0x8c);
  sys.ioWrite(0x7f, 0x1f);
  sys.ioWrite(0x7f, 0x90);
  assert.equal(sys.psg.tone[0], 0x1fc);
  assert.equal(sys.psg.volume[0], 0);
  assert.equal(sys.ioWrite(0x45, 0xa0), undefined);
  sys.ioWrite(0x45, 0x12);
  assert.equal(sys.psg.tone[1], 0x120);
  // V/H counter reads on even/odd PSG ports
  sys.vdp.stepMasterDots(100);
  assert.equal(sys.ioRead(0x7e), sys.vdp.vCounter());
  assert.equal(sys.ioRead(0x7f), sys.vdp.hCounter());
  assert.equal(sys.ioRead(0x7e), 0);
  assert.equal(sys.ioRead(0x7f), 50);

  // VDP data/control ports ($BE even / $BF odd in $80-$BF)
  sys.ioWrite(0xbf, 0x04); sys.ioWrite(0xbf, 0x80); // R0 = 4
  assert.equal(sys.vdp.regs[0], 0x04);
  sys.ioWrite(0xbf, 0x00); sys.ioWrite(0xbf, 0x40); // VRAM write $0000
  sys.ioWrite(0xbe, 0xab); sys.ioWrite(0xbe, 0xcd);
  assert.equal(sys.vdp.vram[0], 0xab);
  assert.equal(sys.vdp.vram[1], 0xcd);
  sys.ioWrite(0xbf, 0x00); sys.ioWrite(0xbf, 0x00); // VRAM read $0000
  assert.equal(sys.ioRead(0xbe), 0xab);
  assert.equal(sys.ioRead(0xbe), 0xcd);

  // Unused ports read $FF; I/O port control read returns latch
  assert.equal(sys.ioRead(0x3e), 0xff);
  sys.ioWrite(0x3f, 0x5a);
  assert.equal(sys.ioRead(0x3f), 0x5a);
  sys.ioWrite(0x3e, 0xab);
  assert.equal(sys.memoryControl, 0xab);
});

test('SMS: Game Gear Start register port $00, stereo port $06 and NMI edges', () => {
  const sys = new Sms(rawRom(), { model: 'gg' });
  // Reset value: bit7=1 (Start not pressed), bit6=1 (overseas), bit5=0 (NTSC)
  assert.equal(sys.ioRead(0x00), 0xc0);
  assert.equal(sys.psg.stereo, 0xff);
  sys.setStart(true);
  assert.equal(sys.ioRead(0x00), 0x40); // active low Start bit
  assert.equal(sys.cpu.nmiPending, true);
  sys.cpu.step(); // accept NMI
  assert.equal(sys.cpu.pc, 0x0066);
  assert.equal(sys.cpu.nmiPending, false);
  sys.setStart(false);
  assert.equal(sys.ioRead(0x00), 0xc0);
  // Holding Start does not retrigger NMI
  sys.setStart(true);
  sys.cpu.step();
  sys.cpu.nmiPending = false;
  sys.setStart(true);
  assert.equal(sys.cpu.nmiPending, false);

  // Stereo register write on port $06 (upper address byte ignored)
  sys.ioWrite(0x2106, 0x21);
  assert.equal(sys.psg.stereo, 0x21);
  assert.equal(sys.ioRead(0x06), 0x21);
  // Unused GG registers keep their reset values
  assert.equal(sys.ioRead(0x01), 0x7f);
  assert.equal(sys.ioRead(0x02), 0xff);
  assert.equal(sys.ioRead(0x03), 0x00);
  assert.equal(sys.ioRead(0x04), 0xff);
  assert.equal(sys.ioRead(0x05), 0x04); // no link cable detected (bit 2 set)

  // PAL region sets NNTS bit
  const pal = new Sms(rawRom(), { model: 'gg', region: 'pal' });
  assert.equal(pal.ioRead(0x00), 0xe0);

  // Start through the controller mask also works
  const sys2 = new Sms(rawRom(), { model: 'gg' });
  sys2.setButtons(0, SMS_BUTTONS.START);
  assert.equal(sys2.startPressed, true);
  assert.equal(sys2.ioRead(0x00), 0x40);

  // In SMS mode port $06 is not the stereo register
  const sms = new Sms(rawRom());
  sms.ioWrite(0x2106, 0x21);
  assert.equal(sms.psg.stereo, 0xff);
  // SMS Pause button triggers NMI on press edge
  sms.setPause(true);
  assert.equal(sms.cpu.nmiPending, true);
  sms.setPause(false);
});

test('SMS: memory map, system RAM mirror and Sega mapper via CPU bus', () => {
  const rom = rawRom(0x10000); // 64 KiB, 4 banks
  rom[0x0000] = 0xaa; rom[0x03ff] = 0xbb; rom[0x0400] = 0xcc;
  rom[0x4000] = 0x11; rom[0x8000] = 0x22; rom[0xc000] = 0x33;
  const sys = new Sms(rom);
  assert.equal(sys.read8(0x0000), 0xaa);
  assert.equal(sys.read8(0x03ff), 0xbb);
  assert.equal(sys.read8(0x0400), 0xcc);
  assert.equal(sys.read8(0x4000), 0x11);
  assert.equal(sys.read8(0x8000), 0x22);
  // System RAM at $C000-$DFFF mirrored to $E000-$FFFF
  sys.write8(0xc000, 0x5a);
  assert.equal(sys.read8(0xe000), 0x5a);
  sys.write8(0xe123, 0x77);
  assert.equal(sys.read8(0xc123), 0x77);
  // Mapper register write via $FFFF switches slot 2 to bank 3
  sys.write8(0xffff, 0x03);
  assert.equal(sys.read8(0x8000), 0x33);
  assert.equal(sys.read8(0xffff), 0x03); // register readable through RAM mirror
  // ROM bank switch in slot 1
  sys.write8(0xfffe, 0x02);
  assert.equal(sys.read8(0x4000), rom[0x8000]);
  // Cartridge RAM enable ($FFFC bit 3) in slot 2
  sys.write8(0xfffc, 0x08);
  sys.write8(0x9000, 0x42);
  assert.equal(sys.read8(0x9000), 0x42);
  sys.write8(0xfffc, 0x00);
  assert.equal(sys.read8(0x9000), rom[0x8000 + 0x1000]);
});

test('SMS: frame timing (59736 CPU cycles NTSC), loop execution and sample rate', () => {
  const rom = rawRom();
  // JR $ (infinite loop at $0000)
  rom.set([0x18, 0xfe]);
  const sys = new Sms(rom, { sampleRate: 44100 });
  const start = sys.cpu.cycles;
  sys.runFrame();
  const used = sys.cpu.cycles - start;
  assert.equal(sys.vdp.frame, 1);
  assert.equal(sys.vdp.line, 0);
  assert.ok(used >= 59736 && used <= 59748, `frame cycles ${used}`);
  assert.equal(sys.cpu.pc, 0);
  const samples = sys.drainSamples(); // silent PSG
  assert.ok(samples.length >= 734 && samples.length <= 738, `sample count ${samples.length}`);
  for (const v of samples) assert.equal(v, 0);
});

test('SMS: PSG audio sampling (mono) and Game Gear stereo routing', () => {
  // Program: ch0 tone $1FC vol 0, then loop forever.
  const monoRom = rawRom();
  monoRom.set([
    0x3e, 0x8c, 0xd3, 0x7f, // ld a,$8c; out ($7f),a
    0x3e, 0x1f, 0xd3, 0x7f, // ld a,$1f; out ($7f),a
    0x3e, 0x90, 0xd3, 0x7f, // ld a,$90; out ($7f),a
    0x18, 0xfe              // jr $
  ]);
  const sms = new Sms(monoRom, { model: 'sms' });
  sms.runFrame();
  const samples = sms.drainSamples();
  assert.ok(samples.length > 700 && samples.length < 800);
  let max = 0;
  for (const v of samples) max = Math.max(max, Math.abs(v));
  assert.ok(max > 0.1, `mono peak ${max}`);
  assert.equal(sms.drainSamples().length, 0); // drained

  // GG program adds stereo = $01 (right channel 0 only) on port $06.
  const ggRom = rawRom();
  ggRom.set([
    0x3e, 0x8c, 0xd3, 0x7f,
    0x3e, 0x1f, 0xd3, 0x7f,
    0x3e, 0x90, 0xd3, 0x7f,
    0x3e, 0x01, 0xd3, 0x06,
    0x18, 0xfe
  ]);
  const gg = new Sms(ggRom, { model: 'gg' });
  gg.runFrame();
  assert.equal(gg.psg.stereo, 0x01);
  const stereo = gg.drainSamples();
  assert.ok(stereo.length > 1400 && stereo.length < 1600);
  assert.equal(stereo.length % 2, 0);
  let maxL = 0, maxR = 0;
  for (let i = 0; i < stereo.length; i += 2) {
    maxL = Math.max(maxL, Math.abs(stereo[i]));
    maxR = Math.max(maxR, Math.abs(stereo[i + 1]));
  }
  assert.equal(maxL, 0); // left channel disabled
  assert.ok(maxR > 0.1, `right peak ${maxR}`);
});

test('SMS: save state round-trip (CPU, VDP, PSG, mapper, RAM, framebuffer)', () => {
  const rom = rawRom();
  // Program: PSG ch0 on, then endless loop.
  rom.set([
    0x3e, 0x8c, 0xd3, 0x7f,
    0x3e, 0x1f, 0xd3, 0x7f,
    0x3e, 0x90, 0xd3, 0x7f,
    0x18, 0xfe
  ]);
  const sys = new Sms(rom, { model: 'sms' });
  // Configure mode 4 display with a red tile and palette.
  sys.vdp.writeControl(0x04); sys.vdp.writeControl(0x80); // R0=4
  sys.vdp.writeControl(0x40); sys.vdp.writeControl(0x81); // R1=display on
  sys.vdp.writeControl(0xff); sys.vdp.writeControl(0x82); // R2 name $3800
  sys.vdp.writeControl(0xff); sys.vdp.writeControl(0x83);
  sys.vdp.writeControl(0xff); sys.vdp.writeControl(0x84);
  sys.vdp.writeControl(0xff); sys.vdp.writeControl(0x85); // SAT $3F00
  sys.vdp.writeControl(0xfb); sys.vdp.writeControl(0x86);
  sys.vdp.writeControl(0x00); sys.vdp.writeControl(0xc0); // CRAM addr 0
  for (let i = 0; i < 32; i++) sys.vdp.writeData(i === 1 ? 0x03 : i === 16 ? 0x30 : 0x00);
  sys.vdp.writeControl(0x20); sys.vdp.writeControl(0x40); // VRAM tile 1
  for (let r = 0; r < 8; r++) { sys.vdp.writeData(0xff); sys.vdp.writeData(0); sys.vdp.writeData(0); sys.vdp.writeData(0); }
  sys.vdp.writeControl(0x00); sys.vdp.writeControl(0x78); // VRAM $3800 name entry
  sys.vdp.writeData(0x01); sys.vdp.writeData(0x00);
  sys.mapper.write(0xfffc, 0x08);
  sys.mapper.write(0x8100, 0x99);
  sys.runFrame();
  sys.runFrame();

  // Save, serialize through JSON, run ahead, restore, run the same again.
  const saved = sys.saveState();
  assert.ok(saved.cpu && saved.vdp && saved.psg && saved.mapper);
  const json = JSON.stringify(saved);
  const restored = JSON.parse(json);
  sys.runFrame();
  sys.runFrame();
  const stateA = sys.saveState();

  sys.loadState(restored);
  assert.equal(sys.cpu.pc, restored.cpu.pc);
  assert.equal(sys.cpu.a, restored.cpu.a);
  assert.equal(sys.vdp.frame, restored.vdp.frame);
  assert.equal(sys.mapper.fffc, 0x08);
  sys.runFrame();
  sys.runFrame();
  const stateB = sys.saveState();

  assert.deepEqual(stateB, stateA);
  // Framebuffer really contains the red tile and blue backdrop.
  const fb = sys.framebuffer;
  assert.equal(fb[0], 0xff); assert.equal(fb[1], 0); assert.equal(fb[2], 0); // x=0 tile 1 red
  const i = (8 * 256 + 8) * 4; // second tile cell is empty -> backdrop blue
  assert.equal(fb[i + 2], 0xff);
  assert.equal(fb[i], 0);
});
