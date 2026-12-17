// Plate tracking and camera-motion estimation with OpenCV.js
// (ports of formcheck/bar.py and formcheck/camera.py). `cv` is the OpenCV.js module.

// The hands hold the bar, so the plate centre stays within about a radius of the wrists in
// every barbell lift; 2.5 radii leaves room for pose noise (formcheck/bar.py MAX_HAND_DIST).
const MAX_HAND_DIST = 2.5;

export function makeGray(cv, imageData) {
  const rgba = cv.matFromImageData(imageData);
  const g = new cv.Mat();
  cv.cvtColor(rgba, g, cv.COLOR_RGBA2GRAY);
  rgba.delete();
  return g; // caller deletes
}

export function blurred(cv, gray) {
  const b = new cv.Mat();
  cv.medianBlur(gray, b, 5);
  return b;
}

export function hough(cv, gray, rmin, rmax, minDist, param2 = 40) {
  const c = new cv.Mat();
  cv.HoughCircles(gray, c, cv.HOUGH_GRADIENT, 1.2, minDist, 100, param2,
                  Math.round(rmin), Math.round(rmax));
  const out = [];
  for (let k = 0; k < c.cols; k++) out.push([c.data32F[k * 3], c.data32F[k * 3 + 1], c.data32F[k * 3 + 2]]);
  c.delete();
  return out;
}

export function gradMag(cv, gray) {
  const f = new cv.Mat(), dx = new cv.Mat(), dy = new cv.Mat(), m = new cv.Mat();
  gray.convertTo(f, cv.CV_32F);
  cv.Sobel(f, dx, cv.CV_32F, 1, 0);
  cv.Sobel(f, dy, cv.CV_32F, 0, 1);
  cv.magnitude(dx, dy, m);
  const out = { data: Float32Array.from(m.data32F), w: m.cols, h: m.rows };
  [f, dx, dy, m].forEach((x) => x.delete());
  return out;
}

function bilinear(img, x, y) {
  const { data, w, h } = img;
  if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return NaN;
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
  const fx = x - x0, fy = y - y0;
  return (data[y0 * w + x0] * (1 - fx) + data[y0 * w + x1] * fx) * (1 - fy)
       + (data[y1 * w + x0] * (1 - fx) + data[y1 * w + x1] * fx) * fy;
}

// Fraction of 64 directions with a clear edge at radius r (+-6%).
export function ringCoverage(mag, x, y, r, n = 64) {
  const peaks = [];
  for (let k = 0; k < n; k++) {
    const th = (2 * Math.PI * k) / n, c = Math.cos(th), s = Math.sin(th);
    let p = 0;
    for (let q = 0; q < 7; q++) {
      const rr = r * (0.94 + 0.02 * q), v = bilinear(mag, x + c * rr, y + s * rr);
      if (v > p) p = v;
    }
    peaks.push(p);
  }
  const sorted = [...peaks].sort((a, b) => a - b);
  const thr = Math.max(60, 0.25 * sorted[Math.floor(0.9 * (n - 1))]);
  return peaks.filter((p) => p > thr).length / n;
}

// The plate: the circle that keeps showing up at the same size, has a full ring
// edge, and moves. samples: [{gray (blurred Mat), mag}] from evenly spaced frames.
// async: the circle search can take a while on a phone, so it yields between frames
// (keeps the page responsive) and reports progress (0..1) through onStep
// with no hint of the plate's size, the whole-frame circle search runs on frames scaled
// down to this short side: about 10x faster, and the tracker refines the plate afterwards
const SEED_SIDE = 360;

export async function findSeed(cv, samples, hint, rRange, frameMin, onStep = () => {}) {
  const [rmin, rmax] = rRange || [0.05 * frameMin, 0.32 * frameMin];
  const sc = rRange ? 1 : Math.min(1, SEED_SIDE / frameMin);
  const cands = [];
  for (let f = 0; f < samples.length; f++) {
    const s = samples[f];
    let gs = s.gray;
    if (sc < 1) { gs = new cv.Mat(); cv.resize(s.gray, gs, new cv.Size(0, 0), sc, sc, cv.INTER_AREA); }
    for (let [x, y, r] of hough(cv, gs, rmin * sc, rmax * sc, rmin * 2 * sc, 30)) {
      x /= sc; y /= sc; r /= sc;
      cands.push([f, x, y, r, ringCoverage(s.mag, x, y, r)]);
    }
    if (gs !== s.gray) gs.delete();
    onStep((f + 1) / samples.length);
    await new Promise((res) => setTimeout(res, 0));
  }
  if (!cands.length) return null;
  const nFrames = new Set(cands.map((c) => c[0])).size;
  let best = null, bestScore = -1;
  const noHands = nearDist(0, 0, hint) === null;
  for (const [, x, y, r] of cands) {
    const sim = cands.filter((c) => Math.abs(c[3] - r) < 0.12 * r && Math.abs(c[1] - x) < 1.5 * r);
    const support = new Set(sim.map((c) => c[0])).size / nFrames;
    let m = sim;
    if (noHands) {
      // no hands to go on: follow one circle, the similar circle nearest this one in each
      // frame. Pooling them all lets a busy background (a wall of stored plates) look like
      // one moving plate and blur the real plate's edge score
      const byF = new Map();
      for (const c of sim) {
        const o = byF.get(c[0]);
        if (!o || Math.hypot(c[1] - x, c[2] - y) < Math.hypot(o[1] - x, o[2] - y)) byF.set(c[0], c);
      }
      m = [...byF.values()];
    }
    const med = (k) => { const v = m.map((c) => c[k]).sort((a, b) => a - b); return v[v.length >> 1]; };
    // a real plate has an edge all the way round; texture makes partial arcs
    let score = support * med(4) ** 2;
    // the bar moves; a clock or a plate on a storage rack doesn't
    const ys = m.map((c) => c[2]), my = ys.reduce((a, b) => a + b, 0) / ys.length;
    const std = Math.sqrt(ys.reduce((a, b) => a + (b - my) ** 2, 0) / ys.length);
    score *= 0.2 + 0.8 * Math.min(1, std / (0.3 * r));
    const d = nearDist(x, y, hint);
    if (d !== null) score *= 1 / (1 + 0.25 * d / r);
    if (score > bestScore) { bestScore = score; best = [med(1), med(2), med(3)]; }
  }
  return bestScore < 0.05 ? null : best;
}

// --- finding the plate from the bar (formcheck/bar.py find_seed_on_bar): from an angled
// camera the bar is a long straight line through the hands, and the plates sit centred on it
// at either end. Searching only for circles centred on that line ignores the round shapes
// all over a gym.
const BAR_MAX_TILT = 55; // degrees from horizontal: bars run sideways, legs and torso up and down
export const BAR_LINE_LIFTS = new Set(["deadlift", "row"]); // the bar hangs in the hands, in clear view

// gray: unblurred Mat. hands: [[x, y], [x, y]]. Returns { p0, u } or null.
export function barLine(cv, gray, hands, torso) {
  const b = new cv.Mat(), e = new cv.Mat(), lines = new cv.Mat();
  cv.GaussianBlur(gray, b, new cv.Size(5, 5), 0);
  cv.Canny(b, e, 50, 150);
  cv.HoughLinesP(e, lines, 1, Math.PI / 180, 40, Math.max(10, Math.floor(0.25 * torso)), Math.max(2, Math.floor(0.08 * torso)));
  const L = [];
  const ld = lines.data32S; // N lines x 4, whatever the Mat shape
  for (let k = 0; k + 3 < ld.length; k += 4) L.push([ld[k], ld[k + 1], ld[k + 2], ld[k + 3]]);
  [b, e, lines].forEach((m) => m.delete());
  const tol = Math.max(3, 0.03 * torso), maxSin = Math.sin(BAR_MAX_TILT * Math.PI / 180);
  let best = null, bestLen = 1.5 * torso; // at least this long in all
  for (const [x1, y1, x2, y2] of L) {
    const len = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / len, uy = (y2 - y1) / len;
    if (Math.abs(uy) > maxSin) continue;
    const nx = -uy, ny = ux, off = (x, y) => Math.abs((x - x1) * nx + (y - y1) * ny);
    if (Math.min(...hands.map(([hx, hy]) => off(hx, hy))) > 0.35 * torso) continue;
    let tot = 0;
    for (const [a1, b1, a2, b2] of L) if (off(a1, b1) < tol && off(a2, b2) < tol) tot += Math.hypot(a2 - a1, b2 - b1);
    if (tot > bestLen) { bestLen = tot; best = { p0: [x1, y1], u: [ux, uy] }; }
  }
  return best;
}

// Circle search with the centre on the line p0 + t*u: each edge point votes for the centres
// and radii it could be on the rim of, if its edge faces that centre. Up to 6
// [coverage 0-1, x, y, r], best first.
export function circlesOnLine(cv, gray, p0, u, torso, step = 3) {
  const [ux, uy] = u, nx = -uy, ny = ux;
  const g = new cv.Mat(), gf = new cv.Mat(), gx = new cv.Mat(), gy = new cv.Mat(), e = new cv.Mat();
  cv.GaussianBlur(gray, g, new cv.Size(5, 5), 0);
  g.convertTo(gf, cv.CV_32F);
  cv.Sobel(gf, gx, cv.CV_32F, 1, 0); cv.Sobel(gf, gy, cv.CV_32F, 0, 1);
  cv.Canny(g, e, 40, 120);
  const W = e.cols, H = e.rows, ed = e.data, GX = gx.data32F, GY = gy.data32F;
  const rmin = 0.3 * torso, rmax = 1.2 * torso;
  const T = [], S = [], GT = [], GS = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!ed[y * W + x]) continue;
    const t = (x - p0[0]) * ux + (y - p0[1]) * uy, s = (x - p0[0]) * nx + (y - p0[1]) * ny;
    if (Math.abs(s) >= rmax || Math.abs(s) <= 0.15 * rmin) continue; // not the bar's own edges
    const a = GX[y * W + x], c = GY[y * W + x];
    T.push(t); S.push(s); GT.push(a * ux + c * uy); GS.push(a * nx + c * ny);
  }
  [g, gf, gx, gy, e].forEach((m) => m.delete());
  if (T.length < 20) return [];
  let tmin = Infinity, tmax = -Infinity;
  for (const t of T) { if (t < tmin) tmin = t; if (t > tmax) tmax = t; }
  const nt = Math.floor((tmax - tmin) / step) + 2, nr = Math.floor((rmax - rmin) / step);
  const acc = new Float64Array(nt * nr), cell = new Uint8Array(nr * 64);
  for (let k = 0; k < nt; k++) {
    const t0 = tmin + k * step;
    cell.fill(0);
    for (let q = 0; q < T.length; q++) {
      const dt = T[q] - t0, s = S[q], r = Math.hypot(dt, s);
      if (r < rmin || r >= rmin + nr * step) continue;
      const gm = Math.hypot(GT[q], GS[q]) + 1e-6;
      if (Math.abs(dt * GT[q] + s * GS[q]) / (r * gm) <= 0.85) continue; // edge must face the centre
      // each of 64 directions counts once, so one long straight edge can't fake a circle
      const rb = Math.floor((r - rmin) / step), ab = ((Math.floor((Math.atan2(s, dt) + Math.PI) / (2 * Math.PI) * 64) % 64) + 64) % 64;
      cell[rb * 64 + ab] = 1;
    }
    // a rim may wander one size step (a plate seen at an angle is a slight oval)
    for (let j = 0; j < nr; j++) {
      let c = 0;
      for (let a = 0; a < 64; a++) if (cell[j * 64 + a] || (j > 0 && cell[(j - 1) * 64 + a]) || (j < nr - 1 && cell[(j + 1) * 64 + a])) c++;
      acc[k * nr + j] = c / 64;
    }
  }
  const out = [];
  for (let n = 0; n < 6; n++) {
    let bi = 0;
    for (let q = 1; q < acc.length; q++) if (acc[q] > acc[bi]) bi = q;
    if (acc[bi] < 0.3) break;
    const k = Math.floor(bi / nr), j = bi % nr, r = rmin + j * step, t0 = tmin + k * step;
    out.push([acc[bi], p0[0] + t0 * ux, p0[1] + t0 * uy, r]);
    const kk = Math.floor(0.6 * r / step);
    for (let a = Math.max(0, k - kk); a <= Math.min(nt - 1, k + kk); a++) for (let b = 0; b < nr; b++) acc[a * nr + b] = 0;
  }
  return out;
}

// The near plate, found along the bar. frames: [{ gray (unblurred Mat), hands }]. null when
// the bar isn't seen as a line in enough frames (a straight side view, where it points at
// the camera).
export async function findSeedOnBar(cv, frames, torso, onStep = () => {}) {
  const found = [];
  for (const f of frames) {
    const line = barLine(cv, f.gray, f.hands, torso);
    if (line) {
      if (line.u[0] < 0) line.u = [-line.u[0], -line.u[1]];
      found.push({ f, a: Math.atan2(line.u[1], line.u[0]) * 180 / Math.PI, ...line });
    }
  }
  if (found.length < 4) return null;
  // the bar's angle: the one most frames agree on (others caught a leg or the floor)
  const votes = found.map((x) => found.filter((y) => Math.abs(y.a - x.a) < 6).length);
  const vmax = Math.max(...votes);
  if (vmax < Math.max(4, 0.25 * found.length)) return null;
  const a0 = found[votes.indexOf(vmax)].a;
  const picks = [], use = found.filter((x) => Math.abs(x.a - a0) < 6);
  for (let k = 0; k < use.length; k++) {
    const { f, p0, u } = use[k];
    const cs = circlesOnLine(cv, f.gray, p0, u, torso);
    onStep((k + 1) / use.length);
    await new Promise((res) => setTimeout(res, 0));
    if (!cs.length) continue;
    // the plates at both ends are about equally complete; the near one looks bigger
    const top = Math.max(...cs.map((c) => c[0]));
    const near = cs.filter((c) => c[0] >= 0.9 * top).reduce((a, b) => (b[3] > a[3] ? b : a));
    picks.push(near.slice(1));
  }
  if (picks.length < 3) return null;
  // the same plate in most frames: the bar moves up and down through the lift, so match the
  // picks by sideways position and size, not height
  const sup = picks.map(([x, , r]) => picks.filter((q) => Math.abs(q[0] - x) < 0.3 * r && Math.abs(q[2] - r) < 0.15 * r));
  const best = sup.reduce((a, b) => (b.length > a.length ? b : a));
  if (best.length < Math.max(3, 0.4 * picks.length)) return null;
  const v = best.map((q) => q[2]).sort((a, b) => a - b);
  const r = v.length % 2 ? v[v.length >> 1] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  // where it is first seen (picks are in frame order), nearest where tracking starts
  return [best[0][0], best[0][1], r];
}

// The plate the user pointed at: of the circles around (tx, ty) in this frame (gray:
// median-blurred Mat, mag: its gradient magnitude), the one with the most complete edge,
// nearer centres preferred. null if no circle is there (formcheck/bar.py tap_seed).
export function tapSeed(cv, gray, mag, tx, ty) {
  const h = Math.min(gray.rows, gray.cols);
  for (const p2 of [30, 22]) {
    let best = null, bestS = 0;
    for (const [x, y, r] of hough(cv, gray, 0.04 * h, 0.35 * h, 0.04 * h, p2)) {
      const d = Math.hypot(x - tx, y - ty);
      if (d > 0.6 * r) continue;
      const s = ringCoverage(mag, x, y, r) / (1 + d / r);
      if (s > bestS) { bestS = s; best = [x, y, r]; }
    }
    if (best) return best;
  }
  return null;
}

// distance from (x, y) to the nearest of several points ([[x, y], ...], e.g. both wrists)
function nearDist(x, y, pts) {
  if (!pts) return null;
  const list = Array.isArray(pts[0]) ? pts : [pts];
  let best = null;
  for (const p of list) if (p && Number.isFinite(p[0]) && Number.isFinite(p[1])) {
    const d = Math.hypot(x - p[0], y - p[1]);
    if (best === null || d < best) best = d;
  }
  return best;
}

export function relocate(cv, gray, mag, r, near) {
  let best = null, bestS = 0;
  for (const [x, y, cr] of hough(cv, gray, 0.85 * r, 1.15 * r, r, 25)) {
    const cov = ringCoverage(mag, x, y, cr);
    if (cov < 0.5) continue;
    let sc = cov;
    const dn = nearDist(x, y, near);
    if (dn !== null) {
      const d = dn / r;
      if (d > MAX_HAND_DIST) continue;
      sc /= 1 + d;
    }
    if (sc > bestS) { bestS = sc; best = [x, y, cr]; }
  }
  return best;
}

// Measure the plate's outer edge along 64 rays (Hough radii run ~5% small).
function edgeRadius(cv, grayRaw, x, y, r0) {
  const g = new cv.Mat();
  cv.GaussianBlur(grayRaw, g, new cv.Size(3, 3), 0);
  const img = { data: g.data, w: g.cols, h: g.rows };
  const best = [];
  for (let k = 0; k < 64; k++) {
    const th = (2 * Math.PI * k) / 64, c = Math.cos(th), s = Math.sin(th);
    const prof = [];
    for (let q = 0; q < 80; q++) { const rr = r0 * (0.8 + 0.4 * q / 79); prof.push(bilinear(img, x + c * rr, y + s * rr)); }
    if (prof.some((v) => !Number.isFinite(v))) continue;
    const grad = prof.slice(1).map((v, q) => Math.abs(v - prof[q]));
    const mx = Math.max(...grad);
    let last = 0;
    grad.forEach((v, q) => { if (v >= 0.5 * mx) last = q; });
    best.push(r0 * (0.8 + 0.4 * (last + 0.5) / 79));
  }
  g.delete();
  if (best.length < 16) return null;
  best.sort((a, b) => a - b);
  return best[best.length >> 1];
}

export class PlateTracker {
  constructor(cv, seed, fps, n) {
    Object.assign(this, { cv, seed, fps });
    [this.px, this.py, this.pr] = seed;
    this.miss = 0; this.lost = true;
    this.relocateAfter = Math.max(3, Math.floor(0.5 * fps));
    this.xs = new Float64Array(n).fill(NaN); this.ys = new Float64Array(n).fill(NaN); this.rs = new Float64Array(n).fill(NaN);
    this.edge = []; this.edgeHough = []; this.found = 0;
    this.seg = new Int32Array(n).fill(-1); this.curSeg = -1; // stretch of tracking per frame
    this.lastI = -1e9; // last frame the plate was found in
    this.strayedOut = false; // lost because the tracked circle left the hands
    this.hd = new Float64Array(n).fill(NaN); // distance from the tracked circle to the nearest wrist
  }

  // gray: median-blurred Mat; raw: unblurred gray; magFn: () => gradient magnitude
  // (only computed when a full-frame search is needed); hint: [x, y] near which the
  // plate should be (the lifter's hands)
  step(i, gray, raw, magFn, hint) {
    const { cv } = this;
    if (this.lost || this.miss >= this.relocateAfter) {
      // first search: near the seed (a median over the whole clip); within a second of
      // losing it in a miss: where it was last seen (the far hand can be by another
      // circle); otherwise near the hands, or where it was last seen
      const useHint = hint && nearDist(0, 0, hint) !== null;
      const near = this.curSeg < 0 ? [this.seed[0], this.seed[1]]
        : (i - this.lastI <= this.fps && !this.strayedOut) || !useHint ? [this.px, this.py] : hint;
      const f = relocate(cv, gray, magFn(), this.pr, near);
      if (!f) { this.miss++; return; }
      [this.px, this.py] = f; this.lost = false; this.miss = 0; this.curSeg++;
    }
    // how far the plate can move in the image in one frame: the bar moves at most ~3 m/s
    // (13 plate radii per second), and a camera following the lifter adds its own motion,
    // so allow about twice that
    const pr = this.pr, win = pr * (Math.max(0.8, 30 / this.fps) + 0.5 * Math.min(this.miss, 6));
    const sr = this.seed[2], lo = Math.max(0.85 * pr, 0.8 * sr), hi = Math.min(1.15 * pr, 1.2 * sr);
    const x0 = Math.max(0, Math.floor(this.px - win - pr)), y0 = Math.max(0, Math.floor(this.py - win - pr));
    const x1 = Math.min(gray.cols, Math.floor(this.px + win + pr)), y1 = Math.min(gray.rows, Math.floor(this.py + win + pr));
    if (x1 - x0 < 8 || y1 - y0 < 8) { this.miss++; this.lost = true; return; }
    const roi = gray.roi(new cv.Rect(x0, y0, x1 - x0, y1 - y0));
    let best = null;
    for (const p2 of [40, 30, 22]) {
      const cs = hough(cv, roi, lo, hi, pr, p2);
      if (cs.length) {
        cs.sort((a, b) => Math.hypot(a[0] + x0 - this.px, a[1] + y0 - this.py) - Math.hypot(b[0] + x0 - this.px, b[1] + y0 - this.py));
        best = cs[0]; break;
      }
    }
    roi.delete();
    if (best) {
      const cx = best[0] + x0, cy = best[1] + y0, cr = best[2];
      const dh = nearDist(cx, cy, hint);
      const strayed = dh !== null && dh > MAX_HAND_DIST * pr;
      if (strayed) this.lost = this.strayedOut = true;
      else if (Math.hypot(cx - this.px, cy - this.py) <= win) {
        this.xs[i] = cx; this.ys[i] = cy; this.rs[i] = cr; this.seg[i] = this.curSeg;
        if (dh !== null) this.hd[i] = dh;
        this.px = cx; this.py = cy; this.lastI = i; this.strayedOut = false;
        this.pr = Math.min(1.2 * sr, Math.max(0.8 * sr, 0.8 * this.pr + 0.2 * cr));
        this.miss = 0; this.found++;
        if (this.edge.length < 15 && this.found % 8 === 1) {
          const e = edgeRadius(cv, raw, cx, cy, cr);
          if (e) { this.edge.push(e); this.edgeHough.push(cr); }
        }
        return;
      }
    }
    this.miss++;
  }

  // After a full-frame search the tracker may pick up a different circle. Where one stretch
  // of tracking ends and the next starts further away than the bar could have moved in the
  // time between, one may be the wrong circle: drop the one that stays clearly further from
  // the hands (if both stay as close, the camera moved: keep both); without hand positions,
  // drop the shorter. (Port of bar.drop_inconsistent_segments.)
  dropInconsistentSegments() {
    const { xs, ys, rs, seg, fps, hd } = this, r = this.pr;
    const hand = (id) => {
      const v = []; for (let i = 0; i < seg.length; i++) if (seg[i] === id && isFinite(hd[i])) v.push(hd[i]);
      if (!v.length) return NaN;
      v.sort((a, b) => a - b);
      const m = v.length >> 1;
      return (v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2) / r;
    };
    const kept = new Set();
    for (;;) {
      const spans = new Map();
      for (let i = 0; i < seg.length; i++) if (seg[i] >= 0) {
        const s = spans.get(seg[i]); if (s) { s.last = i; s.n++; } else spans.set(seg[i], { id: seg[i], first: i, last: i, n: 1 });
      }
      const list = [...spans.values()].sort((a, b) => a.first - b.first);
      let changed = false;
      for (let k = 0; k + 1 < list.length; k++) {
        const a = list[k], b = list[k + 1];
        const jump = Math.hypot(xs[b.first] - xs[a.last], ys[b.first] - ys[a.last]);
        if (jump > r * (0.5 + 4 * (b.first - a.last) / fps) && !kept.has(`${a.id},${b.id}`)) {
          const ha = hand(a.id), hb = hand(b.id);
          let drop;
          if (isFinite(ha) && isFinite(hb)) {
            if (Math.max(ha, hb) < 0.8 || Math.max(ha, hb) < 1.5 * Math.min(ha, hb)) { kept.add(`${a.id},${b.id}`); continue; }
            drop = ha > hb ? a.id : b.id;
          } else drop = a.n < b.n ? a.id : b.id;
          for (let i = 0; i < seg.length; i++) if (seg[i] === drop) { xs[i] = ys[i] = rs[i] = NaN; seg[i] = -1; }
          changed = true; break;
        }
      }
      if (!changed) return;
    }
  }

  // per-frame radius with the Hough bias corrected by the measured outer edge
  result() {
    this.dropInconsistentSegments();
    let rs = this.rs;
    if (this.edge.length) {
      const ratio = this.edge.reduce((a, b, k) => a + b / this.edgeHough[k], 0) / this.edge.length;
      rs = Float64Array.from(rs, (v) => v * ratio);
    }
    // the seed radius is a median over the whole clip: keep the final size close to it
    // (an edge measured much further out is the rack or another plate)
    const fin = Array.from(rs).filter(Number.isFinite).sort((a, b) => a - b);
    if (fin.length) {
      const med = fin[fin.length >> 1], sr = this.seed[2];
      const target = Math.min(1.12 * sr, Math.max(0.95 * sr, med));
      rs = Float64Array.from(rs, (v) => v * target / med);
    }
    return { xs: this.xs, ys: this.ys, rs };
  }
}

// ---- camera motion ---------------------------------------------------------

// Least-squares similarity (x' = a x - b y + tx, y' = b x + a y + ty) from point pairs.
function fitSimilarity(P, Q) {
  let n = P.length, sx = 0, sy = 0, qx = 0, qy = 0;
  for (let k = 0; k < n; k++) { sx += P[k][0]; sy += P[k][1]; qx += Q[k][0]; qy += Q[k][1]; }
  sx /= n; sy /= n; qx /= n; qy /= n;
  let sab = 0, sbb = 0, den = 0;
  for (let k = 0; k < n; k++) {
    const px = P[k][0] - sx, py = P[k][1] - sy, ux = Q[k][0] - qx, uy = Q[k][1] - qy;
    sab += px * ux + py * uy; sbb += px * uy - py * ux; den += px * px + py * py;
  }
  if (!den) return null;
  const a = sab / den, b = sbb / den;
  return [a, b, qx - (a * sx - b * sy), qy - (b * sx + a * sy)];
}

function ransacSimilarity(P, Q, thr = 2.0, iters = 200) {
  const n = P.length;
  let bestIn = null;
  for (let it = 0; it < iters; it++) {
    const i = Math.floor(Math.random() * n); let j = Math.floor(Math.random() * n);
    if (i === j) continue;
    const M = fitSimilarity([P[i], P[j]], [Q[i], Q[j]]);
    if (!M) continue;
    const [a, b, tx, ty] = M, inl = [];
    for (let k = 0; k < n; k++) {
      const x = a * P[k][0] - b * P[k][1] + tx, y = b * P[k][0] + a * P[k][1] + ty;
      if (Math.hypot(x - Q[k][0], y - Q[k][1]) < thr) inl.push(k);
    }
    if (!bestIn || inl.length > bestIn.length) bestIn = inl;
  }
  if (!bestIn || bestIn.length < 3) return null;
  const M = fitSimilarity(bestIn.map((k) => P[k]), bestIn.map((k) => Q[k]));
  return M ? { M, inliers: bestIn } : null;
}

// Shi-Tomasi corners (what cv.goodFeaturesToTrack does; not in this OpenCV.js build):
// min-eigenvalue map, keep local maxima above quality * max, greedily take the
// strongest with at least minDist between them. Returns a CV_32FC2 Mat (caller deletes).
function goodFeatures(cv, gray, maxCorners, quality, minDist, mask) {
  const eig = new cv.Mat(), dil = new cv.Mat();
  cv.cornerMinEigenVal(gray, eig, 3, 3);
  cv.dilate(eig, dil, cv.Mat.ones(3, 3, cv.CV_8U));
  const E = eig.data32F, D = dil.data32F, M = mask ? mask.data : null, w = gray.cols, h = gray.rows;
  let mx = 0;
  for (let k = 0; k < E.length; k++) if (E[k] > mx) mx = E[k];
  const thr = quality * mx, cand = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const k = y * w + x;
    if (E[k] > thr && E[k] === D[k] && (!M || M[k])) cand.push(k);
  }
  eig.delete(); dil.delete();
  cand.sort((a, b) => E[b] - E[a]);
  const cell = Math.max(1, minDist), gw = Math.ceil(w / cell), grid = new Map(), pts = [];
  for (const k of cand) {
    if (pts.length >= 2 * maxCorners) break;
    const x = k % w, y = (k / w) | 0, gx = (x / cell) | 0, gy = (y / cell) | 0;
    let ok = true;
    for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -1; dx <= 1 && ok; dx++) {
      const q = grid.get((gy + dy) * gw + gx + dx);
      if (q && q.some(([px, py]) => (px - x) ** 2 + (py - y) ** 2 < minDist * minDist)) ok = false;
    }
    if (!ok) continue;
    const key = gy * gw + gx;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push([x, y]);
    pts.push(x, y);
    if (pts.length >= 2 * maxCorners) break;
  }
  return cv.matFromArray(pts.length / 2, 1, cv.CV_32FC2, pts);
}

const matMul = (A, B) => [ // 3x3 as [a,b,c,d,e,f,0,0,1] rows of 2x3
  A[0] * B[0] + A[1] * B[3], A[0] * B[1] + A[1] * B[4], A[0] * B[2] + A[1] * B[5] + A[2],
  A[3] * B[0] + A[4] * B[3], A[3] * B[1] + A[4] * B[4], A[3] * B[2] + A[4] * B[5] + A[5],
];

export class CameraTracker {
  // scale: processing px -> camera-estimation px (smaller image is faster)
  constructor(cv, n, scale) {
    Object.assign(this, { cv, scale });
    this.toRef = new Float64Array(n * 6);
    for (let i = 0; i < n; i++) this.toRef.set([1, 0, 0, 0, 1, 0], i * 6);
    this.inliers = new Int32Array(n);
    this.acc = [1, 0, 0, 0, 1, 0];
    this.prev = null;
  }

  step(i, grayFull, box, plate) {
    const { cv, scale: s } = this;
    const g = new cv.Mat();
    cv.resize(grayFull, g, new cv.Size(Math.round(grayFull.cols * s), Math.round(grayFull.rows * s)));
    const mask = new cv.Mat(g.rows, g.cols, cv.CV_8U, new cv.Scalar(255));
    if (box && box.every(Number.isFinite)) cv.rectangle(mask, new cv.Point(box[0] * s, box[1] * s), new cv.Point(box[2] * s, box[3] * s), new cv.Scalar(0), -1);
    if (plate && plate.every(Number.isFinite)) cv.circle(mask, new cv.Point(plate[0] * s, plate[1] * s), plate[2] * s * 1.3, new cv.Scalar(0), -1);
    let M = null;
    if (this.prev) {
      const { g: pg, mask: pm } = this.prev;
      const pts = goodFeatures(cv, pg, 400, 0.01, 8, pm);
      if (pts.rows >= 12) {
        const nxt = new cv.Mat(), st = new cv.Mat(), err = new cv.Mat();
        cv.calcOpticalFlowPyrLK(pg, g, pts, nxt, st, err, new cv.Size(21, 21), 3);
        const P = [], Q = [];
        for (let k = 0; k < pts.rows; k++) if (st.data[k] === 1) {
          P.push([nxt.data32F[2 * k], nxt.data32F[2 * k + 1]]); // current frame
          Q.push([pts.data32F[2 * k], pts.data32F[2 * k + 1]]); // previous frame
        }
        if (P.length >= 12) {
          const r = ransacSimilarity(P, Q);
          if (r) {
            const qs = r.inliers.map((k) => Q[k]);
            const std = (c) => { const m = qs.reduce((a, q) => a + q[c], 0) / qs.length;
              return Math.sqrt(qs.reduce((a, q) => a + (q[c] - m) ** 2, 0) / qs.length); };
            if (r.inliers.length >= 30 && Math.min(std(0), std(1)) > 0.08 * Math.min(g.rows, g.cols)) {
              const [a, b, tx, ty] = r.M;
              M = [a, -b, tx / s, b, a, ty / s]; // back to processing px
              this.inliers[i] = r.inliers.length;
            }
          }
        }
        [nxt, st, err].forEach((x) => x.delete());
      }
      pts.delete();
      this.prev.g.delete(); this.prev.mask.delete();
    }
    if (M) this.acc = matMul(this.acc, M);
    this.toRef.set(this.acc, i * 6);
    this.prev = { g, mask };
  }

  finish() { if (this.prev) { this.prev.g.delete(); this.prev.mask.delete(); this.prev = null; } }

  scaleAt(i) { const A = this.toRef.subarray(i * 6, i * 6 + 6); return Math.sqrt(Math.abs(A[0] * A[4] - A[1] * A[3])); }

  apply(i, x, y) { const A = this.toRef.subarray(i * 6, i * 6 + 6); return [A[0] * x + A[1] * y + A[2], A[3] * x + A[4] * y + A[5]]; }

  inverse(i, x, y) {
    const A = this.toRef.subarray(i * 6, i * 6 + 6), det = A[0] * A[4] - A[1] * A[3];
    const u = x - A[2], v = y - A[5];
    return [(A[4] * u - A[1] * v) / det, (-A[3] * u + A[0] * v) / det];
  }

  magnitude(w, h) {
    const n = this.inliers.length, c0 = this.apply(0, w / 2, h / 2);
    let shift = 0, smin = Infinity, smax = 0;
    for (let i = 0; i < n; i++) {
      const c = this.apply(i, w / 2, h / 2);
      shift = Math.max(shift, Math.hypot(c[0] - c0[0], c[1] - c0[1]));
      const s = this.scaleAt(i); smin = Math.min(smin, s); smax = Math.max(smax, s);
    }
    return { max_shift_px: shift, zoom_range: smax / smin };
  }
}

// ---- following the end of the bar (an empty bar, or no plate in view) ----------------
// (port of BarEndTracker in formcheck/bar.py.) The user taps the end of the bar (the sleeve
// tip nearest the camera) in the first frame. It is followed by template matching against
// two templates, the tapped one and the last good match (the sleeve changes look as the bar
// tilts and moves), in a window around where it was heading. Sizes are fractions of the
// frame's long side, so this matches the desktop version on bigger frames.
const END_PATCH = 0.022, END_SEARCH = 3.0, END_MAX_SEARCH = 8.0, END_ACCEPT = 0.5, END_UPDATE = 0.7;

export class BarEndTracker {
  constructor(cv, x, y, w, h, n) {
    Object.assign(this, { cv });
    this.h = Math.max(6, Math.round(END_PATCH * Math.max(w, h)));
    this.pos = [x, y]; this.vel = [0, 0]; this.misses = 0;
    this.t0 = this.tl = null;
    this.xs = new Float64Array(n).fill(NaN); this.ys = new Float64Array(n).fill(NaN);
  }

  patch(g, x, y) {
    const h = this.h; x = Math.round(x); y = Math.round(y);
    if (x - h < 0 || y - h < 0 || x + h + 1 > g.cols || y + h + 1 > g.rows) return null;
    return g.roi(new this.cv.Rect(x - h, y - h, 2 * h + 1, 2 * h + 1)).clone();
  }

  // g: grayscale frame (CV_8U); records and returns [x, y, score] (NaN when not found)
  step(i, g) {
    const { cv, h } = this;
    if (!this.t0) {
      const x = Math.min(Math.max(this.pos[0], h), g.cols - h - 1), y = Math.min(Math.max(this.pos[1], h), g.rows - h - 1);
      this.t0 = this.patch(g, x, y); this.tl = this.t0.clone();
      this.pos = [x, y];
      this.xs[i] = x; this.ys[i] = y;
      return [x, y, 1];
    }
    const px = this.pos[0] + this.vel[0], py = this.pos[1] + this.vel[1];
    const s = Math.round(h * Math.min(END_MAX_SEARCH, END_SEARCH * (1 + 0.5 * this.misses)));
    const x0 = Math.max(0, Math.round(px) - s - h), y0 = Math.max(0, Math.round(py) - s - h);
    const x1 = Math.min(g.cols, Math.round(px) + s + h + 1), y1 = Math.min(g.rows, Math.round(py) + s + h + 1);
    let score = -1, at = null;
    if (y1 - y0 > 2 * h + 1 && x1 - x0 > 2 * h + 1) {
      const win = g.roi(new cv.Rect(x0, y0, x1 - x0, y1 - y0)), r = new cv.Mat();
      for (const t of [this.t0, this.tl]) {
        cv.matchTemplate(win, t, r, cv.TM_CCOEFF_NORMED);
        const m = cv.minMaxLoc(r);
        if (m.maxVal > score) { score = m.maxVal; at = [x0 + m.maxLoc.x + h, y0 + m.maxLoc.y + h]; }
      }
      win.delete(); r.delete();
    }
    if (!at || score < END_ACCEPT) {
      this.misses++;
      this.vel = [0.5 * this.vel[0], 0.5 * this.vel[1]];
      return [NaN, NaN, Math.max(score, 0)];
    }
    const k = 1 + this.misses;
    this.vel = [0.5 * (at[0] - this.pos[0]) / k, 0.5 * (at[1] - this.pos[1]) / k];
    this.pos = at; this.misses = 0;
    if (score >= END_UPDATE) {
      const p = this.patch(g, at[0], at[1]);
      if (p) { this.tl.delete(); this.tl = p; }
    }
    this.xs[i] = at[0]; this.ys[i] = at[1];
    return [at[0], at[1], score];
  }

  finish() { if (this.t0) { this.t0.delete(); this.tl.delete(); this.t0 = this.tl = null; } }
}
