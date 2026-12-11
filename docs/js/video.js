// Frame-accurate frame grabbing from a <video> element by seeking.

export class FrameGrabber {
  constructor(video, maxSide = 960) {
    this.video = video;
    const vw = video.videoWidth, vh = video.videoHeight;
    const s = Math.min(1, maxSide / Math.max(vw, vh));
    this.w = Math.round(vw * s); this.h = Math.round(vh * s);
    this.canvas = document.createElement("canvas");
    this.canvas.width = this.w; this.canvas.height = this.h;
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
  }

  seek(t) {
    const v = this.video;
    return new Promise((resolve, reject) => {
      const done = () => { v.removeEventListener("seeked", done); clearTimeout(to); resolve(); };
      const to = setTimeout(() => { v.removeEventListener("seeked", done); reject(new Error("video seek timed out")); }, 8000);
      v.addEventListener("seeked", done);
      v.currentTime = t;
    });
  }

  // grab frame i at the sampling rate fps; returns ImageData at processing size
  async grab(i, fps) {
    const t = Math.min((i + 0.5) / fps, this.video.duration - 0.001);
    await this.seek(t);
    this.ctx.drawImage(this.video, 0, 0, this.w, this.h);
    return this.ctx.getImageData(0, 0, this.w, this.h);
  }
}

export function loadVideo(video, file) {
  return new Promise((resolve, reject) => {
    video.muted = true; video.playsInline = true; video.preload = "auto";
    const ok = () => { cleanup(); resolve(); };
    const bad = () => {
      cleanup();
      reject(new Error("This browser can't decode the video. On Android/Chrome, HEVC (.mov from iPhone/DJI) " +
                       "may not play: export it as H.264/MP4, or open the page in Safari."));
    };
    const cleanup = () => { video.removeEventListener("loadeddata", ok); video.removeEventListener("error", bad); };
    video.addEventListener("loadeddata", ok);
    video.addEventListener("error", bad);
    video.src = URL.createObjectURL(file);
    video.load();
  });
}
