// MediaPipe Pose Landmarker (33 landmarks) running in the browser.
import { FilesetResolver, PoseLandmarker } from "./vendor/vision_bundle.mjs";

const WASM = new URL("./vendor/wasm", import.meta.url).href;
const MODEL = new URL("../models/pose_landmarker_full.task", import.meta.url).href;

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

// Returns {xy: [33*2] px, vis: [33]} or null.
export function detect(landmarker, source, w, h, tsMs) {
  const res = landmarker.detectForVideo(source, tsMs);
  const lm = res.landmarks && res.landmarks[0];
  if (!lm) return null;
  const xy = new Float64Array(66), vis = new Float64Array(33);
  lm.forEach((p, j) => { xy[2 * j] = p.x * w; xy[2 * j + 1] = p.y * h; vis[j] = p.visibility ?? 1; });
  return { xy, vis };
}
