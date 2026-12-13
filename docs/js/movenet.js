// Backup body tracker for when the plate hides the lifter's head (port of formcheck/movenet.py).
//
// MediaPipe finds a person from the head and face first, so with the head behind the plate
// it finds nobody, even with the hips and knees in plain view. MoveNet Thunder (Google,
// Apache 2.0) finds the body as a whole. It looks at a square crop around the lifter,
// placed from the plate's position, about 10 times a second; the gaps are filled in when
// the landmarks are smoothed. It runs on OpenCV's dnn module, like the desktop version,
// and is only downloaded (12.6 MB) when a video needs it.

const MODEL = new URL("../models/movenet_thunder.onnx", import.meta.url).href;
export const SIZE = 256;
export const RATE_HZ = 10;
const TO_MP = [0, 2, 5, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const MIN_SCORE = 0.1;  // MoveNet's own scores run low: 0.1 is its documented "maybe there"
const FULL_SCORE = 0.2; // a score this high counts as fully visible (visibility 1)
// where the lifter is relative to the plate, in plate radii: crop centre below the plate's
// centre, and the crop's side. Bar on the back: the body hangs below the plate.
const CROP = { squat: [2.0, 6.5] };

export const supports = (lift) => lift in CROP;

let net = null;
export async function loadMoveNet(cv) {
  if (net) return net;
  const res = await fetch(MODEL);
  if (!res.ok) throw new Error(`backup body tracker failed to download (${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  cv.FS_createDataFile("/", "movenet_thunder.onnx", bytes, true, false, false);
  net = cv.readNetFromONNX("movenet_thunder.onnx");
  return net;
}

// One frame: crop around (cx, cy) with plate radius r. Returns {xy: 66, vis: 33} in frame px.
export function runMoveNet(cv, model, imageData, cx, cy, r, lift) {
  const [below, sideR] = CROP[lift];
  const side = sideR * r, x0 = cx - side / 2, y0 = cy + below * r - side / 2, s = SIZE / side;
  const src = cv.matFromImageData(imageData), rgb = new cv.Mat(), crop = new cv.Mat();
  cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
  const M = cv.matFromArray(2, 3, cv.CV_32F, [s, 0, -x0 * s, 0, s, -y0 * s]);
  cv.warpAffine(rgb, crop, M, new cv.Size(SIZE, SIZE), cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(0, 0, 0, 0));
  const blob = cv.blobFromImage(crop, 1, new cv.Size(SIZE, SIZE), new cv.Scalar(0, 0, 0, 0), false, false);
  model.setInput(blob);
  const out = model.forward();
  const k = Float32Array.from(out.data32F);
  [src, rgb, crop, M, blob, out].forEach((m) => m.delete());
  const xy = new Float64Array(66).fill(NaN), vis = new Float64Array(33);
  TO_MP.forEach((j, q) => {
    const ky = k[3 * q], kx = k[3 * q + 1], sc = k[3 * q + 2];
    if (sc >= MIN_SCORE) { xy[2 * j] = x0 + kx * side; xy[2 * j + 1] = y0 + ky * side; vis[j] = Math.min(1, sc / FULL_SCORE); }
  });
  return { xy, vis };
}

// Visibility on the frames between checked ones: interpolated (positions are filled in
// later, when the landmarks are smoothed).
export function fillBetweenChecks(vis, n, step) {
  const idx = []; for (let i = 0; i < n; i += step) idx.push(i);
  if (idx.length < 2) return;
  for (let j = 0; j < 33; j++) {
    for (let a = 0; a < idx.length; a++) {
      const i0 = idx[a], i1 = a + 1 < idx.length ? idx[a + 1] : null;
      const v0 = vis[i0 * 33 + j];
      if (i1 === null) { for (let i = i0 + 1; i < n; i++) vis[i * 33 + j] = v0; break; }
      const v1 = vis[i1 * 33 + j];
      for (let i = i0 + 1; i < i1; i++) vis[i * 33 + j] = v0 + (v1 - v0) * (i - i0) / (i1 - i0);
    }
  }
}
