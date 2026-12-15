"""Scene setup (side, facing, mid-foot, scale, camera angle) and per-rep metrics."""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from . import pose as P
from .angles import joint_angle, lean_from_vertical
from .bar import PLATE_DIAMETER_M, BarTrack

SMALL_PLATE_RATIO = 0.3  # plate radius / shoulder-hip length; a 45 cm plate is ~0.4-0.5 side-on
from .lifts import LiftSpec
from .reps import Rep
from .signals import derivative

ASSUMED_TORSO_M = 0.50   # shoulder-to-hip length of an average adult, rough fallback
NOSE_HEIGHT_FRAC = 0.92  # nose height / standing height


@dataclass
class Scene:
    side: str | None = None          # "left"/"right": side of the body facing the camera
    facing: int = 1                  # +1 lifter faces image-right, -1 image-left
    midfoot_x: float | None = None   # px
    m_per_px: float | None = None
    scale_source: str = "none"       # plate | height | torso (rough) | none
    camera_ratio: float | None = None  # L/R shoulder+hip separation / torso; small = side-on
    camera_ok: str = "unknown"       # good | borderline | not side-on | unknown
    notes: list[str] = field(default_factory=list)


def _nanmed(a):
    a = np.asarray(a, float)
    return float(np.nanmedian(a)) if np.any(np.isfinite(a)) else float("nan")


def build_scene(pose: P.PoseTrack | None, bar: BarTrack | None, fps: float,
                standing: np.ndarray | None = None, height_m: float | None = None,
                facing: str | None = None, midfoot_px: float | None = None) -> Scene:
    """standing: boolean mask of frames where the lifter is at rest (before the first rep)."""
    sc = Scene()
    have_pose = pose is not None and pose.detection_rate > 0.2
    if have_pose:
        sc.side = pose.visible_side()
        s = P.SIDE[sc.side]
        heel, toe = pose.point(s["heel"]), pose.point(s["foot"])
        if facing is None:
            sc.facing = 1 if _nanmed(toe[:, 0] - heel[:, 0]) >= 0 else -1
        mask = standing if standing is not None and standing.any() else np.ones(len(heel), bool)
        if midfoot_px is None:
            # mid-foot ~ between the heel and the base of the toes, about 45% of the way
            mf = heel[mask, 0] + 0.45 * (toe[mask, 0] - heel[mask, 0])
            sc.midfoot_x = _nanmed(mf)
        # camera angle: how far apart left/right shoulders and hips appear vs torso length
        sh_sep = np.linalg.norm(pose.point(P.L_SHOULDER) - pose.point(P.R_SHOULDER), axis=1)
        hp_sep = np.linalg.norm(pose.point(P.L_HIP) - pose.point(P.R_HIP), axis=1)
        torso = np.linalg.norm(pose.point(s["shoulder"]) - pose.point(s["hip"]), axis=1)
        ratio = _nanmed((sh_sep + hp_sep) / 2 / torso)
        sc.camera_ratio = ratio
        sc.camera_ok = "good" if ratio < 0.30 else "borderline" if ratio < 0.50 else "not side-on"
        if sc.camera_ok != "good":
            sc.notes.append(f"camera is {sc.camera_ok} (L/R separation {ratio:.2f} of torso); "
                            "forward/back numbers (bar vs mid-foot, drift) aren't scored. Film from straight "
                            "side-on, level with the bar")
    if facing is not None:
        sc.facing = 1 if facing.lower().startswith("r") else -1
    if midfoot_px is not None:
        sc.midfoot_x = float(midfoot_px)

    # scale: every full-size plate (45 lb / 20 kg and up, iron or bumper) is 45 cm across,
    # whatever its weight or thickness. A plate much smaller than the body suggests is a
    # small plate of unknown size: measure from the body instead
    small_plate = False
    if bar is not None and bar.source == "plate" and np.isfinite(bar.radius_px):
        if have_pose:
            s = P.SIDE[sc.side]
            torso = _nanmed(np.linalg.norm(pose.point(s["shoulder"]) - pose.point(s["hip"]), axis=1))
            small_plate = bool(torso > 0 and bar.radius_px / torso < SMALL_PLATE_RATIO)
        if not small_plate:
            sc.m_per_px = (PLATE_DIAMETER_M / 2) / bar.radius_px
            sc.scale_source = "plate"
    if sc.m_per_px is None and have_pose and height_m:
        s = P.SIDE[sc.side]
        mask = standing if standing is not None and standing.any() else np.ones(len(pose.xy), bool)
        span = _nanmed(pose.point(s["heel"])[mask, 1] - pose.point(P.NOSE)[mask, 1])
        if span > 0:
            sc.m_per_px = height_m * NOSE_HEIGHT_FRAC / span
            sc.scale_source = "height"
    if sc.m_per_px is None and have_pose:
        s = P.SIDE[sc.side]
        torso = _nanmed(np.linalg.norm(pose.point(s["shoulder"]) - pose.point(s["hip"]), axis=1))
        if torso > 0:
            sc.m_per_px = ASSUMED_TORSO_M / torso
            sc.scale_source = "torso (rough)"
            sc.notes.append(("the plate looks smaller than a standard 45 cm plate, so distances "
                             "use body size instead" if small_plate else "no plate or height given: "
                             "distances use body size") + " (an assumed 50 cm torso) and may be "
                            "off by 10-20%")
    return sc


@dataclass
class Series:
    """Per-frame signals used by metrics and the overlay."""
    y: np.ndarray            # tracked point vertical px
    x: np.ndarray            # tracked point horizontal px
    vy: np.ndarray           # vertical speed, m/s (up positive) or px/s if no scale
    angles: dict[str, np.ndarray]
    points: dict[str, np.ndarray]
    legs_hidden: np.ndarray | None = None  # per frame: hip/knee behind the plate or unsure


def build_series(lift: LiftSpec, bar: BarTrack | None, pose: P.PoseTrack | None,
                 scene: Scene, fps: float) -> Series:
    n = len(bar.y) if bar is not None else len(pose.xy)
    angles: dict[str, np.ndarray] = {}
    points: dict[str, np.ndarray] = {}
    if pose is not None and scene.side:
        s = P.SIDE[scene.side]
        pt = {k: pose.point(v) for k, v in s.items()}
        pt["nose"] = pose.point(P.NOSE)
        pt["ear"] = pose.point(P.L_EAR if scene.side == "left" else P.R_EAR)
        pt["shoulders"] = (pose.point(P.L_SHOULDER) + pose.point(P.R_SHOULDER)) / 2
        pt["hips"] = (pose.point(P.L_HIP) + pose.point(P.R_HIP)) / 2
        points = pt
        angles = {
            "knee": joint_angle(pt["hip"], pt["knee"], pt["ankle"]),
            "hip": joint_angle(pt["shoulder"], pt["hip"], pt["knee"]),
            "elbow": joint_angle(pt["shoulder"], pt["elbow"], pt["wrist"]),
            "lean": lean_from_vertical(pt["shoulder"], pt["hip"]),
            "shin": lean_from_vertical(pt["knee"], pt["ankle"]),
        }
    if lift.signal == "shoulders":
        if "shoulders" not in points:
            raise RuntimeError(f"{lift.name} needs body tracking, but no person was detected")
        x, y = points["shoulders"][:, 0], points["shoulders"][:, 1]
    else:
        x, y = bar.x, bar.y
    k = scene.m_per_px or 1.0
    vy = -derivative(y, fps) * k
    legs_hidden = None
    if points:
        s_ = P.SIDE[scene.side]
        vis = np.minimum(pose.vis[:, s_["hip"]], pose.vis[:, s_["knee"]])
        legs_hidden = vis < 0.5
        if bar is not None and bar.source == "plate":
            r = np.where(np.isfinite(bar.r), bar.r, bar.radius_px)
            for j in ("hip", "knee"):
                d = np.hypot(points[j][:, 0] - bar.x, points[j][:, 1] - bar.y)
                # well inside the plate's outline (a joint on its rim is still seen)
                legs_hidden |= d < 0.8 * r
    return Series(y=y, x=x, vy=vy, angles=angles, points=points, legs_hidden=legs_hidden)


def _at(a: np.ndarray | None, i: int) -> float:
    if a is None or i < 0 or i >= len(a):
        return float("nan")
    return float(a[i])


def _med(a: np.ndarray, i: int, half: int) -> float:
    w = a[max(0, i - half):i + half + 1]
    return float(np.nanmedian(w)) if np.any(np.isfinite(w)) else float("nan")


def _support_metrics(pts: dict, s: int, t: int, e: int, half: int) -> dict:
    """Shoulder position in support lifts (dips):
    shrug_ratio: ear-to-shoulder gap at the bottom / at the top (under 1 = shoulders creep up
    toward the ears); shoulder_below_elbow_turn: how far the shoulder sinks below the elbow at
    the bottom, as a fraction of the upper arm (positive = below)."""
    gap = np.hypot(*(pts["ear"] - pts["shoulder"]).T)
    top = _med(gap, s, half)
    shrug = _med(gap, t, 2) / top if top and np.isfinite(top) else float("nan")
    arm = np.nanmedian(np.hypot(*(pts["shoulder"][s:e + 1] - pts["elbow"][s:e + 1]).T))
    drop = (pts["shoulder"][t, 1] - pts["elbow"][t, 1]) / arm if arm else float("nan")
    return {"shrug_ratio": float(shrug), "shoulder_below_elbow_turn": float(drop)}


def _most_open(a: np.ndarray | None, i: int, half: int) -> float:
    """Largest angle within +-half frames of i: a lockout or a full hang is judged by the
    straightest moment at the rest position, not one exact frame."""
    if a is None or i < 0 or i >= len(a):
        return float("nan")
    w = a[max(0, i - half):i + half + 1]
    return float(np.nanmax(w)) if np.any(np.isfinite(w)) else float("nan")


def _hip_lift(hip_y: np.ndarray, hidden: np.ndarray | None, s: int, e: int, fps: float) -> float:
    """How far the hip rises above where it was at the start of the rep, in px (positive =
    up). Smoothed over ~0.2 s so single-frame jitter in the tracking isn't counted. Not
    measured when the plate hides the hips for much of the rep (the hip point jumps then)."""
    if hidden is not None and hidden[s:e + 1].mean() >= 0.3:
        return float("nan")
    w = max(1, int(round(0.1 * fps)))
    seg = hip_y[s:e + 1].copy()
    if hidden is not None:
        seg[hidden[s:e + 1]] = np.nan
    if not np.isfinite(seg).sum() > 2 * w:
        return float("nan")
    sm = np.array([np.nanmedian(seg[max(0, i - w):i + w + 1]) for i in range(len(seg))])
    base = np.nanmedian(seg[:2 * w + 1])
    return float(base - np.nanmin(sm))


def rep_metrics(rep: Rep, lift: LiftSpec, ser: Series, scene: Scene, fps: float) -> dict:
    k = scene.m_per_px or float("nan")
    s, t, e = rep.start, rep.turn, rep.end
    y, x = ser.y, ser.x
    m: dict[str, float] = {"start": s, "turn": t, "end": e,
                           "t_start_s": s / fps, "t_end_s": e / fps}

    # phases: concentric is the lifting half
    if lift.rest == "top":
        ecc, con = (s, t), (t, e)
    else:
        con, ecc = (s, t), (t, e)
    rom_px = abs(y[t] - y[s])
    m["rom_m"] = rom_px * k
    m["ecc_time_s"] = (ecc[1] - ecc[0]) / fps
    m["con_time_s"] = (con[1] - con[0]) / fps
    con_rom = abs(y[con[1]] - y[con[0]]) * k
    m["mean_con_vel"] = con_rom / m["con_time_s"] if m["con_time_s"] > 0 else float("nan")
    seg = ser.vy[con[0]:con[1] + 1]
    m["peak_con_vel"] = float(np.nanmax(seg)) if len(seg) and np.any(np.isfinite(seg)) else float("nan")

    xs = x[s:e + 1]
    m["drift_range_m"] = float(np.nanmax(xs) - np.nanmin(xs)) * k if np.any(np.isfinite(xs)) else float("nan")
    m["touch_x_px"] = float(x[t])

    if scene.midfoot_x is not None:
        m["bar_vs_midfoot_start_m"] = (x[s] - scene.midfoot_x) * scene.facing * k
        m["bar_vs_midfoot_turn_m"] = (x[t] - scene.midfoot_x) * scene.facing * k

    A = ser.angles
    half = max(1, int(round(0.25 * fps)))
    short = max(1, int(round(0.15 * fps)))
    for j in ("knee", "hip", "elbow", "lean", "shin"):
        a = A.get(j)
        bends = j in ("knee", "hip", "elbow")
        rest_at = _most_open if bends else (lambda a_, i, _h: _at(a_, i))
        # at the bottom of a lift that starts at the top (bench, dips) the arms or legs are
        # often behind the plate: use the median of ~0.3 s around the turn, not one frame
        turn_at = (lambda a_, i, _h: _med(a_, i, short) if a_ is not None else float("nan")) \
            if bends and lift.rest == "top" else (lambda a_, i, _h: _at(a_, i))
        m[f"{j}_start_deg"] = rest_at(a, s, half)
        m[f"{j}_turn_deg"] = turn_at(a, t, half)
        m[f"{j}_end_deg"] = rest_at(a, e, half)
        if a is not None:
            w = a[s:e + 1]
            ok = np.isfinite(w)
            m[f"{j}_min_deg"] = float(np.min(w[ok])) if ok.any() else float("nan")
            m[f"{j}_max_deg"] = float(np.max(w[ok])) if ok.any() else float("nan")
    m["lean_range_deg"] = m.get("lean_max_deg", np.nan) - m.get("lean_min_deg", np.nan)

    pts = ser.points
    hidden = ser.legs_hidden
    if hidden is not None:
        # around the turn (+-3 frames): is the lower body actually visible?
        w = hidden[max(0, t - 3):t + 4]
        m["legs_hidden_at_turn"] = bool(w.mean() > 0.5)
        m["legs_hidden_at_start"] = bool(hidden[s])
        m["legs_hidden_at_end"] = bool(hidden[e])
    if pts:
        # depth: hip below knee, as a fraction of femur length (positive = below)
        femur = np.linalg.norm(pts["hip"][t] - pts["knee"][t])
        m["depth_margin"] = float((pts["hip"][t, 1] - pts["knee"][t, 1]) / femur) if femur else np.nan
        # hips shooting: torso lean change over the first third of the concentric rise
        c0, c1 = con
        target = y[c0] + (y[c1] - y[c0]) / 3.0
        seg_y = y[c0:c1 + 1]
        hit = np.where((seg_y - target) * np.sign(y[c1] - y[c0]) >= 0)[0]
        c_third = c0 + int(hit[0]) if len(hit) else (c0 + c1) // 2
        m["lean_change_early_con_deg"] = _at(A.get("lean"), c_third) - _at(A.get("lean"), c0)
        # chin over bar (pull-ups): nose above the wrists at the top, metres
        m["nose_above_wrist_turn_m"] = float(pts["wrist"][t, 1] - pts["nose"][t, 1]) * k
        # swing: horizontal travel of the hips relative to torso length
        torso = np.nanmedian(np.linalg.norm(pts["shoulder"][s:e + 1] - pts["hip"][s:e + 1], axis=1))
        hx = pts["hips"][s:e + 1, 0]
        m["swing_ratio"] = float((np.nanmax(hx) - np.nanmin(hx)) / torso) if torso else np.nan
        m.update(_support_metrics(pts, s, t, e, half))
        # bench: hips rising off the bench during the rep, metres
        m["hip_lift_m"] = _hip_lift(pts["hip"][:, 1], ser.legs_hidden, s, e, fps) * k
        # legs kicking: how much the knee bends and straightens during the rep
        hid = ser.legs_hidden
        legs_seen = hid is None or hid[s:e + 1].mean() < 0.3
        m["knee_range_deg"] = (m.get("knee_max_deg", np.nan) - m.get("knee_min_deg", np.nan)
                               if legs_seen else float("nan"))
    # don't report what the camera couldn't see
    for when in ("turn", "start", "end"):
        if m.get(f"legs_hidden_at_{when}"):
            for j in ("knee", "hip", "lean", "shin"):
                m[f"{j}_{when}_deg"] = float("nan")
            if when == "turn":
                m["depth_margin"] = float("nan")
    con_start = t if lift.rest == "top" else s
    if m.get("legs_hidden_at_turn" if con_start == t else "legs_hidden_at_start"):
        m["lean_change_early_con_deg"] = float("nan")
    return m


def set_metrics(reps: list[dict], m_per_px: float | None) -> dict:
    """Cross-rep metrics; also fills rep-relative values (touch/rom consistency)."""
    out: dict[str, float] = {}
    if not reps:
        return out
    roms = np.array([r["rom_m"] for r in reps])
    med_rom = np.nanmedian(roms)
    touch = np.array([r["touch_x_px"] for r in reps])
    med_touch = np.nanmedian(touch)
    for r in reps:
        r["rom_offset_frac"] = (r["rom_m"] - med_rom) / med_rom if med_rom else np.nan
        r["touch_offset_m"] = (r["touch_x_px"] - med_touch) * (m_per_px or np.nan)
    v = np.array([r["mean_con_vel"] for r in reps])
    if np.any(np.isfinite(v)):
        best = np.nanmax(v[:2]) if len(v) >= 2 else v[0]
        out["best_mcv"] = float(best)
        out["last_mcv"] = float(v[-1])
        out["velocity_loss_pct"] = float(100 * (best - v[-1]) / best) if best > 0 else np.nan
        vl = out["velocity_loss_pct"]
        out["effort_hint"] = ("easy" if vl < 10 else "moderate" if vl < 20 else
                              "hard" if vl < 35 else "near failure")
    out["mean_rom_m"] = float(med_rom)
    return out
