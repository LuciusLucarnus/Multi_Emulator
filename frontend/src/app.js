// @ts-check
// PolyCore frontend controller: wires systems, cores, input, audio, save
// states, the debugger panel and the UI together.

import { SYSTEMS, PHASES, findSystem, allRomExtensions, detectSystemByFilename, resolveRomSystem, DEFAULT_SYSTEM_ID } from './systems.js';
import { computeDisplaySize, formatScale, displayAspect, pixelAspect, parLabel } from './display.js';
import { createCore, coreIdForSystem } from './core-registry.js';
import { buildDemoRom, DEMO_ROM_NAME } from './demo-rom.js';
import {
  InputManager,
  BUTTONS,
  BUTTON_IDS,
  DEFAULT_KEYMAP,
  INPUT_BITS,
  keyLabel,
  padButtonLabel,
} from './input.js';
import { SaveStateStore, SLOT_COUNT, saveStateVersionLabel, saveStateSlotVersion, saveStateMapperBlocks, saveStateCpuBlock, saveStateApuBlock, saveStateSms35Block, isLegacyNesState, mapperBlockLegacy, mapperBlockUnsupported, MMC5_STATE_BLOCK_VERSION, CPU_STATE_BLOCK_VERSION } from './save-states.js';
import { LinkCable, isCgbDoubleSpeedWithDmgPartner } from './link-cable.js';
import { SettingsStore, defaultSettings, sanitizeLastRom } from './settings.js';
import { AudioEngine } from './audio.js';
import { getBrowserStorage } from './storage.js';
import { DebuggerPanel } from '../../debugger/src/debugger-panel.js';
import { hex } from '../../debugger/src/format.js';
import { inspectRom, formatRomInfo } from './rom-info.js';
import { PICKER_ROM_CATALOG, FRONTEND_CD_IMAGE_CATALOG, catalogSummary, catalogEntry, catalogImageEntry } from './rom-catalog.js';
import { psxCdImageForProgram, psxCdImageInfo } from './psx-adapter.js';
import {
  ROM_FILTERS,
  ROM_ACCURACY,
  FILTER_LABEL_KEYS,
  ACCURACY_LABEL_KEYS,
  TOPIC_LABEL_KEYS,
  GROUP_LABEL_KEYS,
  ROM_GROUP_BADGES,
  filterRomCatalog,
  filterCdImages,
  groupCounts,
  romAccuracy,
} from './rom-picker.js';
import { mapperStatus, mapperText, pickMappers } from './nes-mappers.js';
import { sanitizeRewindSeconds, rewindSummary } from './rewind.js';
import { recordingSummary, replaySummary, describeSaveStateError } from './recording.js';
import {
  PAD_SYSTEM_KEYS,
  PAD_SYSTEM_LABELS,
  padSystemKey,
  padMapForSystem,
  systemActionLabel,
  gamepadStatus,
  gamepadListLines,
  gamepadMonitor,
} from './gamepad.js';
import { psxMaskFromInput, isPsxInputCode } from './psx-input.js';
import { perfSummary, percentile } from './perf.js';
import { buildStateFile, parseStateFile, stateFileDownloadName, stateFileErrorText } from './state-file.js';
import { liveStatusFor } from './live-status.js';
import { RumbleController } from './haptics.js';
import {
  normalizeLanguage,
  t,
  formatNumber,
  formatSlotDate,
  shortcutHelpRows,
} from './i18n.js';

const MAX_FILE_BYTES = 64 * 1024 * 1024;
// Round 33: PSX slow-core hint threshold. 57 fps leaves room for 59.94 Hz
// frame-pacing jitter, so the hint only shows when the core is really slow.
const PSX_SLOW_FPS = 57;
// Rolling frame-time samples for the P95 (≈5 s at 60 fps, like the bench window).
const FRAME_TIME_WINDOW = 300;
const DEMO_ROMS = {
  nes: { url: '../tests/roms/polycore-demo.nes', name: 'polycore-demo.nes' },
  gb: { url: '../tests/roms/gb/dmg_basic.gb', name: 'dmg_basic.gb' },
  gbc: { url: '../tests/roms/gb/cgb_basic.gb', name: 'cgb_basic.gb' },
  sms: { url: '../tests/roms/sms/polycore-sms-demo.sms', name: 'polycore-sms-demo.sms' },
  gg: { url: '../tests/roms/sms/polycore-gg-demo.gg', name: 'polycore-gg-demo.gg' },
  // Round 32: PSX foundation demo = alu.hex plain-text test program.
  ps1: { url: '../tests/psx/bins/alu.hex', name: 'alu.hex' },
};

const svg = (body, extra = '') => `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${body}</svg>`;

const ICONS = {
  play: '<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M4.6 3.3l8 4.7-8 4.7z"/></svg>',
  pause: '<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor" aria-hidden="true"><rect x="3.6" y="3" width="3.1" height="10" rx="0.8"/><rect x="9.3" y="3" width="3.1" height="10" rx="0.8"/></svg>',
  step: svg('<path d="M3.5 3.5L10 8l-6.5 4.5z" fill="currentColor" stroke="none"/><path d="M12.5 3.5v9"/>'),
  reset: svg('<path d="M3.1 8a4.9 4.9 0 1 0 1.5-3.6"/><path d="M3 2.7v2.8h2.8"/>'),
  folder: svg('<path d="M2 4.6A1.6 1.6 0 0 1 3.6 3h2.7l1.6 1.8h4.5A1.6 1.6 0 0 1 14 6.4v5A1.6 1.6 0 0 1 12.4 13H3.6A1.6 1.6 0 0 1 2 11.4z"/>'),
  cpu: svg('<rect x="4.6" y="4.6" width="6.8" height="6.8" rx="1.2"/><path d="M6.5 1.9v2.1M9.5 1.9v2.1M6.5 12v2.1M9.5 12v2.1M1.9 6.5h2.1M1.9 9.5h2.1M12 6.5h2.1M12 9.5h2.1"/>'),
  sliders: svg('<path d="M2.5 4.5h5.8M11.9 4.5h1.6M2.5 8h1.8M7.9 8h5.6M2.5 11.5h6.7M12.8 11.5h0.7"/><circle cx="10" cy="4.5" r="1.7"/><circle cx="6" cy="8" r="1.7"/><circle cx="11" cy="11.5" r="1.7"/>'),
  bug: svg('<rect x="4.5" y="5.5" width="7" height="8" rx="3.2"/><path d="M5.5 5.5V4.3a2.5 2.5 0 0 1 5 0v1.2M1.8 8h2.7M11.5 8h2.7M2 12l2.6-1M14 12l-2.6-1M2.4 4.6l2.3 1.3M13.6 4.6l-2.3 1.3"/>'),
  layers: svg('<path d="M8 2.2l5.8 3.1L8 8.4 2.2 5.3z"/><path d="M2.5 8.2L8 11.1l5.5-2.9"/><path d="M2.5 11L8 13.9l5.5-2.9"/>'),
  volume: svg('<path d="M2.5 6.2h2.2L8 3.6v8.8L4.7 9.8H2.5z"/><path d="M10.4 5.8a3.2 3.2 0 0 1 0 4.4M12.4 4a5.8 5.8 0 0 1 0 8"/>'),
  mute: svg('<path d="M2.5 6.2h2.2L8 3.6v8.8L4.7 9.8H2.5z"/><path d="M10.6 6l3.4 4M14 6l-3.4 4"/>'),
  upload: svg('<path d="M8 10.5V2.8M4.8 5.8L8 2.6l3.2 3.2M2.8 10.5v1.7a1.3 1.3 0 0 0 1.3 1.3h7.8a1.3 1.3 0 0 0 1.3-1.3v-1.7"/>'),
  link: svg('<path d="M6.6 9.4l2.8-2.8"/><path d="M7.2 4.4l1.1-1.1a2.5 2.5 0 0 1 3.5 3.5L10.7 7.9"/><path d="M8.8 11.6l-1.1 1.1a2.5 2.5 0 0 1-3.5-3.5l1.1-1.1"/>'),
  close: svg('<path d="M4 4l8 8M12 4l-8 8"/>'),
  fullscreen: svg('<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>'),
  rewind: svg('<path d="M8.2 4.2L4.4 8l3.8 3.8z" fill="currentColor" stroke="none"/><path d="M12.6 4.2L8.8 8l3.8 3.8z" fill="currentColor" stroke="none"/>'),
  record: svg('<circle cx="8" cy="8" r="4.2" fill="currentColor" stroke="none"/>'),
};

// Partner pad buttons in the link cable panel -> frontend input bits.
const LINK_PAD_BITS = {
  up: INPUT_BITS.UP,
  down: INPUT_BITS.DOWN,
  left: INPUT_BITS.LEFT,
  right: INPUT_BITS.RIGHT,
  a: INPUT_BITS.A,
  b: INPUT_BITS.B,
  start: INPUT_BITS.START,
  select: INPUT_BITS.SELECT,
};

// On-screen touch buttons -> frontend input bits.
const TOUCH_BITS = {
  up: INPUT_BITS.UP,
  down: INPUT_BITS.DOWN,
  left: INPUT_BITS.LEFT,
  right: INPUT_BITS.RIGHT,
  a: INPUT_BITS.A,
  b: INPUT_BITS.B,
  start: INPUT_BITS.START,
  select: INPUT_BITS.SELECT,
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function initialDebuggerPreference(settings) {
  if (typeof settings.debuggerOpen === 'boolean') return settings.debuggerOpen;
  return typeof window !== 'undefined' && window.innerWidth >= 1200;
}

class App {
  constructor() {
    this.state = {
      core: null,
      system: null,
      romName: '',
      romBytes: null,
      romSource: 'demo',
      status: 'paused',
      statusDetail: '',
      accumulator: 0,
      fps: 0,
      frameMs: 0,
      coreFps: 0,
      lastFrameMs: 0,
      frameP95Ms: null,
      displaySize: null,
      failedRomInfo: null,
      failedRomName: '',
      cdImage: null,
    };
    this._loadSeq = 0;
    this._fpsCount = 0;
    this._fpsWindowStart = 0;
    this._coreFrameBaseline = null;
    this._coreFrameLatest = null;
    this._lastDebugRefresh = 0;
    this._canvasDirty = false;
    this._brkNotice = null;
    this._brkTimer = null;
    this.audioWarned = false;
    this.link = null;
    this._linkImageData = null;
    this._linkDirty = false;
    this._linkSeq = 0;
    this._linkSlot = 0;
    this._linkLoadSlot = 0;
    this._badSlots = new Set();
    this._rewindSources = new Set();
    this._rewindAccumulator = 0;
    this._rewindWarnedAt = 0;
    this._rewindFrameStamp = 0;
    this._lastRewindUi = 0;
    this._recording = null;
    this._recordingSource = '';
    this._recordingFile = '';
    this._recordingError = '';
    this._replayResult = null;
    this._replayNotified = '';
    this._replayWasActive = false;
    this._lastRecordingUi = 0;
    this._slotErrors = new Map();
    this._slotAlert = null;
    this._frameWorkSum = 0;
    this._frameWorkCount = 0;
    this._frameTimes = [];
    this.haptics = null;
    this._padEditSystem = null;
    this._padNames = null;
    this._lastGamepadPoll = 0;
    this._lastPerfUi = 0;
    this._lastLiveUi = 0;
    this._stateFileAlert = null;
    this._resumeDismissed = false;
  }

  // ------------------------------------------------------------------ init

  init() {
    this.storage = getBrowserStorage();
    this.settingsStore = new SettingsStore(this.storage);
    this.settings = this.settingsStore.get();
    this.stateStore = new SaveStateStore(this.storage);
    this.audio = new AudioEngine({ volume: this.settings.volume, muted: this.settings.muted });

    this._injectIcons();
    this._cacheEls();
    this._populateSystems();
    this._initInput();
    this._initHaptics();
    this._initResize();
    this._initAudioUnlock();
    this._initControlsDialog();
    this._initTouchControls();
    this._initFullscreen();
    this._initRewind();
    this._initRecording();
    this._initPerfOverlay();
    this._initLanguage();
    this._initHelpDialog();
    this._initGamepadStatus();
    this._initDebugger();
    this._initTransport();
    this.link = new LinkCable({ onChange: () => this._syncLinkUi() });
    this._initLink();
    this._initDropZone();
    this._initFilePicker();
    this._initRomPicker();
    this._initResumeHint();
    this._initShortcuts();
    this._applyVolumeUi();
    this._updateStatesCount();
    this._applyLanguage();

    this._setDebuggerOpen(initialDebuggerPreference(this.settings), { persist: false });

    // Let a mouse click on a button drop focus so gameplay keys keep working.
    document.addEventListener('click', (event) => {
      const target = /** @type {any} */ (event.target);
      const btn = target && target.closest ? target.closest('button') : null;
      if (btn && event.detail > 0) btn.blur();
    });

    const startSystem = findSystem(this.settings.system) || findSystem(DEFAULT_SYSTEM_ID);
    const previewRom = new URLSearchParams(window.location.search).get('rom');
    if (previewRom) this._startTestRom(previewRom, 'main');
    else this._loadDemo(startSystem, { toast: false, initial: true });
    this._startLoop();
  }

  _injectIcons() {
    for (const node of /** @type {any[]} */ ([...document.querySelectorAll('[data-icon]')])) {
      const name = node.dataset.icon;
      if (ICONS[name]) node.innerHTML = ICONS[name];
    }
  }

  _cacheEls() {
    /** @type {(id: string) => any} */
    const $ = (id) => document.getElementById(id);
    this.els = {
      workspace: $('workspace'),
      stage: $('stage'),
      stageInner: $('stage-inner'),
      screen: $('screen'),
      fileInput: $('file-input'),
      systemSelect: $('system-select'),
      systemMeta: $('system-meta'),
      romInfo: $('rom-info'),
      openRomBtn: $('open-rom-btn'),
      demoBtn: $('demo-btn'),
      controlsBtn: $('controls-btn'),
      fullscreenBtn: $('fullscreen-btn'),
      touchControls: $('touch-controls'),
      rewindBtn: $('rewind-btn'),
      touchRewindBtn: $('touch-rewind-btn'),
      rewindInfo: $('rewind-info'),
      rewindIndicator: $('rewind-indicator'),
      rewindIndicatorSeconds: $('rewind-indicator-seconds'),
      playPauseBtn: $('play-pause-btn'),
      playRewindBtn: $('play-rewind-btn'),
      playResetBtn: $('play-reset-btn'),
      playRewindInfo: $('play-rewind-info'),
      exitFullscreenBtn: $('exit-fullscreen-btn'),
      playRomName: $('play-rom-name'),
      debugToggle: $('debugger-toggle'),
      dock: $('debugger-dock'),
      dockScrim: $('dock-scrim'),
      playBtn: $('play-btn'),
      playIcon: $('play-icon'),
      stepFrameBtn: $('step-frame-btn'),
      resetBtn: $('reset-btn'),
      statesBtn: $('states-btn'),
      statesPopover: $('shelf-popover'),
      shelfList: $('shelf-list'),
      shelfSystem: $('shelf-system'),
      shelfHint: $('shelf-hint'),
      statesCount: $('states-count'),
      muteBtn: $('mute-btn'),
      muteIcon: $('mute-icon'),
      volumeSlider: $('volume-slider'),
      volumeValue: $('volume-value'),
      psxNotice: $('psx-notice'),
      psxNoticeText: $('psx-notice-text'),
      psxCdImage: $('psx-cd-image'),
      psxFpsHint: $('psx-fps-hint'),
      romPickerBtn: $('rom-picker-btn'),
      romPickerDialog: $('rom-picker-dialog'),
      romPickerClose: $('rom-picker-close'),
      romPickerSub: $('rom-picker-sub'),
      romPickerSearch: $('rom-picker-search'),
      romPickerClear: $('rom-picker-clear'),
      romPickerChips: $('rom-picker-chips'),
      romPickerAccuracy: $('rom-picker-accuracy'),
      romPickerStatus: $('rom-picker-status'),
      romPickerList: $('rom-picker-list'),
      romPickerEmpty: $('rom-picker-empty'),
      romPickerEmptyBody: $('rom-picker-empty-body'),
      romPickerReset: $('rom-picker-reset'),
      romPickerMapperBtn: $('rom-picker-mapper-btn'),
      romPickerR50: $('rom-picker-r50'),
      romPickerTopicBar: $('rom-picker-topic-bar'),
      romPickerTopicToggle: $('rom-picker-topic-toggle'),
      romPickerTopics: $('rom-picker-topics'),
      resumeHint: $('resume-hint'),
      resumeHintMain: $('resume-hint-main'),
      resumeHintText: $('resume-hint-text'),
      resumeHintSystem: $('resume-hint-system'),
      resumeHintClose: $('resume-hint-close'),
      mapperDialog: $('mapper-dialog'),
      mapperClose: $('mapper-close'),
      mapperSub: $('mapper-sub'),
      mapperSearch: $('mapper-search'),
      mapperChips: $('mapper-chips'),
      mapperStatus: $('mapper-status'),
      mapperTableWrap: $('mapper-table-wrap'),
      mapperRows: $('mapper-rows'),
      mapperEmpty: $('mapper-empty'),
      mapperReset: $('mapper-reset'),
      audioMeter: $('audio-meter'),
      audioMeterPeak: $('audio-meter-peak'),
      audioMeterRms: $('audio-meter-rms'),
      audioMeterPeakValue: $('audio-meter-peak-value'),
      audioMeterRmsValue: $('audio-meter-rms-value'),
      romName: $('rom-name'),
      statusbar: $('statusbar'),
      statusText: $('status-text'),
      statusSystem: $('status-system'),
      statusScale: $('status-scale'),
      statusFps: $('status-fps'),
      statusCore: $('status-core'),
      dialog: $('controls-dialog'),
      controlsRows: $('controls-rows'),
      controlsClose: $('controls-close'),
      controlsDone: $('controls-done-btn'),
      controlsReset: $('controls-reset-btn'),
      captureHint: $('capture-hint'),
      captureText: document.querySelector('[data-capture-text]'),
      captureCancel: $('capture-cancel'),
      linkBtn: $('link-btn'),
      linkPanel: $('link-panel'),
      linkStatus: $('link-status'),
      linkHint: $('link-hint'),
      linkMainName: $('link-main-name'),
      linkPartnerName: $('link-partner-name'),
      linkScreen: $('link-screen'),
      linkPad: $('link-pad'),
      linkLoadBtn: $('link-load-btn'),
      linkSameBtn: $('link-same-btn'),
      linkFileInput: $('link-file-input'),
      linkToggleBtn: $('link-toggle-btn'),
      linkStats: $('link-stats'),
      linkResetStatsBtn: $('link-reset-stats'),
      linkRingSize: $('link-ring-size'),
      linkRingNote: $('link-ring-note'),
      linkDelaySlider: $('link-delay-slider'),
      linkDelayValue: $('link-delay-value'),
      linkCoreList: $('link-core-list'),
      linkSpeedHint: $('link-speed-hint'),
      linkPairStats: $('link-pair-stats'),
      optPal: $('opt-pal'),
      optSms1Quirks: $('opt-sms1-quirks'),
      optGhost: $('opt-gg-ghost'),
      optGhostStrength: $('opt-gg-ghost-strength'),
      optGhostStrengthValue: $('opt-gg-ghost-strength-value'),
      opt3dGlasses: $('opt-3d-glasses'),
      optLightgun: $('opt-lightgun'),
      optLightgunX: $('opt-lightgun-x'),
      optLightgunY: $('opt-lightgun-y'),
      optGbSgb: $('opt-gb-sgb'),
      optGbColorCorrection: $('opt-gb-color-correction'),
      optRewindSeconds: $('opt-rewind-seconds'),
      optRewindReplay: $('opt-rewind-replay'),
      recordingBtn: $('recording-btn'),
      recordingBadge: $('recording-badge'),
      recordingInfo: $('recording-info'),
      recordingDialog: $('recording-dialog'),
      recordingClose: $('recording-close'),
      recordingDone: $('recording-done-btn'),
      recordingToggleBtn: $('recording-toggle-btn'),
      recordingToggleLabel: $('recording-toggle-label'),
      recordingDownloadBtn: $('recording-download-btn'),
      recordingLoadBtn: $('recording-load-btn'),
      recordingFileInput: $('recording-file-input'),
      recordingPlayBtn: $('recording-play-btn'),
      recordingStopPlayBtn: $('recording-stop-play-btn'),
      recordingStatus: $('recording-status'),
      recordingMeta: $('recording-meta'),
      recordingResult: $('recording-result'),
      recordingResultDetail: $('recording-result-detail'),
      recordingError: $('recording-error'),
      shelfAlert: $('shelf-alert'),
      stateExportBtn: $('state-export-btn'),
      stateImportBtn: $('state-import-btn'),
      stateFileInput: $('state-file-input'),
      stateFileAlert: $('state-file-alert'),
      statusLive: $('status-live'),
      statusLiveSep: $('status-live-sep'),
      gamepadStatus: $('gamepad-status'),
      gamepadList: $('gamepad-list'),
      gamepadMonitor: $('gamepad-monitor'),
      padSystemNote: $('pad-system-note'),
      padSystemButtons: document.querySelector('.pad-system-buttons'),
      optPadDeadzone: $('opt-pad-deadzone'),
      optPadDeadzoneValue: $('opt-pad-deadzone-value'),
      optRumble: $('opt-rumble'),
      optPerfOverlay: $('opt-perf-overlay'),
      perfOverlay: $('perf-overlay'),
      perfFps: $('perf-fps'),
      perfFrameTime: $('perf-frame-time'),
      perfP95: $('perf-p95'),
      perfCoreFps: $('perf-core-fps'),
      perfLastFrame: $('perf-last-frame'),
      perfRewind: $('perf-rewind'),
      perfBudgetHint: $('perf-budget-hint'),
      playPerfBtn: $('play-perf-btn'),
      statusGamepad: $('status-gamepad'),
      langSwitch: $('lang-switch'),
      helpBtn: $('help-btn'),
      helpDialog: $('help-dialog'),
      helpClose: $('help-close'),
      helpDone: $('help-done-btn'),
      helpTitle: $('help-title'),
      helpSub: $('help-sub'),
      helpRows: $('help-rows'),
      helpColKey: $('help-col-key'),
      helpColAction: $('help-col-action'),
      helpSlotNote: $('help-slot-note'),
      helpOpenHint: $('help-open-hint'),
      toasts: $('toasts'),
    };
    this.canvas = this.els.screen;
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.linkCtx = this.els.linkScreen ? this.els.linkScreen.getContext('2d', { alpha: false }) : null;
  }

  _lang() {
    return normalizeLanguage(this.settings && this.settings.language);
  }

  _t(key, vars = null) {
    return t(this._lang(), key, vars);
  }

  _populateSystems() {
    const select = this.els.systemSelect;
    this._renderSystemOptions();
    if (select) {
      select.value = this.settings.system;
      select.addEventListener('change', () => this._onSystemChange(select.value));
    }
  }

  /** Fill the system picker in the active language (keeps the current selection). */
  _renderSystemOptions() {
    const select = this.els && this.els.systemSelect;
    if (!select) return;
    const lang = this._lang();
    let html = '';
    for (const phase of PHASES) {
      const items = SYSTEMS.filter((s) => s.phase === phase.id);
      if (!items.length) continue;
      const phaseKey = `phase.${phase.id}`;
      const phaseText = t(lang, phaseKey);
      html += `<optgroup label="${escapeHtml(phaseText === phaseKey ? phase.label : phaseText)}">`;
      for (const s of items) {
        const kind = t(lang, coreIdForSystem(s.id) === 'mock' ? 'system.kindDemo' : 'system.kindReal');
        html += `<option value="${s.id}">${escapeHtml(s.shortName)} · ${escapeHtml(kind)} — ${escapeHtml(s.name)}</option>`;
      }
      html += '</optgroup>';
    }
    select.innerHTML = html;
    select.value = this._activeSystemId();
  }

  _activeSystemId() {
    return (this.state && this.state.system && this.state.system.id)
      || (this.settings && this.settings.system)
      || DEFAULT_SYSTEM_ID;
  }

  _activePadSystemKey() {
    return padSystemKey(this._activeSystemId());
  }

  _activePadMap() {
    return padMapForSystem(this.settings, this._activeSystemId());
  }

  /** System whose pad map the dialog edits (falls back to the active console). */
  _editPadKey() {
    return this._padEditSystem || this._activePadSystemKey();
  }

  _editPadMap() {
    const key = this._editPadKey();
    return key && this.settings.padMaps && this.settings.padMaps[key]
      ? this.settings.padMaps[key]
      : this.settings.padMap;
  }

  _initInput() {
    this.input = new InputManager({
      keyMap: this.settings.keyMap,
      padMap: this._activePadMap(),
      deadzone: this.settings.padDeadzone,
      onChange: () => this._persistInputMaps(),
      extraKeyCheck: (code) => this._activeSystemId() === 'ps1' && isPsxInputCode(code),
    });
  }

  /**
   * Round 34: PSX uses its own fixed keyboard/Gamepad API plan (arrows/WASD,
   * Enter/Space, X/O/V/T; standard Gamepad buttons/left stick) while the other
   * cores keep the configurable NES/GB/SMS maps. Inputs are only pad register
   * state; the PSX SIO0 only transfers bytes while Select (JOY_CTRL.1) is on.
   */
  _frameInputMask() {
    if (!this.input) return 0;
    const core = this.state.core;
    const isPsx = !!(core && core.coreInfo && core.coreInfo.id === 'psx');
    if (!isPsx) return this.input.getMask();
    if (this.input.capturing) return 0;
    return psxMaskFromInput({
      codes: this.input.codesDown,
      touchMask: this.input.touchMask,
      gamepad: typeof this.input.pollGamepads === 'function' ? this.input.pollGamepads() : null,
      deadzone: this.input.deadzone,
    });
  }

  _initHaptics() {
    this.haptics = new RumbleController({
      enabled: this.settings.rumbleEnabled !== false,
      getPads: () => (this.input && typeof this.input.rawGamepads === 'function' ? this.input.rawGamepads() : []),
      getNavigator: () => (typeof navigator !== 'undefined' ? navigator : null),
    });
  }

  _rumbleInfo() {
    const core = this.state.core;
    if (!core || typeof core.getRumbleInfo !== 'function') return null;
    if (this.state.system && this.state.system.id !== 'gb' && this.state.system.id !== 'gbc') return null;
    try {
      return core.getRumbleInfo();
    } catch {
      return null;
    }
  }

  /** New core / reset: adopt the core's current rumble counter without feedback. */
  _resetRumble() {
    if (!this.haptics) return;
    const info = this._rumbleInfo();
    this.haptics.reset(info ? { events: info.events, active: info.active } : { events: 0, active: false });
  }

  /** Poll the GB core's real rumble transitions; feedback only when events changed. */
  _pollRumble() {
    if (!this.haptics) return;
    const info = this._rumbleInfo();
    if (!info || !info.supported) return;
    if (this.state.status !== 'running') this.haptics.sync(info);
    else this.haptics.update(info);
  }

  _persistInputMaps() {
    const key = this._editPadKey();
    const patch = { keyMap: { ...this.input.keyMap } };
    if (PAD_SYSTEM_KEYS.includes(key)) {
      patch.padMaps = { ...this.settings.padMaps, [key]: { ...this.input.padMap } };
    } else {
      patch.padMap = { ...this.input.padMap };
    }
    this.settings = this.settingsStore.update(patch);
  }

  /** Point live input at the active console's pad map (or the map being edited in the dialog). */
  _syncInputPadMap() {
    if (!this.input) return;
    if (this.els && this.els.dialog && this.els.dialog.open && this._padEditSystem) {
      this.input.setPadMap(this.settings.padMaps[this._padEditSystem], { notify: false });
      return;
    }
    this.input.setPadMap(this._activePadMap(), { notify: false });
  }

  _switchPadSystem(key) {
    if (!PAD_SYSTEM_KEYS.includes(key)) return;
    this._padEditSystem = key;
    this.input.cancelCapture();
    this.input.setPadMap(this.settings.padMaps[key], { notify: false });
    this._renderControls();
    this._updateGamepadState({ announce: false });
  }

  _syncPadSystemUi() {
    const e = this.els;
    if (!e || !e.padSystemButtons) return;
    const key = this._editPadKey() || 'nes';
    for (const btn of /** @type {any[]} */ ([...e.padSystemButtons.querySelectorAll('[data-pad-system]')])) {
      const active = btn.dataset.padSystem === key;
      btn.setAttribute('aria-pressed', String(active));
      btn.classList.toggle('is-active', active);
    }
    if (e.padSystemNote) e.padSystemNote.textContent = this._t('controls.padNote', { system: PAD_SYSTEM_LABELS[key] || key });
  }

  _initResize() {
    const relayout = () => this._layoutCanvas();
    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(relayout);
      this._resizeObserver.observe(this.els.stageInner);
    }
    window.addEventListener('resize', relayout);
  }

  _initAudioUnlock() {
    const unlock = () => {
      this.audio.unlock();
    };
    window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
    window.addEventListener('keydown', unlock, { capture: true, passive: true });
  }

  _initDropZone() {
    let depth = 0;
    const hasFiles = (event) => event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files');
    window.addEventListener('dragenter', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth += 1;
      document.body.classList.add('is-dragging');
    });
    window.addEventListener('dragover', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (event) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) document.body.classList.remove('is-dragging');
    });
    window.addEventListener('drop', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      document.body.classList.remove('is-dragging');
      const file = event.dataTransfer.files && event.dataTransfer.files[0];
      if (file) this._handleFile(file);
    });
  }

  _initFilePicker() {
    this.els.fileInput.accept = allRomExtensions().join(',');
    this.els.openRomBtn.addEventListener('click', () => this.els.fileInput.click());
    this.els.demoBtn.addEventListener('click', () => {
      const system = this.state.system || findSystem(this.settings.system) || findSystem(DEFAULT_SYSTEM_ID);
      this._loadDemo(system, { toast: true });
    });
    this.els.fileInput.addEventListener('change', () => {
      const file = this.els.fileInput.files && this.els.fileInput.files[0];
      this.els.fileInput.value = '';
      if (file) this._handleFile(file);
    });
  }

  /** Round 47: picker filter choices persisted in settings (reload-safe). */
  _pickerStateFromSettings() {
    const s = this.settings || {};
    return {
      query: '',
      filter: s.pickerFilter || 'all',
      accuracy: s.pickerAccuracy || 'all',
      topic: s.pickerTopic || 'all',
      includeRound50: s.pickerIncludeRound50 !== false,
    };
  }

  _closeTopicPanel() {
    const e = this.els;
    if (e.romPickerTopics) e.romPickerTopics.hidden = true;
    if (e.romPickerTopicToggle) e.romPickerTopicToggle.setAttribute('aria-expanded', 'false');
  }

  _initRomPicker() {
    const e = this.els;
    this._romPickerState = this._pickerStateFromSettings();
    this._mapperState = { query: '', filter: 'all' };
    if (e.romPickerBtn && e.romPickerDialog) {
      e.romPickerBtn.setAttribute('aria-expanded', 'false');
      e.romPickerBtn.addEventListener('click', () => this._openRomPicker());
      e.romPickerClose?.addEventListener('click', () => this._closeDialog(e.romPickerDialog));
      e.romPickerDialog.addEventListener('click', (event) => {
        if (event.target === e.romPickerDialog) this._closeDialog(e.romPickerDialog);
      });
      e.romPickerDialog.addEventListener('close', () => {
        e.romPickerBtn.setAttribute('aria-expanded', 'false');
        this._closeTopicPanel();
        if (!e.mapperDialog || !e.mapperDialog.open) e.romPickerBtn.focus?.();
      });
      e.romPickerSearch?.addEventListener('input', () => {
        this._romPickerState.query = e.romPickerSearch.value;
        this._renderRomPicker();
      });
      e.romPickerSearch?.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown' || event.key === 'Enter') {
          const first = e.romPickerList?.querySelector('.rom-option');
          if (!first) return;
          event.preventDefault();
          if (event.key === 'Enter') first.click();
          else first.focus();
        } else if (event.key === 'Escape' && e.romPickerSearch.value) {
          event.preventDefault();
          this._romPickerState.query = '';
          e.romPickerSearch.value = '';
          this._renderRomPicker();
          e.romPickerSearch.focus();
        }
      });
      e.romPickerClear?.addEventListener('click', () => {
        this._romPickerState.query = '';
        this._renderRomPicker();
        e.romPickerSearch?.focus();
      });
      e.romPickerChips?.addEventListener('click', (event) => {
        const chip = event.target.closest('[data-filter]');
        if (!chip) return;
        this._romPickerState.filter = chip.dataset.filter;
        this._setSetting({ pickerFilter: this._romPickerState.filter });
        this._renderRomPicker();
        e.romPickerChips.querySelector(`[data-filter="${this._romPickerState.filter}"]`)?.focus();
      });
      e.romPickerChips?.addEventListener('keydown', (event) => this._handleChipKeys(event));
      e.romPickerAccuracy?.addEventListener('click', (event) => {
        const chip = event.target.closest('[data-accuracy]');
        if (!chip) return;
        this._romPickerState.accuracy = chip.dataset.accuracy;
        this._setSetting({ pickerAccuracy: this._romPickerState.accuracy });
        this._renderRomPicker();
        e.romPickerAccuracy.querySelector(`[data-accuracy="${this._romPickerState.accuracy}"]`)?.focus();
      });
      e.romPickerAccuracy?.addEventListener('keydown', (event) => this._handleChipKeys(event));
      e.romPickerR50?.addEventListener('change', () => {
        this._romPickerState.includeRound50 = !!e.romPickerR50.checked;
        this._setSetting({ pickerIncludeRound50: this._romPickerState.includeRound50 });
        this._renderRomPicker();
      });
      e.romPickerTopicToggle?.addEventListener('click', () => {
        const panel = e.romPickerTopics;
        if (!panel) return;
        const open = panel.hidden;
        panel.hidden = !open;
        e.romPickerTopicToggle.setAttribute('aria-expanded', String(open));
        if (open) panel.querySelector('.rom-picker-chip')?.focus();
      });
      e.romPickerTopics?.addEventListener('click', (event) => {
        const chip = event.target.closest('[data-topic]');
        if (!chip) return;
        this._romPickerState.topic = chip.dataset.topic;
        this._setSetting({ pickerTopic: this._romPickerState.topic });
        this._closeTopicPanel();
        this._renderRomPicker();
        e.romPickerTopicToggle?.focus();
      });
      e.romPickerTopics?.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          this._closeTopicPanel();
          e.romPickerTopicToggle?.focus();
        }
      });
      e.romPickerTopicBar?.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && e.romPickerTopics && !e.romPickerTopics.hidden) {
          event.preventDefault();
          this._closeTopicPanel();
          e.romPickerTopicToggle?.focus();
        }
      });
      document.addEventListener('pointerdown', (event) => {
        if (!e.romPickerTopicBar || !e.romPickerTopics || e.romPickerTopics.hidden) return;
        if (!e.romPickerTopicBar.contains(event.target)) this._closeTopicPanel();
      });
      e.romPickerList?.addEventListener('click', (event) => {
        const fav = event.target.closest('.rom-fav');
        if (fav) {
          this._toggleFavorite(fav.dataset.fav);
          return;
        }
        const option = event.target.closest('.rom-option');
        if (!option) return;
        const imageFile = option.dataset.image;
        const file = option.dataset.rom;
        this._closeDialog(e.romPickerDialog);
        if (imageFile) this._onCdImagePick(imageFile);
        else if (file) this._startTestRom(file, 'main');
      });
      e.romPickerList?.addEventListener('keydown', (event) => {
        const option = event.target.closest?.('.rom-option');
        if (!option) return;
        const options = [...e.romPickerList.querySelectorAll('.rom-option')];
        const index = options.indexOf(option);
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          options[Math.min(options.length - 1, index + 1)]?.focus();
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          if (index > 0) options[index - 1].focus();
          else e.romPickerSearch?.focus();
        } else if (event.key === 'Home') {
          event.preventDefault();
          options[0]?.focus();
        } else if (event.key === 'End') {
          event.preventDefault();
          options[options.length - 1]?.focus();
        }
      });
      e.romPickerReset?.addEventListener('click', () => {
        this._romPickerState.query = '';
        this._romPickerState.filter = 'all';
        this._romPickerState.accuracy = 'all';
        this._romPickerState.topic = 'all';
        this._romPickerState.includeRound50 = true;
        this._setSetting({ pickerFilter: 'all', pickerAccuracy: 'all', pickerTopic: 'all', pickerIncludeRound50: true });
        this._closeTopicPanel();
        this._renderRomPicker();
        e.romPickerSearch?.focus();
      });
      e.romPickerMapperBtn?.addEventListener('click', () => this._openMapperDialog());
    }
    if (e.mapperDialog) {
      e.mapperClose?.addEventListener('click', () => this._closeDialog(e.mapperDialog));
      e.mapperDialog.addEventListener('click', (event) => {
        if (event.target === e.mapperDialog) this._closeDialog(e.mapperDialog);
      });
      e.mapperDialog.addEventListener('close', () => {
        if (e.romPickerDialog?.open) e.romPickerMapperBtn?.focus();
        else e.romPickerBtn?.focus();
      });
      e.mapperSearch?.addEventListener('input', () => {
        this._mapperState.query = e.mapperSearch.value;
        this._renderMapperTable();
      });
      e.mapperSearch?.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && e.mapperSearch.value) {
          event.preventDefault();
          this._mapperState.query = '';
          e.mapperSearch.value = '';
          this._renderMapperTable();
          e.mapperSearch.focus();
        }
      });
      e.mapperChips?.addEventListener('click', (event) => {
        const chip = event.target.closest('[data-status]');
        if (!chip) return;
        this._mapperState.filter = chip.dataset.status;
        this._renderMapperTable();
        e.mapperChips.querySelector(`[data-status="${this._mapperState.filter}"]`)?.focus();
      });
      e.mapperChips?.addEventListener('keydown', (event) => this._handleChipKeys(event));
      e.mapperReset?.addEventListener('click', () => {
        this._mapperState.query = '';
        this._mapperState.filter = 'all';
        this._renderMapperTable();
        e.mapperSearch?.focus();
      });
    }
    this._renderRomPicker();
    this._renderMapperTable();
  }

  _initResumeHint() {
    const e = this.els;
    if (!e || !e.resumeHint) return;
    e.resumeHintMain?.addEventListener('click', () => this._resumeLastRom());
    e.resumeHintClose?.addEventListener('click', () => this._dismissResumeHint());
    this._renderResumeHint();
  }

  _renderResumeHint() {
    const e = this.els;
    if (!e || !e.resumeHint) return;
    const last = this.settings && this.settings.lastRom;
    if (!last || this._resumeDismissed) {
      e.resumeHint.hidden = true;
      document.body.classList.remove('has-resume-hint');
      return;
    }
    const lang = this._lang();
    const sys = findSystem(last.system);
    const systemLabel = sys ? sys.shortName : last.system;
    const isFile = last.kind === 'file';
    if (e.resumeHintText) {
      e.resumeHintText.textContent = t(lang, isFile ? 'resume.openLast' : 'resume.continue', { name: last.name });
    }
    if (e.resumeHintSystem) e.resumeHintSystem.textContent = systemLabel;
    if (e.resumeHintMain) {
      const aria = t(lang, isFile ? 'resume.fileAria' : 'resume.aria', { name: last.name, system: systemLabel });
      e.resumeHintMain.setAttribute('aria-label', aria);
      e.resumeHintMain.title = isFile
        ? t(lang, 'resume.fileTitle', { name: last.name, system: systemLabel })
        : aria;
    }
    e.resumeHint.hidden = false;
    document.body.classList.add('has-resume-hint');
  }

  _dismissResumeHint() {
    this._resumeDismissed = true;
    this._renderResumeHint();
  }

  async _resumeLastRom() {
    const last = this.settings && this.settings.lastRom;
    if (!last) return;
    if (last.kind === 'file') {
      this._dismissResumeHint();
      this.els.fileInput?.click();
      return;
    }
    if (!last.file) return;
    this._dismissResumeHint();
    const ok = await this._startTestRom(last.file, 'main');
    if (!ok) {
      this._resumeDismissed = false;
      this._renderResumeHint();
    }
  }

  _rememberLastRom({ kind, file = '' }) {
    const sys = this.state.system;
    if (!sys) return;
    const entry = sanitizeLastRom({
      kind,
      system: sys.id,
      name: this.state.romName,
      file: kind === 'test' ? (file || this.state.romName) : undefined,
    });
    if (!entry) return;
    this._resumeDismissed = true;
    this._setSetting({ lastRom: entry });
    this._renderResumeHint();
  }

  _closeDialog(dialog) {
    if (dialog && dialog.open) dialog.close();
  }

  _toggleFavorite(path) {
    const e = this.els;
    if (!e || !path) return;
    const current = Array.isArray(this.settings.favorites) ? this.settings.favorites : [];
    const next = current.includes(path) ? current.filter((item) => item !== path) : [...current, path];
    this._setSetting({ favorites: next });
    this._renderRomPicker();
    const stars = e.romPickerList ? [...e.romPickerList.querySelectorAll('.rom-fav')] : [];
    const same = stars.find((btn) => btn.dataset.fav === path);
    if (same) same.focus();
    else e.romPickerSearch?.focus();
  }

  _openRomPicker() {
    const e = this.els;
    const dlg = e && e.romPickerDialog;
    if (!dlg || dlg.open) return;
    this.input?.cancelCapture?.();
    if (e.statesPopover && !e.statesPopover.hidden) this._toggleShelf(false);
    this._romPickerState = this._pickerStateFromSettings();
    this._closeTopicPanel();
    this._renderRomPicker();
    dlg.showModal();
    if (e.romPickerBtn) e.romPickerBtn.setAttribute('aria-expanded', 'true');
    if (e.romPickerSearch) {
      e.romPickerSearch.focus();
      try { e.romPickerSearch.setSelectionRange(0, e.romPickerSearch.value.length); } catch { /* type=search may not support it in some browsers */ }
    }
  }

  _openMapperDialog() {
    const e = this.els;
    const dlg = e && e.mapperDialog;
    if (!dlg || dlg.open) return;
    this._mapperState = { query: '', filter: 'all' };
    this._renderMapperTable();
    dlg.showModal();
    e.mapperSearch?.focus();
  }

  _handleChipKeys(event) {
    const chip = event.target.closest?.('button');
    const container = event.currentTarget;
    if (!chip || !container) return;
    const chips = [...container.querySelectorAll('button')];
    const index = chips.indexOf(chip);
    if (index < 0) return;
    let next = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % chips.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + chips.length) % chips.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = chips.length - 1;
    if (next >= 0) {
      event.preventDefault();
      chips[next].focus();
    }
  }

  _renderRomPicker() {
    const e = this.els;
    const state = this._romPickerState;
    if (!e || !e.romPickerList || !state) return;
    const lang = this._lang();
    const favorites = Array.isArray(this.settings?.favorites) ? this.settings.favorites : [];
    const includeRound50 = state.includeRound50 !== false;
    const result = filterRomCatalog(PICKER_ROM_CATALOG, {
      query: state.query,
      filter: state.filter,
      accuracy: state.accuracy,
      topic: state.topic,
      favorites,
      includeRound50,
    });
    const counts = result.counts;
    const cdImages = filterCdImages(FRONTEND_CD_IMAGE_CATALOG, {
      query: state.query,
      filter: state.filter,
      accuracy: state.accuracy,
      topic: state.topic,
    });
    if (e.romPickerR50) e.romPickerR50.checked = includeRound50;
    if (e.romPickerSearch && e.romPickerSearch.value !== state.query) e.romPickerSearch.value = state.query;
    if (e.romPickerSub) e.romPickerSub.textContent = t(lang, 'romPicker.subtitle', { count: result.total });
    if (e.romPickerMapperBtn) e.romPickerMapperBtn.textContent = t(lang, 'romPicker.mapperButton', { count: pickMappers().total });
    if (e.romPickerClear) e.romPickerClear.hidden = !state.query;
    if (e.romPickerAccuracy) {
      e.romPickerAccuracy.textContent = '';
      for (const accuracyId of ROM_ACCURACY) {
        const count = result.accuracyCounts[accuracyId] ?? result.total;
        const label = t(lang, ACCURACY_LABEL_KEYS[accuracyId]);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rom-picker-chip';
        btn.dataset.accuracy = accuracyId;
        btn.setAttribute('aria-pressed', String(state.accuracy === accuracyId));
        btn.textContent = `${label} (${count})`;
        btn.setAttribute('aria-label', t(lang, 'romPicker.filterAria', { label, count }));
        btn.title = btn.getAttribute('aria-label');
        e.romPickerAccuracy.appendChild(btn);
      }
    }
    if (e.romPickerChips) {
      e.romPickerChips.textContent = '';
      for (const filterId of ROM_FILTERS) {
        const count = filterId === 'favorites' ? result.favoriteCount : counts[filterId] ?? counts.all;
        const label = t(lang, FILTER_LABEL_KEYS[filterId]);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rom-picker-chip';
        btn.dataset.filter = filterId;
        btn.setAttribute('aria-pressed', String(state.filter === filterId));
        btn.textContent = `${label} (${count})`;
        btn.setAttribute('aria-label', t(lang, 'romPicker.filterAria', { label, count }));
        btn.title = btn.getAttribute('aria-label');
        e.romPickerChips.appendChild(btn);
      }
    }
    const activeTopic = result.topic;
    const activeTopicLabel = activeTopic === 'all'
      ? t(lang, 'romPicker.topicAll')
      : t(lang, TOPIC_LABEL_KEYS[activeTopic]);
    if (e.romPickerTopicToggle) {
      e.romPickerTopicToggle.textContent = t(lang, 'romPicker.topicButton', { label: activeTopicLabel });
      e.romPickerTopicToggle.setAttribute('aria-label', t(lang, 'romPicker.topicLabel'));
      e.romPickerTopicToggle.title = t(lang, 'romPicker.topicLabel');
    }
    if (e.romPickerTopics) {
      e.romPickerTopics.textContent = '';
      const topicIds = ['all', ...result.topics];
      for (const topicId of topicIds) {
        const count = topicId === 'all' ? result.total : result.topicCounts[topicId] ?? 0;
        const label = topicId === 'all' ? t(lang, 'romPicker.topicAll') : t(lang, TOPIC_LABEL_KEYS[topicId]);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rom-picker-chip rom-picker-topic-chip';
        btn.dataset.topic = topicId;
        btn.setAttribute('aria-pressed', String(activeTopic === topicId));
        btn.textContent = `${label} (${count})`;
        btn.setAttribute('aria-label', t(lang, 'romPicker.filterAria', { label, count }));
        btn.title = btn.getAttribute('aria-label');
        e.romPickerTopics.appendChild(btn);
      }
    }
    if (e.romPickerStatus) {
      const noneLabel = state.query
        || (state.accuracy !== 'all' ? t(lang, ACCURACY_LABEL_KEYS[state.accuracy]) : '')
        || (state.topic && state.topic !== 'all' ? t(lang, TOPIC_LABEL_KEYS[state.topic]) : '')
        || t(lang, FILTER_LABEL_KEYS[state.filter]);
      e.romPickerStatus.textContent = result.matches
        ? t(lang, 'romPicker.status', { matches: result.matches, total: result.total })
        : t(lang, 'romPicker.statusNone', { query: noneLabel, total: result.total });
    }
    e.romPickerList.textContent = '';
    const grouped = document.createDocumentFragment();
    for (const group of result.groups) {
      if (!group.entries.length) continue;
      const section = document.createElement('section');
      section.className = 'rom-group';
      section.dataset.group = group.id;
      const head = document.createElement('h3');
      head.className = 'rom-group-head';
      const title = document.createElement('span');
      title.textContent = t(lang, GROUP_LABEL_KEYS[group.id]);
      const countEl = document.createElement('span');
      countEl.className = 'rom-group-count';
      countEl.textContent = t(lang, 'romPicker.groupCount', { count: group.entries.length, total: group.total });
      head.append(title, countEl);
      const items = document.createElement('div');
      items.className = 'rom-group-items';
      for (const entry of group.entries) {
        const displayName = lang === 'en' ? entry.en : entry.de;
        const row = document.createElement('div');
        row.className = 'rom-option-row';
        row.dataset.accuracy = romAccuracy(entry);
        row.dataset.topic = entry.topic || '';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rom-option';
        btn.dataset.rom = entry.file;
        const shortSummary = entry.summary ? (lang === 'en' ? entry.summary.en : entry.summary.de) : '';
        btn.title = shortSummary ? `${entry.path} · ${shortSummary}` : entry.path;
        const head = document.createElement('span');
        head.className = 'rom-option-head';
        const badge = document.createElement('span');
        badge.className = 'rom-option-badge';
        badge.dataset.group = group.id;
        badge.textContent = ROM_GROUP_BADGES[group.id] || group.id.toUpperCase();
        const name = document.createElement('span');
        name.className = 'rom-option-name';
        name.textContent = displayName;
        head.append(badge, name);
        const file = document.createElement('span');
        file.className = 'rom-option-file';
        file.textContent = entry.file;
        btn.append(head, file);
        if (shortSummary) {
          const desc = document.createElement('span');
          desc.className = 'rom-option-desc';
          desc.textContent = shortSummary;
          btn.append(desc);
        }
        const favorite = favorites.includes(entry.path);
        const fav = document.createElement('button');
        fav.type = 'button';
        fav.className = 'rom-fav';
        fav.dataset.fav = entry.path;
        fav.setAttribute('aria-pressed', String(favorite));
        const favLabel = t(lang, favorite ? 'romPicker.favoriteRemove' : 'romPicker.favoriteAdd', { name: displayName });
        fav.setAttribute('aria-label', favLabel);
        fav.title = favLabel;
        fav.textContent = favorite ? '★' : '☆';
        row.append(btn, fav);
        items.appendChild(row);
      }
      section.append(head, items);
      grouped.appendChild(section);
    }
    // Round 43: selectable raw CD test images from tests/psx/images/ (PSX
    // group only; not counted as ROMs, loaded on click or automatically when
    // a CD program starts).
    if (cdImages.length) {
      const section = document.createElement('section');
      section.className = 'rom-group rom-group-images';
      section.dataset.group = 'cdimage';
      const head = document.createElement('h3');
      head.className = 'rom-group-head';
      const title = document.createElement('span');
      title.textContent = t(lang, 'romPicker.cdImagesTitle');
      const countEl = document.createElement('span');
      countEl.className = 'rom-group-count';
      countEl.textContent = t(lang, 'romPicker.cdImagesCount', { count: cdImages.length });
      head.append(title, countEl);
      const items = document.createElement('div');
      items.className = 'rom-group-items';
      for (const image of cdImages) {
        const displayName = lang === 'en' ? image.en : image.de;
        const shortSummary = image.summary ? (lang === 'en' ? image.summary.en : image.summary.de) : '';
        const row = document.createElement('div');
        row.className = 'rom-option-row rom-option-row-image';
        row.dataset.accuracy = 'exact';
        row.dataset.topic = 'cdimage';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rom-option rom-option-image';
        btn.dataset.image = image.file;
        const loaded = !!(this.state.cdImage && this.state.cdImage.file === image.file);
        btn.title = shortSummary ? `${image.path} · ${shortSummary}` : image.path;
        btn.setAttribute('aria-label', t(lang, 'romPicker.cdImageAria', { name: displayName }));
        const name = document.createElement('span');
        name.className = 'rom-option-name';
        name.textContent = loaded ? `${displayName} · ${t(lang, 'romPicker.cdImageLoaded')}` : displayName;
        const file = document.createElement('span');
        file.className = 'rom-option-file';
        file.textContent = image.file;
        btn.append(name, file);
        row.append(btn);
        items.appendChild(row);
      }
      section.append(head, items);
      grouped.appendChild(section);
    }
    e.romPickerList.appendChild(grouped);
    const empty = result.matches === 0 && cdImages.length === 0;
    e.romPickerList.hidden = empty;
    if (e.romPickerEmpty) e.romPickerEmpty.hidden = !empty;
    if (e.romPickerEmptyBody) e.romPickerEmptyBody.textContent = t(lang, 'romPicker.emptyBody', { total: result.total });
  }

  _renderMapperTable() {
    const e = this.els;
    const state = this._mapperState;
    if (!e || !e.mapperRows || !state) return;
    const lang = this._lang();
    const result = pickMappers({
      query: state.query,
      approximateOnly: state.filter === 'approx',
      undeterminedOnly: state.filter === 'undetermined',
    });
    if (e.mapperSearch && e.mapperSearch.value !== state.query) e.mapperSearch.value = state.query;
    if (e.mapperSub) {
      e.mapperSub.textContent = t(lang, 'mapperTable.subtitle', {
        count: result.total,
        approx: result.approximateCount,
        undetermined: result.undeterminedCount,
      });
    }
    if (e.mapperChips) {
      e.mapperChips.textContent = '';
      const chips = [
        { id: 'all', label: t(lang, 'mapperTable.filterAll'), active: state.filter === 'all', count: result.total },
        { id: 'undetermined', label: t(lang, 'mapperTable.filterUndetermined'), active: state.filter === 'undetermined', count: result.undeterminedCount },
        { id: 'approx', label: t(lang, 'mapperTable.filterApprox'), active: state.filter === 'approx', count: result.approximateCount },
      ];
      for (const chip of chips) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mapper-filter-chip';
        btn.dataset.status = chip.id;
        btn.setAttribute('aria-pressed', String(chip.active));
        btn.textContent = `${chip.label} (${chip.count})`;
        e.mapperChips.appendChild(btn);
      }
    }
    if (e.mapperStatus) {
      const filterLabel = state.filter === 'undetermined'
        ? t(lang, 'mapperTable.filterUndetermined')
        : state.filter === 'approx' ? t(lang, 'mapperTable.filterApprox') : t(lang, 'mapperTable.filterAll');
      e.mapperStatus.textContent = result.matches
        ? t(lang, 'mapperTable.status', { matches: result.matches, total: result.total })
        : t(lang, 'mapperTable.statusNone', { query: state.query || filterLabel });
    }
    e.mapperRows.textContent = '';
    const rows = document.createDocumentFragment();
    for (const entry of result.entries) {
      const status = mapperStatus(entry);
      const tr = document.createElement('tr');
      tr.dataset.mapper = String(entry.id);
      tr.dataset.status = status;
      const idTd = document.createElement('td');
      idTd.className = 'mapper-id';
      idTd.textContent = String(entry.id);
      const nameTd = document.createElement('td');
      nameTd.className = 'mapper-name';
      nameTd.textContent = entry.name;
      const boardTd = document.createElement('td');
      boardTd.textContent = mapperText(entry.board, lang);
      const noteTd = document.createElement('td');
      const note = mapperText(entry.note, lang);
      const limits = mapperText(entry.limits, lang);
      if (note) noteTd.append(document.createTextNode(note));
      if (limits) {
        const limitSpan = document.createElement('span');
        limitSpan.className = 'mapper-limits';
        limitSpan.textContent = limits;
        noteTd.append(limitSpan);
      }
      const statusTd = document.createElement('td');
      const badge = document.createElement('span');
      badge.className = `mapper-badge is-${status}`;
      const badgeKey = status === 'approximate' ? 'mapperTable.badgeApprox' : status === 'undetermined' ? 'mapperTable.badgeUndetermined' : status === 'partial' ? 'mapperTable.badgePartial' : 'mapperTable.badgeFull';
      badge.textContent = t(lang, badgeKey);
      statusTd.appendChild(badge);
      tr.append(idTd, nameTd, boardTd, noteTd, statusTd);
      rows.appendChild(tr);
    }
    e.mapperRows.appendChild(rows);
    const empty = result.matches === 0;
    if (e.mapperTableWrap) e.mapperTableWrap.hidden = empty;
    if (e.mapperEmpty) e.mapperEmpty.hidden = !empty;
  }

  _initTransport() {
    this.els.playBtn.addEventListener('click', () => this._togglePause());
    this.els.stepFrameBtn.addEventListener('click', () => this._stepFrame());
    this.els.resetBtn.addEventListener('click', () => this._resetConsole());
    this.els.statesBtn.addEventListener('click', () => this._toggleShelf());
    this.els.muteBtn.addEventListener('click', () => this._toggleMute());
    this.els.volumeSlider.addEventListener('input', () => {
      this._setVolume(Number(this.els.volumeSlider.value) / 100);
    });

    this.els.shelfList.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-slot-action]');
      if (!btn) return;
      const slot = Number(btn.dataset.slot);
      const action = btn.dataset.slotAction;
      if (action === 'save') this._saveSlot(slot);
      else if (action === 'load') this._loadSlot(slot);
      else if (action === 'delete') this._deleteSlot(slot);
    });
    if (this.els.shelfAlert) {
      this.els.shelfAlert.addEventListener('click', (event) => {
        if (!event.target.closest('[data-slot-alert-close]')) return;
        this._slotAlert = null;
        this._renderShelf();
      });
    }
    if (this.els.stateExportBtn) this.els.stateExportBtn.addEventListener('click', () => this._exportStateFile());
    if (this.els.stateImportBtn) this.els.stateImportBtn.addEventListener('click', () => this._pickStateFile());
    if (this.els.stateFileInput) {
      this.els.stateFileInput.addEventListener('change', () => {
        const file = this.els.stateFileInput.files && this.els.stateFileInput.files[0];
        this.els.stateFileInput.value = '';
        if (file) this._loadStateFile(file);
      });
    }
    if (this.els.stateFileAlert) {
      this.els.stateFileAlert.addEventListener('click', (event) => {
        if (!event.target.closest('[data-state-file-alert-close]')) return;
        this._stateFileAlert = null;
        this._renderStateFileAlert();
      });
    }

    document.addEventListener('pointerdown', (event) => {
      if (this.els.statesPopover.hidden) return;
      const t = event.target;
      if (this.els.statesPopover.contains(t) || this.els.statesBtn.contains(t)) return;
      this._toggleShelf(false);
    });
  }

  _initLink() {
    const { linkBtn, linkPanel, linkToggleBtn, linkLoadBtn, linkSameBtn, linkFileInput, linkPad } = this.els;
    if (!linkBtn || !linkPanel) return;
    linkBtn.disabled = true;
    linkBtn.title = this._t('link.btnTitleConnected');
    linkBtn.addEventListener('click', () => this._toggleLinkPanel());
    linkToggleBtn.addEventListener('click', () => {
      if (this.link.connected) {
        this.link.disconnect();
        this._toast(this._t('link.toastDisconnected'), 'info');
      } else if (this.link.connect()) {
        this._applyOptionsToCores();
        this._drawPartnerScreen();
        this._toast(this._t('link.toastConnected'), 'ok');
      } else {
        this._toast(this._t('link.toastNeedPartner'), 'warn');
      }
    });
    if (linkSameBtn) linkSameBtn.addEventListener('click', () => this._startSameRomPartner());
    if (this.els.linkRingSize) {
      this.els.linkRingSize.addEventListener('change', () => {
        this.link.setRingSize(Number(this.els.linkRingSize.value));
        this._syncLinkUi();
        this._drawPartnerScreen();
      });
    }
    if (this.els.linkDelaySlider) {
      this.els.linkDelaySlider.addEventListener('input', () => {
        const value = Math.max(0, Math.min(65535, Math.round(Number(this.els.linkDelaySlider.value) || 0)));
        this._setSetting({ linkCableDelay: value });
        if (this.els.linkDelayValue) this.els.linkDelayValue.textContent = `${value} T`;
        this._applyCoreOptionsLive(this.state.core);
        if (this.link) for (const core of this.link.getMemberCores()) if (core !== this.state.core) this._applyCoreOptionsLive(core);
      });
      this.els.linkDelaySlider.addEventListener('change', () => {
        this._syncLinkDelayUi();
      });
    }
    if (this.els.linkResetStatsBtn) {
      this.els.linkResetStatsBtn.addEventListener('click', () => {
        this.link.resetStats();
        this._syncLinkUi();
        this._toast(this._t('link.toastStatsReset'), 'info', 1800);
      });
    }
    linkLoadBtn.addEventListener('click', () => linkFileInput.click());
    linkFileInput.addEventListener('change', async () => {
      const file = linkFileInput.files && linkFileInput.files[0];
      linkFileInput.value = '';
      if (!file) return;
      if (file.size === 0 || file.size > MAX_FILE_BYTES) {
        this._toast(this._t(file.size === 0 ? 'file.empty' : 'file.tooLarge'), 'error');
        return;
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        await this._loadLinkPartnerBytes(bytes, file.name);
      } catch (error) {
        this._toast(this._t('file.readErrorDetail', { message: error.message }), 'error');
      }
    });
    linkPanel.addEventListener('click', (event) => {
      const loadSlotBtn = event.target.closest('[data-link-slot-load]');
      if (loadSlotBtn) {
        const slot = Number(loadSlotBtn.dataset.linkSlotLoad);
        this._linkSlot = slot;
        this._linkLoadSlot = slot;
        if (this.link) this.link.activeSlot = slot;
        linkFileInput.click();
        return;
      }
      const removeSlotBtn = event.target.closest('[data-link-slot-remove]');
      if (removeSlotBtn) {
        const slot = Number(removeSlotBtn.dataset.linkSlotRemove);
        const before = this.link.getPartnerSlot(slot);
        if (this.link.removePartner(slot)) {
          this._linkImageData = null;
          this._syncLinkUi();
          this._drawPartnerScreen();
          this._toast(this._t('link.toastCoreRemoved', {
            n: slot + 2,
            name: before && before.name ? ` (${before.name})` : '',
          }), 'info', 1800);
        }
        return;
      }
      const selectSlotBtn = event.target.closest('[data-link-slot-select]');
      if (selectSlotBtn) {
        const slot = Number(selectSlotBtn.dataset.linkSlotSelect);
        this.link.activeSlot = slot;
        this._linkSlot = slot;
        this._linkImageData = null;
        this._syncLinkUi();
        this._drawPartnerScreen();
        return;
      }
      const mainBtn = event.target.closest('[data-link-test]');
      if (mainBtn) {
        this._startTestRom(mainBtn.dataset.linkTest, 'main');
        return;
      }
      const partnerBtn = event.target.closest('[data-link-partner-test]');
      if (partnerBtn) this._startTestRom(partnerBtn.dataset.linkPartnerTest, 'partner');
    });
    if (linkPad) {
      const release = (event) => {
        const btn = event.target.closest('[data-link-btn]');
        if (!btn) return;
        const bit = LINK_PAD_BITS[btn.dataset.linkBtn];
        if (bit) this.link.pressPartnerBit(bit, false, this._activeLinkSlot());
        btn.classList.remove('is-down');
      };
      linkPad.addEventListener('pointerdown', (event) => {
        const btn = event.target.closest('[data-link-btn]');
        if (!btn) return;
        event.preventDefault();
        const bit = LINK_PAD_BITS[btn.dataset.linkBtn];
        if (bit) this.link.pressPartnerBit(bit, true, this._activeLinkSlot());
        btn.classList.add('is-down');
        try {
          btn.setPointerCapture(event.pointerId);
        } catch {
          // pointer capture is best effort
        }
      });
      linkPad.addEventListener('pointerup', release);
      linkPad.addEventListener('pointercancel', release);
      linkPad.addEventListener('lostpointercapture', release);
    }
    document.addEventListener('pointerdown', (event) => {
      if (linkPanel.hidden) return;
      const t = event.target;
      if (linkPanel.contains(t) || linkBtn.contains(t)) return;
      this._toggleLinkPanel(false);
    });
  }

  _initDebugger() {
    this.panel = new DebuggerPanel({
      root: this.els.dock,
      getBackend: () => this._debugBackend(),
      getLang: () => this._lang(),
      actions: {
        onStep: () => this._stepInstruction(),
        onRunToggle: () => this._togglePause(),
        onReset: () => this._resetConsole(),
        onRewind: (request) => this._handleDebugRewind(request),
        onSmsFm: (on) => this._handleSmsFmToggle(on),
        onResetSettings: () => this._handleDebuggerSettingsReset(),
      },
      onBreakpointsChange: (set) => {
        if (this.state.core && typeof this.state.core.setBreakpoints === 'function') {
          this.state.core.setBreakpoints([...set]);
        }
      },
      onClose: () => this._setDebuggerOpen(false),
    });
    this.panel.setStatus('paused');
    this.els.debugToggle.addEventListener('click', () => this._setDebuggerOpen(this.els.dock.hidden));
    this.els.dockScrim.addEventListener('click', () => this._setDebuggerOpen(false));
  }

  _initControlsDialog() {
    const { dialog } = this.els;
    this._renderControls();
    const checkboxes = [
      this.els.optPal, this.els.optSms1Quirks, this.els.optGhost, this.els.opt3dGlasses,
      this.els.optLightgun, this.els.optGbSgb, this.els.optGbColorCorrection, this.els.optRumble,
    ].filter(Boolean);
    for (const el of checkboxes) el.addEventListener('change', () => this._onOptionControlChange());
    if (this.els.optGhostStrength) {
      this.els.optGhostStrength.addEventListener('input', () => this._onOptionControlChange({ liveStrength: true }));
    }
    for (const el of [this.els.optLightgunX, this.els.optLightgunY, this.els.optRewindSeconds].filter(Boolean)) {
      el.addEventListener('change', () => this._onOptionControlChange());
    }
    this.els.controlsBtn.addEventListener('click', () => {
      this._padEditSystem = this._activePadSystemKey() || 'nes';
      this.input.setPadMap(this.settings.padMaps[this._padEditSystem], { notify: false });
      this._renderControls();
      this._updateGamepadState({ announce: false });
      dialog.showModal();
    });
    const close = () => {
      if (dialog.open) dialog.close();
    };
    this.els.controlsClose.addEventListener('click', close);
    this.els.controlsDone.addEventListener('click', close);
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) close();
    });
    dialog.addEventListener('cancel', (event) => {
      if (this.input.capturing) {
        event.preventDefault();
        this.input.cancelCapture();
      }
    });
    dialog.addEventListener('close', () => {
      this.input.cancelCapture();
      this._padEditSystem = null;
      this._syncInputPadMap();
      this._hideCaptureHint();
      this._renderControls();
      this._updateGamepadState({ announce: false });
    });
    this.els.controlsReset.addEventListener('click', () => {
      this.input.cancelCapture();
      const defaults = defaultSettings();
      const target = this._editPadKey();
      this._setSetting({
        pal: defaults.pal,
        sms1Quirks: defaults.sms1Quirks,
        lcdGhosting: defaults.lcdGhosting,
        ghostStrength: defaults.ghostStrength,
        threeDGlasses: defaults.threeDGlasses,
        lightgunEnabled: defaults.lightgunEnabled,
        lightgunX: defaults.lightgunX,
        lightgunY: defaults.lightgunY,
        gbColorCorrection: defaults.gbColorCorrection,
        sgb: defaults.sgb,
        rewindSeconds: defaults.rewindSeconds,
        rewindReplay: defaults.rewindReplay,
        linkCableDelay: defaults.linkCableDelay,
        padMap: defaults.padMap,
        padMaps: defaults.padMaps,
        padDeadzone: defaults.padDeadzone,
        perfOverlay: defaults.perfOverlay,
        rumbleEnabled: defaults.rumbleEnabled,
      });
      this.haptics?.setEnabled(this.settings.rumbleEnabled);
      this.input.setDeadzone(defaults.padDeadzone);
      this.input.setPadMap(target ? defaults.padMaps[target] : defaults.padMap, { notify: false });
      this.input.setKeyMap({ ...DEFAULT_KEYMAP });
      this._syncInputPadMap();
      this._applyOptionsToCores();
      this._syncLinkUi();
      this._hideCaptureHint();
      this._syncPerfOverlayUi();
      this._renderControls();
      this._toast(this._t('controls.resetToast'), 'ok');
    });
    this.els.captureCancel.addEventListener('click', () => this.input.cancelCapture());
    if (this.els.padSystemButtons) {
      this.els.padSystemButtons.addEventListener('click', (event) => {
        const btn = /** @type {any} */ (event.target).closest('[data-pad-system]');
        if (btn) this._switchPadSystem(btn.dataset.padSystem);
      });
    }
    if (this.els.optPadDeadzone) {
      const onDeadzone = () => {
        this._setSetting({ padDeadzone: Number(this.els.optPadDeadzone.value) });
        this.input.setDeadzone(this.settings.padDeadzone);
        if (this.els.optPadDeadzoneValue) {
          this.els.optPadDeadzoneValue.textContent = Number(this.settings.padDeadzone).toFixed(2).replace('.', ',');
        }
        this._updateGamepadState({ announce: false });
      };
      this.els.optPadDeadzone.addEventListener('input', onDeadzone);
      this.els.optPadDeadzone.addEventListener('change', onDeadzone);
    }
    this.els.controlsRows.addEventListener('click', (event) => {
      const keyBtn = event.target.closest('[data-bind-key]');
      if (keyBtn) {
        this._startCapture('key', keyBtn.dataset.bindKey);
        return;
      }
      const padBtn = event.target.closest('[data-bind-pad]');
      if (padBtn) this._startCapture('pad', padBtn.dataset.bindPad);
    });
  }

  _initShortcuts() {
    window.addEventListener('keydown', (event) => {
      const target = /** @type {any} */ (event.target);
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable === true);
      const mod = event.ctrlKey || event.metaKey;

      if (mod && !event.altKey && event.code === 'KeyO' && !this.els.dialog.open && !typing) {
        event.preventDefault();
        this.els.fileInput.click();
        return;
      }
      // "?" also closes the help dialog that is already open (modal dialogs
      // otherwise block global shortcuts below).
      if (event.key === '?' && !event.repeat && !typing && !mod && !event.altKey && !this.input.capturing
        && this.els.helpDialog && this.els.helpDialog.open) {
        event.preventDefault();
        this._toggleHelp(false);
        return;
      }
      if (this.input.capturing || this.els.dialog.open || (this.els.helpDialog && this.els.helpDialog.open) || (this.els.recordingDialog && this.els.recordingDialog.open) || (this.els.romPickerDialog && this.els.romPickerDialog.open) || (this.els.mapperDialog && this.els.mapperDialog.open) || typing || mod || event.altKey) return;

      if (event.code === 'Escape' && document.body.classList.contains('is-mobile-play')) {
        event.preventDefault();
        this._exitPlayView();
        return;
      }
      if (event.code === 'Escape' && !this.els.statesPopover.hidden) {
        this._toggleShelf(false);
        return;
      }
      if (event.code === 'Backspace') {
        if (this.input.isMappedCode(event.code)) return;
        event.preventDefault();
        if (!event.repeat) this._startRewind('key');
        return;
      }
      if (event.repeat) return;

      if (event.key === '?') {
        event.preventDefault();
        this._toggleHelp(true);
        return;
      }

      const businessKeys = ['F2', 'F5', 'F8', 'F10', 'Backquote'];
      const mapped = this.input.isMappedCode(event.code);
      switch (event.code) {
        case 'KeyP':
          if (mapped) return;
          event.preventDefault();
          this._togglePause();
          break;
        case 'Period':
          if (mapped) return;
          event.preventDefault();
          this._stepFrame();
          break;
        case 'KeyM':
          if (mapped) return;
          event.preventDefault();
          this._toggleMute();
          break;
        case 'F2':
          if (mapped && !businessKeys.includes('F2')) return;
          event.preventDefault();
          this._resetConsole();
          break;
        case 'F10':
          event.preventDefault();
          this._stepInstruction();
          break;
        case 'Backquote':
          event.preventDefault();
          this._setDebuggerOpen(this.els.dock.hidden);
          break;
        case 'F5':
          event.preventDefault();
          if (event.shiftKey) this._exportStateFile();
          else this._saveSlot(this.settings.slot);
          break;
        case 'F8':
          event.preventDefault();
          if (event.shiftKey) this._pickStateFile();
          else this._loadSlot(this.settings.slot, { quick: true });
          break;
        default:
          break;
      }
    });
    window.addEventListener('keyup', (event) => {
      if (event.code === 'Backspace') this._stopRewind('key');
    });
  }

  // ------------------------------------------------------------------ settings / UI

  _setSetting(patch) {
    this.settings = this.settingsStore.update(patch);
    if ('system' in patch && this.els.systemSelect.value !== this.settings.system) {
      this.els.systemSelect.value = this.settings.system;
    }
    return this.settings;
  }

  // ------------------------------------------------------------------ language / help

  _initLanguage() {
    if (!this.els.langSwitch) return;
    this.els.langSwitch.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-lang]');
      if (btn) this._setLanguage(btn.dataset.lang);
    });
  }

  _setLanguage(lang) {
    const next = normalizeLanguage(lang, this.settings.language);
    if (next !== this.settings.language) this._setSetting({ language: next });
    this._applyLanguage();
  }

  /** Apply the stored language to every visible UI area (static labels, dialogs, errors). */
  _applyLanguage() {
    const lang = this._lang();
    if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = lang;
    for (const node of /** @type {any[]} */ ([...document.querySelectorAll('[data-i18n]')])) {
      const key = node.getAttribute('data-i18n');
      if (key) node.textContent = t(lang, key);
    }
    for (const node of /** @type {any[]} */ ([...document.querySelectorAll('[data-i18n-title]')])) {
      const key = node.getAttribute('data-i18n-title');
      if (key) node.title = t(lang, key);
    }
    for (const node of /** @type {any[]} */ ([...document.querySelectorAll('[data-i18n-aria-label]')])) {
      const key = node.getAttribute('data-i18n-aria-label');
      if (key) node.setAttribute('aria-label', t(lang, key));
    }
    for (const node of /** @type {any[]} */ ([...document.querySelectorAll('[data-i18n-placeholder]')])) {
      const key = node.getAttribute('data-i18n-placeholder');
      if (key) node.placeholder = t(lang, key);
    }
    for (const node of /** @type {any[]} */ ([...document.querySelectorAll('[data-i18n-label]')])) {
      const key = node.getAttribute('data-i18n-label');
      if (key) node.setAttribute('label', t(lang, key));
    }
    for (const btn of /** @type {any[]} */ ([...document.querySelectorAll('[data-link-test]')])) {
      btn.title = t(lang, 'link.testTitle', { rom: btn.dataset.linkTest });
    }
    for (const btn of /** @type {any[]} */ ([...document.querySelectorAll('[data-link-partner-test]')])) {
      btn.title = t(lang, 'link.partnerTestTitle', { rom: btn.dataset.linkPartnerTest });
    }
    const e = this.els;
    if (e && e.langSwitch) {
      e.langSwitch.setAttribute('aria-label', t(lang, 'language.group'));
      for (const btn of e.langSwitch.querySelectorAll('[data-lang]')) {
        const active = btn.dataset.lang === lang;
        btn.setAttribute('aria-pressed', String(active));
        btn.classList.toggle('is-active', active);
        btn.title = t(lang, btn.dataset.lang === 'en' ? 'language.toEn' : 'language.toDe');
        btn.setAttribute('aria-label', t(lang, btn.dataset.lang === 'en' ? 'language.en' : 'language.de'));
      }
    }
    if (e && e.helpBtn) {
      e.helpBtn.title = t(lang, 'help.triggerTitle');
      e.helpBtn.setAttribute('aria-label', t(lang, 'help.triggerAria'));
    }
    this._renderSystemOptions();
    const sys = this.state.system || (this.settings.system ? findSystem(this.settings.system) : null);
    if (e && e.systemSelect && sys) e.systemSelect.value = sys.id;
    this._renderHelp();
    this._renderRomPicker();
    this._renderMapperTable();
    this._renderResumeHint();
    if (this.state.core) {
      this._syncSystemUi();
      this._renderCanvas();
      this._updateStatus();
    } else {
      this._renderShelf();
      this._updateStatus();
    }
    this._renderControls();
    this._syncPadSystemUi();
    this._applyVolumeUi();
    this._updateAudioMeter();
    this._updateRewindUi();
    this._syncPerfOverlayUi();
    this._updateRecordingUi();
    this._updateGamepadUi();
    this._syncPlayView();
    this._refreshRunStateLabels();
    if (this.link) {
      this._syncLinkUi();
      if (e && e.linkPanel && !e.linkPanel.hidden) this._drawPartnerScreen();
    }
    if (this.panel) this.panel.refresh();
  }

  _initHelpDialog() {
    const e = this.els;
    const dlg = e.helpDialog;
    if (!dlg) return;
    this._renderHelp();
    if (e.helpBtn) e.helpBtn.addEventListener('click', () => this._toggleHelp());
    const close = () => {
      if (dlg.open) dlg.close();
    };
    if (e.helpClose) e.helpClose.addEventListener('click', close);
    if (e.helpDone) e.helpDone.addEventListener('click', close);
    dlg.addEventListener('click', (event) => {
      if (event.target === dlg) close();
    });
    dlg.addEventListener('close', () => {
      if (e.helpBtn) e.helpBtn.setAttribute('aria-expanded', 'false');
    });
  }

  _toggleHelp(force) {
    const dlg = this.els && this.els.helpDialog;
    if (!dlg) return;
    const show = typeof force === 'boolean' ? force : !dlg.open;
    if (show) {
      if (dlg.open) return;
      this.input?.cancelCapture?.();
      if (this.els.statesPopover && !this.els.statesPopover.hidden) this._toggleShelf(false);
      this._renderHelp();
      dlg.showModal();
      if (this.els.helpBtn) this.els.helpBtn.setAttribute('aria-expanded', 'true');
    } else if (dlg.open) {
      dlg.close();
    }
  }

  _renderHelp() {
    const e = this.els;
    if (!e || !e.helpRows) return;
    const lang = normalizeLanguage(this.settings && this.settings.language);
    if (e.helpTitle) e.helpTitle.textContent = t(lang, 'help.title');
    if (e.helpSub) e.helpSub.textContent = t(lang, 'help.sub');
    if (e.helpColKey) e.helpColKey.textContent = t(lang, 'help.colKey');
    if (e.helpColAction) e.helpColAction.textContent = t(lang, 'help.colAction');
    const rows = shortcutHelpRows(lang);
    e.helpRows.innerHTML = rows.map((row) => `<tr data-shortcut="${row.id}">
      <td><span class="help-keys">${row.keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join('')}</span></td>
      <td><span class="help-action">${escapeHtml(row.action)}</span><span class="help-detail">${escapeHtml(row.detail)}</span></td>
    </tr>`).join('');
    if (e.helpSlotNote) e.helpSlotNote.textContent = t(lang, 'help.slotNote', { slot: this.settings.slot + 1 });
    if (e.helpOpenHint) e.helpOpenHint.textContent = t(lang, 'help.openHint');
    if (e.helpClose) {
      e.helpClose.setAttribute('aria-label', t(lang, 'help.closeAria'));
      e.helpClose.title = t(lang, 'help.close');
    }
    if (e.helpDone) e.helpDone.textContent = t(lang, 'help.close');
  }

  _applyVolumeUi() {
    const pct = Math.round(this.audio.volume * 100);
    this.els.volumeSlider.value = String(pct);
    this.els.volumeSlider.style.setProperty('--vol', `${pct}%`);
    this.els.volumeValue.textContent = `${pct}%`;
    const lang = this._lang();
    this.els.muteBtn.setAttribute('aria-pressed', String(this.audio.muted));
    this.els.muteBtn.setAttribute('aria-label', t(lang, this.audio.muted ? 'transport.unmuteAria' : 'transport.muteAria'));
    this.els.muteBtn.title = t(lang, this.audio.muted ? 'transport.unmuteTitle' : 'transport.muteTitle');
    this.els.muteIcon.innerHTML = this.audio.muted ? ICONS.mute : ICONS.volume;
    document.body.classList.toggle('is-muted', this.audio.muted);
  }

  _setVolume(value) {
    const vol = this.audio.setVolume(value);
    let patch = { volume: vol };
    if (this.audio.muted && vol > 0) {
      this.audio.setMuted(false);
      patch.muted = false;
    }
    this._setSetting(patch);
    this._applyVolumeUi();
  }

  _toggleMute() {
    const muted = this.audio.setMuted(!this.audio.muted);
    this._setSetting({ muted });
    this._applyVolumeUi();
  }

  _updateStatesCount() {
    const sys = this.state.system || findSystem(this.settings.system);
    if (!sys) return;
    this.els.statesCount.textContent = `${this.stateStore.count(sys.id)}/${SLOT_COUNT}`;
  }

  _toast(message, kind = 'info', duration = 2800) {
    const host = this.els.toasts;
    if (!host) return;
    const node = document.createElement('div');
    node.className = 'toast';
    node.dataset.kind = kind;
    node.textContent = message;
    host.appendChild(node);
    while (host.children.length > 3) host.firstElementChild.remove();
    setTimeout(() => {
      node.classList.add('is-leaving');
      setTimeout(() => node.remove(), 230);
    }, duration);
  }

  // ------------------------------------------------------------------ cores / ROMs

  /** Core options derived from the persistent controls-dialog settings. */
  _coreOptionsFor(systemId) {
    const s = this.settings;
    const opts = {};
    if (systemId === 'nes') {
      opts.rewind = { seconds: sanitizeRewindSeconds(s.rewindSeconds) };
    }
    if (systemId === 'gb' || systemId === 'gbc') {
      // SGB hardware is DMG-based: enable it for Game Boy cores so the
      // debugger's SGB rows (PAL set, attributes, MASK_EN) are reachable.
      if (systemId === 'gb') opts.sgb = s.sgb !== false;
      opts.colorCorrection = !!s.gbColorCorrection;
      opts.cableDelay = Math.max(0, Math.min(65535, Math.round(Number(s.linkCableDelay) || 0)));
    }
    if (systemId === 'sms' || systemId === 'gg') {
      opts.region = s.pal ? 'pal' : 'ntsc';
      opts.pal = !!s.pal;
      opts.sms1Quirks = !!s.sms1Quirks;
      opts.lcdGhosting = !!s.lcdGhosting;
      opts.ghostStrength = s.lcdGhosting ? s.ghostStrength : null;
      opts.threeDGlasses = !!s.threeDGlasses;
      opts.lightgun = s.lightgunEnabled
        ? { x: s.lightgunX, y: s.lightgunY, player: 1 }
        : null;
      // Round 46: SMS FM add-on only (Game Gear has no FM add-on); off by default.
      if (systemId === 'sms') opts.fmEnabled = !!s.smsFm;
    }
    return opts;
  }

  /** Apply the current console options live to one core. */
  _applyCoreOptionsLive(core) {
    if (!core) return;
    const s = this.settings;
    if (typeof core.applyOptions === 'function') {
      core.applyOptions({
        region: s.pal ? 'pal' : 'ntsc',
        sms1Quirks: !!s.sms1Quirks,
        lcdGhosting: !!s.lcdGhosting,
        ghostStrength: s.lcdGhosting ? s.ghostStrength : 0,
        threeDGlasses: !!s.threeDGlasses,
        lightgun: s.lightgunEnabled ? { x: s.lightgunX, y: s.lightgunY, player: 1 } : null,
        ...(core.system && core.system.id === 'sms' ? { fmEnabled: !!s.smsFm } : {}),
      });
    } else if (typeof core.setColorCorrection === 'function') {
      core.setColorCorrection(!!s.gbColorCorrection);
    }
    if (core.sgb !== undefined && core.system && core.system.id === 'gb' && typeof core.setSgb === 'function') {
      const wantSgb = s.sgb !== false;
      if (!!core.sgb !== wantSgb) {
        try {
          core.setSgb(wantSgb);
        } catch {
          // keep the previous SGB mode if the core rejects the toggle
        }
      }
    }
    if (typeof core.setSerialCableDelay === 'function') {
      core.setSerialCableDelay(Math.max(0, Math.min(65535, Math.round(Number(s.linkCableDelay) || 0))));
    }
    if (typeof core.setRewindOptions === 'function') {
      try {
        const changed = core.setRewindOptions({ seconds: sanitizeRewindSeconds(s.rewindSeconds) });
        if (changed && core === this.state.core) {
          this._rewindAccumulator = 0;
          this._updateRewindUi();
          this._refreshDebugger();
        }
      } catch {
        // keep the previous rewind buffer if the core rejects the config
      }
    }
  }

  /** Apply the current console options to the main core and all link cores. */
  _applyOptionsToCores() {
    if (this.state.core) this._applyCoreOptionsLive(this.state.core);
    if (this.link) {
      for (const core of this.link.getMemberCores()) {
        if (core !== this.state.core) this._applyCoreOptionsLive(core);
      }
    }
  }

  async _loadDemo(system, { toast = true, initial = false } = {}) {
    // Systems with a real core run their checked-in demo ROM (NES:
    // polycore-demo.nes, GB: dmg_basic.gb, GBC: cgb_basic.gb, SMS/GG:
    // polycore-sms-demo.sms / polycore-gg-demo.gg); everyone else runs Mock-8.
    const demo = coreIdForSystem(system.id) !== 'mock' ? DEMO_ROMS[system.id] : null;
    if (demo) {
      let bytes = null;
      try {
        const response = await fetch(demo.url, { cache: 'no-cache' });
        if (response.ok) bytes = new Uint8Array(await response.arrayBuffer());
      } catch {
        bytes = null;
      }
      if (bytes && bytes.length) {
        const ok = await this._loadRomBytes(bytes, demo.name, {
          source: 'demo',
          targetSystem: system,
          hideResume: !initial,
          toastMessage: toast ? (label, actual) => this._t('rom.demoLoaded', { system: actual.shortName, label }) : null,
        });
        if (ok) return true;
        // Demo ROM unavailable or rejected: fall back to the Mock-8 demo.
      }
    }
    return this._loadRomBytes(buildDemoRom(), DEMO_ROM_NAME, {
      source: 'demo',
      targetSystem: system,
      coreId: 'mock',
      hideResume: !initial,
      toastMessage: toast ? (label, actual) => this._t('rom.demoLoaded', { system: actual.shortName, label }) : null,
    });
  }

  async _loadRomBytes(bytes, name, { source = 'file', targetSystem = null, toastMessage = null, coreId = null, remember = null, hideResume = false } = {}) {
    const target = resolveRomSystem(
      targetSystem || this.state.system || findSystem(this.settings.system) || findSystem(DEFAULT_SYSTEM_ID),
      bytes,
    );
    const token = ++this._loadSeq;
    const romInfo = inspectRom(target.id, bytes);
    // Round 43: PSX CD programs (R41/R48/R49) get their core-owned raw test
    // image from tests/psx/images/ automatically; a selected image is also
    // passed to plain PSX programs (the core holds it until the next start).
    let cdImageOption = null;
    if (target.id === 'ps1' && coreId !== 'mock') {
      const required = psxCdImageForProgram(name);
      try {
        if (required && (!this.state.cdImage || this.state.cdImage.file !== required.file)) {
          await this._ensureCdImage(required.file, { apply: false });
        }
        if (this.state.cdImage) {
          cdImageOption = { file: this.state.cdImage.file, bytes: this.state.cdImage.bytes };
        }
      } catch (error) {
        if (romInfo) {
          this.state.failedRomInfo = romInfo;
          this.state.failedRomName = name;
          this._renderRomInfo(romInfo, name);
        }
        this._toast(this._t('psxImage.loadError', { message: error.message }), 'error');
        return false;
      }
    }
    let core;
    const onSerialByte = (sent, received) => {
      if (this.link) this.link.notifyMain(sent, received);
    };
    try {
      core = await createCore({
        system: target,
        rom: bytes,
        coreId,
        // Console options from the controls dialog are applied when a core is
        // created; toggling them later updates the running core live.
        options: { ...this._coreOptionsFor(target.id), audio: true, onSerialByte, image: cdImageOption },
      });
    } catch (error) {
      if (romInfo) {
        this.state.failedRomInfo = romInfo;
        this.state.failedRomName = name;
        this._renderRomInfo(romInfo, name);
      }
      this._toast(this._t('rom.startError', { system: target.shortName, message: error.message }), 'error');
      return false;
    }
    if (token !== this._loadSeq) return false;
    const adopted = this._matchSystemToCore(core, target);
    this._adoptCore(core, adopted, name, bytes, source);
    if (remember) this._rememberLastRom(remember);
    else if (hideResume) this._dismissResumeHint();
    if (toastMessage) {
      const message = typeof toastMessage === 'function' ? toastMessage(this._coreLabel(core), adopted) : toastMessage;
      this._toast(message, source === 'file' ? 'ok' : 'info');
    }
    return true;
  }

  /** GB vs GBC and SMS vs GG: follow the model the core detected from the ROM header. */
  _matchSystemToCore(core, system) {
    if (!system) return system;
    const id = system.id;
    if (id !== 'gb' && id !== 'gbc' && id !== 'sms' && id !== 'gg') return system;
    let snap = null;
    try {
      snap = typeof core.getDebugSnapshot === 'function' ? core.getDebugSnapshot() : null;
    } catch {
      snap = null;
    }
    if (id === 'gb' || id === 'gbc') {
      if (!snap || typeof snap.cgb !== 'boolean') return system;
      const next = snap.cgb ? 'gbc' : 'gb';
      return next === id ? system : findSystem(next) || system;
    }
    if (!snap || (snap.model !== 'sms' && snap.model !== 'gg')) return system;
    return snap.model === id ? system : findSystem(snap.model) || system;
  }

  /** Localized core label: real core vs. Mock-8 demo core. */
  _coreLabel(core = this.state.core) {
    const info = (core && core.coreInfo) || {};
    if (info.mock) return this._t('core.mock');
    return this._t('core.real', { name: info.name || 'Core' });
  }

  _adoptCore(core, system, romName, romBytes, source) {
    this._cancelInputSession();
    this._clearRewindHolds();
    this.audio.flush();
    this._updateAudioMeter();
    this.input.releaseAll();
    this._releaseAllTouch();
    this.state.core = core;
    this.state.system = system;
    this.state.romName = romName;
    this.state.romBytes = romBytes;
    this.state.romSource = source;
    this.state.failedRomInfo = null;
    this.state.failedRomName = '';
    this.state.accumulator = 0;
    this.state.fps = 0;
    this.state.frameMs = 0;
    this.state.coreFps = 0;
    this.state.lastFrameMs = 0;
    this.state.frameP95Ms = null;
    this._fpsCount = 0;
    this._fpsWindowStart = performance.now();
    this._coreFrameBaseline = null;
    this._coreFrameLatest = null;
    this._frameWorkSum = 0;
    this._frameWorkCount = 0;
    this._frameTimes = [];
    this._resetRumble();

    const size = core.getScreenSize();
    const fb = core.getFramebuffer();
    this.canvas.width = size.width;
    this.canvas.height = size.height;
    this.imageData = new ImageData(fb, size.width, size.height);
    this.ctx.imageSmoothingEnabled = false;
    this.canvas.setAttribute('aria-label', this._t('stage.canvasAria', { system: system.name, width: size.width, height: size.height }));

    this.panel.resetView({ keepBreakpoints: false });
    if (typeof core.setBreakpoints === 'function') core.setBreakpoints([]);
    this._applyCoreOptionsLive(core);
    if (this.link) this.link.setMain(core, { name: romName, label: system.shortName });
    if (this.link) this.link.resetStats();

    if (this.settings.system !== system.id) this._setSetting({ system: system.id });
    this._syncSystemUi();
    this._syncLinkUi();
    this._syncPsxNotice();
    this._setRunState('running');
    this._layoutCanvas();
    this._canvasDirty = true;
    this._renderCanvas();
    this._refreshDebugger();
    this._updateRecordingUi();
  }

  _syncSystemUi() {
    const sys = this.state.system;
    const core = this.state.core;
    if (!sys || !core) return;
    this.els.systemSelect.value = sys.id;
    const s = sys.screen;
    const label = this._coreLabel(core);
    this.els.systemMeta.textContent = `${sys.shortName} · ${s.width}×${s.height} · PAR ${parLabel(s)} · ${label}`;
    this.els.romName.textContent = this.state.romName;
    if (this.els.romName.parentElement) {
      this.els.romName.parentElement.title = `${this.state.romName} · ${label}`;
    }
    if (this.els.playRomName) this.els.playRomName.textContent = `${sys.shortName} · ${this.state.romName || ''}`;
    document.title = `${sys.shortName} · PolyCore`;
    if (this.settings.system !== sys.id) this._setSetting({ system: sys.id });
    this._syncInputPadMap();
    this._syncPsxNotice();
    this._syncRomInfo();
    this._renderShelf();
  }

  /**
   * Round 33: show the PSX ℹ notice (remaining model limits) only while the PSX
   * core is loaded, plus a hint when the running core measures below 60 fps.
   * `fps` undefined keeps the current state value, null hides the hint.
   */
  _syncPsxNotice(fps) {
    const el = this.els.psxNotice;
    if (!el) return;
    const core = this.state.core;
    const info = (core && core.coreInfo) || {};
    const isPsx = info.id === 'psx';
    el.hidden = !isPsx;
    document.body.classList.toggle('is-psx', isPsx);
    if (!isPsx) return;
    const text = this._t('psx.notice');
    const textEl = this.els.psxNoticeText;
    if (textEl) {
      if (textEl.textContent !== text) textEl.textContent = text;
    } else if (el.textContent !== text) {
      el.textContent = text;
    }
    this._syncCdImageUi();
    const hint = this.els.psxFpsHint;
    if (!hint) return;
    const measured = fps === undefined
      ? (this.state.status === 'running' && this.state.fps > 0 ? this.state.fps : null)
      : fps;
    const slow = Number.isFinite(measured) && measured > 0 && measured < PSX_SLOW_FPS;
    hint.hidden = !slow;
    if (slow) {
      const label = this._t('psx.fpsHint', { fps: formatNumber(measured, 1, this._lang()) });
      if (hint.textContent !== label) hint.textContent = label;
    } else if (hint.textContent) {
      hint.textContent = '';
    }
  }

  /** Round 43: local size text (KiB) for a loaded CD test image. */
  _cdImageSizeText(image) {
    const bytes = image && image.bytes ? image.bytes.length : 0;
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }

  /** Round 43: show the loaded CD test image inside the PSX notice. */
  _syncCdImageUi() {
    const el = this.els.psxCdImage;
    if (!el) return;
    const image = this.state.cdImage;
    if (!image) {
      el.hidden = true;
      el.textContent = '';
      delete el.dataset.image;
      el.removeAttribute('title');
      return;
    }
    const meta = image.meta || catalogImageEntry(image.file) || psxCdImageInfo(image.file);
    const sectors = image.bytes.length / 2352;
    const tracks = meta && Array.isArray(meta.tracks) ? meta.tracks.length : null;
    el.textContent = this._t('psx.cdImageStatus', {
      name: image.file,
      sectors: String(sectors),
      size: this._cdImageSizeText(image),
      tracks: tracks === null ? '—' : String(tracks),
    });
    el.dataset.image = image.file;
    el.hidden = false;
    const lang = this._lang();
    el.title = meta && meta.summary ? (lang === 'en' ? meta.summary.en : meta.summary.de) : image.file;
  }

  /**
   * Round 43: fetch one raw CD test image from tests/psx/images/ and remember
   * it; with `apply` the running PSX core gets it through setCdImage().
   */
  async _ensureCdImage(file, { apply = true } = {}) {
    const meta = catalogImageEntry(file) || psxCdImageInfo(file);
    if (!meta) throw new Error(`Unknown CD image ${file}`);
    const applyToCore = (bytes) => {
      if (!apply) return;
      const core = this.state.core;
      if (core && core.coreInfo && core.coreInfo.id === 'psx' && typeof core.setCdImage === 'function') {
        core.setCdImage({ file: meta.file, bytes });
      }
    };
    if (this.state.cdImage && this.state.cdImage.file === meta.file) {
      applyToCore(this.state.cdImage.bytes);
      this._syncCdImageUi();
      return this.state.cdImage;
    }
    const response = await fetch(`../tests/psx/images/${encodeURIComponent(meta.file)}`, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length % 2352 !== 0) {
      throw new Error(`${meta.file}: ${bytes.length} B is not a multiple of 2352-byte sectors`);
    }
    this.state.cdImage = { file: meta.file, bytes, meta };
    applyToCore(bytes);
    this._syncCdImageUi();
    if (this.els.romPickerDialog && this.els.romPickerDialog.open) this._renderRomPicker();
    return this.state.cdImage;
  }

  /** Round 43: picker click on a CD image entry: load the raw image and confirm it. */
  async _onCdImagePick(file) {
    try {
      const image = await this._ensureCdImage(file);
      this._toast(this._t('psxImage.loaded', {
        name: image.file,
        sectors: String(image.bytes.length / 2352),
        size: this._cdImageSizeText(image),
      }), 'ok');
      this._refreshDebugger();
    } catch (error) {
      this._toast(this._t('psxImage.loadError', { message: error.message }), 'error');
    }
  }

  /** Show a compact mapper/size summary for NES, GB/GBC and SMS/GG (also for unsupported mappers). */
  _syncRomInfo() {
    const el = this.els.romInfo;
    if (!el) return;
    const sys = this.state.system;
    const info = sys
      ? (this.state.failedRomInfo ?? (this.state.romBytes ? inspectRom(sys.id, this.state.romBytes) : null))
      : null;
    if (!info) {
      el.hidden = true;
      el.textContent = '';
      delete el.dataset.supported;
      delete el.dataset.warning;
      el.removeAttribute('title');
      return;
    }
    const name = this.state.failedRomInfo ? this.state.failedRomName : this.state.romName;
    this._renderRomInfo(info, name);
  }

  _renderRomInfo(info, name = '') {
    const el = this.els.romInfo;
    if (!el) return;
    const lang = this._lang();
    const base = formatRomInfo(info, lang, name);
    const summary = catalogSummary(name, lang);
    const text = summary ? `${base} · ${summary}` : base;
    el.textContent = text;
    el.hidden = false;
    el.dataset.supported = info.supported ? 'true' : 'false';
    el.dataset.warning = info.warning ? 'true' : 'false';
    el.title = name ? `${name} · ${text}` : text;
  }

  async _onSystemChange(systemId) {
    const sys = findSystem(systemId);
    if (!sys) return;
    this._setSetting({ system: systemId });
    if (!this.state.core) return;
    if (this.state.romSource === 'file' && this.state.romBytes) {
      const ok = await this._loadRomBytes(this.state.romBytes, this.state.romName, {
        source: 'file',
        targetSystem: sys,
        remember: { kind: 'file' },
        toastMessage: (label, actual) => this._t('rom.reloaded', { system: actual.shortName, name: this.state.romName, label }),
      });
      if (!ok) this._revertSystemSelection();
    } else {
      const ok = await this._loadDemo(sys, { toast: true });
      if (!ok) this._revertSystemSelection();
    }
  }

  _revertSystemSelection() {
    if (!this.state.system) return;
    this._setSetting({ system: this.state.system.id });
    this.els.systemSelect.value = this.state.system.id;
  }

  async _handleFile(file) {
    if (!file) return;
    if (file.size === 0) {
      this._toast(this._t('file.empty'), 'error');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      this._toast(this._t('file.tooLarge'), 'error');
      return;
    }
    let bytes;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      this._toast(this._t('file.readError'), 'error');
      return;
    }
    const detectedId = detectSystemByFilename(file.name);
    const detected = detectedId ? findSystem(detectedId) : null;
    const target = detected || this.state.system || findSystem(this.settings.system);
    const previousId = this.state.system ? this.state.system.id : null;
    await this._loadRomBytes(bytes, file.name, {
      source: 'file',
      targetSystem: target,
      remember: { kind: 'file' },
      toastMessage: (label, actual) => previousId !== null && actual.id !== previousId
        ? this._t('rom.loadedSwitched', { name: file.name, system: actual.shortName, label })
        : this._t('rom.loaded', { name: file.name, label }),
    });
  }

  // ------------------------------------------------------------------ run control

  _setRunState(status, detail = '') {
    const previousStatus = this.state.status;
    if (this._brkTimer) {
      clearTimeout(this._brkTimer);
      this._brkTimer = null;
    }
    this._brkNotice = null;
    this.state.status = status;
    this.state.statusDetail = detail;
    if (status !== 'running') {
      this.audio.flush();
      this._updateAudioMeter();
      this.state.accumulator = 0;
      this.haptics?.stop();
    } else if (previousStatus !== 'running') {
      // Fresh P95 window when playback (re)starts after a pause or state load.
      this._frameTimes = [];
      this.state.frameP95Ms = null;
    }
    const halted = status === 'halted';
    this.els.statusbar.dataset.state = status;
    this._refreshRunStateLabels();
    this.els.playBtn.disabled = halted;
    this.els.stepFrameBtn.disabled = halted;
    document.body.classList.toggle('is-rewinding', status === 'rewinding');
    this.panel.setStatus(status, detail);
    this._updateRewindUi();
    this._updateStatus();
    this._updateRecordingUi();
    this._updatePerfUi?.();
  }

  /** Localized status text, play/pause labels and tooltips for the current run state. */
  _refreshRunStateLabels() {
    const e = this.els;
    if (!e || !e.statusText) return;
    const status = this.state.status || 'paused';
    const detail = this.state.statusDetail || '';
    const lang = this._lang();
    const running = status === 'running';
    const halted = status === 'halted';
    let text;
    if (status === 'running') text = t(lang, 'status.running');
    else if (status === 'rewinding') text = t(lang, 'status.rewinding');
    else if (status === 'paused') text = t(lang, 'status.paused');
    else if (status === 'breakpoint') text = detail ? t(lang, 'status.break', { detail }) : t(lang, 'status.breakpoint');
    else if (detail === 'brk') text = t(lang, 'status.brk');
    else text = t(lang, 'status.halted');
    e.statusText.textContent = text;
    if (e.playIcon) e.playIcon.innerHTML = running ? ICONS.pause : ICONS.play;
    const pauseLabel = t(lang, running ? 'transport.pause' : 'transport.resume');
    if (e.playPauseBtn) {
      e.playPauseBtn.textContent = pauseLabel;
      e.playPauseBtn.disabled = halted;
    }
    if (e.playBtn) {
      e.playBtn.setAttribute('aria-label', pauseLabel);
      e.playBtn.title = running
        ? t(lang, 'transport.pauseTitle')
        : halted ? t(lang, 'transport.haltedHint') : t(lang, 'transport.resumeTitle');
    }
  }

  _updateStatus() {
    const core = this.state.core;
    const sys = this.state.system;
    if (!core || !sys) return;
    const size = core.getScreenSize();
    const s = sys.screen;
    this.els.statusSystem.textContent = `${sys.shortName} · ${s.width}×${s.height} · PAR ${parLabel(s)}`;
    const d = this.state.displaySize;
    if (d) {
      this.els.statusScale.textContent = this._t('status.scale', { value: formatScale(d) });
      this.els.statusScale.title = this._t('status.scaleTitle', { width: d.width, height: d.height, fw: size.width, fh: size.height });
    }
    const running = this.state.status === 'running';
    const fps = running ? (this.state.fps > 0 ? this.state.fps : core.fps || 60) : 0;
    this.els.statusFps.textContent = `${formatNumber(fps, 1, this._lang())} fps`;
    this.els.statusFps.title = this._t('status.fpsTitle');
    this._updateLiveStatus();
    const measuredFps = running && this.state.fps > 0 ? this.state.fps : null;
    this._syncPsxNotice(measuredFps);
    this.els.statusCore.textContent = this._coreLabel(core);
    this._updateRewindUi();
  }

  /** Round 49: compact R56 live values in the in-game status bar (NES/SMS/GG). */
  _updateLiveStatus() {
    const el = this.els && this.els.statusLive;
    if (!el) return;
    const sep = this.els.statusLiveSep;
    const core = this.state.core;
    const sys = this.state.system;
    let live = null;
    if (core && sys && typeof core.getGraphicsSnapshot === 'function'
      && (sys.id === 'nes' || sys.id === 'sms' || sys.id === 'gg')) {
      try {
        live = liveStatusFor(sys.id, core.getGraphicsSnapshot(), this._lang());
      } catch {
        live = null;
      }
    }
    el.hidden = !live;
    if (sep) sep.hidden = !live;
    el.textContent = live ? live.text : '';
    el.title = live ? live.title : '';
    if (live) el.dataset.system = sys.id;
    else delete el.dataset.system;
  }

  _togglePause() {
    const { status } = this.state;
    if (!this.state.core) return;
    if (status === 'halted') {
      this._toast(this._t('status.haltedToast'), 'warn');
      return;
    }
    if (status === 'rewinding') {
      this._clearRewindHolds();
      this.state.accumulator = 0;
      this._setRunState('running');
      this._refreshDebugger();
      return;
    }
    if (status === 'running') {
      this._setRunState('paused');
      this._refreshDebugger();
    } else {
      this.state.accumulator = 0;
      this._setRunState('running');
    }
  }

  _pumpAudio() {
    const core = this.state.core;
    if (!core) return;
    const rate = typeof core.getAudioSampleRate === 'function' ? core.getAudioSampleRate() : 44100;
    if (typeof core.drainAudioStereo === 'function') {
      const stereo = core.drainAudioStereo();
      if (!stereo) return;
      if (stereo.mono) {
        if (stereo.left && stereo.left.length) this.audio.push(stereo.left, rate);
      } else if (stereo.left && stereo.right && stereo.left.length) {
        this.audio.pushStereo(stereo.left, stereo.right, rate);
      }
      this._updateAudioMeter();
      return;
    }
    if (typeof core.drainAudio !== 'function') return;
    const samples = core.drainAudio();
    if (samples && samples.length) this.audio.push(samples, rate);
    this._updateAudioMeter();
  }

  /** Show the core audio block's Peak/RMS in the transport meter. */
  _updateAudioMeter() {
    const meter = this.els.audioMeter;
    if (!meter) return;
    const clamp = (value) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);
    const peak = Math.round(clamp(this.audio.lastPeak) * 100);
    const rms = Math.round(clamp(this.audio.lastRms) * 100);
    if (this.els.audioMeterPeak) this.els.audioMeterPeak.style.width = `${peak}%`;
    if (this.els.audioMeterRms) this.els.audioMeterRms.style.width = `${rms}%`;
    if (this.els.audioMeterPeakValue) this.els.audioMeterPeakValue.textContent = `${peak}%`;
    if (this.els.audioMeterRmsValue) this.els.audioMeterRmsValue.textContent = `${rms}%`;
    meter.setAttribute('aria-valuenow', String(peak));
    meter.setAttribute('aria-valuetext', this._t('transport.audioMeterAriaValue', { peak, rms }));
    const latencyMs = Math.round(this.audio.outputLatency * 1000);
    meter.title = this._t('transport.audioMeterTitle', {
      peak,
      rms,
      latency: latencyMs,
      unlock: this.audio.ctx ? '' : this._t('transport.audioUnlock'),
    });
  }

  _stepFrame() {
    const core = this.state.core;
    if (!core) return;
    if (this.state.status === 'rewinding') this._stopAllRewind();
    if (this.state.status === 'halted') {
      this._toast(this._t('status.haltedToast'), 'warn');
      return;
    }
    this._setRunState('paused');
    const result = this._runFrameWithLink(this._frameInputMask());
    this._canvasDirty = true;
    this._renderCanvas();
    this._drawPartnerScreen();
    this._pumpAudio();
    if (result.stopped === 'breakpoint') {
      this._onBreakpoint(result.breakpoint);
    } else if (result.stopped === 'halt' || (result.stopped === 'brk' && this._coreHalted(core))) {
      this._onHalt(result.stopped);
    } else {
      this._setRunState('paused');
      if (result.stopped === 'brk') this._onBrk(result.brk);
      else this._refreshDebugger();
    }
  }

  _stepInstruction() {
    const core = this.state.core;
    if (!core) return;
    if (this.state.status === 'rewinding') this._stopAllRewind();
    if (typeof core.stepInstruction !== 'function') {
      this._toast(this._t('status.stepUnsupported'), 'warn');
      return;
    }
    if (this.state.status === 'halted') return;
    if (this.state.status === 'running') this._setRunState('paused');
    this.state.accumulator = 0;
    const result = core.stepInstruction();
    this._canvasDirty = true;
    this._renderCanvas();
    if (result.halted || this._coreHalted(core)) {
      const snapshot = typeof core.getDebugSnapshot === 'function' ? core.getDebugSnapshot() : null;
      const reason = result.brk || (snapshot && snapshot.haltReason === 'brk') ? 'brk' : 'halt';
      this._setRunState('halted', reason);
    } else {
      this._setRunState('paused');
      if (result.brk) this._onBrk(result.brkAddress);
    }
    this._refreshDebugger();
  }

  _resetConsole() {
    const core = this.state.core;
    if (!core) return;
    this._stopAllRewind();
    this._cancelInputSession();
    this.audio.flush();
    this._updateAudioMeter();
    core.reset();
    if (this.link) this.link.resetPartner();
    this._applyOptionsToCores();
    this.state.accumulator = 0;
    this.state.fps = 0;
    this.state.frameMs = 0;
    this.state.coreFps = 0;
    this.state.lastFrameMs = 0;
    this.state.frameP95Ms = null;
    this._fpsCount = 0;
    this._fpsWindowStart = performance.now();
    this._coreFrameBaseline = null;
    this._coreFrameLatest = null;
    this._frameWorkSum = 0;
    this._frameWorkCount = 0;
    this._frameTimes = [];
    this._resetRumble();
    this._canvasDirty = true;
    this._renderCanvas();
    this._drawPartnerScreen();
    this.panel.resetView({ keepBreakpoints: true });
    if (typeof core.setBreakpoints === 'function') core.setBreakpoints([...this.panel.getBreakpoints()]);
    this._setRunState('running');
    this._refreshDebugger();
    this._updateRecordingUi();
  }

  _onBreakpoint(address) {
    const info = (this.state.core && this.state.core.coreInfo) || {};
    const detail = hex(address, info.id === 'psx' ? 8 : 4);
    this._setRunState('breakpoint', detail);
    this._toast(this._t('status.breakpointToast', { detail }), 'info');
    this._refreshDebugger();
  }

  _coreHalted(core) {
    try {
      return typeof core.isHalted === 'function' && core.isHalted();
    } catch {
      return false;
    }
  }

  _onHalt(reason) {
    this._setRunState('halted', reason === 'brk' ? 'brk' : 'halt');
    this._refreshDebugger();
  }

  /**
   * A BRK opcode is a real interrupt on the NES: show status + toast, but
   * keep the emulation running (no halted/frozen state, no disabled controls).
   */
  _onBrk(address) {
    if (!this.state.core) return;
    const hasAddress = Number.isFinite(address);
    const label = hasAddress ? hex(address, 4) : '';
    this._toast(label
      ? this._t('status.brkToastAt', { label })
      : this._t('status.brkToast'), 'warn');
    this._brkNotice = label;
    if (this._brkTimer) clearTimeout(this._brkTimer);
    this.els.statusbar.dataset.state = 'brk';
    this.els.statusText.textContent = label ? `BRK · 0x${label}` : 'BRK';
    this.panel.setStatus('brk', label);
    this._brkTimer = setTimeout(() => {
      this._brkTimer = null;
      if (this._brkNotice === null) return;
      this._brkNotice = null;
      // Restore the normal status display; the run state itself never changed.
      this._setRunState(this.state.status, this.state.statusDetail);
    }, 1600);
    this._refreshDebugger();
  }

  // ------------------------------------------------------------------ canvas / layout

  _layoutCanvas() {
    const core = this.state.core;
    const sys = this.state.system;
    if (!core || !sys) return;
    const availW = this.els.stageInner.clientWidth;
    const availH = this.els.stageInner.clientHeight;
    if (!availW || !availH) return;
    const fb = core.getScreenSize();
    const size = computeDisplaySize(availW, availH, fb.width, fb.height, pixelAspect(sys.screen));
    this.canvas.style.width = `${size.width}px`;
    this.canvas.style.height = `${size.height}px`;
    this.state.displaySize = size;
    this._updateStatus();
  }

  _renderCanvas() {
    const core = this.state.core;
    if (!core) return;
    const size = typeof core.getScreenSize === 'function' ? core.getScreenSize() : { width: this.canvas.width, height: this.canvas.height };
    this.canvas.setAttribute('aria-label', this._t('stage.canvasAria', {
      system: this.state.system ? this.state.system.name : 'Emulator',
      width: size.width,
      height: size.height,
    }));
    if (!this.imageData || this.canvas.width !== size.width || this.canvas.height !== size.height) {
      this.canvas.width = size.width;
      this.canvas.height = size.height;
      this.ctx.imageSmoothingEnabled = false;
      if (this.state.system) {
        const label = this._coreLabel(core);
        const s = this.state.system.screen;
        this.els.systemMeta.textContent = `${this.state.system.shortName} · ${size.width}×${size.height} · PAR ${parLabel(s)} · ${label}`;
      }
      this.imageData = null;
      this._layoutCanvas();
    }
    if (!this.imageData) {
      const fb = core.getFramebuffer();
      this.imageData = new ImageData(fb, size.width, size.height);
    }
    this.ctx.putImageData(this.imageData, 0, 0);
    this._canvasDirty = false;
  }

  // ------------------------------------------------------------------ debugger

  _debugBackend() {
    const core = this.state.core;
    if (!core || typeof core.getDebugSnapshot !== 'function') return null;
    return {
      snapshot: () => core.getDebugSnapshot(),
      readMemory: (address, length) => core.readMemory(address, length),
      disassembleAround: typeof core.disassembleAround === 'function' ? (pc, before, after) => core.disassembleAround(pc, before, after) : null,
      disassemble: typeof core.disassemble === 'function' ? (address, count) => core.disassemble(address, count) : null,
      disassembleAt: typeof core.disassemble === 'function' ? (address) => core.disassemble(address, 1)[0] ?? null : null,
      graphics: typeof core.getGraphicsSnapshot === 'function' ? () => core.getGraphicsSnapshot() : null,
      setPpuMask: typeof core.setPpuMask === 'function' ? (mask) => {
        const ok = core.setPpuMask(mask);
        if (ok) this._canvasDirty = true;
        return ok;
      } : null,
      memorySize: () => (typeof core.getMemorySize === 'function' ? core.getMemorySize() : 0x10000),
    };
  }

  _setDebuggerOpen(open, { persist = true } = {}) {
    this.els.dock.hidden = !open;
    this.els.debugToggle.setAttribute('aria-pressed', String(open));
    document.body.classList.toggle('dock-open', open);
    if (this.els.dockScrim) this.els.dockScrim.tabIndex = open ? 0 : -1;
    if (persist) this._setSetting({ debuggerOpen: open });
    if (open) {
      this._refreshDebugger();
      requestAnimationFrame(() => this._layoutCanvas());
    }
  }

  _refreshDebugger() {
    if (this.els.dock.hidden) return;
    this._lastDebugRefresh = performance.now();
    this.panel.refresh();
  }

  // ------------------------------------------------------------------ link cable

  /** Run one frame of the main core, coupled with the link partner if present. */
  _runFrameWithLink(mask) {
    const core = this.state.core;
    if (!core) return null;
    if (!this.link || !this.link.partner || this.link.main !== core) return core.runFrame(mask);
    const result = this.link.runFramePair(mask, () => core.runFrame(mask));
    this._linkDirty = true;
    return result;
  }

  _toggleLinkPanel(force) {
    const panel = this.els.linkPanel;
    if (!panel) return;
    const show = typeof force === 'boolean' ? force : panel.hidden;
    if (show && !this.link.canLink()) {
      this._toast(this._t('link.needsGame'), 'warn');
      return;
    }
    panel.hidden = !show;
    this.els.linkBtn.setAttribute('aria-expanded', String(show));
    if (show) {
      this._syncLinkUi();
      this._drawPartnerScreen();
    } else {
      this._clearLinkPad();
    }
  }

  _clearLinkPad() {
    if (this.link) {
      for (let slot = 0; slot < 3; slot++) this.link.setPartnerMask(0, slot);
    }
    if (this.els.linkPad) {
      for (const btn of this.els.linkPad.querySelectorAll('[data-link-btn]')) btn.classList.remove('is-down');
    }
  }

  _activeLinkSlot() {
    const slot = Number.isInteger(this._linkSlot) ? this._linkSlot : 0;
    return Math.max(0, Math.min(2, slot));
  }

  _syncLinkDelayUi() {
    const slider = this.els.linkDelaySlider;
    if (!slider) return;
    const delay = Math.max(0, Math.min(65535, Math.round(Number(this.settings.linkCableDelay) || 0)));
    slider.value = String(Math.min(512, delay));
    if (this.els.linkDelayValue) this.els.linkDelayValue.textContent = `${delay} T`;
    slider.title = this._t('link.delayTitle', { delay });
  }

  _renderLinkCores() {
    const host = this.els.linkCoreList;
    if (!host || !this.link) return;
    const canRing = this.link.canRing();
    const count = canRing ? Math.max(1, Math.min(3, (Number(this.link.ringTarget) || 2) - 1)) : 1;
    const slots = this.link.getPartnerSlots();
    const active = this._activeLinkSlot();
    let html = '';
    for (let slot = 0; slot < count; slot++) {
      const entry = slots[slot] || { core: null, name: '', label: '' };
      const canLoad = slot === 0 || !!(slots[slot - 1] && slots[slot - 1].core);
      const isActive = slot === active;
      const name = entry.core
        ? `${entry.name || 'partner.rom'}${entry.label ? ` \u00b7 ${entry.label}` : ''} \u00b7 ${this._coreLabel(entry.core)}`
        : this._t('link.noRomLoaded');
      const n = slot + 2;
      html += `<div class="link-core${isActive ? ' is-active' : ''}">
        <span class="link-core-tag">${escapeHtml(this._t('link.core', { n }))}</span>
        <span class="link-core-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
        <span class="link-core-actions">
          <button type="button" class="link-core-btn" data-link-slot-load="${slot}" ${canLoad ? '' : 'disabled'} title="${escapeHtml(this._t('link.loadCoreTitle', { n }))}">${escapeHtml(this._t('link.loadRom'))}</button>
          ${entry.core ? `<button type="button" class="link-core-btn" data-link-slot-select="${slot}" title="${escapeHtml(this._t('link.showCoreTitle', { n }))}">${escapeHtml(this._t('link.show'))}</button>` : ''}
          ${entry.core ? `<button type="button" class="link-core-btn" data-link-slot-remove="${slot}" title="${escapeHtml(this._t('link.removeCoreTitle', { n }))}">${escapeHtml(this._t('link.remove'))}</button>` : ''}
        </span>
      </div>`;
    }
    host.innerHTML = html;
  }

  _syncLinkSpeedHint() {
    const hint = this.els.linkSpeedHint;
    if (!hint || !this.link) return;
    let show = false;
    let partnerCoreNumber = 0;
    try {
      const mainCore = this.state.core;
      const mainGfx = mainCore && typeof mainCore.getGraphicsSnapshot === 'function'
        ? mainCore.getGraphicsSnapshot()
        : null;
      const partnerGfxs = [];
      const partnerNumbers = [];
      for (const entry of this.link.getPartnerSlots()) {
        if (!entry.core) continue;
        try {
          const partnerGfx = typeof entry.core.getGraphicsSnapshot === 'function' ? entry.core.getGraphicsSnapshot() : null;
          if (partnerGfx) {
            partnerGfxs.push(partnerGfx);
            partnerNumbers.push(entry.slot + 2);
          }
        } catch {
          // ignore partner snapshot errors
        }
      }
      if (isCgbDoubleSpeedWithDmgPartner(mainGfx, partnerGfxs)) {
        const dmgIndex = partnerGfxs.findIndex((gfx) => gfx && gfx.cgb === false);
        show = true;
        partnerCoreNumber = dmgIndex >= 0 ? partnerNumbers[dmgIndex] : 2;
      }
    } catch {
      show = false;
    }
    hint.hidden = !show;
    if (show) {
      hint.textContent = this._t('link.doubleSpeed', {
        rom: this.state.romName || 'ROM',
        core: partnerCoreNumber,
      });
    }
  }

  _syncLinkUi() {
    if (!this.link || !this.els.linkBtn) return;
    const link = this.link;
    const canLink = link.canLink();
    const canRing = link.canRing();
    if (!canLink && this.els.linkPanel && !this.els.linkPanel.hidden) this._toggleLinkPanel(false);
    this.els.linkBtn.disabled = !canLink;
    this.els.linkBtn.title = this._t(canLink ? 'link.btnTitleConnected' : 'link.btnTitleNeedsGame');
    if (!this.els.linkPanel) return;
    const ringCount = canRing ? Math.max(1, Math.min(3, (Number(link.ringTarget) || 2) - 1)) : 1;
    if (!Number.isInteger(link.activeSlot) || link.activeSlot < 0 || link.activeSlot >= Math.max(ringCount, link.partnerCount)) link.activeSlot = 0;
    this._linkSlot = link.activeSlot;
    const activeEntry = link.getPartnerSlot(this._activeLinkSlot());
    const partner = activeEntry && activeEntry.core ? activeEntry.core : null;
    const mainName = this.state.core
      ? `${this.state.romName || 'ROM'}${this.state.system ? ` \u00b7 ${this.state.system.shortName}` : ''} \u00b7 ${this._coreLabel()}`
      : this._t('link.noRom');
    const activeCoreNumber = this._activeLinkSlot() + 2;
    const partnerName = partner
      ? this._t('link.partnerCore', {
        n: activeCoreNumber,
        name: `${activeEntry.name || 'partner.rom'}${activeEntry.label ? ` \u00b7 ${activeEntry.label}` : ''} \u00b7 ${this._coreLabel(partner)}`,
      })
      : this._t('link.partnerCoreNoRom', { n: activeCoreNumber });
    this.els.linkMainName.textContent = mainName;
    this.els.linkPartnerName.textContent = partnerName;
    this.els.linkHint.textContent = canLink
      ? this._t(canRing ? 'link.hintRing' : 'link.hintSms')
      : this._t('link.needsGame');
    this.els.linkStatus.textContent = this._t(link.connected
      ? 'link.status.connected'
      : link.partner ? 'link.status.disconnected' : 'link.status.none');
    this.els.linkStatus.dataset.state = link.connected ? 'on' : 'off';
    if (this.els.linkRingSize) {
      this.els.linkRingSize.value = String(canRing ? Math.max(2, Math.min(4, Number(link.ringTarget) || 2)) : 2);
      this.els.linkRingSize.disabled = !canRing;
    }
    if (this.els.linkRingNote) {
      this.els.linkRingNote.textContent = canRing
        ? this._t(ringCount === 1 ? 'link.ringNoteOne' : 'link.ringNoteMany', { count: ringCount })
        : this._t('link.ringNoteSms');
    }
    this._syncLinkDelayUi();
    this._renderLinkCores();
    const toggle = this.els.linkToggleBtn;
    toggle.disabled = !canLink || !link.isReady();
    toggle.textContent = this._t(link.connected ? 'link.stop' : 'link.start');
    toggle.setAttribute('aria-pressed', String(link.connected));
    if (this.els.linkSameBtn) this.els.linkSameBtn.disabled = !canLink || !this.state.romBytes;
    const s = link.stats;
    const lastMain = s.lastFromMain;
    const lastPartner = s.lastFromPartner;
    const mainDetail = lastMain ? this._t('link.detailMain', { sent: hex(lastMain.sent, 2), received: hex(lastMain.received, 2) }) : '';
    const partnerDetail = lastPartner ? this._t('link.detailPartner', { sent: hex(lastPartner.sent, 2), received: hex(lastPartner.received, 2) }) : '';
    let statsText = this._t('link.stats', {
      mainSent: s.mainSent,
      mainReceived: s.mainReceived,
      partnerSent: s.partnerSent,
      partnerReceived: s.partnerReceived,
      mainDetail,
      partnerDetail,
    });
    if (link.memberStats && link.memberStats.length > 2) {
      for (let i = 2; i < link.memberStats.length; i++) {
        const ms = link.memberStats[i];
        statsText += this._t('link.statsMember', { n: i + 1, sent: ms.sent, received: ms.received });
      }
    }
    this.els.linkStats.textContent = statsText;
    if (this.els.linkPairStats) {
      if (!link.partner) {
        this.els.linkPairStats.innerHTML = '';
      } else {
        this.els.linkPairStats.innerHTML = link.pairStats.map((pair) => {
          const aName = this._t('link.core', { n: pair.a + 1 });
          const bName = this._t('link.core', { n: pair.b + 1 });
          const aDetail = pair.lastA !== null && pair.lastA !== undefined ? ` ($${hex(pair.lastA, 2)})` : '';
          const bDetail = pair.lastB !== null && pair.lastB !== undefined ? ` ($${hex(pair.lastB, 2)})` : '';
          return `<div class="link-pair">
            <span class="link-pair-label">${escapeHtml(aName)} \u2194 ${escapeHtml(bName)}</span>
            <span class="link-pair-stat">${escapeHtml(aName)} \u2192 ${escapeHtml(bName)}: <b>${pair.aToB}</b>${aDetail}</span>
            <span class="link-pair-stat">${escapeHtml(bName)} \u2192 ${escapeHtml(aName)}: <b>${pair.bToA}</b>${bDetail}</span>
            <span class="link-pair-stat">${escapeHtml(this._t('link.pairTotal'))} <b>${pair.transfers}</b></span>
          </div>`;
        }).join('');
      }
    }
    if (this.els.linkResetStatsBtn) this.els.linkResetStatsBtn.disabled = !canLink;
    if (this.els.linkPad) {
      for (const btn of this.els.linkPad.querySelectorAll('[data-link-btn]')) btn.disabled = !partner;
    }
    this._syncLinkSpeedHint();
  }

  _drawPartnerScreen() {
    const entry = this.link ? this.link.getPartnerSlot(this._activeLinkSlot()) : null;
    const partner = entry && entry.core ? entry.core : null;
    if (!partner || !this.linkCtx || !this.els.linkPanel || this.els.linkPanel.hidden) {
      this._linkDirty = false;
      return;
    }
    const size = typeof partner.getScreenSize === 'function' ? partner.getScreenSize() : { width: 160, height: 144 };
    const fb = partner.getFramebuffer();
    if (this.els.linkScreen.width !== size.width || this.els.linkScreen.height !== size.height) {
      this.els.linkScreen.width = size.width;
      this.els.linkScreen.height = size.height;
      this.els.linkScreen.style.width = `${size.width}px`;
      this.els.linkScreen.style.height = `${size.height}px`;
      this._linkImageData = null;
    }
    if (!this._linkImageData || this._linkImageData.data.length !== fb.length) {
      this._linkImageData = new ImageData(fb, size.width, size.height);
    }
    this.linkCtx.putImageData(this._linkImageData, 0, 0);
    this._linkDirty = false;
  }

  async _loadLinkPartnerBytes(bytes, name, { slot = null } = {}) {
    if (!bytes || !bytes.length) return false;
    const token = ++this._linkSeq;
    const detected = detectSystemByFilename(name);
    const mainId = this.state.system ? this.state.system.id : null;
    let sysId = ['gb', 'gbc', 'sms', 'gg'].includes(detected)
      ? detected
      : (['gb', 'gbc', 'sms', 'gg'].includes(mainId) ? mainId : 'gb');
    const resolved = resolveRomSystem(findSystem(sysId), bytes);
    if (resolved) sysId = resolved.id;
    // Pick the requested/selected partner slot; without earlier cores filled
    // fall back to the first free slot so rings grow in order (core 1 -> 2 -> 3 -> 4).
    const entries = this.link ? this.link.getPartnerSlots() : [];
    let targetSlot = Number.isInteger(slot) ? slot : this._activeLinkSlot();
    targetSlot = Math.max(0, Math.min(2, targetSlot));
    const previousFilled = targetSlot === 0 || !!(entries[targetSlot - 1] && entries[targetSlot - 1].core);
    if (!previousFilled) targetSlot = Math.max(0, Math.min(2, this.link ? this.link.partnerCount : 0));
    if (this.link && this.link.partnerCount >= 3 && !(entries[targetSlot] && entries[targetSlot].core)) targetSlot = 2;
    let coreRef = null;
    const onSerialByte = (sent, received) => {
      if (!this.link || !coreRef) return;
      const index = this.link.getPartnerSlots().findIndex((entry) => entry.core === coreRef);
      if (index >= 0) this.link.notifyMember(index + 1, sent, received);
    };
    let core;
    try {
      core = await createCore({
        system: findSystem(sysId),
        rom: bytes,
        options: {
          ...this._coreOptionsFor(sysId),
          audio: true,
          onSerialByte,
        },
      });
    } catch (error) {
      this._toast(this._t('link.startPartnerError', { message: error.message }), 'error');
      return false;
    }
    coreRef = core;
    if (token !== this._linkSeq) {
      try {
        core.destroy?.();
      } catch {
        // ignore
      }
      return false;
    }
    if (typeof core.connectSerial !== 'function') {
      try {
        core.destroy?.();
      } catch {
        // ignore
      }
      this._toast(this._t('link.partnerWrongRom'), 'error');
      return false;
    }
    const matched = this._matchSystemToCore(core, findSystem(sysId)) || findSystem(sysId) || findSystem('gb');
    const label = matched.shortName;
    this._linkImageData = null;
    try {
      this.link.setPartnerAt(targetSlot, core, { name, label });
    } catch (error) {
      try {
        core.destroy?.();
      } catch {
        // ignore
      }
      this._toast(this._t('link.startPartnerError', { message: error.message }), 'error');
      return false;
    }
    this.link.activeSlot = targetSlot;
    this._linkSlot = targetSlot;
    this._applyCoreOptionsLive(core);
    this._drawPartnerScreen();
    this._syncLinkUi();
    this._toast(this._t('link.toastCoreLoaded', { n: targetSlot + 2, name, label: `${label} \u00b7 ${this._coreLabel(core)}` }), 'info');
    return true;
  }

  /** Start a second instance of the current ROM as the link partner. */
  async _startSameRomPartner() {
    if (!this.state.romBytes || !this.state.romBytes.length) {
      this._toast(this._t('link.loadMainFirst'), 'warn');
      return false;
    }
    return this._loadLinkPartnerBytes(this.state.romBytes, this.state.romName || 'partner.rom', { slot: this._activeLinkSlot() });
  }

  /** Load one of the quick test ROMs (GB/GBC in tests/roms/gb, SMS/GG in tests/roms/sms, NES in tests/roms, PSX hex test programs in tests/psx/bins and tests/psx/programs). */
  async _startTestRom(name, target = 'main') {
    if (!name) return false;
    const lower = name.toLowerCase();
    // Round 32: PSX foundation programs are plain-text .hex files in
    // tests/psx/bins/. Round 33: catalog entries under psx/programs/ load the
    // round-39 GPU/DMA programs from tests/psx/programs/.
    const isPsx = lower.endsWith('.psx') || lower.endsWith('.bin') || lower.endsWith('.hex');
    const folder = isPsx ? '' : (lower.endsWith('.gb') || lower.endsWith('.gbc')
      ? 'gb/'
      : (lower.endsWith('.sms') || lower.endsWith('.gg') ? 'sms/' : ''));
    const catalog = catalogEntry(name);
    const entry = isPsx ? catalog : null;
    const isPsxProgram = !!entry && entry.group === 'psx' && typeof entry.path === 'string' && entry.path.startsWith('psx/programs/');
    // Round 48: generated R53/R54/R55 ROMs live in build/roms/ (copied to
    // dist/build/roms/ by scripts/build.js) instead of tests/roms/.
    const isGenerated = !!catalog && catalog.generated === true;
    const url = isGenerated
      ? `../build/roms/${encodeURIComponent(name)}`
      : (isPsx
        ? `../tests/psx/${isPsxProgram ? 'programs/' : 'bins/'}${encodeURIComponent(name)}`
        : `../tests/roms/${folder}${encodeURIComponent(name)}`);
    let bytes;
    try {
      const response = await fetch(url, { cache: 'no-cache' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      this._toast(this._t('rom.testLoadError', { name, message: error.message }), 'error');
      return false;
    }
    if (target === 'partner') return this._loadLinkPartnerBytes(bytes, name, { slot: this._activeLinkSlot() });
    const detectedId = isPsx ? 'ps1' : (detectSystemByFilename(name) || (folder ? 'gb' : 'sms'));
    const ok = await this._loadRomBytes(bytes, name, {
      source: 'demo',
      targetSystem: findSystem(detectedId) || findSystem('gb'),
      remember: { kind: 'test', file: name },
      toastMessage: (label, actual) => this._t('rom.testLoaded', { name, system: actual.shortName, label }),
    });
    if (ok) {
      this._syncLinkUi();
      this._drawPartnerScreen();
    }
    return ok;
  }

  /** Backwards-compatible alias for the GB-focused name used before round 12. */
  async _startGbTestRom(name, target = 'main') {
    return this._startTestRom(name, target);
  }

  // ------------------------------------------------------------------ save states

  _toggleShelf(force) {
    const pop = this.els.statesPopover;
    const show = typeof force === 'boolean' ? force : pop.hidden;
    pop.hidden = !show;
    this.els.statesBtn.setAttribute('aria-expanded', String(show));
    if (show) this._renderShelf();
  }

  /** Plain text for the Round-34/36 MMC5 state details (empty for v1/other mappers). */
  _mmc5StateDetails(block, lang) {
    const details = block && block.mmc5;
    if (!details) return '';
    const na = t(lang, 'shelf.mmc5Na');
    const hex = (value, width) => (Number.isFinite(value)
      ? `$${value.toString(16).toUpperCase().padStart(width, '0')}`
      : na);
    const intOrNa = (value) => (Number.isFinite(value) ? String(value) : na);
    const yesNoOrNa = (value) => (value === true
      ? t(lang, 'shelf.mmc5Yes')
      : value === false ? t(lang, 'shelf.mmc5No') : na);
    const arb = details.exramArbitration;
    const cpu = arb && Number.isFinite(arb.cpuWins) ? arb.cpuWins : na;
    const ppu = arb && Number.isFinite(arb.ppuWins) ? arb.ppuWins : na;
    let pending = na;
    if (Array.isArray(details.exramPendingWrites)) {
      pending = details.exramPendingWrites.length
        ? `${details.exramPendingWrites.length} (${details.exramPendingWrites.map((write) => t(lang, 'shelf.mmc5PendingItem', {
          dot: Number.isFinite(write.dot) ? write.dot : na,
          address: hex(write.address, 3),
          value: hex(write.value, 2),
          previous: hex(write.previous, 2),
          mode: Number.isFinite(write.mode) ? write.mode : na,
        })).join('; ')})`
        : '0';
    }
    let conflict = na;
    if (details.exramLastConflict === null) {
      conflict = t(lang, 'shelf.mmc5None');
    } else if (details.exramLastConflict && typeof details.exramLastConflict === 'object') {
      const last = details.exramLastConflict;
      conflict = t(lang, 'shelf.mmc5Conflict', {
        dot: Number.isFinite(last.dot) ? last.dot : na,
        address: hex(last.address, 3),
        mode: Number.isFinite(last.mode) ? last.mode : na,
        winner: typeof last.winner === 'string' && last.winner ? last.winner : na,
      });
    }
    const dots = Number.isFinite(details.ppuTotalDots) ? details.ppuTotalDots : na;
    const mmc5a = details.mmc5a && typeof details.mmc5a === 'object' ? details.mmc5a : {};
    const hasLastStrobe = Object.prototype.hasOwnProperty.call(mmc5a, 'lastStrobe');
    let lastStrobe = na;
    if (hasLastStrobe) {
      if (mmc5a.lastStrobe === null) lastStrobe = t(lang, 'shelf.mmc5None');
      else if (mmc5a.lastStrobe && typeof mmc5a.lastStrobe === 'object') {
        const strobe = mmc5a.lastStrobe;
        const address = Number.isFinite(strobe.address) ? `$${strobe.address.toString(16).toUpperCase()}` : na;
        lastStrobe = t(lang, 'shelf.mmc5StrobeItem', {
          pin: typeof strobe.pin === 'string' && strobe.pin ? strobe.pin : na,
          kind: typeof strobe.kind === 'string' && strobe.kind ? strobe.kind : na,
          address,
          cycle: intOrNa(strobe.cycle),
          dot: intOrNa(strobe.dot),
        });
      }
    }
    const timerValue = Number.isFinite(mmc5a.timerValue) ? hex(mmc5a.timerValue, 4) : na;
    const timer = mmc5a.timerRunning === true
      ? t(lang, 'shelf.mmc5Running')
      : mmc5a.timerRunning === false ? t(lang, 'shelf.mmc5Stopped') : na;
    return t(lang, 'shelf.mapperMmc5StatsV3', {
      version: Number.isInteger(block.version) ? block.version : '?',
      cpu, ppu, pending, conflict, dots,
      portControl: hex(mmc5a.portControl, 2),
      portData: hex(mmc5a.portData, 2),
      pinCl3: intOrNa(mmc5a.pinInputCl3),
      pinSl3: intOrNa(mmc5a.pinInputSl3),
      cl3: intOrNa(mmc5a.cl3Strobes),
      sl3: intOrNa(mmc5a.sl3Strobes),
      lastStrobe,
      timerValue,
      timer,
      timerIrq: yesNoOrNa(mmc5a.timerIrqFlag),
    });
  }

  /** Plain text for the Round-35 SMS35 v1 state block (empty when absent). */
  _sms35StateDetails(block, lang) {
    if (!block || block.format !== 'SMS35' || block.version !== 1) return '';
    const na = t(lang, 'shelf.sms35Na');
    const intOrNa = (value) => (Number.isFinite(value) ? String(value) : na);
    const hexOrNa = (value, width) => (Number.isFinite(value)
      ? `$${value.toString(16).toUpperCase().padStart(width, '0')}`
      : na);
    const yesNoOrNa = (value) => (value === true
      ? t(lang, 'shelf.sms35Yes')
      : value === false ? t(lang, 'shelf.sms35No') : na);
    const vdp = block.vdp || {};
    const psg = block.psg || {};
    const io = block.io || {};
    const region = typeof io.consoleRegion === 'string' && io.consoleRegion ? io.consoleRegion : na;
    const banks = Array.isArray(io.biosBanks) && io.biosBanks.length
      ? io.biosBanks.map((value) => intOrNa(value)).join('/')
      : na;
    return t(lang, 'shelf.sms35Stats', {
      countdown: intOrNa(vdp.lineIrqCountdown),
      cram: hexOrNa(vdp.ggCramLatch, 2),
      noise: intOrNa(psg.noisePhase),
      volume: intOrNa(psg.ggVolume),
      region,
      bios: yesNoOrNa(io.biosPresent),
      banks,
      writes: intOrNa(io.biosWrites),
      slots: intOrNa(io.biosSlotWrites),
      mapper: intOrNa(io.biosMapperWrites),
      detected: yesNoOrNa(io.biosWriteDetected),
    });
  }

  /** Round 40: PSX core states use system 'PSX', the frontend system id is 'ps1'. */
  _slotStateMatchesSystem(systemId, stateSystem) {
    const id = String(systemId || '').toLowerCase();
    const state = String(stateSystem || '').toLowerCase();
    if (id === 'ps1') return state === 'ps1' || state === 'psx';
    if (id === 'sms' || id === 'gg') return state === id || state === 'sms' || state === 'gg';
    return state === id;
  }

  _renderShelf() {
    const sys = this.state.system || findSystem(this.settings.system);
    if (!sys) return;
    const lang = normalizeLanguage(this.settings.language);
    const e = this.els;
    e.shelfSystem.textContent = sys.shortName;
    const slots = this.stateStore.list(sys.id);
    const filled = slots.filter((s) => s.entry).length;
    e.statesCount.textContent = `${filled}/${SLOT_COUNT}`;
    const active = this.settings.slot;
    const versionLabel = saveStateVersionLabel(sys.id);
    const stateVersion = versionLabel
      ? `${versionLabel.replace(/^Save states/, t(lang, 'shelf.versionPrefix'))} · `
      : '';
    e.shelfHint.textContent = t(lang, 'shelf.hint', { version: stateVersion, slot: active + 1 });
    if (e.statesBtn) {
      e.statesBtn.title = t(lang, 'shelf.buttonTitle', { slot: active + 1 });
      e.statesBtn.setAttribute('aria-label', t(lang, 'shelf.button'));
    }
    if (e.statesPopover) e.statesPopover.setAttribute('aria-label', t(lang, 'shelf.head'));
    this._renderShelfAlert(sys.id);
    this._renderStateFileAlert();

    let html = '';
    for (const { slot, entry, corrupt } of slots) {
      const num = slot + 1;
      const activeCls = slot === active ? ' is-active' : '';
      if (entry) {
        const dateText = formatSlotDate(entry.createdAt, lang);
        const thumb = entry.thumbnail
          ? `<img class="slot-thumb" src="${escapeHtml(entry.thumbnail)}" alt="">`
          : `<div class="slot-thumb is-empty">${escapeHtml(t(lang, 'shelf.noPreview'))}</div>`;
        const key = `${sys.id}:${slot}`;
        const slotError = this._slotErrors.get(key);
        // Round 27/28/30/31: sub-blocks in the state (NES2 payload.cpu/apu/mapper)
        // with version; MMC5 v3 adds MMC5A pins, strobe counters, last strobe
        // and 16-bit timer. Old mapper/CPU/APU blocks are labelled as older
        // and load with defaults; newer blocks are rejected up front.
        const mapperBlocks = saveStateMapperBlocks(sys.id, entry.state);
        const unsupportedBlock = mapperBlocks.find((block) => mapperBlockUnsupported(block));
        const cpuBlock = saveStateCpuBlock(sys.id, entry.state);
        const apuBlock = saveStateApuBlock(sys.id, entry.state);
        const unsupportedCpu = cpuBlock && cpuBlock.unsupported ? cpuBlock : null;
        const unsupportedText = unsupportedBlock
          ? t(lang, 'shelf.mapperUnsupported', {
            name: unsupportedBlock.name,
            version: unsupportedBlock.version ?? '?',
            latest: unsupportedBlock.latestVersion ?? MMC5_STATE_BLOCK_VERSION,
          })
          : unsupportedCpu
            ? t(lang, 'shelf.cpuUnsupported', {
              version: unsupportedCpu.version ?? '?',
              latest: unsupportedCpu.latestVersion ?? CPU_STATE_BLOCK_VERSION,
            })
            : '';
        const blocked = this._badSlots.has(key) || !!slotError;
        const bad = blocked || !!unsupportedBlock || !!unsupportedCpu;
        const mismatch = slotError
          ? t(lang, 'shelf.rejectedMeta', { error: slotError })
          : unsupportedText
            ? unsupportedText
            : bad
              ? t(lang, 'shelf.incompatible')
              : entry.state && entry.state.system && !this._slotStateMatchesSystem(sys.id, entry.state.system) ? t(lang, 'shelf.otherSystem') : '';
        const deleteTitle = escapeHtml(t(lang, 'shelf.deleteTitle', { slot: num }));
        const slotVersion = saveStateSlotVersion(sys.id, entry.state);
        const versionText = slotVersion
          ? ` · ${t(lang, slotVersion.legacy ? 'shelf.slotVersionOld' : 'shelf.slotVersion', { n: slotVersion.version })}`
          : '';
        const cpuText = cpuBlock
          ? ` · ${t(lang, cpuBlock.legacy ? 'shelf.cpuBlockOld' : 'shelf.cpuBlock', { n: cpuBlock.version ?? 1 })}`
          : '';
        const apuText = apuBlock
          ? ` · ${t(lang, apuBlock.legacy ? 'shelf.apuBlockOld' : 'shelf.apuBlock', { n: apuBlock.version ?? 1 })}`
          : '';
        const mapperText = mapperBlocks
          .map((block) => ` · ${t(lang, mapperBlockLegacy(block) ? 'shelf.mapperBlockOld' : 'shelf.mapperBlock', { name: block.name, version: block.version ?? '?' })}`)
          .join('');
        const mapperDetails = mapperBlocks
          .map((block) => this._mmc5StateDetails(block, lang))
          .filter(Boolean)
          .join(' | ');
        // Round 29: SMS/GG states may carry the SMS35 v1 block; old v3
        // states without it render exactly as before.
        const sms35 = saveStateSms35Block(sys.id, entry.state);
        const sms35Text = sms35 ? ` · ${t(lang, 'shelf.sms35Block')}` : '';
        const sms35Details = sms35 ? this._sms35StateDetails(sms35, lang) : '';
        const infoDetails = [mapperDetails, sms35Details].filter(Boolean).join(' | ');
        const metaText = `${dateText}${versionText}${cpuText}${apuText}${mapperText}${sms35Text}${mismatch}`;
        const metaTitle = infoDetails ? `${metaText} · ${infoDetails}` : metaText;
        html += `<div class="slot${activeCls}${bad ? ' is-bad' : ''}" data-slot="${slot}">
          ${thumb}
          <div class="slot-info">
            <div class="slot-title"><span class="slot-num">Slot ${num}</span><span class="slot-rom">${escapeHtml(entry.romName || 'ROM')}</span></div>
            <div class="slot-meta" title="${escapeHtml(metaTitle)}">${escapeHtml(metaText)}</div>
            ${mapperDetails ? `<div class="slot-mapper-details" data-slot-mmc5>${escapeHtml(mapperDetails)}</div>` : ''}
            ${sms35Details ? `<div class="slot-mapper-details" data-slot-sms35>${escapeHtml(sms35Details)}</div>` : ''}
          </div>
          <div class="slot-actions">
            ${blocked ? '' : `<button type="button" class="slot-btn primary" data-slot-action="load" data-slot="${slot}" title="${escapeHtml(t(lang, 'shelf.loadTitle', { slot: num }))}">${escapeHtml(t(lang, 'shelf.load'))}</button>`}
            <button type="button" class="slot-btn" data-slot-action="save" data-slot="${slot}" title="${escapeHtml(t(lang, bad ? 'shelf.overwriteTitle' : 'shelf.saveTitle', { slot: num }))}">${escapeHtml(t(lang, bad ? 'shelf.overwrite' : 'shelf.save'))}</button>
            <button type="button" class="slot-btn danger" data-slot-action="delete" data-slot="${slot}" aria-label="${deleteTitle}" title="${deleteTitle}">×</button>
          </div>
        </div>`;
      } else if (corrupt) {
        const deleteTitle = escapeHtml(t(lang, 'shelf.deleteTitle', { slot: num }));
        html += `<div class="slot" data-slot="${slot}">
          <div class="slot-thumb is-empty">${escapeHtml(t(lang, 'shelf.errorThumb'))}</div>
          <div class="slot-info">
            <div class="slot-title"><span class="slot-num">Slot ${num}</span><span class="slot-rom">${escapeHtml(t(lang, 'shelf.corruptTitle'))}</span></div>
            <div class="slot-meta">${escapeHtml(t(lang, 'shelf.corruptMeta'))}</div>
          </div>
          <div class="slot-actions">
            <button type="button" class="slot-btn" data-slot-action="save" data-slot="${slot}" title="${escapeHtml(t(lang, 'shelf.overwriteTitle', { slot: num }))}">${escapeHtml(t(lang, 'shelf.save'))}</button>
            <button type="button" class="slot-btn danger" data-slot-action="delete" data-slot="${slot}" aria-label="${deleteTitle}" title="${deleteTitle}">×</button>
          </div>
        </div>`;
      } else {
        html += `<div class="slot${activeCls}" data-slot="${slot}">
          <div class="slot-thumb is-empty">${escapeHtml(t(lang, 'shelf.emptyThumb'))}</div>
          <div class="slot-info">
            <div class="slot-title"><span class="slot-num">Slot ${num}</span><span class="slot-empty-title">${escapeHtml(t(lang, 'shelf.emptyTitle'))}</span></div>
            <div class="slot-meta">${escapeHtml(t(lang, 'shelf.noState'))}</div>
          </div>
          <div class="slot-actions">
            <button type="button" class="slot-btn primary" data-slot-action="save" data-slot="${slot}" title="${escapeHtml(t(lang, 'shelf.saveTitle', { slot: num }))}">${escapeHtml(t(lang, 'shelf.save'))}</button>
          </div>
        </div>`;
      }
    }
    e.shelfList.innerHTML = html;
  }

  /** Visible banner with the core's exact rejection message for the save-state shelf. */
  _renderShelfAlert(systemId) {
    const host = this.els.shelfAlert;
    if (!host) return;
    const alert = this._slotAlert && this._slotAlert.systemId === systemId ? this._slotAlert : null;
    if (!alert) {
      host.hidden = true;
      host.innerHTML = '';
      delete host.dataset.slot;
      return;
    }
    const lang = normalizeLanguage(this.settings.language);
    const info = describeSaveStateError(alert.message, lang);
    const dismiss = escapeHtml(t(lang, 'shelf.alertDismiss'));
    host.hidden = false;
    host.dataset.slot = String(alert.slot);
    host.innerHTML = `<div class="shelf-alert-head"><strong>${escapeHtml(t(lang, 'shelf.alertTitle'))}</strong><button type="button" class="shelf-alert-close" data-slot-alert-close aria-label="${dismiss}" title="${dismiss}">\u00d7</button></div>
      <p class="shelf-alert-reason">${escapeHtml(t(lang, 'shelf.alertSlot', { slot: alert.slot + 1, reason: info.reason }))}</p>
      <code class="shelf-alert-core">${escapeHtml(info.coreMessage)}</code>`;
  }

  _makeThumbnail() {
    try {
      const sys = this.state.system;
      const thumbW = 176;
      const thumbH = Math.max(1, Math.round(thumbW / displayAspect(sys.screen)));
      const c = document.createElement('canvas');
      c.width = thumbW;
      c.height = thumbH;
      const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.canvas, 0, 0, thumbW, thumbH);
      return c.toDataURL('image/jpeg', 0.72);
    } catch {
      return '';
    }
  }

  _saveSlot(slot, { quiet = false } = {}) {
    const core = this.state.core;
    const sys = this.state.system;
    if (!core || !sys) return false;
    if (typeof core.saveState !== 'function') {
      this._toast(this._t('save.unsupported'), 'warn');
      return false;
    }
    let stateObj;
    try {
      stateObj = core.saveState();
    } catch (error) {
      this._toast(this._t('save.createError', { message: error.message }), 'error');
      return false;
    }
    const snap = typeof core.getDebugSnapshot === 'function' ? core.getDebugSnapshot() : null;
    try {
      const result = this.stateStore.save(sys.id, slot, {
        romName: this.state.romName,
        romHash: snap ? snap.romHash : '',
        thumbnail: this._makeThumbnail(),
        state: stateObj,
      });
      this._badSlots.delete(`${sys.id}:${slot}`);
      this._slotErrors.delete(`${sys.id}:${slot}`);
      if (this._slotAlert && this._slotAlert.key === `${sys.id}:${slot}`) this._slotAlert = null;
      if (this.settings.slot !== slot) this._setSetting({ slot });
      this._syncSystemUi();
      if (!quiet) {
        this._toast(this._t(result.overwritten ? 'save.overwrote' : 'save.saved', { slot: slot + 1, system: sys.shortName }), 'ok');
      }
      return true;
    } catch (error) {
      this._toast(error.message || this._t('save.saveError'), 'error');
      return false;
    }
  }

  _loadSlot(slot, { quick = false } = {}) {
    const core = this.state.core;
    const sys = this.state.system;
    if (!core || !sys) return false;
    const entry = this.stateStore.load(sys.id, slot);
    if (!entry) {
      this._toast(this._t('save.slotEmpty', { slot: slot + 1 }), 'info');
      return false;
    }
    if (typeof core.loadState !== 'function') {
      this._toast(this._t('save.unsupported'), 'warn');
      return false;
    }
    const snap = typeof core.getDebugSnapshot === 'function' ? core.getDebugSnapshot() : null;
    const key = `${sys.id}:${slot}`;
    const legacyNes = isLegacyNesState(sys.id, entry.state);
    const cpuBlock = saveStateCpuBlock(sys.id, entry.state);
    let mismatch = false;
    if (entry.romHash && snap && snap.romHash && entry.romHash !== snap.romHash) mismatch = true;
    if (this.state.status === 'rewinding') this._stopAllRewind();
    const wasRunning = this.state.status === 'running';
    this._cancelInputSession();
    this.audio.flush();
    this._updateAudioMeter();
    let psxMigrated = null;
    try {
      core.loadState(entry.state);
      if (sys.id === 'ps1' && typeof core.getDebugSnapshot === 'function') {
        const loaded = core.getDebugSnapshot();
        const saveState = loaded && loaded.saveState;
        if (saveState && saveState.migrated) psxMigrated = { from: saveState.migratedFrom };
      }
      if (legacyNes) {
        // Rewrite a legacy v1 NES slot as v2 right away; the core has all
        // v2 fields restored, so the new snapshot is a complete current state.
        try {
          const fresh = typeof core.saveState === 'function' ? core.saveState() : null;
          if (fresh) {
            this.stateStore.save(sys.id, slot, {
              romName: entry.romName || this.state.romName,
              romHash: entry.romHash || (snap ? snap.romHash : ''),
              thumbnail: entry.thumbnail || '',
              state: fresh,
            });
          }
        } catch {
          // Best effort: the slot stays v1 until the next manual save (v2).
        }
      }
    } catch (error) {
      const message = error.message || this._t('save.unknownError');
      this._slotErrors.set(key, message);
      if (/version|checksum|corrupt|not a PolyCore|not an? .*save state|does not match|incomplete|invalid|NES2|different ROM|belongs to|too small|too short/i.test(message)) {
        this._badSlots.add(key);
      }
      this._slotAlert = { key, slot, systemId: sys.id, message };
      this._renderShelf();
      this._toast(this._t('save.loadFailed', { message }), 'error', 5600);
      this._updateRecordingUi();
      return false;
    }
    this._badSlots.delete(key);
    this._slotErrors.delete(key);
    if (this._slotAlert && this._slotAlert.key === key) this._slotAlert = null;
    this._applyCoreOptionsLive(core);
    this.state.accumulator = 0;
    if (this.settings.slot !== slot) this._setSetting({ slot });
    this._canvasDirty = true;
    this._renderCanvas();
    const halted = typeof core.isHalted === 'function' && core.isHalted();
    if (halted) {
      const reason = snap && core.getDebugSnapshot ? core.getDebugSnapshot().haltReason : 'halt';
      this._setRunState('halted', reason === 'brk' ? 'brk' : 'halt');
    } else {
      this._setRunState(wasRunning ? 'running' : 'paused');
    }
    this._syncSystemUi();
    this._pollRumble();
    this._refreshDebugger();
    if (legacyNes) {
      this._toast(this._t('save.loadedLegacy', { slot: slot + 1, system: sys.shortName }), mismatch ? 'warn' : 'info', 5200);
    } else if (cpuBlock && cpuBlock.legacy) {
      // Round 31: old CPU blocks (v1 or unversioned) load with cycleBase 0.
      this._toast(this._t('save.loadedCpuDefaults', { slot: slot + 1, n: cpuBlock.version ?? 1, system: sys.shortName }), mismatch ? 'warn' : 'info', 5600);
    } else if (psxMigrated) {
      // Round 40: PSX v1-v3 states load and are migrated to v4 by the core.
      this._toast(this._t(mismatch ? 'save.loadedDifferentRom' : 'save.loadedPsxMigrated', {
        slot: slot + 1,
        from: psxMigrated.from === null || psxMigrated.from === undefined ? '?' : psxMigrated.from,
        system: sys.shortName,
      }), mismatch ? 'warn' : 'info', 6000);
    } else {
      this._toast(this._t(mismatch ? 'save.loadedDifferentRom' : 'save.loaded', { slot: slot + 1, system: sys.shortName }), mismatch ? 'warn' : 'ok');
    }
    this._updateRecordingUi();
    if (!quick) this._toggleShelf(false);
    return true;
  }

  _deleteSlot(slot) {
    const sys = this.state.system;
    if (!sys) return;
    const key = `${sys.id}:${slot}`;
    if (this.stateStore.delete(sys.id, slot)) {
      this._badSlots.delete(key);
      this._slotErrors.delete(key);
      if (this._slotAlert && this._slotAlert.key === key) this._slotAlert = null;
      this._syncSystemUi();
      this._toast(this._t('save.deleted', { slot: slot + 1, system: sys.shortName }), 'info');
    }
  }

  // ------------------------------------------------------------------ save-state files (round 49)

  _renderStateFileAlert() {
    const host = this.els.stateFileAlert;
    if (!host) return;
    const alert = this._stateFileAlert;
    if (!alert) {
      host.hidden = true;
      host.innerHTML = '';
      return;
    }
    const lang = this._lang();
    const dismiss = escapeHtml(t(lang, 'shelf.alertDismiss'));
    host.hidden = false;
    host.innerHTML = `<div class="shelf-alert-head"><strong>${escapeHtml(t(lang, 'stateFile.rejectedTitle'))}</strong><button type="button" class="shelf-alert-close" data-state-file-alert-close aria-label="${dismiss}" title="${dismiss}">\u00d7</button></div>
      <p class="shelf-alert-reason">${escapeHtml(t(lang, 'stateFile.rejectedFile', { name: alert.name, reason: alert.reason }))}</p>
      ${alert.coreMessage ? `<code class="shelf-alert-core">${escapeHtml(alert.coreMessage)}</code>` : ''}`;
  }

  _rejectStateFile(name, reason, coreMessage = '') {
    this._stateFileAlert = { name: name || '—', reason, coreMessage };
    if (this.els.statesPopover && !this.els.statesPopover.hidden) this._renderStateFileAlert();
    this._toast(t(this._lang(), 'stateFile.rejectedToast', { reason }), 'error', 6400);
  }

  /** Round 49: download the running core's save state as a JSON file. */
  _exportStateFile() {
    const core = this.state.core;
    const sys = this.state.system;
    if (!core || !sys) return false;
    if (typeof core.saveState !== 'function') {
      this._toast(this._t('save.unsupported'), 'warn');
      return false;
    }
    let stateObj;
    try {
      stateObj = core.saveState();
    } catch (error) {
      this._toast(this._t('stateFile.saveError', { message: error.message || this._t('save.unknownError') }), 'error');
      return false;
    }
    const snap = typeof core.getDebugSnapshot === 'function' ? core.getDebugSnapshot() : null;
    const createdAt = Date.now();
    const file = buildStateFile({
      systemId: sys.id,
      romName: this.state.romName,
      romHash: snap && snap.romHash ? snap.romHash : '',
      state: stateObj,
      createdAt,
    });
    const name = stateFileDownloadName({ systemId: sys.id, romName: this.state.romName, createdAt });
    try {
      const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
    } catch (error) {
      this._toast(this._t('stateFile.saveError', { message: error.message || String(error) }), 'error');
      return false;
    }
    this._stateFileAlert = null;
    this._renderStateFileAlert();
    this._toast(this._t('stateFile.saved', { name, core: file.coreName, rom: file.romName }), 'ok', 4200);
    return true;
  }

  _pickStateFile() {
    const core = this.state.core;
    const sys = this.state.system;
    if (!core || !sys) return;
    if (typeof core.loadState !== 'function') {
      this._toast(this._t('save.unsupported'), 'warn');
      return;
    }
    if (this.els.stateFileInput) {
      this.els.stateFileInput.value = '';
      this.els.stateFileInput.click();
    }
  }

  /** Round 49: validate a JSON save-state file and load it into the running core. */
  async _loadStateFile(file) {
    const core = this.state.core;
    const sys = this.state.system;
    if (!core || !sys || typeof core.loadState !== 'function') {
      this._toast(this._t('save.unsupported'), 'warn');
      return false;
    }
    const lang = this._lang();
    const name = file && file.name ? file.name : 'state.json';
    let text;
    try {
      text = await file.text();
    } catch {
      this._rejectStateFile(name, t(lang, 'stateFile.error.read'));
      return false;
    }
    // The core or ROM may have changed while the file was read.
    if (this.state.core !== core || this.state.system !== sys) return false;
    const parsed = parseStateFile(text, { systemId: sys.id });
    if (!parsed.ok) {
      this._rejectStateFile(name, stateFileErrorText(parsed, lang));
      return false;
    }
    const entry = parsed.file;
    const snap = typeof core.getDebugSnapshot === 'function' ? core.getDebugSnapshot() : null;
    const romMismatch = !!(entry.romHash && snap && snap.romHash && entry.romHash !== snap.romHash);
    if (this.state.status === 'rewinding') this._stopAllRewind();
    const wasRunning = this.state.status === 'running';
    this._cancelInputSession();
    this.audio.flush();
    this._updateAudioMeter();
    try {
      core.loadState(entry.state);
    } catch (error) {
      const message = error.message || this._t('save.unknownError');
      const info = describeSaveStateError(message, lang);
      this._rejectStateFile(name, info.reason, info.coreMessage);
      this._updateRecordingUi();
      return false;
    }
    this._stateFileAlert = null;
    this._renderStateFileAlert();
    this._applyCoreOptionsLive(core);
    this.state.accumulator = 0;
    this._canvasDirty = true;
    this._renderCanvas();
    const halted = typeof core.isHalted === 'function' && core.isHalted();
    if (halted) {
      const fresh = typeof core.getDebugSnapshot === 'function' ? core.getDebugSnapshot() : null;
      const reason = fresh ? fresh.haltReason : 'halt';
      this._setRunState('halted', reason === 'brk' ? 'brk' : 'halt');
    } else {
      this._setRunState(wasRunning ? 'running' : 'paused');
    }
    this._syncSystemUi();
    this._pollRumble();
    this._refreshDebugger();
    this._updateRecordingUi();
    if (romMismatch) {
      this._toast(this._t('stateFile.loadedOtherRom', { rom: entry.romName, name }), 'warn', 5600);
    } else {
      this._toast(this._t('stateFile.loaded', {
        rom: entry.romName,
        core: entry.coreName,
        version: Number.isInteger(entry.coreVersion) ? entry.coreVersion : '—',
      }), 'ok', 4200);
    }
    return true;
  }

  // ------------------------------------------------------------------ controls dialog

  /** Localized action label; SMS/GG call A/B/Start "1/2/Pause" or "1/2/Start". */
  _buttonLabel(b) {
    const activeId = this.state.system ? this.state.system.id : null;
    const key = this._editPadKey();
    let id = activeId;
    if (key === 'sms') id = activeId === 'gg' ? 'gg' : 'sms';
    else if (key === 'gb') id = activeId === 'gbc' ? 'gbc' : 'gb';
    else if (key === 'nes') id = 'nes';
    return systemActionLabel(id, b, this._lang());
  }

  _renderControls() {
    const padMap = this._editPadMap();
    const rows = BUTTONS.map((b) => {
      const key = this.input ? this.input.keyMap[b.id] : null;
      const pad = padMap && padMap[b.id] !== undefined ? padMap[b.id] : null;
      return `<tr>
        <td class="ctrl-name">${escapeHtml(this._buttonLabel(b))}</td>
        <td><button type="button" class="bind-btn${key ? '' : ' is-unbound'}" data-bind-key="${b.id}" title="${escapeHtml(this._t('controls.bindKeyTitle'))}">${escapeHtml(keyLabel(key))}</button></td>
        <td><button type="button" class="bind-btn${pad == null ? ' is-unbound' : ''}" data-bind-pad="${b.id}" title="${escapeHtml(this._t('controls.bindPadTitle'))}">${escapeHtml(padButtonLabel(pad))}</button></td>
      </tr>`;
    }).join('');
    this.els.controlsRows.innerHTML = rows;
    this._syncOptionControls();
    this._syncPadSystemUi();
  }

  /** Reflect persisted console options in the Controls dialog inputs. */
  _syncOptionControls() {
    const s = this.settings;
    const e = this.els;
    if (!e || !e.optPal) return;
    e.optPal.checked = !!s.pal;
    e.optSms1Quirks.checked = !!s.sms1Quirks;
    e.optGhost.checked = !!s.lcdGhosting;
    const pct = Math.round((Number(s.ghostStrength) || 0) * 100);
    e.optGhostStrength.value = String(pct);
    e.optGhostStrengthValue.textContent = formatNumber(pct / 100, 2, this._lang());
    e.opt3dGlasses.checked = !!s.threeDGlasses;
    e.optLightgun.checked = !!s.lightgunEnabled;
    e.optLightgunX.value = String(s.lightgunX);
    e.optLightgunY.value = String(s.lightgunY);
    if (e.optGbSgb) e.optGbSgb.checked = s.sgb !== false;
    e.optGbColorCorrection.checked = !!s.gbColorCorrection;
    if (e.optRewindSeconds) e.optRewindSeconds.value = String(sanitizeRewindSeconds(s.rewindSeconds));
    if (e.optRewindReplay) e.optRewindReplay.checked = !!s.rewindReplay;
    if (e.optPadDeadzone) {
      e.optPadDeadzone.value = String(s.padDeadzone);
      if (e.optPadDeadzoneValue) e.optPadDeadzoneValue.textContent = formatNumber(s.padDeadzone, 2, this._lang());
    }
    if (e.optPerfOverlay) e.optPerfOverlay.checked = !!s.perfOverlay;
    if (e.optRumble) e.optRumble.checked = s.rumbleEnabled !== false;
  }

  /** Read the Controls dialog option inputs and apply them live. */
  _onOptionControlChange({ liveStrength = false } = {}) {
    const s = this.settings;
    const e = this.els;
    if (!e || !e.optPal) return;
    const clampInt = (el, fallback, max) => {
      const n = Math.round(Number(el && el.value));
      return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : fallback;
    };
    const strengthRaw = Number(e.optGhostStrength.value);
    const ghostStrength = Number.isFinite(strengthRaw)
      ? Math.max(0, Math.min(1, Math.round(strengthRaw) / 100))
      : s.ghostStrength;
    const patch = {
      pal: !!e.optPal.checked,
      sms1Quirks: !!e.optSms1Quirks.checked,
      lcdGhosting: !!e.optGhost.checked,
      ghostStrength,
      threeDGlasses: !!e.opt3dGlasses.checked,
      lightgunEnabled: !!e.optLightgun.checked,
      lightgunX: clampInt(e.optLightgunX, s.lightgunX, 255),
      lightgunY: clampInt(e.optLightgunY, s.lightgunY, 240),
      gbColorCorrection: !!e.optGbColorCorrection.checked,
      sgb: e.optGbSgb ? !!e.optGbSgb.checked : s.sgb,
      rewindSeconds: Math.max(1, clampInt(e.optRewindSeconds, s.rewindSeconds, 30)),
      perfOverlay: e.optPerfOverlay ? !!e.optPerfOverlay.checked : s.perfOverlay,
      rumbleEnabled: e.optRumble ? !!e.optRumble.checked : s.rumbleEnabled,
    };
    if (patch.rewindSeconds !== s.rewindSeconds && this.state.status === 'rewinding') this._stopAllRewind();
    this._setSetting(patch);
    this.haptics?.setEnabled(this.settings.rumbleEnabled);
    if (liveStrength) e.optGhostStrengthValue.textContent = formatNumber(ghostStrength, 2, this._lang());
    this._applyOptionsToCores();
    this._updateStatus();
    this._syncPerfOverlayUi();
    this._refreshDebugger();
  }

  _hideCaptureHint() {
    this.els.captureHint.hidden = true;
  }

  async _startCapture(type, buttonId) {
    if (this.input.capturing) this.input.cancelCapture();
    const btn = this.els.controlsRows.querySelector(`[data-bind-${type}="${buttonId}"]`);
    const button = BUTTONS.find((b) => b.id === buttonId);
    const label = button ? this._buttonLabel(button) : buttonId;
    if (btn) {
      btn.classList.add('is-capturing');
      btn.classList.remove('is-unbound');
      btn.textContent = this._t(type === 'key' ? 'controls.captureKey' : 'controls.capturePad');
    }
    this.els.captureHint.hidden = false;
    if (type === 'key') {
      this.els.captureText.textContent = this._t('controls.captureKeyHint', { label });
    } else {
      const pad = this.input.pollGamepads();
      const target = PAD_SYSTEM_LABELS[this._editPadKey()] || 'Gamepad';
      this.els.captureText.textContent = this._t(pad ? 'controls.capturePadHint' : 'controls.capturePadConnect', { label, target });
    }
    const result = type === 'key' ? await this.input.captureKey(buttonId) : await this.input.capturePad(buttonId);
    this._hideCaptureHint();
    if (!this.els.dialog.open) return;
    this._renderControls();
    if (result !== null) {
      const bound = type === 'key' ? keyLabel(result) : padButtonLabel(result);
      const target = type === 'pad' ? ` · ${PAD_SYSTEM_LABELS[this._editPadKey()] || 'Gamepad'}` : '';
      this._toast(this._t('controls.bound', { label, bound, target }), 'ok', 2000);
    }
  }

  // ------------------------------------------------------------------ rewind

  _initRewind() {
    const bind = (btn, source) => {
      if (!btn) return;
      const press = (event) => {
        if (btn.disabled) return;
        event.preventDefault();
        try {
          btn.setPointerCapture(event.pointerId);
        } catch {
          // pointer capture is best effort
        }
        btn.classList.add('is-down');
        this._startRewind(source);
      };
      const release = () => {
        btn.classList.remove('is-down');
        this._stopRewind(source);
      };
      btn.addEventListener('pointerdown', press);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', release);
      btn.addEventListener('keydown', (event) => {
        if ((event.code === 'Space' || event.code === 'Enter') && !event.repeat) {
          event.preventDefault();
          btn.classList.add('is-down');
          this._startRewind(`${source}-key`);
        }
      });
      btn.addEventListener('keyup', (event) => {
        if (event.code === 'Space' || event.code === 'Enter') {
          btn.classList.remove('is-down');
          this._stopRewind(`${source}-key`);
        }
      });
      btn.addEventListener('blur', () => {
        btn.classList.remove('is-down');
        this._stopRewind(`${source}-key`);
      });
    };
    bind(this.els.rewindBtn, 'transport');
    bind(this.els.touchRewindBtn, 'touch');
    bind(this.els.playRewindBtn, 'play');
    window.addEventListener('blur', () => this._stopAllRewind());
    this._updateRewindUi();
  }

  _startRewind(source) {
    const core = this.state.core;
    if (!core) return false;
    const info = typeof core.getRewindInfo === 'function' ? core.getRewindInfo() : null;
    if (!info || info.enabled === false) {
      this._toast(this._t('rewind.unavailable'), 'warn', 1800);
      return false;
    }
    const summary = rewindSummary(info, core.fps, this._lang());
    if (!summary.canRewind) {
      const now = performance.now();
      if (now - this._rewindWarnedAt > 1200) {
        this._rewindWarnedAt = now;
        this._toast(this._t('rewind.nothing'), 'info', 1600);
      }
      return false;
    }
    if (this._rewindSources.has(source)) return true;
    this._rewindSources.add(source);
    if (this.state.status === 'rewinding') return true;
    this.state.accumulator = 0;
    this._rewindAccumulator = 0;
    this._setRunState('rewinding');
    this._refreshDebugger();
    return true;
  }

  _stopRewind(source) {
    if (!this._rewindSources.has(source)) return;
    this._rewindSources.delete(source);
    if (this._rewindSources.size === 0 && this.state.status === 'rewinding') {
      this._finishRewind();
    }
  }

  /**
   * End of a rewind: stay paused by default. With the "Aufnahme mit abspielen
   * beim Zurückspulen" switch on, resume running from the rewound frame and
   * replay the loaded recording from there when one is available.
   */
  _finishRewind() {
    this._rewindAccumulator = 0;
    this._clearRewindHolds();
    const core = this.state.core;
    if (!core) {
      this._setRunState('paused');
      return;
    }
    if (this.settings.rewindReplay) {
      const rec = this._recording;
      let replayStarted = false;
      const recordingActive = typeof core.isInputRecording === 'function' && core.isInputRecording();
      if (rec && !recordingActive && typeof core.replayInputRecording === 'function') {
        try {
          const snap = typeof core.getDebugSnapshot === 'function' ? core.getDebugSnapshot() : null;
          const frame = snap && Number.isFinite(Number(snap.frames)) ? Number(snap.frames) : 0;
          const info = core.replayInputRecording(rec, { startFrame: frame, verify: true });
          if (info && info.totalFrames > 0) {
            replayStarted = true;
            this._replayResult = null;
            this._replayWasActive = false;
            this._replayNotified = '';
            this._toast(this._t('rewind.recordingReplay', { frame }), 'info', 1800);
          }
        } catch {
          replayStarted = false;
        }
      }
      this.state.accumulator = 0;
      this._setRunState('running');
      this._refreshDebugger();
      this._updateRecordingUi();
      if (!replayStarted) {
        // Resume running from the rewound state when no recording is loaded.
        this._rewindAccumulator = 0;
      }
      return;
    }
    this._setRunState('paused');
    this._refreshDebugger();
    this._updateRecordingUi();
  }

  _clearRewindHolds() {
    this._rewindSources.clear();
    if (!this.els) return;
    for (const btn of [this.els.rewindBtn, this.els.touchRewindBtn, this.els.playRewindBtn]) {
      if (btn) btn.classList.remove('is-down');
    }
  }

  _stopAllRewind() {
    const wasRewinding = this.state.status === 'rewinding';
    this._clearRewindHolds();
    if (!wasRewinding) {
      this._rewindAccumulator = 0;
      if (this.els) this._updateRewindUi();
      return;
    }
    this._rewindAccumulator = 0;
    this._setRunState('paused');
    this._refreshDebugger();
  }

  /** Step the rewind buffer back `frames` captured frames; returns frames moved. */
  _stepRewind(frames = 1) {
    const core = this.state.core;
    if (!core || typeof core.rewindFrames !== 'function') return 0;
    const moved = core.rewindFrames(frames);
    if (moved > 0) {
      this._canvasDirty = true;
      this._updateRewindUi();
      const now = performance.now();
      if (!this.els.dock.hidden && now - this._rewindFrameStamp >= 90) {
        this._rewindFrameStamp = now;
        this._lastDebugRefresh = now;
        this.panel.refresh();
      }
      return moved;
    }
    const info = typeof core.getRewindInfo === 'function' ? core.getRewindInfo() : null;
    if (!info || !info.enabled || !info.canRewind) this._finishRewind();
    return 0;
  }

  /** Round 47: reset debugger tabs, picker system/topic filters and the SMS FM switch. */
  _handleDebuggerSettingsReset() {
    const defaults = defaultSettings();
    this._setSetting({
      smsFm: false,
      pickerFilter: defaults.pickerFilter,
      pickerAccuracy: defaults.pickerAccuracy,
      pickerTopic: defaults.pickerTopic,
      pickerIncludeRound50: defaults.pickerIncludeRound50,
    });
    const core = this.state.core;
    if (core && core.system && core.system.id === 'sms' && typeof core.setFmEnabled === 'function') {
      try {
        core.setFmEnabled(false);
      } catch {
        // keep the setting even if the running core rejects the live toggle
      }
    }
    if (this._romPickerState) {
      this._romPickerState.filter = defaults.pickerFilter;
      this._romPickerState.accuracy = defaults.pickerAccuracy;
      this._romPickerState.topic = defaults.pickerTopic;
      this._romPickerState.includeRound50 = defaults.pickerIncludeRound50;
      this._closeTopicPanel();
      if (this.els.romPickerDialog && this.els.romPickerDialog.open) this._renderRomPicker();
    }
    this._toast(this._t('debugger.resetToast'), 'ok', 2000);
    this._refreshDebugger();
  }

  /** Round 46: FM add-on switch in the SMS System tab; persists in settings and acts live. */
  _handleSmsFmToggle(enabled) {
    const core = this.state.core;
    const on = enabled === true;
    if (!core || !core.system || core.system.id !== 'sms') {
      this._refreshDebugger();
      return;
    }
    this._setSetting({ smsFm: on });
    if (typeof core.setFmEnabled === 'function') {
      try {
        core.setFmEnabled(on);
      } catch {
        // keep the setting even if the running core rejects the live toggle
      }
    }
    this._toast(this._t(on ? 'smsFm.on' : 'smsFm.off'), on ? 'ok' : 'info', 2200);
    this._refreshDebugger();
  }

  /** Round 41: rewind controls in the PSX System tab (apply length, back, single frame, forward). */
  _handleDebugRewind(request) {
    const core = this.state.core;
    if (!core || !request || typeof request !== 'object') return;
    const action = request.action;
    if (action === 'apply') {
      if (typeof core.setRewindOptions !== 'function') return;
      const frames = Number(request.frames);
      if (!Number.isFinite(frames)) return;
      if (this.state.status === 'rewinding') this._stopAllRewind();
      try {
        core.setRewindOptions({ frames });
      } catch {
        return;
      }
      const info = typeof core.getRewindInfo === 'function' ? core.getRewindInfo() : null;
      const shown = info && Number.isFinite(Number(info.capacity))
        ? Math.trunc(Number(info.capacity))
        : Math.max(1, Math.min(1800, Math.floor(frames)));
      const lang = this._lang();
      this._updateRewindUi();
      this._refreshDebugger();
      this._toast(lang === 'de' ? `Rewind-Länge: ${shown} Frames` : `Rewind length: ${shown} frames`, 'info', 1600);
      return;
    }
    if (action !== 'back' && action !== 'step' && action !== 'forward') return;
    if (this.state.status === 'rewinding') this._stopAllRewind();
    let moved = 0;
    try {
      if (action === 'forward') {
        moved = typeof core.forwardFrames === 'function' ? core.forwardFrames(60) : 0;
      } else {
        moved = typeof core.rewindFrames === 'function' ? core.rewindFrames(action === 'back' ? 60 : 1) : 0;
      }
    } catch {
      moved = 0;
    }
    if (moved > 0) {
      if (this.state.status !== 'paused') this._setRunState('paused');
      this._canvasDirty = true;
      this._updateRewindUi();
      this._refreshDebugger();
      return;
    }
    if (action === 'forward' || action === 'back' || action === 'step') {
      this._toast(this._t(action === 'forward' ? 'rewind.nothingForward' : 'rewind.nothing'), 'info', 1600);
    }
  }

  _updateRewindUi() {
    const e = this.els;
    if (!e) return;
    const core = this.state.core;
    const info = core && typeof core.getRewindInfo === 'function' ? core.getRewindInfo() : null;
    const lang = this._lang();
    const summary = rewindSummary(info, core ? core.fps : 60, lang);
    const active = this.state.status === 'rewinding';
    const rewindLabel = t(lang, 'transport.rewind');
    if (e.rewindInfo) {
      e.rewindInfo.hidden = !summary.supported;
      e.rewindInfo.textContent = summary.supported ? t(lang, 'rewind.info', { text: summary.text }) : '';
      e.rewindInfo.title = summary.title;
    }
    if (e.playRewindInfo) {
      e.playRewindInfo.hidden = !summary.supported;
      e.playRewindInfo.textContent = summary.supported ? summary.text : '';
      e.playRewindInfo.title = summary.title;
    }
    if (e.rewindIndicatorSeconds) e.rewindIndicatorSeconds.textContent = summary.text;
    if (e.rewindIndicator) e.rewindIndicator.hidden = !active;
    for (const btn of [e.rewindBtn, e.touchRewindBtn, e.playRewindBtn]) {
      if (!btn) continue;
      btn.disabled = !summary.supported;
      btn.title = summary.supported ? summary.title : t(lang, 'rewind.unavailable');
      btn.setAttribute('aria-pressed', String(active));
      btn.setAttribute('aria-label', t(lang, summary.supported ? 'rewind.holdAria' : 'rewind.unavailableAria', { label: rewindLabel }));
    }
  }

  // ------------------------------------------------------------------ input recording / replay

  _initRecording() {
    const e = this.els;
    if (!e.recordingBtn || !e.recordingDialog) return;
    const open = () => {
      this._recordingError = '';
      this._updateRecordingUi();
      if (!e.recordingDialog.open) e.recordingDialog.showModal();
      this._updateRecordingUi();
    };
    const close = () => {
      if (e.recordingDialog.open) e.recordingDialog.close();
    };
    e.recordingBtn.addEventListener('click', open);
    if (e.recordingClose) e.recordingClose.addEventListener('click', close);
    if (e.recordingDone) e.recordingDone.addEventListener('click', close);
    e.recordingDialog.addEventListener('click', (event) => {
      if (event.target === e.recordingDialog) close();
    });
    e.recordingDialog.addEventListener('close', () => this._updateRecordingUi());
    if (e.recordingToggleBtn) e.recordingToggleBtn.addEventListener('click', () => this._toggleRecording());
    if (e.recordingDownloadBtn) e.recordingDownloadBtn.addEventListener('click', () => this._downloadRecording());
    if (e.recordingLoadBtn && e.recordingFileInput) {
      e.recordingLoadBtn.addEventListener('click', () => e.recordingFileInput.click());
      e.recordingFileInput.addEventListener('change', () => {
        const file = e.recordingFileInput.files && e.recordingFileInput.files[0];
        e.recordingFileInput.value = '';
        if (file) this._handleRecordingFile(file);
      });
    }
    if (e.recordingPlayBtn) e.recordingPlayBtn.addEventListener('click', () => this._playRecording());
    if (e.recordingStopPlayBtn) e.recordingStopPlayBtn.addEventListener('click', () => this._stopRecordingPlayback());
    if (e.optRewindReplay) {
      e.optRewindReplay.addEventListener('change', () => {
        this._setSetting({ rewindReplay: !!e.optRewindReplay.checked });
        this._updateRecordingUi();
      });
    }
    this._updateRecordingUi();
  }

  _showRecordingError(message) {
    this._recordingError = String(message ?? '');
    this._updateRecordingUi();
  }

  _toggleRecording() {
    const core = this.state.core;
    if (!core || typeof core.startInputRecording !== 'function') {
      this._showRecordingError(this._t('recording.error.nesOnly'));
      return;
    }
    const active = typeof core.isInputRecording === 'function' && core.isInputRecording();
    if (active) {
      let rec = null;
      try {
        rec = core.stopInputRecording();
      } catch (error) {
        this._showRecordingError(error.message || String(error));
        return;
      }
      if (rec && rec.frames && rec.frames.length) {
        this._recording = rec;
        this._recordingSource = 'live';
        this._recordingFile = '';
        this._replayResult = null;
        this._replayWasActive = false;
        this._replayNotified = '';
        this._recordingError = '';
        const summary = recordingSummary(rec, core.fps, this._lang());
        this._toast(this._t('recording.toastStopped', { summary: summary.text }), 'ok', 2400);
      } else {
        this._recordingError = this._t('recording.error.emptyNoFrames');
      }
      this._updateRecordingUi();
      return;
    }
    if (this.state.status === 'halted') {
      this._showRecordingError(this._t('recording.error.cpuHalted'));
      return;
    }
    if (this.state.status === 'rewinding') this._stopAllRewind();
    if (typeof core.getInputReplayInfo === 'function') {
      const replayInfo = core.getInputReplayInfo();
      if (replayInfo && replayInfo.active && typeof core.stopInputReplay === 'function') {
        core.stopInputReplay();
      }
    }
    try {
      core.startInputRecording();
    } catch (error) {
      this._showRecordingError(error.message || String(error));
      this._toast(this._t('recording.toastStartError', { message: error.message }), 'error', 4800);
      return;
    }
    this._recording = null;
    this._recordingSource = 'live';
    this._recordingFile = '';
    this._recordingError = '';
    this._replayResult = null;
    this._replayWasActive = false;
    this._replayNotified = '';
    if (this.state.status !== 'running') {
      this.state.accumulator = 0;
      this._setRunState('running');
    }
    this._toast(this._t('recording.toastStarted'), 'info', 1800);
    this._updateRecordingUi();
  }

  _downloadRecording() {
    const rec = this._recording;
    if (!rec) {
      this._showRecordingError(this._t('recording.error.noRecordingDownload'));
      return;
    }
    try {
      const core = this.state.core;
      const data = core && typeof core.serializeRecording === 'function'
        ? core.serializeRecording(rec)
        : (typeof rec.toJSON === 'function' ? rec.toJSON() : rec);
      const json = JSON.stringify(data, null, 2);
      const base = (this.state.romName || 'nes').replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9._-]+/g, '-');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const name = `polycore-aufnahme-${base}-${stamp}.json`;
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      this._toast(this._t('recording.toastDownloaded', { name }), 'ok', 2400);
    } catch (error) {
      this._showRecordingError(this._t('recording.error.saveFailed', { message: error.message }));
    }
  }

  async _handleRecordingFile(file) {
    const core = this.state.core;
    if (!core || typeof core.parseInputRecording !== 'function') {
      this._showRecordingError(this._t('recording.error.loadNesOnly'));
      return;
    }
    if (file.size === 0) {
      this._showRecordingError(this._t('recording.error.fileEmpty'));
      return;
    }
    if (file.size > 16 * 1024 * 1024) {
      this._showRecordingError(this._t('recording.error.fileTooLarge'));
      return;
    }
    try {
      const text = await file.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error(this._t('recording.error.invalidJson'));
      }
      const rec = core.parseInputRecording(data);
      if (this.state.status === 'rewinding') this._stopAllRewind();
      if (typeof core.stopInputReplay === 'function') core.stopInputReplay();
      this._recording = rec;
      this._recordingSource = 'file';
      this._recordingFile = file.name;
      this._recordingError = '';
      this._replayResult = null;
      this._replayWasActive = false;
      this._replayNotified = '';
      const summary = recordingSummary(rec, core.fps, this._lang());
      this._toast(this._t('recording.toastLoaded', { file: file.name, summary: summary.text }), 'ok', 2800);
    } catch (error) {
      const message = error.message || String(error);
      this._showRecordingError(this._t('recording.toastLoadError', { message }));
      this._toast(this._t('recording.toastLoadError', { message }), 'error', 5600);
    }
    this._updateRecordingUi();
  }

  _playRecording() {
    const core = this.state.core;
    const rec = this._recording;
    if (!core || typeof core.replayInputRecording !== 'function') {
      this._showRecordingError(this._t('recording.error.nesOnly'));
      return;
    }
    if (typeof core.isInputRecording === 'function' && core.isInputRecording()) {
      this._showRecordingError(this._t('recording.error.stopFirst'));
      return;
    }
    if (!rec) {
      this._showRecordingError(this._t('recording.error.noRecording'));
      return;
    }
    const summary = recordingSummary(rec, core.fps, this._lang());
    if (!summary.frames) {
      this._showRecordingError(this._t('recording.error.noFrames'));
      return;
    }
    try {
      if (this.state.status === 'rewinding') this._stopAllRewind();
      if (typeof core.stopInputReplay === 'function') core.stopInputReplay();
      this.audio.flush();
      this._updateAudioMeter();
      if (typeof core.resetCold === 'function') core.resetCold();
      else core.reset();
      this._applyCoreOptionsLive(core);
      if (this.link) this.link.resetPartner();
      this.state.accumulator = 0;
      this.state.fps = 0;
      this.state.frameMs = 0;
      this.state.coreFps = 0;
      this.state.lastFrameMs = 0;
      this._fpsCount = 0;
      this._fpsWindowStart = performance.now();
      this._coreFrameBaseline = null;
      this._coreFrameLatest = null;
      this._frameWorkSum = 0;
      this._frameWorkCount = 0;
      core.replayInputRecording(rec, { startFrame: summary.startFrame, verify: true });
      this._recordingError = '';
      this._replayResult = null;
      this._replayWasActive = false;
      this._replayNotified = '';
      this.panel.resetView({ keepBreakpoints: false });
      if (typeof core.setBreakpoints === 'function') core.setBreakpoints([]);
      this._canvasDirty = true;
      this._renderCanvas();
      this._setRunState('running');
      this._refreshDebugger();
      this._toast(this._t('recording.toastPlayStarted', { start: summary.startFrame }), 'info', 2000);
    } catch (error) {
      const message = error.message || String(error);
      this._showRecordingError(message);
      this._toast(this._t('recording.toastPlayError', { message }), 'error', 5200);
    }
    this._updateRecordingUi();
  }

  _stopRecordingPlayback() {
    const core = this.state.core;
    if (!core || typeof core.stopInputReplay !== 'function') return;
    let info = null;
    try {
      info = core.stopInputReplay();
    } catch {
      info = null;
    }
    if (info && (info.totalFrames > 0 || info.replayedFrames > 0)) this._replayResult = info;
    this._replayWasActive = false;
    this.state.accumulator = 0;
    if (this.state.status === 'running') this._setRunState('paused');
    this._refreshDebugger();
    this._toast(this._t('recording.toastPlayStopped'), 'info', 1800);
    this._updateRecordingUi();
  }

  /** Stop an active recording/replay before reset, ROM change or state load. */
  _cancelInputSession() {
    const core = this.state.core;
    if (!core) return;
    try {
      if (typeof core.isInputRecording === 'function' && core.isInputRecording() && typeof core.stopInputRecording === 'function') {
        const rec = core.stopInputRecording();
        if (rec && rec.frames && rec.frames.length) {
          this._recording = rec;
          this._recordingSource = 'live';
          this._recordingFile = '';
        }
      }
    } catch {
      // ignore a failing stop during teardown
    }
    try {
      if (typeof core.stopInputReplay === 'function') core.stopInputReplay();
    } catch {
      // ignore replay stop errors during teardown
    }
    this._replayResult = null;
    this._replayWasActive = false;
    this._replayNotified = '';
  }

  _updateRecordingUi() {
    const e = this.els;
    if (!e) return;
    const core = this.state.core;
    const fps = core && Number.isFinite(Number(core.fps)) ? Number(core.fps) : 60;
    const supports = !!(core && typeof core.startInputRecording === 'function');
    const active = !!(supports && typeof core.isInputRecording === 'function' && core.isInputRecording());
    const lang = this._lang();
    const liveRec = active && typeof core.getInputRecording === 'function' ? core.getInputRecording() : null;
    const liveSummary = active && liveRec ? recordingSummary(liveRec, fps, lang) : null;
    const readySummary = this._recording ? recordingSummary(this._recording, fps, lang) : null;
    const recReady = !!(readySummary && readySummary.frames > 0);
    const recInfo = core && typeof core.getInputReplayInfo === 'function' ? core.getInputReplayInfo() : null;
    const replayInfo = this._replayResult && (!recInfo || (!recInfo.active && !recInfo.completed)) ? this._replayResult : recInfo;
    const replay = replaySummary(replayInfo, lang);
    const replayActive = !!(replayInfo && replayInfo.active);

    // Completion toast even when the dialog is closed.
    if (replayActive) this._replayWasActive = true;
    if (replayInfo && replayInfo.completed && !replayInfo.active && this._replayWasActive) {
      const first = replayInfo.firstMismatch ? replayInfo.firstMismatch.frame : '';
      const key = `${replayInfo.replayStartFrame}:${replayInfo.totalFrames}:${replayInfo.mismatchCount}:${first}`;
      if (key !== this._replayNotified) {
        this._replayNotified = key;
        this._replayWasActive = false;
        if (replay.ok) {
          this._toast(t(lang, 'recording.toastMatch', { frames: replayInfo.totalFrames }), 'ok', 4200);
        } else {
          this._toast(t(lang, 'recording.toastMismatch', {
            frame: replay.firstFrame ?? '?',
            count: replayInfo.mismatchCount,
            total: replayInfo.totalFrames,
          }), 'warn', 4600);
        }
      }
    }

    if (e.recordingToggleBtn) {
      e.recordingToggleBtn.disabled = !supports || (!active && this.state.status === 'halted');
      e.recordingToggleBtn.setAttribute('aria-pressed', String(active));
      e.recordingToggleBtn.classList.toggle('is-active', active);
    }
    if (e.recordingToggleLabel) e.recordingToggleLabel.textContent = t(lang, active ? 'recording.stop' : 'recording.start');
    if (e.recordingDownloadBtn) e.recordingDownloadBtn.disabled = !supports || active || !recReady;
    if (e.recordingLoadBtn) e.recordingLoadBtn.disabled = !supports || active;
    if (e.recordingPlayBtn) e.recordingPlayBtn.disabled = !supports || active || !recReady || replayActive;
    if (e.recordingStopPlayBtn) e.recordingStopPlayBtn.disabled = !replayActive;
    if (e.optRewindReplay) e.optRewindReplay.checked = !!this.settings.rewindReplay;

    let statusText = t(lang, 'recording.idle');
    let metaText = t(lang, 'recording.idleMeta');
    let statusState = 'idle';
    if (!supports) {
      statusText = t(lang, 'recording.unsupported');
      metaText = t(lang, 'recording.unsupportedMeta');
      statusState = 'unsupported';
    } else if (active && liveSummary) {
      statusText = t(lang, 'recording.running', { summary: liveSummary.text });
      metaText = t(lang, 'recording.runningMeta', { start: liveSummary.startFrame });
      statusState = 'recording';
    } else if (recReady) {
      statusText = t(lang, 'recording.ready', { summary: readySummary.text });
      metaText = this._recordingSource === 'file' && this._recordingFile
        ? t(lang, 'recording.readyFromFile', { file: this._recordingFile, start: readySummary.startFrame, end: readySummary.endFrame })
        : t(lang, 'recording.readyFromLive', { start: readySummary.startFrame, end: readySummary.endFrame });
      statusState = 'ready';
    } else if (this._recording) {
      statusText = t(lang, 'recording.emptyFrames');
      metaText = t(lang, 'recording.emptyFramesMeta');
      statusState = 'ready';
    }
    if (e.recordingStatus) {
      e.recordingStatus.textContent = statusText;
      e.recordingStatus.dataset.state = statusState;
    }
    if (e.recordingMeta) e.recordingMeta.textContent = metaText;

    if (e.recordingResult) {
      const showResult = replay.state !== 'idle' && !!replay.text;
      e.recordingResult.hidden = !showResult;
      e.recordingResult.textContent = showResult ? replay.text : '';
      if (showResult) e.recordingResult.dataset.state = replay.state;
      else delete e.recordingResult.dataset.state;
    }
    if (e.recordingResultDetail) {
      const showDetail = replay.state !== 'idle' && !!replay.detail;
      e.recordingResultDetail.hidden = !showDetail;
      e.recordingResultDetail.textContent = showDetail ? replay.detail : '';
    }
    if (e.recordingError) {
      e.recordingError.hidden = !this._recordingError;
      e.recordingError.textContent = this._recordingError || '';
    }

    if (e.recordingBtn) {
      const btnState = active ? 'recording' : replay.state !== 'idle' ? replay.state : recReady ? 'ready' : 'idle';
      e.recordingBtn.dataset.state = btnState;
      e.recordingBtn.setAttribute('aria-expanded', String(!!(e.recordingDialog && e.recordingDialog.open)));
      e.recordingBtn.title = active && liveSummary
        ? t(lang, 'recording.btnRunning', { summary: liveSummary.text })
        : replay.state !== 'idle' && replay.text
          ? t(lang, 'recording.btnReplay', { text: replay.text })
          : t(lang, 'recording.btnTitle');
    }
    if (e.recordingBadge) {
      e.recordingBadge.hidden = !active;
      e.recordingBadge.textContent = active ? 'REC' : '';
    }
    if (e.recordingInfo) {
      let infoText = '';
      let infoState = '';
      let infoTitle = '';
      if (active && liveSummary) {
        infoText = t(lang, 'recording.statusBarRunning', { summary: liveSummary.text });
        infoState = 'recording';
        infoTitle = t(lang, 'recording.statusBarRunningTitle', { start: liveSummary.startFrame });
      } else if (replay.state !== 'idle' && replay.short) {
        infoText = replay.short;
        infoState = replay.state;
        infoTitle = replay.detail ? `${replay.text} · ${replay.detail}` : replay.text;
      } else if (recReady) {
        infoText = t(lang, 'recording.statusBarRunning', { summary: readySummary.text });
        infoState = 'ready';
        infoTitle = t(lang, 'recording.statusBarReadyTitle', { start: readySummary.startFrame, end: readySummary.endFrame });
      }
      e.recordingInfo.hidden = !infoText;
      e.recordingInfo.textContent = infoText;
      e.recordingInfo.title = infoTitle || infoText;
      if (infoState) e.recordingInfo.dataset.state = infoState;
      else delete e.recordingInfo.dataset.state;
    }
  }

  // ------------------------------------------------------------------ touch controls / fullscreen / gamepad

  _initTouchControls() {
    const host = this.els.touchControls;
    if (!host) return;
    this._touchPointers = new Map();
    this._touchCounts = new Map();
    const press = (event) => {
      const btn = event.target.closest && event.target.closest('[data-touch]');
      if (!btn) return;
      event.preventDefault();
      try {
        btn.setPointerCapture(event.pointerId);
      } catch {
        // pointer capture is best effort
      }
      const id = btn.dataset.touch;
      const previous = this._touchPointers.get(event.pointerId);
      if (previous === id) return;
      if (previous) this._releaseTouchPointer(event.pointerId);
      this._touchPointers.set(event.pointerId, id);
      this._touchCounts.set(id, (this._touchCounts.get(id) || 0) + 1);
      btn.classList.add('is-down');
      this._syncTouchMask();
    };
    const release = (event) => this._releaseTouchPointer(event.pointerId);
    host.addEventListener('pointerdown', press);
    host.addEventListener('pointerup', release);
    host.addEventListener('pointercancel', release);
    host.addEventListener('lostpointercapture', release);
    host.addEventListener('contextmenu', (event) => event.preventDefault());
    window.addEventListener('blur', () => this._releaseAllTouch());
  }

  _releaseTouchPointer(pointerId) {
    const id = this._touchPointers.get(pointerId);
    if (!id) return;
    this._touchPointers.delete(pointerId);
    const count = Math.max(0, (this._touchCounts.get(id) || 1) - 1);
    if (count === 0) {
      this._touchCounts.delete(id);
      if (this.els.touchControls) {
        for (const btn of this.els.touchControls.querySelectorAll('[data-touch]')) {
          if (btn.dataset.touch === id) btn.classList.remove('is-down');
        }
      }
    } else {
      this._touchCounts.set(id, count);
    }
    this._syncTouchMask();
  }

  _releaseAllTouch() {
    if (this._touchPointers) this._touchPointers.clear();
    if (this._touchCounts) this._touchCounts.clear();
    if (this.els && this.els.touchControls) {
      for (const btn of this.els.touchControls.querySelectorAll('.is-down')) btn.classList.remove('is-down');
    }
    if (this.input) this.input.setTouchMask(0);
  }

  _syncTouchMask() {
    let mask = 0;
    for (const [id, count] of this._touchCounts) {
      if (count > 0 && TOUCH_BITS[id]) mask |= TOUCH_BITS[id];
    }
    this.input.setTouchMask(mask);
  }

  _initFullscreen() {
    if (this.els.fullscreenBtn) this.els.fullscreenBtn.addEventListener('click', () => this._togglePlayView());
    if (this.els.exitFullscreenBtn) this.els.exitFullscreenBtn.addEventListener('click', () => this._exitPlayView());
    if (this.els.playPauseBtn) this.els.playPauseBtn.addEventListener('click', () => this._togglePause());
    if (this.els.playResetBtn) this.els.playResetBtn.addEventListener('click', () => this._resetConsole());
    document.addEventListener('fullscreenchange', () => this._syncPlayView());
    window.addEventListener('orientationchange', () => setTimeout(() => this._layoutCanvas(), 160));
  }

  _playViewActive() {
    return !!(document.fullscreenElement || document.body.classList.contains('is-mobile-play'));
  }

  async _togglePlayView() {
    if (this._playViewActive()) {
      await this._exitPlayView();
      return;
    }
    const root = document.getElementById('app');
    let entered = false;
    if (root && typeof root.requestFullscreen === 'function') {
      try {
        await root.requestFullscreen({ navigationUI: 'hide' });
        entered = true;
      } catch {
        entered = false;
      }
    }
    if (!entered) {
      // CSS full-window fallback (e.g. iPhone Safari without element fullscreen).
      document.body.classList.add('is-mobile-play');
    }
    this._syncPlayView();
    try {
      const orientation = typeof screen !== 'undefined' ? /** @type {any} */ (screen.orientation) : null;
      if (orientation && typeof orientation.lock === 'function') {
        const pending = orientation.lock('landscape');
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      }
    } catch {
      // orientation lock is best effort
    }
  }

  async _exitPlayView() {
    document.body.classList.remove('is-mobile-play');
    if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      try {
        await document.exitFullscreen();
      } catch {
        // ignore
      }
    }
    this._syncPlayView();
  }

  _syncPlayView() {
    const active = this._playViewActive();
    document.body.classList.toggle('is-play-view', active);
    if (this.els.fullscreenBtn) {
      const lang = this._lang();
      this.els.fullscreenBtn.setAttribute('aria-pressed', String(active));
      this.els.fullscreenBtn.title = t(lang, active ? 'play.fullscreenTitleActive' : 'play.fullscreenTitleInactive');
      this.els.fullscreenBtn.setAttribute('aria-label', t(lang, active ? 'play.fullscreenAriaActive' : 'play.fullscreenAriaInactive'));
    }
    if (!active) {
      try {
        const orientation = typeof screen !== 'undefined' ? /** @type {any} */ (screen.orientation) : null;
        if (orientation && typeof orientation.unlock === 'function') orientation.unlock();
      } catch {
        // ignore
      }
    }
    requestAnimationFrame(() => this._layoutCanvas());
  }

  _initGamepadStatus() {
    window.addEventListener('gamepadconnected', () => this._updateGamepadState({ announce: true }));
    window.addEventListener('gamepaddisconnected', () => this._updateGamepadState({ announce: true }));
    this._updateGamepadState({ announce: false });
  }

  /** Poll connected controllers, toast on connect/disconnect and refresh the German UI. */
  _updateGamepadState({ announce = false } = {}) {
    if (!this.input) return;
    const pads = typeof this.input.listGamepads === 'function' ? this.input.listGamepads() : [];
    const next = new Map();
    for (const pad of pads) next.set(pad.index, pad.id || 'Controller');
    if (announce && this._padNames) {
      for (const [index, id] of next) {
        if (!this._padNames.has(index) || this._padNames.get(index) !== id) {
          this._toast(this._t('gamepad.toastConnected', { id }), 'ok', 2400);
        }
      }
      for (const [index, id] of this._padNames) {
        if (!next.has(index)) this._toast(this._t('gamepad.toastDisconnected', { id }), 'info', 2000);
      }
    }
    this._padNames = next;
    this._updateGamepadUi(pads);
  }

  _updateGamepadUi(pads = null) {
    const e = this.els;
    if (!e || !this.input) return;
    const list = pads || (typeof this.input.listGamepads === 'function' ? this.input.listGamepads() : []);
    const lang = this._lang();
    const status = gamepadStatus(list, lang);
    if (e.gamepadStatus) {
      e.gamepadStatus.textContent = status.text;
      e.gamepadStatus.dataset.connected = status.connected ? 'true' : 'false';
      e.gamepadStatus.dataset.count = String(status.count);
    }
    if (e.gamepadList) {
      const lines = gamepadListLines(list, lang);
      e.gamepadList.hidden = lines.length === 0;
      e.gamepadList.textContent = lines.join(' · ');
      e.gamepadList.title = lines.join('\n');
    }
    if (e.gamepadMonitor) {
      const monitor = gamepadMonitor(list[0] || null, this.input.padMap, { deadzone: this.input.deadzone, lang });
      e.gamepadMonitor.hidden = !monitor.connected;
      e.gamepadMonitor.textContent = monitor.text;
      e.gamepadMonitor.dataset.active = monitor.active ? 'true' : 'false';
    }
    if (e.statusGamepad) {
      e.statusGamepad.hidden = !status.connected;
      e.statusGamepad.textContent = status.connected ? t(lang, 'gamepad.statusBar', { name: status.name }) : '';
      e.statusGamepad.title = status.connected
        ? t(lang, status.count === 1 ? 'gamepad.statusTitleOne' : 'gamepad.statusTitleMany', {
          count: status.count,
          names: list.map((p) => p.id).join(', '),
        })
        : '';
    }
  }

  // ------------------------------------------------------------------ performance overlay

  _initPerfOverlay() {
    const e = this.els;
    if (e.optPerfOverlay) {
      e.optPerfOverlay.checked = !!this.settings.perfOverlay;
      e.optPerfOverlay.addEventListener('change', () => this._onOptionControlChange());
    }
    if (e.playPerfBtn) {
      e.playPerfBtn.addEventListener('click', () => this._setPerfOverlay(!this.settings.perfOverlay));
    }
    this._syncPerfOverlayUi();
  }

  _setPerfOverlay(enabled) {
    this._setSetting({ perfOverlay: !!enabled });
    if (this.els.optPerfOverlay) this.els.optPerfOverlay.checked = !!this.settings.perfOverlay;
    this._syncPerfOverlayUi();
    this._toast(this._t(this.settings.perfOverlay ? 'perf.toastShown' : 'perf.toastHidden'), 'info', 1600);
  }

  _syncPerfOverlayUi() {
    const e = this.els;
    const on = !!this.settings.perfOverlay;
    if (e && e.perfOverlay) e.perfOverlay.hidden = !on;
    if (e && e.playPerfBtn) {
      const lang = this._lang();
      e.playPerfBtn.setAttribute('aria-pressed', String(on));
      e.playPerfBtn.title = t(lang, on ? 'perf.playTitleOn' : 'perf.playTitleOff');
      e.playPerfBtn.setAttribute('aria-label', t(lang, on ? 'perf.playAriaOn' : 'perf.playAriaOff'));
    }
    this._updatePerfUi();
  }

  _updatePerfUi() {
    const e = this.els;
    if (!e || !e.perfOverlay) return;
    const on = !!this.settings.perfOverlay;
    e.perfOverlay.hidden = !on;
    if (e.playPerfBtn) e.playPerfBtn.setAttribute('aria-pressed', String(on));
    if (!on) return;
    const core = this.state.core;
    const running = this.state.status === 'running';
    let info = null;
    let bytes = null;
    if (core) {
      try {
        if (typeof core.getRewindInfo === 'function') info = core.getRewindInfo();
      } catch {
        info = null;
      }
      try {
        if (typeof core.getRewindMemoryBytes === 'function') bytes = core.getRewindMemoryBytes();
      } catch {
        bytes = null;
      }
    }
    const target = core && Number.isFinite(Number(core.fps)) ? Number(core.fps) : 60;
    const lang = normalizeLanguage(this.settings.language);
    const fps = running ? (this.state.fps > 0 ? this.state.fps : target) : 0;
    const frameMs = running ? this.state.frameMs : null;
    const p95Ms = running ? this.state.frameP95Ms : null;
    const coreFps = running && this.state.coreFps > 0 ? this.state.coreFps : null;
    const lastFrameMs = running && Number.isFinite(this.state.lastFrameMs) ? this.state.lastFrameMs : null;
    const summary = perfSummary({
      fps, frameMs, p95Ms, coreFps, lastFrameMs, targetFps: target, running,
      rewindInfo: info, rewindBytes: bytes, lang,
    });
    if (e.perfFps) {
      e.perfFps.textContent = summary.fpsText;
      e.perfFps.title = summary.fpsTitle;
    }
    if (e.perfFrameTime) {
      e.perfFrameTime.textContent = summary.frameMsText;
      e.perfFrameTime.title = summary.frameMsTitle;
    }
    if (e.perfP95) {
      e.perfP95.textContent = summary.p95Text;
      e.perfP95.title = summary.p95Title;
    }
    if (e.perfCoreFps) {
      e.perfCoreFps.textContent = summary.coreFpsText;
      e.perfCoreFps.title = summary.coreFpsTitle;
    }
    if (e.perfLastFrame) {
      e.perfLastFrame.textContent = summary.lastFrameText;
      e.perfLastFrame.title = summary.lastFrameTitle;
    }
    if (e.perfRewind) {
      e.perfRewind.textContent = summary.rewindText;
      e.perfRewind.title = summary.rewindTitle;
    }
    if (e.perfBudgetHint) {
      e.perfBudgetHint.hidden = !summary.overBudget;
      e.perfBudgetHint.textContent = summary.budgetHint;
      e.perfBudgetHint.title = summary.overBudget
        ? t(lang, 'perf.overBudgetTitle', { budget: summary.budgetText })
        : '';
    }
    e.perfOverlay.dataset.level = summary.level;
    e.perfOverlay.dataset.overBudget = String(!!summary.overBudget);
  }

  // ------------------------------------------------------------------ main loop

  _startLoop() {
    let last = performance.now();
    this._fpsWindowStart = last;

    const tick = (now) => {
      requestAnimationFrame(tick);
      const dt = Math.min(Math.max(0, now - last), 250);
      last = now;
      const core = this.state.core;

      if (core) {
        if (this.state.status === 'running') {
          this.state.accumulator += dt;
          const frameMs = 1000 / (core.fps || 60);
          let steps = 0;
          while (this.state.accumulator >= frameMs && steps < 4) {
            this.state.accumulator -= frameMs;
            steps += 1;
            const frameStart = performance.now();
            const result = this._runFrameWithLink(this._frameInputMask());
            const workMs = performance.now() - frameStart;
            this._frameWorkSum += workMs;
            this._frameWorkCount += 1;
            this.state.lastFrameMs = workMs;
            const coreFrames = result && Number.isFinite(result.frames) ? result.frames : null;
            if (coreFrames !== null) {
              if (this._coreFrameBaseline === null) this._coreFrameBaseline = coreFrames;
              this._coreFrameLatest = coreFrames;
            }
            this._frameTimes.push(workMs);
            if (this._frameTimes.length > FRAME_TIME_WINDOW) this._frameTimes.shift();
            this._fpsCount += 1;
            this._pumpAudio();
            if (result.stopped === 'breakpoint') {
              this._onBreakpoint(result.breakpoint);
              break;
            }
            if (result.stopped === 'halt' || (result.stopped === 'brk' && this._coreHalted(core))) {
              this._onHalt(result.stopped);
              break;
            }
            if (result.stopped === 'brk') {
              // BRK is an ordinary NES interrupt: report it, keep running.
              this._onBrk(result.brk);
            }
          }
          if (steps > 0) {
            this._canvasDirty = true;
            if (steps >= 4 && this.state.accumulator > frameMs) this.state.accumulator = 0;
          }
        } else if (this.state.status === 'rewinding') {
          this.state.accumulator = 0;
          this._rewindAccumulator += dt;
          const stepMs = 1000 / 60;
          let steps = 0;
          while (this._rewindAccumulator >= stepMs && steps < 6) {
            this._rewindAccumulator -= stepMs;
            steps += 1;
            const moved = this._stepRewind(1);
            if (!moved) break;
          }
          if (this._rewindAccumulator > stepMs * 4) this._rewindAccumulator = 0;
          if (steps > 0) this._canvasDirty = true;
        } else {
          this.state.accumulator = 0;
        }

        if (this._canvasDirty) this._renderCanvas();
        if (this._linkDirty) this._drawPartnerScreen();

        if (!this.els.dock.hidden && (this.state.status === 'running' || this.state.status === 'rewinding') && now - this._lastDebugRefresh >= 120) {
          this._lastDebugRefresh = now;
          this.panel.refresh();
        }
      }

      if (now - this._lastRewindUi >= 250) {
        this._lastRewindUi = now;
        if (this.state.status === 'running' || this.state.status === 'paused') this._updateRewindUi();
      }

      if (now - this._lastRecordingUi >= 250) {
        this._lastRecordingUi = now;
        if (core) this._updateRecordingUi();
      }

      this._pollRumble();

      const padPollMs = this.els.dialog && this.els.dialog.open ? 120 : 250;
      if (now - this._lastGamepadPoll >= padPollMs) {
        this._lastGamepadPoll = now;
        this._updateGamepadState({ announce: true });
      }

      if (now - this._lastPerfUi >= 250) {
        this._lastPerfUi = now;
        if (this.settings.perfOverlay) this._updatePerfUi();
      }

      if (now - this._lastLiveUi >= 250) {
        this._lastLiveUi = now;
        this._updateLiveStatus();
      }

      if (now - this._fpsWindowStart >= 500) {
        const elapsed = now - this._fpsWindowStart;
        const measured = (this._fpsCount * 1000) / elapsed;
        this.state.fps = measured;
        // Round 49: core FPS from the core's own frame counter (runFrame result.frames).
        if (this.state.status === 'running' && this._coreFrameLatest !== null && this._coreFrameBaseline !== null) {
          const delta = Math.max(0, this._coreFrameLatest - this._coreFrameBaseline);
          this.state.coreFps = (delta * 1000) / elapsed;
          this._coreFrameBaseline = this._coreFrameLatest;
        } else {
          this.state.coreFps = 0;
          this._coreFrameBaseline = null;
          this._coreFrameLatest = null;
          if (this.state.status !== 'running') this.state.lastFrameMs = 0;
        }
        if (this._frameWorkCount > 0) {
          this.state.frameMs = this._frameWorkSum / this._frameWorkCount;
        } else if (this.state.status === 'running') {
          this.state.frameMs = 0;
        }
        this.state.frameP95Ms = this._frameTimes.length ? percentile(this._frameTimes, 0.95) : null;
        this._frameWorkSum = 0;
        this._frameWorkCount = 0;
        this._fpsCount = 0;
        this._fpsWindowStart = now;
        this._updateStatus();
        this._updatePerfUi();
        if (this.els.linkPanel && !this.els.linkPanel.hidden) this._syncLinkSpeedHint();
      }
    };

    requestAnimationFrame((now) => {
      last = now;
      this._fpsWindowStart = now;
      requestAnimationFrame(tick);
    });
  }
}

const app = new App();
/** @type {any} */ (window).__polycore = app; // handy for debugging and headless checks
app.init();
