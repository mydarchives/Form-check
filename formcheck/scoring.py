"""Score each rep against the lift's checks.

Each check earns points on a sliding scale: 1 at its target, 0.5 at the borderline
line, 0 once it is as far past borderline as borderline is from the target, linear
in between. Checks are weighted (lifts.WEIGHTS). Horizontal checks count less when
the camera isn't side-on or was moving (horizontal_factor). The rep score is the
weighted average over the checks that could be measured. Every rep with at least one
measured check gets a score; a confidence label (high / medium / low) says how much of the
check weight was measured, so a score from a hard camera angle is still shown but flagged.

The labels (on target / borderline / fix) use the same lines as before.
"""
from __future__ import annotations

import math

from .lifts import Check, LiftSpec

HIGH_COVERAGE = 0.8
MEDIUM_COVERAGE = 0.5


def confidence(coverage: float) -> str:
    return "high" if coverage >= HIGH_COVERAGE else "medium" if coverage >= MEDIUM_COVERAGE else "low"


def evaluate(check: Check, value: float | None) -> str:
    if value is None or not math.isfinite(value):
        return "n/a"
    v = abs(value) if check.kind == "absmax" else value
    if check.kind == "min":
        return "on target" if v >= check.target else "borderline" if v >= check.borderline else "fix"
    return "on target" if v <= check.target else "borderline" if v <= check.borderline else "fix"


def points(check: Check, value: float | None) -> float | None:
    """Partial credit 0..1, or None if not measured."""
    if value is None or not math.isfinite(value):
        return None
    v = abs(value) if check.kind == "absmax" else value
    t, b = check.target, check.borderline
    fail = b - (t - b)  # as far past borderline as borderline is from target
    if check.kind == "min":
        p = (v - fail) / (t - fail)
    else:
        p = (fail - v) / (fail - t)
    return max(0.0, min(1.0, p))


def score_rep(lift: LiftSpec, metrics: dict, horizontal_factor: float = 1.0) -> dict:
    results = []
    got = possible = measured_w = total_w = 0.0
    for c in lift.checks:
        val = metrics.get(c.metric)
        p = points(c, val)
        w = c.weight * (horizontal_factor if c.horizontal else 1.0)
        if w == 0:
            p = None  # not measurable from this camera
        total_w += c.weight
        if p is not None:
            got += w * p
            possible += w
            measured_w += c.weight
        results.append({"key": c.key, "label": c.label, "value": val if w else float("nan"),
                        "unit": c.unit, "status": evaluate(c, val) if w else "n/a", "points": p, "weight": w, "cue": c.cue})
    coverage = measured_w / total_w if total_w else 0.0
    measured = sum(1 for r in results if r["points"] is not None)
    score = round(100 * got / possible) if possible else None
    missing = [r["label"] for r in results if r["points"] is None]
    return {"score": score, "checks": results, "coverage": coverage,
            "confidence": confidence(coverage) if score is not None else None,
            "measured": measured, "n_checks": len(results), "missing": missing}


def main_fix(scored_reps: list[dict]) -> dict | None:
    """The check that cost the most weighted points across the set (ties -> earlier)."""
    lost: dict[str, float] = {}
    first: dict[str, dict] = {}
    for r in scored_reps:
        for c in r["checks"]:
            if c["points"] is not None:
                lost[c["key"]] = lost.get(c["key"], 0) + c["weight"] * (1 - c["points"])
                first.setdefault(c["key"], c)
    if not lost or max(lost.values()) < 1e-9:
        return None
    key = max(lost, key=lambda k: lost[k])
    c = first[key]
    return {"key": key, "label": c["label"], "cue": c["cue"], "points_lost": lost[key]}
