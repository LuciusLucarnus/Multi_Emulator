// @ts-check
// Display helpers: aspect ratio and pixel-crisp canvas sizing.
// Pure functions, covered by frontend/tests/display.test.mjs.

function gcd(a, b) {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y) [x, y] = [y, x % y];
  return x || 1;
}

/** Pixel aspect ratio (width / height) from a screen descriptor. */
export function pixelAspect(screen) {
  const par = screen?.pixelAspect;
  if (Array.isArray(par) && par.length === 2 && par[1] > 0) return par[0] / par[1];
  if (typeof par === 'number' && par > 0) return par;
  return 1;
}

/** Display aspect ratio (width / height) of the visible picture. */
export function displayAspect(screen) {
  const par = screen?.pixelAspect;
  if (Array.isArray(par) && par.length === 2 && par[1] > 0) {
    return (screen.width * par[0]) / (screen.height * par[1]);
  }
  return (screen.width * pixelAspect(screen)) / screen.height;
}

/** Exact PAR label, e.g. "8:7" or "1:1". */
export function parLabel(screen) {
  const par = screen?.pixelAspect;
  if (Array.isArray(par) && par.length === 2 && par[0] > 0 && par[1] > 0) {
    const g = gcd(par[0], par[1]);
    return `${par[0] / g}:${par[1] / g}`;
  }
  if (typeof par === 'number' && par > 0) {
    const rounded = Math.round(par * 100);
    const g = gcd(rounded, 100);
    return `${rounded / g}:${100 / g}`;
  }
  return '1:1';
}

/** Exact (reduced rational) display aspect label, e.g. "4:3", "3:2", "30:17". */
export function aspectLabel(screen) {
  const par = screen?.pixelAspect;
  let num;
  let den;
  if (Array.isArray(par) && par.length === 2 && par[0] > 0 && par[1] > 0) {
    num = screen.width * par[0];
    den = screen.height * par[1];
  } else {
    const value = screen.width * pixelAspect(screen);
    // Recover a rational from the float with a bounded denominator.
    den = 1;
    num = value;
    for (let d = 2; d <= 64; d++) {
      const n = Math.round(screen.width * pixelAspect(screen) * d);
      if (Math.abs(n / d / screen.height - value / screen.height) < 1e-6) {
        num = n;
        den = d * screen.height;
        break;
      }
    }
  }
  num = Math.round(num);
  den = Math.round(den);
  const g = gcd(num, den);
  return `${num / g}:${den / g}`;
}

/**
 * Fit a framebuffer of fbW x fbH (with pixel aspect ratio `par`) into an
 * available box while keeping the display aspect ratio and preferring whole
 * (integer) vertical scale factors so pixels stay crisp.
 *
 * Returns { width, height, scale, integer } in CSS pixels.
 * - When a whole-number scale fits, the height is fbH * scale and the width is
 *   rounded to fbW * par * scale, so the aspect ratio is kept.
 * - On very small viewports the function falls back to the largest fractional
 *   fit (integer: false); the canvas is still rendered with pixelated filtering.
 */
export function computeDisplaySize(availW, availH, fbW, fbH, par = 1) {
  const safeW = Math.max(1, Math.floor(availW));
  const safeH = Math.max(1, Math.floor(availH));
  const fw = Math.max(1, fbW | 0);
  const fh = Math.max(1, fbH | 0);
  const p = par > 0 ? par : 1;
  const aspect = (fw * p) / fh;

  let fitW = safeW;
  let fitH = safeW / aspect;
  if (fitH > safeH) {
    fitH = safeH;
    fitW = safeH * aspect;
  }

  let scale = Math.floor(fitH / fh);
  while (scale >= 1) {
    const width = Math.round(fw * p * scale);
    const height = fh * scale;
    if (width <= safeW && height <= safeH) {
      return { width, height, scale, integer: true };
    }
    scale -= 1;
  }

  const width = Math.max(1, Math.floor(fitW));
  const height = Math.max(1, Math.min(safeH, Math.floor(fitW / aspect)));
  return { width, height, scale: height / fh, integer: false };
}

/** Human readable scale, e.g. "3×" or "0.84×". */
export function formatScale(result) {
  if (!result) return '–';
  if (result.integer) return `${result.scale}×`;
  return `${result.scale.toFixed(2)}×`;
}
