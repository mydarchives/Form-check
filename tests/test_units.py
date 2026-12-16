import os

import numpy as np
import pytest

from formcheck import pose as P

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
    # depth weighs 3 of the squat's 9.5: missing it entirely costs 3/9.5
    assert bad["score"] == round(100 * 6.5 / 9.5)
    assert main_fix([good, bad])["key"] == "depth"


def test_partial_credit_is_continuous():
    from formcheck.scoring import points
    c = get_lift("squat").checks[0]  # depth: target 0, borderline -0.08, zero at -0.16
    assert points(c, 0.1) == 1.0
    assert points(c, -0.08) == 0.5
    assert abs(points(c, -0.04) - 0.75) < 1e-9
    assert points(c, -0.3) == 0.0
    bp = get_lift("squat").checks[4]  # bar path absmax 0.06 / 0.10, zero at 0.14
    assert abs(points(bp, -0.08) - 0.75) < 1e-9
    # a near miss now scores better than a big miss
    base = {"depth_margin": 0.1, "bar_vs_midfoot_turn_m": 0.0, "lean_change_early_con_deg": 0, "knee_end_deg": 175}
    near = score_rep(get_lift("squat"), {**base, "drift_range_m": 0.07})["score"]
    far = score_rep(get_lift("squat"), {**base, "drift_range_m": 0.20})["score"]
    assert 100 > near > far


def test_coverage_and_confidence():
    lift = get_lift("squat")
    # only lockout (1) + bar path (1.5) of 9.5 measured: still scored, low confidence
    r = score_rep(lift, {"knee_end_deg": 175, "drift_range_m": 0.02})
    assert r["score"] == 100 and r["measured"] == 2 and r["confidence"] == "low"
    assert "Depth (hip vs knee)" in r["missing"]
    # add mid-foot (2) and hip timing (2): 6.5 of 9.5 -> medium
    r = score_rep(lift, {"knee_end_deg": 175, "drift_range_m": 0.02,
                         "bar_vs_midfoot_turn_m": 0.0, "lean_change_early_con_deg": 0})
    assert r["score"] == 100 and r["measured"] == 4 and r["confidence"] == "medium"
    # nothing measured -> no score
    r = score_rep(lift, {})
    assert r["score"] is None and r["confidence"] is None


def test_horizontal_checks_count_less_from_a_bad_angle():
    lift = get_lift("squat")
    m = {"depth_margin": 0.1, "bar_vs_midfoot_turn_m": 0.0, "lean_change_early_con_deg": 0,
         "knee_end_deg": 175, "drift_range_m": 0.30}  # bar path badly off
    side_on = score_rep(lift, m, horizontal_factor=1.0)["score"]
    angled = score_rep(lift, m, horizontal_factor=0.5)["score"]
    assert angled > side_on
    # not side-on at all: forward/back checks aren't measured
    r = score_rep(lift, m, horizontal_factor=0.0)
    assert r["score"] == 100
    assert "Bar path stays vertical" in r["missing"]
    assert all(c["status"] == "n/a" for c in r["checks"] if c["key"] in ("midfoot", "bar_path"))


def test_tap_seed_finds_the_plate_pointed_at():
    import cv2
    from formcheck.bar import tap_seed
    img = np.full((720, 480, 3), 200, np.uint8)
    cv2.circle(img, (300, 500), 80, (30, 30, 30), -1)  # plate
    cv2.circle(img, (120, 200), 60, (60, 60, 60), -1)  # something else round
    c = tap_seed(img, 310, 490)
    assert c is not None and abs(c[0] - 300) < 8 and abs(c[1] - 500) < 8 and abs(c[2] - 80) < 10
    c = tap_seed(img, 125, 195)
    assert c is not None and abs(c[0] - 120) < 8
    assert tap_seed(img, 450, 60) is None  # nothing there


def test_all_lifts_resolve():
    for name in ["squat", "deadlift", "bench press", "ohp", "row", "pull-up", "dips", "muscle-up"]:
        assert get_lift(name).checks


def test_smooth_window_is_odd_at_low_fps():
    # 0.2 s at 15 fps rounds to 3 frames; with order 2 the window must grow to 5, not 4
    x = np.sin(np.linspace(0, 6, 60))
    y = smooth(x, 15.0, window_s=0.2)
    assert np.all(np.isfinite(y)) and np.max(np.abs(y - x)) < 0.05


def test_pullup_getting_off_the_bar_is_not_a_rep():
    from formcheck.reps import on_bar_mask
    fps = 30
    seg = lambda a, b, s: list(np.linspace(a, b, int(s * fps), endpoint=False))
    # shoulders (y down): hang 540, three pulls to 360 (short pause before the third),
    # then a step down with the hands still on the bar (shoulders 580), then hands off
    sh = (seg(540, 540, 1) + seg(540, 360, 1.2) + seg(360, 540, 1) + seg(540, 540, 0.4)
          + seg(540, 360, 1.2) + seg(360, 540, 1) + seg(540, 540, 0.2)
          + seg(540, 360, 1.5) + seg(360, 540, 1) + seg(540, 540, 1)
          + seg(540, 580, 1) + seg(580, 740, 1) + seg(740, 740, 3))
    sh = np.array(sh)
    n = len(sh)
    off = n - int(4 * fps)
    wrist = np.where(np.arange(n) < off, 330.0, sh + 150)
    hip = sh + 230
    on = on_bar_mask(wrist, sh, hip, fps)
    assert on[:off].all() and not on[off + 5:].any()
    reps, _ = segment(np.where(on, sh, np.nan), fps, "bottom", 50)
    assert len(reps) == 3
    for r in reps:  # every rep starts and ends at the hang, not partway up or stepping down
        assert abs(sh[r.start] - 540) < 12 and abs(sh[r.end] - 540) < 12


def test_dip_shoulder_checks():
    from formcheck.metrics import _support_metrics
    n = 30
    # top (frame 0): ear 60 px above the shoulder, shoulder 70 px above the elbow;
    # bottom (frame 15): shoulders shrugged to 40 px from the ear and sunk 14 px below the elbow
    sh = np.tile([300.0, 500.0], (n, 1)); el = np.tile([330.0, 570.0], (n, 1))
    sh[10:21] = [300, 640]; el[10:21] = [360, 626]
    ear = sh + [0, -60]; ear[10:21] = sh[10:21] + [0, -40]
    m = _support_metrics({"ear": ear, "shoulder": sh, "elbow": el}, 0, 15, 29, 3)
    assert abs(m["shrug_ratio"] - 40 / 60) < 1e-6
    assert m["shoulder_below_elbow_turn"] > 0.1
    # streetlifting depth: shoulder at or below the elbow passes; well above it fails
    dip = get_lift("dip")
    r = score_rep(dip, {"elbow_end_deg": 170, "knee_range_deg": 10, **m})
    assert {c["key"]: c["status"] for c in r["checks"]}["depth"] == "on target"
    r = score_rep(dip, {"elbow_end_deg": 170, "knee_range_deg": 10, "shoulder_below_elbow_turn": -0.3})
    assert {c["key"]: c["status"] for c in r["checks"]}["depth"] == "fix" and r["score"] < 60


def test_movenet_helpers():
    from formcheck import movenet as MN
    # crop: 6.5 plate radii square, centred 2 radii below the plate, mapped onto 256 px
    m, x0, y0, side = MN.crop_matrix(400.0, 300.0, 100.0, "squat")
    assert side == 650 and x0 == 75 and y0 == 175
    corner = m @ np.array([x0 + side, y0 + side, 1.0])
    assert np.allclose(corner, [256, 256])
    # visibility between checked frames is interpolated, and held after the last one
    vis = np.zeros((7, 33)); vis[0, 23] = 1.0; vis[3, 23] = 0.4; vis[6, 23] = 1.0
    MN.fill_between_checks(vis, 3)
    assert np.allclose(vis[:, 23], [1.0, 0.8, 0.6, 0.4, 0.6, 0.8, 1.0])
    # a frame counts as detected when any landmark is found (MoveNet leaves the head empty)
    xy = np.full((2, 33, 2), np.nan); xy[1, 24] = (10, 20)
    assert list(P.PoseTrack(xy, np.zeros((2, 33))).detected) == [False, True]
    assert MN.supports("squat") and not MN.supports("bench")


def test_movenet_model_runs():
    import cv2
    from formcheck import movenet as MN
    if not os.path.exists(MN.MODEL):
        pytest.skip("MoveNet model missing")
    net = cv2.dnn.readNetFromONNX(MN.MODEL)
    net.setInput(cv2.dnn.blobFromImage(np.zeros((256, 256, 3), np.uint8)))
    out = net.forward()
    assert out.shape == (1, 1, 17, 3) and np.all((out >= 0) & (out <= 1))


def test_plate_found_along_the_bar():
    import cv2
    from formcheck.bar import bar_line, circles_on_line
    img = np.full((900, 700), 190, np.uint8)
    for k in range(12):  # a busy background of round things
        cv2.circle(img, (60 + 55 * k, 120 + (k % 3) * 70), 45, 90, 4)
    hands = np.array([[330.0, 560.0], [350.0, 570.0]])
    a, b = np.array([120.0, 450.0]), np.array([600.0, 690.0])  # bar, ~27 deg
    cv2.line(img, tuple(a.astype(int)), tuple(b.astype(int)), 120, 6)
    cv2.circle(img, (540, 660), 110, 30, -1)  # near plate, on the bar
    cv2.circle(img, (170, 475), 80, 40, -1)   # far plate
    torso = 150.0
    line = bar_line(img, hands, torso)
    assert line is not None
    p0, u = line
    ang = np.degrees(np.arctan2(u[1], u[0])) % 180
    assert abs(ang - 26.6) < 4
    cs = circles_on_line(img, p0, u, torso)
    near = max((c for c in cs if c[0] >= 0.9 * max(q[0] for q in cs)), key=lambda c: c[3])
    assert abs(near[1] - 540) < 12 and abs(near[2] - 660) < 12 and abs(near[3] - 110) < 12


def _person(cx, cy, torso=100.0, spread=40.0):
    """33 landmarks around a torso centre: shoulders above, hips below, the rest spread."""
    from formcheck import pose as P
    xy = np.tile([cx, cy], (33, 1)).astype(float)
    xy[:, 0] += np.linspace(-spread, spread, 33)
    xy[[P.L_SHOULDER, P.R_SHOULDER]] = [[cx - 10, cy - torso / 2], [cx + 10, cy - torso / 2]]
    xy[[P.L_HIP, P.R_HIP]] = [[cx - 10, cy + torso / 2], [cx + 10, cy + torso / 2]]
    return xy


def test_lifter_strip_crops_out_someone_resting_at_the_side():
    from formcheck import pose as P
    # lifter in the middle going up and down; someone sitting still at the left
    samples = [[_person(100, 600), _person(400, 600 - 300 * abs(np.sin(k / 3)))]
               for k in range(24)]
    strip = P.lifter_strip(samples, 720)
    assert strip is not None
    x0, x1 = strip
    assert 100 < x0 <= 400 - 40 and x1 >= 400 + 40


def test_lifter_strip_ignores_a_second_find_on_the_lifter():
    from formcheck import pose as P
    # a lifter lying on a bench, found once more shifted along the body: nothing to crop
    samples = [[_person(300, 500, spread=200), _person(420, 520)] for k in range(24)]
    assert P.lifter_strip(samples, 720) is None
    # nobody else at all
    assert P.lifter_strip([[_person(300, 500)] for _ in range(24)], 720) is None


def test_a_circle_that_doesnt_move_with_the_shoulders_is_not_the_plate():
    from formcheck import bar as B
    t = np.linspace(0, 4 * np.pi, 120)
    shoulders = 500 + 150 * (1 - np.cos(t)) / 2
    assert B.moves_with_body(shoulders + 3 * np.sin(7 * t), shoulders, 200)  # on the bar
    # plates stored on the rack: still, with the tracker hopping between them
    hop = 400 + 300 * (np.arange(120) // 15 % 2)
    assert not B.moves_with_body(hop.astype(float), shoulders, 200)
    # the lifter hardly moves: can't tell, so keep the plate
    assert B.moves_with_body(hop.astype(float), 500 + 5 * np.sin(t), 200)


def test_hip_lift_counts_a_bridge_but_not_jitter_or_hidden_hips():
    from formcheck.metrics import _hip_lift
    fps = 30.0
    rng = np.random.default_rng(0)
    y = 500 + rng.normal(0, 2, 90)                 # hips on the bench, tracking jitter
    assert _hip_lift(y, None, 0, 89, fps) < 6
    y2 = y.copy(); y2[40:60] -= 40                 # hips bridge 40 px up mid-rep
    assert 35 < _hip_lift(y2, None, 0, 89, fps) < 45
    hid = np.zeros(90, bool); hid[10:60] = True    # plate in front of the hips
    assert np.isnan(_hip_lift(y2, hid, 0, 89, fps))


def test_bar_end_vs_body_scale_and_angle():
    from formcheck.bar import end_vs_body
    t = np.linspace(0, 4 * np.pi, 200)
    carrier = np.stack([np.full(200, 300.0), 400 + 80 * (1 - np.cos(t))], 1)
    # side view: the bar end on top of the shoulders, moving a bit more (nearer the camera)
    side = np.stack([carrier[:, 0] + 15, 390 + 1.15 * 80 * (1 - np.cos(t))], 1)
    f = end_vs_body(side, carrier, torso=300)
    assert abs(f["mag"] - 1.15) < 0.02 and f["offset"] < 0.1
    # from behind at an angle: far to the side and moving 1.8x as far
    angled = np.stack([carrier[:, 0] + 250, 380 + 1.8 * 80 * (1 - np.cos(t))], 1)
    f = end_vs_body(angled, carrier, torso=300)
    assert abs(f["mag"] - 1.8) < 0.02 and f["offset"] > 0.8
    # a point that doesn't move with the body: no scale
    still = np.stack([carrier[:, 0], np.full(200, 380.0) + np.random.default_rng(0).normal(0, 3, 200)], 1)
    assert end_vs_body(still, carrier, torso=300)["mag"] is None
