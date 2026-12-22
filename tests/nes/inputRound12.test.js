import test from 'node:test';
import assert from 'node:assert/strict';
import {
  InputManager,
  ZAPPER_PERSISTENCE_LINES,
  ZAPPER_VOLTAGE_THRESHOLD,
  isZapperLightDetected,
} from '../../systems/nes/Input.js';

function makeFakePpu({ width = 256, height = 240, mask = 0x1e } = {}) {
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

/** Sweep a white target line and charge the Zapper capacitor. */
function chargeOnLine(zapper, ppu, x, y) {
  setPixel(ppu, x, y, 255);
  ppu.scanline = y;
  ppu.dot = 1;
  zapper.observe(ppu);
  ppu.dot = x + 1;
  zapper.observe(ppu);
  return zapper;
}

test('Round 12 Zapper: analog afterglow configuration persists across reset and save-state restore', () => {
  const input = new InputManager({ inputDevices: ['standard', 'zapper'] });
  assert.deepEqual(input.devices, ['standard', 'zapper']);

  input.setZapper({ x: 100, y: 40, persistence: 26, trigger: true });
  const zapper = input.zappers[1];
  assert.equal(zapper.x, 100);
  assert.equal(zapper.y, 40);
  assert.equal(zapper.trigger, true);
  assert.equal(zapper.persistence, ZAPPER_PERSISTENCE_LINES);
  assert.equal(zapper.afterglow, 26);
  assert.ok(Math.abs(zapper.decayTauLines - 26 / Math.log(10)) < 1e-9);

  const ppu = makeFakePpu();
  chargeOnLine(zapper, ppu, 100, 40);
  assert.ok(zapper.voltage > 0.99);
  assert.equal(isZapperLightDetected(zapper, ppu), true);

  // Reset drops the capacitor charge but keeps device, pose and analog model.
  input.reset();
  assert.deepEqual(input.devices, ['standard', 'zapper']);
  assert.equal(zapper.x, 100);
  assert.equal(zapper.y, 40);
  assert.equal(zapper.trigger, true);
  assert.equal(zapper.persistence, 26);
  assert.equal(zapper.voltage, 0);
  assert.equal(zapper.lastPpuTime, null);
  ppu.scanline = 41;
  ppu.dot = 101;
  assert.equal(isZapperLightDetected(zapper, ppu), false);

  // Reconfigure the analog persistence through the object overload.
  input.setZapper({ x: 100, y: 40, afterglow: 12, trigger: true });
  assert.equal(zapper.afterglow, 12);
  assert.ok(Math.abs(zapper.decayTauLines - 12 / Math.log(10)) < 1e-9);
  chargeOnLine(zapper, ppu, 100, 40);
  const chargedVoltage = zapper.voltage;
  const chargedTime = zapper.lastPpuTime;
  assert.ok(chargedVoltage > 0.99);

  const saved = JSON.parse(JSON.stringify(input.getState()));
  assert.equal(saved.devices[1], 'zapper');
  assert.equal(saved.zappers[1].persistence, 12);
  assert.equal(saved.zappers[1].trigger, true);
  assert.equal(saved.zappers[1].voltage, chargedVoltage);
  assert.equal(saved.zappers[1].lastPpuTime, chargedTime);

  const restored = new InputManager();
  restored.loadState(saved);
  assert.deepEqual(restored.devices, ['standard', 'zapper']);
  assert.equal(restored.zappers[1].afterglow, 12);
  assert.equal(restored.zappers[1].voltage, chargedVoltage);
  assert.equal(restored.zappers[1].lastPpuTime, chargedTime);
  assert.equal(isZapperLightDetected(restored.zappers[1], ppu), true);

  // Persistence 0 disables capacitor charging and clears existing charge;
  // only the direct beam window can still detect light.
  restored.setZapper({ x: 100, y: 40, persistence: 0 });
  assert.equal(restored.zappers[1].voltage, 0);
  assert.equal(restored.zappers[1].afterglow, 0);
  ppu.scanline = 41;
  ppu.dot = 101;
  assert.equal(isZapperLightDetected(restored.zappers[1], ppu), false);
  ppu.scanline = 40;
  ppu.dot = 101;
  assert.equal(isZapperLightDetected(restored.zappers[1], ppu), true, 'direct beam window still works');
  restored.setZapperTrigger(false);
  ppu.dot = 120;
  restored.zappers[1].observe(ppu);
  assert.equal(restored.zappers[1].voltage, 0, 'no charge when persistence is 0');
  assert.ok(ZAPPER_VOLTAGE_THRESHOLD > 0);
});
