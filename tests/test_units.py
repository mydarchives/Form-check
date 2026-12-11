import numpy as np

from formcheck.angles import joint_angle, lean_from_vertical
from formcheck.lifts import get_lift
from formcheck.reps import segment
from formcheck.scoring import evaluate, main_fix, score_rep
from formcheck.signals import fill_gaps, smooth
from tests.synth import rep_curve


def test_joint_angle_straight_and_right():
    a, b, c = np.array([0, 0.]), np.array([0, 1.]), np.array([0, 2.])
    assert abs(joint_angle(a, b, c) - 180) < 1e-6
    assert abs(joint_angle(np.array([1, 1.]), b, c) - 90) < 1e-6


def test_lean():
    assert abs(lean_from_vertical(np.array([0, 0.]), np.array([0, 10.]))) < 1e-6   # upright
    assert abs(lean_from_vertical(np.array([10, 10.]), np.array([0, 10.])) - 90) < 1e-6
    assert abs(lean_from_vertical(np.array([10, 0.]), np.array([0, 10.])) - 45) < 1e-6


def test_fill_gaps_respects_max_gap():
    x = np.array([0, np.nan, 2, np.nan, np.nan, np.nan, 6.])
    f = fill_gaps(x, max_gap=1)
    assert f[1] == 1 and np.isnan(f[4])


def test_segment_counts_reps_top_and_bottom():
    fps = 30
    d = rep_curve(400, fps, 4, 100)
    y_top = 200 + d + np.random.default_rng(0).normal(0, 1, len(d))   # squat: bar goes down
    reps, _ = segment(smooth(y_top, fps), fps, "top", 20)
    assert len(reps) == 4
    for r in reps:
        assert r.start < r.turn < r.end
    y_bot = 400 - d                                                      # deadlift: bar goes up
    reps, _ = segment(y_bot, fps, "bottom", 20)
    assert len(reps) == 4


def test_segment_expected_drops_small_movements():
    fps = 30
    d = rep_curve(400, fps, 3, 100, rest_s=2.5)
    d[10:40] += 50 * np.sin(np.linspace(0, np.pi, 30))   # unrack wobble before the set
    reps, warn = segment(200 + d, fps, "top", 10, expected=3)
    assert len(reps) == 3 and warn


def test_scoring():
    lift = get_lift("back squat")
    c = lift.checks[0]  # depth: min 0 / -0.08
    assert evaluate(c, 0.05) == "on target"
    assert evaluate(c, -0.05) == "borderline"
    assert evaluate(c, -0.2) == "fix"
    assert evaluate(c, float("nan")) == "n/a"
    good = score_rep(lift, {"depth_margin": 0.1, "bar_vs_midfoot_turn_m": 0.01,
                            "lean_change_early_con_deg": 2, "knee_end_deg": 175, "drift_range_m": 0.02})
    assert good["score"] == 100
    bad = score_rep(lift, {"depth_margin": -0.2, "bar_vs_midfoot_turn_m": 0.01,
                           "lean_change_early_con_deg": 2, "knee_end_deg": 175, "drift_range_m": 0.02})
    assert bad["score"] == 80
    assert main_fix([good, bad])["key"] == "depth"


def test_all_lifts_resolve():
    for name in ["squat", "deadlift", "bench press", "ohp", "row", "pull-up", "dips", "muscle-up"]:
        assert get_lift(name).checks


def test_smooth_window_is_odd_at_low_fps():
    # 0.2 s at 15 fps rounds to 3 frames; with order 2 the window must grow to 5, not 4
    x = np.sin(np.linspace(0, 6, 60))
    y = smooth(x, 15.0, window_s=0.2)
    assert np.all(np.isfinite(y)) and np.max(np.abs(y - x)) < 0.05
