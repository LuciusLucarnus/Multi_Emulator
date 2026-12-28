// @ts-check
// Round 47: persistent debugger view settings (the chosen tab per system)
// stored in localStorage under its own key. DOM-free so node:test can cover
// loading, validation and resetting with an in-memory storage.

export const DEBUGGER_STATE_KEY = 'polycore.v1.debugger';

export const DEBUGGER_TAB_OPTIONS = Object.freeze({
  nes: Object.freeze(['nametable', 'patterns', 'oam', 'palette', 'mmc5', 'timing', 'system', 'apumixer']),
  gb: Object.freeze(['tilemap', 'patterns', 'oam', 'palettes', 'lcd', 'serial', 'audio', 'system']),
  sms: Object.freeze(['vram', 'cram', 'sprites', 'registers', 'lineirq', 'scroll', 'psg', 'z80', 'system']),
  psx: Object.freeze(['state', 'cop0', 'gpu', 'vram', 'memory', 'system', 'spu', 'voices', 'gte', 'tlb', 'cache', 'dma', 'timer', 'interrupts', 'controller', 'cdrom', 'mdec', 'memcard']),
});

export const DEBUGGER_TAB_DEFAULTS = Object.freeze({
  nes: 'nametable',
  gb: 'tilemap',
  sms: 'vram',
  psx: 'state',
});

export function defaultDebuggerState() {
  return {
    version: 1,
    tabs: { ...DEBUGGER_TAB_DEFAULTS },
  };
}

/** Keep only known systems and valid tab IDs; anything else falls back to defaults. */
export function sanitizeDebuggerState(raw) {
  const out = defaultDebuggerState();
  const tabs = raw && typeof raw === 'object' && raw.tabs && typeof raw.tabs === 'object' && !Array.isArray(raw.tabs)
    ? raw.tabs
    : null;
  if (!tabs) return out;
  for (const system of Object.keys(DEBUGGER_TAB_OPTIONS)) {
    const tab = tabs[system];
    if (typeof tab === 'string' && DEBUGGER_TAB_OPTIONS[system].includes(tab)) out.tabs[system] = tab;
  }
  return out;
}

function resolveStorage(storage) {
  if (storage) return storage;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage;
  } catch {
    // private mode or blocked storage
  }
  return null;
}

/** Read the stored debugger state; missing/corrupt data returns the defaults. */
export function loadDebuggerState(storage = null) {
  const target = resolveStorage(storage);
  if (!target) return defaultDebuggerState();
  try {
    const raw = target.getItem(DEBUGGER_STATE_KEY);
    return sanitizeDebuggerState(raw ? JSON.parse(raw) : null);
  } catch {
    return defaultDebuggerState();
  }
}

/** Persist the sanitized state; storage errors keep the session value only. */
export function saveDebuggerState(state, storage = null) {
  const target = resolveStorage(storage);
  const clean = sanitizeDebuggerState(state);
  if (!target) return clean;
  try {
    target.setItem(DEBUGGER_STATE_KEY, JSON.stringify(clean));
  } catch {
    // storage full or blocked
  }
  return clean;
}

/** Remove the stored key and return fresh defaults. */
export function resetDebuggerState(storage = null) {
  const target = resolveStorage(storage);
  if (target) {
    try {
      target.removeItem(DEBUGGER_STATE_KEY);
    } catch {
      // ignore blocked storage
    }
  }
  return defaultDebuggerState();
}
