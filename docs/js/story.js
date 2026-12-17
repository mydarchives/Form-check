// Phone-format (9:16) layout for the exported video: a compact live panel on top, the
// video zoomed in on the lifter below, a coach tip after each rep, and a summary card
// with how to fix the main faults at the end.
import { drawAnnotations, repAt, toFrame } from "./overlay.js";
import { liveAngles, phase, wrap } from "./panel.js";
import { getLift } from "./lifts.js";
import { fmtGoal, fmtValue } from "./format.js";
import { tipFor } from "./tips.js";

import { C, MONO, SANS, STATUS, badge, brackets, card, chamfer, gauge, glow, hudBackground, label, noGlow, rgba, rrect, scoreColor, scoreRing } from "./theme.js";

export const STORY_W = 1080, STORY_H = 1920;
const U = STORY_W / 360;              // design units: the frame is 360 x 640
const fin = Number.isFinite;
const BG = C.bg0, LINE = C.line, TEXT = C.text, MUTED = C.muted;
const ACCENT = C.accent, CYAN = C.cyan, PINK = C.pink, GREEN = C.green, AMBER = C.amber, RED = C.red;
const F = (wt, px, mono) => `${wt} ${px * U}px ${mono ? MONO : SANS}`;
const L = (ctx, t, x, y, opt) => label(ctx, t, x, y, U, opt);

function pct(vals, p) {
  const v = vals.filter(fin).sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.max(0, Math.round(p * (v.length - 1))))] : NaN;
}

function ring(ctx, cx, cy, r, score, caption) { scoreRing(ctx, cx, cy, r, score, U, caption); }

// rep pill: chamfered, lit when current, score in mono
function pill(ctx, x, y, w, h, j, rep, done, cur) {
  chamfer(ctx, x, y, w, h, 6 * U);
  ctx.fillStyle = cur ? "rgba(215,255,63,0.08)" : C.card; ctx.fill();
  if (cur) glow(ctx, ACCENT, 10 * U);
  ctx.lineWidth = (cur ? 1.5 : 1) * U; ctx.strokeStyle = cur ? ACCENT : LINE; ctx.stroke(); noGlow(ctx);
  L(ctx, `R${j + 1}`, x + 8 * U, y + h / 2 + 3 * U, { size: 8, font: MONO, color: cur ? ACCENT : MUTED });
  ctx.textAlign = "right"; ctx.fillStyle = done ? scoreColor(rep.score) : MUTED; ctx.font = F(800, 11.5, true);
  ctx.fillText(done ? (rep.score ?? "–") : "···", x + w - 8 * U, y + h / 2 + 4 * U); ctx.textAlign = "left";
}

// a coloured, chamfered callout with a glowing edge bar
function callout(ctx, x, y, w, h, col, fill = "rgba(6,12,24,0.86)") {
  chamfer(ctx, x, y, w, h, 10 * U); ctx.fillStyle = fill; ctx.fill();
  ctx.fillStyle = rgba(col, 0.08); ctx.fill();
  ctx.strokeStyle = rgba(col, 0.5); ctx.lineWidth = 1 * U; ctx.stroke();
  glow(ctx, col, 10 * U); ctx.fillStyle = col; ctx.fillRect(x, y + 10 * U, 3 * U, h - 10 * U); noGlow(ctx);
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
    this._i = i;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    hudBackground(ctx, 0, 0, W, H, U);
    this.drawVideo(ctx, i);
    if (this.layout === "side") { this.drawSide(ctx, i); } else { this.drawPanel(ctx, i); this.drawTip(ctx, i); }
    this.watermark(ctx);
  }

  watermark(ctx) {
    const W = STORY_W, H = STORY_H;
    brackets(ctx, 5 * U, 5 * U, W - 10 * U, H - 10 * U, 12 * U, rgba(CYAN, 0.5), 1.2 * U);
    ctx.save(); ctx.font = F(800, 7.5);
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${1.4 * U * (7.5 / 9)}px`;
    const tw = ctx.measureText("FORM CHECK").width; ctx.restore();
    ctx.fillStyle = ACCENT; ctx.fillRect(W - 12 * U - tw - 8 * U, H - 14 * U, 4 * U, 4 * U);
    L(ctx, "FORM CHECK", W - 12 * U, H - 9 * U, { size: 7.5, align: "right", color: "rgba(234,242,255,0.6)", weight: 800 });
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
      ctx.fillStyle = "rgba(4,7,14,0.6)"; ctx.fillRect(0, top, STORY_W, bh);
    }
    ctx.drawImage(v, c.x * k, c.y * k, c.w * k, c.h * k, dx, dy, dw, dh);
    ctx.setTransform(s, 0, 0, s, dx - c.x * s, dy - c.y * s);
    drawAnnotations(ctx, r, i, 1.6 / s);
    ctx.restore();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (side) {
      rrect(ctx, dx, dy, dw, dh, 14 * U); ctx.strokeStyle = C.lineHi; ctx.lineWidth = 1 * U; ctx.stroke();
      brackets(ctx, dx - 3 * U, dy - 3 * U, dw + 6 * U, dh + 6 * U, 14 * U, CYAN, 1.5 * U);
      return;
    }
    // soft fade from the panel into the video
    const g = ctx.createLinearGradient(0, top, 0, top + 18 * U);
    g.addColorStop(0, "rgba(4,7,14,0.95)"); g.addColorStop(1, "rgba(4,7,14,0)");
    ctx.fillStyle = g; ctx.fillRect(0, top, STORY_W, 18 * U);
  }

  // travel chart with rep shading, speed strip and playhead, in the box x, y, w, h
  drawChart(ctx, x, y, w, h, i, k) {
    const r = this.r, o = r._overlay, N = r.frames, spH = Math.min(14 * U, h * 0.22), chH = h - spH - 4 * U;
    const px = (j) => x + (j / Math.max(1, N - 1)) * w;
    ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    ctx.strokeStyle = "rgba(120,170,255,0.08)"; ctx.lineWidth = 0.5 * U; ctx.beginPath();
    for (let g = 1; g < 4; g++) { const gy = y + 4 * U + (g / 4) * (chH - 8 * U); ctx.moveTo(x, gy); ctx.lineTo(x + w, gy); }
    for (let g = 1; g < 10; g++) { const gx = x + (g / 10) * w; ctx.moveTo(gx, y); ctx.lineTo(gx, y + chH); }
    ctx.stroke();
    r.reps.forEach((rep, j) => {
      ctx.fillStyle = j === k ? "rgba(215,255,63,0.09)" : "rgba(120,170,255,0.05)";
      ctx.fillRect(px(rep.start), y, px(rep.end) - px(rep.start), h);
      if (j === k) { ctx.fillStyle = rgba(ACCENT, 0.6); ctx.fillRect(px(rep.start), y, px(rep.end) - px(rep.start), 1 * U); }
    });
    const ty = (v) => y + 4 * U + (v / this.maxTravel) * (chH - 8 * U);
    const path = (from, to) => {
      ctx.beginPath();
      let st = false;
      for (let j = from; j <= to; j++) {
        const v = this.travel[j]; if (!fin(v)) { st = false; continue; }
        if (!st) { ctx.moveTo(px(j), ty(v)); st = true; } else ctx.lineTo(px(j), ty(v));
      }
    };
    ctx.lineJoin = "round";
    path(0, N - 1); ctx.strokeStyle = "rgba(46,230,255,0.22)"; ctx.lineWidth = 1 * U; ctx.stroke();
    const g = ctx.createLinearGradient(0, ty(0), 0, ty(this.maxTravel));
    g.addColorStop(0, "rgba(46,230,255,0.02)"); g.addColorStop(1, "rgba(46,230,255,0.24)");
    ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(px(0), ty(0));
    for (let j = 0; j <= i; j++) { const v = this.travel[j]; if (fin(v)) ctx.lineTo(px(j), ty(v)); }
    ctx.lineTo(px(i), ty(0)); ctx.closePath(); ctx.fill();
    path(0, i); ctx.strokeStyle = rgba(CYAN, 0.3); ctx.lineWidth = 5 * U; ctx.stroke();
    ctx.strokeStyle = CYAN; ctx.lineWidth = 1.6 * U; ctx.stroke();
    const mid = y + chH + 2 * U + spH / 2;
    ctx.fillStyle = "rgba(120,170,255,0.15)"; ctx.fillRect(x, mid, w, 0.5 * U);
    for (let j = 0; j <= i; j += Math.max(1, Math.round(N / 120))) {
      const v = o.vy[j]; if (!fin(v)) continue;
      const hgt = (Math.abs(v) / this.maxSpeed) * (spH / 2);
      ctx.fillStyle = v >= 0 ? CYAN : PINK;
      ctx.fillRect(px(j), v >= 0 ? mid - hgt : mid, Math.max(1, w / 180), hgt);
    }
    glow(ctx, ACCENT, 8 * U);
    ctx.strokeStyle = ACCENT; ctx.lineWidth = 1 * U;
    ctx.beginPath(); ctx.moveTo(px(i), y); ctx.lineTo(px(i), y + h); ctx.stroke();
    if (fin(this.travel[i])) {
      ctx.fillStyle = BG; ctx.beginPath(); ctx.arc(px(i), ty(this.travel[i]), 3.5 * U, 0, 7); ctx.fill();
      ctx.strokeStyle = ACCENT; ctx.lineWidth = 1.4 * U; ctx.stroke();
    }
    noGlow(ctx);
    ctx.restore();
  }

  // speed readout: label, big glowing number, direction
  speedNow(ctx, x, y, w, inline) {
    const r = this.r, v = r._overlay.vy[this._i], moving = fin(v) && Math.abs(v) > 0.12;
    const col = !moving ? MUTED : v > 0 ? CYAN : PINK;
    L(ctx, "SPEED NOW", x, y, { size: 7.5 });
    ctx.fillStyle = TEXT; ctx.font = F(700, 24, true);
    const vs = fin(v) ? Math.abs(v).toFixed(2) : "0.00";
    glow(ctx, rgba(col, 0.7), 12 * U); ctx.fillText(vs, x, y + 27 * U); noGlow(ctx);
    const vw = ctx.measureText(vs).width;
    L(ctx, r.speed_unit.toUpperCase(), x + vw + 4 * U, y + 27 * U, { size: 7.5, font: MONO, color: C.soft });
    const t = !moving ? "■ STILL" : v > 0 ? "▲ UP" : "▼ DOWN";
    if (inline) L(ctx, t, x, y + 40 * U, { size: 8, font: MONO, color: col });
    else L(ctx, t, x + w, y, { size: 8, font: MONO, color: col, align: "right" });
  }

  // a live angle row: badge, label, gauge, value
  angleRow(ctx, x, y, w, j, lab, key, small) {
    const o = this.r._overlay, i = this._i;
    const hidden = o.legsHidden && o.legsHidden[i] && ["knee", "hip", "lean"].includes(key);
    const val = o.angles && o.angles[key] ? o.angles[key][i] : NaN, ok = !hidden && fin(val);
    const br = (small ? 5.5 : 6.5) * U;
    badge(ctx, x + br, y - 3.5 * U, br, j + 1, U);
    ctx.textAlign = "left"; ctx.fillStyle = TEXT; ctx.font = F(600, small ? 9.5 : 10.5); ctx.fillText(lab, x + br * 2 + 5 * U, y);
    ctx.textAlign = "right"; ctx.fillStyle = ok ? ACCENT : MUTED; ctx.font = F(700, small ? 10.5 : 12, true);
    ctx.fillText(hidden ? "HIDDEN" : ok ? `${Math.round(val)}°` : "–", x + w, y); ctx.textAlign = "left";
    gauge(ctx, x + br * 2 + 5 * U, y + 3.5 * U, w - br * 2 - 5 * U, 1.2 * U, ok ? Math.min(180, Math.abs(val)) / 180 : NaN, ACCENT);
  }

  // header: lift name, where we are, set score ring
  header(ctx, i, y) {
    const r = this.r, W = STORY_W, pad = 14 * U, { k, label: ph } = phase(r, i);
    ctx.fillStyle = TEXT; ctx.font = F(800, 21);
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${1.6 * U}px`;
    ctx.fillText(r.liftLabel.toUpperCase(), pad, y + 18 * U);
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
    glow(ctx, CYAN, 6 * U); ctx.fillStyle = CYAN; ctx.beginPath(); ctx.arc(pad + 2.5 * U, y + 31.5 * U, 2.2 * U, 0, 7); ctx.fill(); noGlow(ctx);
    L(ctx, `${r.weight ? `${r.weight} ${r.unit} · ` : ""}${k >= 0 ? `rep ${k + 1}/${r.reps.length}` : `${r.reps.length} rep${r.reps.length === 1 ? "" : "s"}`} · ${ph}`.toUpperCase(),
      pad + 9 * U, y + 34.5 * U, { size: 8.5, font: MONO, color: C.soft, weight: 600 });
    ring(ctx, W - pad - 24 * U, y + 22 * U, 21 * U, r.set.mean_score, "SET SCORE");
    return k;
  }

  // side layout: header across the top, video on the left, live stats in a column on the right
  drawSide(ctx, i) {
    const r = this.r, W = STORY_W, pad = 14 * U;
    const k = this.header(ctx, i, 14 * U);
    const n = r.reps.length, gap = 6 * U, pw = Math.min(58 * U, (W - 2 * pad - 62 * U - gap * (n - 1)) / Math.max(1, n));
    r.reps.forEach((rep, j) => pill(ctx, pad + j * (pw + gap), 62 * U, pw, 22 * U, j, rep, i >= rep.end, j === k));

    // right column
    const x = this.vid.x + this.vid.w + 12 * U, cw = W - pad - x;
    let y = 104 * U;
    this.speedNow(ctx, x, y, cw, false);
    y += 44 * U;
    liveAngles(r).slice(0, 3).forEach(([lab, key], j) => { this.angleRow(ctx, x, y, cw, j, lab, key, false); y += 19 * U; });
    y += 2 * U;
    // chart card
    card(ctx, x - 6 * U, y, cw + 12 * U, 84 * U, 8 * U, U);
    L(ctx, getLift(r.lift).signal === "bar" ? "BAR TRAVEL" : "BODY TRAVEL", x, y + 12 * U, { size: 7 });
    L(ctx, `${Math.round(this.maxTravel)} CM`, x + cw, y + 12 * U, { size: 6.5, font: MONO, align: "right" });
    this.drawChart(ctx, x, y + 18 * U, cw, 60 * U, i, k);
    y += 98 * U;

    // checks: label, then goal and result
    const done = r.reps.filter((rep) => i >= rep.end).length, show = k >= 0 ? k : done - 1;
    const rep = show >= 0 ? r.reps[show] : null, finished = rep && i >= rep.end;
    L(ctx, rep ? `REP ${show + 1} · ${!finished ? "MEASURING…" : rep.score == null ? "NOT SCORED" : `SCORE ${rep.score}`}` : "CHECKS", x, y, { size: 7.5, color: finished ? C.soft : MUTED });
    y += 14 * U;
    for (const c of rep ? rep.checks : getLift(r.lift).checks) {
      const [mark, col] = finished ? STATUS[c.status] : ["·", MUTED];
      ctx.font = F(600, 10);
      const lines = wrap(ctx, c.label, cw - 14 * U).slice(0, 2);
      chamfer(ctx, x - 0.5 * U, y - 8.5 * U, 10 * U, 10 * U, 2.5 * U); ctx.fillStyle = rgba(col === MUTED ? "#7487a8" : col, 0.16); ctx.fill();
      ctx.fillStyle = col; ctx.font = F(800, 8, true); ctx.textAlign = "center"; ctx.fillText(mark, x + 4.5 * U, y - 0.8 * U); ctx.textAlign = "left";
      ctx.fillStyle = finished ? TEXT : MUTED; ctx.font = F(600, 10);
      lines.forEach((ln, j) => ctx.fillText(ln, x + 13 * U, y + j * 12 * U));
      y += (lines.length - 1) * 12 * U + 13 * U;
      const goal = `goal ${fmtGoal(c)}`;
      ctx.fillStyle = MUTED; ctx.font = F(500, 8, true); ctx.fillText(goal, x + 13 * U, y);
      if (finished) {
        const gw = ctx.measureText(goal).width, val = c.status === "n/a" ? "not seen" : fmtValue(c.value, c.unit);
        ctx.font = F(700, 9.5, true);
        if (x + 13 * U + gw + 6 * U > x + cw - ctx.measureText(val).width) y += 12 * U; // no room: next line
        ctx.textAlign = "right"; ctx.fillStyle = col;
        ctx.fillText(val, x + cw, y); ctx.textAlign = "left";
      }
      y += 16 * U;
    }
    L(ctx, "180° = STRAIGHT JOINT", x, y, { size: 6, weight: 500 });
    if (getLift(r.lift).checks.some((c) => c.unit === "torso")) { y += 10 * U; L(ctx, "TORSO = SHOULDER-TO-HIP", x, y, { size: 6, weight: 500 }); }
    y += 12 * U;

    // coach tip for ~3 s after each rep, at the bottom of the column
    let tr = null;
    for (const q of r.reps) if (i >= q.end && i < q.end + 3 * r.fps) tr = q;
    if (!tr || (repAt(r, i) >= 0 && r.reps[repAt(r, i)] !== tr)) return;
    const bad = tr.checks.find((c) => c.status === "fix") || tr.checks.find((c) => c.status === "borderline");
    const tip = bad ? tipFor(r.lift, bad.key) : null;
    const tw = cw - 8 * U;
    ctx.font = F(700, 10.5);
    const head = wrap(ctx, bad ? bad.cue : "Every measured check on target. Nice rep!", tw).slice(0, 4);
    ctx.font = F(500, 9);
    const body = tip ? wrap(ctx, tip.how, tw) : [];
    const room = Math.floor((STORY_H - 24 * U - y - (26 + head.length * 13) * U) / (11.5 * U));
    const bl = body.slice(0, Math.max(0, room));
    const h = (26 + head.length * 13 + (bl.length ? 4 + bl.length * 11.5 : 0)) * U;
    const t = Math.min(1, (i - tr.end) / (0.25 * r.fps));
    ctx.save(); ctx.globalAlpha = t;
    const ty = Math.max(y, STORY_H - 20 * U - h);
    const col = !bad ? GREEN : bad.status === "fix" ? RED : AMBER;
    callout(ctx, x - 6 * U, ty, cw + 12 * U, h, col);
    L(ctx, bad ? `REP ${r.reps.indexOf(tr) + 1} · ${bad.status === "fix" ? "FIX" : "ALMOST"}` : `REP ${r.reps.indexOf(tr) + 1} · CLEAN`, x + 2 * U, ty + 12 * U, { size: 7, color: col, weight: 800 });
    ctx.fillStyle = TEXT; ctx.font = F(700, 10.5);
    head.forEach((ln, j) => ctx.fillText(ln, x + 2 * U, ty + (25 + j * 13) * U));
    ctx.fillStyle = C.soft; ctx.font = F(500, 9);
    bl.forEach((ln, j) => ctx.fillText(ln, x + 2 * U, ty + (25 + head.length * 13 + 4 + j * 11.5) * U));
    ctx.restore();
  }

  drawPanel(ctx, i) {
    const r = this.r, W = STORY_W, pad = 14 * U;
    let y = 14 * U;
    const k = this.header(ctx, i, y);
    y += 50 * U;

    // rep pills
    const n = r.reps.length, gap = 6 * U, pw = Math.min(58 * U, (W - 2 * pad - 62 * U - gap * (n - 1)) / Math.max(1, n));
    r.reps.forEach((rep, j) => pill(ctx, pad + j * (pw + gap), y, pw, 22 * U, j, rep, i >= rep.end, j === k));
    y += 32 * U;

    // card: bar travel chart (left) + live speed and angles (right)
    const cardH = 86 * U;
    card(ctx, pad, y, W - 2 * pad, cardH, 10 * U, U);
    const cx = pad + 10 * U, cw = 196 * U, chTop = y + 20 * U;
    L(ctx, getLift(r.lift).signal === "bar" ? "BAR TRAVEL" : "BODY TRAVEL", cx, y + 13 * U, { size: 7 });
    L(ctx, `${Math.round(this.maxTravel)} CM`, cx + cw, y + 13 * U, { size: 6.5, font: MONO, align: "right" });
    this.drawChart(ctx, cx, chTop, cw, 64 * U, i, k);
    // divider
    const rx = cx + cw + 14 * U, rw = W - pad - 10 * U - rx;
    ctx.fillStyle = C.line; ctx.fillRect(rx - 7 * U, y + 10 * U, 0.75 * U, cardH - 20 * U);
    this.speedNow(ctx, rx, y + 13 * U, rw, true);
    let ay = y + 66 * U;
    liveAngles(r).slice(0, 2).forEach(([lab, key], j) => { this.angleRow(ctx, rx, ay, rw, j, lab, key, true); ay += 13 * U; });
    y += cardH + 8 * U;

    // checks for the current (or last finished) rep
    const done = r.reps.filter((rep) => i >= rep.end).length, show = k >= 0 ? k : done - 1;
    const checks = getLift(r.lift).checks;
    const goalX = W - pad - 74 * U;
    L(ctx, "GOAL", goalX, y + 8 * U, { size: 7, align: "right" });
    const legend = (yy) => {
      const parts = ["180° = straight joint"];
      if (checks.some((c) => c.unit === "torso")) parts.push("torso = shoulder-to-hip length");
      L(ctx, parts.join(" · ").toUpperCase(), pad, yy, { size: 6.5, weight: 500 });
    };
    if (show < 0) {
      L(ctx, "CHECKS", pad, y + 8 * U, { size: 7.5 });
      checks.forEach((c, j) => {
        ctx.fillStyle = MUTED; ctx.font = F(500, 10); ctx.fillText(`·  ${c.label}`, pad, y + (22 + j * 14) * U);
        ctx.textAlign = "right"; ctx.font = F(500, 8.5, true); ctx.fillText(fmtGoal(c), goalX, y + (22 + j * 14) * U); ctx.textAlign = "left";
      });
      legend(y + (22 + checks.length * 14 - 2) * U);
      return;
    }
    const rep = r.reps[show], finished = i >= rep.end;
    L(ctx, `REP ${show + 1} CHECKS · ${!finished ? "MEASURING…" : rep.score == null ? "NOT SCORED" : `SCORE ${rep.score}`}`, pad, y + 8 * U, { size: 7.5, color: finished ? C.soft : MUTED });
    L(ctx, "RESULT", W - pad, y + 8 * U, { size: 7, align: "right" });
    let cy = y + 22 * U;
    rep.checks.forEach((c, n2) => {
      const [mark, col] = finished ? STATUS[c.status] : ["…", MUTED];
      if (n2 % 2 === 0) { ctx.fillStyle = "rgba(120,170,255,0.045)"; ctx.fillRect(pad - 3 * U, cy - 10 * U, W - 2 * pad + 6 * U, 14 * U); }
      chamfer(ctx, pad, cy - 8.5 * U, 10 * U, 10 * U, 2.5 * U); ctx.fillStyle = rgba(col === MUTED ? "#7487a8" : col, 0.16); ctx.fill();
      ctx.fillStyle = col; ctx.font = F(800, 8, true); ctx.textAlign = "center"; ctx.fillText(mark, pad + 5 * U, cy - 0.8 * U); ctx.textAlign = "left";
      ctx.fillStyle = finished ? TEXT : MUTED; ctx.font = F(600, 10.5); ctx.fillText(c.label, pad + 16 * U, cy);
      ctx.textAlign = "right"; ctx.fillStyle = MUTED; ctx.font = F(500, 8.5, true); ctx.fillText(fmtGoal(c), goalX, cy);
      ctx.fillStyle = finished ? col : MUTED; ctx.font = F(700, 10, true);
      ctx.fillText(!finished ? "" : c.status === "n/a" ? "not seen" : fmtValue(c.value, c.unit), W - pad, cy);
      ctx.textAlign = "left";
      cy += 14 * U;
    });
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
    ctx.font = F(700, 12.5);
    const head = wrap(ctx, bad ? bad.cue : "Every measured check on target. Nice rep!", tw).slice(0, 3);
    ctx.font = F(500, 10.5);
    const body = tip ? wrap(ctx, tip.how, tw).slice(0, 4) : [];
    const h = (22 + head.length * 16 + (body.length ? 6 + body.length * 14 : 0)) * U;
    const y = STORY_H - h - 22 * U;
    const t = Math.min(1, (i - rep.end) / (0.25 * fps));  // slide in
    ctx.save(); ctx.globalAlpha = t; ctx.translate(0, (1 - t) * 20 * U);
    const col = !bad ? GREEN : bad.status === "fix" ? RED : AMBER;
    callout(ctx, pad, y, w, h, col, "rgba(4,9,18,0.9)");
    L(ctx, bad ? `REP ${r.reps.indexOf(rep) + 1} · ${bad.status === "fix" ? "FIX" : "ALMOST"}: ${bad.label.toUpperCase()}` : `REP ${r.reps.indexOf(rep) + 1} · CLEAN`, pad + 16 * U, y + 15 * U, { size: 7.5, color: col, weight: 800 });
    ctx.fillStyle = TEXT; ctx.font = F(700, 12.5);
    head.forEach((ln, j) => ctx.fillText(ln, pad + 16 * U, y + (31 + j * 16) * U));
    ctx.fillStyle = C.soft; ctx.font = F(500, 10.5);
    body.forEach((ln, j) => ctx.fillText(ln, pad + 16 * U, y + (31 + head.length * 16 + 4 + j * 14) * U));
    ctx.restore();
  }

  // the closing card: set score, reps, and how to fix the main faults
  drawSummary(ctx, t = 1) {
    const r = this.r, W = STORY_W, H = STORY_H, pad = 20 * U;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    hudBackground(ctx, 0, 0, W, H, U);
    ctx.save(); ctx.globalAlpha = Math.min(1, t);
    let y = 34 * U;
    L(ctx, "// SET SUMMARY", pad, y, { size: 8.5, color: CYAN, font: MONO });
    ctx.fillStyle = TEXT; ctx.font = F(800, 26);
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${1.8 * U}px`;
    ctx.fillText(r.liftLabel.toUpperCase(), pad, y + 28 * U);
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
    L(ctx, `${r.weight ? `${r.weight} ${r.unit} · ` : ""}${r.reps.length} rep${r.reps.length === 1 ? "" : "s"}${fin(r.set.best_mcv) ? ` · best ${r.set.best_mcv.toFixed(2)} ${r.speed_unit}` : ""}`.toUpperCase(),
      pad, y + 46 * U, { size: 9, font: MONO, color: C.soft, weight: 600 });
    ring(ctx, W - pad - 32 * U, y + 24 * U, 29 * U, r.set.mean_score, "SET SCORE");
    y += 82 * U;
    // rep scores
    const n = r.reps.length, gap = 8 * U, bw = Math.min(70 * U, (W - 2 * pad - gap * (n - 1)) / Math.max(1, n));
    r.reps.forEach((rep, j) => {
      const x = pad + j * (bw + gap), col = scoreColor(rep.score);
      chamfer(ctx, x, y, bw, 44 * U, 8 * U); ctx.fillStyle = C.card; ctx.fill();
      ctx.strokeStyle = LINE; ctx.lineWidth = 1 * U; ctx.stroke();
      L(ctx, `REP ${String(j + 1).padStart(2, "0")}`, x + 9 * U, y + 14 * U, { size: 7.5, font: MONO });
      ctx.fillStyle = col; ctx.font = F(800, 18, true);
      glow(ctx, rgba(col, 0.6), 8 * U); ctx.fillText(rep.score ?? "–", x + 9 * U, y + 34 * U); noGlow(ctx);
      if (rep.score != null) { ctx.fillStyle = col; ctx.fillRect(x + 9 * U, y + 38 * U, (bw - 18 * U) * rep.score / 100, 1.5 * U); }
    });
    y += 64 * U;
    // how to fix
    const fixes = r.fixes || [];
    L(ctx, fixes.length ? "// HOW TO FIX" : "// RESULT", pad, y, { size: 8.5, color: CYAN, font: MONO }); y += 12 * U;
    if (!fixes.length) {
      ctx.fillStyle = GREEN; ctx.font = F(700, 15); glow(ctx, GREEN, 10 * U); ctx.fillText("Every measured check on target.", pad, y + 16 * U); noGlow(ctx);
    }
    const tw = W - 2 * pad - 30 * U;
    fixes.slice(0, 3).forEach((fx, j) => {
      ctx.font = F(700, 13); const cue = wrap(ctx, fx.cue, tw).slice(0, 2);
      ctx.font = F(500, 10.5);
      const how = fx.how ? wrap(ctx, fx.how, tw).slice(0, 4) : [];
      const drill = fx.drill ? wrap(ctx, `Drill: ${fx.drill}`, tw).slice(0, 4) : [];
      const h = (34 + cue.length * 17 + how.length * 14 + (drill.length ? 6 + drill.length * 14 : 0) + 8) * U;
      if (y + h > H - 30 * U) return;
      const col = j === 0 ? RED : AMBER;
      callout(ctx, pad, y, W - 2 * pad, h, col, C.card);
      L(ctx, String(j + 1).padStart(2, "0"), pad + 12 * U, y + 19 * U, { size: 10, font: MONO, color: col, weight: 800 });
      L(ctx, `${fx.label.toUpperCase()} · REP${fx.reps.length > 1 ? "S" : ""} ${fx.reps.join(", ")}`, pad + 34 * U, y + 18.5 * U, { size: 7.5 });
      let ly = y + 38 * U;
      ctx.fillStyle = TEXT; ctx.font = F(700, 13);
      cue.forEach((ln) => { ctx.fillText(ln, pad + 15 * U, ly); ly += 17 * U; });
      ctx.fillStyle = C.soft; ctx.font = F(500, 10.5);
      how.forEach((ln) => { ctx.fillText(ln, pad + 15 * U, ly); ly += 14 * U; });
      if (drill.length) { ly += 6 * U; ctx.fillStyle = CYAN; drill.forEach((ln) => { ctx.fillText(ln, pad + 15 * U, ly); ly += 14 * U; }); }
      y += h + 10 * U;
    });
    ctx.restore();
    this.watermark(ctx);
  }
}
