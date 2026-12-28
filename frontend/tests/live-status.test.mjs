import test from 'node:test';
import assert from 'node:assert/strict';

import { liveStatusFor } from '../src/live-status.js';

const nesGfx = {
  timing: {
    overflow: { flag: true },
    spriteEval: {
      index: 8, slots: 5, byte: 2, done: false, started: true, overflowPending: true,
      overflowRemaining: 3, oamAddr: 21, secondaryCount: 5, firstIndex: 0, firstIsSprite0: true,
    },
    dmc: { irqFlag: true, loop: false, irqEnabled: true },
    dmcEdges: { rises: 3, falls: 2, last: { kind: 'rise', frame: 12, line: 49, dot: 129 } },
  },
};

const smsGfx = {
  model: 'sms',
  vdpState: { collisionFlag: true, collisionPair: { first: 2, second: 5, line: 33, dot: 84 }, overflowFlag: false },
  psg: { stereo: 0xff },
};

const ggGfx = {
  model: 'gg',
  vdpState: { collisionFlag: false, collisionPair: null, overflowFlag: true },
  psg: { stereo: 0x21 },
};

test('round 49: liveStatusFor shows NES sprite evaluation and DMC IRQ edges in German and English', () => {
  const de = liveStatusFor('nes', nesGfx, 'de');
  assert.equal(de.text, 'Sprite-Eval 5/8 · Byte 2/4 · Overflow gesetzt · DMC-IRQ gesetzt (3↑/2↓)');
  assert.match(de.title, /erster Slot OAM-Index 0/);
  assert.match(de.title, /Sprite 0 in Slot 0: ja/);
  assert.match(de.title, /Kanten 3 steigend \/ 2 fallend/);
  assert.match(de.title, /zuletzt steigend in Frame 12, Zeile 49, Dot 129/);

  const en = liveStatusFor('nes', nesGfx, 'en');
  assert.equal(en.text, 'Sprite eval 5/8 · byte 2/4 · overflow set · DMC IRQ set (3↑/2↓)');
  assert.match(en.title, /first slot OAM index 0/);
  assert.match(en.title, /last rise in frame 12, line 49, dot 129/);

  const quiet = liveStatusFor('nes', {
    timing: { overflow: { flag: false }, spriteEval: { slots: 0, byte: 0, firstIndex: null, firstIsSprite0: false }, dmc: { irqFlag: false } },
  }, 'de');
  assert.match(quiet.text, /^Sprite-Eval 0\/8 · Byte 0\/4 · Overflow aus · DMC-IRQ aus \(0↑\/0↓\)$/);
  assert.match(quiet.title, /Sprite 0 in Slot 0: nein/);
});

test('round 49: liveStatusFor shows SMS collision pair and GG stereo routing', () => {
  const sms = liveStatusFor('sms', smsGfx, 'de');
  assert.equal(sms.text, 'Kollision SAT 2→5 Zeile 33 Dot 84 · Overflow aus');
  assert.match(sms.title, /Kollision SAT 2→5 Zeile 33 Dot 84/);

  const smsEn = liveStatusFor('sms', { ...smsGfx, vdpState: { collisionFlag: false, collisionPair: null, overflowFlag: true } }, 'en');
  assert.equal(smsEn.text, 'Collision clear · overflow set');

  const gg = liveStatusFor('gg', ggGfx, 'de');
  assert.equal(gg.text, 'Kollision aus · Overflow gesetzt · Stereo $21 (CH1 R · CH2 L · CH3 off · CH4 off)');
  assert.match(gg.title, /GG-Stereo \$21: CH1 R · CH2 L/);

  const ggEn = liveStatusFor('gg', ggGfx, 'en');
  assert.match(ggEn.text, /· stereo \$21 \(CH1 R/);
  assert.match(ggEn.title, /GG stereo \$21/);
});

test('round 49: liveStatusFor returns null without snapshot data or for other systems', () => {
  assert.equal(liveStatusFor('nes', null, 'de'), null);
  assert.equal(liveStatusFor('nes', {}, 'de'), null);
  assert.equal(liveStatusFor('ps1', { timing: {} }, 'de'), null);
  assert.equal(liveStatusFor('gb', {}), null);
  assert.equal(liveStatusFor('sms', null), null);
});
