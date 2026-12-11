// Session history saved in this browser (localStorage), and comparison with the last
// session of the same lift (same weight first). Port of formcheck/history.py.
const KEY = "formcheck.sessions.v1";
const fin = Number.isFinite;

export function loadSessions() {
  try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; }
}

function save(list) { localStorage.setItem(KEY, JSON.stringify(list)); }

const REP_FIELDS = ["score", "rom_m", "mean_con_vel", "peak_con_vel", "con_time_s", "drift_range_m",
  "depth_margin", "lean_turn_deg", "knee_turn_deg", "hip_turn_deg", "elbow_turn_deg"];

export function toSession(result, date) {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    date: date || new Date().toISOString().slice(0, 10),
    video: result.video, lift: result.lift, liftLabel: result.liftLabel,
    weight: result.weight, unit: result.unit, set: result.set, main_fix: result.main_fix,
    scale_source: result.scene.scale_source,
    reps: result.reps.map((r) => Object.fromEntries(REP_FIELDS.map((k) => [k, fin(r[k]) ? r[k] : null]))),
  };
}

export function addSession(s) { const l = loadSessions(); l.push(s); save(l); }
export function deleteSession(id) { save(loadSessions().filter((s) => s.id !== id)); }
export function clearSessions() { save([]); }

export function compare(sessions, result, excludeId = null) {
  const past = sessions.filter((s) => s.lift === result.lift && s.id !== excludeId);
  if (!past.length) return null;
  const w = result.weight;
  const same = past.filter((s) => w != null && Number(s.weight) === Number(w) && s.unit === result.unit);
  const pool = same.length ? same : past;
  const lastDate = pool.map((s) => s.date).sort().at(-1);
  const prev = pool.filter((s) => s.date === lastDate);
  const mean = (reps, k) => { const v = reps.map((r) => r[k]).filter(fin); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const prevReps = prev.flatMap((s) => s.reps);
  const out = { date: lastDate, same_weight: !!same.length, weight: prev[0].weight, unit: prev[0].unit, changes: {} };
  for (const k of ["score", "mean_con_vel", "drift_range_m", "depth_margin", "lean_turn_deg"]) {
    const a = mean(prevReps, k), b = mean(result.reps, k);
    if (a != null && b != null) out.changes[k] = { before: a, now: b, delta: b - a };
  }
  return out;
}
