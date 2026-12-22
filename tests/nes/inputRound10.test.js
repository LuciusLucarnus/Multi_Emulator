import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import {
  CONTROLLER_BUTTONS,
  Nes,
  createNesSystem,
} from '../../systems/nes/index.js';
import {
  FourScoreAdapter,
  InputManager,
  ZAPPER_LIGHT_BIT,
  ZAPPER_LIGHT_THRESHOLD,
  ZAPPER_PERSISTENCE_LINES,
  ZAPPER_TRIGGER_BIT,
  ZAPPER_WINDOW_DOTS,
  Zapper,
  isZapperLightDetected,
  normalizeDeviceType,
  pixelBrightness,
} from '../../systems/nes/Input.js';
import { makeInesRom } from '../helpers/fixtures.js';

function makeSystem(options = {}) {
  const rom = makeInesRom({
    mapper: 0,
    prg: new Uint8Array(32768),
    chr: new Uint8Array(8192),
  });
  const cartridge = new NesCartridge(parseInes(rom));
  const sys = new Nes(cartridge, options);
  return { sys, cartridge };
}

function makeFakePpu({ scanline = 0, dot = 1, bright = true, rendering = true } = {}) {
  const framebuffer = new Uint8Array(256 * 240 * 4);
  for (let i = 3; i < framebuffer.length; i += 4) framebuffer[i] = 255;
  return {
    scanline,
    dot,
    framebuffer,
    mask: rendering ? 0x08 : 0,
    renderingEnabled() {
      return (this.mask & 0x18) !== 0;
    },
  };
}

function setPixel(ppu, x, y, r, g, b, a = 255) {
  const offset = ((y * 256) + x) * 4;
  ppu.framebuffer[offset] = r;
  ppu.framebuffer[offset + 1] = g;
  ppu.framebuffer[offset + 2] = b;
  ppu.framebuffer[offset + 3] = a;
}

function readBits(sys, address, count) {
  const bits = [];
  for (let i = 0; i < count; i++) bits.push(sys.bus.read8(address) & 1);
  return bits;
}

function bitsOfByte(value) {
  const bits = [];
  for (let i = 0; i < 8; i++) bits.push((value >> i) & 1);
  return bits;
}

// --- Standard controller regression ----------------------------------------

test('Round 10 input: standard controller shift order, strobe and open-bus bit stay unchanged', () => {
  const { sys } = makeSystem();
  assert.equal(sys.getInputDevice(0), 'standard');
  assert.equal(sys.getInputDevice(1), 'standard');
  sys.setController(
    0,
    CONTROLLER_BUTTONS.A | CONTROLLER_BUTTONS.START | CONTROLLER_BUTTONS.RIGHT,
  );
  sys.setController(1, CONTROLLER_BUTTONS.B | CONTROLLER_BUTTONS.LEFT);
  sys.writeStrobe(1);
  sys.writeStrobe(0);
  const port1 = readBits(sys, 0x4016, 8);
  assert.deepEqual(port1, [1, 0, 0, 1, 0, 0, 0, 1]);
  assert.equal(sys.bus.read8(0x4016) & 0x40, 0x40, 'open-bus bit 6');
  assert.equal(sys.bus.read8(0x4016) & 1, 1, 'serial line idles high');
  const port2 = readBits(sys, 0x4017, 8);
  assert.deepEqual(port2, [0, 1, 0, 0, 0, 0, 1, 0]);

  // Strobe high continuously returns the A bit without shifting.
  sys.setController(0, CONTROLLER_BUTTONS.A);
  sys.writeStrobe(1);
  assert.equal(sys.bus.read8(0x4016) & 1, 1);
  sys.setController(0, CONTROLLER_BUTTONS.B);
  assert.equal(sys.bus.read8(0x4016) & 1, 0, 'A changed to 0 while strobing');
  sys.writeStrobe(1);
  assert.equal(sys.bus.read8(0x4016) & 1, 0);
  sys.writeStrobe(0);
  assert.equal(sys.bus.read8(0x4016) & 1, 0, 'first post-strobe bit is A=0');
  assert.equal(sys.bus.read8(0x4016) & 1, 1, 'second post-strobe bit is B=1');

  // setController(2) still rejects when no Four Score is active.
  assert.throws(() => sys.setController(2, 0), RangeError);
  assert.throws(() => sys.setController(-1, 0), RangeError);

  // Device selection and validation.
  sys.setInputDevice(0, 'none');
  assert.equal(sys.getInputDevice(0), 'none');
  sys.writeStrobe(1);
  sys.writeStrobe(0);
  for (let i = 0; i < 10; i++) assert.equal(sys.bus.read8(0x4016), 0x40, 'none returns open bus only');
  assert.throws(() => sys.setInputDevice(2, 'standard'), RangeError);
  assert.throws(() => sys.setInputDevice(0, 'mouse'), RangeError);
  assert.equal(normalizeDeviceType('Four-Score'), 'fourScore');
  assert.equal(normalizeDeviceType('lightgun'), 'zapper');
  assert.equal(normalizeDeviceType(undefined), 'none');
});

// --- Four Score adapter -----------------------------------------------------

test('Round 10 Four Score: $4016/$4017 report controllers 1+3 and 2+4, signature and idle ones', () => {
  const { sys } = makeSystem();
  sys.setInputDevice(0, 'fourScore');
  assert.equal(sys.getInputDevice(0), 'fourScore');
  assert.equal(sys.getInputDevice(1), 'fourScore');
  assert.equal(sys.input.isFourScore(), true);

  const p1 = CONTROLLER_BUTTONS.A | CONTROLLER_BUTTONS.RIGHT;
  const p2 = CONTROLLER_BUTTONS.B | CONTROLLER_BUTTONS.START;
  const p3 = CONTROLLER_BUTTONS.SELECT | CONTROLLER_BUTTONS.DOWN;
  const p4 = CONTROLLER_BUTTONS.UP | CONTROLLER_BUTTONS.LEFT;
  // Four Score mode allows all four controller masks via setController().
  sys.setController(0, p1);
  sys.setController(1, p2);
  sys.setController(2, p3);
  sys.setController(3, p4);
  assert.deepEqual([...sys.controllers], [p1, p2, p3, p4]);
  sys.setFourScoreController(2, p3);
  assert.equal(sys.controllers[2], p3);

  sys.writeStrobe(1);
  // While strobe is high both ports show A of controller 1 / 2 and do not advance.
  assert.equal(sys.bus.read8(0x4016) & 1, p1 & 1);
  assert.equal(sys.bus.read8(0x4017) & 1, p2 & 1);
  assert.equal(sys.bus.read8(0x4016) & 1, p1 & 1);
  sys.writeStrobe(0);

  const expected4016 = [
    ...bitsOfByte(p1),
    ...bitsOfByte(p3),
    0, 0, 0, 1, 0, 0, 0, 0,
    1, 1, 1, 1,
  ];
  const expected4017 = [
    ...bitsOfByte(p2),
    ...bitsOfByte(p4),
    0, 0, 1, 0, 0, 0, 0, 0,
    1, 1, 1, 1,
  ];

  // Interleave reads of both ports to show their serial counters are independent.
  const got4016 = [];
  const got4017 = [];
  for (let i = 0; i < expected4016.length; i++) {
    got4016.push(sys.bus.read8(0x4016) & 1);
    got4017.push(sys.bus.read8(0x4017) & 1);
  }
  assert.deepEqual(got4016, expected4016, '$4016: P1, P3, signature bit 19, then ones');
  assert.deepEqual(got4017, expected4017, '$4017: P2, P4, signature bit 18, then ones');

  // Signature bytes accumulated the common way (first bit into bit 7) are $10/$20.
  sys.writeStrobe(1);
  sys.writeStrobe(0);
  readBits(sys, 0x4016, 16);
  readBits(sys, 0x4017, 16);
  const sig4016 = readBits(sys, 0x4016, 8);
  const sig4017 = readBits(sys, 0x4017, 8);
  const msbByte = (bits) => bits.reduce((acc, bit) => ((acc << 1) | bit) & 0xff, 0);
  assert.equal(msbByte(sig4016), 0x10, 'Four Score signature $4016 = $10 (MSB-first accumulation)');
  assert.equal(msbByte(sig4017), 0x20, 'Four Score signature $4017 = $20 (MSB-first accumulation)');
  assert.equal(sys.bus.read8(0x4016) & 0x40, 0x40, 'open-bus bit 6 still set');
});

test('Round 10 Four Score: re-strobe restarts the 24-bit report and peekController is side-effect free', () => {
  const { sys } = makeSystem();
  sys.setInputDevice('fourScore');
  const p1 = CONTROLLER_BUTTONS.A | CONTROLLER_BUTTONS.B;
  const p2 = CONTROLLER_BUTTONS.START;
  const p3 = CONTROLLER_BUTTONS.LEFT;
  sys.setController(0, p1);
  sys.setController(1, p2);
  sys.setController(2, p3);
  sys.setController(3, 0);
  sys.writeStrobe(1);
  sys.writeStrobe(0);
  readBits(sys, 0x4016, 11); // inside controller 3's report
  readBits(sys, 0x4017, 24); // signature finished -> idle ones
  // Peek must not advance either port.
  const peek16 = sys.peekController(0);
  const peek17 = sys.peekController(1);
  assert.equal(peek17 & 1, 1, 'port 2 is at idle 1s');
  assert.equal(sys.peekController(1) & 1, 1, 'peek did not advance port 2');
  assert.equal(sys.bus.read8(0x4017) & 1, 1);
  assert.equal(sys.bus.read8(0x4017) & 1, 1);
  // Re-strobe resets the report lengths and controller states.
  sys.writeStrobe(1);
  sys.writeStrobe(0);
  assert.equal(sys.peekController(0) & 1, p1 & 1);
  assert.equal(sys.peekController(0) & 0x40, 0x40);
  assert.equal(sys.bus.read8(0x4016) & 1, p1 & 1);
  assert.equal(sys.peekController(0) & 1, (p1 >> 1) & 1);
  assert.equal(sys.bus.read8(0x4016) & 1, (p1 >> 1) & 1);
  sys.writeStrobe(1);
  sys.writeStrobe(0);
  const all16 = readBits(sys, 0x4016, 16 + 8 + 1);
  assert.deepEqual(all16.slice(0, 8), bitsOfByte(p1));
  assert.deepEqual(all16.slice(8, 16), bitsOfByte(p3));
  assert.equal(peek16 & 1, 0, 'sanity: earlier peek was inside P3 report');

  // Turning Four Score off makes both ports standard again and port 2/3 invalid.
  sys.setFourScore(false);
  assert.equal(sys.getInputDevice(0), 'standard');
  assert.equal(sys.getInputDevice(1), 'standard');
  assert.throws(() => sys.setController(2, 0), RangeError);
  // Switching one port away from Four Score disables the shared adapter.
  sys.setFourScore(true);
  sys.setInputDevice(1, 'none');
  assert.equal(sys.getInputDevice(0), 'standard');
  assert.equal(sys.getInputDevice(1), 'none');
});

test('Round 10 FourScoreAdapter direct stream mapping', () => {
  const controllers = [0x01, 0x02, 0x04, 0x08];
  const adapter = new FourScoreAdapter(controllers);
  adapter.strobe();
  const port0 = Array.from({ length: 26 }, () => adapter.read(0));
  adapter.strobe();
  const port1 = Array.from({ length: 26 }, () => adapter.read(1));
  assert.deepEqual(port0.slice(0, 8), [1, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(port0.slice(8, 16), [0, 0, 1, 0, 0, 0, 0, 0]);
  assert.deepEqual(port0.slice(16, 24), [0, 0, 0, 1, 0, 0, 0, 0]);
  assert.deepEqual(port0.slice(24), [1, 1]);
  assert.deepEqual(port1.slice(0, 8), [0, 1, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(port1.slice(8, 16), [0, 0, 0, 1, 0, 0, 0, 0]);
  assert.deepEqual(port1.slice(16, 24), [0, 0, 1, 0, 0, 0, 0, 0]);
  assert.deepEqual(port1.slice(24), [1, 1]);
});

// --- Zapper / Lightgun ------------------------------------------------------

test('Round 10 Zapper: bit 4 trigger (1 = half-pulled), bit 3 light (0 = detected), open-bus bit 6', () => {
  const { sys } = makeSystem();
  const ppu = sys.ppu;
  const x = 100;
  const y = 80;
  ppu.mask = 0x08;
  ppu.scanline = y;
  ppu.dot = x + 1;
  setPixel(ppu, x, y, 255, 255, 255);
  sys.setZapper(x, y);
  assert.equal(sys.getInputDevice(1), 'zapper');
  assert.equal(sys.getInputDevice(0), 'standard');

  // White pixel, beam at target dot, trigger released: light detected (bit3=0), trigger 0.
  let value = sys.bus.read8(0x4017);
  assert.equal(value & ZAPPER_LIGHT_BIT, 0, 'light detected');
  assert.equal(value & ZAPPER_TRIGGER_BIT, 0, 'trigger released');
  assert.equal(value & 0x40, 0x40, 'open-bus bit 6');
  assert.equal(value & 0x07, 0, 'bits 2-0 unused');
  // Port 1 ($4016) standard controller is unaffected by the Zapper on port 2.
  assert.equal(sys.getInputDevice(0), 'standard');

  // Half-pulled trigger is bit 4 = 1 independently of the light sensor.
  sys.setZapperTrigger(true);
  assert.equal(sys.bus.read8(0x4017) & (ZAPPER_TRIGGER_BIT | ZAPPER_LIGHT_BIT), ZAPPER_TRIGGER_BIT);
  ppu.scanline = y + 1; // Round 11: analog afterglow holds light across following lines
  assert.equal(sys.bus.read8(0x4017) & (ZAPPER_TRIGGER_BIT | ZAPPER_LIGHT_BIT), ZAPPER_TRIGGER_BIT);
  ppu.scanline = y;
  sys.setZapperTrigger(false);
  sys.input.zappers[1].resetAfterglow(); // isolate the dark-pixel check from the capacitor charge
  setPixel(ppu, x, y, 0, 0, 0);
  value = sys.bus.read8(0x4017);
  assert.equal(value & ZAPPER_LIGHT_BIT, ZAPPER_LIGHT_BIT, 'dark pixel -> light sense 1');
  assert.equal(value & ZAPPER_TRIGGER_BIT, 0);
  // Trigger via options works too.
  sys.setZapper(x, y, { trigger: true });
  assert.equal(sys.bus.read8(0x4017) & ZAPPER_TRIGGER_BIT, ZAPPER_TRIGGER_BIT);
  // peekController returns the same value and has no side effects.
  const before = sys.bus.read8(0x4017);
  ppu.scanline = y;
  setPixel(ppu, x, y, 255, 255, 255);
  assert.equal(sys.peekController(1), sys.bus.read8(0x4017));
  assert.equal(before & 0x40, 0x40);
});

test('Round 10 Zapper timing window: only target scanline, horizontal dot window, bright pixel, rendering on', () => {
  const { sys } = makeSystem();
  const ppu = sys.ppu;
  const x = 120;
  const y = 100;
  sys.setZapper(x, y, { windowDots: ZAPPER_WINDOW_DOTS });
  ppu.mask = 0x08;
  ppu.scanline = y;
  setPixel(ppu, x, y, 255, 255, 255);

  const lightAt = (scanline, dot, mask = 0x08) => {
    ppu.mask = mask;
    ppu.scanline = scanline;
    ppu.dot = dot;
    return isZapperLightDetected(sys.input.zappers[1], ppu);
  };

  // Beam position is dot - 1; window is ±8 dots around x.
  assert.equal(lightAt(y, x + 1), true, 'beam exactly on target');
  assert.equal(lightAt(y, x + 1 - ZAPPER_WINDOW_DOTS), true, 'left window edge');
  assert.equal(lightAt(y, x + 1 + ZAPPER_WINDOW_DOTS), true, 'right window edge');
  assert.equal(lightAt(y, x + 1 - ZAPPER_WINDOW_DOTS - 1), false, 'outside left window');
  assert.equal(lightAt(y, x + 1 + ZAPPER_WINDOW_DOTS + 1), false, 'outside right window');
  assert.equal(lightAt(y - 1, x + 1), false, 'previous scanline');
  assert.equal(lightAt(y + 1, x + 1), false, 'next scanline');
  assert.equal(lightAt(y, 0), false, 'dot 0 is not visible');
  assert.equal(lightAt(y, 257), false, 'dot 257 is not visible');
  assert.equal(lightAt(y, x + 1, 0x00), false, 'rendering disabled');
  assert.equal(lightAt(y, x + 1, 0x10), true, 'sprite rendering alone enables the beam');
  assert.equal(lightAt(240, x + 1), false, 'vblank scanline');

  // Custom radius widens the vertical window if requested.
  sys.setZapper(x, y, { radius: 2 });
  assert.equal(lightAt(y + 2, x + 1), true);
  assert.equal(lightAt(y + 3, x + 1), false);
  sys.setZapper(x, y, { radius: 0 });

  // Brightness threshold: gray below threshold is dark, at/above is bright.
  setPixel(ppu, x, y, ZAPPER_LIGHT_THRESHOLD - 1, ZAPPER_LIGHT_THRESHOLD - 1, ZAPPER_LIGHT_THRESHOLD - 1);
  assert.equal(lightAt(y, x + 1), false, 'below brightness threshold');
  setPixel(ppu, x, y, ZAPPER_LIGHT_THRESHOLD, 0, 0);
  assert.equal(lightAt(y, x + 1), true, 'any RGB channel at threshold counts');
  assert.equal(pixelBrightness(ppu.framebuffer, x, y), ZAPPER_LIGHT_THRESHOLD);
  assert.equal(pixelBrightness(ppu.framebuffer, -1, 0), 0);
  assert.equal(pixelBrightness(ppu.framebuffer, 256, 0), 0);

  // Coordinates outside the screen never detect light.
  sys.setZapper(-1, y, { radius: 0 });
  assert.equal(lightAt(y, 1), false);
  sys.setZapper(x, 240);
  assert.equal(lightAt(240, x + 1), false);

  // Zapper can also be selected on port 0 ($4016) and 'lightgun' is an alias.
  setPixel(ppu, x, y, 255, 255, 255);
  sys.setLightgun(x, y, { port: 0, trigger: false });
  assert.equal(sys.getInputDevice(0), 'zapper');
  ppu.scanline = y;
  ppu.dot = x + 1;
  ppu.mask = 0x08;
  assert.equal(sys.bus.read8(0x4016) & ZAPPER_LIGHT_BIT, 0);
  // Clear trigger in a disabled state still reports no light.
  ppu.mask = 0;
  assert.equal(sys.bus.read8(0x4016) & ZAPPER_LIGHT_BIT, ZAPPER_LIGHT_BIT);
});

test('Round 10 Zapper direct helpers: Zapper class, threshold and save state', () => {
  const zapper = new Zapper({ x: 10, y: 20, trigger: true });
  const ppu = makeFakePpu({ scanline: 20, dot: 11, bright: true });
  setPixel(ppu, 10, 20, 255, 255, 255);
  assert.equal(zapper.read(ppu) & ZAPPER_TRIGGER_BIT, ZAPPER_TRIGGER_BIT);
  assert.equal(zapper.read(ppu) & ZAPPER_LIGHT_BIT, 0);
  const snapshot = zapper.saveState();
  const restored = new Zapper();
  restored.loadState(snapshot);
  assert.deepEqual(restored.saveState(), snapshot);
  assert.equal(restored.trigger, true);
  restored.set(10, 20, { trigger: false, enabled: false });
  assert.equal(restored.enabled, false);
  assert.equal(isZapperLightDetected(restored, ppu), false);
  assert.equal(restored.read(ppu) & ZAPPER_LIGHT_BIT, ZAPPER_LIGHT_BIT);
});

// --- Selection API and save states -----------------------------------------

test('Round 10 input devices: constructor options, setInputDevices and getInputState', () => {
  const { cartridge } = makeSystem();
  const sys = createNesSystem(cartridge, {
    inputDevices: { port0: 'standard', port1: 'zapper' },
    zapper: { x: 55, y: 66, trigger: true, windowDots: 4 },
  });
  assert.equal(sys.getInputDevice(0), 'standard');
  assert.equal(sys.getInputDevice(1), 'zapper');
  assert.deepEqual(sys.getInputState().zappers[1], {
    x: 55,
    y: 66,
    trigger: true,
    enabled: true,
    windowDots: 4,
    radius: 0,
    lightThreshold: ZAPPER_LIGHT_THRESHOLD,
    persistence: ZAPPER_PERSISTENCE_LINES,
    voltage: 0,
    lastPpuTime: null,
  });
  sys.setInputDevices({ port0: 'standard', port1: 'none' });
  assert.equal(sys.getInputDevice(1), 'none');
  sys.setInputDevices(['fourScore', 'fourScore']);
  assert.equal(sys.input.isFourScore(), true);
  sys.setInputDevices({ port0: 'zapper', port1: 'standard' });
  assert.equal(sys.getInputDevice(0), 'zapper');
  assert.equal(sys.getInputDevice(1), 'standard');
  assert.throws(() => sys.setInputDevices({ port0: 'bogus' }), RangeError);
  assert.throws(() => sys.setInputDevices(42), TypeError);
});

test('Round 10 input: save states keep devices, four-score positions, zapper and legacy fields', () => {
  const { sys, cartridge } = makeSystem();
  sys.setController(0, CONTROLLER_BUTTONS.A | CONTROLLER_BUTTONS.LEFT);
  sys.setZapper(40, 50, { trigger: true });
  sys.writeStrobe(1);
  sys.writeStrobe(0);
  const bit0 = sys.bus.read8(0x4016) & 1; // advance standard shift by one
  const ppu = sys.ppu;
  ppu.mask = 0x08;
  ppu.scanline = 50;
  ppu.dot = 41;
  setPixel(ppu, 40, 50, 255, 255, 255);
  const zapperRead = sys.bus.read8(0x4017) & 0x58;
  const snapshot = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(snapshot.inputState, 'input state is part of the NES snapshot');

  const fresh = new Nes(cartridge);
  fresh.deserializeState(snapshot);
  assert.equal(fresh.getInputDevice(0), 'standard');
  assert.equal(fresh.getInputDevice(1), 'zapper');
  assert.deepEqual([...fresh.controllers], [...sys.controllers]);
  assert.deepEqual([...fresh.shiftRegs], [...sys.shiftRegs]);
  assert.equal(fresh.strobe, sys.strobe);
  assert.deepEqual(fresh.getInputState().zappers[1], sys.getInputState().zappers[1]);
  assert.equal(JSON.stringify(fresh.serializeState()), JSON.stringify(sys.serializeState()));
  assert.equal(fresh.bus.read8(0x4016) & 1, (CONTROLLER_BUTTONS.A | CONTROLLER_BUTTONS.LEFT) >> 1 & 1, 'shift continues at the saved position');
  assert.equal(fresh.bus.read8(0x4017) & 0x58, zapperRead);
  assert.equal(bit0, 1);

  // Four Score positions are saved per port and restored.
  const fs = makeSystem().sys;
  fs.setFourScore(true);
  const masks = [0x01, 0x02, 0x04, 0x08];
  for (let i = 0; i < 4; i++) fs.setController(i, masks[i]);
  fs.writeStrobe(1);
  fs.writeStrobe(0);
  fs.bus.read8(0x4016); // P1 bit 0
  fs.bus.read8(0x4016); // P1 bit 1
  fs.bus.read8(0x4016); // P1 bit 2 -> next is P1 bit3? masks[0]=1 -> positions
  fs.bus.read8(0x4017); // P2 bit 0
  const fsState = JSON.parse(JSON.stringify(fs.serializeState()));
  const fsFresh = new Nes(fs.cartridge);
  fsFresh.deserializeState(fsState);
  assert.equal(fsFresh.getInputDevice(0), 'fourScore');
  assert.equal(fsFresh.getInputDevice(1), 'fourScore');
  assert.deepEqual(fsFresh.getInputState().fourScorePositions, fs.getInputState().fourScorePositions);
  assert.equal(fsFresh.bus.read8(0x4016) & 1, fs.bus.read8(0x4016) & 1);
  assert.equal(fsFresh.bus.read8(0x4017) & 1, 1, 'P2 next bit after bit0 of $02 is bit1=1');
  // Ensure original and restored agree on a longer continuation.
  for (let i = 0; i < 10; i++) {
    assert.equal(fsFresh.bus.read8(0x4016) & 1, fs.bus.read8(0x4016) & 1);
  }

  // Legacy snapshot without inputState restores controllers/shift/strobe.
  const legacy = JSON.parse(JSON.stringify(sys.serializeState()));
  delete legacy.inputState;
  legacy.controllers = [0x81, 0x42];
  legacy.strobe = 0;
  legacy.shiftRegs = [0x05, 0xaa];
  const legacySys = new Nes(cartridge);
  legacySys.setZapper(1, 1); // ensure load falls back to standard devices
  legacySys.deserializeState(legacy);
  assert.equal(legacySys.getInputDevice(0), 'standard');
  assert.equal(legacySys.getInputDevice(1), 'standard');
  assert.deepEqual([...legacySys.shiftRegs], [0x05, 0xaa]);
  assert.equal(legacySys.bus.read8(0x4016) & 1, 1);
});
