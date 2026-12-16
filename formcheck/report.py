"""Human-readable markdown summary of an analysis result."""
from __future__ import annotations

import math

from .tips import tip_for

UNIT_FMT = {"m": lambda v: f"{v * 100:+.1f} cm", "deg": lambda v: f"{v:.0f}°",
            "femur": lambda v: f"{v * 100:+.0f}% femur", "frac": lambda v: f"{v * 100:+.0f}%",
            "torso": lambda v: f"{v:.2f}× torso", "s": lambda v: f"{v:.1f} s",
            "pct": lambda v: f"{v * 100:.0f}%", "arm": lambda v: f"{v * 100:+.0f}% upper arm"}
MARK = {"on target": "✅", "borderline": "🟡", "fix": "❌", "n/a": "–"}


def _f(v, nd=2):
    return "–" if v is None or (isinstance(v, float) and not math.isfinite(v)) else f"{v:.{nd}f}"


BARE = {"m": lambda v: f"{v * 100:g} cm", "deg": lambda v: f"{v:.0f}°", "femur": lambda v: f"{v * 100:.0f}% femur",
        "frac": lambda v: f"{v * 100:.0f}%", "torso": lambda v: f"{v:.2f}× torso", "s": lambda v: f"{v:.1f} s",
        "pct": lambda v: f"{v * 100:.0f}%", "arm": lambda v: f"{v * 100:.0f}% upper arm"}


def fmt_goal(c: dict) -> str:
    """The goal for a check, short: ≥155°, ≤0.35× torso, ±5 cm."""
    t = c.get("target")
    if t is None:
        return ""
    b = BARE.get(c["unit"], lambda x: f"{x:.2f}")(t)
    return {"min": "≥", "max": "≤"}.get(c.get("kind"), "±") + b


def fmt_value(v, unit):
    if v is None or (isinstance(v, float) and not math.isfinite(v)):
        return "–"
    return UNIT_FMT.get(unit, lambda x: f"{x:.2f}")(v)


def markdown(r: dict) -> str:
    su = r["speed_unit"]
    w = f" @ {r['weight']:g} {r['unit']}" if r.get("weight") else ""
    s = r["set"]
    L = [f"# {r['lift'].title()}{w}: {len(r['reps'])} reps", ""]
    if s.get("mean_score") is not None:
        cov = (f", {s['measured']:g} of {s['n_checks']} checks measured per rep"
               if s.get("n_checks") else "")
        L.append(f"**Set score: {s['mean_score']}/100** ({s.get('confidence', 'high')} confidence{cov})  ")
        if s.get("missing"):
            L.append(f"Not seen from this angle, so not in the score: {', '.join(s['missing']).lower()}.  ")
    elif r["reps"]:
        L.append("**No score:** none of the checks could be measured. The measurements below still apply.  ")
    if s.get("best_mcv") is not None:
        L.append(f"Speed: best {_f(s['best_mcv'])} {su}, last {_f(s['last_mcv'])} {su}, "
                 f"velocity loss {_f(s['velocity_loss_pct'], 0)}% ({s['effort_hint']})  ")
    if r.get("main_fix"):
        L.append(f"**Main fix: {r['main_fix']['label']}.** {r['main_fix']['cue']}")
    L.append("")

    L += ["## Reps", "", "| # | Score | ROM | Mean speed | Peak speed | Up time | Down time |",
          "|---|---|---|---|---|---|---|"]
    for n, x in enumerate(r["reps"], 1):
        L.append(f"| {n} | {x['score'] if x['score'] is not None else '–'} | "
                 f"{_f(x['rom_m'] * 100, 0)} cm | {_f(x['mean_con_vel'])} {su} | "
                 f"{_f(x['peak_con_vel'])} {su} | {_f(x['con_time_s'])} s | {_f(x['ecc_time_s'])} s |")
    L.append("")

    if r["reps"]:
        checks = r["reps"][0]["checks"]
        L += ["## Checks", "", "| Check | Goal | " + " | ".join(f"Rep {i}" for i in range(1, len(r['reps']) + 1)) + " |",
              "|---|---|" + "---|" * len(r["reps"])]
        for ci, c in enumerate(checks):
            cells = []
            for x in r["reps"]:
                cc = x["checks"][ci]
                if cc["status"] == "n/a":
                    cells.append("not seen")
                else:
                    cells.append(f"{MARK[cc['status']]} {fmt_value(cc['value'], cc['unit'])}")
            L.append(f"| {c['label']} | {fmt_goal(c)} | " + " | ".join(cells) + " |")
        L += ["", "What the numbers mean:", ""]
        for c in checks:
            tip = tip_for(r["lift"], c["key"])
            if tip:
                L.append(f"- **{c['label']}**: {tip['what']}")
        L.append("")

    if r.get("fixes"):
        L += ["## How to fix", ""]
        for n, fx in enumerate(r["fixes"], 1):
            reps = ", ".join(str(k) for k in fx["reps"])
            L.append(f"**{n}. {fx['label']}** (rep{'s' if len(fx['reps']) > 1 else ''} {reps}): {fx['cue']}  ")
            if fx.get("how"):
                L.append(f"- How: {fx['how']}")
            if fx.get("drill"):
                L.append(f"- Drill: {fx['drill']}")
            L.append("")

    vh = r.get("vs_history")
    if vh:
        tag = "same weight" if vh["same_weight"] else f"at {vh['weight']}"
        L += [f"## Compared with {vh['date']} ({tag})", ""]
        names = {"score": ("Score", 0), "mean_con_vel": (f"Mean speed ({su})", 2),
                 "drift_range_m": ("Bar drift (m)", 3), "depth_margin": ("Depth (femur)", 2),
                 "lean_turn_deg": ("Torso lean at turn (°)", 0)}
        for k, ch in vh["changes"].items():
            nm, nd = names[k]
            L.append(f"- {nm}: {_f(ch['before'], nd)} → {_f(ch['now'], nd)} ({ch['delta']:+.{nd}f})")
        L.append("")

    sc, tr = r["scene"], r["tracking"]
    L += ["## How this was measured", "",
          f"- Body tracking ({'MoveNet backup tracker, head hidden' if tr.get('pose_source') == 'movenet' else 'MediaPipe'}): "
          f"person found in {tr['pose_detection_rate']:.0%} of frames; "
          f"angles from the {sc['side'] or '–'} side, lifter facing {sc['facing']}. "
          "2-D angles from one camera, typically within about ±5° on a clean side view.",
          f"- Bar: {tr['bar_source']}" + (" (picked by you)" if tr.get("plate_picked") else "") + (f", detected in {tr['bar_hit_rate']:.0%} of frames"
                                          if tr.get('bar_hit_rate') is not None else "")
          + ("; camera motion cancelled against the background" if tr.get("camera_compensated") else "")
          + ".",
          ("- Bar vs mid-foot uses the near plate, which lines up with the body only in a true side "
           if tr['bar_source'] == "plate" else
           "- Bar vs mid-foot uses the end of the bar, which lines up with the body only in a true side "
           if tr['bar_source'] == "bar end" else
           f"- Bar vs mid-foot uses the {tr['bar_source']} in place of the bar, so it is approximate, "
           "and right only in a true side ")
          + "view; drift (change within a rep) holds up better than the absolute offset.",
          f"- Scale: {sc['scale_source']}" + (f" ({sc['m_per_px'] * 1000:.2f} mm/px)" if sc['m_per_px'] else "") + ".",
          f"- Camera: {sc['camera']}" + (f" (L/R separation {sc['camera_ratio']:.2f} of torso)"
                                         if sc['camera_ratio'] is not None else "") + ".",
          "- Not measured: spine rounding, bar speed out of the camera plane, grip/foot width.",
          "- Scoring: each check earns partial credit (full at target, half at the borderline "
          "line), weighted by importance; the rep score averages the checks that were measured, and "
          "the confidence (high from 80% of the check weight, medium from 50%, else low) says how much "
          "of the score could be checked"
          + ("; forward/back checks (bar vs mid-foot, bar drift) are not scored: the camera "
             "isn't side-on" if s.get("horizontal_weight", 1) == 0 else
             f"; forward/back checks count x{s['horizontal_weight']:g} for this camera"
             if s.get("horizontal_weight", 1) != 1 else "") + ".",
          "- Where the standards come from: depth and lockout follow powerlifting competition rules "
          "(IPF); bar speed and slow-down follow velocity-based training research (González-Badillo "
          "& Sánchez-Medina); bar over mid-foot and hip timing are coaching conventions; the exact "
          "borderline lines and weights are our estimates. Full list: README, \"Where the standards "
          "come from\"."]
    if r["warnings"]:
        L += ["", "## Warnings", ""] + [f"- {w}" for w in r["warnings"]]
    return "\n".join(L) + "\n"
