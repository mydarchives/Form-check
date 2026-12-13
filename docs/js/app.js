// Page glue: form -> analyze -> player with overlay + report + history.
import { addSession, clearSessions, compare, deleteSession, loadSessions, toSession } from "./history.js";
import { Overlay, scoreColor } from "./overlay.js";
import { exportFormat, exportVideo } from "./export.js";
import { analyze } from "./pipeline.js";
import { markdown, renderHTML } from "./report.js";
import { loadVideo } from "./video.js";

const $ = (id) => document.getElementById(id);
const BODY_ONLY = new Set(["pullup", "dip", "muscleup"]);
let file = null, overlay = null, last = null, lastCompare = null;

function updateBodyOnly() {
  document.querySelectorAll(".bodyonly").forEach((el) => { el.style.display = BODY_ONLY.has($("lift").value) ? "" : "none"; });
}
$("lift").addEventListener("change", updateBodyOnly);
updateBodyOnly();

$("file").addEventListener("change", (e) => {
  file = e.target.files[0] || null;
  $("fileLabel").textContent = file ? `📹 ${file.name}` : "📹 Choose a video of your set";
  $("go").disabled = !file;
});

function showError(msg) { $("error").hidden = false; $("error").textContent = msg; }

// Safari's Private tabs (and "Advanced Fingerprinting Protection") add noise to pixels read
// back from a canvas, which breaks plate and body tracking or stalls it. Detect it by
// reading back a solid fill.
function canvasReadbackIsNoisy() {
  try {
    const c = document.createElement("canvas"); c.width = c.height = 16;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "rgb(10,200,90)"; ctx.fillRect(0, 0, 16, 16);
    const d = ctx.getImageData(0, 0, 16, 16).data;
    for (let i = 0; i < d.length; i += 4) if (d[i] !== 10 || d[i + 1] !== 200 || d[i + 2] !== 90) return true;
    return false;
  } catch { return true; }
}
const PRIVACY_HELP = "Safari's privacy protection (on in Private tabs) blocks the video processing this " +
  "page needs. Open the page in a normal (non-Private) tab, or tap “Reduce Protections” in the banner " +
  "at the top, then try again. Your video still never leaves this device.";
let runId = 0;
const STALL_S = 90; // no progress for this long once frames are being read: stuck
const LOAD_STALL_S = 150; // before that: downloading the tracking models can be slow on mobile data

$("go").addEventListener("click", async () => {
  if (!file) return;
  $("error").hidden = true; $("go").disabled = true; $("progress").hidden = false;
  $("results").hidden = true;
  if (overlay) overlay.stop();
  const video = $("video");
  const num = (id) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : null; };
  if (canvasReadbackIsNoisy()) {
    showError(PRIVACY_HELP);
    $("go").disabled = !file; $("progress").hidden = true;
    return;
  }
  const run = ++runId; // a stuck run may wake up later: let it no longer touch the page
  let lastTick = Date.now(), timer = null, reading = false;
  const onVis = () => { if (!document.hidden) lastTick = Date.now(); }; // a hidden page pauses work
  document.addEventListener("visibilitychange", onVis);
  const stalled = new Promise((_, reject) => {
    timer = setInterval(() => {
      const limit = reading ? STALL_S : LOAD_STALL_S;
      if (!document.hidden && Date.now() - lastTick > limit * 1000) {
        reject(new Error(`The analysis has been stuck for over ${limit} s. If this is a Private tab: ` +
          PRIVACY_HELP + " Otherwise reload the page and try again, with other tabs and apps closed."));
      }
    }, 2000);
  });
  try {
    await Promise.race([loadVideo(video, file), stalled]);
    const opts = {
      lift: $("lift").value, reps: num("reps"), weight: num("weight"), unit: $("unit").value,
      heightCm: BODY_ONLY.has($("lift").value) ? num("height") : null, plateCm: 45,
      fileName: file.name, fps: num("detail") || 30,
    };
    lastTick = Date.now();
    const result = await Promise.race([analyze(video, opts, (text, frac) => {
      if (run !== runId) return;
      lastTick = Date.now();
      if (frac) reading = true;
      if (text) $("ptext").textContent = text;
      if (frac != null) $("pbar").style.width = `${Math.round(frac * 100)}%`;
    }), stalled]);
    window.__lastResult = result; // for automated tests
    showResult(result);
  } catch (e) {
    console.error(e);
    showError(e.message || String(e));
  } finally {
    clearInterval(timer); document.removeEventListener("visibilitychange", onVis);
    $("go").disabled = !file; $("progress").hidden = true;
  }
});

function showResult(result) {
  const sessions = loadSessions();
  lastCompare = compare(sessions, result);
  last = result;
  $("report").innerHTML = renderHTML(result, lastCompare);
  $("results").hidden = false;
  const video = $("video");
  video.currentTime = 0;
  overlay = new Overlay(video, $("overlay"), $("panel"), result);
  $("exportOut").hidden = true;
  $("export").disabled = !exportFormat();
  if (!exportFormat()) $("export").textContent = "Video export not supported in this browser";
  overlay.start();
  if (result.reps.length) { addSession(toSession(result)); renderHistory(); }
  $("results").scrollIntoView({ behavior: "smooth" });
}

$("export").addEventListener("click", async () => {
  if (!last) return;
  const btn = $("export"), video = $("video");
  btn.disabled = true;
  const rate = video.playbackRate;
  try {
    const { blob, ext } = await exportVideo(video, last, (f) => { btn.textContent = `Recording… ${Math.round(f * 100)}% · keep this screen open`; });
    const name = `${last.lift}-formcheck-${new Date().toISOString().slice(0, 10)}.${ext}`;
    const fileOut = new File([blob], name, { type: blob.type });
    window.__lastExport = { size: blob.size, type: blob.type, name };
    const url = URL.createObjectURL(blob);
    const out = $("exportOut");
    out.hidden = false;
    out.innerHTML = `<a class="btnlink" href="${url}" download="${name}">⬇ Download video (${(blob.size / 1e6).toFixed(1)} MB)</a>`;
    if (navigator.canShare && navigator.canShare({ files: [fileOut] })) {
      const sh = document.createElement("button");
      sh.className = "ghost"; sh.textContent = "Share / Save to Photos";
      sh.addEventListener("click", () => navigator.share({ files: [fileOut], title: "Form Check" }).catch(() => {}));
      out.appendChild(sh);
    }
    if (ext === "webm") out.insertAdjacentHTML("beforeend", `<p class="hint">Saved as WebM (this browser can't record MP4). Safari on iPhone saves MP4.</p>`);
  } catch (e) {
    console.error(e);
    showError(e.message || String(e));
  } finally {
    video.playbackRate = rate;
    btn.disabled = false; btn.textContent = "🎬 Export video";
  }
});

$("slow").addEventListener("click", () => {
  const v = $("video");
  v.playbackRate = v.playbackRate === 1 ? 0.5 : 1;
  $("slow").textContent = v.playbackRate === 1 ? "½× speed" : "1× speed";
});

function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const base = () => `${last.lift}-${new Date().toISOString().slice(0, 10)}`;
$("dlmd").addEventListener("click", () => last && download(`${base()}.md`, markdown(last, lastCompare), "text/markdown"));
$("dljson").addEventListener("click", () => {
  if (!last) return;
  const { _overlay, ...data } = last;
  download(`${base()}.json`, JSON.stringify(data, (k, v) => (typeof v === "number" && !Number.isFinite(v) ? null : v), 2), "application/json");
});

function renderHistory() {
  const list = loadSessions().slice().reverse();
  const el = $("history");
  if (!list.length) { el.innerHTML = `<p class="empty">Sets you analyze are saved here, so you can compare sessions.</p>`; return; }
  el.innerHTML = list.map((s) => `<div class="hist">
      <span class="score" style="color:${scoreColor(s.set.mean_score)}">${s.set.mean_score ?? "–"}</span>
      <span class="meta">${s.date} · ${s.liftLabel}${s.weight ? ` ${s.weight} ${s.unit}` : ""} · ${s.reps.length} reps${Number.isFinite(s.set.best_mcv) ? ` · ${s.set.best_mcv.toFixed(2)} m/s` : ""}</span>
      <button data-del="${s.id}">Delete</button></div>`).join("")
    + `<button class="ghost" id="clearHist" style="margin-top:10px">Clear history</button>`;
  el.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => { deleteSession(b.dataset.del); renderHistory(); }));
  $("clearHist").addEventListener("click", () => { if (confirm("Delete all saved sessions on this device?")) { clearSessions(); renderHistory(); } });
}
renderHistory();
