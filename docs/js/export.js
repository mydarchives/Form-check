// Export the annotated video: plays the clip once and records video + annotations +
// live panel into one file with MediaRecorder (MP4 where the browser supports it,
// e.g. Safari and recent Chrome; WebM otherwise).
import { frameIndex } from "./overlay.js";
import { Story, STORY_W, STORY_H } from "./story.js";

const SUMMARY_S = 4;  // closing card with the set summary and how to fix

export function exportFormat() {
  if (typeof MediaRecorder === "undefined" || !HTMLCanvasElement.prototype.captureStream) return null;
  const types = ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
  const mime = types.find((t) => MediaRecorder.isTypeSupported(t));
  return mime ? { mime, ext: mime.startsWith("video/mp4") ? "mp4" : "webm" } : null;
}

export async function exportVideo(video, result, onProgress = () => {}, layout = "side") {
  const fmt = exportFormat();
  if (!fmt) throw new Error("This browser can't record video (MediaRecorder is not available).");
  const W = STORY_W, H = STORY_H;
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");
  const story = new Story(result, video, layout);
  const drawFrame = () => story.draw(ctx, frameIndex(result, video.currentTime));

  // go to the start and draw the first frame before recording
  video.pause();
  video.playbackRate = 1;
  await new Promise((res) => { video.addEventListener("seeked", res, { once: true }); video.currentTime = 0; });
  drawFrame();

  const stream = canvas.captureStream(result.fps);
  const rec = new MediaRecorder(stream, { mimeType: fmt.mime, videoBitsPerSecond: 8_000_000 });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const stopped = new Promise((res) => { rec.onstop = res; });
  rec.start(250);

  let active = true;
  const loop = () => {
    if (!active) return;
    drawFrame();
    onProgress(0.97 * video.currentTime / video.duration);
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(loop); else requestAnimationFrame(loop);
  };
  const ended = new Promise((res) => video.addEventListener("ended", res, { once: true }));

  // The recorder captures the canvas in real time, so if playback stalls (phone busy,
  // screen locked, app switched) it would record a frozen picture. Pause the recording
  // whenever the video stops advancing and resume once it moves again; restart playback
  // when the page comes back to the front.
  let lastT = -1, lastMove = performance.now();
  const canPause = typeof rec.pause === "function";
  const watchdog = setInterval(() => {
    const now = performance.now();
    if (video.currentTime !== lastT) {
      lastT = video.currentTime; lastMove = now;
      if (canPause && rec.state === "paused") { drawFrame(); rec.resume(); }
    } else if (canPause && rec.state === "recording" && now - lastMove > 150) {
      rec.pause();
    }
  }, 50);
  const onVisible = () => {
    if (document.visibilityState === "visible" && video.paused && !video.ended) video.play().catch(() => {});
  };
  document.addEventListener("visibilitychange", onVisible);

  video.muted = true;
  try {
    await video.play();
    loop();
    await ended;
    clearInterval(watchdog);
    if (canPause && rec.state === "paused") rec.resume();
    drawFrame();
    await new Promise((r) => setTimeout(r, 300));
    // closing card, drawn for a few seconds so the recorder captures it
    const t0 = performance.now();
    await new Promise((res) => {
      const tick = () => {
        const t = (performance.now() - t0) / 1000;
        story.drawSummary(ctx, t / 0.4);
        onProgress(Math.min(0.999, 0.97 + 0.03 * t / SUMMARY_S));
        if (t < SUMMARY_S) requestAnimationFrame(tick); else res();
      };
      tick();
    });
    await new Promise((r) => setTimeout(r, 300)); // let the last frames reach the recorder
  } finally {
    clearInterval(watchdog);
    document.removeEventListener("visibilitychange", onVisible);
    active = false;
  }
  rec.stop();
  await stopped;
  stream.getTracks().forEach((t) => t.stop());
  onProgress(1);
  const blob = new Blob(chunks, { type: fmt.mime.split(";")[0] });
  return { blob, ext: fmt.ext, width: W, height: H };
}
