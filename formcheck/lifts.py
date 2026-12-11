"""Per-lift configuration: what to track, where a rep starts, and how to score it.

Coordinates: image y grows downward. A lift with rest="top" starts with the
tracked point high (squat, bench, dips); rest="bottom" starts low (deadlift,
press from the shoulders, rows, pull-ups from a hang).

Check kinds
  min     value >= target -> on target; >= borderline -> borderline; else fix
  max     value <= target -> on target; <= borderline -> borderline; else fix
  absmax  |value| <= target ...
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace


@dataclass(frozen=True)
class Check:
    key: str
    label: str
    metric: str
    kind: str          # "min" | "max" | "absmax"
    target: float
    borderline: float
    unit: str
    cue: str
    weight: float = 1.0        # how much this check counts toward the rep score
    horizontal: bool = False   # depends on forward/back position: needs a true side view


@dataclass(frozen=True)
class LiftSpec:
    name: str
    signal: str        # "bar" (plate, else wrists) or "shoulders"
    rest: str          # "top" | "bottom"
    checks: tuple[Check, ...] = field(default_factory=tuple)


C = Check

LIFTS: dict[str, LiftSpec] = {
    "squat": LiftSpec("squat", "bar", "top", (
        C("depth", "Depth (hip vs knee)", "depth_margin", "min", 0.0, -0.08, "femur",
          "Sit a little deeper: hip crease below the top of the knee."),
        C("midfoot", "Bar over mid-foot at bottom", "bar_vs_midfoot_turn_m", "absmax", 0.05, 0.10, "m",
          "Keep the bar over mid-foot: weight balanced, not on the toes or heels."),
        C("hip_shoot", "Chest and hips rise together", "lean_change_early_con_deg", "max", 8, 15, "deg",
          "Drive chest and hips up together out of the hole."),
        C("lockout", "Knees locked at the top", "knee_end_deg", "min", 165, 155, "deg",
          "Finish each rep standing tall, knees locked."),
        C("bar_path", "Bar path stays vertical", "drift_range_m", "absmax", 0.06, 0.10, "m",
          "Bar is wandering forward/back: stay tight and push through mid-foot."),
    )),
    "deadlift": LiftSpec("deadlift", "bar", "bottom", (
        C("midfoot", "Bar over mid-foot at start", "bar_vs_midfoot_start_m", "absmax", 0.05, 0.08, "m",
          "Set up with the bar over mid-foot, shins close."),
        C("bar_close", "Bar stays close", "drift_range_m", "absmax", 0.05, 0.09, "m",
          "Keep the bar dragging up your legs: lats tight."),
        C("hip_shoot", "Chest and hips rise together", "lean_change_early_con_deg", "max", 5, 12, "deg",
          "Push the floor away: chest and hips rise together off the floor."),
        C("lockout_hip", "Hips locked out", "hip_turn_deg", "min", 165, 155, "deg",
          "Finish with the hips through: squeeze glutes, stand tall."),
        C("lockout_knee", "Knees locked out", "knee_turn_deg", "min", 165, 155, "deg",
          "Lock the knees at the top."),
    )),
    "bench": LiftSpec("bench", "bar", "top", (
        C("depth", "Full range (elbow at bottom)", "elbow_turn_deg", "max", 95, 110, "deg",
          "Touch the chest: full range every rep."),
        C("lockout", "Elbows locked at the top", "elbow_end_deg", "min", 160, 150, "deg",
          "Lock out fully at the top."),
        C("touch", "Same touch point", "touch_offset_m", "absmax", 0.04, 0.07, "m",
          "Touch the same spot every rep."),
        C("rom", "Consistent range", "rom_offset_frac", "absmax", 0.06, 0.12, "frac",
          "Keep the same range of motion rep to rep."),
    )),
    "press": LiftSpec("press", "bar", "bottom", (
        C("lockout", "Locked out overhead", "elbow_turn_deg", "min", 165, 155, "deg",
          "Lock out overhead and push the head through."),
        C("lean", "No excessive lean-back", "lean_max_deg", "max", 12, 20, "deg",
          "Squeeze glutes and brace: don't lean back to press."),
        C("bar_path", "Bar path close to the face", "drift_range_m", "absmax", 0.07, 0.11, "m",
          "Press straight up: move the head, not the bar."),
    )),
    "row": LiftSpec("row", "bar", "bottom", (
        C("torso", "Torso angle stays fixed", "lean_range_deg", "max", 10, 18, "deg",
          "Keep the torso still: no body English."),
        C("rom", "Consistent range", "rom_offset_frac", "absmax", 0.08, 0.15, "frac",
          "Pull to the same spot every rep."),
    )),
    "pullup": LiftSpec("pullup", "shoulders", "bottom", (
        C("chin", "Chin over the bar", "nose_above_wrist_turn_m", "min", 0.0, -0.04, "m",
          "Pull until the chin clears the bar."),
        C("hang", "Full hang at the bottom", "elbow_start_deg", "min", 155, 140, "deg",
          "Start every rep from a full hang."),
        C("swing", "Controlled, no kip", "swing_ratio", "max", 0.15, 0.30, "torso",
          "Control the swing: tight core, legs still."),
    )),
    "dip": LiftSpec("dip", "shoulders", "top", (
        C("depth", "Depth (elbow 90°)", "elbow_turn_deg", "max", 90, 100, "deg",
          "Go down until the elbows reach 90°."),
        C("lockout", "Locked out at the top", "elbow_end_deg", "min", 160, 150, "deg",
          "Lock the elbows at the top."),
        C("shrug", "Shoulders down, not shrugged", "shrug_ratio", "min", 0.8, 0.65, "pct",
          "Keep the shoulders down and back, away from the ears."),
        C("shoulder_depth", "Shoulders no lower than elbows", "shoulder_below_elbow_turn", "max",
          0.1, 0.25, "arm", "Don't sink past the elbows: stop with the shoulders level with them."),
        C("tempo", "Controlled descent", "ecc_time_s", "min", 1.0, 0.6, "s",
          "Lower under control: about a second on the way down."),
        C("legs", "Legs still, no kicking", "knee_range_deg", "max", 35, 50, "deg",
          "Keep the legs still: press up with the arms, no kicking."),
    )),
    "muscleup": LiftSpec("muscleup", "shoulders", "bottom", (
        C("hang", "Full hang at the bottom", "elbow_start_deg", "min", 155, 140, "deg",
          "Start from a full hang."),
        C("lockout", "Locked out on top", "elbow_turn_deg", "min", 160, 150, "deg",
          "Finish with elbows locked on top of the bar."),
        C("swing", "Controlled swing", "swing_ratio", "max", 0.35, 0.50, "torso",
          "Tighter swing: keep the kip compact."),
    )),
}

# How much each check counts (the most important faults weigh the most), and which
# checks depend on horizontal position (unreliable when the camera isn't side-on).
WEIGHTS = {
    "squat": {"depth": 3, "midfoot": 2, "hip_shoot": 2, "lockout": 1, "bar_path": 1.5},
    "deadlift": {"midfoot": 2, "bar_close": 2, "hip_shoot": 3, "lockout_hip": 1.5, "lockout_knee": 1},
    "bench": {"depth": 2, "lockout": 1.5, "touch": 1, "rom": 1.5},
    "press": {"lockout": 2, "lean": 2, "bar_path": 1.5},
    "row": {"torso": 2, "rom": 1},
    "pullup": {"chin": 3, "hang": 2, "swing": 1},
    "dip": {"depth": 2, "lockout": 1, "shrug": 1.5, "shoulder_depth": 1, "tempo": 1, "legs": 1},
    "muscleup": {"hang": 1.5, "lockout": 2, "swing": 1},
}
HORIZONTAL = {"midfoot", "bar_path", "bar_close", "touch"}
LIFTS = {name: replace(spec, checks=tuple(
    replace(c, weight=WEIGHTS[name].get(c.key, 1.0), horizontal=c.key in HORIZONTAL) for c in spec.checks))
    for name, spec in LIFTS.items()}

ALIASES = {
    "back squat": "squat", "front squat": "squat", "squats": "squat",
    "dl": "deadlift", "conventional deadlift": "deadlift", "sumo": "deadlift", "rdl": "deadlift",
    "bench press": "bench", "benchpress": "bench",
    "ohp": "press", "overhead press": "press", "military press": "press",
    "barbell row": "row", "bent over row": "row", "pendlay row": "row",
    "pull-up": "pullup", "pull up": "pullup", "pullups": "pullup", "chin-up": "pullup", "chinup": "pullup",
    "dips": "dip", "muscle-up": "muscleup", "muscle up": "muscleup",
}


def get_lift(name: str) -> LiftSpec:
    key = name.strip().lower()
    key = ALIASES.get(key, key)
    if key not in LIFTS:
        raise ValueError(f"unknown lift '{name}'. Known: {', '.join(LIFTS)}")
    return LIFTS[key]
