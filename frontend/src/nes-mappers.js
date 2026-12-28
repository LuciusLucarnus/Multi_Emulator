// @ts-check
// Complete NES mapper table for the searchable mapper dialog and the ROM
// info line. One row per ID (73 IDs, README round 32) with board, notes and
// honest limits. `approximate` marks mappers that are only roughly modelled;
// `undetermined` marks mapper 247 (not determinable, documented fallback only,
// matching the NES core's 0 approximate mappers); `limits` lists partial gaps
// and documented estimates (round 33: MMC5A pins, analog audio polarity).
// Pure data + helpers, no DOM, so node:test covers it and node can verify it
// against the core.

const B = (de, en) => Object.freeze({ de, en });

function mapper(id, name, board, note, { approximate = false, undetermined = false, limits = null } = {}) {
  const text = (value) => (typeof value === 'string' ? B(value, value) : value);
  return Object.freeze({
    id,
    name,
    board: text(board),
    note: text(note),
    approximate,
    undetermined,
    limits: limits ? text(limits) : null,
  });
}

/** All 73 NES mapper IDs from the README, sorted by ID. */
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
    B('PRG-/CHR-Banking, Mirroring, Scanline-IRQ mit Revisionen A/B/C/MC-ACC über NES-2.0-Submapper (0 = MMC3B, 1 = MMC6, 2 = MMC3C, 3 = MC-ACC, 4 = NEC MMC3A, 5 = T9552), A12-Filter (drei M2-Low-Flanken) und Reload-Lockout, PRG-RAM inkl. Protect ($A001, NES 2.0), T9552 ($02-Ordnung), 4-Screen über $A000 Bit 3.',
      'PRG/CHR banking, mirroring, scanline IRQ with revisions A/B/C/MC-ACC via NES 2.0 submapper (0 = MMC3B, 1 = MMC6, 2 = MMC3C, 3 = MC-ACC, 4 = NEC MMC3A, 5 = T9552), A12 filter (three M2-low samples) and reload lockout, PRG RAM incl. protect ($A001, NES 2.0), T9552 ($02 order), 4-screen via $A000 bit 3.'),
    { limits: B('PRG-RAM-Protect ($A001) und MMC6-PRG-RAM nur bei NES 2.0 (Submapper 1); bei iNES 1.0 bleibt PRG-RAM immer aktiv/beschreibbar und MMC6 wird nicht per CRC erkannt. Der A12-Filter zählt drei CPU-M2-Low-Abtastungen vor einer steigenden A12-Flanke (Sharp/NEC/MMC6), MC-ACC nutzt den ÷8-Fallflanken-Prescaler; Secondary-OAM-/CPU-Zyklus-genaue A12-Taktung ist nicht modelliert; 4-Screen nutzt den 4-KiB-PPU-VRAM.',
      'PRG RAM protect ($A001) and MMC6 PRG RAM only with NES 2.0 (submapper 1); plain iNES 1.0 keeps PRG RAM always enabled/writable and MMC6 is not detected by CRC. The A12 filter counts three CPU M2-low samples before a rising A12 edge (Sharp/NEC/MMC6), MC-ACC uses the ÷8 falling-edge prescaler; secondary-OAM/CPU-cycle-accurate A12 clocking is not modelled; 4-screen uses the 4 KiB PPU VRAM.') }),
  mapper(5, 'MMC5', 'MMC5 / MMC5A',
    B('PRG-/CHR-Banking, ExRAM inkl. Extended Attributes, Vertical Split, Multiplier, Scanline-IRQ, Pulse/PCM; MMC5A (NES-2.0-Submapper 1) mit $5207–$520A-Pins und 16-Bit-CPU-Timer; NES-2.0-Submapper 0/1.',
      'PRG/CHR banking, ExRAM incl. extended attributes, vertical split, multiplier, scanline IRQ, pulse/PCM; MMC5A (NES 2.0 submapper 1) with $5207–$520A pins and 16-bit CPU timer; NES 2.0 submappers 0/1.'),
    {
      limits: B('Scanline-Erkennung snoopt echte PPU-Nametable-Reads (3 gleiche Lesezugriffe + Folge-Read), In-Frame-Clear nach 3 CPU-Zyklen, Reset über $FFFA/$FFFB, $2001 und $2002. Belegt: Audio digital (beide Pulse invertiert mit gemeinsamer APU-Puls-LUT, PCM negativ linear, 255 = −2× DMC-Vollausschlag), Split-Grenze x = 8·T − (SCX & 7) (Coarse-X verschiebt nicht, Fine-X 0–7 Pixel), ExRAM-Regel im Gleichtakt (Modus 0/1 CPU gewinnt, Modus 2/3 PPU gewinnt). Notizen (bewusste Modellgrenzen, kein Fehler): analoges Audio-Filter-/DAC-Netz an Pin 2 nicht modelliert; ExRAM-Sub-Dot-/Gleichtakt-Arbitration nur deterministisches Modell, keine Silizium-Messung; MMC5A-!(M2) nur Strobe-Event (Cycle/Dot), keine Wellenform, externe MMC5A-Board-Verdrahtung unbekannt (Pin-Eingänge Default 0 bzw. setMmc5aPinInputs); MMC5A-Reset-Erkennung nur über detectReset()/Reset, keine automatische M2-Lücken-/AVcc-Erkennung im Betrieb; PRG-RAM als zusammenhängender 64-KiB-Superset statt board-spezifischer Konfiguration.',
        'Scanline detection snoops real PPU nametable reads (three identical reads + following read), in-frame clear after 3 CPU cycles, reset via $FFFA/$FFFB, $2001 and $2002. Documented: digital audio (both pulses inverted on the shared APU pulse LUT, PCM negative linear, 255 = -2× DMC full scale), split boundary x = 8·T − (SCX & 7) (coarse X does not move it, fine X moves it 0–7 pixels), ExRAM same-dot rule (mode 0/1 CPU wins, mode 2/3 PPU wins). Notes (deliberate model limits, not errors): analog audio filter/DAC network at pin 2 not modelled; ExRAM same-dot arbitration is only a deterministic model, not a silicon measurement; MMC5A !(M2) is only a strobe event (cycle/dot), not a waveform, external MMC5A board wiring is unknown (pin inputs default 0 or setMmc5aPinInputs); MMC5A reset detection only via detectReset()/reset, no automatic M2-gap/AVcc detection while running; PRG RAM as a contiguous 64 KiB superset instead of a board-specific configuration.'),
    }),
  mapper(6, 'MMC3 clone', 'MMC3 clone',
    B('MMC3-Klon mit MMC3-Banking, Mirroring und IRQ.',
      'MMC3 clone with MMC3 banking, mirroring and IRQ.'),
    { limits: B('FFE nicht modelliert; A12-Filter und iNES-1.0-PRG-RAM wie bei Mapper 4 (keine Secondary-OAM-/CPU-Zyklus-Genauigkeit, PRG-RAM-Protect nur bei NES 2.0).',
      'FFE not modelled; A12 filter and plain-iNES PRG RAM like mapper 4 (no secondary-OAM/CPU-cycle accuracy, PRG RAM protect only with NES 2.0).') }),
  mapper(7, 'AxROM', 'AxROM',
    B('32-KiB-PRG-Bänke, 8 KiB CHR-RAM, Single-Screen-Mirroring.',
      '32 KiB PRG banks, 8 KiB CHR RAM, single-screen mirroring.'),
    { limits: B('Keine Bus-Conflicts; das 512-KiB-Bit 3 ist nicht modelliert.',
      'No bus conflicts; the 512 KiB bit 3 is not modelled.') }),
  mapper(9, 'MMC2', 'MMC2',
    B('8-KiB-PRG-Bänke, 4-KiB-CHR-Latches über $FD/$FE/$1FD/$1FE, PRG-RAM; Four-Screen-Header bleibt bis zum ersten $F000-Write aktiv.',
      '8 KiB PRG banks, 4 KiB CHR latches via $FD/$FE/$1FD/$1FE, PRG RAM; four-screen header stays active until the first $F000 write.')),
  mapper(10, 'MMC4', 'MMC4',
    B('8-KiB-PRG-Bänke, CHR-Latches über $0FD8–$0FEF/$1FD8–$1FEF, PRG-RAM.',
      '8 KiB PRG banks, CHR latches via $0FD8–$0FEF/$1FD8–$1FEF, PRG RAM.'),
    { limits: B('CHR-Latches sind auf die vollen Bereiche $0FD8–$0FDF/$0FE8–$0FEF/$1FD8–$1FDF/$1FE8–$1FEF erweitert.',
      'CHR latches are widened to the full ranges $0FD8–$0FDF/$0FE8–$0FEF/$1FD8–$1FDF/$1FE8–$1FEF.') }),
  mapper(11, 'Color Dreams', 'Color Dreams',
    B('32-KiB-PRG-Bänke, 8-KiB-CHR-Bänke; NES-2.0-Submapper 2 mit AND-Bus-Conflicts, Submapper 0/1 ohne; iNES 1.0 wie die kommerziellen AND-Boards.',
      '32 KiB PRG banks, 8 KiB CHR banks; NES 2.0 submapper 2 with AND bus conflicts, submappers 0/1 without; plain iNES 1.0 like the commercial AND boards.')),
  mapper(15, 'K-1029/K-1030P (100-in-1)', 'K-1029 / K-1030P (100-in-1)',
    B('4 Modi (NROM-256/UNROM/NROM-64/NROM-128), CHR-RAM-Schreibschutz in Modus 0/3, kein PRG-RAM/IRQ; KS7032 ist eigentlich Mapper 142.',
      '4 modes (NROM-256/UNROM/NROM-64/NROM-128), CHR RAM write protection in modes 0/3, no PRG RAM/IRQ; KS7032 is really mapper 142.'),
    { limits: B('Bus-Conflicts nicht modelliert (das Datenbyte gewinnt).',
      'Bus conflicts are not modelled (the written data byte wins).') }),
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
      limits: B('Pin-22-Pegel über pin22Input/pin22Direction: $5800-Bit7 liest bei $E000.7=0 den Pin-22-Eingang (kommerzielle Boards GND), bei $E000.7=1 immer 0, nie das IRQ-Enable; Sound-Update alle 15 CPU-Zyklen mit $E000.6-Halt und gehaltener serieller Ausgabe (namcoSerial). Grenzen: Namco-129-Variante (Length-only), Pin-44-Debugmodus und Sound-RAM-Lese/DMC-Mehrfachlese-Quirk fehlen; Ausgabe als NESdev-empfohlener Kanaldurchschnitt (namcoMix), kein analoger DAC/Mischer.',
        'Pin 22 level via pin22Input/pin22Direction: $5800 bit 7 reads the pin 22 input when $E000.7=0 (commercial boards tie it to GND) and 0 when $E000.7=1, never the IRQ enable; sound updates every 15 CPU cycles with $E000.6 halt and a held serial output (namcoSerial). Limits: Namco 129 length-only variant, pin 44 debug mode and the sound-RAM-read/DMC multi-read quirk are not modelled; output uses the NESdev-recommended channel average (namcoMix), no analog DAC/mixer.'),
    }),
  mapper(21, 'VRC4a/c', 'VRC2/VRC4',
    B('PRG-/CHR-Banking, Mirroring, PRG-RAM, Cycle-/Scanline-IRQ; VRC4a/c-Wiring; VRC-IRQ CPU-Zyklus-exakt (Prescaler 341, −3 pro Zyklus).',
      'PRG/CHR banking, mirroring, PRG RAM, cycle/scanline IRQ; VRC4a/c wiring; VRC IRQ exact per CPU cycle (prescaler 341, −3 per cycle).'),
    { limits: B('PRG-RAM dekodiert das volle 8-KiB-Fenster $6000–$7FFF statt 2 KiB auf VRC4-Boards.',
      'PRG RAM decodes the full 8 KiB window $6000–$7FFF instead of 2 KiB on VRC4 boards.') }),
  mapper(22, 'VRC2a', 'VRC2/VRC4',
    B('CHR >> 1 (max. 128 KiB), kein Latch/IRQ, PRG-Banking, Mirroring.',
      'CHR >> 1 (max. 128 KiB), no latch/IRQ, PRG banking, mirroring.')),
  mapper(23, 'VRC4e/f', 'VRC2/VRC4',
    B('PRG-/CHR-Banking, Mirroring, PRG-RAM, Cycle-/Scanline-IRQ; Varianten VRC4e/f, VRC2b (23.3); VRC-IRQ CPU-Zyklus-exakt (Prescaler 341, −3 pro Zyklus).',
      'PRG/CHR banking, mirroring, PRG RAM, cycle/scanline IRQ; variants VRC4e/f, VRC2b (23.3); VRC IRQ exact per CPU cycle (prescaler 341, −3 per cycle).'),
    { limits: B('PRG-RAM dekodiert das volle 8-KiB-Fenster $6000–$7FFF statt 2 KiB auf VRC4-Boards.',
      'PRG RAM decodes the full 8 KiB window $6000–$7FFF instead of 2 KiB on VRC4 boards.') }),
  mapper(24, 'VRC6a', 'VRC6',
    B('PRG-/CHR-Banking (Modi 0–3), Mirroring, PRG-RAM-Gate, VRC-IRQ CPU-Zyklus-exakt, Expansions-Audio (2 Pulse + Sägezahn).',
      'PRG/CHR banking (modes 0–3), mirroring, PRG RAM gate, VRC IRQ exact per CPU cycle, expansion audio (2 pulses + sawtooth).'),
    { limits: B('Nametable-ROM-Bit 4 und Nametable-Regeln der Modi 1–3 nicht modelliert; Audio über die APU-Mischkennlinie statt linearer VRC6-DAC-Summe.',
      'Nametable ROM bit 4 and nametable rules of modes 1–3 not modelled; audio uses the APU mixing curve instead of a linear VRC6 DAC sum.') }),
  mapper(25, 'VRC4b/d', 'VRC2/VRC4',
    B('PRG-/CHR-Banking, Mirroring, PRG-RAM, Cycle-/Scanline-IRQ; Varianten VRC4b/d, VRC2c (25.3); VRC-IRQ CPU-Zyklus-exakt (Prescaler 341, −3 pro Zyklus).',
      'PRG/CHR banking, mirroring, PRG RAM, cycle/scanline IRQ; variants VRC4b/d, VRC2c (25.3); VRC IRQ exact per CPU cycle (prescaler 341, −3 per cycle).'),
    { limits: B('PRG-RAM dekodiert das volle 8-KiB-Fenster $6000–$7FFF statt 2 KiB auf VRC4-Boards.',
      'PRG RAM decodes the full 8 KiB window $6000–$7FFF instead of 2 KiB on VRC4 boards.') }),
  mapper(26, 'VRC6b', 'VRC6',
    B('Wie VRC6a mit VRC6b-Wiring inkl. Expansions-Audio und CPU-Zyklus-exaktem VRC-IRQ.',
      'Like VRC6a with VRC6b wiring incl. expansion audio and CPU-cycle-exact VRC IRQ.'),
    { limits: B('Nametable-ROM-Bit 4 und Nametable-Regeln der Modi 1–3 nicht modelliert; Audio über die APU-Mischkennlinie statt linearer VRC6-DAC-Summe.',
      'Nametable ROM bit 4 and nametable rules of modes 1–3 not modelled; audio uses the APU mixing curve instead of a linear VRC6 DAC sum.') }),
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
    { limits: B('16-M2-Low-Filter und CPU-Cycle-Prescaler exakt, aber Force-Clock von Skull & Crossbones nicht modelliert; Power-On-Werte deterministisch 0.',
      '16-M2-low filter and CPU cycle prescaler are exact, but Skull & Crossbones force-clock is not modelled; power-on values deterministically 0.') }),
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
      limits: B('Audio nur bei PRG <= 256 KiB: das 512-KiB-FME-7 hat kein Audio, seine $C000/$E000-Writes werden ignoriert und audioMix/audioLevel bleiben 0; eine 5A (256 KiB, stumm) ist im iNES/NES-2.0-Header nicht vom 5B unterscheidbar, daher bleibt Audio für alle <=256 KiB aktiv. IRQ CPU-Zyklus-exakt, Banking 6 Bit. Grenze: 5B-Verstärker statische Näherung (Log-DAC, ~20 Hz AC-Kopplung, Soft-Knee, 12 Hz Ausgangs-Hochpass); NESdev-Untersuchung zum echten Analogpfad läuft.',
        'Audio only for PRG <= 256 KiB: the 512 KiB FME-7 has no audio, ignores its $C000/$E000 writes and keeps audioMix/audioLevel at 0; a 5A (256 KiB, silent) is indistinguishable from a 5B in iNES/NES 2.0 headers, so audio stays enabled for all <=256 KiB images. IRQ exact per CPU cycle, 6-bit banking. Limit: 5B amplifier is a static approximation (log DAC, ~20 Hz AC coupling, soft knee, 12 Hz output high-pass); NESdev investigation of the real analog path is ongoing.'),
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
    B('PRG-/CHR-Banking, Mirroring, PRG-RAM-Schutz, VRC-IRQ, echter 6×2-Operator-FM-Kern (OPLL-Port nach emu2413 v1.7.1, 15 Built-in- und Custom-Patch, LFOs, $0F-Testregister), 6/42-Zyklen-Schreibsperren.',
      'PRG/CHR banking, mirroring, PRG RAM protect, VRC IRQ, real 6×2-operator FM core (OPLL port from emu2413 v1.7.1, 15 built-in and custom patches, LFOs, $0F test register), 6/42-cycle write locks.'),
    {
      limits: B('VRC7b (NES-2.0-Submapper 1) hat die Sound-Register verdrahtet, aber keinen Resonator: die OPLL wird nie getaktet, audioMix bleibt stumm. Restgrenzen: analoger DAC/Ausgangsmischer und VRC7-Debug-/Rhythmusmodus fehlen ($0E wird nur gespeichert); der 72-Clock-Multiplex-Kanalscan ist als gleichzeitige Mischung der sechs Kanäle modelliert.',
        'VRC7b (NES 2.0 submapper 1) has the sound registers wired but no resonator: the OPLL is never clocked and audioMix stays silent. Remaining limits: analog DAC/output mixer and VRC7 debug/rhythm mode are not modelled ($0E is only stored); the 72-clock multiplex channel scan is modelled as simultaneous mixing of the six channels.'),
    }),
  mapper(87, 'J87', 'Jaleco J87 / Jfxx',
    B('32 KiB PRG fest, 8-KiB-CHR-Bänke mit getauschter Bit-Reihenfolge; kein PRG-RAM/IRQ.',
      '32 KiB PRG fixed, 8 KiB CHR banks with swapped bit order; no PRG RAM/IRQ.')),
  mapper(89, 'Sunsoft-2 (Sunsoft-3)', B('Sunsoft-2 auf Sunsoft-3', 'Sunsoft-2 on Sunsoft-3'),
    B('16-KiB-PRG-Bänke (letzte fest), 8-KiB-CHR-Bänke, One-Screen-Mirroring, AND-Bus-Conflict.',
      '16 KiB PRG banks (last fixed), 8 KiB CHR banks, one-screen mirroring, AND bus conflict.')),
  mapper(90, 'J.Y. Company ASIC', 'J.Y. Company ASIC (JY-100/JY-120)',
    B('Bis 1 MiB PRG/CHR, 8-/16-/32-KiB-PRG-Modi inkl. Modus-3-Spiegelung, Outer-PRG/CHR ($D003) mit 256-/512-KiB-CHR-Modus, MMC4-artige CHR-Latches, Mirroring, IRQ aus M2/PPU-A12/PPU-Reads/CPU-Writes, optional 8 KiB PRG-RAM.',
      'Up to 1 MiB PRG/CHR, 8/16/32 KiB PRG modes incl. mode-3 reversal, outer PRG/CHR ($D003) with 256/512 KiB CHR mode, MMC4-like CHR latches, mirroring, IRQ from M2/PPU A12/PPU reads/CPU writes, optional 8 KiB PRG RAM.'),
    { limits: B('$C007 und Funky-Mode ($C001 Bit 3) werden gespeichert, ihre Wirkung ist auf Hardware unbekannt und nicht modelliert; IRQ-Quelle 2 (PPU-Reads) zählt nur Pattern-Table-Reads, keine Nametable-Reads; ROM-Nametables/Extended Mirroring wie der JY-Jumper unterdrückt.',
      '$C007 and funky mode ($C001 bit 3) are stored, but their hardware effect is unknown and not modelled; IRQ source 2 (PPU reads) counts pattern-table reads only, not nametable reads; ROM nametables/extended mirroring are suppressed like the JY jumper.') }),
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
  mapper(115, 'Kasheng SFC', 'Kasheng SFC-02B/-03/-004',
    B('MMC3-Klon mit Sharp-IRQ; $6000 (NROM-/PRG-A18-Register, MMC3- oder NROM-128/256-Modus), $6001 CHR-A18, $6002 Lotpad-Bits; $6000–$7FFF ist vollständig Register-Mirror (kein PRG-RAM).',
      'MMC3 clone with Sharp IRQ; $6000 (NROM/PRG-A18 register, MMC3 or NROM-128/256 mode), $6001 CHR A18, $6002 solder-pad bits; $6000–$7FFF is entirely register mirrors (no PRG RAM).'),
    { limits: B('A12-Scanline-Zähler wie beim MMC3-Kern: jede A12-Flanke taktet, kein A12-Revision-Filter.',
      'A12 scanline counter like the MMC3 core: every A12 edge clocks, no A12 revision filter.') }),
  mapper(118, 'TxSROM/TLSROM (mapper 118)', 'TxSROM (TLSROM / TKSROM)',
    B('MMC3; CHR A17 steuert CIRAM A10, $A000 wird ignoriert; TKSROM mit 8 KiB PRG-RAM, TLSROM ohne.',
      'MMC3; CHR A17 drives CIRAM A10, $A000 is ignored; TKSROM with 8 KiB PRG RAM, TLSROM without.')),
  mapper(119, 'TQROM (mapper 119)', 'TQROM',
    B('MMC3; CHR-Bankbit 6 wählt CHR-ROM (1-KiB-Bänke 0–63) oder interne 8 KiB CHR-RAM je Bank.',
      'MMC3; CHR bank bit 6 selects CHR ROM (1 KiB banks 0–63) or internal 8 KiB CHR RAM per bank.')),
  mapper(158, 'Tengen RAMBO-1', 'Tengen RAMBO-1 (800037)',
    B('Wie Mapper 64, aber festes Header-Mirroring; CHR A17 steuert CIRAM A10, PRG-Bits auf 4 begrenzt (128 KiB).',
      'Like mapper 64 but fixed header mirroring; CHR A17 drives CIRAM A10, PRG bits limited to 4 (128 KiB).'),
    { limits: B('16-M2-Low-Filter und CPU-Cycle-Prescaler exakt, aber Force-Clock von Skull & Crossbones nicht modelliert; Power-On-Werte deterministisch 0.',
      '16-M2-low filter and CPU cycle prescaler are exact, but Skull & Crossbones force-clock is not modelled; power-on values deterministically 0.') }),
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
      'MMC3 clone with $5000 scrambling, not Namco 340; NES 2.0 submappers 0/1.'),
    { limits: B('Weitere nicht dokumentierte Board-Aliasregister bei $6xxx (über $6000/$6001/$6007 hinaus) nicht modelliert.',
      'Further undocumented board alias registers at $6xxx (beyond $6000/$6001/$6007) are not modelled.') }),
  mapper(232, 'Codemasters Quattro', 'Codemasters Quattro',
    B('PRG-Banking (64–256 KiB), 8 KiB CHR-RAM, festes Mirroring; LICENSE-/CIC-Latch im Save-State; NES-2.0-Submapper 1 = Aladdin Deck Enhancer.',
      'PRG banking (64–256 KiB), 8 KiB CHR RAM, fixed mirroring; LICENSE/CIC latch in save state; NES 2.0 submapper 1 = Aladdin Deck Enhancer.')),
  mapper(240, 'CnE multicart', 'C&E Multicart (Jing Ke Xin Zhuan / Sheng Huo Lie Zhuan)',
    B('Zwei Register-Decodings ($4800/$4100), 32-KiB-PRG-/8-KiB-CHR-Bänke, 8 KiB PRG-RAM; kein IRQ.',
      'Two register decodings ($4800/$4100), 32 KiB PRG/8 KiB CHR banks, 8 KiB PRG RAM; no IRQ.')),
  mapper(241, 'BxROM (WRAM)', B('BxROM-artig mit WRAM', 'BxROM-style with WRAM'),
    B('32-KiB-PRG-Bänke bis 512 KiB, 8 KiB CHR-RAM, 8 KiB PRG-RAM, festes Mirroring; kein IRQ/Bus-Conflict.',
      '32 KiB PRG banks up to 512 KiB, 8 KiB CHR RAM, 8 KiB PRG RAM, fixed mirroring; no IRQ/bus conflict.'),
    { limits: B('Optionaler LPC-Sprachchip bei $5000–$5FFF nicht modelliert (CPU-Open-Bus).',
      'Optional LPC speech chip at $5000–$5FFF not modelled (CPU open bus).') }),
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
  mapper(247, 'Multicart (undocumented 247)', B('nicht bestimmbar / Fallback (undokumentiert)', 'not determinable / fallback (undocumented)'),
    B('PolyCore-Fallback, keine Aussage über echte Mapper-247-ROMs: Low-Nibble = 32-KiB-PRG-Bank, High-Nibble = 8-KiB-CHR-Bank, 8 KiB PRG-RAM, festes Mirroring, kein IRQ.',
      'PolyCore fallback, not a claim about real mapper 247 ROMs: low nibble = 32 KiB PRG bank, high nibble = 8 KiB CHR bank, 8 KiB PRG RAM, fixed mirroring, no IRQ.'),
    {
      undetermined: true,
      limits: B('Nicht bestimmbar: NESdev hat keine Mapper-247-Seite und keinen NES-2.0-Submapper-Eintrag, FCEUX hat die Registrierung auskommentiert, Mesen/MesenCE hat keinen Mapper-247-Code, MAME markiert die Nummer als unbenutzt; keine öffentliche Schaltung, kein Boardname, keine Bankregister-Definition. Der deterministische Fallback (Low-Nibble 32-KiB-PRG, High-Nibble 8-KiB-CHR, 8 KiB PRG-RAM) bleibt bewusst ohne Originalanspruch.',
        'Not determinable: NESdev has no mapper 247 page and no NES 2.0 submapper entry, FCEUX has the registration commented out, Mesen/MesenCE has no mapper 247 code, MAME marks the number unused; no public schematic, board name or bank register definition. The deterministic fallback (low nibble 32 KiB PRG, high nibble 8 KiB CHR, 8 KiB PRG RAM) deliberately makes no claim about original hardware.'),
    }),
  mapper(248, 'Kasheng SFC (mapper 248 alias)', B('Kǎshèng SFC (falsche 115-Zuordnung)', 'Kǎshèng SFC (misassigned 115)'),
    B('Vollständiger Alias von Mapper 115: MMC3-Klon, $6000/$6001-Outer-Register, $6002-Lotpads, kein PRG-RAM.',
      'Full alias of mapper 115: MMC3 clone, $6000/$6001 outer registers, $6002 solder pads, no PRG RAM.'),
    { limits: B('Wie Mapper 115 (kein A12-Revisionsfilter).',
      'Same as mapper 115 (no A12 revision filter).') }),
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
    B('Adress-Latch $8000–$FFFF: 8-KiB-CHR-Bänke bis 1 MiB, 32-/16-KiB-PRG-Modus, Mirroring, 74\'670-RAM (4×4 Bit, $5800–$5803 gespiegelt); kein PRG-RAM/IRQ.',
      'Address latch $8000–$FFFF: 8 KiB CHR banks up to 1 MiB, 32/16 KiB PRG mode, mirroring, 74\'670 RAM (4×4 bits, $5800–$5803 mirrored); no PRG RAM/IRQ.'),
    { limits: B('Der Banking-Latch startet deterministisch mit 0 (auf Hardware zufällig).',
      'The banking latch starts deterministically at 0 (random on hardware).') }),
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

/** Status bucket for the mapper table: approximate, undetermined (fallback), partial (limits) or full. */
export function mapperStatus(entry) {
  if (!entry) return 'full';
  if (entry.approximate) return 'approximate';
  if (entry.undetermined) return 'undetermined';
  return entry.limits ? 'partial' : 'full';
}

/** Number of mappers flagged as only roughly modelled (0: honest after round 32). */
export const APPROXIMATE_MAPPER_COUNT = NES_MAPPER_TABLE.filter((row) => row.approximate).length;

/** Number of mappers without a determinable original board (1: mapper 247 fallback). */
export const UNDETERMINED_MAPPER_COUNT = NES_MAPPER_TABLE.filter((row) => row.undetermined).length;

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
  if (entry.undetermined) parts.push('nicht bestimmbar nicht ermittelbar fallback undetermined not determinable undocumented');
  if (entry.limits) parts.push('lücken partial limits');
  return normalize(parts.join(' '));
}

export function mapperTokens(query) {
  return normalize(query).trim().split(/\s+/).filter(Boolean);
}

/** Filter the 73-row mapper table by free-text query and optional badge filter. */
export function pickMappers({ query = '', approximateOnly = false, undeterminedOnly = false } = {}) {
  const tokens = mapperTokens(query);
  const entries = NES_MAPPER_TABLE.filter((entry) => {
    if (approximateOnly && !entry.approximate) return false;
    if (undeterminedOnly && !entry.undetermined) return false;
    if (!tokens.length) return true;
    const hay = mapperHaystack(entry);
    return tokens.every((token) => hay.includes(token));
  });
  return {
    query: String(query ?? '').trim(),
    tokens,
    approximateOnly,
    undeterminedOnly,
    total: NES_MAPPER_TABLE.length,
    matches: entries.length,
    approximateCount: APPROXIMATE_MAPPER_COUNT,
    undeterminedCount: UNDETERMINED_MAPPER_COUNT,
    entries,
  };
}
