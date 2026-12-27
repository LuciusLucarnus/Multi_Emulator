// Round 52: catalog entry for the SMS FM (YM2413) test ROM in tests/roms/sms/.
// Attached only by scripts/check-rom-catalog.mjs with includeRound52: true;
// the default/frontend check hides polycore-r52-* and stays 315/315.
const summaryText = (de, en) => Object.freeze({ de, en });

export const SMS_ROUND52_CATALOG = Object.freeze([
  Object.freeze({
    file: 'polycore-r52-sms-fm.sms',
    path: 'sms/polycore-r52-sms-fm.sms',
    group: 'sms',
    de: 'SMS · Runde 52 · YM2413-FM-Zusatzmodul',
    en: 'SMS · Round 52 · YM2413 FM add-on',
    keywords: 'sms sega master system ym2413 opll fm sound unit rhythm mode instrument rom round 52 r52 fmEnabled',
    summary: summaryText(
      'FM-Zusatzmodul (YM2413/OPLL): neun FM-Kanäle, sechs melodische Kanäle mit Instrumenten-ROM 3..8 und im Rhythmus-Modus fünf Schlagzeugstimmen (BD, HH, SD, TOM, CYM) auf den vorgeschriebenen Kanälen 7..9; Ports $F0/$F1 (Adresse/Daten) und $F2 (FM+PSG an), Marker $52 in RAM.',
      'FM add-on (YM2413/OPLL): nine FM channels, six melodic channels using instrument ROM 3..8, and five rhythm voices (BD, HH, SD, TOM, CYM) on the prescribed channels 7..9; ports $F0/$F1 (address/data) and $F2 (FM+PSG on), marker $52 in RAM.',
    ),
    topic: 'audio',
  }),
]);

export default SMS_ROUND52_CATALOG;
