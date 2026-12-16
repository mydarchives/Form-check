// Phone-format (9:16) layout for the exported video: a compact live panel on top, the
// video zoomed in on the lifter below, a coach tip after each rep, and a summary card
// with how to fix the main faults at the end.
import { drawAnnotations, repAt, toFrame } from "./overlay.js";
import { liveAngles, phase, wrap } from "./panel.js";
import { getLift } from "./lifts.js";
import { fmtGoal, fmtValue } from "./format.js";
import { tipFor } from "./tips.js";

export const STORY_W = 1080, STORY_H = 1920;
const U = STORY_W / 360;              // design units: the frame is 360 x 640
const fin = Number.isFinite;
const BG = "#0b0f14", CARD = "#141b24", LINE = "#243041", TEXT = "#f1f5f9", MUTED = "#94a3b8";
const ACCENT = "#facc15", CYAN = "#22d3ee", PINK = "#f472b6", GREEN = "#4ade80", AMBER = "#fbbf24", RED = "#f87171";
const scoreColor = (s) => (s == null ? MUTED : s >= 80 ? GREEN : s >= 50 ? AMBER : RED);
const STATUS = { "on target": ["✓", GREEN], borderline: ["~", AMBER], fix: ["✗", RED], "n/a": ["·", MUTED] };
const F = (wt, px) => `${wt} ${px * U}px system-ui, -apple-system, "Segoe UI", sans-serif`;

function rrect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function pct(vals, p) {
  const v = vals.filter(fin).sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.max(0, Math.round(p * (v.length - 1))))] : NaN;
}

function ring(ctx, cx, cy, r, score, label) {
  ctx.lineWidth = 5 * U; ctx.lineCap = "round";
  ctx.strokeStyle = LINE; ctx.beginPath(); ctx.arc(cx, cy, r, 0, 2 * Math.PI); ctx.stroke();
  if (score != null) {
    ctx.strokeStyle = scoreColor(score); ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.max(0.01, score / 100)); ctx.stroke();
  }
  ctx.textAlign = "center"; ctx.fillStyle = score == null ? MUTED : TEXT;
  ctx.font = F(900, r / U * 0.78); ctx.fillText(score ?? "–", cx, cy + r * 0.27);
  ctx.fillStyle = MUTED; ctx.font = F(700, 7.5); ctx.fillText(label, cx, cy + r + 11 * U);
  ctx.textAlign = "left";
}

export class Story {
  // layout: "side" = video on the left, live stats on the right; "stack" = stats on top
  constructor(result, video, layout = "side") {
    this.r = result; this.video = video; this.layout = layout;
    const o = result._overlay, k = o.mPerPx || 1;
    const ys = Array.from(o.y).filter(fin).sort((a, b) => a - b);
    const base = o.rest === "top" ? ys[Math.floor(0.03 * (ys.length - 1))] : ys[Math.floor(0.97 * (ys.length - 1))];
    this.travel = Array.from(o.y, (v) => (fin(v) ? (o.rest === "top" ? v - base : base - v) * k * 100 : NaN));
    this.maxTravel = Math.max(10, ...this.travel.filter(fin));
    this.maxSpeed = Math.max(0.3, ...Array.from(o.vy).filter(fin).map(Math.abs));
    // live panel height (fits the checks list); the video fills the rest
    this.panelH = (216 + 14 * getLift(result.lift).checks.length) * U;
    this.vid = layout === "side"
      ? { x: 12 * U, y: 98 * U, w: 196 * U, h: STORY_H - 110 * U }
      : { x: 0, y: this.panelH, w: STORY_W, h: STORY_H - this.panelH };
    this.crop = this.lifterBox();
    this.blur = document.createElement("canvas");  // tiny copy of the frame, upscaled = blurred backdrop
    this.blur.width = 27; this.blur.height = 48;
  }

  // The part of the frame to show: the lifter and the bar over the whole clip, with a
  // margin, widened to the shape of the video area (never past the frame's edges).
  lifterBox() {
    const r = this.r, o = r._overlay, P = o.poseDraw, W = r.w, H = r.h;
    const xs = [], ys = [];
    if (P) for (let i = 0; i < P.n; i += 2) for (let j = 0; j < 33; j++) {
      const x = P.xy[i * 66 + 2 * j], y = P.xy[i * 66 + 2 * j + 1];
      if (fin(x) && fin(y)) { xs.push(x); ys.push(y); }
    }
    let x0 = pct(xs, 0.01), x1 = pct(xs, 0.99), y0 = pct(ys, 0.01), y1 = pct(ys, 0.99);
    // the bar (its trail and dot) stays in view the whole way too
    const X = o.dx || o.x, Y = o.dy || o.y, bx = [], by = [];
    for (let i = 0; i < X.length; i++) if (fin(X[i]) && fin(Y[i])) { const q = toFrame(o, i, X[i], Y[i]); bx.push(q[0]); by.push(q[1]); }
    if (bx.length) {
      x0 = Math.min(fin(x0) ? x0 : Infinity, pct(bx, 0.01)); x1 = Math.max(fin(x1) ? x1 : -Infinity, pct(bx, 0.99));
      y0 = Math.min(fin(y0) ? y0 : Infinity, pct(by, 0.01)); y1 = Math.max(fin(y1) ? y1 : -Infinity, pct(by, 0.99));
    }
    if (!fin(x0) || !fin(y0)) return { x: 0, y: 0, w: W, h: H };
    const plate = r.tracking.plate_radius_px || 0;
    const mx = Math.max(0.18 * (x1 - x0), plate * 1.1, 0.04 * W), my = Math.max(0.12 * (y1 - y0), plate * 1.1, 0.04 * H);
    x0 -= mx; x1 += mx; y0 -= my * 1.5; y1 += my;  // a little more room above the head / bar
    const aspect = this.vid.w / this.vid.h;
    let w = x1 - x0, h = y1 - y0;
    if (w / h < aspect) w = h * aspect; else h = w / aspect;
    w = Math.min(w, W); h = Math.min(h, H);
    const cx = Math.min(Math.max((x0 + x1) / 2, w / 2), W - w / 2), cy = Math.min(Math.max((y0 + y1) / 2, h / 2), H - h / 2);
    return { x: cx - w / 2, y: cy - h / 2, w, h };
  }

  // one frame: i = analysis frame index
  draw(ctx, i) {
    const r = this.r, W = STORY_W, H = STORY_H;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);
    this.drawVideo(ctx, i);
    if (this.layout === "side") { this.drawSide(ctx, i); } else { this.drawPanel(ctx, i); this.drawTip(ctx, i); }
    ctx.fillStyle = "rgba(255,255,255,0.5)"; ctx.font = F(700, 8); ctx.textAlign = "right";
    ctx.fillText("FORM CHECK", W - 10 * U, H - 9 * U); ctx.textAlign = "left";
  }

  drawVideo(ctx, i) {
    const r = this.r, v = this.video, c = this.crop, side = this.layout === "side";
    const { x: bx, y: by, w: bw, h: bhh } = this.vid;
    const s = Math.min(bw / c.w, bhh / c.h);
    const dw = c.w * s, dh = c.h * s, dx = bx + (bw - dw) / 2, dy = by + (bhh - dh) / 2;
    const k = v.videoWidth / r.w;
    ctx.save();
    ctx.beginPath();
    // side layout: the video sits in a rounded frame, as tall as the lifter needs, centred
    if (side) rrect(ctx, dx, dy, dw, dh, 14 * U); else ctx.rect(bx, by, bw, bhh);
    ctx.clip();
    const top = by, bh = bhh;
    if (!side && (dw < STORY_W - 2 || dh < bh - 2)) {
      // fill the sides with a dimmed, blurred copy of the frame
      const b = this.blur, bc = b.getContext("2d");
      bc.drawImage(v, c.x * k, c.y * k, c.w * k, c.h * k, 0, 0, b.width, b.height);
      const cs = Math.max(STORY_W / b.width, bh / b.height);
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
      ctx.drawImage(b, (STORY_W - b.width * cs) / 2, top + (bh - b.height * cs) / 2, b.width * cs, b.height * cs);
      ctx.fillStyle = "rgba(11,15,20,0.55)"; ctx.fillRect(0, top, STORY_W, bh);
    }
    ctx.drawImage(v, c.x * k, c.y * k, c.w * k, c.h * k, dx, dy, dw, dh);
    ctx.setTransform(s, 0, 0, s, dx - c.x * s, dy - c.y * s);
    drawAnnotations(ctx, r, i, 1.6 / s);
    ctx.restore();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (side) return;
    // soft fade from the panel into the video
    const g = ctx.createLinearGradient(0, top, 0, top + 18 * U);
    g.addColorStop(0, "rgba(11,15,20,0.9)"); g.addColorStop(1, "rgba(11,15,20,0)");
    ctx.fillStyle = g; ctx.fillRect(0, top, STORY_W, 18 * U);
  }

  // travel chart with rep shading, speed strip and playhead, in the box x, y, w, h
  drawChart(ctx, x, y, w, h, i, k) {
    const r = this.r, o = r._overlay, N = r.frames, spH = Math.min(14 * U, h * 0.22), chH = h - spH - 4 * U;
    const px = (j) => x + (j / Math.max(1, N - 1)) * w;
    r.reps.forEach((rep, j) => {
      ctx.fillStyle = j === k ? "rgba(250,204,21,0.16)" : "rgba(148,163,184,0.07)";
      ctx.fillRect(px(rep.start), y, px(rep.end) - px(rep.start), h);
    });
    const ty = (v) => y + 4 * U + (v / this.maxTravel) * (chH - 8 * U);
    const line = (from, to, col, width) => {
      ctx.strokeStyle = col; ctx.lineWidth = width * U; ctx.lineJoin = "round"; ctx.beginPath();
      let st = false;
      for (let j = from; j <= to; j++) {
        const v = this.travel[j]; if (!fin(v)) { st = false; continue; }
        if (!st) { ctx.moveTo(px(j), ty(v)); st = true; } else ctx.lineTo(px(j), ty(v));
      }
      ctx.stroke();
    };
    line(0, N - 1, "rgba(34,211,238,0.28)", 1.2);
    line(0, i, CYAN, 2);
    const mid = y + chH + 2 * U + spH / 2;
    for (let j = 0; j <= i; j += Math.max(1, Math.round(N / 120))) {
      const v = o.vy[j]; if (!fin(v)) continue;
      const hgt = (Math.abs(v) / this.maxSpeed) * (spH / 2);
      ctx.fillStyle = v >= 0 ? CYAN : PINK;
      ctx.fillRect(px(j), v >= 0 ? mid - hgt : mid, Math.max(1, w / 120), hgt);
    }
    ctx.strokeStyle = TEXT; ctx.lineWidth = 1.2 * U;
    ctx.beginPath(); ctx.moveTo(px(i), y); ctx.lineTo(px(i), y + h); ctx.stroke();
    if (fin(this.travel[i])) { ctx.fillStyle = TEXT; ctx.beginPath(); ctx.arc(px(i), ty(this.travel[i]), 3 * U, 0, 7); ctx.fill(); }
  }

  // side layout: header across the top, video on the left, live stats in a column on the right
  drawSide(ctx, i) {
    const r = this.r, o = r._overlay, W = STORY_W, pad = 14 * U;
    const { k, label } = phase(r, i);
    // header
    ctx.fillStyle = TEXT; ctx.font = F(900, 22); ctx.fillText(r.liftLabel.toUpperCase(), pad, 32 * U);
    ctx.fillStyle = MUTED; ctx.font = F(600, 11.5);
    ctx.fillText(`${r.weight ? `${r.weight} ${r.unit} · ` : ""}${k >= 0 ? `rep ${k + 1} of ${r.reps.length}` : `${r.reps.length} rep${r.reps.length === 1 ? "" : "s"}`} · ${label}`, pad, 49 * U);
    ring(ctx, W - pad - 24 * U, 36 * U, 21 * U, r.set.mean_score, "SET SCORE");
    const n = r.reps.length, gap = 6 * U, pw = Math.min(58 * U, (W - 2 * pad - 62 * U - gap * (n - 1)) / Math.max(1, n));
    r.reps.forEach((rep, j) => {
      const x = pad + j * (pw + gap), y = 62 * U, done = i >= rep.end, cur = j === k;
      rrect(ctx, x, y, pw, 22 * U, 11 * U);
      ctx.fillStyle = cur ? "rgba(250,204,21,0.15)" : CARD; ctx.fill();
      ctx.lineWidth = (cur ? 2 : 1) * U; ctx.strokeStyle = cur ? ACCENT : LINE; ctx.stroke();
      ctx.fillStyle = MUTED; ctx.font = F(700, 9); ctx.fillText(`R${j + 1}`, x + 8 * U, y + 14.5 * U);
      ctx.textAlign = "right"; ctx.fillStyle = done ? scoreColor(rep.score) : MUTED; ctx.font = F(900, 12);
      ctx.fillText(done ? (rep.score ?? "–") : "…", x + pw - 8 * U, y + 15 * U); ctx.textAlign = "left";
    });

    // right column
    const x = this.vid.x + this.vid.w + 12 * U, cw = W - pad - x;
    let y = 104 * U;
    // speed now
    const v = o.vy[i], moving = fin(v) && Math.abs(v) > 0.12;
    ctx.fillStyle = MUTED; ctx.font = F(700, 8.5); ctx.fillText("SPEED NOW", x, y);
    ctx.fillStyle = TEXT; ctx.font = F(900, 26);
    const vs = fin(v) ? Math.abs(v).toFixed(2) : "0.00";
    ctx.fillText(vs, x, y + 27 * U);
    const vw = ctx.measureText(vs).width;
    ctx.fillStyle = MUTED; ctx.font = F(700, 9); ctx.fillText(r.speed_unit, x + vw + 3 * U, y + 27 * U);
    ctx.fillStyle = !moving ? MUTED : v > 0 ? CYAN : PINK; ctx.font = F(800, 9);
    ctx.textAlign = "right"; ctx.fillText(!moving ? "■ still" : v > 0 ? "▲ up" : "▼ down", x + cw, y); ctx.textAlign = "left";
    y += 44 * U;
    // live angles
    liveAngles(r).slice(0, 3).forEach(([lab, key], j) => {
      const hidden = o.legsHidden && o.legsHidden[i] && ["knee", "hip", "lean"].includes(key);
      const val = o.angles && o.angles[key] ? o.angles[key][i] : NaN;
      ctx.fillStyle = ACCENT; ctx.beginPath(); ctx.arc(x + 6 * U, y - 3.5 * U, 6 * U, 0, 7); ctx.fill();
      ctx.fillStyle = "#111"; ctx.font = F(900, 8); ctx.textAlign = "center"; ctx.fillText(String(j + 1), x + 6 * U, y - 0.6 * U);
      ctx.textAlign = "left"; ctx.fillStyle = TEXT; ctx.font = F(600, 11); ctx.fillText(lab, x + 16 * U, y);
      ctx.textAlign = "right"; ctx.fillStyle = hidden || !fin(val) ? MUTED : ACCENT; ctx.font = F(900, 13);
      ctx.fillText(hidden ? "hidden" : fin(val) ? `${Math.round(val)}°` : "–", x + cw, y); ctx.textAlign = "left";
      y += 17 * U;
    });
    y += 4 * U;
    // chart card
    rrect(ctx, x - 6 * U, y, cw + 12 * U, 84 * U, 10 * U); ctx.fillStyle = CARD; ctx.fill();
    ctx.fillStyle = MUTED; ctx.font = F(700, 8);
    ctx.fillText(getLift(r.lift).signal === "bar" ? "BAR TRAVEL" : "BODY TRAVEL", x, y + 12 * U);
    ctx.textAlign = "right"; ctx.font = F(600, 7.5); ctx.fillText(`${Math.round(this.maxTravel)} cm`, x + cw, y + 12 * U); ctx.textAlign = "left";
    this.drawChart(ctx, x, y + 18 * U, cw, 60 * U, i, k);
    y += 98 * U;

    // checks: label, then goal and result
    const done = r.reps.filter((rep) => i >= rep.end).length, show = k >= 0 ? k : done - 1;
    const rep = show >= 0 ? r.reps[show] : null, finished = rep && i >= rep.end;
    ctx.fillStyle = MUTED; ctx.font = F(700, 8.5);
    ctx.fillText(rep ? `REP ${show + 1} · ${!finished ? "MEASURING…" : rep.score == null ? "NOT SCORED" : `SCORE ${rep.score}`}` : "CHECKS", x, y);
    y += 14 * U;
    for (const c of rep ? rep.checks : getLift(r.lift).checks) {
      const [mark, col] = finished ? STATUS[c.status] : ["·", MUTED];
      ctx.font = F(650, 10);
      const lines = wrap(ctx, c.label, cw - 14 * U).slice(0, 2);
      ctx.fillStyle = col; ctx.font = F(900, 10.5); ctx.fillText(mark, x, y);
      ctx.fillStyle = finished ? TEXT : MUTED; ctx.font = F(650, 10);
      lines.forEach((ln, j) => ctx.fillText(ln, x + 13 * U, y + j * 12 * U));
      y += (lines.length - 1) * 12 * U + 13 * U;
      const goal = `goal ${fmtGoal(c)}`;
      ctx.fillStyle = MUTED; ctx.font = F(500, 8.5); ctx.fillText(goal, x + 13 * U, y);
      if (finished) {
        const gw = ctx.measureText(goal).width, val = c.status === "n/a" ? "not seen" : fmtValue(c.value, c.unit);
        ctx.font = F(800, 10);
        if (x + 13 * U + gw + 6 * U > x + cw - ctx.measureText(val).width) y += 12 * U; // no room: next line
        ctx.textAlign = "right"; ctx.fillStyle = col;
        ctx.fillText(val, x + cw, y); ctx.textAlign = "left";
      }
      y += 16 * U;
    }
    ctx.fillStyle = MUTED; ctx.font = F(500, 7.5);
    ctx.fillText("180° = straight joint", x, y);
    if (getLift(r.lift).checks.some((c) => c.unit === "torso")) { y += 10 * U; ctx.fillText("torso = shoulder-to-hip length", x, y); }
    y += 12 * U;

    // coach tip for ~3 s after each rep, at the bottom of the column
    let tr = null;
    for (const q of r.reps) if (i >= q.end && i < q.end + 3 * r.fps) tr = q;
    if (!tr || (repAt(r, i) >= 0 && r.reps[repAt(r, i)] !== tr)) return;
    const bad = tr.checks.find((c) => c.status === "fix") || tr.checks.find((c) => c.status === "borderline");
    const tip = bad ? tipFor(r.lift, bad.key) : null;
    const tw = cw - 8 * U;
    ctx.font = F(800, 10.5);
    const head = wrap(ctx, bad ? bad.cue : "Every measured check on target. Nice rep!", tw).slice(0, 4);
    ctx.font = F(500, 9);
    const body = tip ? wrap(ctx, tip.how, tw) : [];
    const room = Math.floor((STORY_H - 24 * U - y - (26 + head.length * 13) * U) / (11.5 * U));
    const bl = body.slice(0, Math.max(0, room));
    const h = (26 + head.length * 13 + (bl.length ? 4 + bl.length * 11.5 : 0)) * U;
    const t = Math.min(1, (i - tr.end) / (0.25 * r.fps));
    ctx.save(); ctx.globalAlpha = t;
    const ty = Math.max(y, STORY_H - 20 * U - h);
    rrect(ctx, x - 6 * U, ty, cw + 12 * U, h, 10 * U); ctx.fillStyle = CARD; ctx.fill();
    const col = !bad ? GREEN : bad.status === "fix" ? RED : AMBER;
    rrect(ctx, x - 6 * U, ty, 4 * U, h, 2 * U); ctx.fillStyle = col; ctx.fill();
    ctx.fillStyle = col; ctx.font = F(800, 7.5);
    ctx.fillText(bad ? `REP ${r.reps.indexOf(tr) + 1} · ${bad.status === "fix" ? "FIX" : "ALMOST"}` : `REP ${r.reps.indexOf(tr) + 1} · CLEAN`, x + 2 * U, ty + 12 * U);
    ctx.fillStyle = TEXT; ctx.font = F(800, 10.5);
    head.forEach((ln, j) => ctx.fillText(ln, x + 2 * U, ty + (25 + j * 13) * U));
    ctx.fillStyle = "#cbd5e1"; ctx.font = F(500, 9);
    bl.forEach((ln, j) => ctx.fillText(ln, x + 2 * U, ty + (25 + head.length * 13 + 4 + j * 11.5) * U));
    ctx.restore();
  }

  drawPanel(ctx, i) {
    const r = this.r, o = r._overlay, W = STORY_W, pad = 14 * U;
    const { k, label } = phase(r, i);
    let y = 14 * U;

    // header: lift, weight and where we are; set score ring on the right
    ctx.fillStyle = TEXT; ctx.font = F(900, 22); ctx.fillText(r.liftLabel.toUpperCase(), pad, y + 18 * U);
    ctx.fillStyle = MUTED; ctx.font = F(600, 11.5);
    ctx.fillText(`${r.weight ? `${r.weight} ${r.unit} · ` : ""}${k >= 0 ? `rep ${k + 1} of ${r.reps.length}` : `${r.reps.length} rep${r.reps.length === 1 ? "" : "s"}`} · ${label}`, pad, y + 35 * U);
    ring(ctx, W - pad - 24 * U, y + 22 * U, 21 * U, r.set.mean_score, "SET SCORE");
    y += 50 * U;

    // rep pills
    const n = r.reps.length, gap = 6 * U, pw = Math.min(58 * U, (W - 2 * pad - 62 * U - gap * (n - 1)) / Math.max(1, n));
    r.reps.forEach((rep, j) => {
      const x = pad + j * (pw + gap), done = i >= rep.end, cur = j === k;
      rrect(ctx, x, y, pw, 22 * U, 11 * U);
      ctx.fillStyle = cur ? "rgba(250,204,21,0.15)" : CARD; ctx.fill();
      ctx.lineWidth = (cur ? 2 : 1) * U; ctx.strokeStyle = cur ? ACCENT : LINE; ctx.stroke();
      ctx.fillStyle = MUTED; ctx.font = F(700, 9); ctx.fillText(`R${j + 1}`, x + 8 * U, y + 14.5 * U);
      ctx.textAlign = "right"; ctx.fillStyle = done ? scoreColor(rep.score) : MUTED; ctx.font = F(900, 12);
      ctx.fillText(done ? (rep.score ?? "–") : "…", x + pw - 8 * U, y + 15 * U); ctx.textAlign = "left";
    });
    y += 32 * U;

    // card: bar travel chart (left) + live speed and angles (right)
    const cardH = 86 * U;
    rrect(ctx, pad, y, W - 2 * pad, cardH, 12 * U); ctx.fillStyle = CARD; ctx.fill();
    const cx = pad + 10 * U, cw = 196 * U, chTop = y + 20 * U, chH = 46 * U, spH = 14 * U;
    ctx.fillStyle = MUTED; ctx.font = F(700, 8.5);
    ctx.fillText(getLift(r.lift).signal === "bar" ? "BAR TRAVEL" : "BODY TRAVEL", cx, y + 13 * U);
    const N = r.frames, px = (j) => cx + (j / Math.max(1, N - 1)) * cw;
    r.reps.forEach((rep, j) => {
      ctx.fillStyle = j === k ? "rgba(250,204,21,0.16)" : "rgba(148,163,184,0.07)";
      ctx.fillRect(px(rep.start), chTop, px(rep.end) - px(rep.start), chH + spH + 4 * U);
    });
    const ty = (v) => chTop + 4 * U + (v / this.maxTravel) * (chH - 8 * U);
    const line = (from, to, col, width) => {
      ctx.strokeStyle = col; ctx.lineWidth = width * U; ctx.lineJoin = "round"; ctx.beginPath();
      let st = false;
      for (let j = from; j <= to; j++) {
        const v = this.travel[j]; if (!fin(v)) { st = false; continue; }
        if (!st) { ctx.moveTo(px(j), ty(v)); st = true; } else ctx.lineTo(px(j), ty(v));
      }
      ctx.stroke();
    };
    line(0, N - 1, "rgba(34,211,238,0.28)", 1.2);
    line(0, i, CYAN, 2);
    const mid = chTop + chH + 2 * U + spH / 2;
    for (let j = 0; j <= i; j += Math.max(1, Math.round(N / 150))) {
      const v = o.vy[j]; if (!fin(v)) continue;
      const hgt = (Math.abs(v) / this.maxSpeed) * (spH / 2);
      ctx.fillStyle = v >= 0 ? CYAN : PINK;
      ctx.fillRect(px(j), v >= 0 ? mid - hgt : mid, Math.max(1, cw / 150), hgt);
    }
    ctx.strokeStyle = TEXT; ctx.lineWidth = 1.2 * U;
    ctx.beginPath(); ctx.moveTo(px(i), chTop); ctx.lineTo(px(i), chTop + chH + spH + 4 * U); ctx.stroke();
    if (fin(this.travel[i])) { ctx.fillStyle = TEXT; ctx.beginPath(); ctx.arc(px(i), ty(this.travel[i]), 3 * U, 0, 7); ctx.fill(); }
    ctx.fillStyle = MUTED; ctx.font = F(600, 7.5); ctx.textAlign = "right";
    ctx.fillText(`${Math.round(this.maxTravel)} cm`, cx + cw, y + 13 * U); ctx.textAlign = "left";

    // right column: speed now and live angles
    const rx = cx + cw + 14 * U, rw = W - pad - 10 * U - rx;
    const v = o.vy[i], moving = fin(v) && Math.abs(v) > 0.12;
    ctx.fillStyle = MUTED; ctx.font = F(700, 8.5); ctx.fillText("SPEED NOW", rx, y + 13 * U);
    ctx.fillStyle = TEXT; ctx.font = F(900, 26);
    const vs = fin(v) ? Math.abs(v).toFixed(2) : "–";
    ctx.fillText(vs, rx, y + 40 * U);
    const vw = ctx.measureText(vs).width;
    ctx.fillStyle = MUTED; ctx.font = F(700, 9); ctx.fillText(r.speed_unit, rx + vw + 3 * U, y + 40 * U);
    ctx.fillStyle = !moving ? MUTED : v > 0 ? CYAN : PINK; ctx.font = F(800, 9);
    ctx.fillText(!moving ? "■ still" : v > 0 ? "▲ up" : "▼ down", rx, y + 52 * U);
    let ay = y + 64 * U;
    liveAngles(r).slice(0, 2).forEach(([lab, key], j) => {
      const hidden = o.legsHidden && o.legsHidden[i] && ["knee", "hip", "lean"].includes(key);
      const val = o.angles && o.angles[key] ? o.angles[key][i] : NaN;
      ctx.fillStyle = ACCENT; ctx.beginPath(); ctx.arc(rx + 5 * U, ay - 3 * U, 5 * U, 0, 7); ctx.fill();
      ctx.fillStyle = "#111"; ctx.font = F(900, 7); ctx.textAlign = "center"; ctx.fillText(String(j + 1), rx + 5 * U, ay - 0.6 * U);
      ctx.textAlign = "left"; ctx.fillStyle = TEXT; ctx.font = F(600, 9.5); ctx.fillText(lab, rx + 13 * U, ay);
      ctx.textAlign = "right"; ctx.fillStyle = hidden || !fin(val) ? MUTED : ACCENT; ctx.font = F(800, 10.5);
      ctx.fillText(hidden ? "hidden" : fin(val) ? `${Math.round(val)}°` : "–", rx + rw, ay); ctx.textAlign = "left";
      ay += 13 * U;
    });
    y += cardH + 8 * U;

    // checks for the current (or last finished) rep
    const done = r.reps.filter((rep) => i >= rep.end).length, show = k >= 0 ? k : done - 1;
    const checks = getLift(r.lift).checks;
    ctx.fillStyle = MUTED; ctx.font = F(700, 8.5);
    const goalX = W - pad - 74 * U;
    ctx.textAlign = "right"; ctx.fillText("GOAL", goalX, y + 8 * U); ctx.textAlign = "left";
    const legend = (yy) => {
      ctx.fillStyle = MUTED; ctx.font = F(500, 8.5);
      const parts = ["180° = straight joint"];
      if (checks.some((c) => c.unit === "torso")) parts.push("torso = shoulder-to-hip length");
      ctx.fillText(parts.join(" · "), pad, yy);
    };
    if (show < 0) {
      ctx.fillText("CHECKS", pad, y + 8 * U);
      checks.forEach((c, j) => {
        ctx.fillStyle = MUTED; ctx.font = F(500, 10); ctx.fillText(`·  ${c.label}`, pad, y + (22 + j * 14) * U);
        ctx.textAlign = "right"; ctx.font = F(600, 9); ctx.fillText(fmtGoal(c), goalX, y + (22 + j * 14) * U); ctx.textAlign = "left";
      });
      legend(y + (22 + checks.length * 14 - 2) * U);
      return;
    }
    const rep = r.reps[show], finished = i >= rep.end;
    ctx.fillText(`REP ${show + 1} CHECKS · ${!finished ? "measuring…" : rep.score == null ? "not scored" : `SCORE ${rep.score}`}`, pad, y + 8 * U);
    ctx.textAlign = "right"; ctx.fillText("RESULT", W - pad, y + 8 * U); ctx.textAlign = "left";
    let cy = y + 22 * U;
    for (const c of rep.checks) {
      const [mark, col] = finished ? STATUS[c.status] : ["…", MUTED];
      ctx.fillStyle = col; ctx.font = F(900, 11); ctx.fillText(mark, pad + 2 * U, cy);
      ctx.fillStyle = finished ? TEXT : MUTED; ctx.font = F(600, 10.5); ctx.fillText(c.label, pad + 16 * U, cy);
      ctx.textAlign = "right"; ctx.fillStyle = MUTED; ctx.font = F(600, 9); ctx.fillText(fmtGoal(c), goalX, cy); ctx.textAlign = "left";
      ctx.textAlign = "right"; ctx.fillStyle = finished ? col : MUTED; ctx.font = F(800, 10.5);
      ctx.fillText(!finished ? "" : c.status === "n/a" ? "not seen" : fmtValue(c.value, c.unit), W - pad, cy);
      ctx.textAlign = "left";
      cy += 14 * U;
    }
    legend(cy - 2 * U);
  }

  // after a rep finishes: a coach tip card over the bottom of the video for ~3 s
  drawTip(ctx, i) {
    const r = this.r, fps = r.fps;
    let rep = null;
    for (const x of r.reps) if (i >= x.end && i < x.end + 3 * fps) rep = x;
    if (!rep || repAt(r, i) >= 0 && r.reps[repAt(r, i)] !== rep) return;
    const bad = rep.checks.find((c) => c.status === "fix") || rep.checks.find((c) => c.status === "borderline");
    const tip = bad ? tipFor(r.lift, bad.key) : null;
    const pad = 14 * U, w = STORY_W - 2 * pad, tw = w - 28 * U;
    ctx.font = F(800, 12.5);
    const head = wrap(ctx, bad ? bad.cue : "Every measured check on target. Nice rep!", tw).slice(0, 3);
    ctx.font = F(500, 10.5);
    const body = tip ? wrap(ctx, tip.how, tw).slice(0, 4) : [];
    const h = (22 + head.length * 16 + (body.length ? 6 + body.length * 14 : 0)) * U;
    const y = STORY_H - h - 22 * U;
    const t = Math.min(1, (i - rep.end) / (0.25 * fps));  // slide in
    ctx.save(); ctx.globalAlpha = t; ctx.translate(0, (1 - t) * 20 * U);
    rrect(ctx, pad, y, w, h, 14 * U); ctx.fillStyle = "rgba(11,15,20,0.88)"; ctx.fill();
    const col = !bad ? GREEN : bad.status === "fix" ? RED : AMBER;
    rrect(ctx, pad, y, 5 * U, h, 2.5 * U); ctx.fillStyle = col; ctx.fill();
    ctx.fillStyle = col; ctx.font = F(800, 8.5);
    ctx.fillText(bad ? `REP ${r.reps.indexOf(rep) + 1} · ${bad.status === "fix" ? "FIX" : "ALMOST"}: ${bad.label.toUpperCase()}` : `REP ${r.reps.indexOf(rep) + 1} · CLEAN`, pad + 16 * U, y + 15 * U);
    ctx.fillStyle = TEXT; ctx.font = F(800, 12.5);
    head.forEach((ln, j) => ctx.fillText(ln, pad + 16 * U, y + (31 + j * 16) * U));
    ctx.fillStyle = "#cbd5e1"; ctx.font = F(500, 10.5);
    body.forEach((ln, j) => ctx.fillText(ln, pad + 16 * U, y + (31 + head.length * 16 + 4 + j * 14) * U));
    ctx.restore();
  }

  // the closing card: set score, reps, and how to fix the main faults
  drawSummary(ctx, t = 1) {
    const r = this.r, W = STORY_W, H = STORY_H, pad = 20 * U;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);
    ctx.save(); ctx.globalAlpha = Math.min(1, t);
    let y = 34 * U;
    ctx.fillStyle = MUTED; ctx.font = F(800, 10); ctx.fillText("SET SUMMARY", pad, y);
    ctx.fillStyle = TEXT; ctx.font = F(900, 26); ctx.fillText(r.liftLabel.toUpperCase(), pad, y + 28 * U);
    ctx.fillStyle = MUTED; ctx.font = F(600, 12);
    ctx.fillText(`${r.weight ? `${r.weight} ${r.unit} · ` : ""}${r.reps.length} rep${r.reps.length === 1 ? "" : "s"}${fin(r.set.best_mcv) ? ` · best ${r.set.best_mcv.toFixed(2)} ${r.speed_unit}` : ""}`, pad, y + 46 * U);
    ring(ctx, W - pad - 32 * U, y + 24 * U, 29 * U, r.set.mean_score, "SET SCORE");
    y += 82 * U;
    // rep scores
    const n = r.reps.length, gap = 8 * U, bw = Math.min(70 * U, (W - 2 * pad - gap * (n - 1)) / Math.max(1, n));
    r.reps.forEach((rep, j) => {
      const x = pad + j * (bw + gap);
      rrect(ctx, x, y, bw, 44 * U, 10 * U); ctx.fillStyle = CARD; ctx.fill();
      ctx.fillStyle = MUTED; ctx.font = F(700, 8.5); ctx.fillText(`REP ${j + 1}`, x + 9 * U, y + 15 * U);
      ctx.fillStyle = scoreColor(rep.score); ctx.font = F(900, 18); ctx.fillText(rep.score ?? "–", x + 9 * U, y + 36 * U);
    });
    y += 64 * U;
    // how to fix
    const fixes = r.fixes || [];
    ctx.fillStyle = MUTED; ctx.font = F(800, 10);
    ctx.fillText(fixes.length ? "HOW TO FIX" : "RESULT", pad, y); y += 12 * U;
    if (!fixes.length) {
      ctx.fillStyle = GREEN; ctx.font = F(800, 15); ctx.fillText("Every measured check on target.", pad, y + 16 * U);
    }
    const tw = W - 2 * pad - 30 * U;
    fixes.slice(0, 3).forEach((fx, j) => {
      ctx.font = F(800, 13); const cue = wrap(ctx, fx.cue, tw).slice(0, 2);
      ctx.font = F(500, 10.5);
      const how = fx.how ? wrap(ctx, fx.how, tw).slice(0, 4) : [];
      const drill = fx.drill ? wrap(ctx, `Drill: ${fx.drill}`, tw).slice(0, 4) : [];
      const h = (34 + cue.length * 17 + how.length * 14 + (drill.length ? 6 + drill.length * 14 : 0) + 8) * U;
      if (y + h > H - 30 * U) return;
      rrect(ctx, pad, y, W - 2 * pad, h, 14 * U); ctx.fillStyle = CARD; ctx.fill();
      ctx.fillStyle = j === 0 ? RED : AMBER; ctx.beginPath(); ctx.arc(pad + 15 * U, y + 16 * U, 8 * U, 0, 7); ctx.fill();
      ctx.fillStyle = "#111"; ctx.font = F(900, 10); ctx.textAlign = "center"; ctx.fillText(String(j + 1), pad + 15 * U, y + 19.5 * U); ctx.textAlign = "left";
      ctx.fillStyle = MUTED; ctx.font = F(800, 8.5);
      ctx.fillText(`${fx.label.toUpperCase()} · REP${fx.reps.length > 1 ? "S" : ""} ${fx.reps.join(", ")}`, pad + 30 * U, y + 19 * U);
      let ly = y + 38 * U;
      ctx.fillStyle = TEXT; ctx.font = F(800, 13);
      cue.forEach((ln) => { ctx.fillText(ln, pad + 15 * U, ly); ly += 17 * U; });
      ctx.fillStyle = "#cbd5e1"; ctx.font = F(500, 10.5);
      how.forEach((ln) => { ctx.fillText(ln, pad + 15 * U, ly); ly += 14 * U; });
      if (drill.length) { ly += 6 * U; ctx.fillStyle = CYAN; drill.forEach((ln) => { ctx.fillText(ln, pad + 15 * U, ly); ly += 14 * U; }); }
      y += h + 10 * U;
    });
    ctx.restore();
    ctx.fillStyle = "rgba(255,255,255,0.5)"; ctx.font = F(700, 8); ctx.textAlign = "right";
    ctx.fillText("FORM CHECK", W - 10 * U, H - 9 * U); ctx.textAlign = "left";
  }
}
