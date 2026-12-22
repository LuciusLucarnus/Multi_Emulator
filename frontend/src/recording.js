// Pure helpers for the NES input recording UI: German length/result text,
// replay summaries from the core's getInputReplayInfo() and clear save-state
// rejection messages that keep the core's original wording. No DOM access,
// so node:test covers it.

export function formatDeNumber(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return (0).toFixed(digits).replace('.', ',');
  return n.toFixed(digits).replace('.', ',');
}

/** Length summary for a live or finished InputRecording (or plain JSON object). */
export function recordingSummary(recording, fps = 60) {
  const rate = Number.isFinite(Number(fps)) && Number(fps) > 0 ? Number(fps) : 60;
  if (!recording || typeof recording !== 'object') {
    return {
      supported: false,
      frames: 0,
      startFrame: 0,
      lastFrame: null,
      endFrame: null,
      seconds: 0,
      text: 'Noch keine Aufnahme.',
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
      ? '0 Frames · 0,00 s'
      : `${frames} ${frames === 1 ? 'Frame' : 'Frames'} · ${formatDeNumber(seconds, 2)} s`,
  };
}

function shortChecksum(value) {
  const text = String(value ?? '');
  return text.length > 8 ? `${text.slice(0, 8)}…` : text;
}

function mismatchDetail(mismatch, mismatchCount, total, finished) {
  const parts = [];
  if (mismatch) {
    parts.push(`Erwartet ${mismatch.expected ?? '—'}, erhalten ${mismatch.actual ?? '—'}`);
  }
  if (total > 0) {
    parts.push(`${mismatchCount} von ${total} Frames weichen ab${finished ? '' : ' (Wiedergabe läuft noch)'}`);
  }
  return parts.join(' · ');
}

/**
 * Turn the core's getInputReplayInfo() into a visible German result.
 * state: idle | running | stopped | ok | mismatch.
 */
export function replaySummary(info) {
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
        text: `Abweichung ab Frame ${firstFrame ?? '?'} · ${done} / ${total} Frames`,
        short: `Abweichung Frame ${firstFrame ?? '?'}`,
        detail: mismatchDetail(mismatch, mismatchCount, total, false),
      };
    }
    return {
      state: 'running',
      ok: true,
      mismatch: false,
      firstFrame: null,
      text: `Wiedergabe läuft · ${done} / ${total} Frames`,
      short: `Wiedergabe ${done}/${total}`,
      detail: `Frames ${start}–${end ?? '?'} · ${verifyOff ? 'ohne Prüfsummenvergleich' : 'Prüfsumme pro Frame'}`,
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
          ? `Lauf abgespielt · ${total} Frames ab Frame ${start} (ohne Prüfsummenvergleich)`
          : `Lauf identisch · ${total} Frames ab Frame ${start} verglichen`,
        short: verifyOff ? 'Lauf abgespielt' : 'Lauf identisch',
        detail: verifyOff
          ? 'Die Aufnahme wurde abgespielt, aber nicht mit Prüfsummen verglichen.'
          : 'Alle Frame-Prüfsummen stimmen mit der Aufnahme überein.',
      };
    }
    return {
      state: 'mismatch',
      ok: false,
      mismatch: true,
      firstFrame,
      text: `Abweichung ab Frame ${firstFrame ?? '?'} · ${mismatchCount} von ${total} Frames`,
      short: `Abweichung Frame ${firstFrame ?? '?'}`,
      detail: mismatchDetail(mismatch, mismatchCount, total, true),
    };
  }

  // Stopped before the recording finished (manual stop).
  if (mismatch) {
    return {
      state: 'mismatch',
      ok: false,
      mismatch: true,
      firstFrame,
      text: `Abweichung ab Frame ${firstFrame ?? '?'} · Wiedergabe gestoppt bei ${done} / ${total}`,
      short: `Abweichung Frame ${firstFrame ?? '?'}`,
      detail: mismatchDetail(mismatch, mismatchCount, total, false),
    };
  }
  return {
    state: 'stopped',
    ok: true,
    mismatch: false,
    firstFrame: null,
    text: `Wiedergabe gestoppt · ${done} / ${total} Frames`,
    short: `Wiedergabe gestoppt ${done}/${total}`,
    detail: `Ab Frame ${start} abgespielt, bis Frame ${done ? start + done - 1 : start}.`,
  };
}

/**
 * German explanation for a rejected save state. The core's exact message is
 * kept as `coreMessage` so the UI can show it next to the explanation.
 */
export function describeSaveStateError(message) {
  const raw = String(message ?? '').trim() || 'Unbekannter Fehler';
  let reason = '';
  const version = raw.match(/Unsupported .*?save[- ]?state version:?\s*(.*?)\s*(?:\(expected ([^)]+)\))?\s*$/i);
  if (version) {
    reason = version[2]
      ? `Falsche Version: gefunden ${version[1]}, erwartet ${version[2]}.`
      : `Falsche Version: gefunden ${version[1]}.`;
  } else if (/belongs to a different ROM/i.test(raw)) {
    reason = 'Der Zustand gehört zu einem anderen ROM.';
  } else if (/does not match the loaded cartridge/i.test(raw)) {
    reason = 'Der Zustand gehört zu einem anderen ROM oder einer anderen Cartridge.';
  } else if (/missing the ROM checksum/i.test(raw)) {
    reason = 'Die ROM-Prüfsumme fehlt im Zustand.';
  } else if (/checksum mismatch/i.test(raw)) {
    reason = 'Die Prüfsumme des Zustands stimmt nicht. Er ist beschädigt oder gehört zu einem anderen ROM.';
  } else if (/invalid data/i.test(raw)) {
    reason = 'Die Daten des Zustands sind ungültig oder beschädigt.';
  } else if (/not an? .*save state|not a PolyCore GB save-state/i.test(raw)) {
    reason = 'Die Datei ist kein Zustand dieses Systems.';
  } else if (/incomplete|too small|too short/i.test(raw)) {
    reason = 'Der Zustand ist unvollständig.';
  } else {
    reason = 'Der Kern hat den Zustand abgelehnt.';
  }
  return {
    reason,
    coreMessage: raw,
    text: `${reason} Meldung des Kerns: ${raw}`,
  };
}

export { shortChecksum };
