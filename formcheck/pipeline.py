"""End-to-end analysis: video in, metrics + scores + overlay + report out."""
from __future__ import annotations

import dataclasses
import json
import math
import os

import numpy as np

from . import bar as B
from . import history as H
from . import movenet as MN
from . import pose as P
from .lifts import get_lift
from .metrics import build_scene, build_series, rep_metrics, set_metrics
from .reps import HANGING, on_bar_mask, segment
from .scoring import fix_list, main_fix, score_rep, confidence
from .video import probe, read_frame

MIN_ROM_M = 0.08
MAX_BAR_SPEED = 2.5  # m/s; faster than any barbell rep



def carrier_name(spec) -> str:
    """What carries the bar when no plate is seen: the shoulders in a squat (the bar sits on
    the upper back), else the hands."""
    return "shoulders" if spec.name == "squat" else "wrists"


# bar end further to the side of the body than this (torso lengths): not a side view
END_SIDE_MAX = 0.35


def carrier_point(spec, pose, side):
    """(n, 2) track of the body point that carries the bar, or None."""
    if pose is None:
        return None
    if spec.name == "squat":
        return pose.point(P.SIDE[side]["shoulder"])
    return pose.point(P.SIDE[side]["wrist"])

def _log(msg, verbose):
    if verbose:
        print(msg, flush=True)


def analyze(video: str, lift: str, weight: float | None = None, unit: str = "lb",
            reps: int | None = None, height_cm: float | None = None, facing: str | None = None,
            midfoot_px: float | None = None, seed: tuple[float, ...] | None = None,
            bar_end: tuple[float, float] | None = None, no_plate: bool = False,
            plate_cm: float = 45.0, out_dir: str | None = None, use_pose: bool = True,
            stabilize: bool = True,
            render: bool = True, history_csv: str | None = None, session_date: str | None = None,
            model_path: str = P.DEFAULT_MODEL, verbose: bool = True) -> dict:
    spec = get_lift(lift)
    info = probe(video)
    out_dir = out_dir or os.path.splitext(video)[0] + "_formcheck"
    os.makedirs(out_dir, exist_ok=True)
    warnings: list[str] = []
    _log(f"{os.path.basename(video)}: {info.width}x{info.height} @ {info.fps:.1f} fps, "
         f"{info.n_frames} frames", verbose)

    # 1. body tracking
    pose = None
    raw_pose = None
    pose_source = "mediapipe"
    if use_pose:
        if os.path.exists(model_path):
            # others in view: track only around the lifter
            strip = P.find_lifter_strip(info, model_path)
            if strip:
                _log(f"other people in view: tracking the lifter in x {strip[0]}-{strip[1]}", verbose)
            _log("tracking body...", verbose)
            raw = P.track_pose(info, model_path, strip=strip)
            _log(f"  person found in {raw.detection_rate:.0%} of frames", verbose)
            if raw.detection_rate > 0.2:
                raw_pose = raw
                pose = P.smooth_pose(raw, info.fps)
            else:
                warnings.append("person not detected in most frames: no joint angles")
        else:
            warnings.append(f"pose model missing ({model_path}): joint angles skipped")

    # 2. bar tracking
    bar = None
    trusted = False  # plate given by the user
    if spec.signal == "bar":
        side = pose.visible_side() if pose else None
        wrist = pose.point(P.SIDE[side]["wrist"]) if pose else None
        # both wrists: from an angled camera the near plate can be by either hand
        wrists = (np.stack([pose.point(P.L_WRIST), pose.point(P.R_WRIST)], axis=1)
                  if pose else None)
        # body found in under half the frames (e.g. the plate hides the head): its hands
        # and size guesses are unreliable, so let the plate stand on its own
        body_ok = pose is not None and pose.detection_rate >= 0.5
        hint = np.nanmedian(wrists, axis=0) if body_ok else None
        r_range = None
        torso = float("nan")
        if body_ok:
            # a 45 cm plate's radius is roughly 0.3-0.65x the shoulder-hip length
            torso = np.nanmedian(np.linalg.norm(pose.point(P.SIDE[side]["shoulder"])
                                                - pose.point(P.SIDE[side]["hip"]), axis=1))
            if np.isfinite(torso):
                r_range = (0.25 * torso, 0.75 * torso)
        on_bar = False
        if bar_end is not None:
            # no plate on the bar (or none in view): the user pointed at the end of the bar
            _log(f"following the end of the bar from ({bar_end[0]:.0f}, {bar_end[1]:.0f})...", verbose)
            s = None
            trusted = True
            bar = B.track_bar_end(info, *bar_end)
            _log(f"  bar end found in {bar.hit_rate:.0%} of frames", verbose)
            if bar.hit_rate < 0.5 and wrist is not None:
                carrier = carrier_point(spec, pose, side)
                warnings.append(f"the end of the bar was only followed in {bar.hit_rate:.0%} of frames: "
                                f"using the {carrier_name(spec)} as the bar instead (no plate scale)")
                bar = B.from_wrists(carrier, info.fps, carrier_name(spec))
        elif not no_plate:
            _log("finding the plate...", verbose)
        if bar is not None or no_plate:
            s = None  # no plate on the bar (the user said so): don't search for one
        elif seed is not None and len(seed) == 2:
            # the user pointed at the plate in the first frame
            s = B.tap_seed(read_frame(info.path, 0), *seed)
            if s is None:
                warnings.append("no plate found where you pointed: searching automatically")
        else:
            s = seed
        # given by the user: trust it, and follow it without the hands (from an angled
        # camera the near plate can be far from them, and when the bar rests on the floor)
        if bar is None:
            trusted = s is not None
        if bar is None and s is None and not no_plate and spec.name in B.BAR_LINE_LIFTS and body_ok and np.isfinite(torso):
            # a bar held below the hands: look for the plate along the bar first
            s = B.find_seed_on_bar(info, wrists, torso)
            on_bar = s is not None
            if on_bar:
                _log("  found along the bar", verbose)
        if bar is None and not no_plate:
            s = s or B.find_seed(info, hint_xy=hint, r_range=r_range)
        if bar is not None:
            pass
        elif s is not None:
            _log(f"  plate at ({s[0]:.0f}, {s[1]:.0f}) r={s[2]:.0f}px; tracking...", verbose)
            # a plate the user picked, or found on the bar, is followed on its own
            follow_hands = body_ok and not trusted and not on_bar
            bar = B.track_plate(info, s, hint=wrists if follow_hands else None)
            _log(f"  plate detected in {bar.hit_rate:.0%} of frames", verbose)
            # in a squat the bar moves with the shoulders: a circle that doesn't is something
            # else, e.g. plates stored on the rack while squatting an empty bar
            carrier = carrier_point(spec, pose, side) if body_ok else None
            if (spec.name == "squat" and not trusted and carrier is not None and bar.hit_rate >= 0.5
                    and not B.moves_with_body(bar.raw[:, 1], carrier[:, 1], torso)):
                _log("  the plate doesn't move with the lifter: not on the bar", verbose)
                warnings.append("no plate found on the bar (the circle found didn't move with you): "
                                f"using the {carrier_name(spec)} as the bar (no plate scale)")
                bar = B.from_wrists(carrier, info.fps, carrier_name(spec))
            elif bar.hit_rate < 0.5 and wrist is not None:
                warnings.append(f"plate only tracked in {bar.hit_rate:.0%} of frames: "
                                "using the wrists as the bar instead")
                bar = B.from_wrists(wrist, info.fps)
        elif wrist is not None:
            carrier = carrier_point(spec, pose, side)
            warnings.append(f"{'no plates on the bar' if no_plate else 'no plate found'}: "
                            f"using the {carrier_name(spec)} as the bar (no plate scale)")
            bar = B.from_wrists(carrier, info.fps, carrier_name(spec))
        else:
            raise RuntimeError("could not find a plate or a person to track")
        # 2a. the plate hides the head (MediaPipe finds people from the head): find the
        # body with the backup tracker, in crops placed from the plate
        if (use_pose and bar.source == "plate" and MN.supports(spec.name)
                and (raw_pose is None or raw_pose.detection_rate < 0.5)
                and os.path.exists(MN.MODEL)):
            _log("head hidden: tracking body with the backup tracker...", verbose)
            fb = MN.track(info, spec.name, bar.x, bar.y, float(np.nanmedian(bar.r)))
            step = max(1, round(info.fps / MN.RATE_HZ))
            sampled = fb.xy[::step]
            legs = np.zeros(len(sampled), bool)
            for sd in P.SIDE.values():
                legs |= np.isfinite(sampled[:, sd["hip"], 0]) & np.isfinite(sampled[:, sd["knee"], 0])
            _log(f"  hips and knees found in {legs.mean():.0%} of checked frames", verbose)
            if legs.mean() >= 0.5:
                raw_pose = fb
                pose = P.smooth_pose(fb, info.fps)
                pose_source = "movenet"
                warnings[:] = [w for w in warnings if not w.startswith("person not detected")]
                warnings.append("the plate hides the head, so the body was found with a backup "
                                "tracker: hip and knee positions are less precise")
        if bar.source == "plate" and plate_cm != 45.0:
            bar.r = bar.r * 45.0 / plate_cm  # so the 45 cm scale constant stays right
            bar.raw[:, 2] *= 45.0 / plate_cm

    # 2b. camera motion (gimbal / handheld): measure everything in a steady frame
    pose_draw = pose  # original-frame landmarks, for drawing
    cam = None
    if stabilize:
        from . import camera as CAM
        _log("checking camera motion...", verbose)
        boxes = CAM.person_boxes_from_pose(raw_pose.xy) if raw_pose is not None else None
        plates = bar.raw if bar is not None and bar.source == "plate" else None
        if bar is not None and bar.source == "bar end":  # leave the bar's end out too
            plates = np.column_stack([bar.raw[:, :2], np.full(len(bar.raw), getattr(bar, "mark_r", 0.0))])
        motion = CAM.estimate(info, boxes, plates)
        mag = motion.magnitude(info.width, info.height)
        moved = mag["max_shift_px"] > 0.01 * max(info.width, info.height) or mag["zoom_range"] > 1.02
        _log(f"  camera shift up to {mag['max_shift_px']:.0f}px, zoom x{mag['zoom_range']:.2f}"
             + (": compensating" if moved else ": steady"), verbose)
        if moved:
            cam = motion
            warnings.append(f"camera moved (up to {mag['max_shift_px']:.0f}px, zoom x{mag['zoom_range']:.2f}); "
                            "positions were measured against the background to cancel it")
            if bar is not None:
                bar = B.stabilize(bar, cam, info.fps)
            if raw_pose is not None:
                pose = P.smooth_pose(P.PoseTrack(cam.apply(raw_pose.xy), raw_pose.vis), info.fps)

    # 2c. the end of the bar is nearer the camera than the body unless the camera looks
    # straight along the bar: scale its movement to the body's, and from an angle where it
    # sits well to the side of the body, forward/back can't be measured
    end_angled = None
    bar_draw = None  # where to draw the bar's trail, when the measured track is rescaled
    if bar is not None and bar.source == "bar end" and pose is not None and pose.detection_rate >= 0.5:
        side_ = pose.visible_side()
        carrier = carrier_point(spec, pose, side_)
        torso_ = float(np.nanmedian(np.linalg.norm(pose.point(P.SIDE[side_]["shoulder"])
                                                   - pose.point(P.SIDE[side_]["hip"]), axis=1)))
        fit = B.end_vs_body(bar.raw[:, :2], carrier, torso_)
        _log(f"  bar end vs {carrier_name(spec)}: moves x{fit['mag'] or float('nan'):.2f}, "
             f"sits {fit['offset'] or float('nan'):.2f} torso to the side", verbose)
        if fit["mag"] is not None and fit["mag"] > 1.1:
            bar_draw = bar
            bar = B.rescale(bar, fit["mag"], info.fps)
            warnings.append(f"the end of the bar is nearer the camera than you, so it moves {fit['mag']:.1f}x "
                            f"as far in the picture: its movement was scaled to match your {carrier_name(spec)}")
        if fit["offset"] is not None and fit["offset"] > END_SIDE_MAX:
            end_angled = fit["offset"]

    height_m = height_cm / 100 if height_cm else None

    # 3. scene -> series -> reps, twice: the second pass knows when the lifter is standing
    scene = build_scene(pose, bar, info.fps, None, height_m, facing, midfoot_px)
    for pass_no in (1, 2):
        ser = build_series(spec, bar, pose, scene, info.fps)
        n = len(ser.y)
        min_rom_px = MIN_ROM_M / scene.m_per_px if scene.m_per_px else 0.05 * info.height
        y_seg, off_bar_s = ser.y, 0.0
        if spec.name in HANGING and "wrist" in ser.points:
            on = on_bar_mask(ser.points["wrist"][:, 1], ser.points["shoulder"][:, 1],
                             ser.points["hip"][:, 1], info.fps)
            if on is not None and on.any():
                y_seg = np.where(on, ser.y, np.nan)
                off_bar_s = float((~on).sum()) / info.fps
        rep_list, rep_warn = segment(y_seg, info.fps, spec.rest, min_rom_px, reps)
        if pass_no == 1 and rep_list:
            standing = np.zeros(n, bool)
            standing[:rep_list[0].start] = True
            for a, b in zip(rep_list[:-1], rep_list[1:]):
                standing[a.end:b.start] = True
            if standing.sum() < 3:
                standing[:max(3, rep_list[0].start)] = True
            scene = build_scene(pose, bar, info.fps, standing, height_m, facing, midfoot_px)
    if end_angled is not None and scene.camera_ok == "good":
        scene.camera_ok = "not side-on"
        scene.notes.append(f"the end of the bar sits well to the side of you in the picture ({end_angled:.2f} torso): "
                           "the camera isn't side-on, so forward/back numbers (bar vs mid-foot, drift) aren't "
                           "scored. Film from straight side-on, level with the bar")
    warnings += rep_warn + scene.notes
    if off_bar_s >= 0.5:
        warnings.append(f"ignored {off_bar_s:.1f} s with the hands off the bar (getting on or off)")

    # 4. metrics + scores
    rep_rows = [rep_metrics(r, spec, ser, scene, info.fps) for r in rep_list]
    # a barbell can't do a rep in under half a second or move over 2.5 m/s: that is the
    # tracker jumping between circles, not a rep
    if spec.signal == "bar" and bar is not None and bar.source in ("plate", "bar end"):
        keep = []
        for r, row in zip(rep_list, rep_rows):
            seg = np.abs(ser.vy[r.start:r.end + 1])
            fast = scene.m_per_px and np.any(np.isfinite(seg)) and np.nanmax(seg) > MAX_BAR_SPEED
            keep.append(not ((r.end - r.start) / info.fps < 0.5 or fast))
        if not all(keep):
            n_bad = keep.count(False)
            warnings.append(f"ignored {n_bad} movement{'s' if n_bad > 1 else ''} too fast to be a "
                            "rep (the plate tracker jumped)")
            rep_list = [r for r, k in zip(rep_list, keep) if k]
            rep_rows = [row for row, k in zip(rep_rows, keep) if k]
    set_m = set_metrics(rep_rows, scene.m_per_px)
    hid = [str(i + 1) for i, r in enumerate(rep_rows) if r.get("legs_hidden_at_turn")]
    if hid:
        where = "bottom" if spec.rest == "top" else "top"
        warnings.append(f"hips/knees hidden (behind the plate or out of view) at the {where} of "
                        f"rep{'s' if len(hid) > 1 else ''} {', '.join(hid)}: depth and leg angles "
                        "there are not measured. Film from slightly further back or lower, or "
                        "from the side where the plate doesn't cover the legs.")
    # horizontal checks are less trustworthy from a moving camera, and from an angled one
    # they mostly measure the angle (the near plate sits off to the side of the body):
    # not measured
    h_factor = 1.0
    if scene.camera_ok in ("borderline", "not side-on"):
        h_factor = 0.0
    elif cam is not None:
        h_factor = 0.75
    for r in rep_rows:
        r.update(score_rep(spec, r, h_factor))
    if rep_rows and any(r["score"] is None for r in rep_rows):
        n = sum(r["score"] is None for r in rep_rows)
        warnings.append(f"{n} rep{'s' if n > 1 else ''} not scored: no check could be measured")
    fix = main_fix(rep_rows)
    speed_unit = "m/s" if scene.m_per_px else "px/s"

    result = {
        "video": video, "lift": spec.name, "weight": weight, "unit": unit,
        "fps": info.fps, "frames": info.n_frames,
        "tracking": {
            "pose_detection_rate": pose.detection_rate if pose else 0.0,
            "pose_source": pose_source if pose else None,
            "bar_source": bar.source if bar else spec.signal,
            "bar_hit_rate": bar.hit_rate if bar else None,
            "plate_radius_px": bar.radius_px if bar else None,
            "camera_compensated": cam is not None,
            "plate_picked": trusted and bar is not None and bar.source in ("plate", "bar end"),
        },
        "scene": {"side": scene.side, "facing": "right" if scene.facing > 0 else "left",
                  "midfoot_x_px": scene.midfoot_x, "m_per_px": scene.m_per_px,
                  "scale_source": scene.scale_source, "camera_ratio": scene.camera_ratio,
                  "camera": scene.camera_ok},
        "set": set_m, "main_fix": fix, "fixes": fix_list(rep_rows, spec.name), "reps": rep_rows, "warnings": warnings,
        "speed_unit": speed_unit,
    }
    scores = [r["score"] for r in rep_rows if r["score"] is not None]
    result["set"]["mean_score"] = round(sum(scores) / len(scores)) if scores else None
    if rep_rows:
        result["set"]["measured"] = round(sum(r["measured"] for r in rep_rows) / len(rep_rows), 1)
        result["set"]["n_checks"] = rep_rows[0]["n_checks"]
        result["set"]["horizontal_weight"] = h_factor
        result["set"]["coverage"] = sum(r["coverage"] for r in rep_rows) / len(rep_rows)
        result["set"]["confidence"] = (confidence(result["set"]["coverage"])
                                       if scores else None)
        missing = sorted({m for r in rep_rows for m in r["missing"]},
                         key=lambda m: [c.label for c in spec.checks].index(m))
        result["set"]["missing"] = missing

    # 5. history
    if history_csv:
        result["vs_history"] = H.compare(H.load(history_csv), result)
        H.append(history_csv, H.rows_for(result, session_date))

    # 6. outputs
    if render:
        from .overlay import render as render_video
        _log("rendering overlay...", verbose)
        result["overlay"] = render_video(info, os.path.join(out_dir, "overlay.mp4"), spec.name,
                                         ser if bar_draw is None else dataclasses.replace(ser, x=bar_draw.x, y=bar_draw.y),
                                         rep_rows, pose_draw, scene.midfoot_x, speed_unit,
                                         cam=cam)
    with open(os.path.join(out_dir, "result.json"), "w") as f:
        json.dump(result, f, indent=2, default=_json_default)
    from .report import markdown
    with open(os.path.join(out_dir, "report.md"), "w") as f:
        f.write(markdown(result))
    result["out_dir"] = out_dir
    return result


def _json_default(o):
    if isinstance(o, (np.floating, np.integer)):
        o = o.item()
    if isinstance(o, float) and not math.isfinite(o):
        return None
    if isinstance(o, np.ndarray):
        return o.tolist()
    return str(o)
