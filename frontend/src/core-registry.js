// Core registry: maps a system to the core implementation that runs it.
//
// Today every system uses the Mock-8 reference core. Real cores plug in here,
// e.g.:
//
//   nes: async () => (await import('../../systems/nes/core.js')).NesCore,
//   gb:  async () => (await import('../../systems/gb/core.js')).GameBoyCore,
//
// createCore() always returns a Promise, so lazy imports work the same way as
// the synchronous mock.

import { MockCore } from './mock-core.js';

export const CORE_FACTORIES = {
  mock: async () => MockCore,
  // Real per-system cores go here. Keys are system ids (see systems.js).
};

/**
 * Pick the core id for a system. Real cores win when registered; otherwise
 * the mock core is used.
 */
export function coreIdForSystem(systemId) {
  return Object.prototype.hasOwnProperty.call(CORE_FACTORIES, systemId) && systemId !== 'mock' ? systemId : 'mock';
}

/**
 * Create a core instance for a system.
 * @param {{ system: object, rom?: Uint8Array|null, coreId?: string, options?: object }} args
 */
export async function createCore({ system, rom = null, coreId = null, options = {} } = {}) {
  if (!system || typeof system !== 'object') throw new Error('createCore needs a system descriptor');
  const id = coreId || coreIdForSystem(system.id);
  const factory = CORE_FACTORIES[id] || CORE_FACTORIES.mock;
  const Core = await factory();
  return new Core({ system, rom, ...options });
}
