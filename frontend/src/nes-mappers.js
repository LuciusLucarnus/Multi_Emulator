// Complete NES mapper table for the searchable mapper dialog and the ROM
// info line. One row per ID (72 IDs, README round 28) with board, notes and
// honest limits. `approximate` marks mappers that are only roughly modelled
// or intentional fallbacks; `limits` lists partial gaps. Pure data + helpers,
// no DOM, so node:test covers it and node can verify it against the core.

const B = (de, en) => Object.freeze({ de, en });

function mapper(id, name, board, note, { approximate = false, limits = null } = {}) {
  const text = (value) => (typeof value === 'string' ? B(value, value) : value);
  return Object.freeze({
    id,
    name,
    board: text(board),
    note: text(note),
    approximate,
    limits: limits ? text(limits) : null,
  });
}

/** All 72 NES mapper IDs from the README, sorted by ID. */
export const NES_MAPPER_TABLE = Object.freeze([
  mapper(0, 'NROM', 'NROM',
    B('Kein Banking: 16/32 KiB PRG, 8 KiB CHR, Header-Mirroring.',
      'No banking: 16/32 KiB PRG, 8 KiB CHR, header mirroring.')),
  mapper(1, 'MMC1', 'MMC1',
    B('Serienregister-Banking, 16-KiB-PRG-Modi, CHR-Bänke, Mirroring, IRQ, 512-KiB-Bit.',
      'Serial-register banking, 16 KiB PRG modes, CHR banks, mirroring, IRQ, 512 KiB bit.'),
    { limits: B('Schreibzugriffe in direkt aufeinanderfolgenden Zyklen und das PRG-RAM-Disable-Bit sind nicht modelliert.',
      'Writes in back-to-back cycles and the PRG RAM disable bit are not modelled.') }),
  mapper(2, 'UxROM', 'UxROM',
    B('16-KiB-PRG-Bänke (letzte fest), 8 KiB CHR-RAM; bewusst minimal.',
      '16 KiB PRG banks (last fixed), 8 KiB CHR RAM; intentionally minimal.'),
    { limits: B('Keine Bus-Conflicts, Bankwerte modulo Bankanzahl.',
      'No bus conflicts, bank values modulo bank count.') }),
  mapper(3, 'CNROM', 'CNROM',
    B('32 KiB PRG fest, 8-KiB-CHR-Bänke; bewusst minimal.',
      '32 KiB PRG fixed, 8 KiB CHR banks; intentionally minimal.'),
    { limits: B('Keine Bus-Conflicts, kein PRG-Bankwechsel.',
      'No bus conflicts, no PRG banking.') }),
  mapper(4, 'MMC3', 'MMC3 / MMC6',
    B('PRG-/CHR-Banking, Mirroring, Scanline-IRQ, PRG-RAM; NES-2.0-Submapper 0–5 inkl. T9552 (Submapper 5, $02-Ordnung), 4-Screen über $A000 Bit 3; MMC6 als Submapper 1.',
      'PRG/CHR banking, mirroring, scanline IRQ, PRG RAM; NES 2.0 submappers 0–5 incl. T9552 (submapper 5, $02 order), 4-screen via $A000 bit 3; MMC6 as submapper 1.'),
    { limits: B('PRG-RAM-Protect ($A001) fehlt; jede A12-Flanke taktet den Zähler (kein A12-Revision-Filter); MMC6 ohne eigene IRQ-Sonderfälle und nicht per CRC aus iNES erkannt.',
      'PRG RAM protect ($A001) is missing; every A12 edge clocks the counter (no A12 revision filter); MMC6 has no separate IRQ special cases and is not detected by CRC in iNES.') }),
  mapper(5, 'MMC5', 'MMC5 / MMC5A',
    B('PRG-/CHR-Banking, ExRAM inkl. Extended Attributes, Vertical Split, Multiplier, Scanline-IRQ, Pulse/PCM; NES-2.0-Submapper 0/1.',
      'PRG/CHR banking, ExRAM incl. extended attributes, vertical split, multiplier, scanline IRQ, pulse/PCM; NES 2.0 submappers 0/1.'),
    {
      approximate: true,
      limits: B('Scanline-IRQ vereinfacht (Scanline-Grenzen, kein A12-Filter); MMC5-Pulsgeneratoren nicht gemischt; $5015 nur Enable-/Status-Bits 0–1; MMC5A-Zusatzregister ($5207–$520A, $5800–$5BFF) und ExRAM-Arbitration fehlen.',
        'Scanline IRQ simplified (scanline boundaries, no A12 filter); MMC5 pulse generators are not mixed; $5015 only enable/status bits 0–1; MMC5A extra registers ($5207–$520A, $5800–$5BFF) and ExRAM arbitration are missing.'),
    }),
  mapper(6, 'MMC3 clone', 'MMC3 clone',
    B('MMC3-Klon mit MMC3-Banking, Mirroring und IRQ.',
      'MMC3 clone with MMC3 banking, mirroring and IRQ.'),
    { limits: B('FFE nicht modelliert.', 'FFE not modelled.') }),
  mapper(7, 'AxROM', 'AxROM',
    B('32-KiB-PRG-Bänke, 8 KiB CHR-RAM, Single-Screen-Mirroring.',
      '32 KiB PRG banks, 8 KiB CHR RAM, single-screen mirroring.'),
    { limits: B('Keine Bus-Conflicts; das 512-KiB-Bit 3 ist nicht modelliert.',
      'No bus conflicts; the 512 KiB bit 3 is not modelled.') }),
  mapper(9, 'MMC2', 'MMC2',
    B('8-KiB-PRG-Bänke, 4-KiB-CHR-Latches über $FD/$FE/$1FD/$1FE, PRG-RAM.',
      '8 KiB PRG banks, 4 KiB CHR latches via $FD/$FE/$1FD/$1FE, PRG RAM.'),
    { limits: B('Four-Screen-Header-Sonderfall nur wie dokumentiert.',
      'Four-screen header special case only as documented.') }),
  mapper(10, 'MMC4', 'MMC4',
    B('8-KiB-PRG-Bänke, CHR-Latches über $0FD8–$0FEF/$1FD8–$1FEF, PRG-RAM.',
      '8 KiB PRG banks, CHR latches via $0FD8–$0FEF/$1FD8–$1FEF, PRG RAM.'),
    { limits: B('CHR-Latches sind auf die vollen Bereiche $0FD8–$0FDF/$0FE8–$0FEF/$1FD8–$1FDF/$1FE8–$1FEF erweitert.',
      'CHR latches are widened to the full ranges $0FD8–$0FDF/$0FE8–$0FEF/$1FD8–$1FDF/$1FE8–$1FEF.') }),
  mapper(11, 'Color Dreams', 'Color Dreams',
    B('32-KiB-PRG-Bänke, 8-KiB-CHR-Bänke, AND-Bus-Conflicts modelliert.',
      '32 KiB PRG banks, 8 KiB CHR banks, AND bus conflicts modelled.'),
    { limits: B('Submapper 0 ist laut NESdev ohne Conflicts, hier bewusst Hardware-kompatibel umgesetzt.',
      'Submapper 0 is conflict-free per NESdev; implemented hardware-compatibly on purpose.') }),
  mapper(15, 'K-1029/K-1030P (100-in-1)', 'K-1029 / K-1030P (100-in-1)',
    B('4 Modi (NROM-256/UNROM/NROM-64/NROM-128), CHR-RAM-Schreibschutz in Modus 0/3, kein PRG-RAM/IRQ; KS7032 ist eigentlich Mapper 142.',
      '4 modes (NROM-256/UNROM/NROM-64/NROM-128), CHR RAM write protection in modes 0/3, no PRG RAM/IRQ; KS7032 is really mapper 142.')),
  mapper(16, 'Bandai FCG', 'Bandai FCG',
    B('CHR-/PRG-Banking, Mirroring, CPU-Zyklus-IRQ, 256-Byte-EEPROM (24C02); NES-2.0-Submapper 0/4/5.',
      'CHR/PRG banking, mirroring, CPU cycle IRQ, 256-byte EEPROM (24C02); NES 2.0 submappers 0/4/5.'),
    { limits: B('Outer-Banking für Datach/153/157 fehlt.',
      'Outer banking for Datach/153/157 is missing.') }),
  mapper(18, 'Jaleco SS88006', 'Jaleco SS88006',
    B('PRG-/CHR-Banking, Mirroring, IRQ, uPD7756-ADPCM ($F003) mit synthetischem Default-Sample-ROM.',
      'PRG/CHR banking, mirroring, IRQ, uPD7756 ADPCM ($F003) with synthetic default sample ROM.')),
  mapper(19, 'Namco 163', 'Namco 163',
    B('PRG-/CHR-Banking, IRQ, 8-Kanal-Wavetable-Audio mit 128 Byte Sound-RAM; NES-2.0-Submapper 1–5.',
      'PRG/CHR banking, IRQ, 8-channel wavetable audio with 128-byte sound RAM; NES 2.0 submappers 1–5.'),
    {
      approximate: true,
      limits: B('Namco-129-Variante (Length-only) nicht separat; Pin-22-Verhalten nur gespeichert; Multiplex-Rauschen der Wandler als gemittelte Kanalausgabe genähert; Expansionsmischung mit zusätzlichen nichtlinearen Termen statt analoger DAC-Schaltung.',
        'Namco 129 length-only variant not separate; pin 22 behaviour only stored; converter multiplex noise approximated as averaged channel output; expansion mix uses extra nonlinear terms instead of an analog DAC circuit.'),
    }),
  mapper(21, 'VRC4a/c', 'VRC2/VRC4',
    B('PRG-/CHR-Banking, Mirroring, PRG-RAM, Cycle-/Scanline-IRQ; VRC4a/c-Wiring.',
      'PRG/CHR banking, mirroring, PRG RAM, cycle/scanline IRQ; VRC4a/c wiring.'),
    {
      approximate: true,
      limits: B('IRQ als CPU-Zyklus-Prescaler angenähert (kein PPU-Dot-genauer A12-/Scanline-Pfad).',
        'IRQ approximated as a CPU cycle prescaler (no PPU dot-exact A12/scanline path).'),
    }),
  mapper(22, 'VRC2a', 'VRC2/VRC4',
    B('CHR >> 1 (max. 128 KiB), kein Latch/IRQ, PRG-Banking, Mirroring.',
      'CHR >> 1 (max. 128 KiB), no latch/IRQ, PRG banking, mirroring.')),
  mapper(23, 'VRC4e/f', 'VRC2/VRC4',
    B('PRG-/CHR-Banking, Mirroring, PRG-RAM, Cycle-/Scanline-IRQ; Varianten VRC4e/f, VRC2b (23.3).',
      'PRG/CHR banking, mirroring, PRG RAM, cycle/scanline IRQ; variants VRC4e/f, VRC2b (23.3).'),
    {
      approximate: true,
      limits: B('IRQ als CPU-Zyklus-Prescaler angenähert (kein PPU-Dot-genauer A12-/Scanline-Pfad).',
        'IRQ approximated as a CPU cycle prescaler (no PPU dot-exact A12/scanline path).'),
    }),
  mapper(24, 'VRC6a', 'VRC6',
    B('PRG-/CHR-Banking, Mirroring, PRG-RAM-Gate, Expansions-Audio (2 Pulse + Sägezahn).',
      'PRG/CHR banking, mirroring, PRG RAM gate, expansion audio (2 pulses + sawtooth).'),
    {
      approximate: true,
      limits: B('IRQ als CPU-Zyklus-Prescaler angenähert; Nametable-ROM-Bit 4 und erweiterte Banking-Modi 1–3 nicht modelliert.',
        'IRQ approximated as a CPU cycle prescaler; nametable ROM bit 4 and extended banking modes 1–3 are not modelled.'),
    }),
  mapper(25, 'VRC4b/d', 'VRC2/VRC4',
    B('PRG-/CHR-Banking, Mirroring, PRG-RAM, Cycle-/Scanline-IRQ; Varianten VRC4b/d, VRC2c (25.3).',
      'PRG/CHR banking, mirroring, PRG RAM, cycle/scanline IRQ; variants VRC4b/d, VRC2c (25.3).'),
    {
      approximate: true,
      limits: B('IRQ als CPU-Zyklus-Prescaler angenähert (kein PPU-Dot-genauer A12-/Scanline-Pfad).',
        'IRQ approximated as a CPU cycle prescaler (no PPU dot-exact A12/scanline path).'),
    }),
  mapper(26, 'VRC6b', 'VRC6',
    B('Wie VRC6a mit VRC6b-Wiring inkl. Expansions-Audio.',
      'Like VRC6a with VRC6b wiring incl. expansion audio.'),
    {
      approximate: true,
      limits: B('IRQ als CPU-Zyklus-Prescaler angenähert; Nametable-ROM-Bit 4 und erweiterte Banking-Modi 1–3 nicht modelliert.',
        'IRQ approximated as a CPU cycle prescaler; nametable ROM bit 4 and extended banking modes 1–3 are not modelled.'),
    }),
  mapper(28, 'Action 53', 'Action 53',
    B('Register-Select $5000–$5FFF, PRG-Outer-Banking (32–256 KiB), 32 KiB CHR-RAM, Mirroring, optionales PRG-RAM; kein IRQ.',
      'Register select $5000–$5FFF, PRG outer banking (32–256 KiB), 32 KiB CHR RAM, mirroring, optional PRG RAM; no IRQ.')),
  mapper(30, 'UNROM 512', 'UNROM 512',
    B('16-KiB-PRG-Bänke (bis 512 KiB), 32 KiB CHR-RAM in vier Bänken, SST39SF040-Flash mit Busy-Timing, NES-2.0-Submapper 0–4.',
      '16 KiB PRG banks (up to 512 KiB), 32 KiB CHR RAM in four banks, SST39SF040 flash with busy timing, NES 2.0 submappers 0–4.')),
  mapper(33, 'Taito TC0190', 'Taito TC0190',
    B('PRG-8-KiB-Banking, CHR 2 KiB/1 KiB, PRG-RAM, Mirroring $8000 Bit 6; kein IRQ.',
      '8 KiB PRG banking, CHR 2 KiB/1 KiB, PRG RAM, mirroring $8000 bit 6; no IRQ.')),
  mapper(34, 'BNROM / NINA-001 / NINA-002', 'BNROM / NINA-001 / NINA-002',
    B('NES-2.0-Submapper 1 = NINA-001/002, 2 = BNROM; iNES-Heuristik über die CHR-Größe.',
      'NES 2.0 submapper 1 = NINA-001/002, 2 = BNROM; iNES heuristic via CHR size.')),
  mapper(37, 'MMC3 Multicart (mapper 37)', 'MMC3 Multicart (SMB + Tetris + Nintendo World Cup)',
    B('MMC3 plus Outer-Register $6000 (QBB): 64/128-KiB-PRG- und 128-KiB-CHR-Fenster, kein PRG-RAM.',
      'MMC3 plus $6000 outer register (QBB): 64/128 KiB PRG and 128 KiB CHR windows, no PRG RAM.')),
  mapper(42, 'FDS conversion', B('FDS-Konvertierung (z. B. Ai Senshi Nicol)', 'FDS conversion (e.g. Ai Senshi Nicol)'),
    B('8-KiB-PRG-Bank bei $6000, letzte 32 KiB fest, CHR-Bank, 15-Bit-Zyklus-IRQ (24576/8192, Periode 32768).',
      '8 KiB PRG bank at $6000, last 32 KiB fixed, CHR bank, 15-bit cycle IRQ (24576/8192, period 32768).')),
  mapper(47, 'MMC3 Multicart (mapper 47)', "MMC3 Multicart (Super Spike V'Ball + Nintendo World Cup)",
    B('MMC3 plus Block-Bit 0 bei $6000: wählt 128-KiB-PRG-/CHR-Blöcke, kein PRG-RAM.',
      'MMC3 plus block bit 0 at $6000: selects 128 KiB PRG/CHR blocks, no PRG RAM.')),
  mapper(48, 'Taito TC0690', 'Taito TC0690',
    B('Taito-Banking wie TC0190 plus A12-IRQ ($C000–$C003); 4-Zyklen-IRQ-Delay.',
      'Taito banking like TC0190 plus A12 IRQ ($C000–$C003); 4-cycle IRQ delay.'),
    { limits: B('NES-2.0-Submapper-Varianten nicht modelliert; 4-Zyklen-Delay laut NESdev (~4 CPU-Zyklen), Mesen nutzt für manche Boards längere Werte.',
      'NES 2.0 submapper variants not modelled; 4-cycle delay per NESdev (~4 CPU cycles), Mesen uses longer values for some boards.') }),
  mapper(64, 'Tengen RAMBO-1', 'Tengen RAMBO-1',
    B('MMC3-artiges Banking, 4-stufiger IRQ-Prescaler, Scanline-/A12- und CPU-Cycle-Modus, 2-/1-KiB-CHR, kein PRG-RAM.',
      'MMC3-style banking, 4-stage IRQ prescaler, scanline/A12 and CPU cycle mode, 2/1 KiB CHR, no PRG RAM.'),
    {
      approximate: true,
      limits: B('M2-Low-Filter über beobachtete A12-Flanken angenähert; Force-Clock von Skull & Crossbones nicht modelliert; Power-On-Werte deterministisch 0.',
        'M2 low filter approximated via observed A12 edges; Skull & Crossbones force-clock not modelled; power-on values deterministically 0.'),
    }),
  mapper(66, 'GxROM', 'GxROM',
    B('32-KiB-PRG- und 8-KiB-CHR-Bänke über $8000; AND-Bus-Conflicts.',
      '32 KiB PRG and 8 KiB CHR banks via $8000; AND bus conflicts.')),
  mapper(67, 'Sunsoft-3', 'Sunsoft-3',
    B('PRG-16-KiB-Bänke, CHR-2-KiB-Register, Mirroring, 16-Bit-CPU-IRQ; kein PRG-RAM.',
      '16 KiB PRG banks, 2 KiB CHR registers, mirroring, 16-bit CPU IRQ; no PRG RAM.')),
  mapper(68, 'Sunsoft-4', 'Sunsoft-4',
    B('PRG-16-KiB-Bänke, WRAM, CHR-2-KiB-Register, CIRAM-/CHR-Nametables; kein IRQ.',
      '16 KiB PRG banks, WRAM, 2 KiB CHR registers, CIRAM/CHR nametables; no IRQ.'),
    { limits: B('Nantettatte!!-Baseball-Submapper 1 (Lizenz-Timer/externes Option-ROM) nicht modelliert.',
      'Nantettatte!! Baseball submapper 1 (license timer/external option ROM) not modelled.') }),
  mapper(69, 'Sunsoft FME-7', 'Sunsoft FME-7',
    B('Command/Parameter $8000/$A000, PRG-/CHR-Banking, Mirroring, 16-Bit-IRQ, 5B-Audio (3 Pulse/Noise) und I/O-Ports $0E/$0F.',
      'Command/parameter $8000/$A000, PRG/CHR banking, mirroring, 16-bit IRQ, 5B audio (3 pulses/noise) and I/O ports $0E/$0F.'),
    {
      approximate: true,
      limits: B('5B-Audio als Analogmodell genähert (log-DAC, ~20-Hz-AC-Kopplung, statische Soft-Knee-Kennlinie, keine Hochpass-/analoge Schaltung).',
        '5B audio approximated as an analog model (log DAC, ~20 Hz AC coupling, static soft-knee curve, no high-pass/analog circuit).'),
    }),
  mapper(71, 'Camerica', 'Camerica',
    B('UNROM-artig mit Fire-Hawk-Mirroring-Latch $9000–$9FFF; kein PRG-RAM.',
      'UNROM-style with Fire-Hawk mirroring latch $9000–$9FFF; no PRG RAM.')),
  mapper(75, 'VRC1', 'Konami VRC1',
    B('Drei 8-KiB-PRG-Register, CHR-High-Bits, H/V-Mirroring; kein IRQ/Audio.',
      'Three 8 KiB PRG registers, CHR high bits, H/V mirroring; no IRQ/audio.')),
  mapper(78, 'Irem', 'Irem 74HC161/74HC32 (Holy Diver/Uchuusen)',
    B('UNROM-/CNROM-Latch mit AND-Bus-Conflict, 16-KiB-PRG- und 8-KiB-CHR-Bänke.',
      'UNROM/CNROM latch with AND bus conflict, 16 KiB PRG and 8 KiB CHR banks.')),
  mapper(79, 'NINA-03/06', 'AVE NINA-03 / NINA-06 / Sachen 3015',
    B('32-KiB-PRG-/8-KiB-CHR-Bänke über $4100-Register, CNROM-Kompatibilitätslatch; kein Bus-Conflict.',
      '32 KiB PRG/8 KiB CHR banks via $4100 registers, CNROM compatibility latch; no bus conflict.')),
  mapper(85, 'VRC7', 'VRC7',
    B('PRG-/CHR-Banking, Mirroring, PRG-RAM-Schutz, VRC-IRQ, 6×2-Operator-FM-Audio (OPLL), 6/42-Zyklen-Schreibsperren.',
      'PRG/CHR banking, mirroring, PRG RAM protect, VRC IRQ, 6×2-operator FM audio (OPLL), 6/42-cycle write locks.'),
    {
      approximate: true,
      limits: B('FM-Audio genähert: lineare Envelopes, einfache Sinus-LFOs; VRC7b spielt ohne Hardware-Resonator weiter Audio.',
        'FM audio approximated: linear envelopes, simple sine LFOs; VRC7b keeps audio on without the hardware resonator.'),
    }),
  mapper(87, 'J87', 'Jaleco J87 / Jfxx',
    B('32 KiB PRG fest, 8-KiB-CHR-Bänke mit getauschter Bit-Reihenfolge; kein PRG-RAM/IRQ.',
      '32 KiB PRG fixed, 8 KiB CHR banks with swapped bit order; no PRG RAM/IRQ.')),
  mapper(89, 'Sunsoft-2 (Sunsoft-3)', B('Sunsoft-2 auf Sunsoft-3', 'Sunsoft-2 on Sunsoft-3'),
    B('16-KiB-PRG-Bänke (letzte fest), 8-KiB-CHR-Bänke, One-Screen-Mirroring, AND-Bus-Conflict.',
      '16 KiB PRG banks (last fixed), 8 KiB CHR banks, one-screen mirroring, AND bus conflict.')),
  mapper(90, 'J.Y. Company ASIC', 'J.Y. Company ASIC (JY-100/JY-120)',
    B('Bis 1 MiB PRG/CHR, 8-/16-/32-KiB-PRG-Modi, Outer-Banking, Mirroring, IRQ aus M2/PPU-A12/PPU-Reads/CPU-Writes, optional 8 KiB PRG-RAM.',
      'Up to 1 MiB PRG/CHR, 8/16/32 KiB PRG modes, outer banking, mirroring, IRQ from M2/PPU A12/PPU reads/CPU writes, optional 8 KiB PRG RAM.'),
    {
      approximate: true,
      limits: B('$C007-Unknown-Modus und Outer-CHR-Bits von $D003 nicht gesondert modelliert; erweitertes Mirroring/ROM-Nametables wie der JY-Jumper unterdrückt.',
        '$C007 unknown mode and outer CHR bits of $D003 are not specially modelled; extended mirroring/ROM nametables are suppressed like the JY jumper.'),
    }),
  mapper(93, 'Sunsoft-2 (Sunsoft-3R)', B('Sunsoft-2 auf Sunsoft-3R', 'Sunsoft-2 on Sunsoft-3R'),
    B('16-KiB-PRG-Bänke (letzte fest), 8-KiB-CHR-RAM mit Enable-Bit, AND-Bus-Conflict.',
      '16 KiB PRG banks (last fixed), 8 KiB CHR RAM with enable bit, AND bus conflict.')),
  mapper(105, 'NES-EVENT', 'NES-EVENT (Nintendo World Championships)',
    B('MMC1-Serienregister, 30-Bit-CPU-Zyklus-Timer (DIP-Schwelle $20000000), zwei PRG-Chips mit Freischaltung, 8 KiB PRG-RAM, 8 KiB CHR-RAM.',
      'MMC1 serial register, 30-bit CPU cycle timer (DIP threshold $20000000), two PRG chips with unlock, 8 KiB PRG RAM, 8 KiB CHR RAM.')),
  mapper(111, 'Cheapocabra', 'Cheapocabra (GTROM)',
    B('32-KiB-PRG-Bänke bis 512 KiB, 32 KiB PPU-RAM (CHR-/Nametable-Seiten, Bonus-RAM $3000–$3EFF), LEDs; kein IRQ.',
      '32 KiB PRG banks up to 512 KiB, 32 KiB PPU RAM (CHR/nametable pages, bonus RAM $3000–$3EFF), LEDs; no IRQ.'),
    { limits: B('CHR-ROM-Variante und SST39SF040-Self-Flash nicht implementiert (CHR-ROM wird mit Fehlermeldung abgelehnt).',
      'CHR ROM variant and SST39SF040 self-flash are not implemented (CHR ROM is rejected with an error).') }),
  mapper(113, 'HES NTD-8', 'HES NTD-8',
    B('32-KiB-PRG-/8-KiB-CHR-Bänke bis 256/128 KiB, Mirroring über $4100; kein PRG-RAM/IRQ.',
      '32 KiB PRG/8 KiB CHR banks up to 256/128 KiB, mirroring via $4100; no PRG RAM/IRQ.')),
  mapper(118, 'TxSROM/TLSROM (mapper 118)', 'TxSROM (TLSROM / TKSROM)',
    B('MMC3; CHR A17 steuert CIRAM A10, $A000 wird ignoriert; TKSROM mit 8 KiB PRG-RAM, TLSROM ohne.',
      'MMC3; CHR A17 drives CIRAM A10, $A000 is ignored; TKSROM with 8 KiB PRG RAM, TLSROM without.')),
  mapper(119, 'TQROM (mapper 119)', 'TQROM',
    B('MMC3; CHR-Bankbit 6 wählt CHR-ROM (1-KiB-Bänke 0–63) oder interne 8 KiB CHR-RAM je Bank.',
      'MMC3; CHR bank bit 6 selects CHR ROM (1 KiB banks 0–63) or internal 8 KiB CHR RAM per bank.')),
  mapper(158, 'Tengen RAMBO-1', 'Tengen RAMBO-1 (800037)',
    B('Wie Mapper 64, aber festes Header-Mirroring; CHR A17 steuert CIRAM A10, PRG-Bits auf 4 begrenzt (128 KiB).',
      'Like mapper 64 but fixed header mirroring; CHR A17 drives CIRAM A10, PRG bits limited to 4 (128 KiB).'),
    {
      approximate: true,
      limits: B('M2-Low-Filter über beobachtete A12-Flanken angenähert; Force-Clock von Skull & Crossbones nicht modelliert; Power-On-Werte deterministisch 0.',
        'M2 low filter approximated via observed A12 edges; Skull & Crossbones force-clock not modelled; power-on values deterministically 0.'),
    }),
  mapper(159, 'Bandai FCG', 'Bandai FCG',
    B('Wie Mapper 16, aber X24C01 mit 128 Byte EEPROM (lz93d50-x24c01).',
      'Like mapper 16 but X24C01 with 128-byte EEPROM (lz93d50-x24c01).'),
    { limits: B('Outer-Banking für Datach/153/157 fehlt.',
      'Outer banking for Datach/153/157 is missing.') }),
  mapper(180, 'UxROM (inverted)', B('invertiertes UxROM (Crazy Climber)', 'inverted UxROM (Crazy Climber)'),
    B('Erste 16 KiB fest bei $8000, schaltbare Bank bei $C000, AND-Bus-Conflict, 8 KiB CHR-RAM/ROM; kein PRG-RAM/IRQ.',
      'First 16 KiB fixed at $8000, switchable bank at $C000, AND bus conflict, 8 KiB CHR RAM/ROM; no PRG RAM/IRQ.')),
  mapper(185, 'CNROM copy protection', B('CNROM mit Kopierschutz', 'CNROM with copy protection'),
    B('32 KiB PRG und 8 KiB CHR fest, AND-Latch; NES-2.0-Submapper 4–7 geben CHR nur bei Latch 0–3 frei, sonst PPU-Open-Bus; iNES-Heuristik mit zwei $FF-Reads.',
      '32 KiB PRG and 8 KiB CHR fixed, AND latch; NES 2.0 submappers 4–7 enable CHR only for latch 0–3, else PPU open bus; iNES heuristic with two $FF reads.')),
  mapper(206, 'Namco 118 (DxROM)', 'Namco 118 / DxROM / Tengen MIMIC-1',
    B('Zwei 8-KiB-PRG-Register, letzte 16 KiB fest; CHR 2 KiB + 1 KiB; kein IRQ/Mirroring-Register; PRG-RAM nur bei Battery/NES-2.0-RAM.',
      'Two 8 KiB PRG registers, last 16 KiB fixed; CHR 2 KiB + 1 KiB; no IRQ/mirroring register; PRG RAM only with battery/NES 2.0 RAM.')),
  mapper(210, 'Namco 175/340', 'Namco 175/340',
    B('NES-2.0-Submapper 1/2; Namco 175 mit optionalem 8-KiB-WRAM, Namco 340 mit Mirroring-Bits; keine Bus-Conflicts.',
      'NES 2.0 submappers 1/2; Namco 175 with optional 8 KiB WRAM, Namco 340 with mirroring bits; no bus conflicts.')),
  mapper(215, 'Sugar Softec UNL-8237', 'Sugar Softec UNL-8237/8237A',
    B('MMC3-Klon mit $5000-Scrambling, kein Namco 340; NES-2.0-Submapper 0/1.',
      'MMC3 clone with $5000 scrambling, not Namco 340; NES 2.0 submappers 0/1.')),
  mapper(232, 'Codemasters Quattro', 'Codemasters Quattro',
    B('PRG-Banking (64–256 KiB), 8 KiB CHR-RAM, festes Mirroring; LICENSE-/CIC-Latch im Save-State; NES-2.0-Submapper 1 = Aladdin Deck Enhancer.',
      'PRG banking (64–256 KiB), 8 KiB CHR RAM, fixed mirroring; LICENSE/CIC latch in save state; NES 2.0 submapper 1 = Aladdin Deck Enhancer.')),
  mapper(240, 'CnE multicart', 'C&E Multicart (Jing Ke Xin Zhuan / Sheng Huo Lie Zhuan)',
    B('Zwei Register-Decodings ($4800/$4100), 32-KiB-PRG-/8-KiB-CHR-Bänke, 8 KiB PRG-RAM; kein IRQ.',
      'Two register decodings ($4800/$4100), 32 KiB PRG/8 KiB CHR banks, 8 KiB PRG RAM; no IRQ.')),
  mapper(241, 'BxROM (WRAM)', B('BxROM-artig mit WRAM', 'BxROM-style with WRAM'),
    B('32-KiB-PRG-Bänke bis 512 KiB, 8 KiB CHR-RAM, 8 KiB PRG-RAM, festes Mirroring; kein IRQ/Bus-Conflict.',
      '32 KiB PRG banks up to 512 KiB, 8 KiB CHR RAM, 8 KiB PRG RAM, fixed mirroring; no IRQ/bus conflict.'),
    {
      approximate: true,
      limits: B('Optionaler LPC-Sprachchip bei $5000–$5FFF nicht modelliert (CPU-Open-Bus).',
        'Optional LPC speech chip at $5000–$5FFF not modelled (CPU open bus).'),
    }),
  mapper(242, 'Address-latch multicart (UNL-43272)', 'Adress-Latch-Multicart (UNL-43272 / ET-113)',
    B('Adress-Latch: UNROM/NROM-128/NROM-256, Outer-/Inner-Banking, Mirroring, optionales PRG-RAM; zweiter 128-KiB-Chip bei 640-KiB-Images; kein IRQ.',
      'Address latch: UNROM/NROM-128/NROM-256, outer/inner banking, mirroring, optional PRG RAM; second 128 KiB chip on 640 KiB images; no IRQ.')),
  mapper(243, 'Sachen SA-020A', 'Sachen SA-020A',
    B('Index-/Datenregister $4100/$4101, 32-KiB-PRG-/8-KiB-CHR-Bänke, vier Nametable-Modi; kein PRG-RAM/IRQ.',
      'Index/data registers $4100/$4101, 32 KiB PRG/8 KiB CHR banks, four nametable modes; no PRG RAM/IRQ.')),
  mapper(244, 'C&E Decathlon', 'C&E Decathlon',
    B('PRG-/CHR-Permutations-LUTs über $8000-Writes; kein PRG-RAM/IRQ/Bus-Conflict.',
      'PRG/CHR permutation LUTs via $8000 writes; no PRG RAM/IRQ/bus conflict.')),
  mapper(245, 'Waixing F003 (mapper 245)', 'Waixing F003',
    B('MMC3-Klon; CHR-A11 als PRG-A19 (512-KiB-Hälfte), CHR-RAM unbanked, MMC3-Standard-PRG-RAM/Mirroring/IRQ.',
      'MMC3 clone; CHR A11 as PRG A19 (512 KiB half), unbanked CHR RAM, standard MMC3 PRG RAM/mirroring/IRQ.')),
  mapper(246, 'C&E G0151-1', 'C&E G0151-1 (Fengshenbang)',
    B('Vier 8-KiB-PRG- und vier 2-KiB-CHR-Fenster, 2 KiB PRG-RAM bei $6800, Reset-Vektor-Bereich erzwingt PRG-A17; kein IRQ.',
      'Four 8 KiB PRG and four 2 KiB CHR windows, 2 KiB PRG RAM at $6800, reset-vector range forces PRG A17; no IRQ.')),
  mapper(247, 'Multicart (undocumented 247)', B('einfache Multicart-Steuerung (undokumentiert)', 'simple multicart control (undocumented)'),
    B('PolyCore-Fallback: Low-Nibble = 32-KiB-PRG-Bank, High-Nibble = 8-KiB-CHR-Bank, 8 KiB PRG-RAM, festes Mirroring.',
      'PolyCore fallback: low nibble = 32 KiB PRG bank, high nibble = 8 KiB CHR bank, 8 KiB PRG RAM, fixed mirroring.'),
    {
      approximate: true,
      limits: B('Kein dokumentiertes Originalboard; NESdev führt Mapper 247 nicht, MAME markiert die Nummer als unbenutzt.',
        'No documented original board; NESdev has no mapper 247 page and MAME marks the number unused.'),
    }),
  mapper(248, 'Multicart (bad mapper 248 alias)', B('einfache Multicart-Steuerung (falsche 115-Zuordnung)', 'simple multicart control (misassigned 115)'),
    B('Gleicher Fallback wie Mapper 247 (Low-Nibble PRG, High-Nibble CHR, 8 KiB PRG-RAM, festes Mirroring).',
      'Same fallback as mapper 247 (low-nibble PRG, high-nibble CHR, 8 KiB PRG RAM, fixed mirroring).'),
    {
      approximate: true,
      limits: B('Falsche Zuordnung zu Mapper 115: echtes Kasheng-SFC/MMC3-Board nicht abgedeckt.',
        'Misassigned to mapper 115: the real Kasheng SFC/MMC3 board is not covered.'),
    }),
  mapper(249, 'T9552 (mapper 249)', 'Waixing T9552',
    B('MMC3 plus T9552-Scrambling in $00-Bankordnung ($5000-Bits 0–2); Mapper 4 Submapper 5 bleibt $02-Ordnung.',
      'MMC3 plus T9552 scrambling in $00 bank order ($5000 bits 0–2); mapper 4 submapper 5 stays in $02 order.')),
  mapper(250, 'Nitra MMC3 (mapper 250)', B('Nitra-Multicart', 'Nitra multicart'),
    B('MMC3-Standard, aber Register mit A10 statt A0 decodiert; Adress-Low-Byte ist der Wert.',
      'Standard MMC3, but registers decoded with A10 instead of A0; the low address byte is the value.')),
  mapper(251, 'GA23C (mapper 251)', B('GA23C (Duplikat von Mapper 45)', 'GA23C (duplicate of mapper 45)'),
    B('MMC3-Klon mit vier sequenziellen Outer-Registern bei $6000 (gerade), Odd-Write setzt zurück; MMC3-Banking/Mirroring/IRQ.',
      'MMC3 clone with four sequential outer registers at $6000 (even), odd write resets; standard MMC3 banking/mirroring/IRQ.')),
  mapper(252, 'VRC4e (Waixing 252)', B('Waixing VRC4e-Klon (CHR-RAM-Seiten 6/7)', 'Waixing VRC4e clone (CHR-RAM pages 6/7)'),
    B('VRC4e-Wiring, 8 KiB PRG-RAM, VRC4-Banking/Mirroring/Zyklus-IRQ; PPU $1800–$1BFF und $1C00–$1FFF sind internes CHR-RAM.',
      'VRC4e wiring, 8 KiB PRG RAM, VRC4 banking/mirroring/cycle IRQ; PPU $1800–$1BFF and $1C00–$1FFF are internal CHR RAM.')),
  mapper(253, 'VRC4e (Waixing 253)', B('Waixing VRC4e-Klon (CHR-RAM-Seiten 4/5)', 'Waixing VRC4e clone (CHR-RAM pages 4/5)'),
    B('Wie 252, aber PPU $1000–$13FF und $1400–$17FF sind internes CHR-RAM.',
      'Like 252, but PPU $1000–$13FF and $1400–$17FF are internal CHR RAM.')),
  mapper(254, 'Pikachu Y2K (mapper 254)', 'BTL Pikachu Y2K',
    B('MMC3; PRG-RAM-Reads XOR mit Maske aus ungeradem $A001–$BFFF bis zum ersten $8000-Write; Maske/Flag im Save-State.',
      'MMC3; PRG RAM reads XOR with mask from odd $A001–$BFFF until the first $8000 write; mask/flag in save state.')),
  mapper(255, '110-in-1 (mapper 225 duplicate)', B('110-in-1 (Duplikat von Mapper 225)', '110-in-1 (duplicate of mapper 225)'),
    B('Adress-Latch $8000–$FFFF: 8-KiB-CHR-Bänke bis 1 MiB, 32-/16-KiB-PRG-Modus, Mirroring; kein PRG-RAM/IRQ.',
      'Address latch $8000–$FFFF: 8 KiB CHR banks up to 1 MiB, 32/16 KiB PRG mode, mirroring; no PRG RAM/IRQ.'),
    {
      approximate: true,
      limits: B("Optionales 74'670-RAM nicht modelliert; der Latch startet deterministisch mit 0.",
        "Optional 74'670 RAM not modelled; the latch starts deterministically at 0."),
    }),
]);

/** Fast lookup by mapper ID. */
export const NES_MAPPER_BY_ID = Object.freeze(
  Object.fromEntries(NES_MAPPER_TABLE.map((row) => [row.id, row])),
);

/** Pick the active-language text of a {de, en} or plain string field. */
export function mapperText(value, lang = 'de') {
  if (!value) return '';
  if (typeof value === 'string') return value;
  const l = lang === 'en' ? 'en' : 'de';
  return value[l] ?? value.de ?? value.en ?? '';
}

/** Status bucket for the mapper table: approximate, partial (limits) or full. */
export function mapperStatus(entry) {
  if (!entry) return 'full';
  if (entry.approximate) return 'approximate';
  return entry.limits ? 'partial' : 'full';
}

/** Number of mappers flagged as only roughly modelled. */
export const APPROXIMATE_MAPPER_COUNT = NES_MAPPER_TABLE.filter((row) => row.approximate).length;

function normalize(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** Search haystack for one mapper row (both languages, ID forms and flags). */
export function mapperHaystack(entry) {
  const parts = [
    String(entry.id),
    `mapper ${entry.id}`,
    `#${entry.id}`,
    entry.name,
    mapperText(entry.board, 'de'),
    mapperText(entry.board, 'en'),
    mapperText(entry.note, 'de'),
    mapperText(entry.note, 'en'),
    mapperText(entry.limits, 'de'),
    mapperText(entry.limits, 'en'),
  ];
  if (entry.approximate) parts.push('grob nachgebildet angenähert fallback approximate approximated roughly modelled');
  if (entry.limits) parts.push('lücken partial limits');
  return normalize(parts.join(' '));
}

export function mapperTokens(query) {
  return normalize(query).trim().split(/\s+/).filter(Boolean);
}

/** Filter the 72-row mapper table by free-text query and optional badge filter. */
export function pickMappers({ query = '', approximateOnly = false } = {}) {
  const tokens = mapperTokens(query);
  const entries = NES_MAPPER_TABLE.filter((entry) => {
    if (approximateOnly && !entry.approximate) return false;
    if (!tokens.length) return true;
    const hay = mapperHaystack(entry);
    return tokens.every((token) => hay.includes(token));
  });
  return {
    query: String(query ?? '').trim(),
    tokens,
    approximateOnly,
    total: NES_MAPPER_TABLE.length,
    matches: entries.length,
    approximateCount: APPROXIMATE_MAPPER_COUNT,
    entries,
  };
}
