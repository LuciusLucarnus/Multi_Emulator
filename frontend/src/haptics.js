// @ts-check
// Rumble haptics (round 19): turns the Game Boy core's real rumble output
// transitions (_gb_rumble_events + _gb_rumble_active) into controller
// vibration (Gamepad API vibrationActuator.playEffect('dual-rumble')) and a
// short phone vibration (navigator.vibrate). The controller only reacts when
// the core's monotonic event counter changes, never on every frame.

export const RUMBLE_TIMING = Object.freeze({
  durationMs: 800, // gamepad continuously-ON effect duration
  pulseMs: 120, // short phone buzz and short ON/OFF transient pulse
  strongMagnitude: 0.85,
  weakMagnitude: 0.45,
});

/** True if the pad exposes the Gamepad vibration actuator API. */
export function supportsGamepadRumble(pad) {
  const actuator = pad && pad.vibrationActuator;
  return !!(actuator && typeof actuator.playEffect === 'function');
}

/** True on phones/tablets where a short navigator.vibrate pulse is useful. */
export function isMobileVibrator(nav) {
  if (!nav || typeof nav.vibrate !== 'function') return false;
  const touch = Number(nav.maxTouchPoints) > 0;
  const ua = typeof nav.userAgent === 'string' ? nav.userAgent : '';
  return touch || /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
}

function ignoreRejection(result) {
  if (result && typeof result.catch === 'function') result.catch(() => {});
  return result;
}

/**
 * Stateful bridge between a core's rumble counter and the devices.
 *
 *   reset(info)  set the baseline without feedback (new core / reset)
 *   sync(info)   track the core while paused without feedback
 *   update(info) called while running; fires only when `events` changed
 *   setEnabled() off stops the motor at once; on resumes on the next change
 */
export class RumbleController {
  constructor({
    enabled = true,
    getPads = () => [],
    getNavigator = () => null,
    timing = RUMBLE_TIMING,
  } = {}) {
    this.enabled = enabled !== false;
    this.timing = { ...RUMBLE_TIMING, ...(timing || {}) };
    this._getPads = typeof getPads === 'function' ? getPads : () => [];
    this._getNavigator = typeof getNavigator === 'function' ? getNavigator : () => null;
    this.lastEvents = null;
    this.lastActive = false;
    this.active = false; // true while a continuous gamepad vibration is running
    this.fires = 0; // number of real transitions that produced feedback
    this.calls = 0; // total actuator/vibrate calls made
    this.lastOutput = 'none'; // 'pad' | 'mobile' | 'pad+mobile' | 'none'
  }

  setEnabled(on) {
    this.enabled = !!on;
    if (!this.enabled) this.stop();
    return this.enabled;
  }

  /** Set a new baseline (new core/reset) and stop any vibration. */
  reset({ events = 0, active = false } = {}) {
    this.stop();
    this.lastEvents = Number(events) >>> 0;
    this.lastActive = !!active;
    return this.lastEvents;
  }

  /** Follow the core without feedback (paused / non-running states). */
  sync({ events = 0, active = false } = {}) {
    this.lastEvents = Number(events) >>> 0;
    this.lastActive = !!active;
    if (this.active && !this.lastActive) this.stop();
    else if (this.active && !this.enabled) this.stop();
    return { active: this.lastActive };
  }

  /** Stop active feedback (pause, reset, switch off). */
  stop() {
    if (!this.active) return false;
    this.active = false;
    this._drive(false, false);
    return true;
  }

  /**
   * Consume a core rumble snapshot `{ events, active }`. Feedback fires only
   * when the event counter differs from the last seen value. A jump by two or
   * more events that ends inactive was a short ON pulse between two polls.
   */
  update({ events = 0, active = false } = {}) {
    const ev = Number(events) >>> 0;
    const on = !!active;
    if (this.lastEvents === null) {
      this.lastEvents = ev;
      this.lastActive = on;
      return { changed: false, fired: false, active: on };
    }
    const delta = (ev - this.lastEvents) >>> 0;
    const changed = ev !== this.lastEvents;
    const wasActive = this.lastActive;
    this.lastEvents = ev;
    this.lastActive = on;
    if (!changed) return { changed: false, fired: false, active: on };
    if (!this.enabled) {
      this.active = false;
      return { changed: true, fired: false, active: on };
    }
    this.fires += 1;
    if (on) {
      this.active = true;
      this._drive(true, false);
    } else if (delta >= 2 && !wasActive) {
      this.active = false;
      this._drive(true, true);
    } else {
      this.active = false;
      this._drive(false, false);
    }
    return { changed: true, fired: true, active: on };
  }

  _drive(on, pulse) {
    const t = this.timing;
    let padUsed = 0;
    const pads = this._getPads() || [];
    for (const pad of pads) {
      const actuator = pad && pad.vibrationActuator;
      if (!actuator || typeof actuator.playEffect !== 'function') continue;
      try {
        if (on) {
          ignoreRejection(actuator.playEffect('dual-rumble', {
            duration: pulse ? t.pulseMs : t.durationMs,
            strongMagnitude: t.strongMagnitude,
            weakMagnitude: t.weakMagnitude,
            startDelay: 0,
          }));
        } else if (typeof actuator.reset === 'function') {
          ignoreRejection(actuator.reset());
        } else {
          ignoreRejection(actuator.playEffect('dual-rumble', {
            duration: 0, strongMagnitude: 0, weakMagnitude: 0, startDelay: 0,
          }));
        }
        padUsed += 1;
      } catch {
        // Actuator rejected the effect: keep the rest of the pipeline alive.
      }
    }
    let mobileUsed = false;
    const nav = this._getNavigator();
    if (isMobileVibrator(nav)) {
      try {
        nav.vibrate(on ? t.pulseMs : 0);
        mobileUsed = true;
      } catch {
        // Vibration can be blocked by browser permission rules.
      }
    }
    this.calls += padUsed + (mobileUsed ? 1 : 0);
    this.lastOutput = padUsed && mobileUsed ? 'pad+mobile'
      : padUsed ? 'pad'
        : mobileUsed ? 'mobile' : 'none';
    return this.lastOutput;
  }
}
