import os

import numpy as np
import pytest

from formcheck import analyze
from formcheck.pose import DEFAULT_MODEL, detect_image
from tests.synth import PERSON, bar_end_video, gimbal_video, person_video, plate_video

HAVE_MODEL = os.path.exists(DEFAULT_MODEL)


def test_plate_only_squat(tmp_path):
    vid = str(tmp_path / "plate.mp4")
    gt = plate_video(vid, n_reps=3)
    r = analyze(vid, "squat", weight=225, reps=3, use_pose=False, out_dir=str(tmp_path / "out"),
                history_csv=str(tmp_path / "hist.csv"), verbose=False)
    assert len(r["reps"]) == 3
    assert r["scene"]["scale_source"] == "plate"
    assert abs(r["tracking"]["plate_radius_px"] - gt["radius"]) < 3
    for rep in r["reps"]:
        assert abs(rep["rom_m"] - gt["rom_m"]) / gt["rom_m"] < 0.08
        assert rep["drift_range_m"] < 0.02
        # cosine rep of 2 s: concentric half = 1 s
        assert abs(rep["con_time_s"] - 1.0) < 0.25
    assert os.path.exists(r["overlay"]) and os.path.getsize(r["overlay"]) > 10_000
    assert os.path.exists(os.path.join(r["out_dir"], "report.md"))


def test_plate_ignores_static_plate_noise_and_blur(tmp_path):
    vid = str(tmp_path / "hard.mp4")
    gt = plate_video(vid, n_reps=4, hard=True)
    r = analyze(vid, "squat", reps=4, use_pose=False, render=False,
                out_dir=str(tmp_path / "out"), verbose=False)
    assert len(r["reps"]) == 4
    assert r["tracking"]["bar_hit_rate"] > 0.8
    for rep in r["reps"]:
        assert abs(rep["rom_m"] - gt["rom_m"]) / gt["rom_m"] < 0.1


def test_camera_follow_is_cancelled(tmp_path):
    vid = str(tmp_path / "gimbal.mp4")
    gt = gimbal_video(vid, n_reps=3)
    kw = dict(lift="squat", reps=3, use_pose=False, render=False, verbose=False)
    steady = analyze(vid, out_dir=str(tmp_path / "a"), **kw)
    raw = analyze(vid, out_dir=str(tmp_path / "b"), stabilize=False, **kw)
    assert steady["tracking"]["camera_compensated"]
    for rep in steady["reps"]:
        assert abs(rep["rom_m"] - gt["rom_m"]) / gt["rom_m"] < 0.1
    # without compensation the camera hides most of the movement
    assert np.mean([r["rom_m"] for r in raw["reps"]]) < 0.6 * gt["rom_m"]


def test_bar_end_is_followed(tmp_path):
    from formcheck import bar as B
    from formcheck.video import probe
    vid = str(tmp_path / "end.mp4")
    gt = bar_end_video(vid, n_reps=3, drift=20)
    t = B.track_bar_end(probe(vid), *gt["tips"][0])
    assert t.hit_rate > 0.95
    err = np.hypot(t.raw[:, 0] - gt["tips"][:, 0], t.raw[:, 1] - gt["tips"][:, 1])
    assert np.nanmedian(err) < 2 and np.nanmax(err) < 8
    r = analyze(vid, "squat", reps=3, use_pose=False, render=False, bar_end=tuple(gt["tips"][0]),
                out_dir=str(tmp_path / "out"), verbose=False)
    assert len(r["reps"]) == 3
    assert r["tracking"]["bar_source"] == "bar end" and r["tracking"]["plate_picked"]


def test_history_compare(tmp_path):
    hist = str(tmp_path / "hist.csv")
    v1, v2 = str(tmp_path / "a.mp4"), str(tmp_path / "b.mp4")
    plate_video(v1, n_reps=2)
    plate_video(v2, n_reps=2, drift=30)
    analyze(v1, "squat", weight=200, use_pose=False, render=False, history_csv=hist,
            session_date="2026-12-01", out_dir=str(tmp_path / "o1"), verbose=False)
    r = analyze(v2, "squat", weight=200, use_pose=False, render=False, history_csv=hist,
                session_date="2026-12-08", out_dir=str(tmp_path / "o2"), verbose=False)
    vh = r["vs_history"]
    assert vh["same_weight"] and vh["date"] == "2026-12-01"
    assert vh["changes"]["drift_range_m"]["delta"] > 0.05


@pytest.mark.skipif(not HAVE_MODEL, reason="pose model not downloaded")
def test_pose_on_photo():
    import cv2
    pts = detect_image(cv2.imread(PERSON))
    assert pts is not None
    # ankles below knees below hips (image y down)
    assert pts[27, 1] > pts[25, 1] > pts[23, 1]


@pytest.mark.skipif(not HAVE_MODEL, reason="pose model not downloaded")
def test_full_pipeline_with_person(tmp_path):
    vid = str(tmp_path / "person.mp4")
    gt = person_video(vid, n_reps=3)
    # the synthetic "background" is the photo itself, which moves with the person,
    # so camera compensation would (correctly) cancel the motion: switch it off here
    r = analyze(vid, "squat", weight=135, reps=3, out_dir=str(tmp_path / "out"),
                stabilize=False, verbose=False)
    assert r["tracking"]["pose_detection_rate"] > 0.9
    assert len(r["reps"]) == 3
    assert r["scene"]["midfoot_x_px"] is not None
    for rep in r["reps"]:
        assert abs(rep["rom_m"] - gt["rom_m"]) / gt["rom_m"] < 0.1
        assert np.isfinite(rep["knee_turn_deg"])
        assert rep["score"] is not None
