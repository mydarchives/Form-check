// Score each rep (port of formcheck/scoring.py).
// Partial credit: 1 at target, 0.5 at the borderline line, 0 once as far past borderline
// as borderline is from target, linear between. Weighted checks; horizontal checks count
// less from an angled or moving camera (hFactor). Rep score = weighted average over the
// measured checks; no score if under half the check weight was measured.
import { isFin } from "./signals.js";

export const MIN_COVERAGE = 0.5;

export function evaluate(check, value) {
  if (value === null || value === undefined || !isFin(value)) return "n/a";
  const v = check.kind === "absmax" ? Math.abs(value) : value;
  if (check.kind === "min") return v >= check.target ? "on target" : v >= check.borderline ? "borderline" : "fix";
  return v <= check.target ? "on target" : v <= check.borderline ? "borderline" : "fix";
}

export function points(check, value) {
  if (value === null || value === undefined || !isFin(value)) return null;
  const v = check.kind === "absmax" ? Math.abs(value) : value;
  const t = check.target, b = check.borderline, fail = b - (t - b);
  const p = check.kind === "min" ? (v - fail) / (t - fail) : (fail - v) / (fail - t);
  return Math.max(0, Math.min(1, p));
}

export function scoreRep(lift, metrics, hFactor = 1) {
  let got = 0, possible = 0, measuredW = 0, totalW = 0;
  const checks = lift.checks.map((c) => {
    const value = metrics[c.metric], p = points(c, value);
    const w = c.weight * (c.horizontal ? hFactor : 1);
    totalW += c.weight;
    if (p !== null) { got += w * p; possible += w; measuredW += c.weight; }
    return { key: c.key, label: c.label, value: isFin(value) ? value : null, unit: c.unit,
             status: evaluate(c, value), points: p, weight: w, cue: c.cue };
  });
  const coverage = totalW ? measuredW / totalW : 0;
  const measured = checks.filter((c) => c.points !== null).length;
  const score = possible && coverage >= MIN_COVERAGE ? Math.round(100 * got / possible) : null;
  return { score, checks, coverage, measured, n_checks: checks.length };
}

export function mainFix(reps) {
  const lost = {}, first = {};
  for (const r of reps) for (const c of r.checks) {
    if (c.points === null) continue;
    lost[c.key] = (lost[c.key] || 0) + c.weight * (1 - c.points);
    if (!first[c.key]) first[c.key] = c;
  }
  const keys = Object.keys(lost);
  if (!keys.length || Math.max(...keys.map((k) => lost[k])) < 1e-9) return null;
  const key = keys.reduce((a, b) => (lost[b] > lost[a] ? b : a));
  return { key, label: first[key].label, cue: first[key].cue, points_lost: lost[key] };
}
