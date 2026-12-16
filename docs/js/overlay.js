// Drawing the analysis. One renderer is used for the on-screen player and for the
// exported video, so both always match:
//   drawAnnotations(): skeleton, numbered joint markers, mid-foot line, bar path
//   Panel (panel.js):  the live analysis panel
import { Panel, liveAngles } from "./panel.js";
import { SIDE } from "./metrics.js";

const SKELETON = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31], [24, 26], [26, 28], [28, 30], [30, 32], [28, 32]];
const fin = Number.isFinite;
export const ACCENT = "#facc15", CYAN = "#22d3ee";
export const scoreColor = (s) => (s == null ? "#e5e7eb" : s >= 80 ? "#4ade80" : s >= 50 ? "#fbbf24" : "#f87171");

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
  // skeleton
  if (P && fin(P.xy[i * 66])) {
    const k = i * 66;
    ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.lineWidth = 3 * lw; ctx.lineCap = "round";
    ctx.beginPath();
    for (const [a, b] of SKELETON) {
      if (!fin(P.xy[k + 2 * a]) || !fin(P.xy[k + 2 * b])) continue;
      ctx.moveTo(P.xy[k + 2 * a], P.xy[k + 2 * a + 1]); ctx.lineTo(P.xy[k + 2 * b], P.xy[k + 2 * b + 1]);
    }
    ctx.stroke();
    ctx.fillStyle = CYAN;
    for (let j = 11; j < 33; j++) {
      const x = P.xy[k + 2 * j], y = P.xy[k + 2 * j + 1];
      if (fin(x)) { ctx.beginPath(); ctx.arc(x, y, 3.5 * lw, 0, 7); ctx.fill(); }
    }
  }
  // mid-foot line
  if (fin(o.midfoot)) {
    const a = toFrame(o, i, o.midfoot, 0), b = toFrame(o, i, o.midfoot, result.h);
    ctx.setLineDash([10 * lw, 10 * lw]); ctx.strokeStyle = "rgba(255,255,255,0.45)"; ctx.lineWidth = 1.5 * lw;
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.setLineDash([]);
  }
  // bar path for this rep (or the last 2 s)
  const k = repAt(result, i), lo = k >= 0 ? result.reps[k].start : Math.max(0, i - 2 * result.fps);
  ctx.strokeStyle = ACCENT; ctx.lineWidth = 4 * lw; ctx.lineJoin = "round"; ctx.lineCap = "round";
  ctx.beginPath();
  let started = false;
  const X = o.dx || o.x, Y = o.dy || o.y; // drawn where the bar is in the picture
  for (let j = lo; j <= i; j++) {
    if (!fin(X[j]) || !fin(Y[j])) continue;
    const [x, y] = toFrame(o, i, X[j], Y[j]);
    if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
  }
  ctx.stroke();
  if (fin(X[i])) {
    const [x, y] = toFrame(o, i, X[i], Y[i]);
    ctx.fillStyle = "#ef4444"; ctx.beginPath(); ctx.arc(x, y, 7 * lw, 0, 7); ctx.fill();
  }
  // numbered markers at the joints the panel reports
  if (P && fin(P.xy[i * 66]) && result.scene.side) {
    const S = SIDE[result.scene.side];
    liveAngles(result).forEach(([, key, joint], n) => {
      const hidden = o.legsHidden && o.legsHidden[i] && ["knee", "hip", "lean"].includes(key);
      const j = S[joint], x = P.xy[i * 66 + 2 * j], y = P.xy[i * 66 + 2 * j + 1];
      if (!fin(x) || hidden) return;
      const r = 11 * lw, dx = 22 * lw;
      ctx.fillStyle = ACCENT; ctx.beginPath(); ctx.arc(x + dx, y, r, 0, 7); ctx.fill();
      ctx.fillStyle = "#111"; ctx.font = `800 ${13 * lw}px system-ui, sans-serif`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(String(n + 1), x + dx, y + 0.5 * lw);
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
