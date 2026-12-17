// Drawing the analysis. One renderer is used for the on-screen player and for the
// exported video, so both always match:
//   drawAnnotations(): skeleton, numbered joint markers, mid-foot line, bar path
//   Panel (panel.js):  the live analysis panel
import { Panel, liveAngles } from "./panel.js";
import { SIDE } from "./metrics.js";
import { C, badge, glow, noGlow, rgba, scoreColor } from "./theme.js";

const SKELETON = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31], [24, 26], [26, 28], [28, 30], [30, 32], [28, 32]];
const fin = Number.isFinite;
export const ACCENT = C.accent, CYAN = C.cyan;
export { scoreColor };

export function frameIndex(result, t) {
  return Math.min(result.frames - 1, Math.max(0, Math.floor(t * result.fps)));
}

export function repAt(result, i) {
  return result.reps.findIndex((r) => i >= r.start && i <= r.end);
}

export function toFrame(o, i, x, y) {
  const A = o.toRef;
  if (!A) return [x, y];
  const a = A.subarray(i * 6, i * 6 + 6), det = a[0] * a[4] - a[1] * a[3], u = x - a[2], v = y - a[5];
  return [(a[4] * u - a[1] * v) / det, (-a[3] * u + a[0] * v) / det];
}

// ctx is already transformed so that 1 unit = 1 processing pixel; lw = 1 screen px in those units
export function drawAnnotations(ctx, result, i, lw) {
  const o = result._overlay, P = o.poseDraw;
  ctx.save();
  ctx.lineCap = "round"; ctx.lineJoin = "round";
  // mid-foot line: a dotted plumb line with a small diamond on the floor
  if (fin(o.midfoot)) {
    const a = toFrame(o, i, o.midfoot, 0), b = toFrame(o, i, o.midfoot, result.h);
    ctx.setLineDash([2 * lw, 7 * lw]); ctx.strokeStyle = rgba(C.violet, 0.85); ctx.lineWidth = 2 * lw;
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.setLineDash([]);
  }
  // skeleton: soft cyan halo under a crisp bright core
  if (P && fin(P.xy[i * 66])) {
    const k = i * 66;
    const bones = () => {
      ctx.beginPath();
      for (const [a, b] of SKELETON) {
        if (!fin(P.xy[k + 2 * a]) || !fin(P.xy[k + 2 * b])) continue;
        ctx.moveTo(P.xy[k + 2 * a], P.xy[k + 2 * a + 1]); ctx.lineTo(P.xy[k + 2 * b], P.xy[k + 2 * b + 1]);
      }
    };
    bones(); ctx.strokeStyle = rgba(C.cyan, 0.22); ctx.lineWidth = 10 * lw; ctx.stroke();
    ctx.strokeStyle = rgba(C.cyan, 0.45); ctx.lineWidth = 5 * lw; ctx.stroke();
    ctx.strokeStyle = "rgba(235,252,255,0.95)"; ctx.lineWidth = 1.8 * lw; ctx.stroke();
    for (let j = 11; j < 33; j++) {
      const x = P.xy[k + 2 * j], y = P.xy[k + 2 * j + 1];
      if (!fin(x)) continue;
      const big = j <= 28; // hands and feet get a smaller node
      ctx.fillStyle = "rgba(4,10,20,0.9)"; ctx.beginPath(); ctx.arc(x, y, (big ? 5 : 3.5) * lw, 0, 7); ctx.fill();
      ctx.strokeStyle = C.cyan; ctx.lineWidth = 1.6 * lw; ctx.stroke();
      ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(x, y, 1.4 * lw, 0, 7); ctx.fill();
    }
  }
  // bar path for this rep (or the last 2 s): a trail that fades out behind the bar
  const k = repAt(result, i), lo = k >= 0 ? result.reps[k].start : Math.max(0, i - 2 * result.fps);
  const X = o.dx || o.x, Y = o.dy || o.y; // drawn where the bar is in the picture
  const pts = [];
  for (let j = lo; j <= i; j++) if (fin(X[j]) && fin(Y[j])) pts.push(toFrame(o, i, X[j], Y[j]));
  if (pts.length > 1) {
    ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
    for (const p of pts) ctx.lineTo(p[0], p[1]);
    ctx.strokeStyle = rgba(C.accent, 0.16); ctx.lineWidth = 13 * lw; ctx.stroke();
    ctx.lineWidth = 3.5 * lw;
    for (let n = 1; n < pts.length; n++) {
      ctx.strokeStyle = rgba(C.accent, 0.25 + 0.75 * (n / (pts.length - 1)));
      ctx.beginPath(); ctx.moveTo(pts[n - 1][0], pts[n - 1][1]); ctx.lineTo(pts[n][0], pts[n][1]); ctx.stroke();
    }
  }
  // the bar now: a targeting reticle
  if (fin(X[i])) {
    const [x, y] = toFrame(o, i, X[i], Y[i]), R = 14 * lw;
    ctx.strokeStyle = C.accent; ctx.lineWidth = 2 * lw; ctx.lineCap = "butt";
    for (let q = 0; q < 4; q++) {
      const a0 = q * Math.PI / 2 + 0.25;
      ctx.beginPath(); ctx.arc(x, y, R, a0, a0 + Math.PI / 2 - 0.5); ctx.stroke();
    }
    ctx.beginPath();
    for (const [ux, uy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(x + ux * R * 0.55, y + uy * R * 0.55); ctx.lineTo(x + ux * R * 1.45, y + uy * R * 1.45); }
    ctx.lineWidth = 1.5 * lw; ctx.stroke();
    glow(ctx, C.accent, 12 * lw);
    ctx.fillStyle = C.accent; ctx.beginPath(); ctx.arc(x, y, 4 * lw, 0, 7); ctx.fill();
    noGlow(ctx);
  }
  // numbered markers at the joints the panel reports, joined to the joint by a leader line
  if (P && fin(P.xy[i * 66]) && result.scene.side) {
    const S = SIDE[result.scene.side];
    liveAngles(result).forEach(([, key, joint], n) => {
      const hidden = o.legsHidden && o.legsHidden[i] && ["knee", "hip", "lean"].includes(key);
      const j = S[joint], x = P.xy[i * 66 + 2 * j], y = P.xy[i * 66 + 2 * j + 1];
      if (!fin(x) || hidden) return;
      const r = 11 * lw, dx = 26 * lw, dy = -10 * lw;
      ctx.strokeStyle = rgba(C.accent, 0.8); ctx.lineWidth = 1.2 * lw; ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(x + 5 * lw, y); ctx.lineTo(x + dx - r * 0.9, y + dy * 0.6); ctx.stroke();
      badge(ctx, x + dx, y + dy, r, n + 1, lw);
    });
  }
  ctx.restore();
}

// Fit a w x h image into a box, returning scale and offsets (object-fit: contain).
export function fit(w, h, bw, bh) {
  const s = Math.min(bw / w, bh / h);
  return { s, ox: (bw - w * s) / 2, oy: (bh - h * s) / 2 };
}

// On-screen: annotations over the <video>, panel in its own canvas.
export class Overlay {
  constructor(video, canvas, panelCanvas, result) {
    Object.assign(this, { video, canvas, panelCanvas, r: result });
    this.ctx = canvas.getContext("2d");
    this.panel = new Panel(result);
    this.running = false;
  }

  start() {
    this.running = true;
    const v = this.video;
    const loop = () => {
      if (!this.running) return;
      this.draw();
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(loop); else requestAnimationFrame(loop);
    };
    loop();
    this._redraw = () => this.draw();
    for (const ev of ["seeked", "pause", "loadeddata"]) v.addEventListener(ev, this._redraw);
    window.addEventListener("resize", this._redraw);
  }

  stop() {
    this.running = false;
    if (!this._redraw) return;
    for (const ev of ["seeked", "pause", "loadeddata"]) this.video.removeEventListener(ev, this._redraw);
    window.removeEventListener("resize", this._redraw);
  }

  sizeCanvas(c, w, h) {
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
      c.style.width = w + "px"; c.style.height = h + "px";
    }
    return dpr;
  }

  draw() {
    const { video: v, canvas: c, ctx, r } = this;
    const i = frameIndex(r, v.currentTime);
    const cw = v.clientWidth, ch = v.clientHeight, dpr = this.sizeCanvas(c, cw, ch);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    const { s, ox, oy } = fit(r.w, r.h, cw, ch);
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
    drawAnnotations(ctx, r, i, 1 / s);
    // panel
    const pc = this.panelCanvas, pw = pc.parentElement.clientWidth;
    const ph = this.panel.neededHeight(pw);
    const pd = this.sizeCanvas(pc, pw, ph), pctx = pc.getContext("2d");
    pctx.setTransform(pd, 0, 0, pd, 0, 0);
    this.panel.draw(pctx, i, 0, 0, pw, ph);
  }
}
