/**
 * PolyCore – NES timing constants for the supported TV systems.
 *
 * The PPU runs 341 dots per scanline. NTSC/Dendy use 262/312 scanlines and
 * exactly 3 PPU dots per CPU cycle; PAL uses 312 scanlines and 3.2 dots per
 * CPU cycle (handled by Nes via a fractional dot accumulator).
 */
export const NTSC_TIMING = Object.freeze({
  name: 'ntsc',
  cpuFrequency: 1789773,
  ppuDotsPerCpuCycle: 3,
  dotsPerScanline: 341,
  scanlinesPerFrame: 262,
  get fps() {
    return this.cpuFrequency / ((this.dotsPerScanline * this.scanlinesPerFrame) / this.ppuDotsPerCpuCycle);
  },
});

export const PAL_TIMING = Object.freeze({
  name: 'pal',
  cpuFrequency: 1662607,
  ppuDotsPerCpuCycle: 3.2,
  dotsPerScanline: 341,
  scanlinesPerFrame: 312,
  get fps() {
    return this.cpuFrequency / ((this.dotsPerScanline * this.scanlinesPerFrame) / this.ppuDotsPerCpuCycle);
  },
});

export const DENDY_TIMING = Object.freeze({
  name: 'dendy',
  cpuFrequency: 1773447,
  ppuDotsPerCpuCycle: 3,
  dotsPerScanline: 341,
  scanlinesPerFrame: 312,
  get fps() {
    return this.cpuFrequency / ((this.dotsPerScanline * this.scanlinesPerFrame) / this.ppuDotsPerCpuCycle);
  },
});

export function timingForRegion(region) {
  switch (region) {
    case 'pal':
      return PAL_TIMING;
    case 'dendy':
      return DENDY_TIMING;
    default:
      return NTSC_TIMING;
  }
}
