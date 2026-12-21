// Core registry: maps a system to the core implementation that runs it.
//
// Systems with a real core live under core/ + systems/<id>/ and are wrapped by
// an adapter that implements the frontend core interface (core-interface.md):
//
//   nes -> NesAdapter (frontend/src/nes-adapter.js) -> core/ + systems/nes/
//
// Every other system falls back to the built-in Mock-8 demo core. Real cores
// plug in here with the same pattern:
//
//   gb: async () => (await import('./gb-adapter.js')).GbAdapter,
//
// createCore() always returns a Promise, so lazy imports work the same way as
// the synchronous mock.

import { MockCore } from './mock-core.js';
import { NesAdapter } from './nes-adapter.js';

export const CORE_FACTORIES = {
  mock: async () => MockCore,
  nes: async () => NesAdapter,
};

/**
 * Pick the core id for a system. Real cores win when registered; otherwise
 * the mock core is used.
 */
export function coreIdForSystem(systemId) {
  return Object.prototype.hasOwnProperty.call(CORE_FACTORIES, systemId) && systemId !== 'mock' ? systemId : 'mock';
}

/** True when a system has a real core (not the Mock-8 demo core). */
export function hasRealCore(systemId) {
  return coreIdForSystem(systemId) !== 'mock';
}

/**
 * Create a core instance for a system.
 * @param {{ system: object, rom?: Uint8Array|null, coreId?: string|null, options?: object }} args
 *   coreId (or options.core): force a core id, e.g. 'mock' for the built-in
 *   Mock-8 demo on a system that has a real core.
 */
export async function createCore({ system, rom = null, coreId = null, options = {} } = {}) {
  if (!system || typeof system !== 'object') throw new Error('createCore needs a system descriptor');
  const id = coreId || options.core || coreIdForSystem(system.id);
  const factory = CORE_FACTORIES[id] || CORE_FACTORIES.mock;
  const Core = await factory();
  return new Core({ system, rom, ...options });
}
