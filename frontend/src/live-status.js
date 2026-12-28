// @ts-check
// Round 49: compact R56 live values for the small status bar in the game:
// NES sprite evaluation and DMC IRQ edges, SMS/GG collision pair, overflow and
// GG stereo routing. Pure helper (no DOM), so node:test covers it.

import { t, normalizeLanguage } from './i18n.js';

const intOrDash = (value) => (typeof value === 'number' && Number.isFinite(value) ? String(value) : '—');

/**
 * @param {string} systemId
 * @param {any} gfx core graphics snapshot
 * @param {string} [lang]
 * @returns {{ text: string, title: string } | null}
 */
export function liveStatusFor(systemId, gfx, lang = 'de') {
  const l = normalizeLanguage(lang);
  if (!gfx || typeof gfx !== 'object') return null;

  if (systemId === 'nes') {
    const timing = gfx.timing && typeof gfx.timing === 'object' ? gfx.timing : null;
    if (!timing) return null;
    const se = timing.spriteEval && typeof timing.spriteEval === 'object' ? timing.spriteEval : {};
    const dmc = timing.dmc && typeof timing.dmc === 'object' ? timing.dmc : {};
    const edges = timing.dmcEdges && typeof timing.dmcEdges === 'object' ? timing.dmcEdges : {};
    const onOff = (value) => (value === true ? t(l, 'live.set') : t(l, 'live.clear'));
    const overflow = timing.overflow && typeof timing.overflow === 'object' ? timing.overflow.flag : null;
    const irq = dmc.irqFlag;
    const rises = Number.isFinite(edges.rises) ? edges.rises : 0;
    const falls = Number.isFinite(edges.falls) ? edges.falls : 0;
    const slots = intOrDash(se.slots);
    const byte = intOrDash(se.byte);
    let lastText = '';
    const last = edges.last && typeof edges.last === 'object' ? edges.last : null;
    if (last && typeof last.kind === 'string') {
      lastText = t(l, 'live.nesEdge', {
        kind: t(l, last.kind === 'fall' ? 'live.fall' : 'live.rise'),
        frame: intOrDash(last.frame),
        line: intOrDash(last.line),
        dot: intOrDash(last.dot),
      });
    }
    return {
      text: t(l, 'live.nes', {
        slots,
        byte,
        overflow: onOff(overflow),
        irq: onOff(irq),
        rises,
        falls,
      }),
      title: t(l, 'live.nesTitle', {
        slots,
        byte,
        first: intOrDash(se.firstIndex),
        sprite0: se.firstIsSprite0 === true ? t(l, 'live.yes') : se.firstIsSprite0 === false ? t(l, 'live.no') : '—',
        overflow: onOff(overflow),
        irq: onOff(irq),
        rises,
        falls,
        last: lastText,
      }),
    };
  }

  if (systemId === 'sms' || systemId === 'gg') {
    const v = gfx.vdpState && typeof gfx.vdpState === 'object' ? gfx.vdpState : {};
    const psg = gfx.psg && typeof gfx.psg === 'object' ? gfx.psg : {};
    const pair = v.collisionPair && typeof v.collisionPair === 'object' ? v.collisionPair : null;
    const pairText = pair
      ? t(l, 'live.pair', {
        first: intOrDash(pair.first),
        second: intOrDash(pair.second),
        line: intOrDash(pair.line),
        dot: intOrDash(pair.dot),
      })
      : '';
    const collision = pairText || (v.collisionFlag === true ? t(l, 'live.set') : t(l, 'live.clear'));
    const overflow = v.overflowFlag === true ? t(l, 'live.set') : t(l, 'live.clear');
    let stereo = '';
    let stereoTitle = '';
    if (systemId === 'gg' && typeof psg.stereo === 'number') {
      const value = psg.stereo & 0xff;
      const route = [0, 1, 2, 3].map((ch) => {
        const right = (value >> ch) & 1;
        const left = (value >> (ch + 4)) & 1;
        return `CH${ch + 1} ${left && right ? 'L+R' : left ? 'L' : right ? 'R' : 'off'}`;
      }).join(' · ');
      const hex = `$${value.toString(16).toUpperCase().padStart(2, '0')}`;
      stereo = t(l, 'live.stereo', { value: hex, route });
      stereoTitle = t(l, 'live.stereoTitle', { value: hex, route });
    }
    return {
      text: t(l, 'live.sms', { collision, overflow, stereo }),
      title: t(l, 'live.smsTitle', { collision, overflow, stereo: stereoTitle }),
    };
  }

  return null;
}
