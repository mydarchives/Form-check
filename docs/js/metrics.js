// Scene setup and per-rep metrics (port of formcheck/metrics.py).
// Points are {x: Float64Array, y: Float64Array} over frames.
import { gradient, isFin, nanMax, nanMedian, nanMin } from "./signals.js";

export const LM = { NOSE: 0, L_EAR: 7, R_EAR: 8, L_SHOULDER: 11, R_SHOULDER: 12, L_HIP: 23, R_HIP: 24 };
export const SIDE = {
  left: { shoulder: 11, elbow: 13, wrist: 15, hip: 23, knee: 25, ankle: 27, heel: 29, foot: 31 },
  right: { shoulder: 12, elbow: 14, wrist: 16, hip: 24, knee: 26, ankle: 28, heel: 30, foot: 32 },
};
const PLATE_DIAMETER_M = 0.45;
const SMALL_PLATE_RATIO = 0.3; // plate radius / shoulder-hip length; a 45 cm plate is ~0.4-0.5 side-on
const ASSUMED_TORSO_M = 0.5;
const NOSE_HEIGHT_FRAC = 0.92;

// ---- pose helpers -------------------------------------------------------
export function point(pose, j) {
  const n = pose.n, x = new Float64Array(n), y = new Float64Array(n);
  for (let i = 0; i < n; i++) { x[i] = pose.xy[(i * 33 + j) * 2]; y[i] = pose.xy[(i * 33 + j) * 2 + 1]; }
  return { x, y };
}
const map2 = (a, b, f) => { const n = a.x.length, x = new Float64Array(n), y = new Float64Array(n);
  for (let i = 0; i < n; i++) { const r = f(a.x[i], a.y[i], b.x[i], b.y[i]); x[i] = r[0]; y[i] = r[1]; } return { x, y }; };
const mid = (a, b) => map2(a, b, (ax, ay, bx, by) => [(ax + bx) / 2, (ay + by) / 2]);
const dist = (a, b) => Float64Array.from(a.x, (_, i) => Math.hypot(a.x[i] - b.x[i], a.y[i] - b.y[i]));

export function detectionRate(pose) {
  let k = 0;
  // any landmark: the backup tracker leaves points it can't see (e.g. the head) empty
  for (let i = 0; i < pose.n; i++) {
    for (let j = 0; j < 33; j++) if (isFin(pose.xy[i * 66 + 2 * j])) { k++; break; }
  }
  return pose.n ? k / pose.n : 0;
}

export function visibleSide(pose) {
  const keys = ["shoulder", "elbow", "hip", "knee", "ankle"];
  const score = {};
  for (const s of ["left", "right"]) {
    let tot = 0, cnt = 0;
    for (const k of keys) for (let i = 0; i < pose.n; i++) { tot += pose.vis[i * 33 + SIDE[s][k]]; cnt++; }
    score[s] = tot / cnt;
  }
  return score.left >= score.right ? "left" : "right";
}

function jointAngle(a, b, c) {
  return Float64Array.from(a.x, (_, i) => {
    const v1x = a.x[i] - b.x[i], v1y = a.y[i] - b.y[i], v2x = c.x[i] - b.x[i], v2y = c.y[i] - b.y[i];
    const n = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
    return n ? Math.acos(Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / n))) * 180 / Math.PI : NaN;
  });
}
function leanFromVertical(top, bottom) {
  return Float64Array.from(top.x, (_, i) =>
    Math.atan2(Math.abs(top.x[i] - bottom.x[i]), -(top.y[i] - bottom.y[i])) * 180 / Math.PI);
}

// ---- scene ---------------------------------------------------------------
export function buildScene(pose, bar, fps, standing, heightM, facing, midfootPx) {
  const sc = { side: null, facing: 1, midfoot_x: null, m_per_px: null, scale_source: "none",
               camera_ratio: null, camera_ok: "unknown", notes: [] };
  const havePose = pose && detectionRate(pose) > 0.2;
  const sel = (arr) => (standing && standing.some(Boolean) ? Array.from(arr).filter((_, i) => standing[i]) : Array.from(arr));
  if (havePose) {
    sc.side = visibleSide(pose);
    const s = SIDE[sc.side];
    const heel = point(pose, s.heel), toe = point(pose, s.foot);
    if (!facing) sc.facing = nanMedian(Float64Array.from(heel.x, (_, i) => toe.x[i] - heel.x[i])) >= 0 ? 1 : -1;
    if (midfootPx == null) {
      sc.midfoot_x = nanMedian(sel(Float64Array.from(heel.x, (_, i) => heel.x[i] + 0.45 * (toe.x[i] - heel.x[i]))));
    }
    const shSep = dist(point(pose, LM.L_SHOULDER), point(pose, LM.R_SHOULDER));
    const hpSep = dist(point(pose, LM.L_HIP), point(pose, LM.R_HIP));
    const torso = dist(point(pose, s.shoulder), point(pose, s.hip));
    const ratio = nanMedian(Float64Array.from(shSep, (_, i) => (shSep[i] + hpSep[i]) / 2 / torso[i]));
    sc.camera_ratio = ratio;
    sc.camera_ok = ratio < 0.3 ? "good" : ratio < 0.5 ? "borderline" : "not side-on";
    if (sc.camera_ok !== "good") sc.notes.push(`camera is ${sc.camera_ok} (L/R separation ${ratio.toFixed(2)} of torso); forward/back numbers (bar vs mid-foot, drift) aren't scored. Film from straight side-on, level with the bar`);
  }
  if (facing) sc.facing = facing.toLowerCase().startsWith("r") ? 1 : -1;
  if (midfootPx != null) sc.midfoot_x = midfootPx;

  // scale: every full-size plate (45 lb / 20 kg and up, iron or bumper) is 45 cm across,
  // whatever its weight or thickness. A plate much smaller than the body suggests is a
  // small plate of unknown size: measure from the body instead
  let smallPlate = false;
  if (bar && bar.source === "plate" && isFin(bar.radius_px)) {
    if (havePose) {
      const s = SIDE[sc.side];
      const torso = nanMedian(dist(point(pose, s.shoulder), point(pose, s.hip)));
      smallPlate = torso > 0 && bar.radius_px / torso < SMALL_PLATE_RATIO;
    }
    if (!smallPlate) {
      sc.m_per_px = PLATE_DIAMETER_M / 2 / bar.radius_px;
      sc.scale_source = "plate";
    }
  }
  if (sc.m_per_px == null && havePose && heightM) {
    const s = SIDE[sc.side];
    const heel = point(pose, s.heel), nose = point(pose, LM.NOSE);
    const span = nanMedian(sel(Float64Array.from(heel.y, (_, i) => heel.y[i] - nose.y[i])));
    if (span > 0) { sc.m_per_px = heightM * NOSE_HEIGHT_FRAC / span; sc.scale_source = "height"; }
  }
  if (sc.m_per_px == null && havePose) {
    const s = SIDE[sc.side];
    const torso = nanMedian(dist(point(pose, s.shoulder), point(pose, s.hip)));
    if (torso > 0) {
      sc.m_per_px = ASSUMED_TORSO_M / torso;
      sc.scale_source = "torso (rough)";
      sc.notes.push((smallPlate ? "the plate looks smaller than a standard 45 cm plate, so distances use body size instead"
        : "no plate or height given: distances use body size") + " (an assumed 50 cm torso) and may be off by 10-20%");
    }
  }
  return sc;
}

// ---- per-frame series ------------------------------------------------------
export function buildSeries(lift, bar, pose, scene, fps) {
  let angles = {}, points = {};
  if (pose && scene.side) {
    const s = SIDE[scene.side];
    for (const [k, j] of Object.entries(s)) points[k] = point(pose, j);
    points.nose = point(pose, LM.NOSE);
    points.ear = point(pose, scene.side === "left" ? LM.L_EAR : LM.R_EAR);
    points.shoulders = mid(point(pose, LM.L_SHOULDER), point(pose, LM.R_SHOULDER));
    points.hips = mid(point(pose, LM.L_HIP), point(pose, LM.R_HIP));
    const p = points;
    angles = {
      knee: jointAngle(p.hip, p.knee, p.ankle),
      hip: jointAngle(p.shoulder, p.hip, p.knee),
      elbow: jointAngle(p.shoulder, p.elbow, p.wrist),
      lean: leanFromVertical(p.shoulder, p.hip),
      shin: leanFromVertical(p.knee, p.ankle),
    };
  }
  let x, y;
  if (lift.signal === "shoulders") {
    if (!points.shoulders) throw new Error(`${lift.label} needs body tracking, but no person was detected`);
    ({ x, y } = points.shoulders);
  } else ({ x, y } = bar);
  const k = scene.m_per_px || 1;
  const vy = Float64Array.from(gradient(y, fps), (v) => -v * k);
  let legsHidden = null;
  if (points.hip) {
    const s = SIDE[scene.side];
    legsHidden = Array.from({ length: pose.n }, (_, i) =>
      Math.min(pose.vis[i * 33 + s.hip], pose.vis[i * 33 + s.knee]) < 0.5);
    if (bar && bar.source === "plate") {
      for (let i = 0; i < pose.n; i++) {
        const r = isFin(bar.r[i]) ? bar.r[i] : bar.radius_px;
        for (const j of ["hip", "knee"]) {
          if (Math.hypot(points[j].x[i] - bar.x[i], points[j].y[i] - bar.y[i]) < 0.8 * r) legsHidden[i] = true; // well inside the plate (a joint on its rim is seen)
        }
      }
    }
  }
  return { x, y, vy, angles, points, legsHidden };
}

const at = (a, i) => (a && i >= 0 && i < a.length ? a[i] : NaN);
const med = (a, i, half) => nanMedian(a.slice(Math.max(0, i - half), i + half + 1));

// Shoulder position in support lifts (dips): shrug_ratio = ear-to-shoulder gap at the bottom
// / at the top (under 1 = shoulders creep toward the ears); shoulder_below_elbow_turn = how
// far the shoulder sinks below the elbow at the bottom, as a fraction of the upper arm.
function supportMetrics(P, s, t, e, half) {
  const n = P.shoulder.x.length, gap = new Float64Array(n);
  for (let i = 0; i < n; i++) gap[i] = Math.hypot(P.ear.x[i] - P.shoulder.x[i], P.ear.y[i] - P.shoulder.y[i]);
  const top = med(gap, s, half);
  const shrug = top && isFin(top) ? med(gap, t, 2) / top : NaN;
  const arms = [];
  for (let i = s; i <= e; i++) arms.push(Math.hypot(P.shoulder.x[i] - P.elbow.x[i], P.shoulder.y[i] - P.elbow.y[i]));
  const arm = nanMedian(arms);
  const drop = arm ? (P.shoulder.y[t] - P.elbow.y[t]) / arm : NaN;
  return { shrug_ratio: shrug, shoulder_below_elbow_turn: drop };
}

// largest angle within +-half frames of i: lockouts and full hangs are judged by the
// straightest moment at the rest position, not one exact frame
const mostOpen = (a, i, half) => {
  if (!a || i < 0 || i >= a.length) return NaN;
  const v = nanMax(a.slice(Math.max(0, i - half), i + half + 1));
  return Number.isFinite(v) ? v : NaN;
};

// how far the hip rises above where it was at the start of the rep, px (positive = up),
// smoothed over ~0.2 s so single-frame jitter isn't counted. Not measured when the plate
// hides the hips for much of the rep (the hip point jumps then).
function hipLift(hy, hid, s, e, fps) {
  if (hid) {
    let nh = 0; for (let i = s; i <= e; i++) if (hid[i]) nh++;
    if (nh / (e - s + 1) >= 0.3) return NaN;
  }
  const w = Math.max(1, Math.round(0.1 * fps));
  const seg = Array.from(hy.slice(s, e + 1), (v, i) => (hid && hid[s + i] ? NaN : v));
  if (!(seg.filter(Number.isFinite).length > 2 * w)) return NaN;
  let lo = Infinity;
  for (let i = 0; i < seg.length; i++) {
    const v = nanMedian(seg.slice(Math.max(0, i - w), i + w + 1));
    if (Number.isFinite(v) && v < lo) lo = v;
  }
  return lo === Infinity ? NaN : nanMedian(seg.slice(0, 2 * w + 1)) - lo;
}

export function repMetrics(rep, lift, ser, scene, fps) {
  const k = scene.m_per_px || NaN;
  const { start: s, turn: t, end: e } = rep;
  const { x, y } = ser;
  const m = { start: s, turn: t, end: e, t_start_s: s / fps, t_end_s: e / fps };
  const [ecc, con] = lift.rest === "top" ? [[s, t], [t, e]] : [[t, e], [s, t]];
  m.rom_m = Math.abs(y[t] - y[s]) * k;
  m.ecc_time_s = (ecc[1] - ecc[0]) / fps;
  m.con_time_s = (con[1] - con[0]) / fps;
  const conRom = Math.abs(y[con[1]] - y[con[0]]) * k;
  m.mean_con_vel = m.con_time_s > 0 ? conRom / m.con_time_s : NaN;
  const seg = ser.vy.slice(con[0], con[1] + 1);
  m.peak_con_vel = seg.length ? nanMax(seg) : NaN;
  const xs = x.slice(s, e + 1);
  m.drift_range_m = (nanMax(xs) - nanMin(xs)) * k;
  m.touch_x_px = x[t];
  if (scene.midfoot_x != null) {
    m.bar_vs_midfoot_start_m = (x[s] - scene.midfoot_x) * scene.facing * k;
    m.bar_vs_midfoot_turn_m = (x[t] - scene.midfoot_x) * scene.facing * k;
  }
  const half = Math.max(1, Math.round(0.25 * fps));
  const short = Math.max(1, Math.round(0.15 * fps));
  for (const j of ["knee", "hip", "elbow", "lean", "shin"]) {
    const a = ser.angles[j];
    const bends = ["knee", "hip", "elbow"].includes(j);
    const restAt = bends ? (i) => mostOpen(a, i, half) : (i) => at(a, i);
    // at the bottom of a lift that starts at the top (bench, dips) the arms or legs are
    // often behind the plate: use the median of ~0.3 s around the turn, not one frame
    const turnAt = bends && lift.rest === "top" ? (i) => (a ? med(a, i, short) : NaN) : (i) => at(a, i);
    m[`${j}_start_deg`] = restAt(s); m[`${j}_turn_deg`] = turnAt(t); m[`${j}_end_deg`] = restAt(e);
    if (a) { const w = a.slice(s, e + 1); m[`${j}_min_deg`] = nanMin(w); m[`${j}_max_deg`] = nanMax(w); }
  }
  m.lean_range_deg = (m.lean_max_deg ?? NaN) - (m.lean_min_deg ?? NaN);
  const P = ser.points, hid = ser.legsHidden;
  if (hid) {
    const w = hid.slice(Math.max(0, t - 3), t + 4);
    m.legs_hidden_at_turn = w.filter(Boolean).length / w.length > 0.5;
    m.legs_hidden_at_start = !!hid[s];
    m.legs_hidden_at_end = !!hid[e];
  }
  if (P.hip) {
    const femur = Math.hypot(P.hip.x[t] - P.knee.x[t], P.hip.y[t] - P.knee.y[t]);
    m.depth_margin = femur ? (P.hip.y[t] - P.knee.y[t]) / femur : NaN;
    const [c0, c1] = con, target = y[c0] + (y[c1] - y[c0]) / 3, sg = Math.sign(y[c1] - y[c0]);
    let third = Math.floor((c0 + c1) / 2);
    for (let i = c0; i <= c1; i++) if ((y[i] - target) * sg >= 0) { third = i; break; }
    m.lean_change_early_con_deg = at(ser.angles.lean, third) - at(ser.angles.lean, c0);
    m.nose_above_wrist_turn_m = (P.wrist.y[t] - P.nose.y[t]) * k;
    const torsos = [], hx = [];
    for (let i = s; i <= e; i++) { torsos.push(Math.hypot(P.shoulder.x[i] - P.hip.x[i], P.shoulder.y[i] - P.hip.y[i])); hx.push(P.hips.x[i]); }
    const torso = nanMedian(torsos);
    m.swing_ratio = torso ? (nanMax(hx) - nanMin(hx)) / torso : NaN;
    Object.assign(m, supportMetrics(P, s, t, e, half));
    // bench: hips rising off the bench during the rep, metres
    m.hip_lift_m = hipLift(P.hip.y, ser.legsHidden, s, e, fps) * k;
    // legs kicking: how much the knee bends and straightens during the rep
    const hid = ser.legsHidden;
    let nh = 0; if (hid) for (let i = s; i <= e; i++) if (hid[i]) nh++;
    const legsSeen = !hid || nh / (e - s + 1) < 0.3;
    m.knee_range_deg = legsSeen ? m.knee_max_deg - m.knee_min_deg : NaN;
  }
  for (const when of ["turn", "start", "end"]) {
    if (!m[`legs_hidden_at_${when}`]) continue;
    for (const j of ["knee", "hip", "lean", "shin"]) m[`${j}_${when}_deg`] = NaN;
    if (when === "turn") m.depth_margin = NaN;
  }
  const conStartIsTurn = lift.rest === "top";
  if (m[conStartIsTurn ? "legs_hidden_at_turn" : "legs_hidden_at_start"]) m.lean_change_early_con_deg = NaN;
  return m;
}

export function setMetrics(reps, mPerPx) {
  const out = {};
  if (!reps.length) return out;
  const medRom = nanMedian(reps.map((r) => r.rom_m));
  const medTouch = nanMedian(reps.map((r) => r.touch_x_px));
  for (const r of reps) {
    r.rom_offset_frac = medRom ? (r.rom_m - medRom) / medRom : NaN;
    r.touch_offset_m = (r.touch_x_px - medTouch) * (mPerPx || NaN);
  }
  const v = reps.map((r) => r.mean_con_vel);
  if (v.some(isFin)) {
    const best = v.length >= 2 ? nanMax(v.slice(0, 2)) : v[0];
    out.best_mcv = best;
    out.last_mcv = v[v.length - 1];
    out.velocity_loss_pct = best > 0 ? 100 * (best - out.last_mcv) / best : NaN;
    const vl = out.velocity_loss_pct;
    out.effort_hint = vl < 10 ? "easy" : vl < 20 ? "moderate" : vl < 35 ? "hard" : "near failure";
  }
  out.mean_rom_m = medRom;
  return out;
}
