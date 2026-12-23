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
  vblankScanline: 241,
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
  vblankScanline: 241,
  get fps() {
    return this.cpuFrequency / ((this.dotsPerScanline * this.scanlinesPerFrame) / this.ppuDotsPerCpuCycle);
  },
});

// Dendy (UA6538) has NTSC-like 3 PPU dots per CPU cycle but 312 scanlines
// and 50 Hz timing. Its PPU delays VBlank/NMI to scanline 291: 51 idle
// post-render lines (240-290), 20 VBlank lines (291-310) and pre-render 311.
export const DENDY_TIMING = Object.freeze({
  name: 'dendy',
  cpuFrequency: 1773447,
  ppuDotsPerCpuCycle: 3,
  dotsPerScanline: 341,
  scanlinesPerFrame: 312,
  vblankScanline: 291,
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

// APU frame counter schedules in CPU cycles relative to a sequencer reset.
// Offsets match the NESdev APU Frame Counter table (APU cycles * 2); the
// intervals are step0->step1, ..., lastStep->nextStep0 and sum to the period.
// PAL RP2A07 uses 4156/8313/12469/16626 dead APU cycles and a 33254-cycle
// 4-step period (41566 cycles in 5-step mode). NTSC values are unchanged.
export const NTSC_FRAME_SEQUENCER = Object.freeze({
  fourStep: Object.freeze({
    firstOffset: 7456,
    intervals: Object.freeze([7456, 7458, 7458, 7458]),
    period: 29830,
    irqPreOffset: 29827,
  }),
  fiveStep: Object.freeze({
    firstOffset: 7456,
    intervals: Object.freeze([7456, 7458, 7456, 7454, 7458]),
    period: 37282,
  }),
});

export const PAL_FRAME_SEQUENCER = Object.freeze({
  fourStep: Object.freeze({
    firstOffset: 8312,
    intervals: Object.freeze([8314, 8312, 8314, 8314]),
    period: 33254,
    irqPreOffset: 33251,
  }),
  fiveStep: Object.freeze({
    firstOffset: 8312,
    intervals: Object.freeze([8314, 8312, 8314, 8312, 8314]),
    period: 41566,
  }),
});

export function frameSequencerForTiming(timing) {
  return timing && timing.name === 'pal' ? PAL_FRAME_SEQUENCER : NTSC_FRAME_SEQUENCER;
}
