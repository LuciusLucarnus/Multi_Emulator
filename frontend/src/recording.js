// @ts-check
// Pure helpers for the NES input recording UI: length/result texts in German
// (default) or English, replay summaries from the core's getInputReplayInfo()
// and clear save-state rejection messages that keep the core's original
// wording. No DOM access, so node:test covers it.

import { formatNumber, normalizeLanguage, t } from './i18n.js';

export function formatDeNumber(value, digits = 2) {
  return formatNumber(value, digits, 'de');
}

/** Length summary for a live or finished InputRecording (or plain JSON object). */
export function recordingSummary(recording, fps = 60, lang = 'de') {
  const l = normalizeLanguage(lang);
  const rate = Number.isFinite(Number(fps)) && Number(fps) > 0 ? Number(fps) : 60;
  if (!recording || typeof recording !== 'object') {
    return {
      supported: false,
      frames: 0,
      startFrame: 0,
      lastFrame: null,
      endFrame: null,
      seconds: 0,
      text: t(l, 'recording.summary.none'),
    };
  }
  const list = Array.isArray(recording.frames) ? recording.frames : [];
  const frames = list.length || (Number.isFinite(Number(recording.frameCount)) ? Math.max(0, Math.floor(Number(recording.frameCount))) : 0);
  const declaredStart = Number.isFinite(Number(recording.startFrame)) ? Math.max(0, Math.floor(Number(recording.startFrame))) : null;
  const firstEntry = list.length ? Number(list[0].frame) : NaN;
  const lastEntry = list.length ? Number(list[list.length - 1].frame) : NaN;
  const startFrame = declaredStart ?? (Number.isFinite(firstEntry) ? firstEntry : 0);
  const lastFrame = Number.isFinite(lastEntry) ? lastEntry : startFrame + Math.max(0, frames - 1);
  const endFrame = lastFrame;
  const seconds = frames / rate;
  return {
    supported: true,
    frames,
    startFrame,
    lastFrame,
    endFrame,
    seconds,
    text: frames === 0
      ? t(l, 'recording.summary.zero')
      : t(l, 'recording.summary.frames', {
        frames,
        label: t(l, frames === 1 ? 'recording.frameOne' : 'recording.frameMany'),
        seconds: formatNumber(seconds, 2, l),
      }),
  };
}

function shortChecksum(value) {
  const text = String(value ?? '');
  return text.length > 8 ? `${text.slice(0, 8)}…` : text;
}

function mismatchDetail(mismatch, mismatchCount, total, finished, lang) {
  const parts = [];
  if (mismatch) {
    parts.push(t(lang, 'recording.replay.expected', {
      expected: mismatch.expected ?? '—',
      actual: mismatch.actual ?? '—',
    }));
  }
  if (total > 0) {
    parts.push(t(lang, 'recording.replay.mismatchDetail', {
      count: mismatchCount,
      total,
      running: finished ? '' : t(lang, 'recording.replay.stillRunning'),
    }));
  }
  return parts.join(' · ');
}

/**
 * Turn the core's getInputReplayInfo() into a visible result in German
 * (default) or English.
 * state: idle | running | stopped | ok | mismatch.
 */
export function replaySummary(info, lang = 'de') {
  const l = normalizeLanguage(lang);
  const idle = {
    state: 'idle',
    ok: true,
    mismatch: false,
    firstFrame: null,
    text: '',
    short: '',
    detail: '',
  };
  if (!info || typeof info !== 'object') return idle;
  const total = Math.max(0, Math.floor(Number(info.totalFrames) || 0));
  const done = Math.max(0, Math.floor(Number(info.replayedFrames) || 0));
  const mismatch = info.firstMismatch || (Array.isArray(info.mismatches) && info.mismatches[0]) || null;
  const mismatchCount = Math.max(0, Math.floor(Number(info.mismatchCount) || (Array.isArray(info.mismatches) ? info.mismatches.length : 0)));
  if (!info.active && !info.completed && total === 0 && done === 0) return idle;
  const start = Number.isFinite(Number(info.replayStartFrame)) ? Number(info.replayStartFrame) : 0;
  const end = Number.isFinite(Number(info.replayEndFrame)) ? Number(info.replayEndFrame) : null;
  const verifyOff = info.verify === false;
  const firstFrame = mismatch && Number.isFinite(Number(mismatch.frame)) ? Number(mismatch.frame) : null;

  if (info.active) {
    if (mismatch) {
      return {
        state: 'mismatch',
        ok: false,
        mismatch: true,
        firstFrame,
        text: t(l, 'recording.replay.mismatchRunning', { frame: firstFrame ?? '?', done, total }),
        short: t(l, 'recording.replay.mismatchShort', { frame: firstFrame ?? '?' }),
        detail: mismatchDetail(mismatch, mismatchCount, total, false, l),
      };
    }
    return {
      state: 'running',
      ok: true,
      mismatch: false,
      firstFrame: null,
      text: t(l, 'recording.replay.running', { done, total }),
      short: t(l, 'recording.replay.runningShort', { done, total }),
      detail: t(l, 'recording.replay.runningDetail', {
        start,
        end: end ?? '?',
        verify: t(l, verifyOff ? 'recording.replay.verifyOff' : 'recording.replay.verifyOn'),
      }),
    };
  }

  if (info.completed) {
    if (info.ok !== false && mismatchCount === 0 && !mismatch) {
      return {
        state: 'ok',
        ok: true,
        mismatch: false,
        firstFrame: null,
        text: verifyOff
          ? t(l, 'recording.replay.okNoVerify', { total, start })
          : t(l, 'recording.replay.okVerify', { total, start }),
        short: t(l, verifyOff ? 'recording.replay.okNoVerifyShort' : 'recording.replay.okShort'),
        detail: t(l, verifyOff ? 'recording.replay.okNoVerifyDetail' : 'recording.replay.okDetail'),
      };
    }
    return {
      state: 'mismatch',
      ok: false,
      mismatch: true,
      firstFrame,
      text: t(l, 'recording.replay.mismatchDone', { frame: firstFrame ?? '?', count: mismatchCount, total }),
      short: t(l, 'recording.replay.mismatchShort', { frame: firstFrame ?? '?' }),
      detail: mismatchDetail(mismatch, mismatchCount, total, true, l),
    };
  }

  // Stopped before the recording finished (manual stop).
  if (mismatch) {
    return {
      state: 'mismatch',
      ok: false,
      mismatch: true,
      firstFrame,
      text: t(l, 'recording.replay.mismatchStopped', { frame: firstFrame ?? '?', done, total }),
      short: t(l, 'recording.replay.mismatchShort', { frame: firstFrame ?? '?' }),
      detail: mismatchDetail(mismatch, mismatchCount, total, false, l),
    };
  }
  return {
    state: 'stopped',
    ok: true,
    mismatch: false,
    firstFrame: null,
    text: t(l, 'recording.replay.stopped', { done, total }),
    short: t(l, 'recording.replay.stoppedShort', { done, total }),
    detail: t(l, 'recording.replay.stoppedDetail', { start, end: done ? start + done - 1 : start }),
  };
}

/**
 * Explanation for a rejected save state in German (default) or English. The
 * core's exact message is kept as `coreMessage` so the UI can show it next to
 * the explanation.
 */
export function describeSaveStateError(message, lang = 'de') {
  const l = normalizeLanguage(lang);
  const raw = String(message ?? '').trim() || t(l, 'save.unknownError');
  let reason = '';
  const version = raw.match(/Unsupported .*?save[- ]?state version:?\s*(.*?)\s*(?:\(expected ([^)]+)\))?\s*$/i);
  const cpuVersion = raw.match(/unsupported CPU state version\s*(\S+?)\s*(?:\(expected ([^)]+)\))?\s*$/i);
  const mapperVersion = raw.match(/unsupported (?:MMC5 )?mapper state version\s*(\S+?)\s*(?:\(expected ([^)]+)\))?\s*$/i);
  if (version) {
    reason = version[2]
      ? t(l, 'save.rejected.versionBoth', { found: version[1], expected: version[2] })
      : t(l, 'save.rejected.versionOnly', { found: version[1] });
  } else if (cpuVersion) {
    reason = cpuVersion[2]
      ? t(l, 'save.rejected.cpuVersionBoth', { found: cpuVersion[1], expected: cpuVersion[2] })
      : t(l, 'save.rejected.cpuVersionOnly', { found: cpuVersion[1] });
  } else if (mapperVersion) {
    reason = mapperVersion[2]
      ? t(l, 'save.rejected.mapperVersionBoth', { found: mapperVersion[1], expected: mapperVersion[2] })
      : t(l, 'save.rejected.mapperVersionOnly', { found: mapperVersion[1] });
  } else if (/belongs to a different ROM/i.test(raw)) {
    reason = t(l, 'save.rejected.otherRom');
  } else if (/does not match the loaded cartridge/i.test(raw)) {
    reason = t(l, 'save.rejected.otherCart');
  } else if (/missing the ROM checksum/i.test(raw)) {
    reason = t(l, 'save.rejected.missingChecksum');
  } else if (/checksum mismatch/i.test(raw)) {
    reason = t(l, 'save.rejected.checksum');
  } else if (/unsupported mapper state version/i.test(raw)) {
    const found = raw.match(/unsupported mapper state version\s*(\S+)/i);
    reason = t(l, 'save.rejected.mapperVersionOnly', { found: found ? found[1] : '?' });
  } else if (/Invalid NES2 save-state block/i.test(raw)) {
    reason = t(l, 'save.rejected.invalidNesBlock');
  } else if (/invalid data/i.test(raw)) {
    reason = t(l, 'save.rejected.invalid');
  } else if (/not an? .*save state|not a PolyCore GB save-state/i.test(raw)) {
    reason = t(l, 'save.rejected.notState');
  } else if (/incomplete|too small|too short/i.test(raw)) {
    reason = t(l, 'save.rejected.incomplete');
  } else {
    reason = t(l, 'save.rejected.generic');
  }
  return {
    reason,
    coreMessage: raw,
    text: t(l, 'save.rejected.text', { reason, raw }),
  };
}

export { shortChecksum };
