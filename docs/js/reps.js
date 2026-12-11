// Rep segmentation (port of formcheck/reps.py).
import { findPeaks, isFin, nanPercentile } from "./signals.js";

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
  const bounds = [0];
  for (let k = 0; k < peaks.length - 1; k++) bounds.push(Math.floor((peaks[k] + peaks[k + 1]) / 2));
  bounds.push(d.length - 1);
  peaks.forEach((p, k) => {
    const lo = bounds[k], hi = bounds[k + 1];
    const before = dz.slice(lo, p + 1), after = dz.slice(p, hi + 1);
    const m1 = Math.min(...before), m2 = Math.min(...after);
    const thr1 = m1 + edgeFrac * (dz[p] - m1), thr2 = m2 + edgeFrac * (dz[p] - m2);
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
