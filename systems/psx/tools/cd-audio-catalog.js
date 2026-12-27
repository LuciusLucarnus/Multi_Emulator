// Round 48: catalog entries for the 3 PSX CD-audio/DMA4 self-test programs
// in tests/psx/programs/ (cd-xa.hex, cd-cdda.hex, dma4.hex). Same shape as
// the other core catalogs ({ file, path, group, de, en, keywords, summary,
// topic }). The frontend catalog is not changed: PSX_CD_AUDIO_CATALOG is
// attached only by scripts/check-rom-catalog.mjs with
// includeRound48Audio: true (CLI: 323 files/104 PSX); the default check stays
// 315/96 and the frontend-compatible includeDebug check stays 318/99.

const summaryText = (de, en) => Object.freeze({ de, en });

const audioProgram = (file, de, en, keywords, summaryDe, summaryEn, topic = 'audio') => Object.freeze({
  file,
  path: `psx/programs/${file}`,
  group: 'psx',
  de: `PSX · CD-Audio · ${de}`,
  en: `PSX · CD audio · ${en}`,
  keywords: `psx ps1 playstation cd cdrom audio xa adpcm cdda spu dma dma4 mix capture round 48 r48 ${keywords}`,
  summary: summaryText(summaryDe, summaryEn),
  topic,
});

export const PSX_CD_AUDIO_CATALOG = Object.freeze([
  audioProgram(
    'cd-xa.hex',
    'XA-ADPCM-Dekoder, Subheader-Filter und Kanalwechsel',
    'XA-ADPCM decoder, subheader filter and channel switch',
    'xa adpcm filter setfilter kanal channel stereo mono 37800 18900 capture dma4 sum reference',
    'Spielt XA-ADPCM stereo 37,8 kHz (Datei 1/Kanal 1, LBA0) mit Setfilter, liest die 512-Frame-Summen aus den SPU-Capture-Puffern per DMA4 zurück und vergleicht sie mit der Generator-Referenz; danach Filterwechsel auf Datei 1/Kanal 2 (Mono, LBA4) mit erneuter Referenzprüfung.',
    'Plays XA-ADPCM stereo 37.8 kHz (file 1/channel 1, LBA0) with Setfilter, reads the 512-frame capture-buffer sums back through DMA4 and compares them with the generator reference; then switches the filter to file 1/channel 2 (mono, LBA4) and checks the mono reference.',
  ),
  audioProgram(
    'cd-cdda.hex',
    'CD-DA-Wiedergabe, Mute/Demute und CD-Volumen 80h',
    'CD-DA playback, Mute/Demute and CD volume 80h',
    'cdda audio track raw sector 44100 stereo mute demute capture dma4 sum reference avol',
    'Spielt Track-2-CD-DA ab LBA16 (Setmode 01h, ReadN) mit AVOL/AVOLR 0080h (100 %), vergleicht die Capture-Summen mit der PCM-Referenz des Test-Images, prüft gestrichelte Ausgabe nach Mute (Summen 0) und die Rückkehr zur Referenz nach Demute.',
    'Plays track-2 CD-DA from LBA16 (Setmode 01h, ReadN) with AVOL/AVOLR 0080h (100 %), compares capture sums with the test image PCM reference, checks zero sums after Mute and the return to the reference after Demute.',
  ),
  audioProgram(
    'dma4.hex',
    'DMA-Kanal 4: SPU-RAM-Transfer, Block/Burst und DICR-IRQ',
    'DMA channel 4: SPU RAM transfer, block/burst and DICR IRQ',
    'dma4 channel 4 spu ram tsa block burst bcr madr dicr irq3 spu words readback',
    'DMA4 schreibt 12 Wörter im Blockmodus (BS=4, BA=3, TSA 300h) und 8 Wörter im Burstmodus (TSA 320h) von RAM nach SPU-RAM, liest sie per DMA4 zurück, prüft alle Wörter sowie MADR/BCR, DICR-Flag/Master-Bit und INTC-Quelle 3.',
    'DMA4 writes 12 words in block mode (BS=4, BA=3, TSA 300h) and 8 words in burst mode (TSA 320h) from RAM to SPU RAM, reads them back through DMA4, checks every word plus MADR/BCR, DICR flag/master bit and INTC source 3.',
    'dma',
  ),
]);

export default PSX_CD_AUDIO_CATALOG;
