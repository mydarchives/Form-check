// End-to-end analysis in the browser (port of formcheck/pipeline.py).
import { getLift } from "./lifts.js";
import { buildScene, buildSeries, detectionRate, point, repMetrics, setMetrics, SIDE, visibleSide } from "./metrics.js";
import { createPose, createSearch, detect, detectEveryone, lifterStrip } from "./pose.js";
import { HANGING, onBarMask, segment } from "./reps.js";
import { fixList, mainFix, scoreRep, confidence } from "./scoring.js";
import { fillGaps, isFin, medianFilterFinite, nanMedian, smooth } from "./signals.js";
import { BAR_LINE_LIFTS, BarEndTracker, blurred, CameraTracker, findSeed, findSeedOnBar, gradMag, makeGray, PlateTracker, relocate, tapSeed } from "./tracker.js";
import { FrameGrabber } from "./video.js";
import { supports as mnSupports, loadMoveNet, runMoveNet, fillBetweenChecks, RATE_HZ } from "./movenet.js";

const MIN_ROM_M = 0.08;
const MAX_BAR_SPEED = 2.5; // m/s; faster than any barbell rep
let landmarker = null, search = null;

export async function getCv() {
  let cv = window.cv;
  if (!cv) throw new Error("OpenCV.js failed to load");
  if (cv instanceof Promise) cv = await cv;
  if (!cv.Mat) await new Promise((r) => { cv.onRuntimeInitialized = r; });
  window.cv = cv;
  return cv;
}

function smoothPose(pose, fps) {
  const { n } = pose, xy = new Float64Array(pose.xy.length), gap = Math.floor(0.25 * fps);
  for (let j = 0; j < 33; j++) for (let c = 0; c < 2; c++) {
    const col = new Float64Array(n);
    for (let i = 0; i < n; i++) col[i] = pose.xy[(i * 33 + j) * 2 + c];
    const s = smooth(fillGaps(col, gap), fps, 0.2);
    for (let i = 0; i < n; i++) xy[(i * 33 + j) * 2 + c] = s[i];
  }
  return { n, xy, vis: pose.vis };
}

function makeBar(xs, ys, rs, fps, source) {
  const gap = Math.floor(0.3 * fps);
  const x = smooth(fillGaps(xs, gap), fps), y = smooth(fillGaps(ys, gap), fps);
  const found = Array.from(xs, isFin);
  return { x, y, r: rs, found, source, raw: { xs, ys, rs },
           radius_px: nanMedian(rs), hit_rate: found.filter(Boolean).length / found.length };
}

const pct = (a, q) => { const b = [...a].sort((x, y) => x - y), i = (b.length - 1) * q / 100, lo = Math.floor(i);
  return lo + 1 < b.length ? b[lo] + (b[lo + 1] - b[lo]) * (i - lo) : b[lo]; };

// Whether a tracked circle moves up and down with the body point that carries the bar the
// whole time (the shoulders in a squat; the hands let go between reps in other lifts, so
// they can't be used). A circle that doesn't (plates stored on the rack while squatting an
// empty bar) is not on the bar. On test clips: plate on the bar 0.88 correlation, 1.33x the
// shoulders' travel; stored plates 0.22-0.63, up to 2.1x. True when it can't be told (the
// body hardly moves, or too few frames).
export function movesWithBody(plateY, bodyY, torso) {
  const a = [], b = [];
  for (let i = 0; i < plateY.length; i++) if (isFin(plateY[i]) && isFin(bodyY[i])) { a.push(plateY[i]); b.push(bodyY[i]); }
  if (a.length < 10 || !isFin(torso)) return true;
  const bodyRange = pct(b, 95) - pct(b, 5);
  if (bodyRange < 0.15 * torso) return true;
  const plateRange = pct(a, 95) - pct(a, 5);
  const ma = a.reduce((s, v) => s + v, 0) / a.length, mb = b.reduce((s, v) => s + v, 0) / b.length;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < a.length; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
  if (saa === 0) return false;
  const corr = sab / Math.sqrt(saa * sbb);
  return corr >= 0.7 && plateRange / bodyRange >= 0.5 && plateRange / bodyRange <= 1.8;
}

// Whether the plate found can be used without asking the user: only a plate found along the
// bar (findSeedOnBar) is a candidate, and followed through the quick-look frames it must be
// found in most of them, sit level with where the bar is held and move up and down with it.
// Circles found by searching the whole frame can't be trusted this way: on test clips a
// circle on the lifter's back (empty bar) passed all these tests, and on a loaded squat the
// search picked a ceiling light. A wrong "sure" costs a wrong analysis, a wrong "unsure"
// only a question, so the tests are strict.
function plateSure(cv, samples, poses, seed, lift) {
  const r = seed[2], J = lift.name === "squat" ? [11, 12] : [15, 16];
  const py = [], cy = [], dx = [], dy = [], torsos = [];
  let tried = 0;
  for (let k = 0; k < samples.length; k++) {
    const p = poses[k], s = samples[k];
    if (!p || !s) continue;
    const at = (j) => [p.xy[2 * j], p.xy[2 * j + 1]];
    const pts = J.map(at).filter((q) => q.every(isFin));
    if (!pts.length) continue;
    tried++;
    for (const [a, b] of [[11, 23], [12, 24]]) {
      const d = Math.hypot(at(a)[0] - at(b)[0], at(a)[1] - at(b)[1]);
      if (isFin(d)) torsos.push(d);
    }
    const c = relocate(cv, s.gray, s.mag, r, pts);
    if (!c) continue;
    const q = pts.reduce((u, v) => (Math.hypot(v[0] - c[0], v[1] - c[1]) < Math.hypot(u[0] - c[0], u[1] - c[1]) ? v : u));
    py.push(c[1]); cy.push(q[1]); dx.push(Math.abs(c[0] - q[0])); dy.push(Math.abs(c[1] - q[1]));
  }
  const T = torsos.length ? pct(torsos, 50) : NaN;
  const why = (ok, reason) => ({ ok, reason, found: py.length, tried });
  if (tried < 8 || !isFin(T)) return why(false, "too few frames with the body");
  if (py.length < 0.7 * tried) return why(false, "not found in most frames");
  if (pct(dy, 50) > 0.35 * T || pct(dx, 50) > 1.2 * T) return why(false, "not where the bar is held");
  const bodyRange = pct(cy, 95) - pct(cy, 5), plateRange = pct(py, 95) - pct(py, 5);
  if (bodyRange < 0.15 * T) return why(false, "the body hardly moves");
  const ma = py.reduce((u, v) => u + v, 0) / py.length, mb = cy.reduce((u, v) => u + v, 0) / cy.length;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < py.length; i++) { sab += (py[i] - ma) * (cy[i] - mb); saa += (py[i] - ma) ** 2; sbb += (cy[i] - mb) ** 2; }
  const corr = saa > 0 ? sab / Math.sqrt(saa * sbb) : 0, ratio = plateRange / bodyRange;
  if (corr < 0.8 || ratio < 0.5 || ratio > 2.2) return why(false, `doesn't move with the body (corr ${corr.toFixed(2)}, ${ratio.toFixed(2)}x)`);
  return why(true, `corr ${corr.toFixed(2)}, ${ratio.toFixed(2)}x`);
}

// What carries the bar when no plate is seen: the shoulders in a squat (the bar sits on the
// upper back), else the hands.
const carrierName = (lift) => (lift.name === "squat" ? "shoulders" : "wrists");
const carrierPoint = (lift, pose, side) => point(pose, SIDE[side][lift.name === "squat" ? "shoulder" : "wrist"]);

// (port of end_vs_body in formcheck/bar.py) Compare the bar end with the body point that
// carries the bar. Unless the camera looks straight along the bar (a true side view), the
// bar's end is nearer the camera than the body, so it looks bigger and moves further in the
// picture: mag is how much further (slope of its height against the carrier's; null when
// it can't be told). offset is how far it sits to the side of the carrier, in torso
// lengths: about 0 in a side view, large when the camera looks along the body.
export function endVsBody(ex, ey, cx, cy, torso) {
  const out = { mag: null, offset: null }, E = [], C = [];
  for (let i = 0; i < ex.length; i++) if ([ex[i], ey[i], cx[i], cy[i]].every(isFin)) { E.push([ex[i], ey[i]]); C.push([cx[i], cy[i]]); }
  if (E.length < 10 || !isFin(torso) || torso <= 0) return out;
  out.offset = nanMedian(E.map((e, k) => Math.abs(e[0] - C[k][0]))) / torso;
  const a = E.map((e) => e[1]), b = C.map((c) => c[1]);
  const ma = a.reduce((t, v) => t + v, 0) / a.length, mb = b.reduce((t, v) => t + v, 0) / b.length;
  let sab = 0, saa = 0, sbb = 0;
  for (let k = 0; k < a.length; k++) { sab += (a[k] - ma) * (b[k] - mb); saa += (a[k] - ma) ** 2; sbb += (b[k] - mb) ** 2; }
  if (pct(b, 95) - pct(b, 5) < 0.15 * torso || saa === 0) return out;
  if (sab / Math.sqrt(saa * sbb) < 0.8) return out;
  const slope = sab / sbb;
  if (slope >= 0.6 && slope <= 3.0) out.mag = slope;
  return out;
}
const END_SIDE_MAX = 0.35; // bar end further to the side of the body than this (torso lengths): not a side view

function torsoLen(pose, side) {
  const a = point(pose, SIDE[side].shoulder), b = point(pose, SIDE[side].hip);
  return nanMedian(Float64Array.from(a.x, (_, i) => Math.hypot(a.x[i] - b.x[i], a.y[i] - b.y[i])));
}

export async function analyze(video, opts, progress = () => {}) {
  const lift = getLift(opts.lift);
  const fps = opts.fps || 30;
  const cv = await getCv();
  progress("Loading body tracking model…", 0);
  if (!landmarker) landmarker = await createPose();
  if (!search) search = await createSearch();
  const grab = new FrameGrabber(video, opts.maxSide || 960);
  const { w, h } = grab;
  const n = Math.max(1, Math.floor(video.duration * fps));
  const warnings = [];
  let ts = (performance.now() | 0) * 10; // VIDEO mode needs increasing timestamps across runs

  // 1. quick look at 24 frames: where is the lifter, which circle is the plate
  // how to follow the bar: a plate (searched for and checked with the user; default), or
  // the end of the bar (tapped by the user)
  const track = opts.seed ? "plate" : opts.barEnd ? "end" : (opts.track || "plate");
  const findMsg = lift.signal === "bar" && track === "plate" ? "Finding the lifter and the plate…" : "Finding the lifter…";
  progress(findMsg, 0);
  const samples = [], sPeople = [];
  let sPose = [];
  let firstImg = null;
  const nS = Math.min(24, n);
  for (let k = 0; k < nS; k++) {
    const i = Math.floor((k * (n - 1)) / Math.max(1, nS - 1));
    const img = await grab.grab(i, fps);
    if (k === 0) firstImg = img;
    const p = detect(landmarker, grab.canvas, w, h, (ts += 1000));
    sPose.push(p);
    sPeople.push(detectEveryone(search, grab.canvas, w, h));
    if (lift.signal === "bar") {
      const g = makeGray(cv, img), b = blurred(cv, g);
      const sm = { gray: b, mag: gradMag(cv, b) };
      // for finding the plate along the bar: the unblurred frame (hands added below)
      if (BAR_LINE_LIFTS.has(lift.name)) sm.raw = g; else g.delete();
      samples.push(sm);
    }
    progress(`${findMsg} (frame ${k + 1} of ${nS})`, 0.03 * (k + 1) / nS);
  }
  // others in view: from here on, look at the lifter only
  const ls = lifterStrip(sPeople, w);
  if (ls) sPose = ls.people;
  const samplePose = sPose.slice(); // per quick-look frame (null where no body)
  samples.forEach((sm, k) => {
    const p = sPose[k];
    if (sm.raw && p) sm.hands = [[p.xy[30], p.xy[31]], [p.xy[32], p.xy[33]]];
    else if (sm.raw) { sm.raw.delete(); delete sm.raw; }
  });
  sPose = sPose.filter(Boolean);
  let seed = null, trusted = !!opts.seed || !!opts.barEnd; // a plate given by the user is trusted
  let endTap = opts.barEnd || null; // the end of the bar, tapped by the user (no plate on the bar)
  let onBar = false; // plate found along the bar
  let plateCheck = null; // whether the plate found was sure enough not to ask (plateSure)
  const bodyOk = sPose.length >= 0.5 * nS; // else hands are unreliable for finding the plate
  const usePlate = track === "plate";
  const endMode = track === "end";
  if (lift.signal === "bar") {
    let hint = null, rRange = null;
    // body found in under half the frames (e.g. the plate hides the head): its hands and
    // size guesses are unreliable, so let the plate stand on its own
    if (bodyOk) {
      const sp = { n: sPose.length, xy: new Float64Array(sPose.length * 66), vis: new Float64Array(sPose.length * 33) };
      sPose.forEach((p, k) => { sp.xy.set(p.xy, k * 66); sp.vis.set(p.vis, k * 33); });
      // both wrists: from an angled camera the near plate can be by either hand
      hint = [15, 16].map((j) => { const wr = point(sp, j); return [nanMedian(wr.x), nanMedian(wr.y)]; });
      const t = torsoLen(sp, visibleSide(sp));
      // a 45 cm plate's radius is roughly 0.3-0.65x the shoulder-hip length. The desktop
      // version allows up to 0.75x; the browser's lighter pose model, run on fewer and
      // smaller frames, reads the torso shorter (on an angled bench clip, 91 vs 106 px),
      // so allow more here
      if (isFin(t)) rRange = [0.25 * t, 1.05 * t];
      // a bar held below the hands: look for the plate along the bar first
      if (!opts.seed && usePlate && isFin(t) && BAR_LINE_LIFTS.has(lift.name)) {
        const fr = samples.filter((s) => s.raw && s.hands.flat().every(isFin)).map((s) => ({ gray: s.raw, hands: s.hands }));
        seed = await findSeedOnBar(cv, fr, t, (f) => progress(`Finding the bar… ${Math.round(100 * f)}%`, 0.03 + 0.02 * f));
        onBar = !!seed;
      }
    }
    samples.forEach((s) => { if (s.raw) s.raw.delete(); });
    // no plate on the bar (the user said so): don't search for one
    seed = opts.seed || seed || (!usePlate ? null : await findSeed(cv, samples, hint, rRange, Math.min(w, h),
      (f) => progress(`Searching for the plate… ${Math.round(100 * f)}%${hint ? "" : " (no hands visible, so this takes longer)"}`, 0.03 + 0.02 * f)));
    // let the user check the plate on the first frame (where tracking starts), and point
    // at the right one if it's wrong: in a busy gym, circle finding alone can pick the
    // wrong circle
    // a plate found with certainty isn't shown for checking: the user is only asked when
    // unsure
    const sure = usePlate && onBar && seed && !opts.seed && bodyOk ? plateSure(cv, samples, samplePose, seed, lift) : null;
    if (sure) { plateCheck = sure; console.log(`plate check: ${sure.ok ? "sure" : "unsure"} (${sure.reason}; found in ${sure.found}/${sure.tried})`); }
    if (endTap) seed = null;
    else if ((usePlate || endMode) && opts.confirmPlate && samples.length && !opts.seed && !(sure && sure.ok)) {
      const s0 = samples[0];
      const shown = seed ? relocate(cv, s0.gray, s0.mag, seed[2], [seed[0], seed[1]]) || seed : null;
      progress(endMode ? "Where's the end of the bar?" : "Is this the plate?", null);
      const ans = await opts.confirmPlate({ image: firstImg, circle: shown, endOnly: endMode,
        pick: (x, y) => tapSeed(cv, s0.gray, s0.mag, x, y) });
      if (ans && ans.barEnd) { seed = null; endTap = ans.barEnd; trusted = true; }
      else if (ans && ans.picked && ans.circle) { seed = ans.circle; trusted = true; }
      else if (ans && ans.skip) seed = null;
    }
    samples.forEach((s) => s.gray.delete());
  }

  // 2. every frame: body, plate, camera
  const raw = { n, xy: new Float64Array(n * 66).fill(NaN), vis: new Float64Array(n * 33) };
  const plate = seed ? new PlateTracker(cv, seed, fps, n) : null;
  const endT = endTap ? new BarEndTracker(cv, endTap[0], endTap[1], w, h, n) : null;
  const cam = opts.stabilize === false ? null : new CameraTracker(cv, n, Math.min(1, 640 / Math.max(w, h)));
  const wristHist = [];
  // the plate hides the head (MediaPipe finds people from the head): find the body with the
  // backup tracker, in crops placed from the plate
  let mn = null, fb = null;
  const mnStep = Math.max(1, Math.round(fps / RATE_HZ));
  if (plate && !bodyOk && mnSupports(lift.name)) {
    progress("Head hidden behind the plate: loading the backup body tracker…", null);
    try {
      mn = await loadMoveNet(cv);
      fb = { n, xy: new Float64Array(n * 66).fill(NaN), vis: new Float64Array(n * 33) };
    } catch (e) { console.warn(e); warnings.push("the backup body tracker couldn't load: no joint angles"); }
  }
  const t0 = performance.now();
  // every frame in order: read them by playing the video (much faster than seeking to each)
  const streaming = await grab.startStream(fps, n);
  try {
  for (let i = 0; i < n; i++) {
    const img = await grab.grab(i, fps);
    const p = detect(landmarker, grab.canvas, w, h, (ts += Math.round(1000 / fps)), ls && ls.strip);
    let box = null, hint = null;
    if (p) {
      raw.xy.set(p.xy, i * 66); raw.vis.set(p.vis, i * 33);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let j = 0; j < 33; j++) { const x = p.xy[2 * j], y = p.xy[2 * j + 1];
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      const bw = x1 - x0, bh = y1 - y0;
      box = [x0 - 0.25 * bw, y0 - 0.25 * bh, x1 + 0.25 * bw, y1 + 0.25 * bh];
      // both wrists (the near plate can be by either hand from an angled camera); they are
      // noisy (hands behind the head), so use the median of the last second of each
      wristHist.push([15, 16].map((j) => [p.xy[2 * j], p.xy[2 * j + 1]]));
      if (wristHist.length > fps) wristHist.shift();
      // a plate the user picked is followed on its own: from an angled camera the near
      // plate can be far from the hands, and the bar rests on the floor between reps
      if (bodyOk && !trusted && !onBar) hint = [0, 1].map((k) => [nanMedian(wristHist.map((q) => q[k][0])), nanMedian(wristHist.map((q) => q[k][1]))]);
    }
    const g = makeGray(cv, img);
    let b = null;
    if (plate) {
      b = blurred(cv, g);
      plate.step(i, b, g, () => gradMag(cv, b), hint);
    }
    if (mn && i % mnStep === 0 && isFin(plate.xs[i])) {
      const q = runMoveNet(cv, mn, img, plate.xs[i], plate.ys[i], seed[2], lift.name);
      fb.xy.set(q.xy, i * 66); fb.vis.set(q.vis, i * 33);
    }
    if (endT) endT.step(i, g);
    if (cam) {
      // leave the plate (or the bar's end) out of the camera-motion estimate too
      const pl = plate && isFin(plate.xs[i]) ? [plate.xs[i], plate.ys[i], plate.rs[i]]
        : endT && isFin(endT.xs[i]) ? [endT.xs[i], endT.ys[i], endT.h] : null;
      cam.step(i, g, box, pl);
    }
    g.delete(); if (b) b.delete();
    const el = (performance.now() - t0) / 1000, left = (el / (i + 1)) * (n - i - 1);
    progress(`Analyzing frame ${i + 1} of ${n}${mn ? " with the backup body tracker" : ""} · about ${left > 90 ? `${Math.ceil(left / 60)} min` : `${Math.ceil(left)} s`} left`, 0.05 + 0.9 * (i + 1) / n);
  }
  } finally { grab.stopStream(); }
  if (grab.st === null && streaming) console.log(`read ${n} frames by playing`);
  if (cam) cam.finish();
  if (endT) endT.finish();

  // 3. tracks
  progress("Measuring reps…", 0.96);
  let pose = null, poseDraw = null, poseSource = "mediapipe";
  let rate = detectionRate(raw);
  const bodyOkAll = rate >= 0.5; // MediaPipe found the body in most frames
  if (fb && rate < 0.5) {
    fillBetweenChecks(fb.vis, n, mnStep);
    let checked = 0, legs = 0;
    for (let i = 0; i < n; i += mnStep) {
      checked++;
      if ([[23, 25], [24, 26]].some(([hp, kn]) => isFin(fb.xy[i * 66 + 2 * hp]) && isFin(fb.xy[i * 66 + 2 * kn]))) legs++;
    }
    if (checked && legs / checked >= 0.5) {
      raw.xy = fb.xy; raw.vis = fb.vis; poseSource = "movenet";
      warnings.push("the plate hides the head, so the body was found with a backup tracker: hip and knee positions are less precise");
    }
  }
  if (poseSource === "movenet") { pose = poseDraw = smoothPose(raw, fps); rate = detectionRate(pose); }
  else if (rate > 0.2) pose = poseDraw = smoothPose(raw, fps);
  else warnings.push("person not detected in most frames: no joint angles");
  const side = pose ? visibleSide(pose) : null;
  let bar = null;
  if (lift.signal === "bar") {
    const wrist = pose ? point(pose, SIDE[side].wrist) : null;
    if (endT) {
      bar = makeBar(endT.xs, endT.ys, new Float64Array(n).fill(NaN), fps, "bar end");
      bar.markR = endT.h;
      if (bar.hit_rate < 0.5 && wrist) {
        warnings.push(`the end of the bar was only followed in ${Math.round(100 * bar.hit_rate)}% of frames: using the ${carrierName(lift)} as the bar instead (no plate scale)`);
        const carrier = carrierPoint(lift, pose, side);
        bar = makeBar(carrier.x, carrier.y, new Float64Array(n).fill(NaN), fps, carrierName(lift));
      }
    } else if (plate) {
      const r = plate.result();
      bar = makeBar(r.xs, r.ys, r.rs, fps, "plate");
      // in a squat the bar moves with the shoulders: a circle that doesn't is something
      // else, e.g. plates stored on the rack while squatting an empty bar
      const carrier = lift.name === "squat" && bodyOkAll && pose ? carrierPoint(lift, pose, side) : null;
      if (!trusted && carrier && bar.hit_rate >= 0.5 && !movesWithBody(r.ys, carrier.y, torsoLen(pose, side))) {
        warnings.push(`no plate found on the bar (the circle found didn't move with you): using the ${carrierName(lift)} as the bar (no plate scale)`);
        bar = makeBar(carrier.x, carrier.y, new Float64Array(n).fill(NaN), fps, carrierName(lift));
      } else if (bar.hit_rate < 0.5 && wrist) {
        warnings.push(`plate only tracked in ${Math.round(100 * bar.hit_rate)}% of frames: using the wrists as the bar instead`);
        bar = makeBar(wrist.x, wrist.y, new Float64Array(n).fill(NaN), fps, "wrist");
      }
    } else if (wrist) {
      const carrier = carrierPoint(lift, pose, side);
      warnings.push(`no plate found: using the ${carrierName(lift)} as the bar (no plate scale)`);
      bar = makeBar(carrier.x, carrier.y, new Float64Array(n).fill(NaN), fps, carrierName(lift));
    } else throw new Error("Couldn't find a plate or a person to track.");
    if (bar.source === "plate" && opts.plateCm && opts.plateCm !== 45) {
      const k = 45 / opts.plateCm;
      bar = makeBar(bar.raw.xs, bar.raw.ys, Float64Array.from(bar.raw.rs, (v) => v * k), fps, "plate");
    }
  }

  // 3b. camera motion
  let camUsed = null;
  if (cam) {
    const mag = cam.magnitude(w, h);
    const moved = mag.max_shift_px > 0.01 * Math.max(w, h) || mag.zoom_range > 1.02;
    if (moved) {
      camUsed = cam;
      warnings.push(`camera moved (up to ${Math.round(mag.max_shift_px)}px, zoom x${mag.zoom_range.toFixed(2)}); positions were measured against the background to cancel it`);
      if (bar) {
        const { xs, ys, rs } = bar.raw, X = new Float64Array(n), Y = new Float64Array(n), R = new Float64Array(n);
        for (let i = 0; i < n; i++) { [X[i], Y[i]] = cam.apply(i, xs[i], ys[i]); R[i] = rs[i] * cam.scaleAt(i); }
        bar = makeBar(X, Y, R, fps, bar.source);
      }
      if (pose) {
        const st = { n, xy: new Float64Array(raw.xy.length), vis: raw.vis };
        for (let i = 0; i < n; i++) for (let j = 0; j < 33; j++) {
          const k = (i * 33 + j) * 2, q = cam.apply(i, raw.xy[k], raw.xy[k + 1]);
          st.xy[k] = q[0]; st.xy[k + 1] = q[1];
        }
        pose = smoothPose(st, fps);
      }
    }
  }

  // 3c. the end of the bar is nearer the camera than the body unless the camera looks
  // straight along the bar: scale its movement to the body's, and from an angle where it
  // sits well to the side of the body, forward/back can't be measured
  let endAngled = null, barDraw = null; // barDraw: where to draw the trail when the measured track is rescaled
  if (bar && bar.source === "bar end" && pose && detectionRate(pose) >= 0.5) {
    const sd = visibleSide(pose), c = carrierPoint(lift, pose, sd);
    const fit = endVsBody(bar.raw.xs, bar.raw.ys, c.x, c.y, torsoLen(pose, sd));
    if (fit.mag != null && fit.mag > 1.1) {
      const { xs, ys, rs } = bar.raw;
      let k0 = 0; while (k0 < n && !(isFin(xs[k0]) && isFin(ys[k0]))) k0++;
      if (k0 < n) {
        const ax = xs[k0], ay = ys[k0];
        barDraw = bar;
        bar = makeBar(Float64Array.from(xs, (v) => ax + (v - ax) / fit.mag), Float64Array.from(ys, (v) => ay + (v - ay) / fit.mag), rs, fps, "bar end");
        warnings.push(`the end of the bar is nearer the camera than you, so it moves ${fit.mag.toFixed(1)}x as far in the picture: its movement was scaled to match your ${carrierName(lift)}`);
      }
    }
    if (fit.offset != null && fit.offset > END_SIDE_MAX) endAngled = fit.offset;
  }

  // 4. scene -> series -> reps (twice; the second pass knows when the lifter stands)
  const heightM = opts.heightCm ? opts.heightCm / 100 : null;
  let scene = buildScene(pose, bar, fps, null, heightM, opts.facing, opts.midfootPx);
  let ser, reps, repWarn, offBarS = 0;
  for (const pass of [1, 2]) {
    ser = buildSeries(lift, bar, pose, scene, fps);
    const minRom = scene.m_per_px ? MIN_ROM_M / scene.m_per_px : 0.05 * h;
    let ySeg = ser.y;
    offBarS = 0;
    const p = ser.points;
    if (HANGING.has(lift.name) && p.wrist) {
      const on = onBarMask(p.wrist.y, p.shoulder.y, p.hip.y, fps);
      if (on && on.some(Boolean)) {
        ySeg = Array.from(ser.y, (v, i) => (on[i] ? v : NaN));
        offBarS = on.filter((v) => !v).length / fps;
      }
    }
    ({ reps, warnings: repWarn } = segment(ySeg, fps, lift.rest, minRom, opts.reps || null));
    if (pass === 1 && reps.length) {
      const standing = new Array(ser.y.length).fill(false);
      for (let i = 0; i < reps[0].start; i++) standing[i] = true;
      for (let k = 0; k < reps.length - 1; k++) for (let i = reps[k].end; i < reps[k + 1].start; i++) standing[i] = true;
      if (standing.filter(Boolean).length < 3) for (let i = 0; i < Math.max(3, reps[0].start); i++) standing[i] = true;
      scene = buildScene(pose, bar, fps, standing, heightM, opts.facing, opts.midfootPx);
    }
  }
  if (endAngled != null && scene.camera_ok === "good") {
    scene.camera_ok = "not side-on";
    scene.notes.push(`the end of the bar sits well to the side of you in the picture (${endAngled.toFixed(2)} torso): ` +
      "the camera isn't side-on, so forward/back numbers (bar vs mid-foot, drift) aren't scored. Film from straight side-on, level with the bar");
  }
  warnings.push(...repWarn, ...scene.notes);
  if (offBarS >= 0.5) warnings.push(`ignored ${offBarS.toFixed(1)} s with the hands off the bar (getting on or off)`);

  let rows = reps.map((r) => repMetrics(r, lift, ser, scene, fps));
  // a barbell can't do a rep in under half a second or move over 2.5 m/s: that is the
  // tracker jumping between circles, not a rep
  if (lift.signal === "bar" && bar && (bar.source === "plate" || bar.source === "bar end")) {
    const ok = reps.map((r) => {
      let mx = 0;
      for (let i = r.start; i <= r.end; i++) if (isFin(ser.vy[i])) mx = Math.max(mx, Math.abs(ser.vy[i]));
      return !((r.end - r.start) / fps < 0.5 || (scene.m_per_px && mx > MAX_BAR_SPEED));
    });
    const bad = ok.filter((v) => !v).length;
    if (bad) {
      warnings.push(`ignored ${bad} movement${bad > 1 ? "s" : ""} too fast to be a rep (the plate tracker jumped)`);
      rows = rows.filter((_, k) => ok[k]); reps = reps.filter((_, k) => ok[k]);
    }
  }
  const set = setMetrics(rows, scene.m_per_px);
  // horizontal checks are less trustworthy from a moving camera, and from an angled one
  // they mostly measure the angle (the near plate sits off to the side of the body):
  // not measured
  const hFactor = ["borderline", "not side-on"].includes(scene.camera_ok) ? 0 : camUsed ? 0.75 : 1;
  rows.forEach((r) => Object.assign(r, scoreRep(lift, r, hFactor)));
  const unscored = rows.filter((r) => r.score === null).length;
  if (unscored) warnings.push(`${unscored} rep${unscored > 1 ? "s" : ""} not scored: no check could be measured`);
  const hid = rows.map((r, k) => (r.legs_hidden_at_turn ? k + 1 : null)).filter(Boolean);
  if (hid.length) warnings.push(`hips/knees hidden (behind the plate or out of view) at the ${lift.rest === "top" ? "bottom" : "top"} of rep${hid.length > 1 ? "s" : ""} ${hid.join(", ")}: depth and leg angles there are not measured. Film from slightly further back or lower, or from the side where the plate doesn't cover the legs.`);
  const scores = rows.map((r) => r.score).filter((s) => s !== null);
  set.mean_score = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
  if (rows.length) {
    set.measured = Math.round(10 * rows.reduce((a, r) => a + r.measured, 0) / rows.length) / 10;
    set.n_checks = rows[0].n_checks;
    set.horizontal_weight = hFactor;
    set.coverage = rows.reduce((a, r) => a + r.coverage, 0) / rows.length;
    set.confidence = scores.length ? confidence(set.coverage) : null;
    const order = lift.checks.map((c) => c.label);
    set.missing = [...new Set(rows.flatMap((r) => r.missing))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  }
  progress("Done", 1);

  return {
    video: opts.fileName || "video", lift: lift.name, liftLabel: lift.label,
    weight: opts.weight || null, unit: opts.unit || "lb", fps, frames: n, w, h,
    tracking: { pose_detection_rate: rate, pose_source: pose ? poseSource : null, bar_source: bar ? bar.source : lift.signal,
                bar_hit_rate: bar ? bar.hit_rate : null, plate_radius_px: bar ? bar.radius_px : null,
                camera_compensated: !!camUsed, plate_check: plateCheck && (plateCheck.ok ? "sure" : "asked"), plate_picked: trusted && !!bar && (bar.source === "plate" || bar.source === "bar end") },
    scene: { side: scene.side, facing: scene.facing > 0 ? "right" : "left", midfoot_x_px: scene.midfoot_x,
             m_per_px: scene.m_per_px, scale_source: scene.scale_source, camera_ratio: scene.camera_ratio,
             camera: scene.camera_ok },
    set, main_fix: mainFix(rows), fixes: fixList(rows, lift.name), reps: rows, warnings,
    speed_unit: scene.m_per_px ? "m/s" : "px/s",
    // per-frame data for the overlay (not saved to history)
    _overlay: { poseDraw, x: ser.x, y: ser.y, dx: barDraw ? barDraw.x : ser.x, dy: barDraw ? barDraw.y : ser.y, vy: ser.vy, toRef: camUsed ? camUsed.toRef : null, midfoot: scene.midfoot_x,
                angles: ser.angles, legsHidden: ser.legsHidden, rest: lift.rest, mPerPx: scene.m_per_px },
  };
}
