// Rep segmentation (port of formcheck/reps.py).
import { findPeaks, isFin, nanMedian, nanPercentile } from "./signals.js";

export function excursion(y, rest) {
  if (rest === "top") {
    const base = nanPercentile(y, 3);
    return Array.from(y, (v) => v - base);
  }
  const base = nanPercentile(y, 97);
  return Array.from(y, (v) => base - v);
}

export function segment(y, fps, rest, minRomPx, expected = null, edgeFrac = 0.04) {
  const warnings = [];
  const d = excursion(y, rest);
  const dz = d.map((v) => (isFin(v) ? v : 0));
  const pos = dz.filter((v) => v > 0);
  if (!pos.length) return { reps: [], warnings: ["no movement found"] };
  const robustMax = nanPercentile(pos, 99);
  const prom = Math.max(minRomPx, 0.4 * robustMax);
  let { peaks, prominences } = findPeaks(dz, { prominence: prom, distance: Math.max(1, Math.floor(0.5 * fps)) });
  if (expected && peaks.length > expected) {
    const keep = prominences.map((p, k) => [p, k]).sort((a, b) => b[0] - a[0]).slice(0, expected)
      .map((e) => e[1]).sort((a, b) => a - b);
    warnings.push(`found ${peaks.length} rep-like movements, kept the ${expected} largest`);
    peaks = keep.map((k) => peaks[k]);
  }
  if (expected && peaks.length < expected) warnings.push(`expected ${expected} reps but found ${peaks.length}`);

  const reps = [];
  // neighbouring reps split at the rest point between them (not the midpoint)
  const bounds = [0];
  for (let k = 0; k < peaks.length - 1; k++) {
    let b = peaks[k];
    for (let i = peaks[k]; i <= peaks[k + 1]; i++) if (dz[i] < dz[b]) b = i;
    bounds.push(b);
  }
  bounds.push(d.length - 1);
  peaks.forEach((p, k) => {
    const lo = bounds[k], hi = bounds[k + 1];
    const before = dz.slice(lo, p + 1), after = dz.slice(p, hi + 1);
    const mn = (a) => a.reduce((m, v) => (v < m ? v : m), Infinity);
    // a rep runs from leaving rest to getting back to the same level, not past it
    const base = Math.max(mn(before), mn(after));
    const thr1 = base + edgeFrac * (dz[p] - base), thr2 = thr1;
    let start = lo, end = hi;
    for (let i = before.length - 1; i >= 0; i--) if (before[i] <= thr1) { start = lo + i; break; }
    for (let i = 0; i < after.length; i++) if (after[i] <= thr2) { end = p + i; break; }
    while (start < p && !isFin(y[start])) start++;
    while (end > p && !isFin(y[end])) end--;
    if (end - start < 0.3 * fps) return;
    reps.push({ start, turn: p, end });
  });
  return { reps, warnings };
}

// Lifts done hanging from a bar: reps only count while the hands are on it, so getting
// on (jumping or stepping up) and off (climbing or dropping down) is not a rep.
export const HANGING = new Set(["pullup", "muscleup"]);

function runs(mask) {
  const out = []; let a = -1;
  for (let i = 0; i <= mask.length; i++) {
    const v = i < mask.length && mask[i];
    if (v && a < 0) a = i;
    if (!v && a >= 0) { out.push([a, i]); a = -1; }
  }
  return out;
}

// Frames where the hands are on the bar: the wrists at the bar's height, which is where
// they sit while the hands are overhead. null if that can't be told.
export function onBarMask(wristY, shoulderY, hipY, fps) {
  const n = wristY.length;
  const torso = nanMedian(Array.from({ length: n }, (_, i) => Math.abs(hipY[i] - shoulderY[i])));
  if (!isFin(torso) || torso <= 0) return null;
  const over = [];
  for (let i = 0; i < n; i++) if (isFin(wristY[i]) && isFin(shoulderY[i]) && wristY[i] < shoulderY[i] - 0.3 * torso) over.push(wristY[i]);
  if (over.length < 0.5 * fps) return null;
  const barY = nanMedian(over);
  const on = Array.from(wristY, (w) => isFin(w) && Math.abs(w - barY) < 0.4 * torso);
  for (const [a, b] of runs(on.map((v) => !v))) if (a > 0 && b < n && b - a < 0.4 * fps) for (let i = a; i < b; i++) on[i] = true;
  for (const [a, b] of runs(on)) if (b - a < 0.5 * fps) for (let i = a; i < b; i++) on[i] = false;
  return on;
}
