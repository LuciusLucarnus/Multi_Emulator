// @ts-check
// Storage helpers. Everything falls back to an in-memory store when
// localStorage is unavailable (private mode, quota, file:// in some browsers).

export function createMemoryStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
    getItem(key) {
      return map.has(String(key)) ? map.get(String(key)) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    clear() {
      map.clear();
    },
  };
}

/** Return window.localStorage when it works, otherwise a memory fallback. */
export function getBrowserStorage() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return createMemoryStorage();
    const storage = window.localStorage;
    const probe = '__polycore_probe__';
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return storage;
  } catch {
    return createMemoryStorage();
  }
}
