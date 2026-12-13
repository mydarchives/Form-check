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
