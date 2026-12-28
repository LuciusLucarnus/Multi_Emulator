# Typecheck TODOs (Runde 49)

`npm run typecheck` (`tsc -p tsconfig.json`, TypeScript 5.9.3) prüft `frontend/src/**/*.js` und
`debugger/src/**/*.js`. Diese Dateien tragen in Zeile 1 `// @ts-check`.

## Vorher / Nachher

| Lauf | Dateien | Fehler |
| --- | --- | --- |
| `checkJs: true` global, inkl. importierter `core/*` und `systems/*` | 43 Frontend-/Debugger-Dateien plus Kern | 499 |
| `checkJs: false` global, `// @ts-check` pro Datei | 43 | 331 |
| nach Casts in `_cacheEls` (`app.js`, `debugger-panel.js`) | 43 | 154 |
| nach JSDoc-, `null`- und Property-Fixes | 43 | **0** |

## Warum `checkJs` global aus ist

`checkJs: true` prüft auch alle per `import` erreichten Dateien, also `core/**` und `systems/**`.
`exclude` stoppt das nicht. Diese Kerne gehören nicht zum Umbau dieser Runde (`systems/psx`,
`systems/gb` sind ausdrücklich tabu). Deshalb steht `checkJs: false` in `tsconfig.json` und jede
Frontend-/Debugger-Datei aktiviert die Prüfung mit `// @ts-check`.

## Was noch offen ist

- **Kern-Code bleibt ungeprüft.** `core/**`, `systems/nes`, `systems/sms`, `systems/gb`,
  `systems/psx` haben keine eigene Typprüfung. Ein späterer Lauf mit `checkJs: true` würde dort
  weitere Fehler zeigen (im Probelauf 168 der 499).
- **Import-Typen sind schwach.** Die Frontend-Adapter bekommen Kernobjekte über `any`-Casts an
  den Modulgrenzen (`new Nes(/** @type {any} */ (cartridge))`, `sys.mapper`, `cart` in
  `nes-adapter.js`/`sms-adapter.js`). Sauber wäre eine gemeinsame `.d.ts` für Kernel-Exports.
- **`any`-Cast an DOM-Stellen.** `event.target`, `document.activeElement`,
  `querySelectorAll`-Listen und `screen.orientation` sind in `app.js` und
  `debugger-panel.js` mit `any` gecastet. Das ist Absicht (Browser-Typen sind dort zu eng),
  ließe sich aber mit kleinen Typwächtern ersetzen.
- **Option-JSDoc gelockert.** `sanitizeKeyMap`, `sanitizePadMap`, `sanitizePadMaps`
  (`input.js`, `settings.js`) geben `any` zurück, ebenso `applyOptions` in NES/SMS-Adaptern.
  Die echten Formen stehen in `defaultSettings()` und den Adapter-Konstruktoren.
- **`MockCore`-Optionen.** Konstruktor und `runFrame` in `mock-core.js` nutzen eine
  Union-Annotation für `stopped`; die Zustände sind noch nicht als gemeinsamer Typ definiert.

Ein globales `checkJs: true` wäre erst sinnvoll, wenn die Kernmodule eigene Typen oder
`.d.ts`-Dateien mitbringen.
