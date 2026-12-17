// Live analysis panel drawn on a canvas (on screen, and into the exported video).
import { getLift } from "./lifts.js";
import { fmtGoal, fmtValue } from "./format.js";

import { C, MONO, SANS, STATUS, brackets, card, chamfer, gauge, glow, hudBackground, label, noGlow, rgba, scoreColor, scoreRing, badge } from "./theme.js";

const fin = Number.isFinite;

// [label, angle key in series, joint the marker sits on]
const LIVE = {
  squat: [["Knee", "knee", "knee"], ["Hip", "hip", "hip"], ["Torso lean", "lean", "shoulder"]],
  deadlift: [["Hip", "hip", "hip"], ["Knee", "knee", "knee"], ["Torso lean", "lean", "shoulder"]],
  bench: [["Elbow", "elbow", "elbow"]],
  press: [["Elbow", "elbow", "elbow"], ["Torso lean", "lean", "shoulder"]],
  row: [["Torso lean", "lean", "shoulder"], ["Elbow", "elbow", "elbow"]],
  pullup: [["Elbow", "elbow", "elbow"]],
  dip: [["Elbow", "elbow", "elbow"], ["Torso lean", "lean", "shoulder"]],
  muscleup: [["Elbow", "elbow", "elbow"]],
};
export const liveAngles = (result) => LIVE[result.lift] || [];

export function phase(result, i) {
  const k = result.reps.findIndex((r) => i >= r.start && i <= r.end);
  if (k < 0) return { k, label: i < (result.reps[0]?.start ?? 0) ? "getting set" : "resting" };
  const r = result.reps[k], near = Math.abs(i - r.turn) <= Math.max(2, Math.round(0.1 * result.fps));
  const top = getLift(result.lift).rest === "top";
  if (near) return { k, label: top ? "bottom" : "top" };
  if (top) return { k, label: i < r.turn ? "lowering" : "rising" };
  return { k, label: i < r.turn ? "lifting" : "lowering" };
}

export function wrap(ctx, text, maxW) {
  const words = text.split(" "), lines = [];
  let cur = "";
  for (const w of words) {
    const t = cur ? cur + " " + w : w;
    if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

export class Panel {
  constructor(result) {
    this.r = result;
    const o = result._overlay, k = o.mPerPx || 1;
    // bar travel from the rest position, in cm (positive = into the rep)
    const ys = Array.from(o.y).filter(fin).sort((a, b) => a - b);
    const base = o.rest === "top" ? ys[Math.floor(0.03 * (ys.length - 1))] : ys[Math.floor(0.97 * (ys.length - 1))];
    this.travel = Array.from(o.y, (v) => (fin(v) ? (o.rest === "top" ? v - base : base - v) * k * 100 : NaN));
    this.maxTravel = Math.max(10, ...this.travel.filter(fin));
    this.maxSpeed = Math.max(0.3, ...Array.from(o.vy).filter(fin).map(Math.abs));
  }

  // height needed to show everything at width W
  neededHeight(W) {
    const u = W / 360, nA = liveAngles(this.r).length, nC = getLift(this.r.lift).checks.length;
    return Math.ceil((16 + 62 + 50 + 16 + 92 + 26 + 18 + 54 + (nA ? 24 + 22 * nA : 0) + 18 + 19 * nC + 14 + 70 + 16) * u);
  }

  draw(ctx, i, X, Y, W, H) {
    const r = this.r, o = r._overlay, u = W / 360; // design units: panel is 360 wide
    const F = (wt, px, mono) => `${wt} ${px * u}px ${mono ? MONO : SANS}`;
    const L = (t, x, yy, opt) => label(ctx, t, x, yy, u, opt);
    ctx.save();
    ctx.translate(X, Y);
    hudBackground(ctx, 0, 0, W, H, u);
    brackets(ctx, 6 * u, 6 * u, W - 12 * u, H - 12 * u, 10 * u, rgba(C.cyan, 0.55), 1.2 * u);
    ctx.textBaseline = "alphabetic"; ctx.textAlign = "left";
    const pad = 16 * u;
    let y = pad;

    // header: lift + set score ring
    const { k, label: ph } = phase(r, i);
    ctx.fillStyle = C.text; ctx.font = F(800, 19);
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${1.5 * u}px`;
    ctx.fillText(r.liftLabel.toUpperCase(), pad, y + 18 * u);
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";
    ctx.fillStyle = C.cyan; ctx.beginPath(); ctx.arc(pad + 3 * u, y + 32 * u, 2.5 * u, 0, 7); ctx.fill();
    const sub = `${r.weight ? `${r.weight} ${r.unit} · ` : ""}${k >= 0 ? `rep ${k + 1}/${r.reps.length}` : `${r.reps.length} reps`} · ${ph}`;
    L(sub.toUpperCase(), pad + 10 * u, y + 35 * u, { size: 9, color: C.soft, font: MONO, weight: 600 });
    const sc = r.set.mean_score, rr = 21 * u, rcx = W - pad - rr - 2 * u;
    scoreRing(ctx, rcx, y + 22 * u, rr, sc, u);
    L(sc == null ? "NOT SCORED" : "SET SCORE", rcx - rr - 8 * u, y + 18 * u, { size: 8, align: "right" });
    if (r.set.n_checks) L(`${r.set.confidence ? `${r.set.confidence} conf · ` : ""}${r.set.measured}/${r.set.n_checks} seen`.toUpperCase(), rcx - rr - 8 * u, y + 31 * u, { size: 7, align: "right", font: MONO, weight: 500 });
    y += 62 * u;

    // rep chips
    const n = r.reps.length, gap = 6 * u, cw = Math.min(64 * u, (W - 2 * pad - gap * (n - 1)) / Math.max(1, n));
    r.reps.forEach((rep, j) => {
      const x = pad + j * (cw + gap), done = i >= rep.end, cur = j === k, col = done ? scoreColor(rep.score) : C.muted;
      chamfer(ctx, x, y, cw, 38 * u, 7 * u);
      ctx.fillStyle = cur ? "rgba(215,255,63,0.08)" : C.card; ctx.fill();
      if (cur) glow(ctx, C.accent, 10 * u);
      ctx.strokeStyle = cur ? C.accent : C.line; ctx.lineWidth = (cur ? 1.5 : 1) * u; ctx.stroke(); noGlow(ctx);
      L(`REP ${String(j + 1).padStart(2, "0")}`, x + 7 * u, y + 12 * u, { size: 7.5, font: MONO, color: cur ? C.accent : C.muted });
      ctx.fillStyle = col; ctx.font = F(800, 15, true);
      ctx.fillText(done ? (rep.score ?? "–") : "···", x + 7 * u, y + 30 * u);
      if (done && rep.score != null) { ctx.fillStyle = rgba(col, 0.9); ctx.fillRect(x + 7 * u, y + 34 * u, (cw - 14 * u) * rep.score / 100, 1.5 * u); }
    });
    y += 50 * u;

    // chart: bar travel over the whole clip, reps shaded, playhead
    const cx = pad, cwid = W - 2 * pad, chH = 92 * u, spH = 26 * u, boxH = chH + spH + 6 * u;
    L(getLift(r.lift).signal === "bar" ? "BAR TRAVEL" : "BODY TRAVEL", cx, y + 10 * u);
    L(`T ${(i / r.fps).toFixed(1)} / ${(r.frames / r.fps).toFixed(1)} S`, W - pad, y + 10 * u, { size: 8, align: "right", font: MONO, color: C.soft, weight: 600 });
    y += 16 * u;
    const N = r.frames, px = (j) => cx + (j / Math.max(1, N - 1)) * cwid;
    card(ctx, cx, y, cwid, boxH, 6 * u, u);
    ctx.save(); ctx.beginPath(); ctx.rect(cx, y, cwid, boxH); ctx.clip();
    // grid
    ctx.strokeStyle = "rgba(120,170,255,0.08)"; ctx.lineWidth = Math.max(1, 0.5 * u); ctx.beginPath();
    for (let g = 1; g < 4; g++) { const gy = y + 14 * u + (g / 4) * (chH - 18 * u); ctx.moveTo(cx, gy); ctx.lineTo(cx + cwid, gy); }
    for (let g = 1; g < 12; g++) { const gx = cx + (g / 12) * cwid; ctx.moveTo(gx, y); ctx.lineTo(gx, y + chH); }
    ctx.stroke();
    r.reps.forEach((rep, j) => {
      ctx.fillStyle = j === k ? "rgba(215,255,63,0.09)" : "rgba(120,170,255,0.05)";
      ctx.fillRect(px(rep.start), y, px(rep.end) - px(rep.start), boxH);
      if (j === k) { ctx.fillStyle = rgba(C.accent, 0.6); ctx.fillRect(px(rep.start), y, px(rep.end) - px(rep.start), 1.5 * u); }
      L(String(j + 1).padStart(2, "0"), px(rep.turn), y + 11 * u, { size: 7, align: "center", font: MONO, color: j === k ? C.accent : C.muted });
    });
    const ty = (v) => y + 14 * u + (v / this.maxTravel) * (chH - 18 * u); // travel grows downward like the bar
    const path = (from, to) => {
      ctx.beginPath();
      let s = false;
      for (let j = from; j <= to; j++) {
        const v = this.travel[j]; if (!fin(v)) { s = false; continue; }
        if (!s) { ctx.moveTo(px(j), ty(v)); s = true; } else ctx.lineTo(px(j), ty(v));
      }
    };
    ctx.lineJoin = "round";
    path(0, N - 1); ctx.strokeStyle = "rgba(46,230,255,0.22)"; ctx.lineWidth = 1.2 * u; ctx.stroke();
    // filled area under the played part
    const g = ctx.createLinearGradient(0, ty(0), 0, ty(this.maxTravel));
    g.addColorStop(0, "rgba(46,230,255,0.02)"); g.addColorStop(1, "rgba(46,230,255,0.22)");
    ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(px(0), ty(0));
    for (let j = 0; j <= i; j++) { const v = this.travel[j]; if (fin(v)) ctx.lineTo(px(j), ty(v)); }
    ctx.lineTo(px(i), ty(0)); ctx.closePath(); ctx.fill();
    path(0, i); ctx.strokeStyle = rgba(C.cyan, 0.3); ctx.lineWidth = 6 * u; ctx.stroke();
    ctx.strokeStyle = C.cyan; ctx.lineWidth = 2 * u; ctx.stroke();
    L("0", cx + 4 * u, ty(0) - 3 * u, { size: 7, font: MONO });
    L(`${Math.round(this.maxTravel)} CM`, cx + 4 * u, ty(this.maxTravel) - 3 * u, { size: 7, font: MONO });
    // speed strip
    const sy = y + chH + 3 * u, mid = sy + spH / 2;
    ctx.fillStyle = "rgba(120,170,255,0.15)"; ctx.fillRect(cx, mid, cwid, Math.max(1, 0.5 * u));
    for (let j = 0; j <= i; j += Math.max(1, Math.round(N / 180))) {
      const v = o.vy[j]; if (!fin(v)) continue;
      const hgt = (Math.abs(v) / this.maxSpeed) * (spH / 2);
      ctx.fillStyle = v >= 0 ? C.cyan : C.pink;
      ctx.fillRect(px(j), v >= 0 ? mid - hgt : mid, Math.max(1, cwid / 240), hgt);
    }
    // playhead
    glow(ctx, C.accent, 8 * u);
    ctx.strokeStyle = C.accent; ctx.lineWidth = 1.2 * u; ctx.beginPath(); ctx.moveTo(px(i), y); ctx.lineTo(px(i), y + boxH); ctx.stroke();
    if (fin(this.travel[i])) {
      ctx.fillStyle = C.bg0; ctx.beginPath(); ctx.arc(px(i), ty(this.travel[i]), 4.5 * u, 0, 7); ctx.fill();
      ctx.strokeStyle = C.accent; ctx.lineWidth = 1.8 * u; ctx.stroke();
    }
    noGlow(ctx);
    ctx.restore();
    y += boxH + 12 * u;

    // live speed
    const v = o.vy[i];
    L("BAR SPEED", pad, y + 6 * u, { size: 7.5 });
    const vs = fin(v) ? Math.abs(v).toFixed(2) : "–";
    const moving = fin(v) && Math.abs(v) > 0.12; // below this is jitter, not movement
    const dcol = !moving ? C.muted : v > 0 ? C.cyan : C.pink;
    ctx.fillStyle = C.text; ctx.font = F(700, 34, true);
    glow(ctx, rgba(dcol, 0.7), 14 * u); ctx.fillText(vs, pad, y + 40 * u); noGlow(ctx);
    const vw = ctx.measureText(vs).width;
    L(r.speed_unit.toUpperCase(), pad + vw + 6 * u, y + 40 * u, { size: 9, font: MONO, color: C.soft });
    // direction chip
    const dt = !moving ? "■ STILL" : v > 0 ? "▲ MOVING UP" : "▼ MOVING DOWN";
    ctx.font = F(700, 9, true); const dw = ctx.measureText(dt).width + 22 * u;
    chamfer(ctx, W - pad - dw, y + 16 * u, dw, 20 * u, 5 * u);
    ctx.fillStyle = rgba(dcol === C.muted ? "#7487a8" : dcol, 0.12); ctx.fill();
    ctx.strokeStyle = rgba(dcol === C.muted ? "#7487a8" : dcol, 0.7); ctx.lineWidth = 1 * u; ctx.stroke();
    L(dt, W - pad - dw / 2, y + 29.5 * u, { size: 8.5, align: "center", font: MONO, color: dcol });
    y += 54 * u;

    // live angles
    const live = liveAngles(r);
    if (live.length && o.angles && Object.keys(o.angles).length) {
      L("LIVE ANGLES", pad, y + 10 * u, { size: 7.5 });
      y += 18 * u;
      live.forEach(([lab, key], j) => {
        const hidden = o.legsHidden && o.legsHidden[i] && ["knee", "hip", "lean"].includes(key);
        const val = o.angles[key] ? o.angles[key][i] : NaN;
        badge(ctx, pad + 8 * u, y + 7 * u, 8 * u, j + 1, u);
        ctx.textAlign = "left"; ctx.fillStyle = C.text; ctx.font = F(600, 12.5); ctx.fillText(lab, pad + 24 * u, y + 11.5 * u);
        const ok = !hidden && fin(val);
        gauge(ctx, pad + 112 * u, y + 6 * u, W - 2 * pad - 112 * u - 64 * u, 2 * u, ok ? Math.min(180, Math.abs(val)) / 180 : NaN, C.accent);
        ctx.textAlign = "right"; ctx.font = F(700, 14, true);
        ctx.fillStyle = ok ? C.accent : C.muted;
        ctx.fillText(hidden ? "HIDDEN" : ok ? `${Math.round(val)}°` : "–", W - pad, y + 12 * u);
        ctx.textAlign = "left";
        y += 22 * u;
      });
      y += 6 * u;
    }

    // checks for the current (or last finished) rep
    const done = r.reps.filter((rep) => i >= rep.end).length;
    const show = k >= 0 ? k : done - 1;
    if (show >= 0) {
      const rep = r.reps[show], finished = i >= rep.end;
      L(`REP ${show + 1} CHECKS · ${!finished ? "MEASURING…" : rep.score == null ? "NOT SCORED" : `SCORE ${rep.score}`}`, pad, y + 10 * u, { size: 7.5, color: finished ? C.soft : C.muted });
      L("GOAL", W - pad - 72 * u, y + 10 * u, { size: 7, align: "right" }); L("RESULT", W - pad, y + 10 * u, { size: 7, align: "right" });
      y += 18 * u;
      rep.checks.forEach((c, n) => {
        if (y > H - 64 * u) return;
        const [mark, col] = finished ? STATUS[c.status] : ["…", C.muted];
        if (n % 2 === 0) { ctx.fillStyle = "rgba(120,170,255,0.04)"; ctx.fillRect(pad - 4 * u, y - 1 * u, W - 2 * pad + 8 * u, 17 * u); }
        chamfer(ctx, pad, y + 1.5 * u, 12 * u, 12 * u, 3 * u);
        ctx.fillStyle = rgba(col === C.muted ? "#7487a8" : col, 0.16); ctx.fill();
        ctx.fillStyle = col; ctx.font = F(800, 9, true); ctx.textAlign = "center"; ctx.fillText(mark, pad + 6 * u, y + 10.8 * u); ctx.textAlign = "left";
        ctx.fillStyle = finished ? C.text : C.muted; ctx.font = F(500, 12); ctx.fillText(c.label, pad + 18 * u, y + 11 * u);
        ctx.textAlign = "right"; ctx.fillStyle = C.muted; ctx.font = F(500, 9.5, true); ctx.fillText(fmtGoal(c), W - pad - 72 * u, y + 11 * u);
        ctx.fillStyle = finished ? col : C.muted; ctx.font = F(700, 11, true);
        ctx.fillText(!finished ? "" : c.status === "n/a" ? "not seen" : fmtValue(c.value, c.unit), W - pad, y + 11 * u);
        ctx.textAlign = "left";
        y += 19 * u;
      });
      L(`180° = STRAIGHT JOINT${rep.checks.some((c) => c.unit === "torso") ? " · TORSO = SHOULDER-TO-HIP LENGTH" : ""}`, pad, y + 8 * u, { size: 6.5, weight: 500 });
      y += 14 * u;
      // cue banner
      if (finished) {
        const bad = rep.checks.find((c) => c.status === "fix") || rep.checks.find((c) => c.status === "borderline");
        const text = bad ? bad.cue : "Every measured check on target. Nice rep.";
        const col = bad ? (bad.status === "fix" ? C.red : C.amber) : C.green;
        ctx.font = F(600, 12);
        const lines = wrap(ctx, text, W - 2 * pad - 24 * u).slice(0, 3);
        const bh = (lines.length * 16 + 14) * u, by = Math.min(y + 6 * u, H - bh - pad);
        chamfer(ctx, pad, by, W - 2 * pad, bh, 8 * u);
        ctx.fillStyle = rgba(col, 0.1); ctx.fill();
        ctx.strokeStyle = rgba(col, 0.45); ctx.lineWidth = 1 * u; ctx.stroke();
        glow(ctx, col, 8 * u); ctx.fillStyle = col; ctx.fillRect(pad, by + 8 * u, 2.5 * u, bh - 8 * u); noGlow(ctx);
        ctx.fillStyle = C.text; ctx.font = F(600, 12);
        lines.forEach((ln, j) => ctx.fillText(ln, pad + 12 * u, by + (19 + j * 16) * u));
      }
    }
    ctx.restore();
  }
}
