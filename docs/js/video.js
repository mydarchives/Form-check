// Frame-accurate frame grabbing from a <video> element: by seeking (for a few frames spread
// over the video), or, for every frame in order, by playing the video and catching each
// frame as it is shown (requestVideoFrameCallback). Seeking to every frame in turn is slow,
// above all on iPhones: each seek decodes again from the last keyframe.

const MAX_RATE = 2, MIN_RATE = 0.0625; // play speeds tried while reading (phones decode far faster than real time)
const STREAM_BUFFER = 8; // frames read ahead while playing, then the video pauses until they're used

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

  async seekGrab(i, fps) {
    const t = Math.min((i + 0.5) / fps, this.video.duration - 0.001);
    await this.seek(t);
    this.ctx.drawImage(this.video, 0, 0, this.w, this.h);
    return this.ctx.getImageData(0, 0, this.w, this.h);
  }

  // grab frame i at the sampling rate fps; returns ImageData at processing size, and leaves
  // the frame drawn on this.canvas
  async grab(i, fps) {
    if (!this.st) return this.seekGrab(i, fps);
    const st = this.st;
    for (;;) {
      if (st.queue.has(i)) {
        const img = st.queue.get(i);
        st.queue.delete(i);
        this.ctx.putImageData(img, 0, 0);
        // keeping up for a while: speed up again
        if (++st.clean >= 60 && this.video.playbackRate < MAX_RATE) { this.video.playbackRate = Math.min(MAX_RATE, this.video.playbackRate * 1.5); st.clean = 0; }
        return img;
      }
      // skipped while playing (or past the end): fetch it the slow way; playing then goes
      // on from there
      if (i < st.next || st.ended || st.failed) {
        st.missed++;
        this.pause();
        st.queue.clear();
        const img = await this.seekGrab(i, fps);
        st.next = i + 1; st.prev = null;
        // dropping frames: the decoder can't keep up at this speed, so slow down
        if (!st.failed) this.video.playbackRate = Math.max(MIN_RATE, this.video.playbackRate / 2);
        st.clean = 0;
        st.ended = false;
        return img;
      }
      // nothing buffered: play to fill the buffer (the page is idle meanwhile, so frames
      // aren't dropped), and wait for this frame
      // (if nothing arrives in a few seconds, playing doesn't work here: seek from now on)
      const got = await new Promise((resolve) => {
        const to = setTimeout(() => { st.wake = null; resolve(false); }, 4000);
        st.wake = () => { clearTimeout(to); resolve(true); };
        this.play();
      });
      if (!got) { console.warn("no frames while playing: seeking instead"); st.failed = true; }
    }
  }

  // Start catching every frame by playing. Returns false where that can't work (no
  // requestVideoFrameCallback, or playing is refused, e.g. iPhone Low Power Mode): grab
  // then seeks as before.
  async startStream(fps, n) {
    const v = this.video;
    if (!("requestVideoFrameCallback" in HTMLVideoElement.prototype)) return false;
    this.stopStream();
    const st = this.st = { fps, n, queue: new Map(), next: 0, ended: false, failed: false, missed: 0, clean: 0, wake: null, playing: false, cb: 0 };
    v.pause();
    await this.seek(0);
    v.playbackRate = MAX_RATE;
    // Sample k is the frame on screen at time (k + 0.5) / fps, as when seeking there: a frame
    // caught at time p.t covers the samples until the next frame, but at most one frame's length
    // (dt, the shortest gap seen) in case frames in between were missed; samples not covered
    // are fetched by seeking.
    st.dt = Infinity;
    const assign = (until) => {
      const p = st.prev;
      // (until the frame length is known, take it as no longer than a sample's)
      const end = !p ? 0 : p.t + Math.min(until - p.t, Math.min(st.dt, 1 / fps) * 1.05);
      while (st.next < n && (st.next + 0.5) / fps < until) {
        const ts = (st.next + 0.5) / fps;
        if (p && ts >= p.t - 1e-4 && ts < end) st.queue.set(st.next, p.img); // else skipped: seek later
        st.next++;
      }
    };
    st.assign = assign;
    // Which frame is drawn: by the time this callback runs on a busy page, the video may have
    // moved on from meta.mediaTime, so where possible the frame is taken as a VideoFrame,
    // which carries its own time.
    const useVF = typeof VideoFrame === "function";
    const onFrame = (now, meta) => {
      if (this.st !== st) return;
      let t = meta.mediaTime, vf = null;
      if (useVF) { try { vf = new VideoFrame(v); t = vf.timestamp / 1e6; } catch (e) { vf = null; } }
      if (!st.prev || t > st.prev.t + 1e-4) {
        if (st.prev) {
          const shown = meta.presentedFrames > st.prev.pf ? meta.presentedFrames - st.prev.pf : 1;
          st.dt = Math.min(st.dt, (t - st.prev.t) / Math.max(1, shown));
        }
        assign(t);
        this.ctx.drawImage(vf || v, 0, 0, this.w, this.h);
        st.prev = { t, pf: meta.presentedFrames, img: this.ctx.getImageData(0, 0, this.w, this.h) };
        if (st.queue.size >= STREAM_BUFFER) this.pause();
        if (st.wake) { const w = st.wake; st.wake = null; w(); }
      }
      if (vf) vf.close();
      if (st.next >= n) { st.ended = true; this.pause(); }
      st.cb = v.requestVideoFrameCallback(onFrame);
    };
    st.cb = v.requestVideoFrameCallback(onFrame);
    st.onEnded = () => {
      assign(Infinity); // the last frame caught covers one frame's length; any after are sought
      st.ended = true; st.playing = false;
      if (st.wake) { const w = st.wake; st.wake = null; w(); }
    };
    v.addEventListener("ended", st.onEnded);
    try {
      await v.play(); v.pause(); st.playing = false;
    } catch (e) {
      console.warn("can't play the video to read it; seeking instead", e);
      this.stopStream();
      return false;
    }
    // play() may have shown the first frame or two already; start again from the top
    st.queue.clear(); st.next = 0; st.prev = null;
    await this.seek(0);
    return true;
  }

  play() {
    const st = this.st;
    if (!st || st.playing || st.ended) { if (st && st.ended && st.wake) { const w = st.wake; st.wake = null; w(); } return; }
    st.playing = true;
    this.video.play().catch(() => { st.failed = true; st.playing = false; if (st.wake) { const w = st.wake; st.wake = null; w(); } });
  }

  pause() { if (this.st) this.st.playing = false; this.video.pause(); }

  stopStream() {
    const st = this.st;
    if (!st) return;
    this.st = null;
    this.video.pause();
    if (st.cb) this.video.cancelVideoFrameCallback(st.cb);
    if (st.onEnded) this.video.removeEventListener("ended", st.onEnded);
    this.video.playbackRate = 1;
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
