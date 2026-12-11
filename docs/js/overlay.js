// Draw the analysis over the playing video: skeleton, bar path, speed, rep status.
const SKELETON = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31], [24, 26], [26, 28], [28, 30], [30, 32], [28, 32]];
const fin = Number.isFinite;

export class Overlay {
  constructor(video, canvas, result) {
    Object.assign(this, { video, canvas, r: result, o: result._overlay });
    this.ctx = canvas.getContext("2d");
    this.repOf = new Int32Array(result.frames).fill(-1);
    result.reps.forEach((rep, k) => { for (let i = rep.start; i <= rep.end; i++) this.repOf[i] = k; });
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
    // redraw on pause / seek too (no new frames are presented then)
    this._onSeek = () => this.draw();
    v.addEventListener("seeked", this._onSeek);
    v.addEventListener("pause", this._onSeek);
  }

  stop() {
    this.running = false;
    if (this._onSeek) { this.video.removeEventListener("seeked", this._onSeek); this.video.removeEventListener("pause", this._onSeek); }
  }

  toFrame(i, x, y) {
    const A = this.o.toRef;
    if (!A) return [x, y];
    const a = A.subarray(i * 6, i * 6 + 6), det = a[0] * a[4] - a[1] * a[3], u = x - a[2], v = y - a[5];
    return [(a[4] * u - a[1] * v) / det, (-a[3] * u + a[0] * v) / det];
  }

  draw() {
    const { video: v, canvas: c, ctx, r, o } = this;
    const dpr = window.devicePixelRatio || 1;
    const cw = v.clientWidth, ch = v.clientHeight;
    if (c.width !== Math.round(cw * dpr) || c.height !== Math.round(ch * dpr)) {
      c.width = Math.round(cw * dpr); c.height = Math.round(ch * dpr);
      c.style.width = cw + "px"; c.style.height = ch + "px";
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    // map processing px -> canvas px (video is letterboxed with object-fit: contain)
    const s0 = Math.min(cw / r.w, ch / r.h), ox = (cw - r.w * s0) / 2, oy = (ch - r.h * s0) / 2;
    ctx.setTransform(dpr * s0, 0, 0, dpr * s0, dpr * ox, dpr * oy);
    const lw = 1 / s0, i = Math.min(r.frames - 1, Math.max(0, Math.floor(v.currentTime * r.fps)));

    // skeleton
    const P = o.poseDraw;
    if (P && fin(P.xy[i * 66])) {
      ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.lineWidth = 3 * lw; ctx.lineCap = "round";
      ctx.beginPath();
      for (const [a, b] of SKELETON) {
        const k = i * 66;
        if (!fin(P.xy[k + 2 * a]) || !fin(P.xy[k + 2 * b])) continue;
        ctx.moveTo(P.xy[k + 2 * a], P.xy[k + 2 * a + 1]); ctx.lineTo(P.xy[k + 2 * b], P.xy[k + 2 * b + 1]);
      }
      ctx.stroke();
      ctx.fillStyle = "#22d3ee";
      for (let j = 11; j < 33; j++) {
        const x = P.xy[i * 66 + 2 * j], y = P.xy[i * 66 + 2 * j + 1];
        if (fin(x)) { ctx.beginPath(); ctx.arc(x, y, 4 * lw, 0, 7); ctx.fill(); }
      }
    }
    // mid-foot line
    if (fin(o.midfoot)) {
      const a = this.toFrame(i, o.midfoot, 0), b = this.toFrame(i, o.midfoot, r.h);
      ctx.setLineDash([10 * lw, 10 * lw]); ctx.strokeStyle = "rgba(255,255,255,0.5)"; ctx.lineWidth = 1.5 * lw;
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.setLineDash([]);
    }
    // bar path for this rep (or the last 2 s)
    const k = this.repOf[i], lo = k >= 0 ? r.reps[k].start : Math.max(0, i - 2 * r.fps);
    ctx.strokeStyle = "#facc15"; ctx.lineWidth = 4 * lw; ctx.lineJoin = "round";
    ctx.beginPath();
    let started = false;
    for (let j = lo; j <= i; j++) {
      if (!fin(o.x[j]) || !fin(o.y[j])) continue;
      const [x, y] = this.toFrame(i, o.x[j], o.y[j]);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();
    if (fin(o.x[i])) {
      const [x, y] = this.toFrame(i, o.x[i], o.y[i]);
      ctx.fillStyle = "#ef4444"; ctx.beginPath(); ctx.arc(x, y, 8 * lw, 0, 7); ctx.fill();
    }

    // HUD (screen space)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const done = r.reps.filter((rep) => i >= rep.end).length;
    const cur = k >= 0 ? k + 1 : done;
    const lines = [[`Rep ${cur}/${r.reps.length}`, "#fff", 18]];
    if (fin(o.vy[i])) lines.push([`${o.vy[i] >= 0 ? "+" : ""}${o.vy[i].toFixed(2)} ${r.speed_unit}`, "#22d3ee", 16]);
    const last = done ? r.reps[done - 1] : null;
    if (last && i - last.end < 1.5 * r.fps) {
      const bad = last.checks.find((ch) => ch.status === "fix" || ch.status === "borderline");
      lines.push([`Rep ${done}: ${last.score ?? "–"}${bad ? " · " + bad.label : ""}`, scoreColor(last.score), 15]);
    }
    let y = 12;
    for (const [t, col, size] of lines) {
      ctx.font = `600 ${size}px system-ui, sans-serif`;
      const wdt = ctx.measureText(t).width;
      ctx.fillStyle = "rgba(0,0,0,0.55)"; ctx.fillRect(8, y, wdt + 14, size + 10);
      ctx.fillStyle = col; ctx.fillText(t, 15, y + size + 1);
      y += size + 14;
    }
  }
}

export const scoreColor = (s) => (s == null ? "#e5e7eb" : s >= 80 ? "#4ade80" : s >= 50 ? "#fbbf24" : "#f87171");
