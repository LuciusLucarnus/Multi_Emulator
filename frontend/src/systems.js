// @ts-check
// System catalogue for PolyCore.
//
// Every entry describes the *display* side of a console, which is everything the
// frontend and the mock core need. Real cores plug in through core-registry.js
// and receive the same descriptor object.
//
// screen.pixelAspect is [numerator, denominator] (pixel aspect ratio, PAR).
// Display aspect ratio (DAR) = width * PAR / height.

export const PHASES = [
  { id: 1, label: 'Phase 1 · Classic' },
  { id: 2, label: 'Phase 2 · 32 / 64-bit' },
  { id: 3, label: 'Phase 3 · Sixth generation' },
  { id: 4, label: 'Phase 4 · HD era' },
];

/** @typedef {'nes'|'gb'|'gbc'|'sms'|'snes'|'gba'|'ps1'|'md'|'n64'|'saturn'|'dc'|'ps2'|'gc'|'xbox'|'psp'|'nds'|'wii'|'ps3'|'x360'} SystemId */

export const SYSTEMS = [
  {
    id: 'nes',
    name: 'Nintendo Entertainment System',
    shortName: 'NES',
    manufacturer: 'Nintendo',
    year: 1983,
    phase: 1,
    screen: { width: 256, height: 240, pixelAspect: [8, 7] },
    fps: 60.0988,
    extensions: ['.nes', '.unf', '.unif'],
  },
  {
    id: 'gb',
    name: 'Game Boy',
    shortName: 'GB',
    manufacturer: 'Nintendo',
    year: 1989,
    phase: 1,
    screen: { width: 160, height: 144, pixelAspect: [1, 1] },
    fps: 59.7275,
    extensions: ['.gb'],
  },
  {
    id: 'gbc',
    name: 'Game Boy Color',
    shortName: 'GBC',
    manufacturer: 'Nintendo',
    year: 1998,
    phase: 1,
    screen: { width: 160, height: 144, pixelAspect: [1, 1] },
    fps: 59.7275,
    extensions: ['.gbc'],
  },
  {
    id: 'sms',
    name: 'Sega Master System',
    shortName: 'SMS',
    manufacturer: 'Sega',
    year: 1985,
    phase: 1,
    screen: { width: 256, height: 192, pixelAspect: [1, 1] },
    fps: 59.9228,
    extensions: ['.sms'],
  },
  {
    id: 'gg',
    name: 'Sega Game Gear',
    shortName: 'GG',
    manufacturer: 'Sega',
    year: 1990,
    phase: 1,
    screen: { width: 160, height: 144, pixelAspect: [1, 1] },
    fps: 59.9228,
    extensions: ['.gg'],
  },
  {
    id: 'snes',
    name: 'Super Nintendo Entertainment System',
    shortName: 'SNES',
    manufacturer: 'Nintendo',
    year: 1990,
    phase: 1,
    screen: { width: 256, height: 224, pixelAspect: [8, 7] },
    fps: 60.0988,
    extensions: ['.sfc', '.smc'],
  },
  {
    id: 'gba',
    name: 'Game Boy Advance',
    shortName: 'GBA',
    manufacturer: 'Nintendo',
    year: 2001,
    phase: 1,
    screen: { width: 240, height: 160, pixelAspect: [1, 1] },
    fps: 59.7275,
    extensions: ['.gba'],
  },
  {
    id: 'ps1',
    name: 'PlayStation',
    shortName: 'PS1',
    manufacturer: 'Sony',
    year: 1994,
    phase: 2,
    screen: { width: 320, height: 240, pixelAspect: [1, 1] },
    fps: 59.94,
    // Round 32: the PSX foundation loads plain-text test programs only
    // (.psx/.bin in PolyCore hex format, e.g. tests/psx/bins/alu.hex).
    extensions: ['.psx', '.bin'],
  },
  {
    id: 'md',
    name: 'Mega Drive / Genesis',
    shortName: 'GEN/MD',
    manufacturer: 'Sega',
    year: 1988,
    phase: 2,
    screen: { width: 320, height: 224, pixelAspect: [14, 15] },
    fps: 59.9228,
    extensions: ['.md', '.gen', '.smd'],
  },
  {
    id: 'n64',
    name: 'Nintendo 64',
    shortName: 'N64',
    manufacturer: 'Nintendo',
    year: 1996,
    phase: 2,
    screen: { width: 320, height: 240, pixelAspect: [1, 1] },
    fps: 59.94,
    extensions: ['.z64', '.n64', '.v64'],
  },
  {
    id: 'saturn',
    name: 'Sega Saturn',
    shortName: 'SAT',
    manufacturer: 'Sega',
    year: 1994,
    phase: 2,
    screen: { width: 320, height: 224, pixelAspect: [14, 15] },
    fps: 59.94,
    extensions: [],
  },
  {
    id: 'dc',
    name: 'Dreamcast',
    shortName: 'DC',
    manufacturer: 'Sega',
    year: 1998,
    phase: 2,
    screen: { width: 640, height: 480, pixelAspect: [1, 1] },
    fps: 59.94,
    extensions: ['.gdi', '.cdi'],
  },
  {
    id: 'ps2',
    name: 'PlayStation 2',
    shortName: 'PS2',
    manufacturer: 'Sony',
    year: 2000,
    phase: 3,
    screen: { width: 640, height: 448, pixelAspect: [14, 15] },
    fps: 59.94,
    extensions: [],
  },
  {
    id: 'gc',
    name: 'GameCube',
    shortName: 'GCN',
    manufacturer: 'Nintendo',
    year: 2001,
    phase: 3,
    screen: { width: 640, height: 480, pixelAspect: [1, 1] },
    fps: 59.94,
    extensions: ['.gcm'],
  },
  {
    id: 'xbox',
    name: 'Xbox',
    shortName: 'XBOX',
    manufacturer: 'Microsoft',
    year: 2001,
    phase: 3,
    screen: { width: 640, height: 480, pixelAspect: [1, 1] },
    fps: 59.94,
    extensions: ['.xiso'],
  },
  {
    id: 'psp',
    name: 'PlayStation Portable',
    shortName: 'PSP',
    manufacturer: 'Sony',
    year: 2004,
    phase: 4,
    screen: { width: 480, height: 272, pixelAspect: [1, 1] },
    fps: 59.94,
    extensions: ['.cso'],
  },
  {
    id: 'nds',
    name: 'Nintendo DS',
    shortName: 'NDS',
    manufacturer: 'Nintendo',
    year: 2004,
    phase: 4,
    screen: { width: 256, height: 192, pixelAspect: [1, 1] },
    fps: 59.8261,
    extensions: ['.nds'],
  },
  {
    id: 'wii',
    name: 'Wii',
    shortName: 'WII',
    manufacturer: 'Nintendo',
    year: 2006,
    phase: 4,
    screen: { width: 640, height: 480, pixelAspect: [1, 1] },
    fps: 59.94,
    extensions: ['.wbfs'],
  },
  {
    id: 'ps3',
    name: 'PlayStation 3',
    shortName: 'PS3',
    manufacturer: 'Sony',
    year: 2006,
    phase: 4,
    screen: { width: 1280, height: 720, pixelAspect: [1, 1] },
    fps: 59.94,
    extensions: [],
  },
  {
    id: 'x360',
    name: 'Xbox 360',
    shortName: 'X360',
    manufacturer: 'Microsoft',
    year: 2005,
    phase: 4,
    screen: { width: 1280, height: 720, pixelAspect: [1, 1] },
    fps: 59.94,
    extensions: ['.xex'],
  },
];

export const SYSTEMS_BY_ID = new Map(SYSTEMS.map((s) => [s.id, s]));
export const DEFAULT_SYSTEM_ID = 'nes';

/** @returns {typeof SYSTEMS[number] | undefined} */
export function findSystem(id) {
  return SYSTEMS_BY_ID.get(id);
}

/** All file extensions the "Open ROM" picker should accept, e.g. ".nes,.gb,...". */
export function allRomExtensions() {
  const set = new Set();
  for (const s of SYSTEMS) for (const ext of s.extensions) set.add(ext);
  return [...set].sort();
}

// Unambiguous extension -> system id. Ambiguous containers (.iso, .bin, .cue,
// .chd, .rvz, .zip) are intentionally left out: the user keeps the current
// system selection for those.
const EXTENSION_TO_SYSTEM = new Map([
  ['.nes', 'nes'],
  ['.unf', 'nes'],
  ['.unif', 'nes'],
  ['.gb', 'gb'],
  ['.gbc', 'gbc'],
  ['.sms', 'sms'],
  ['.gg', 'gg'],
  ['.sfc', 'snes'],
  ['.smc', 'snes'],
  ['.gba', 'gba'],
  ['.md', 'md'],
  ['.gen', 'md'],
  ['.smd', 'md'],
  ['.z64', 'n64'],
  ['.n64', 'n64'],
  ['.v64', 'n64'],
  ['.gdi', 'dc'],
  ['.cdi', 'dc'],
  ['.gcm', 'gc'],
  ['.xiso', 'xbox'],
  ['.cso', 'psp'],
  ['.nds', 'nds'],
  ['.wbfs', 'wii'],
  ['.xex', 'x360'],
  ['.psx', 'ps1'],
  // '.bin' stays ambiguous (many systems use raw .bin files); the PSX entry
  // in the system list accepts it and the adapter rejects foreign binaries.
]);

/** Best-effort system detection from a file name. Returns a system id or null. */
export function detectSystemByFilename(filename) {
  if (typeof filename !== 'string') return null;
  const lower = filename.trim().toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot < 0) return null;
  return EXTENSION_TO_SYSTEM.get(lower.slice(dot)) ?? null;
}

/**
 * Upgrade a GB target to GBC when a .gb image carries the CGB header flag
 * (bit 7 of 0x0143). The GB target enables SGB (DMG-based), which would hide
 * CGB hardware features such as double speed and colour correction.
 */
export function resolveRomSystem(system, bytes) {
  if (!system || system.id !== 'gb' || !bytes || bytes.length <= 0x143) return system;
  if ((bytes[0x143] & 0x80) === 0) return system;
  return findSystem('gbc') || system;
}
