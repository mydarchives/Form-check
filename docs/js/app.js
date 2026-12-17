// Page glue: form -> analyze -> player with overlay + report + history.
import { addSession, clearSessions, compare, deleteSession, loadSessions, toSession } from "./history.js";
import { Overlay, scoreColor } from "./overlay.js";
import { exportFormat, exportVideo } from "./export.js";
import { analyze } from "./pipeline.js";
import { markdown, renderHTML } from "./report.js";
import { loadVideo } from "./video.js";
import { isNativeApp, shareFile } from "./native.js";
import { canAnalyze, initPurchases, markFreeUsed } from "./purchases.js";

const $ = (id) => document.getElementById(id);
const BODY_ONLY = new Set(["pullup", "dip", "muscleup"]);

// height in feet + inches with lb, centimetres with kg
function showHeightUnit() {
  const us = $("unit").value === "lb";
  document.querySelectorAll(".hunit-us").forEach((el) => { el.style.display = us ? "" : "none"; });
  document.querySelectorAll(".hunit-metric").forEach((el) => { el.style.display = us ? "none" : ""; });
}
function heightCm() {
  const n = (id) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : null; };
  if ($("unit").value !== "lb") return n("height");
  const ft = n("heightFt"), inch = n("heightIn");
  if (ft == null && inch == null) return null;
  const cm = ((ft || 0) * 12 + (inch || 0)) * 2.54;
  return cm >= 100 && cm <= 240 ? cm : null;
}
let file = null, overlay = null, last = null, lastCompare = null;

function updateBodyOnly() {
  const body = BODY_ONLY.has($("lift").value);
  document.querySelectorAll(".baronly").forEach((el) => { el.style.display = body ? "none" : ""; });
}
$("lift").addEventListener("change", updateBodyOnly);
// height (for scale when there's no plate to measure against) and unit: remembered
const HEIGHT_IDS = ["unit", "heightFt", "heightIn", "height"];
try {
  const saved = JSON.parse(localStorage.getItem("fc-height") || "{}");
  for (const id of HEIGHT_IDS) if (saved[id] != null) $(id).value = saved[id];
} catch {}
const saveHeight = () => { try { localStorage.setItem("fc-height", JSON.stringify(Object.fromEntries(HEIGHT_IDS.map((id) => [id, $(id).value])))); } catch {} };
for (const id of HEIGHT_IDS) $(id).addEventListener("change", saveHeight);
$("unit").addEventListener("change", () => {
  // carry an entered height over to the other unit
  const us = $("unit").value === "lb";
  if (us) {
    const cm = parseFloat($("height").value);
    if (Number.isFinite(cm)) { const t = Math.round(cm / 2.54); $("heightFt").value = Math.floor(t / 12); $("heightIn").value = t % 12; }
  } else {
    const ft = parseFloat($("heightFt").value), inch = parseFloat($("heightIn").value) || 0;
    if (Number.isFinite(ft)) $("height").value = Math.round((ft * 12 + inch) * 2.54);
  }
  showHeightUnit();
  saveHeight();
});
try { const l = localStorage.getItem("fc-layout"); if (l) $("layout").value = l; } catch {}
$("layout").addEventListener("change", () => { try { localStorage.setItem("fc-layout", $("layout").value); } catch {} });
showHeightUnit();
updateBodyOnly();

$("file").addEventListener("change", (e) => {
  file = e.target.files[0] || null;
  $("fileLabel").textContent = file ? `📹 ${file.name}` : "📹 Choose a video of your set";
  $("go").disabled = !file;
});

function showError(msg) { $("error").hidden = false; $("error").textContent = msg; }

// Show the first frame with the plate the analysis found; the user confirms it or taps the
// right one. Resolves with { circle, picked } or { skip: true }.
function confirmPlate({ image, circle, pick, endOnly }) {
  const box = $("confirm"), cv = $("confirmCanvas"), ctx = cv.getContext("2d");
  cv.width = image.width; cv.height = image.height;
  let cur = circle, picked = false;
  let mode = endOnly ? "end" : "plate", end = null; // "end": the user is pointing at the end of an empty bar
  const lw = Math.max(3, image.width / 160);
  const ring = (x, y, r, color) => {
    ctx.lineWidth = lw * 2; ctx.strokeStyle = "rgba(0,0,0,0.6)";
    ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.stroke();
    ctx.lineWidth = lw; ctx.strokeStyle = color;
    ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.stroke();
  };
  const draw = () => {
    ctx.putImageData(image, 0, 0);
    if (mode === "plate") {
      if (cur) ring(cur[0], cur[1], cur[2], "#ff3b3b");
      $("confirmText").textContent = !cur
        ? "Couldn't find the plate. Tap the centre of the plate at the end of the bar nearest the camera."
        : picked ? "Is the red circle on the plate now? If not, tap the plate's centre again."
        : "Is the red circle on the plate at the end of the bar nearest the camera? If not, tap the plate's centre.";
      $("confirmYes").textContent = "Yes, that's the plate";
      $("confirmYes").disabled = !cur;
      $("confirmEnd").textContent = "Empty bar or no plate in view: tap the end of the bar";
    } else {
      if (end) {
        const r = Math.max(image.width, image.height) * 0.022;
        ring(end[0], end[1], r, "#3cdc8c");
        ctx.fillStyle = "#3cdc8c"; ctx.beginPath(); ctx.arc(end[0], end[1], lw, 0, 2 * Math.PI); ctx.fill();
      }
      $("confirmText").textContent = end
        ? "Is the green circle on the end of the bar? If not, tap it again."
        : "Tap the end of the bar nearest the camera (the tip of the sleeve).";
      $("confirmYes").textContent = "Yes, follow the end of the bar";
      $("confirmYes").disabled = !end;
      $("confirmEnd").textContent = "There's a plate on the bar: pick the plate";
    }
  };
  draw();
  box.hidden = false; $("progress").hidden = true;
  box.scrollIntoView({ block: "nearest", behavior: "smooth" });
  return new Promise((resolve) => {
    const onTap = (e) => {
      const rect = cv.getBoundingClientRect();
      const x = (e.clientX - rect.left) * cv.width / rect.width, y = (e.clientY - rect.top) * cv.height / rect.height;
      if (mode === "end") { end = [x, y]; draw(); return; }
      const c = pick(x, y);
      if (c) { cur = c; picked = true; draw(); }
      else $("confirmText").textContent = "No plate found there. Tap right on the centre of the plate (the bar's end). No plates on the bar? Tap the button below.";
    };
    const done = (v) => {
      cv.removeEventListener("click", onTap); $("confirmYes").onclick = null; $("confirmSkip").onclick = null; $("confirmEnd").onclick = null;
      box.hidden = true; $("progress").hidden = false; resolve(v);
    };
    cv.addEventListener("click", onTap);
    $("confirmYes").onclick = () => done(mode === "end" ? { barEnd: end } : { circle: cur, picked });
    $("confirmEnd").onclick = () => { mode = mode === "end" ? "plate" : "end"; draw(); box.scrollIntoView({ block: "nearest" }); };
    $("confirmSkip").onclick = () => done({ skip: true });
  });
}

let runId = 0;
const STALL_S = 90; // no progress for this long once frames are being read: stuck
const LOAD_STALL_S = 150; // before that: downloading the tracking models can be slow on mobile data

initPurchases();

$("go").addEventListener("click", async () => {
  if (!file) return;
  if (!(await canAnalyze())) return; // iPhone app: first analysis free, then Form Check Pro
  $("error").hidden = true; $("go").disabled = true; $("progress").hidden = false;
  $("results").hidden = true;
  if (overlay) overlay.stop();
  const video = $("video");
  const num = (id) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : null; };
  const run = ++runId; // a stuck run may wake up later: let it no longer touch the page
  let lastTick = Date.now(), timer = null, reading = false, waiting = false;
  const onVis = () => { if (!document.hidden) lastTick = Date.now(); }; // a hidden page pauses work
  document.addEventListener("visibilitychange", onVis);
  const stalled = new Promise((_, reject) => {
    timer = setInterval(() => {
      const limit = reading ? STALL_S : LOAD_STALL_S;
      if (waiting) lastTick = Date.now(); // waiting for the user, not stuck
      if (!document.hidden && Date.now() - lastTick > limit * 1000) {
        reject(new Error(`The analysis has been stuck for over ${limit} s. Reload the page and try again, ` +
          "with other tabs and apps closed. If it keeps happening, try Fast detail or a shorter clip."));
      }
    }, 2000);
  });
  try {
    await Promise.race([loadVideo(video, file), stalled]);
    const opts = {
      lift: $("lift").value, reps: num("reps"), weight: num("weight"), unit: $("unit").value,
      heightCm: heightCm(), plateCm: 45, track: $("track").value,
      fileName: file.name, fps: num("detail") || 30,
      confirmPlate: async (q) => {
        if (run !== runId) return {};
        waiting = true;
        try { return await confirmPlate(q); } finally { waiting = false; lastTick = Date.now(); }
      },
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
    if (result.reps.length) markFreeUsed();
    showResult(result);
  } catch (e) {
    console.error(e);
    showError(e.message || String(e));
  } finally {
    clearInterval(timer); document.removeEventListener("visibilitychange", onVis);
    $("confirm").hidden = true;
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
    const { blob, ext } = await exportVideo(video, last, (f) => { btn.textContent = `Recording… ${Math.round(f * 100)}% · keep this screen open`; }, $("layout").value);
    const name = `${last.lift}-formcheck-${new Date().toISOString().slice(0, 10)}.${ext}`;
    const fileOut = new File([blob], name, { type: blob.type });
    window.__lastExport = { size: blob.size, type: blob.type, name };
    const url = URL.createObjectURL(blob);
    const out = $("exportOut");
    out.hidden = false;
    if (isNativeApp()) {
      // iPhone app: the share sheet's "Save Video" puts it in Photos
      out.innerHTML = "";
      const sv = document.createElement("button");
      sv.textContent = `Save / Share video (${(blob.size / 1e6).toFixed(1)} MB)`;
      sv.addEventListener("click", () => shareFile(blob, name).catch((e) => showError(e.message || String(e))));
      out.appendChild(sv);
      sv.click();
      return;
    }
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
  if (isNativeApp()) { shareFile(new Blob([text], { type }), name).catch((e) => showError(e.message || String(e))); return; }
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
