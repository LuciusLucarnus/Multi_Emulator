/**
 * PolyCore frontend – application logic.
 * Loads a ROM through the shared RomLoader, runs the NES core at its native
 * frame rate and connects screen, input, audio, save-states and the debugger.
 */
import { RomLoader, toUint8Array } from '../core/Cartridge.js';
import { SaveStateSlots, deserializeState, serializeState } from '../core/SaveState.js';
import { Debugger } from '../debugger/index.js';
import { Nes, registerNesRomFormat } from '../systems/nes/index.js';
import { InputManager } from './input.js';
import { AudioOutput } from './audio.js';

const WIDTH = 256;
const HEIGHT = 240;
const SLOT_NAMES = ['slot1', 'slot2', 'slot3'];
const STORAGE_PREFIX = 'polycore:savestate:';
const SAMPLE_RATE = 44100;

const $ = (id) => document.getElementById(id);

const ui = {
  canvas: $('screen'),
  overlay: $('screen-overlay'),
  dropZone: $('drop-zone'),
  romInput: $('rom-input'),
  fileName: $('file-name'),
  romInfo: $('rom-info'),
  btnPause: $('btn-pause'),
  btnReset: $('btn-reset'),
  btnAudio: $('btn-audio'),
  btnSave: $('btn-save'),
  btnLoad: $('btn-load'),
  btnStep: $('btn-step'),
  slotSelect: $('slot-select'),
  slotInfo: $('slot-info'),
  status: $('status-message'),
  registers: $('debug-registers'),
  disasm: $('debug-disasm'),
  debugPpu: $('debug-ppu'),
  gamepadStatus: $('gamepad-status'),
  statFps: $('stat-fps'),
};

const context = ui.canvas.getContext('2d');
const imageData = new ImageData(new Uint8ClampedArray(WIDTH * HEIGHT * 4), WIDTH, HEIGHT);

const loader = new RomLoader();
registerNesRomFormat(loader);

const input = new InputManager(window);
const audio = new AudioOutput();
const slots = new SaveStateSlots(SLOT_NAMES);

/** @type {Nes|null} */
let system = null;
/** @type {Debugger|null} */
let debuggerInstance = null;
let romKey = '';
let paused = true;
let audioOn = false;
let accumulator = 0;
let lastTime = 0;
let lastDebugUpdate = 0;
let lastGamepadUpdate = 0;
let fpsFrames = 0;
let fpsSince = 0;

// --- Small helpers ---------------------------------------------------------
function hex(value, digits = 2) {
  return (value & 0xffff).toString(16).toUpperCase().padStart(digits, '0');
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function setStatus(message, kind = 'info') {
  ui.status.textContent = message;
  ui.status.classList.toggle('error', kind === 'error');
  ui.status.classList.toggle('warn', kind === 'warn');
}

function storageKey(slot) {
  return `${STORAGE_PREFIX}${slot}`;
}

function formatBytes(count) {
  return `${(count / 1024).toFixed(1)} KB`;
}

// --- Rendering -------------------------------------------------------------
function drawPlaceholder() {
  context.fillStyle = '#05070b';
  context.fillRect(0, 0, WIDTH, HEIGHT);
  context.fillStyle = '#16263a';
  context.font = 'bold 18px monospace';
  context.textAlign = 'center';
  context.fillText('PolyCore', WIDTH / 2, HEIGHT / 2 - 6);
  context.fillStyle = '#3d5a78';
  context.font = '10px monospace';
  context.fillText('NES · Runde 1', WIDTH / 2, HEIGHT / 2 + 14);
}

function renderScreen() {
  if (!system) {
    drawPlaceholder();
    return;
  }
  imageData.data.set(system.framebuffer);
  context.putImageData(imageData, 0, 0);
}

// --- Debugger panel --------------------------------------------------------
const REGISTER_FIELDS = [
  ['A', 'a', 2],
  ['X', 'x', 2],
  ['Y', 'y', 2],
  ['SP', 'sp', 2],
  ['P', 'p', 2],
  ['PC', 'pc', 4],
  ['Zyklus', 'cycles', 0],
  ['Befehle', 'instructions', 0],
  ['PPU-Zeile', 'scanline', 0],
  ['PPU-Dot', 'dot', 0],
  ['Frame', 'frame', 0],
  ['Modus', 'mode', 0],
];

const registerValues = new Map();

function buildRegisterPanel() {
  ui.registers.textContent = '';
  for (const [label, key] of REGISTER_FIELDS) {
    const item = document.createElement('div');
    item.className = 'reg';
    const name = document.createElement('span');
    name.textContent = label;
    const value = document.createElement('span');
    value.textContent = '–';
    item.append(name, value);
    ui.registers.append(item);
    registerValues.set(key, value);
  }
}

function updateRegister(key, text) {
  const element = registerValues.get(key);
  if (element && element.textContent !== text) element.textContent = text;
}

function refreshDebugger() {
  if (!system || !debuggerInstance) return;
  const state = debuggerInstance.state();
  updateRegister('a', hex(state.a));
  updateRegister('x', hex(state.x));
  updateRegister('y', hex(state.y));
  updateRegister('sp', hex(state.sp));
  updateRegister('p', hex(state.p));
  updateRegister('pc', hex(state.pc, 4));
  updateRegister('cycles', String(state.cycles));
  updateRegister('instructions', String(state.instructions));
  updateRegister('scanline', String(state.scanline ?? '–'));
  updateRegister('dot', String(state.dot ?? '–'));
  updateRegister('frame', String(state.frame ?? '–'));
  updateRegister('mode', paused ? 'pausiert' : 'läuft');
  if (registerValues.get('mode')) registerValues.get('mode').style.color = paused ? '#f0b35c' : '#4fd1a5';

  ui.debugPpu.textContent = `Zeile ${state.scanline} · Dot ${state.dot}`;

  const listing = debuggerInstance.disassemble(state.pc, 5);
  ui.disasm.textContent = '';
  listing.forEach((instruction, index) => {
    const row = document.createElement('li');
    if (index === 0) row.classList.add('current');
    const addr = document.createElement('span');
    addr.className = 'addr';
    addr.textContent = `$${hex(instruction.address, 4)}`;
    const bytes = document.createElement('span');
    bytes.className = 'bytes';
    bytes.textContent = instruction.bytes.map((value) => hex(value)).join(' ');
    const text = document.createElement('span');
    text.className = 'text';
    text.textContent = instruction.text;
    row.append(addr, bytes, text);
    ui.disasm.append(row);
  });
}

// --- UI state --------------------------------------------------------------
function updateButtons() {
  const loaded = !!system;
  ui.btnPause.disabled = !loaded;
  ui.btnReset.disabled = !loaded;
  ui.btnStep.disabled = !loaded || !paused;
  ui.btnAudio.disabled = !loaded;
  ui.btnSave.disabled = !loaded;
  ui.btnLoad.disabled = !loaded || !slots.has(ui.slotSelect.value);
  ui.btnPause.textContent = paused ? 'Weiter' : 'Pause';
  ui.btnAudio.textContent = audioOn ? 'Ton: an' : 'Ton: aus';
}

function refreshSlotInfo() {
  const used = SLOT_NAMES.filter((name) => slots.has(name));
  if (!system) {
    ui.slotInfo.textContent = 'Slots werden im Browser gespeichert (localStorage).';
  } else if (used.length === 0) {
    ui.slotInfo.textContent = 'Keine Save-States für diese ROM gespeichert.';
  } else {
    ui.slotInfo.textContent = `Belegt: ${used.map((name) => `${name.replace('slot', 'Slot ')} (${formatBytes(slots.getBytes(name).length)})`).join(', ')}`;
  }
  updateButtons();
}

function updateGamepadStatus() {
  const status = input.gamepadStatus();
  const text = status.connected ? `Gamepad verbunden: ${status.name}` : 'Kein Gamepad erkannt.';
  if (ui.gamepadStatus.textContent !== text) ui.gamepadStatus.textContent = text;
}

// --- Save-state persistence ------------------------------------------------
function loadSlotsForRom() {
  slots.clear();
  for (const name of SLOT_NAMES) {
    try {
      const raw = window.localStorage.getItem(storageKey(name));
      if (!raw) continue;
      const entry = JSON.parse(raw);
      if (entry && entry.rom === romKey && typeof entry.data === 'string') {
        slots.setBytes(name, base64ToBytes(entry.data));
      }
    } catch {
      // Ignore broken or inaccessible localStorage entries.
    }
  }
}

function persistSlot(name, bytes) {
  try {
    window.localStorage.setItem(storageKey(name), JSON.stringify({ rom: romKey, data: bytesToBase64(bytes) }));
    return true;
  } catch {
    return false;
  }
}

// --- ROM loading -----------------------------------------------------------
function loadRomBytes(buffer, name) {
  let cartridge;
  try {
    cartridge = loader.load(toUint8Array(buffer), { title: name });
  } catch (error) {
    setStatus(`ROM konnte nicht geladen werden: ${error.message}`, 'error');
    return;
  }
  let nextSystem;
  try {
    nextSystem = new Nes(cartridge, { sampleRate: SAMPLE_RATE });
  } catch (error) {
    setStatus(`System konnte nicht gestartet werden: ${error.message}`, 'error');
    return;
  }

  system = nextSystem;
  debuggerInstance = new Debugger(system);
  romKey = `${name}:${buffer.byteLength}`;
  paused = false;
  accumulator = 0;
  lastTime = performance.now();
  fpsFrames = 0;
  fpsSince = lastTime;
  audio.clear();

  loadSlotsForRom();
  ui.fileName.textContent = name;
  ui.romInfo.textContent =
    `${cartridge.header.format} · Mapper ${cartridge.mapperId} (NROM) · ${cartridge.mirroring === 'vertical' ? 'vertikal' : cartridge.mirroring === 'horizontal' ? 'horizontal' : cartridge.mirroring === 'four' ? '4 Screens' : 'Single Screen'} · PRG ${(cartridge.prgRom.length / 1024) | 0} KiB · ` +
    `${cartridge.hasChrRam ? 'CHR-RAM' : `CHR ${(cartridge.chrRom.length / 1024) | 0} KiB`} · ${cartridge.region.toUpperCase()}`;
  ui.overlay.classList.add('hidden');
  ui.statFps.textContent = '–';

  renderScreen();
  refreshDebugger();
  refreshSlotInfo();
  setStatus(
    `Läuft: ${name} – Steuerung: Pfeiltasten, X = A, Z = B, Enter = Start, Shift = Select, P = Pause.`,
  );
}

async function handleFile(file) {
  if (!file) return;
  try {
    const buffer = await file.arrayBuffer();
    loadRomBytes(buffer, file.name);
  } catch (error) {
    setStatus(`Datei konnte nicht gelesen werden: ${error.message}`, 'error');
  }
}

// --- Controls --------------------------------------------------------------
function togglePause() {
  if (!system) return;
  paused = !paused;
  if (!paused) {
    lastTime = performance.now();
    accumulator = 0;
  }
  refreshDebugger();
  updateButtons();
  setStatus(paused ? 'Pausiert. Einzelschritt im Debugger möglich.' : `Läuft: ${ui.fileName.textContent}`);
}

function resetSystem() {
  if (!system) return;
  system.reset();
  audio.clear();
  accumulator = 0;
  lastTime = performance.now();
  system.setController(0, 0);
  renderScreen();
  refreshDebugger();
  setStatus('Konsole zurückgesetzt.');
}

function stepInstruction() {
  if (!system || !paused) return;
  debuggerInstance.step();
  system.apu.drainSamples();
  renderScreen();
  refreshDebugger();
  setStatus('Einzelschritt ausgeführt.');
}

function saveState() {
  if (!system) return;
  const name = ui.slotSelect.value;
  try {
    const bytes = serializeState(system.serializeState());
    slots.setBytes(name, bytes);
    const persisted = persistSlot(name, bytes);
    refreshSlotInfo();
    setStatus(
      persisted
        ? `${name.replace('slot', 'Slot ')} gespeichert (${formatBytes(bytes.length)}).`
        : `${name.replace('slot', 'Slot ')} nur im Speicher gesichert – localStorage nicht verfügbar.`,
      persisted ? 'info' : 'warn',
    );
  } catch (error) {
    setStatus(`Save-State fehlgeschlagen: ${error.message}`, 'error');
  }
}

function loadState() {
  if (!system) return;
  const name = ui.slotSelect.value;
  if (!slots.has(name)) {
    setStatus(`${name.replace('slot', 'Slot ')} ist leer.`, 'warn');
    updateButtons();
    return;
  }
  try {
    const snapshot = slots.load(name);
    system.deserializeState(snapshot);
    audio.clear();
    accumulator = 0;
    lastTime = performance.now();
    renderScreen();
    refreshDebugger();
    setStatus(`${name.replace('slot', 'Slot ')} geladen.`);
    updateButtons();
  } catch (error) {
    setStatus(`Save-State konnte nicht geladen werden: ${error.message}`, 'error');
  }
}

async function toggleAudio() {
  if (!system) return;
  try {
    if (audioOn) {
      audio.disable();
      audioOn = false;
      setStatus('Ton ausgeschaltet.');
    } else {
      await audio.enable();
      audioOn = true;
      setStatus('Ton eingeschaltet (2A03-APU, 44.1 kHz).');
    }
  } catch (error) {
    audioOn = false;
    setStatus(`Ton nicht verfügbar: ${error.message}`, 'warn');
  }
  updateButtons();
}

// --- Main loop -------------------------------------------------------------
function loop(timestamp) {
  window.requestAnimationFrame(loop);
  if (!system) return;

  if (!paused) {
    const delta = Math.min(100, Math.max(0, timestamp - lastTime));
    lastTime = timestamp;
    accumulator += delta;
    const frameMs = 1000 / system.fps;
    let ran = 0;
    while (accumulator >= frameMs && ran < 3) {
      system.setController(0, input.buttons());
      system.runFrame();
      audio.push(system.apu.drainSamples());
      accumulator -= frameMs;
      ran++;
      fpsFrames++;
    }
    if (accumulator > frameMs * 3) accumulator = 0;
    if (ran > 0) renderScreen();
    if (timestamp - fpsSince >= 500) {
      const fps = (fpsFrames * 1000) / (timestamp - fpsSince);
      ui.statFps.textContent = fps.toFixed(1);
      fpsFrames = 0;
      fpsSince = timestamp;
    }
  } else {
    lastTime = timestamp;
  }

  if (timestamp - lastDebugUpdate >= 100) {
    lastDebugUpdate = timestamp;
    refreshDebugger();
  }
  if (timestamp - lastGamepadUpdate >= 500) {
    lastGamepadUpdate = timestamp;
    updateGamepadStatus();
  }
}

// --- Event wiring ----------------------------------------------------------
ui.romInput.addEventListener('change', (event) => {
  const file = event.target.files?.[0];
  if (file) handleFile(file);
  event.target.value = '';
});

ui.dropZone.addEventListener('dragover', (event) => {
  event.preventDefault();
  ui.dropZone.classList.add('drag-over');
});
ui.dropZone.addEventListener('dragleave', () => ui.dropZone.classList.remove('drag-over'));
ui.dropZone.addEventListener('drop', (event) => {
  event.preventDefault();
  ui.dropZone.classList.remove('drag-over');
  const file = event.dataTransfer?.files?.[0];
  if (file) handleFile(file);
});

ui.btnPause.addEventListener('click', togglePause);
ui.btnReset.addEventListener('click', resetSystem);
ui.btnStep.addEventListener('click', stepInstruction);
ui.btnSave.addEventListener('click', saveState);
ui.btnLoad.addEventListener('click', loadState);
ui.btnAudio.addEventListener('click', toggleAudio);
ui.slotSelect.addEventListener('change', () => {
  refreshSlotInfo();
  updateButtons();
});

input.onPause = togglePause;

// --- Start -----------------------------------------------------------------
buildRegisterPanel();
drawPlaceholder();
refreshSlotInfo();
updateGamepadStatus();
lastTime = performance.now();
window.requestAnimationFrame(loop);
