// Live analysis panel drawn on a canvas (on screen, and into the exported video).
import { getLift } from "./lifts.js";
import { fmtGoal, fmtValue } from "./format.js";

const fin = Number.isFinite;
const BG = "#10161e", LINE = "#243041", TEXT = "#e5e7eb", MUTED = "#94a3b8";
const ACCENT = "#facc15", CYAN = "#22d3ee", PINK = "#f472b6", GREEN = "#4ade80", AMBER = "#fbbf24", RED = "#f87171";
const scoreColor = (s) => (s == null ? TEXT : s >= 80 ? GREEN : s >= 50 ? AMBER : RED);
const STATUS = { "on target": ["✓", GREEN], borderline: ["~", AMBER], fix: ["✗", RED], "n/a": ["·", MUTED] };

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
    const F = (wt, px) => `${wt} ${px * u}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.save();
    ctx.translate(X, Y);
    ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = "alphabetic"; ctx.textAlign = "left";
    const pad = 16 * u;
    let y = pad;

    // header: lift + set score
    const { k, label } = phase(r, i);
    ctx.fillStyle = TEXT; ctx.font = F(800, 19);
    ctx.fillText(r.liftLabel.toUpperCase(), pad, y + 18 * u);
    ctx.fillStyle = MUTED; ctx.font = F(500, 12);
    const sub = `${r.weight ? `${r.weight} ${r.unit} · ` : ""}${k >= 0 ? `rep ${k + 1} of ${r.reps.length}` : `${r.reps.length} reps`} · ${label}`;
    ctx.fillText(sub, pad, y + 36 * u);
    const sc = r.set.mean_score;
    ctx.textAlign = "right";
    ctx.fillStyle = MUTED; ctx.font = F(600, 11); ctx.fillText(sc == null ? "NOT SCORED" : "SET SCORE", W - pad, y + 8 * u);
    ctx.fillStyle = sc == null ? MUTED : scoreColor(sc); ctx.font = F(900, 30); ctx.fillText(sc ?? "–", W - pad, y + 38 * u);
    if (r.set.n_checks) { ctx.font = F(500, 10); ctx.fillStyle = MUTED; ctx.fillText(`${r.set.confidence ? `${r.set.confidence} conf · ` : ""}${r.set.measured}/${r.set.n_checks} seen`, W - pad, y + 50 * u); }
    ctx.textAlign = "left";
    y += 62 * u;

    // rep chips
    const n = r.reps.length, gap = 6 * u, cw = Math.min(64 * u, (W - 2 * pad - gap * (n - 1)) / Math.max(1, n));
    r.reps.forEach((rep, j) => {
      const x = pad + j * (cw + gap), done = i >= rep.end;
      ctx.fillStyle = "#0b1016"; ctx.fillRect(x, y, cw, 38 * u);
      ctx.strokeStyle = j === k ? ACCENT : LINE; ctx.lineWidth = (j === k ? 2 : 1) * u; ctx.strokeRect(x, y, cw, 38 * u);
      ctx.fillStyle = MUTED; ctx.font = F(600, 9); ctx.fillText(`REP ${j + 1}`, x + 6 * u, y + 12 * u);
      ctx.fillStyle = done ? scoreColor(rep.score) : MUTED; ctx.font = F(800, 16);
      ctx.fillText(done ? (rep.score ?? "–") : "…", x + 6 * u, y + 31 * u);
    });
    y += 50 * u;

    // chart: bar travel over the whole clip, reps shaded, playhead
    const cx = pad, cwid = W - 2 * pad, chH = 92 * u, spH = 26 * u;
    ctx.fillStyle = MUTED; ctx.font = F(600, 11);
    ctx.fillText(getLift(r.lift).signal === "bar" ? "BAR TRAVEL" : "BODY TRAVEL", cx, y + 10 * u);
    ctx.textAlign = "right"; ctx.fillText(`${(i / r.fps).toFixed(1)} / ${(r.frames / r.fps).toFixed(1)} s`, W - pad, y + 10 * u);
    ctx.textAlign = "left";
    y += 16 * u;
    const N = r.frames, px = (j) => cx + (j / Math.max(1, N - 1)) * cwid;
    ctx.fillStyle = "#0b1016"; ctx.fillRect(cx, y, cwid, chH + spH + 6 * u);
    r.reps.forEach((rep, j) => {
      ctx.fillStyle = j === k ? "rgba(250,204,21,0.14)" : "rgba(148,163,184,0.08)";
      ctx.fillRect(px(rep.start), y, px(rep.end) - px(rep.start), chH + spH + 6 * u);
      ctx.fillStyle = MUTED; ctx.font = F(700, 9); ctx.fillText(String(j + 1), px(rep.turn) - 3 * u, y + 11 * u);
    });
    const ty = (v) => y + 14 * u + (v / this.maxTravel) * (chH - 18 * u); // travel grows downward like the bar
    const line = (from, to, col, width) => {
      ctx.strokeStyle = col; ctx.lineWidth = width * u; ctx.lineJoin = "round"; ctx.beginPath();
      let s = false;
      for (let j = from; j <= to; j++) {
        const v = this.travel[j]; if (!fin(v)) { s = false; continue; }
        if (!s) { ctx.moveTo(px(j), ty(v)); s = true; } else ctx.lineTo(px(j), ty(v));
      }
      ctx.stroke();
    };
    line(0, N - 1, "rgba(34,211,238,0.35)", 1.5);
    line(0, i, CYAN, 2.5);
    ctx.fillStyle = MUTED; ctx.font = F(500, 9);
    ctx.fillText("0", cx + 3 * u, ty(0) - 3 * u);
    ctx.fillText(`${Math.round(this.maxTravel)} cm`, cx + 3 * u, ty(this.maxTravel) - 3 * u);
    // speed strip
    const sy = y + chH + 3 * u, mid = sy + spH / 2;
    for (let j = 0; j <= i; j += Math.max(1, Math.round(N / 180))) {
      const v = o.vy[j]; if (!fin(v)) continue;
      const hgt = (Math.abs(v) / this.maxSpeed) * (spH / 2);
      ctx.fillStyle = v >= 0 ? CYAN : PINK;
      ctx.fillRect(px(j), v >= 0 ? mid - hgt : mid, Math.max(1, cwid / 180), hgt);
    }
    // playhead
    ctx.strokeStyle = TEXT; ctx.lineWidth = 1.5 * u; ctx.beginPath(); ctx.moveTo(px(i), y); ctx.lineTo(px(i), y + chH + spH + 6 * u); ctx.stroke();
    if (fin(this.travel[i])) { ctx.fillStyle = TEXT; ctx.beginPath(); ctx.arc(px(i), ty(this.travel[i]), 4 * u, 0, 7); ctx.fill(); }
    y += chH + spH + 18 * u;

    // live speed
    const v = o.vy[i];
    ctx.fillStyle = TEXT; ctx.font = F(900, 40);
    const vs = fin(v) ? Math.abs(v).toFixed(2) : "–";
    ctx.fillText(vs, pad, y + 36 * u);
    const vw = ctx.measureText(vs).width;
    ctx.fillStyle = MUTED; ctx.font = F(600, 13); ctx.fillText(r.speed_unit, pad + vw + 6 * u, y + 36 * u);
    const moving = fin(v) && Math.abs(v) > 0.12; // below this is jitter, not movement
    ctx.fillStyle = !moving ? MUTED : v > 0 ? CYAN : PINK; ctx.font = F(700, 12);
    ctx.textAlign = "right";
    ctx.fillText(!moving ? "■ still" : v > 0 ? "▲ moving up" : "▼ moving down", W - pad, y + 22 * u);
    ctx.fillStyle = MUTED; ctx.font = F(500, 11); ctx.fillText("bar speed now", W - pad, y + 38 * u);
    ctx.textAlign = "left";
    y += 54 * u;

    // live angles
    const live = liveAngles(r);
    if (live.length && o.angles && Object.keys(o.angles).length) {
      ctx.fillStyle = MUTED; ctx.font = F(600, 11); ctx.fillText("LIVE ANGLES", pad, y + 10 * u);
      y += 18 * u;
      live.forEach(([lab, key], j) => {
        const hidden = o.legsHidden && o.legsHidden[i] && ["knee", "hip", "lean"].includes(key);
        const val = o.angles[key] ? o.angles[key][i] : NaN;
        ctx.fillStyle = ACCENT; ctx.beginPath(); ctx.arc(pad + 8 * u, y + 7 * u, 8 * u, 0, 7); ctx.fill();
        ctx.fillStyle = "#111"; ctx.font = F(800, 10); ctx.textAlign = "center"; ctx.fillText(String(j + 1), pad + 8 * u, y + 10.5 * u);
        ctx.textAlign = "left"; ctx.fillStyle = TEXT; ctx.font = F(600, 13); ctx.fillText(lab, pad + 24 * u, y + 12 * u);
        ctx.textAlign = "right"; ctx.font = F(800, 15);
        ctx.fillStyle = hidden || !fin(val) ? MUTED : ACCENT;
        ctx.fillText(hidden ? "hidden" : fin(val) ? `${Math.round(val)}°` : "–", W - pad, y + 12 * u);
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
      ctx.fillStyle = MUTED; ctx.font = F(600, 11);
      ctx.fillText(`REP ${show + 1} CHECKS · ${!finished ? "measuring…" : rep.score == null ? "not scored" : `SCORE ${rep.score}`}`, pad, y + 10 * u);
      ctx.textAlign = "right"; ctx.fillText("GOAL", W - pad - 72 * u, y + 10 * u); ctx.fillText("RESULT", W - pad, y + 10 * u);
      ctx.textAlign = "left";
      y += 18 * u;
      for (const c of rep.checks) {
        if (y > H - 64 * u) break;
        const [mark, col] = finished ? STATUS[c.status] : ["…", MUTED];
        ctx.fillStyle = col; ctx.font = F(800, 13); ctx.fillText(mark, pad, y + 11 * u);
        ctx.fillStyle = finished ? TEXT : MUTED; ctx.font = F(500, 12); ctx.fillText(c.label, pad + 18 * u, y + 11 * u);
        ctx.textAlign = "right"; ctx.fillStyle = MUTED; ctx.font = F(500, 10.5); ctx.fillText(fmtGoal(c), W - pad - 72 * u, y + 11 * u); ctx.textAlign = "left";
        ctx.textAlign = "right"; ctx.fillStyle = finished ? col : MUTED; ctx.font = F(600, 12);
        ctx.fillText(!finished ? "" : c.status === "n/a" ? "not seen" : fmtValue(c.value, c.unit), W - pad, y + 11 * u);
        ctx.textAlign = "left";
        y += 19 * u;
      }
      ctx.fillStyle = MUTED; ctx.font = F(500, 10);
      ctx.fillText(`180° = straight joint${rep.checks.some((c) => c.unit === "torso") ? " · torso = shoulder-to-hip length" : ""}`, pad, y + 8 * u);
      y += 14 * u;
      // cue banner
      if (finished) {
        const bad = rep.checks.find((c) => c.status === "fix") || rep.checks.find((c) => c.status === "borderline");
        const text = bad ? bad.cue : "Every measured check on target. Nice rep.";
        ctx.font = F(700, 12);
        const lines = wrap(ctx, text, W - 2 * pad - 20 * u).slice(0, 3);
        const bh = (lines.length * 16 + 14) * u, by = Math.min(y + 6 * u, H - bh - pad);
        ctx.fillStyle = bad ? (bad.status === "fix" ? "rgba(248,113,113,0.18)" : "rgba(251,191,36,0.16)") : "rgba(74,222,128,0.16)";
        ctx.fillRect(pad, by, W - 2 * pad, bh);
        ctx.fillStyle = bad ? (bad.status === "fix" ? RED : AMBER) : GREEN;
        ctx.fillRect(pad, by, 3 * u, bh);
        ctx.fillStyle = TEXT;
        lines.forEach((ln, j) => ctx.fillText(ln, pad + 12 * u, by + (19 + j * 16) * u));
      }
    }
    ctx.restore();
  }
}
