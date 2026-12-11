"""Session history in a CSV (one row per rep) and comparison with past sessions."""
from __future__ import annotations

import csv
import math
import os
from datetime import date

FIELDS = ["date", "video", "lift", "weight", "unit", "rep", "score", "rom_m", "mean_con_vel",
          "peak_con_vel", "con_time_s", "drift_range_m", "depth_margin", "lean_turn_deg",
          "knee_turn_deg", "hip_turn_deg", "elbow_turn_deg", "scale_source"]


def _fmt(v):
    if isinstance(v, float):
        return "" if not math.isfinite(v) else f"{v:.4g}"
    return "" if v is None else v


def rows_for(result: dict, session_date: str | None = None) -> list[dict]:
    d = session_date or date.today().isoformat()
    out = []
    for n, r in enumerate(result["reps"], 1):
        row = {"date": d, "video": os.path.basename(result["video"]), "lift": result["lift"],
               "weight": result.get("weight"), "unit": result.get("unit"), "rep": n,
               "score": r.get("score"), "scale_source": result["scene"]["scale_source"]}
        for k in FIELDS:
            if k not in row:
                row[k] = r.get(k)
        out.append({k: _fmt(row.get(k)) for k in FIELDS})
    return out


def append(path: str, rows: list[dict]) -> None:
    new = not os.path.exists(path)
    with open(path, "a", newline="") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        if new:
            w.writeheader()
        w.writerows(rows)


def load(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    with open(path, newline="") as f:
        return list(csv.DictReader(f))


def _num(v):
    try:
        x = float(v)
        return x if math.isfinite(x) else None
    except (TypeError, ValueError):
        return None


def compare(history: list[dict], result: dict) -> dict | None:
    """Compare this set with the latest earlier session of the same lift,
    preferring the same weight."""
    lift, weight = result["lift"], _num(result.get("weight"))
    this_video = os.path.basename(result["video"])
    past = [r for r in history if r["lift"] == lift and r["video"] != this_video]
    if not past:
        return None
    same_w = [r for r in past if weight is not None and _num(r["weight"]) == weight]
    pool = same_w or past
    last_date = max(r["date"] for r in pool)
    prev = [r for r in pool if r["date"] == last_date]

    def mean(rows, k):
        vals = [_num(r[k]) for r in rows if _num(r[k]) is not None]
        return sum(vals) / len(vals) if vals else None

    cur = result["reps"]
    def cmean(k):
        vals = [r.get(k) for r in cur if isinstance(r.get(k), (int, float)) and math.isfinite(r.get(k))]
        return sum(vals) / len(vals) if vals else None

    out = {"date": last_date, "same_weight": bool(same_w), "weight": prev[0]["weight"], "changes": {}}
    for k in ("score", "mean_con_vel", "drift_range_m", "depth_margin", "lean_turn_deg"):
        a, b = mean(prev, k), cmean(k)
        if a is not None and b is not None:
            out["changes"][k] = {"before": a, "now": b, "delta": b - a}
    return out
