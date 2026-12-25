// Round 45: catalog entries for the 17 PSX GTE -> GPU pipeline programs in
// tests/psx/programs/3d-*.hex.  They use the same shape as
// frontend/src/rom-catalog.js ({ file, path, group, de, en, keywords, summary,
// topic }); scripts/check-rom-catalog.mjs attaches them for the core CLI check
// (includeGteGpu / CLI default) while the frontend catalog stays unchanged for
// this round (frontend/ is out of scope in Round 45).

const summaryText = (de, en) => Object.freeze({ de, en });

const gteGpuProgram = (file, de, en, keywords, summaryDe, summaryEn) => Object.freeze({
  file,
  path: `psx/programs/${file}`,
  group: 'psx',
  de: `PSX · 3D-Kette · ${de}`,
  en: `PSX · 3D pipeline · ${en}`,
  keywords: `psx ps1 playstation gte gpu cop2 gp0 rtp rtps rtpt nclip 3d 3d-kette pipeline ${keywords} round 45 r45`,
  summary: summaryText(summaryDe, summaryEn),
  topic: '3d',
});

export const PSX_GTE_GPU_CATALOG = Object.freeze([
  gteGpuProgram(
    '3d-flat.hex',
    'Flaches Dreieck aus RTPT (GP0 20h)',
    'flat triangle from RTPT (GP0 20h)',
    'flat flach dreieck triangle 20h 200000ff rtpt sxy0 sxy1 sxy2 sz3 farbe color',
    'RTPT projiziert drei Vertices, MFC2 liest SXY0–SXY2/SZ3/MAC0, dann schreibt der normale GP0-Pfad ein flaches Dreieck (20h) und der Framebuffer wird geprüft.',
    'RTPT projects three vertices, MFC2 reads SXY0–SXY2/SZ3/MAC0, then the normal GP0 path writes a flat triangle (20h) and the framebuffer is checked.',
  ),
  gteGpuProgram(
    '3d-flat-quad.hex',
    'Flaches Quad aus RTPT (GP0 28h)',
    'flat quad from RTPT (GP0 28h)',
    'flat flach quad viereck 28h 2800ff00 rtpt sxy3 sz0 sz1 sz2 sz3',
    'Vier RTPT-Pushes liefern SXY3 und SZ0–SZ3 für ein flaches Quad (28h); Eckwerte, Farbe und Framebuffer-Hash sind belegt.',
    'Four RTPT pushes supply SXY3 and SZ0–SZ3 for a flat quad (28h); corner values, colour and framebuffer hash are verified.',
  ),
  gteGpuProgram(
    '3d-gouraud.hex',
    'Gouraud-Dreieck aus MAC-Farben (GP0 30h)',
    'Gouraud triangle from MAC colours (GP0 30h)',
    'gouraud 30h farbe color mac1 mac2 mac3 mfc2 interpolation sxy',
    'Die GTE-MAC-Register werden per MFC2 zu Farbwörtern aufgebaut und als Gouraud-Dreieck (30h) über die projizierten SXY-Ecken gezeichnet.',
    'The GTE MAC registers are assembled into colour words via MFC2 and drawn as a Gouraud triangle (30h) over the projected SXY corners.',
  ),
  gteGpuProgram(
    '3d-gouraud-quad.hex',
    'Gouraud-Quad aus MAC-Farben (GP0 38h)',
    'Gouraud quad from MAC colours (GP0 38h)',
    'gouraud 38h farbe color quad mac1 mac2 mac3 color3 sxy3',
    'Vier Ecken mit vier Farbwörtern aus MAC1–MAC3 ergeben ein Gouraud-Quad (38h); Zwischenfarben im Framebuffer werden geprüft.',
    'Four corners with four colour words from MAC1–MAC3 form a Gouraud quad (38h); interpolated colours in the framebuffer are checked.',
  ),
  gteGpuProgram(
    '3d-textured.hex',
    'Texturiertes Dreieck (GP0 24h)',
    'textured triangle (GP0 24h)',
    'textured textur 24h uv clut tpage a0 vram upload sxy',
    'Lädt eine 8x8-4-Bit-Textur samt CLUT über GP0-A0h in den VRAM und zeichnet mit SXY und UV-Attributen ein texturiertes Dreieck (24h).',
    'Uploads an 8x8 4-bit texture plus CLUT to VRAM via GP0 A0h and draws a textured triangle (24h) using SXY and UV attributes.',
  ),
  gteGpuProgram(
    '3d-textured-quad.hex',
    'Texturiertes Quad opak und halbtransparent (GP0 2Ch/2Eh)',
    'textured quad opaque and semi-transparent (GP0 2Ch/2Eh)',
    'textured textur quad 2ch 2eh semi transparent halbtransparent stp uv clut',
    'Zwei texturierte Quads (2Ch opak, 2Eh halbtransparent) mit GTE-SXY und UV-Attributen prüfen Texturpfad und STP-Mischung.',
    'Two textured quads (2Ch opaque, 2Eh semi-transparent) with GTE SXY and UV attributes verify the texture path and STP blending.',
  ),
  gteGpuProgram(
    '3d-textured-gouraud.hex',
    'Texturiertes Gouraud-Dreieck (GP0 34h/36h)',
    'textured Gouraud triangle (GP0 34h/36h)',
    'textured gouraud 34h 36h semi transparent farbe color uv mac',
    'Kombiniert texturiertes Dreieck mit Gouraud-Farben aus den MAC-Registern, einmal opak (34h) und einmal halbtransparent (36h).',
    'Combines a textured triangle with Gouraud colours from the MAC registers, once opaque (34h) and once semi-transparent (36h).',
  ),
  gteGpuProgram(
    '3d-textured-gouraud-quad.hex',
    'Texturiertes Gouraud-Quad (GP0 3Ch/3Eh)',
    'textured Gouraud quad (GP0 3Ch/3Eh)',
    'textured gouraud quad 3ch 3eh semi transparent farbe color uv mac sxy3',
    'Texturiertes Gouraud-Quad mit vier GTE-Ecken, Farbe aus MAC1–MAC3, opak (3Ch) und halbtransparent (3Eh).',
    'Textured Gouraud quad with four GTE corners, colours from MAC1–MAC3, opaque (3Ch) and semi-transparent (3Eh).',
  ),
  gteGpuProgram(
    '3d-mac-ir.hex',
    'MAC0–3/IR0–3 und GP0-Puffer über DMA2',
    'MAC0–3/IR0–3 and GP0 buffer via DMA2',
    'mac ir ir0 ir1 ir2 ir3 mac0 mac1 mac2 mac3 mfc2 dma dma2 packet ram 201',
    'Liest MAC0–MAC3 und IR0–IR3, vergrößert die Tiefe über TRZ und baut ein GP0-Dreieck im RAM-Paket, das DMA2-Kanal 2 an die GPU sendet.',
    'Reads MAC0–MAC3 and IR0–IR3, scales depth via TRZ and builds a GP0 triangle in a RAM packet sent to the GPU by DMA2 channel 2.',
  ),
  gteGpuProgram(
    '3d-clip.hex',
    'SX2/SY2-Sättigung und Bildschirm-Clipping',
    'SX2/SY2 saturation and screen clipping',
    'clip clipping sättigung saturation 11-bit 3ff fc00 80006000 sx2 sy2 draw area rand screen edge',
    'Prüft die 11-Bit-Sättigung von SX2/SY2 (positiv 03FFh, negativ FC00h, FLAG 80006000h) und ein Dreieck, das die GPU am Bildschirmrand beschneidet.',
    'Checks 11-bit saturation of SX2/SY2 (positive 03FFh, negative FC00h, FLAG 80006000h) and a triangle clipped by the GPU at the screen edge.',
  ),
  gteGpuProgram(
    '3d-offscreen.hex',
    'Offscreen-Dreieck, GPU clippt alles',
    'offscreen triangle, GPU clips all',
    'offscreen negativ offscreen clip clipping sxy 340 440 390 leer empty background',
    'Negativcheck: RTPT projiziert das Dreieck mit SXY 340/440/390 außerhalb des Schirms, die GPU erhält den GP0-Befehl und verwirft alle Pixel.',
    'Negative check: RTPT projects the triangle with SXY 340/440/390 outside the screen; the GPU receives the GP0 command and rejects all pixels.',
  ),
  gteGpuProgram(
    '3d-backface.hex',
    'NCLIP-Backface-Filter verwirft Dreieck',
    'NCLIP backface filter discards triangle',
    'backface nclip negativ negative mac0 ffffd120 windung winding bltz skip negativcheck',
    'Negativcheck: NCLIP liefert MAC0 = -12000, das Programm verzweigt vor den GP0-Schreibzugriffen und zeichnet nichts.',
    'Negative check: NCLIP returns MAC0 = -12000, the program branches before the GP0 writes and draws nothing.',
  ),
  gteGpuProgram(
    '3d-degenerate.hex',
    'Degenerierte Dreiecke (Fläche 0, doppelte Ecken)',
    'degenerate triangles (zero area, duplicate vertices)',
    'degenerate degeneriert fläche area zero 0 doppelt duplicate ecken vertices nclip mac0',
    'Negativcheck: kollineares Dreieck und Dreieck mit doppelten Ecken erreichen GP0, NCLIP liefert 0, der Rasterizer zeichnet keine Pixel.',
    'Negative check: collinear triangle and triangle with duplicate vertices reach GP0, NCLIP returns 0, the rasteriser draws no pixels.',
  ),
  gteGpuProgram(
    '3d-divide.hex',
    'Division H/SZ3: H=SZ3, H<SZ3, Overflow, Null, negativ',
    'division H/SZ3: H=SZ3, H<SZ3, overflow, zero, negative',
    'divide division h sz3 overflow 80020000 80060000 null zero negativ negative 9f00ef rtps',
    'RTPS-Grenzfälle: H=SZ3, H<SZ3, H>=2*SZ3 (Overflow 9F00EFh, FLAG.17), SZ3=0 und negatives SZ3 (FLAG.18/17); danach zeichnet ein normales Dreieck.',
    'RTPS corner cases: H=SZ3, H<SZ3, H>=2*SZ3 (overflow 9F00EFh, FLAG.17), SZ3=0 and negative SZ3 (FLAG.18/17); afterwards a normal triangle draws.',
  ),
  gteGpuProgram(
    '3d-wrong-tpage.hex',
    'Falsche Texturseite 5 bleibt leer',
    'wrong texture page 5 stays empty',
    'wrong tpage texturseite 5 leer empty uv clut transparent negativcheck',
    'Negativcheck: ein korrektes Texturdreieck auf Seite 0 zeichnet, ein zweites mit tpage 5 liest leeren VRAM und bleibt transparent.',
    'Negative check: a correct textured triangle on page 0 draws, a second with tpage 5 reads empty VRAM and stays transparent.',
  ),
  gteGpuProgram(
    '3d-order-ot.hex',
    'Ordering Table, OTC/DMA6, DMA2-Liste, SZ3-Reihenfolge',
    'ordering table, OTC/DMA6, DMA2 list, SZ3 order',
    'ordering table ot otc dma dma2 dma6 linked list sz3 reihenfolge order tiefe depth slot 11 7 überlappung overlap',
    'Baut über OTC/DMA6 eine Rückwärtsliste mit 16 Slots, hängt zwei GTE-Dreiecke per SZ3 ein (128→Slot 11, 256→Slot 7) und lässt DMA2 das größere SZ3 später zeichnen.',
    'Builds a 16-slot reverse list via OTC/DMA6, inserts two GTE triangles by SZ3 (128→slot 11, 256→slot 7) and lets DMA2 draw the larger SZ3 later.',
  ),
  gteGpuProgram(
    '3d-cube.hex',
    'Rotierender Würfel, 5 Frames, NCLIP und Frame-Hashes',
    'rotating cube, 5 frames, NCLIP and frame hashes',
    'cube würfel rotierend rotating 5 frames rahmen nclip backface hash golden sxy sz3',
    'Rotierender Würfel aus 12 Dreiecken über 5 Frames: GTE-Projektion, NCLIP-Filter, GPU-Zeichnung und ein eigener SHA-256-Frame-Hash pro Frame.',
    'Rotating cube of 12 triangles over 5 frames: GTE projection, NCLIP filter, GPU drawing and one SHA-256 frame hash per frame.',
  ),
]);

export default PSX_GTE_GPU_CATALOG;
