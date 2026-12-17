"""Command line: python -m formcheck VIDEO --lift squat --weight 225 --reps 5"""
from __future__ import annotations

import argparse
import sys

from .lifts import LIFTS
from .pipeline import analyze


def _ft_in_to_cm(text):
    """5'6, 5'6", 5-6, 5 6 or 5ft6in -> cm."""
    if not text:
        return None
    import re
    m = re.fullmatch(r"\s*(\d+)\s*(?:(?:'|ft|-|\s)\s*(\d+(?:\.\d+)?)?)?\s*(?:\"|in)?\s*", text)
    if not m:
        raise SystemExit(f"--height: can't read {text!r}; use feet and inches like 5'6")
    return (int(m.group(1)) * 12 + float(m.group(2) or 0)) * 2.54


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="formcheck", description="Analyze a side-view lifting video.")
    p.add_argument("video")
    p.add_argument("--lift", required=True, help=f"one of: {', '.join(LIFTS)}")
    p.add_argument("--weight", type=float)
    p.add_argument("--unit", default="lb", choices=["lb", "kg"])
    p.add_argument("--reps", type=int, help="expected reps (helps ignore unracking/walkout)")
    p.add_argument("--height-cm", type=float, help="lifter height, for scale when no plate is visible")
    p.add_argument("--height", help="lifter height in feet and inches, e.g. 5'6 or 5-6 (instead of --height-cm)")
    p.add_argument("--plate-cm", type=float, default=45.0, help="plate diameter (default 45)")
    p.add_argument("--facing", choices=["left", "right"], help="override auto-detected facing")
    p.add_argument("--midfoot-px", type=float, help="override auto-detected mid-foot x (px)")
    p.add_argument("--seed", help="if auto-detect picks the wrong circle: the plate's centre x,y in px in the "
                   "first frame (its size is then found), or x,y,r")
    p.add_argument("--bar-end", help="empty bar or no plate in view: the end of the bar (sleeve tip nearest "
                   "the camera) as x,y in px in the first frame; it is followed through the video")
    p.add_argument("--no-plate", action="store_true", help="empty bar: don't search for a plate "
                   "(faster); the shoulders (squat) or hands stand in for the bar unless --bar-end is given")
    p.add_argument("--out", help="output folder (default: <video>_formcheck)")
    p.add_argument("--history", help="CSV of past sessions to compare with and append to")
    p.add_argument("--date", help="session date for the history row (default today)")
    p.add_argument("--no-pose", action="store_true")
    p.add_argument("--no-stabilize", action="store_true", help="skip camera-motion compensation")
    p.add_argument("--no-video", action="store_true", help="skip rendering the overlay")
    p.add_argument("-q", "--quiet", action="store_true")
    a = p.parse_args(argv)

    seed = tuple(float(v) for v in a.seed.split(",")) if a.seed else None
    bar_end = tuple(float(v) for v in a.bar_end.split(","))[:2] if a.bar_end else None
    try:
        r = analyze(a.video, a.lift, weight=a.weight, unit=a.unit, reps=a.reps,
                    height_cm=a.height_cm if a.height_cm else _ft_in_to_cm(a.height), facing=a.facing, midfoot_px=a.midfoot_px, seed=seed, bar_end=bar_end, no_plate=a.no_plate,
                    plate_cm=a.plate_cm, out_dir=a.out, use_pose=not a.no_pose,
                    render=not a.no_video, stabilize=not a.no_stabilize, history_csv=a.history, session_date=a.date,
                    verbose=not a.quiet)
    except (RuntimeError, ValueError, FileNotFoundError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    with open(f"{r['out_dir']}/report.md") as f:
        print("\n" + f.read())
    print(f"outputs in {r['out_dir']}/")
    return 0


if __name__ == "__main__":
    sys.exit(main())
