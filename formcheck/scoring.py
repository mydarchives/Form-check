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
                        "unit": c.unit, "status": evaluate(c, val) if w else "n/a", "points": p, "weight": w, "cue": c.cue,
                        "kind": c.kind, "target": c.target})
    coverage = measured_w / total_w if total_w else 0.0
    measured = sum(1 for r in results if r["points"] is not None)
    score = round(100 * got / possible) if possible else None
    missing = [r["label"] for r in results if r["points"] is None]
    return {"score": score, "checks": results, "coverage": coverage,
            "confidence": confidence(coverage) if score is not None else None,
            "measured": measured, "n_checks": len(results), "missing": missing}


def fix_list(scored_reps: list[dict], lift: str, max_n: int = 3) -> list[dict]:
    """Every check that cost points, worst first (at most max_n), with how to fix it and
    the reps it showed up in (1-based)."""
    from .tips import tip_for
    lost: dict[str, float] = {}
    first: dict[str, dict] = {}
    where: dict[str, list[int]] = {}
    for n, r in enumerate(scored_reps):
        for c in r["checks"]:
            if c["points"] is None:
                continue
            lost[c["key"]] = lost.get(c["key"], 0) + c["weight"] * (1 - c["points"])
            first.setdefault(c["key"], c)
            if c["status"] in ("fix", "borderline"):
                where.setdefault(c["key"], []).append(n + 1)
    keys = sorted((k for k in lost if lost[k] > 1e-9 and k in where), key=lambda k: -lost[k])[:max_n]
    return [{"key": k, "label": first[k]["label"], "cue": first[k]["cue"], "reps": where[k],
             **(tip_for(lift, k) or {})} for k in keys]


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
