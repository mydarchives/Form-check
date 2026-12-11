"""Score each rep against the lift's checks: on target = 1, borderline = 0.5, fix = 0."""
from __future__ import annotations

import math

from .lifts import Check, LiftSpec

POINTS = {"on target": 1.0, "borderline": 0.5, "fix": 0.0}


def evaluate(check: Check, value: float | None) -> str:
    if value is None or not math.isfinite(value):
        return "n/a"
    v = abs(value) if check.kind == "absmax" else value
    if check.kind == "min":
        return "on target" if v >= check.target else "borderline" if v >= check.borderline else "fix"
    return "on target" if v <= check.target else "borderline" if v <= check.borderline else "fix"


def score_rep(lift: LiftSpec, metrics: dict) -> dict:
    results = []
    for c in lift.checks:
        val = metrics.get(c.metric)
        results.append({"key": c.key, "label": c.label, "value": val, "unit": c.unit,
                        "status": evaluate(c, val), "cue": c.cue})
    scored = [POINTS[r["status"]] for r in results if r["status"] in POINTS]
    score = round(100 * sum(scored) / len(scored)) if scored else None
    return {"score": score, "checks": results}


def main_fix(scored_reps: list[dict]) -> dict | None:
    """The check that cost the most points across the set (ties -> earlier in the list)."""
    lost: dict[str, float] = {}
    first: dict[str, dict] = {}
    for r in scored_reps:
        for c in r["checks"]:
            if c["status"] in POINTS:
                lost[c["key"]] = lost.get(c["key"], 0) + 1 - POINTS[c["status"]]
                first.setdefault(c["key"], c)
    if not lost or max(lost.values()) == 0:
        return None
    key = max(lost, key=lambda k: lost[k])
    c = first[key]
    return {"key": key, "label": c["label"], "cue": c["cue"], "points_lost": lost[key]}
