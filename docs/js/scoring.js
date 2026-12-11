// Score each rep: on target = 1, borderline = 0.5, fix = 0 (port of formcheck/scoring.py).
import { isFin } from "./signals.js";

export const POINTS = { "on target": 1.0, borderline: 0.5, fix: 0.0 };

export function evaluate(check, value) {
  if (value === null || value === undefined || !isFin(value)) return "n/a";
  const v = check.kind === "absmax" ? Math.abs(value) : value;
  if (check.kind === "min") return v >= check.target ? "on target" : v >= check.borderline ? "borderline" : "fix";
  return v <= check.target ? "on target" : v <= check.borderline ? "borderline" : "fix";
}

export function scoreRep(lift, metrics) {
  const checks = lift.checks.map((c) => {
    const value = metrics[c.metric];
    return { key: c.key, label: c.label, value: isFin(value) ? value : null, unit: c.unit,
             status: evaluate(c, value), cue: c.cue };
  });
  const pts = checks.filter((c) => c.status in POINTS).map((c) => POINTS[c.status]);
  const score = pts.length ? Math.round(100 * pts.reduce((a, b) => a + b, 0) / pts.length) : null;
  return { score, checks };
}

export function mainFix(reps) {
  const lost = {}, first = {};
  for (const r of reps) for (const c of r.checks) {
    if (!(c.status in POINTS)) continue;
    lost[c.key] = (lost[c.key] || 0) + 1 - POINTS[c.status];
    if (!first[c.key]) first[c.key] = c;
  }
  const keys = Object.keys(lost);
  if (!keys.length || Math.max(...keys.map((k) => lost[k])) === 0) return null;
  const key = keys.reduce((a, b) => (lost[b] > lost[a] ? b : a));
  return { key, label: first[key].label, cue: first[key].cue, points_lost: lost[key] };
}
