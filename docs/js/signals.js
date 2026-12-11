// 1-D signal utilities (ports of formcheck/signals.py and the bits of scipy we use).
// Arrays are plain JS arrays / Float64Arrays; NaN marks missing samples.

export const isFin = Number.isFinite;

export function fillGaps(x, maxGap = null) {
  const n = x.length, out = Float64Array.from(x);
  const good = [];
  for (let i = 0; i < n; i++) if (isFin(x[i])) good.push(i);
  if (good.length < 2) return out;
  for (let k = 0; k < good.length - 1; k++) {
    const a = good[k], b = good[k + 1];
    if (b - a <= 1) continue;
    if (maxGap !== null && b - a - 1 > maxGap) continue;
    for (let i = a + 1; i < b; i++) out[i] = x[a] + (x[b] - x[a]) * (i - a) / (b - a);
  }
  return out;
}

// Solve small dense linear system (Gaussian elimination).
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

// Fit polynomial of given order to (t, y) and return coefficients (low -> high).
function polyfit(t, y, order) {
  const m = order + 1;
  const A = Array.from({ length: m }, () => new Array(m).fill(0));
  const b = new Array(m).fill(0);
  for (let i = 0; i < t.length; i++) {
    const p = [1];
    for (let k = 1; k < 2 * m; k++) p.push(p[k - 1] * t[i]);
    for (let r = 0; r < m; r++) {
      b[r] += p[r] * y[i];
      for (let c = 0; c < m; c++) A[r][c] += p[r + c];
    }
  }
  return solve(A, b);
}

const polyval = (c, t) => c.reduce((s, ck, k) => s + ck * t ** k, 0);

// Savitzky-Golay smoothing (like scipy savgol_filter mode="interp") on one finite run.
function savgol(seg, win, order) {
  const n = seg.length, h = (win - 1) / 2, out = new Float64Array(n);
  const tw = Array.from({ length: win }, (_, i) => i - h);
  // convolution coefficients for the centre point
  const coef = new Array(win).fill(0);
  for (let j = 0; j < win; j++) {
    const e = new Array(win).fill(0); e[j] = 1;
    coef[j] = polyval(polyfit(tw, e, order), 0);
  }
  for (let i = h; i < n - h; i++) {
    let s = 0;
    for (let j = 0; j < win; j++) s += coef[j] * seg[i - h + j];
    out[i] = s;
  }
  // edges: evaluate the polynomial fitted to the first / last window
  const t0 = Array.from({ length: win }, (_, i) => i);
  const c0 = polyfit(t0, Array.from(seg.slice(0, win)), order);
  const c1 = polyfit(t0, Array.from(seg.slice(n - win)), order);
  for (let i = 0; i < h; i++) out[i] = polyval(c0, i);
  for (let i = n - h; i < n; i++) out[i] = polyval(c1, i - (n - win));
  return out;
}

export function smooth(x, fps, windowS = 0.25, order = 2) {
  const out = Float64Array.from(x);
  const win = Math.max(order + 2, Math.round(windowS * fps)) | 1; // odd, > order
  let i = 0;
  while (i < x.length) {
    if (!isFin(x[i])) { i++; continue; }
    let j = i;
    while (j < x.length && isFin(x[j])) j++;
    const seg = x.slice(i, j);
    const w = Math.min(win, Math.floor(seg.length / 2) * 2 - 1);
    if (w > order) out.set(savgol(seg, w, order), i);
    i = j;
  }
  return out;
}

export function gradient(x, fps) {
  const n = x.length, out = new Float64Array(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (i === 0) out[i] = x[1] - x[0];
    else if (i === n - 1) out[i] = x[n - 1] - x[n - 2];
    else out[i] = (x[i + 1] - x[i - 1]) / 2;
    out[i] *= fps;
  }
  return out;
}

export function medianFilterFinite(x, size) {
  // running median over the finite samples only (gaps keep NaN)
  const idx = [], vals = [];
  x.forEach((v, i) => { if (isFin(v)) { idx.push(i); vals.push(v); } });
  const out = Float64Array.from(x), h = Math.floor(size / 2);
  for (let k = 0; k < vals.length; k++) {
    const w = vals.slice(Math.max(0, k - h), Math.min(vals.length, k + h + 1)).sort((a, b) => a - b);
    out[idx[k]] = w[Math.floor(w.length / 2)];
  }
  return out;
}

export function nanMedian(a) {
  const v = Array.from(a).filter(isFin).sort((p, q) => p - q);
  if (!v.length) return NaN;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

export function nanPercentile(a, p) {
  const v = Array.from(a).filter(isFin).sort((x, y) => x - y);
  if (!v.length) return NaN;
  const pos = (v.length - 1) * p / 100, lo = Math.floor(pos), hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

export const nanMax = (a) => Array.from(a).filter(isFin).reduce((m, v) => Math.max(m, v), -Infinity);
export const nanMin = (a) => Array.from(a).filter(isFin).reduce((m, v) => Math.min(m, v), Infinity);
export const nanMean = (a) => { const v = Array.from(a).filter(isFin); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : NaN; };

// scipy.signal.find_peaks with `distance` and `prominence` (same order of filtering).
export function findPeaks(x, { distance = 1, prominence = 0 } = {}) {
  const n = x.length;
  let peaks = [];
  let i = 1;
  while (i < n - 1) {
    if (x[i - 1] < x[i]) {
      let ahead = i + 1;
      while (ahead < n - 1 && x[ahead] === x[i]) ahead++;
      if (x[ahead] < x[i]) {
        peaks.push(Math.floor((i + ahead - 1) / 2));
        i = ahead;
      }
    }
    i++;
  }
  if (distance > 1 && peaks.length) {
    const keep = new Array(peaks.length).fill(true);
    const order = peaks.map((_, k) => k).sort((a, b) => x[peaks[a]] - x[peaks[b]]).reverse();
    for (const k of order) {
      if (!keep[k]) continue;
      for (let j = k - 1; j >= 0 && peaks[k] - peaks[j] < distance; j--) keep[j] = false;
      for (let j = k + 1; j < peaks.length && peaks[j] - peaks[k] < distance; j++) keep[j] = false;
    }
    peaks = peaks.filter((_, k) => keep[k]);
  }
  const prom = peaks.map((p) => {
    let lmin = x[p], j = p;
    while (j > 0 && x[j - 1] <= x[p]) { j--; lmin = Math.min(lmin, x[j]); }
    let rmin = x[p]; j = p;
    while (j < n - 1 && x[j + 1] <= x[p]) { j++; rmin = Math.min(rmin, x[j]); }
    return x[p] - Math.max(lmin, rmin);
  });
  const outP = [], outProm = [];
  peaks.forEach((p, k) => { if (prom[k] >= prominence) { outP.push(p); outProm.push(prom[k]); } });
  return { peaks: outP, prominences: outProm };
}
