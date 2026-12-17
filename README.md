# formcheck

Lifting form analysis from one side-view phone video.

**▶ Try it: [mydarchives.github.io/Form-check](https://mydarchives.github.io/Form-check/)**. It runs
in your browser, so your video is never uploaded.

There are two versions of the same method:
- **Web app** (`docs/`): JavaScript, MediaPipe and OpenCV.js running on the device. While the
  video plays you get the skeleton and bar path on top, plus a live panel: a bar-travel chart with
  a playhead, live speed and phase, joint angles matched to numbered markers on the body, and each
  rep's checks and coaching cue as it finishes. The report ends with **How to fix**: the top
  faults, each with a technique tip and a drill. **Export video** records a phone-format (9:16,
  1080x1920) video to save or share: the live panel on top, the video zoomed in on the lifter
  below, a coach tip after each rep and a closing summary card with the fixes. MP4 (WebM on
  browsers that can't record MP4). History is kept in the browser.
- **Python package** (`formcheck/`): command-line version and the reference implementation. The web
  app's numbers are checked against it.

It combines:

- **Body tracking** (MediaPipe Pose, 33 landmarks/frame): knee, hip and elbow angles, torso lean,
  depth, mid-foot position, facing direction, camera-angle check.
- **Bar tracking** (weight-plate detection): bar path, range of motion, speed for each rep. The plate
  (45 cm) also sets the scale in metres.

It finds the reps itself, measures each one, scores it against checks for that lift, renders an
annotated video, and compares with your past sessions.

Supported: `squat`, `deadlift`, `bench`, `press`, `row`, `pullup`, `dip`, `muscleup`
(plus aliases such as "back squat", "ohp", "chin-up").

## Web app

Static site in `docs/`, no build step. The browser libraries and the pose model are included
in `docs/js/vendor/` and `docs/models/` (licenses alongside).

```bash
cd docs && python3 -m http.server 8123   # then open http://localhost:8123
```

To publish: **Settings → Pages → Deploy from a branch → `main` / `/docs`**.

Checked against the Python version on a real 22 s gimbal-filmed squat set (3 reps):

| | Python | Web (Full) | Web (Quick) |
|---|---|---|---|
| Bar travel per rep | 54 / 55 / 52 cm | 54 / 55 / 53 cm | 54 / 53 / 52 cm |
| Mean upward speed | 0.25 / 0.24 / 0.20 m/s | 0.25 / 0.25 / 0.20 m/s | 0.24 / 0.24 / 0.21 m/s |

`tests/web/run.js` runs the page headless on a clip and prints the same summary.

Browser notes: iPhone/DJI `.mov` files are HEVC. Safari decodes them, but Chrome on Android or
Windows may not; export as H.264 MP4 if the page reports that it can't decode the video.

## iPhone app

The same web app wrapped as a native iPhone app with Capacitor (`ios/`). Build and
publishing steps: [IOS.md](IOS.md).

## Python setup

```bash
python -m venv .venv && . .venv/bin/activate
pip install -e '.[test]'
mkdir -p models && curl -L -o models/pose_landmarker_full.task \
  https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task
# headless Linux also needs: apt-get install -y libegl1 libgles2
```

## Use

```bash
formcheck squat.mp4 --lift squat --weight 225 --reps 5 --history lift_results.csv
```

Outputs go to `squat_formcheck/`:
- `overlay.mp4`: skeleton, bar path, live bar speed, each rep's score, and a cue after each rep
- `report.md`: set score, the main fix, a rep table, a check-by-check grid, the comparison with
  your last session, and how each number was measured
- `result.json`: every metric for each rep (for apps and dashboards)

`--history` compares with the latest earlier session of the same lift (same weight first), then
adds this session's rows to the CSV.

Overrides, if auto-detection gets it wrong:

| Flag | Use when |
|---|---|
| `--no-plate` | empty bar: skip the plate search (faster); the shoulders (squat) or hands stand in for the bar unless `--bar-end` is given. On the website: *Plates on the bar: No* |
| `--bar-end x,y` | empty bar or no plate in view: the end of the bar (sleeve tip nearest the camera) in the first frame, in px; it is followed through the video |
| `--seed x,y` | the wrong circle was picked as the plate: the plate's centre in the first frame, in px (its size is found; `x,y,r` also works). The plate is then followed on its own, not kept near the hands |
| `--plate-cm 35` | rarely needed: every full-size plate (45 lb / 20 kg, iron or bumper) is 45 cm across, and a plate that looks much smaller than the lifter is detected and distances fall back to body size |
| `--height 5'10` or `--height-cm 178` | no plate is visible (pull-ups, dips): sets the scale from your height |
| `--facing left/right`, `--midfoot-px` | the facing direction or mid-foot is wrong |
| `--reps N` | unracking/walkout gets counted as a rep |

## Pipeline

1. **Body tracking**: every frame (downscaled to 960 px), gaps under 0.25 s filled, then smoothed.
   The tracker follows one person, so the lifter is picked out first: everyone is found in 24
   frames spread over the video, and each person is scored by how often they're seen, their
   size, how much they move up and down, and how near the middle they are. If someone else is
   beside the lifter (a person resting in the background, a reflection in a mirror), tracking
   runs only on a strip of the frame around the lifter.
   If the body is found in under half the frames (head behind the plate), squats switch to the
   backup tracker (see Accuracy notes).
   The side with higher landmark visibility is used for angles.
2. **Plate**: deadlifts and rows first look along the bar: from an angled camera it shows as a
   long straight line through the hands (the longest run of collinear edges, within 55° of
   horizontal, at the angle most frames agree on), and the plates sit centred on it. A circle
   search with the centre held on that line ignores the round shapes all over a gym; of the two
   plates the bigger (nearer) one is taken, by majority over the frames. A plate found this way
   is followed on its own, not kept near the hands. If the bar isn't seen as a line (a straight
   side view, where it points at the camera) or for other lifts: Hough circles on sampled frames. Candidates are ranked by (a) how often they show up
   at the same size, (b) how much of the ring has a clear edge (texture only makes partial arcs),
   and (c) whether they move (a stored plate or a wall clock doesn't). The plate size must fit the
   lifter's torso length. It is tracked frame by frame in a search window. When lost, it is
   searched for again near the lifter's hands, so round ceiling lights don't steal it. The radius is
   refined by measuring the outer edge along 64 rays (Hough radii run about 5% small). If the
   plate is lost in more than half the frames, the wrists stand in for the bar. In a squat the
   plate must also move up and down with the shoulders (correlation at least 0.7, 0.5-1.8x their
   travel): with an empty bar the only circles in view are other plates, such as ones stored
   on the rack, and the shoulders stand in for the bar instead. With no plate at all, squats
   follow the shoulders and other lifts the wrists.
   On the website you then check the plate on the first frame: confirm the red circle, or tap
   the right plate (in a busy gym, circle finding alone can pick a round shape in the
   background). A plate you picked is followed on its own, not kept near the hands: from an
   angled camera the near plate can be well away from them, and a deadlift bar rests on the floor
   between reps. In the Python version, `--seed x,y` does the same.
   **Empty bar, or no plate in view:** choose *Plates on the bar: No* to skip the plate search
   (on a test clip, 4 of the 7 minutes), or on that same step, tap the end of the bar (the sleeve tip
   nearest the camera) instead (`--bar-end x,y` in the Python version). It is followed by
   template matching, against the tapped patch and the last good match, in a window around where
   it was heading. Unless the camera looks straight along the bar, its end is nearer the camera
   than the body, so it looks bigger and moves further in the picture (1.75x on a squat filmed
   from behind at an angle): its height is compared with the shoulders' (hands in other lifts)
   and its movement scaled down to match. When it sits well to the side of the body (more than
   0.35 torso lengths), the camera isn't side-on, and forward/back checks aren't scored.
3. **Camera motion**: background corners (with the lifter and the plate masked out) are tracked
   frame to frame. A shift/rotation/zoom fit, with outliers thrown out, maps every frame onto
   frame 0, so a gimbal or handheld phone that follows the lifter doesn't hide the bar's movement
   (the clip that prompted this tilted 230 px with each rep). Frames with too few or poorly
   spread background points are assumed to have no camera motion.
4. **Hidden joints**: when the hips or knees are well inside the near plate's outline (a joint
   on its rim is still seen), or the tracker is unsure
   of them, depth and leg angles for that moment are reported as "not seen" and not scored.
5. **Scale**: plate > lifter height > an assumed 50 cm torso (marked as rough in the report).
6. **Reps**: displacement from the rest position, with peaks found by prominence. Rep edges are
   where motion leaves the rest position and where it gets back to the same level (4% of that
   rep's range); neighbouring reps split at the rest point between them. Pull-ups and muscle-ups
   only count while the hands are on the bar (wrists at the bar's height), so jumping up and
   climbing or dropping down aren't reps. Lockout and full-hang angles use the straightest
   moment within 0.25 s of the rep's start or end. A second pass uses the standing frames to
   place mid-foot.
7. **Metrics for each rep**: range of motion, up/down time, mean/peak upward speed, bar drift,
   bar vs mid-foot, joint angles at start/turn/end, depth margin, how much the torso tips forward
   early in the lift (hips shooting up), chin over bar, swing.
8. **Set metrics**: velocity loss (best of the first two reps vs the last) → effort hint
   (easy / moderate / hard / near failure).
9. **Scoring**: each check earns partial credit: 1 at its target, 0.5 at the borderline line,
   0 once it's as far past borderline as borderline is from the target, linear in between.
   Checks are weighted by importance (squat: depth 3, bar over mid-foot 2, chest and hips
   together 2, bar path 1.5, lockout 1). Forward/back checks (bar over mid-foot, bar drift) aren't
   scored when the camera isn't side-on (from an angle the near plate sits off to the side of the
   body, so they mostly measure the angle), and count ×0.75 when it moved. A rep's score is the weighted average of the checks that
   were measured, and the report says how many that was ("3 of 5 checks measured") and which
   ones weren't seen. Every rep with a measured check gets a score, with a confidence label:
   high when at least 80% of the check weight was measured, medium from 50%, low below that.
   So a hard camera angle still gives a score, flagged as less complete. Thresholds and weights are in `formcheck/lifts.py`
   (and `docs/js/lifts.js`).

## Where the standards come from

Each check is one of three kinds. The report's numbers look exact, but many of the lines
between "on target", "borderline" and "fix" are judgment calls, and this says which.

| Check | Basis | Source |
|---|---|---|
| Squat depth (hip crease below the top of the knee); bench: bar to the chest, elbows locked and hips on the bench; deadlift: knees and hips locked | **Competition rules** | IPF Technical Rules Book (the same standards USAPL uses) |
| Pull-up from a dead hang with the chin over the bar | **Test rules** | Standard pull-up test rules, e.g. military fitness tests |
| Dips: down until the upper arm is at least parallel (shoulder joint level with or below the elbow), elbows locked at the top, no kipping | **Competition rules** | Streetlifting rules (the depth line federations use); exact wording varies by federation |
| Bar speed, slow-down % and the effort hint (under 10% easy, 10-20% moderate, 20-35% hard, over 35% near failure) | **Research**, with our own cut-offs | González-Badillo & Sánchez-Medina 2010 (Int J Sports Med 31:347); Sánchez-Medina & González-Badillo 2011 (Med Sci Sports Exerc 43:1725); Pareja-Blanco et al. 2017 (Scand J Med Sci Sports 27:724) |
| Bench bar path: no "vertical" check, because skilled lifters press in a slight curve toward the shoulders | **Research** | Madsen & McLaughlin 1984 (Med Sci Sports Exerc 16:376) |
| Bar over mid-foot (squat, deadlift), chest and hips rising together, bar close to the legs | **Coaching convention**, from balance mechanics (the bar's load stays over the base of support) | Common strength-coaching practice; not one specific study |
| Exact numbers: ±5 cm touch point, hips up more than 3 cm (5 cm = fix; not measured when the plate hides the hips), all borderline lines, the check weights | **Our estimates** | Chosen to match the coaching cues above; not taken from a study |

Body landmarks come from Google's MediaPipe Pose Landmarker. It has no points along the spine,
so back rounding isn't measured.

## Accuracy notes

- Angles are 2-D from one camera: good to roughly ±5° on a clean side view. The report warns when
  the camera isn't side-on, because horizontal numbers suffer most.
- Spine rounding, grip and stance width, and anything out of the camera plane are not measured:
  the pose model has no points along the spine, so a rounded back can't be seen.
- Dips are scored to the streetlifting standard: depth (shoulder joint at or below the elbow
  joint at the bottom; the rule's "top of the shoulder below the top of the elbow" is close to
  this joint-to-joint line), lockout and no kipping (knee bend during the rep). Shoulder shrug
  (ear-to-shoulder gap) and descent time are still measured and saved in the data, but not
  scored: they aren't competition rules. Forward lean is shown live but not scored.
- Velocity loss as an effort signal assumes the same lift, load and setup.
- **Head hidden behind the plate** (a back squat filmed at shoulder height): MediaPipe finds a
  person from the head and face first, so it finds nobody, even with the hips and knees in view.
  When the body is found in under half the frames, a backup tracker takes over for squats:
  MoveNet Thunder (Google, Apache 2.0, `docs/models/movenet_thunder.onnx`, converted by
  `tools/convert_movenet.py`), run about 5 times a second on a crop placed below the plate. Its
  hip point is less precise (on a test clip, within about 15% of thigh length of where it looked
  by eye at the bottom of the squat), which the report notes.
  On the web it is downloaded (12.6 MB) only when a video needs it. Heels and toes aren't
  tracked by it, so "bar over mid-foot" stays unmeasured.

## Tests

```bash
pytest -q
```

Unit tests cover angles, rep segmentation and scoring. Video tests cover synthetic plate videos
with known range of motion, including a stationary decoy plate, motion blur and noise, and a
simulated camera that tilts and zooms to follow the bar. The
end-to-end test uses a real photo of a person (MediaPipe's sample image) moved up and down with a
plate attached.

## Roadmap

- Web app: upload → overlay + report, plus a progress dashboard from the history CSV
- Front-view mode: knee cave and bar tilt
- On-phone real-time mode with audio cues
- Better 3-D angles from MediaPipe world landmarks when the camera is off-axis
