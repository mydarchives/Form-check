// MediaPipe Pose Landmarker (33 landmarks) running in the browser.
import { FilesetResolver, PoseLandmarker } from "./vendor/vision_bundle.mjs";

const WASM = new URL("./vendor/wasm", import.meta.url).href;
const MODEL = new URL("../models/pose_landmarker_full.task", import.meta.url).href;

// Finding the lifter among other people in view. The tracker follows one person, and can
// lock onto someone in the background. So first everyone is found in frames spread over
// the video, the lifter is picked out, and if anyone else is in view, tracking runs on a
// strip of the frame around the lifter only. (Tracking everyone in every frame tracks
// the lifter worse.) A lifter hanging from a bar (arms over the face) is hard to find,
// hence the lower threshold for this search.
const MAX_PEOPLE = 4, SEARCH_CONF = 0.3;

// a second landmarker that finds everyone in single frames
export async function createSearch() {
  const vision = await FilesetResolver.forVisionTasks(WASM);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: MODEL, delegate },
    runningMode: "IMAGE", numPoses: MAX_PEOPLE,
    minPoseDetectionConfidence: SEARCH_CONF, minPosePresenceConfidence: 0.5,
  });
  try {
    return await PoseLandmarker.createFromOptions(vision, opts("GPU"));
  } catch (e) {
    return PoseLandmarker.createFromOptions(vision, opts("CPU"));
  }
}

// everyone found in one frame: [{xy, vis}, ...]
export function detectEveryone(search, source, w, h) {
  return (search.detect(source).landmarks || []).map((lm) => {
    const xy = new Float64Array(66), vis = new Float64Array(33);
    lm.forEach((p, j) => { xy[2 * j] = p.x * w; xy[2 * j + 1] = p.y * h; vis[j] = p.visibility ?? 1; });
    return { xy, vis };
  });
}

// Torso centre and length (shoulder midpoint to hip midpoint) of one person.
function centerSize(p) {
  const q = p.xy;
  const sx = (q[22] + q[24]) / 2, sy = (q[23] + q[25]) / 2;
  const hx = (q[46] + q[48]) / 2, hy = (q[47] + q[49]) / 2;
  return { c: [(sx + hx) / 2, (sy + hy) / 2], s: Math.hypot(sx - hx, sy - hy) };
}

const pct = (a, q) => { const b = [...a].sort((x, y) => x - y), i = (b.length - 1) * q / 100, lo = Math.floor(i);
  return lo + 1 < b.length ? b[lo] + (b[lo + 1] - b[lo]) * (i - lo) : b[lo]; };

// samples: per sampled frame, the people found. Groups them across the samples by where
// they are; each group is a list of {k, c, s, p}.
function groupPeople(samples) {
  const groups = [];
  samples.forEach((people, k) => {
    const seen = [];
    for (const p of people) {
      const { c, s } = centerSize(p);
      if (!Number.isFinite(s) || s < 1) continue;
      // MediaPipe sometimes returns the same person twice: keep the first
      if (seen.some((q) => Math.hypot(c[0] - q[0], c[1] - q[1]) <= 0.5 * s)) continue;
      seen.push(c);
      let best = null, bd = Infinity;
      for (const g of groups) {
        const e = g[g.length - 1];
        if (e.k === k) continue; // one entry per group per frame
        const gs = Math.max(e.s, s), dx = Math.abs(c[0] - e.c[0]), dy = Math.abs(c[1] - e.c[1]);
        if (dx < 0.75 * gs && dy < 3 * gs && dx + dy < bd) { best = g; bd = dx + dy; }
      }
      if (best) best.push({ k, c, s, p }); else groups.push([{ k, c, s, p }]);
    }
  });
  return groups;
}

// Scores each group of people: seen often, big (near the camera), moving (the lifter goes
// up and down; someone resting doesn't), near the middle of the frame. If anyone else was
// seen beside the lifter (in two or more samples), returns {strip: [x0, x1], the part of the frame that
// holds the lifter and keeps others out as far as it can, people: per sample the lifter
// or null}; else null.
export function lifterStrip(samples, width) {
  const groups = groupPeople(samples);
  if (groups.length < 2) return null;
  const score = (g) => {
    const size = pct(g.map((e) => e.s), 50), ys = g.map((e) => e.c[1]);
    const travel = (pct(ys, 90) - pct(ys, 10)) / size;
    const mid = Math.abs(pct(g.map((e) => e.c[0]), 50) - width / 2) / (width / 2);
    return g.length * size * (1 + travel) * (1 - 0.5 * Math.min(1, mid));
  };
  let lifter = groups[0];
  for (const g of groups) if (score(g) > score(lifter)) lifter = g;
  let lo = Infinity, hi = -Infinity;
  for (const e of lifter) for (let j = 0; j < 33; j++) {
    const x = e.p.xy[2 * j];
    if (Number.isFinite(x)) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
  }
  // others: seen twice or more, beside the space the lifter takes up (a lifter lying on a
  // bench can be found twice, shifted along the body; someone behind the lifter can't be
  // cropped out anyway)
  const others = groups.filter((g) => {
    if (g === lifter || g.length < 2) return false;
    const ox = pct(g.map((e) => e.c[0]), 50);
    return ox < lo || ox > hi;
  });
  if (!others.length) return null;
  const cx = pct(lifter.map((e) => e.c[0]), 50);
  const pad = Math.max(0.5 * (hi - lo), pct(lifter.map((e) => e.s), 50));
  let x0 = Math.max(0, lo - pad), x1 = Math.min(width, hi + pad);
  // stop halfway to anyone else beside the lifter (never cutting into the lifter)
  for (const g of others) {
    const ox = pct(g.map((e) => e.c[0]), 50);
    if (ox < cx) x0 = Math.max(x0, Math.min(lo, (ox + lo) / 2));
    else x1 = Math.min(x1, Math.max(hi, (ox + hi) / 2));
  }
  if (x1 - x0 > 0.9 * width) return null;
  const people = samples.map(() => null);
  for (const e of lifter) people[e.k] = e.p;
  return { strip: [Math.floor(x0), Math.ceil(x1)], people };
}

export async function createPose() {
  const vision = await FilesetResolver.forVisionTasks(WASM);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: MODEL, delegate },
    runningMode: "VIDEO", numPoses: 1,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  try {
    return await PoseLandmarker.createFromOptions(vision, opts("GPU"));
  } catch (e) {
    console.warn("GPU delegate unavailable, using CPU", e);
    return PoseLandmarker.createFromOptions(vision, opts("CPU"));
  }
}

// Returns {xy: [33*2] px, vis: [33]} or null. strip: [x0, x1], look only in that part
// of the frame (see lifterStrip).
let stripCanvas = null;
export function detect(landmarker, source, w, h, tsMs, strip = null) {
  let x0 = 0, cw = w;
  if (strip) {
    [x0, cw] = [strip[0], strip[1] - strip[0]];
    if (!stripCanvas || stripCanvas.width !== cw || stripCanvas.height !== h) {
      stripCanvas = document.createElement("canvas");
      stripCanvas.width = cw; stripCanvas.height = h;
    }
    stripCanvas.getContext("2d").drawImage(source, x0, 0, cw, h, 0, 0, cw, h);
    source = stripCanvas;
  }
  const res = landmarker.detectForVideo(source, tsMs);
  const lm = res.landmarks && res.landmarks[0];
  if (!lm) return null;
  const xy = new Float64Array(66), vis = new Float64Array(33);
  lm.forEach((p, j) => { xy[2 * j] = x0 + p.x * cw; xy[2 * j + 1] = p.y * h; vis[j] = p.visibility ?? 1; });
  return { xy, vis };
}
