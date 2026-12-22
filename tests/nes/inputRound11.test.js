import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInes } from '../../systems/nes/InesParser.js';
import { NesCartridge } from '../../systems/nes/NesCartridge.js';
import { Nes } from '../../systems/nes/index.js';
import {
  InputManager,
  ZAPPER_LIGHT_BIT,
  ZAPPER_LIGHT_THRESHOLD,
  ZAPPER_PERSISTENCE_LINES,
  ZAPPER_TRIGGER_BIT,
  ZAPPER_VOLTAGE_THRESHOLD,
  Zapper,
  isZapperLightDetected,
  zapperChargeForBrightness,
} from '../../systems/nes/Input.js';
import { makeInesRom } from '../helpers/fixtures.js';

function makeFakePpu({ width = 256, height = 240, mask = 0x08 } = {}) {
  const framebuffer = new Uint8Array(width * height * 4);
  for (let i = 3; i < framebuffer.length; i += 4) framebuffer[i] = 255;
  return {
    scanline: 0,
    dot: 0,
    mask,
    framebuffer,
    timing: { dotsPerScanline: 341, scanlinesPerFrame: 262 },
    renderingEnabled() {
      return (this.mask & 0x18) !== 0;
    },
  };
}

function setPixel(ppu, x, y, r, g = r, b = r) {
  const offset = ((y * 256) + x) * 4;
  ppu.framebuffer[offset] = r;
  ppu.framebuffer[offset + 1] = g;
  ppu.framebuffer[offset + 2] = b;
  ppu.framebuffer[offset + 3] = 255;
}

/** Sweep a fake PPU line at the target X and return light state. */
function stepToLine(zapper, ppu, line, x, observe = true) {
  ppu.scanline = line;
  ppu.dot = Math.trunc(x) + 1;
  if (observe) zapper.observe(ppu);
  return isZapperLightDetected(zapper, ppu);
}

/** Measure how many following scanlines keep the light bit active. */
function afterglowLines(zapper, ppu, x, y) {
  let count = 0;
  for (let line = y + 1; line < y + 80; line++) {
    const light = stepToLine(zapper, ppu, line, x);
    if (!light) break;
    count++;
  }
  return count;
}

/** Expose exactly one white target scanline and return the charged Zapper. */
function exposeOneLine(brightness = 255, options = {}) {
  const ppu = makeFakePpu();
  const x = 100;
  const y = 40;
  setPixel(ppu, x, y, brightness);
  const zapper = new Zapper({ x, y, ...options });
  // First observation before the beam reaches the target window.
  ppu.scanline = y;
  ppu.dot = 1;
  zapper.observe(ppu);
  // One white target line sweep ends at the beam's center dot.
  ppu.dot = x + 1;
  zapper.observe(ppu);
  return { zapper, ppu, x, y };
}

test('Round 11 Zapper: one white line charges the capacitor and holds the light bit across ~26 lines', () => {
  const { zapper, ppu, x, y } = exposeOneLine(255);
  assert.ok(zapper.voltage > 0.99, `white line charges capacitor (${zapper.voltage})`);
  assert.equal(isZapperLightDetected(zapper, ppu), true, 'direct hit is detected');
  assert.equal(zapper.read(ppu) & ZAPPER_LIGHT_BIT, 0, '$4017 light bit active (0 = detected)');

  const duration = afterglowLines(zapper, ppu, x, y);
  assert.equal(duration, ZAPPER_PERSISTENCE_LINES, 'white afterglow lasts 26 following scanlines');
  assert.ok(duration >= 24 && duration <= 27, `white persistence in 24..27 lines (${duration})`);
  assert.equal(zapper.voltage < ZAPPER_VOLTAGE_THRESHOLD, true, 'capacitor has drained below threshold');
  assert.equal(isZapperLightDetected(zapper, ppu), false, 'light off after draining');

  // A continuously white screen refreshes the charge every line; after the
  // screen turns black, the full ~26-line afterglow starts from 1.0.
  const continuous = new Zapper({ x: 70, y: 30, trigger: true });
  const ppu2 = makeFakePpu();
  for (let line = 0; line <= 30; line++) {
    ppu2.scanline = line;
    ppu2.dot = 1;
    continuous.observe(ppu2);
    if (line === 30) {
      setPixel(ppu2, 70, 30, 255);
      ppu2.dot = 71;
      continuous.observe(ppu2);
    }
  }
  assert.ok(continuous.voltage > 0.99);
  const continuousDuration = afterglowLines(continuous, ppu2, 70, 30);
  assert.ok(continuousDuration >= 24 && continuousDuration <= 27, `continuous white then dark (${continuousDuration})`);

  // If the first port read happens late on the white target line (after the
  // beam passed the target pixel), the capacitor charges retroactively.
  const latePpu = makeFakePpu();
  setPixel(latePpu, 60, 25, 255);
  const late = new Zapper({ x: 60, y: 25 });
  latePpu.scanline = 25;
  latePpu.dot = 120; // beam already crossed x=60 at dot 61
  late.observe(latePpu);
  assert.ok(late.voltage > 0.9, `late first read still sees the line charge (${late.voltage})`);
  assert.equal(isZapperLightDetected(late, latePpu), true);
  assert.equal(afterglowLines(late, latePpu, 60, 25) >= 24, true);
});

test('Round 11 Zapper: gray levels produce shorter afterglow and brightness threshold is respected', () => {
  const white = exposeOneLine(255);
  const lightGray = exposeOneLine(173);
  const darkGray = exposeOneLine(102);
  const darkGray85 = exposeOneLine(85);
  const whiteLines = afterglowLines(white.zapper, white.ppu, white.x, white.y);
  const lightLines = afterglowLines(lightGray.zapper, lightGray.ppu, lightGray.x, lightGray.y);
  const darkLines = afterglowLines(darkGray.zapper, darkGray.ppu, darkGray.x, darkGray.y);
  const edgeLines = afterglowLines(darkGray85.zapper, darkGray85.ppu, darkGray85.x, darkGray85.y);
  assert.ok(whiteLines >= 24 && whiteLines <= 27, `white ${whiteLines} lines`);
  assert.ok(lightLines >= 21 && lightLines <= 25, `light gray ${lightLines} lines`);
  assert.ok(darkLines >= 18 && darkLines <= 22, `dark gray ${darkLines} lines`);
  assert.ok(darkLines < lightLines && lightLines < whiteLines, 'gray levels step down');
  assert.ok(edgeLines >= 18 && edgeLines <= 21, `threshold gray ${edgeLines} lines`);
  assert.ok(edgeLines <= darkLines);

  // Below the configured brightness threshold no charge is accumulated.
  const below = exposeOneLine(ZAPPER_LIGHT_THRESHOLD - 1);
  assert.equal(below.zapper.voltage, 0);
  assert.equal(isZapperLightDetected(below.zapper, below.ppu), false);
  assert.equal(afterglowLines(below.zapper, below.ppu, below.x, below.y), 0);

  assert.equal(zapperChargeForBrightness(255), 1);
  assert.ok(zapperChargeForBrightness(173) > zapperChargeForBrightness(102));
  assert.equal(zapperChargeForBrightness(ZAPPER_LIGHT_THRESHOLD - 1), 0);
  assert.equal(zapperChargeForBrightness(0), 0);
});

test('Round 11 Zapper: capacitor voltage decays exponentially, persistence options and 0 = direct window only', () => {
  const { zapper, ppu, x, y } = exposeOneLine(255);
  const samples = [];
  for (let line = y + 1; line <= y + 30; line++) {
    stepToLine(zapper, ppu, line, x);
    samples.push(zapper.voltage);
  }
  for (let i = 1; i < samples.length; i++) {
    assert.ok(samples[i] < samples[i - 1], 'voltage decreases monotonically while dark');
  }
  assert.ok(samples[4] > ZAPPER_VOLTAGE_THRESHOLD, 'still active after 5 lines');
  assert.ok(samples[29] < ZAPPER_VOLTAGE_THRESHOLD, 'drained after 30 lines');
  for (let line = y + 31; line <= y + 60; line++) stepToLine(zapper, ppu, line, x);
  assert.ok(zapper.voltage < 0.01, 'near zero after ~60 lines');

  // Persistence aliases shorten the afterglow and are exposed as properties.
  const shortWhite = exposeOneLine(255, { whiteLines: 10 });
  assert.equal(shortWhite.zapper.persistence, 10);
  const shortLines = afterglowLines(shortWhite.zapper, shortWhite.ppu, shortWhite.x, shortWhite.y);
  assert.ok(shortLines >= 9 && shortLines <= 11, `10-line persistence (${shortLines})`);
  const alias = new Zapper({ decayLines: 12 });
  assert.equal(alias.persistence, 12);
  alias.set(0, 0, { persistence: 15 });
  assert.equal(alias.persistence, 15);
  alias.set(0, 0, { afterglow: 8 });
  assert.equal(alias.persistence, 8);
  alias.set(0, 0, { afterglow: false });
  assert.equal(alias.persistence, 0);

  // persistence 0 disables analog afterglow but keeps direct beam detection.
  const direct = exposeOneLine(255, { persistence: 0 });
  assert.equal(direct.zapper.persistence, 0);
  assert.equal(direct.zapper.voltage, 0);
  assert.equal(direct.zapper.read(direct.ppu) & ZAPPER_LIGHT_BIT, 0, 'direct white beam still detects light');
  const offLine = stepToLine(direct.zapper, direct.ppu, direct.y + 1, direct.x);
  assert.equal(offLine, false, 'no afterglow with persistence 0');
});

test('Round 11 Zapper: no charging while rendering is off, outside the screen, or during vblank', () => {
  const ppu = makeFakePpu();
  const zapper = new Zapper({ x: 80, y: 60 });
  setPixel(ppu, 80, 60, 255);
  // Rendering disabled: no direct hit and no charge even at the target dot.
  ppu.mask = 0;
  ppu.scanline = 60;
  ppu.dot = 81;
  assert.equal(zapper.read(ppu) & ZAPPER_LIGHT_BIT, ZAPPER_LIGHT_BIT);
  assert.equal(zapper.voltage, 0);

  // Vblank scanline 240: target line is visible 60, so no exposure.
  ppu.mask = 0x08;
  ppu.scanline = 240;
  ppu.dot = 81;
  zapper.observe(ppu);
  assert.equal(zapper.voltage, 0);
  assert.equal(isZapperLightDetected(zapper, ppu), false);

  // Out-of-bounds coordinates never charge.
  const outside = new Zapper({ x: -1, y: 60 });
  ppu.scanline = 60;
  ppu.dot = 1;
  outside.read(ppu);
  assert.equal(outside.voltage, 0);
  assert.equal(isZapperLightDetected(outside, ppu), false);

  // Rendering off also gates visible afterglow without erasing the charge.
  const charged = exposeOneLine(255);
  const stored = charged.zapper.voltage;
  charged.ppu.mask = 0;
  assert.equal(isZapperLightDetected(charged.zapper, charged.ppu), false, 'no light while rendering off');
  charged.ppu.scanline = charged.y + 1;
  charged.ppu.dot = charged.x + 1;
  charged.zapper.observe(charged.ppu);
  assert.ok(charged.zapper.voltage < stored && charged.zapper.voltage > 0, 'capacitor drains while rendering off');
  charged.ppu.mask = 0x08;
  assert.equal(isZapperLightDetected(charged.zapper, charged.ppu), true, 'afterglow returns when rendering resumes');
});

test('Round 11 Zapper: trigger is independent, peek is side-effect free and resetAfterglow clears the capacitor', () => {
  const { zapper, ppu, x, y } = exposeOneLine(255);
  zapper.trigger = true;
  assert.equal(zapper.read(ppu) & (ZAPPER_TRIGGER_BIT | ZAPPER_LIGHT_BIT), ZAPPER_TRIGGER_BIT);
  zapper.trigger = false;
  assert.equal(zapper.read(ppu) & (ZAPPER_TRIGGER_BIT | ZAPPER_LIGHT_BIT), 0);
  // Trigger released + afterglow still reports light detected on the next line.
  zapper.observe(ppu);
  ppu.scanline = y + 1;
  ppu.dot = x + 1;
  zapper.trigger = true;
  assert.equal(isZapperLightDetected(zapper, ppu), true);
  assert.equal(zapper.read(ppu) & (ZAPPER_TRIGGER_BIT | ZAPPER_LIGHT_BIT), ZAPPER_TRIGGER_BIT);
  zapper.trigger = false;

  // peek() returns the same value as read() but must not decay or change state.
  const voltageBefore = zapper.voltage;
  const timeBefore = zapper.lastPpuTime;
  const peeked = zapper.peek(ppu);
  assert.equal(zapper.voltage, voltageBefore);
  assert.equal(zapper.lastPpuTime, timeBefore);
  assert.equal(peeked, zapper.read(ppu));

  zapper.resetAfterglow();
  assert.equal(zapper.voltage, 0);
  assert.equal(zapper.lastPpuTime, null);
  assert.equal(zapper.read(ppu) & ZAPPER_LIGHT_BIT, ZAPPER_LIGHT_BIT, 'reset clears light');

  // Disabled Zapper does not expose light even with charge; capacitor decays.
  const disabled = exposeOneLine(255);
  disabled.zapper.enabled = false;
  assert.equal(isZapperLightDetected(disabled.zapper, disabled.ppu), false);
  assert.equal(disabled.zapper.read(disabled.ppu) & ZAPPER_LIGHT_BIT, ZAPPER_LIGHT_BIT);
});

test('Round 11 Zapper: save state stores voltage and PPU timestamp and resumes afterglow exactly', () => {
  const manager = new InputManager();
  manager.setZapper(100, 40, { trigger: true });
  const ppu = makeFakePpu();
  setPixel(ppu, 100, 40, 255);
  ppu.scanline = 40;
  ppu.dot = 1;
  manager.readPort(1, ppu);
  ppu.dot = 101;
  manager.readPort(1, ppu);
  assert.ok(manager.zappers[1].voltage > 0.99);
  const state = JSON.parse(JSON.stringify(manager.getState()));
  assert.equal(state.zappers[1].persistence, ZAPPER_PERSISTENCE_LINES);
  assert.ok(state.zappers[1].voltage > 0.99);
  assert.equal(state.zappers[1].lastPpuTime, ppu.scanline * 341 + 101);

  const restored = new InputManager();
  restored.loadState(state);
  assert.deepEqual(restored.getState(), state, 'save/load roundtrip keeps sensor state');
  assert.equal(restored.zappers[1].trigger, true);
  assert.equal(restored.zappers[1].persistence, ZAPPER_PERSISTENCE_LINES);

  // Continue both from the saved timestamp through the afterglow lines.
  for (let line = 41; line < 70; line++) {
    ppu.scanline = line;
    ppu.dot = 101;
    const original = manager.readPort(1, ppu) & 0x58;
    const copy = restored.readPort(1, ppu) & 0x58;
    assert.equal(copy, original, `port bits equal at line ${line}`);
  }
  assert.equal(isZapperLightDetected(restored.zappers[1], ppu), false, 'restored afterglow drains too');

  // Legacy Round-10 zapper snapshots without analog fields load with defaults.
  const legacy = JSON.parse(JSON.stringify(state));
  delete legacy.zappers[1].persistence;
  delete legacy.zappers[1].voltage;
  delete legacy.zappers[1].lastPpuTime;
  const legacyManager = new InputManager();
  legacyManager.loadState(legacy);
  const legacyZapper = legacyManager.zappers[1];
  assert.equal(legacyZapper.persistence, ZAPPER_PERSISTENCE_LINES);
  assert.equal(legacyZapper.voltage, 0);
  assert.equal(legacyZapper.lastPpuTime, null);
  assert.deepEqual(legacyManager.getState().zappers[1], {
    x: 100,
    y: 40,
    trigger: true,
    enabled: true,
    windowDots: 8,
    radius: 0,
    lightThreshold: ZAPPER_LIGHT_THRESHOLD,
    persistence: ZAPPER_PERSISTENCE_LINES,
    voltage: 0,
    lastPpuTime: null,
  });
});

test('Round 11 Zapper: full NES state save/load keeps NES $4017 afterglow and reset clears it', () => {
  const rom = makeInesRom({ mapper: 0, prg: new Uint8Array(32768), chr: new Uint8Array(8192) });
  const cartridge = new NesCartridge(parseInes(rom));
  const sys = new Nes(cartridge);
  const x = 55;
  const y = 40;
  sys.setZapper(x, y, { trigger: false });
  // Drive the port through the same InputManager API as the CPU bus with a
  // deterministic sensor PPU; this keeps the analog test independent of the
  // concurrently developed PPU rendering-toggle pipeline.
  const ppu = makeFakePpu();
  ppu.scanline = y;
  ppu.dot = 1;
  setPixel(ppu, x, y, 255);
  sys.input.readPort(1, ppu); // initialise timestamp before the target window
  ppu.dot = x + 1;
  let value = sys.input.readPort(1, ppu);
  assert.equal(value & ZAPPER_LIGHT_BIT, 0, 'white target line detects light');
  const snapshot = JSON.parse(JSON.stringify(sys.serializeState()));
  assert.ok(snapshot.inputState.zappers[1].voltage > 0.99);
  assert.equal(Number.isFinite(snapshot.inputState.zappers[1].lastPpuTime), true);

  const fresh = new Nes(cartridge);
  fresh.deserializeState(snapshot);
  ppu.scanline = y + 2;
  ppu.dot = x + 1;
  value = sys.input.readPort(1, ppu);
  const freshValue = fresh.input.readPort(1, ppu);
  assert.equal(value & (ZAPPER_LIGHT_BIT | ZAPPER_TRIGGER_BIT), 0, 'afterglow still active after restore');
  assert.equal(freshValue & (ZAPPER_LIGHT_BIT | ZAPPER_TRIGGER_BIT), 0);
  assert.equal(fresh.input.readPort(1, ppu), sys.input.readPort(1, ppu));

  // Side-effect-free peek must not advance voltage/timestamp.
  const beforeVoltage = sys.input.zappers[1].voltage;
  const beforeTime = sys.input.zappers[1].lastPpuTime;
  sys.input.peekPort(1, ppu);
  assert.equal(sys.input.zappers[1].voltage, beforeVoltage);
  assert.equal(sys.input.zappers[1].lastPpuTime, beforeTime);

  // Reset clears the capacitor state.
  sys.reset();
  assert.equal(sys.input.zappers[1].voltage, 0);
  assert.equal(sys.input.zappers[1].lastPpuTime, null);
});
