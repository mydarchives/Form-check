// Render the result as HTML (on the page) and Markdown (download).
import { fmtGoal, fmtValue } from "./format.js";
import { tipFor } from "./tips.js";
import { scoreColor } from "./overlay.js";

export { fmtValue };

const fin = Number.isFinite;
const MARK = { "on target": "✅", borderline: "🟡", fix: "❌" };
const f = (v, d = 2) => (fin(v) ? v.toFixed(d) : "–");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const CHANGE_NAMES = { score: ["Score", 0], mean_con_vel: ["Mean speed (m/s)", 2], drift_range_m: ["Bar drift (m)", 3],
  depth_margin: ["Depth (femur)", 2], lean_turn_deg: ["Torso lean at turn (°)", 0] };

function title(r) {
  return `${r.liftLabel}${r.weight ? ` @ ${r.weight} ${r.unit}` : ""}: ${r.reps.length} rep${r.reps.length === 1 ? "" : "s"}`;
}

export function renderHTML(r, vsHistory) {
  const s = r.set, su = r.speed_unit, tr = r.tracking, sc = r.scene;
  const cards = [];
  const cov = s.n_checks ? `${s.measured} of ${s.n_checks} checks measured` : "";
  if (s.mean_score != null) cards.push(`<div class="card"><div class="big" style="color:${scoreColor(s.mean_score)}">${s.mean_score}</div><div class="lbl">Set score · ${s.confidence || "high"} confidence · ${cov}</div></div>`);
  else if (r.reps.length) cards.push(`<div class="card"><div class="big" style="color:#94a3b8">–</div><div class="lbl">No score · ${cov}</div></div>`);
  if (fin(s.best_mcv)) cards.push(`<div class="card"><div class="big">${f(s.best_mcv)}<small> ${su}</small></div><div class="lbl">Best rep speed</div></div>`);
  if (fin(s.velocity_loss_pct)) cards.push(`<div class="card"><div class="big">${f(s.velocity_loss_pct, 0)}<small>%</small></div><div class="lbl">Slow-down · ${s.effort_hint}</div></div>`);
  if (fin(s.mean_rom_m)) cards.push(`<div class="card"><div class="big">${f(s.mean_rom_m * 100, 0)}<small> cm</small></div><div class="lbl">Bar travel</div></div>`);
  let h = `<h2>${esc(title(r))}</h2><div class="cards">${cards.join("")}</div>`;
  if (s.mean_score == null && r.reps.length) h += `<div class="fix na"><b>No score:</b> none of the checks could be measured from this video. The measurements below still apply.</div>`;
  else if (s.missing && s.missing.length) h += `<div class="fix na"><b>${s.confidence === "low" ? "Low" : s.confidence === "medium" ? "Medium" : "High"} confidence:</b> not seen from this angle, so not in the score: ${esc(s.missing.join(", ").toLowerCase())}. The score covers the ${s.measured} of ${s.n_checks} checks that were measured.</div>`;
  if (r.main_fix) h += `<div class="fix"><b>Main fix: ${esc(r.main_fix.label)}.</b> ${esc(r.main_fix.cue)}</div>`;
  else if (r.reps.length) h += `<div class="fix ok"><b>Every check on target.</b></div>`;

  h += `<h3>Reps</h3><div class="scroll"><table><tr><th>#</th><th>Score</th><th>Travel</th><th>Speed</th><th>Peak</th><th>Up</th><th>Down</th></tr>`;
  r.reps.forEach((x, k) => {
    h += `<tr><td>${k + 1}</td><td style="color:${scoreColor(x.score)}"><b>${x.score ?? "–"}</b></td><td>${f(x.rom_m * 100, 0)} cm</td>
      <td>${f(x.mean_con_vel)} ${su}</td><td>${f(x.peak_con_vel)}</td><td>${f(x.con_time_s, 1)} s</td><td>${f(x.ecc_time_s, 1)} s</td></tr>`;
  });
  h += `</table></div>`;

  if (r.reps.length) {
    h += `<h3>Checks</h3><div class="scroll"><table><tr><th>Check</th><th>Goal</th>${r.reps.map((_, k) => `<th>Rep ${k + 1}</th>`).join("")}</tr>`;
    r.reps[0].checks.forEach((c, ci) => {
      h += `<tr><td>${esc(c.label)}</td><td class="na">${esc(fmtGoal(c))}</td>` + r.reps.map((x) => {
        const cc = x.checks[ci];
        return cc.status === "n/a" ? `<td class="na">not seen</td>` : `<td>${MARK[cc.status]} ${fmtValue(cc.value, cc.unit)}</td>`;
      }).join("") + `</tr>`;
    });
    h += `</table></div>`;
    const means = r.reps[0].checks.map((c) => [c.label, tipFor(r.lift, c.key)]).filter(([, t]) => t);
    if (means.length) h += `<details class="means"><summary>What the numbers mean</summary><ul>${means.map(([l, t]) => `<li><b>${esc(l)}:</b> ${esc(t.what)}</li>`).join("")}</ul></details>`;
  }
  if (r.fixes && r.fixes.length) {
    h += `<h3>How to fix</h3><ol class="fixes">`;
    for (const fx of r.fixes) {
      h += `<li><b>${esc(fx.label)}</b> <span class="na">(rep${fx.reps.length > 1 ? "s" : ""} ${fx.reps.join(", ")})</span><br>${esc(fx.cue)}`
        + (fx.how ? `<div class="tip"><b>How:</b> ${esc(fx.how)}</div>` : "")
        + (fx.drill ? `<div class="tip"><b>Drill:</b> ${esc(fx.drill)}</div>` : "") + `</li>`;
    }
    h += `</ol>`;
  }
  if (vsHistory) {
    const tag = vsHistory.same_weight ? "same weight" : `at ${vsHistory.weight} ${vsHistory.unit}`;
    h += `<h3>Compared with ${vsHistory.date} (${tag})</h3><ul>`;
    for (const [k, ch] of Object.entries(vsHistory.changes)) {
      const [nm, d] = CHANGE_NAMES[k];
      h += `<li>${nm}: ${f(ch.before, d)} → ${f(ch.now, d)} (${ch.delta >= 0 ? "+" : ""}${ch.delta.toFixed(d)})</li>`;
    }
    h += `</ul>`;
  }
  if (r.warnings.length) h += `<h3>Notes</h3><ul class="warn">${r.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>`;
  h += `<details><summary>How this was measured</summary><ul>
    <li>Body tracking (${tr.pose_source === "movenet" ? "MoveNet backup tracker, head hidden" : "MediaPipe"}, on this device): person found in ${Math.round(100 * tr.pose_detection_rate)}% of frames; angles from the ${sc.side || "–"} side, lifter facing ${sc.facing}. 2-D angles from one camera, about ±5° on a clean side view.</li>
    <li>Bar: ${tr.bar_source}${tr.plate_picked ? " (picked by you)" : ""}${tr.bar_hit_rate != null ? `, detected in ${Math.round(100 * tr.bar_hit_rate)}% of frames` : ""}${tr.camera_compensated ? "; camera motion cancelled against the background" : ""}.</li>
    <li>${tr.bar_source === "plate" ? "Bar vs mid-foot uses the near plate, which lines up with the body only in a true side view" : tr.bar_source === "bar end" ? "Bar vs mid-foot uses the end of the bar, which lines up with the body only in a true side view" : `Bar vs mid-foot uses the ${esc(tr.bar_source)} in place of the bar, so it is approximate, and right only in a true side view`}; drift (change within a rep) holds up better than the absolute offset.</li>
    <li>Scale: ${sc.scale_source}${sc.m_per_px ? ` (${(sc.m_per_px * 1000).toFixed(2)} mm/px)` : ""}. Camera: ${sc.camera}.</li>
    <li>Not measured: spine rounding, movement out of the camera plane, grip/foot width.</li>
    <li>Scoring: each check earns partial credit (full at its target, half at the borderline line) and is weighted by importance; a rep's score averages the checks that could be measured. Confidence is high when at least 80% of the check weight was measured, medium from 50%, otherwise low${s.horizontal_weight === 0 ? ". Forward/back checks (bar vs mid-foot, bar drift) are not scored: the camera isn't side-on" : s.horizontal_weight && s.horizontal_weight !== 1 ? `. Forward/back checks count ×${s.horizontal_weight} for this camera` : ""}.</li>
    <li>Where the standards come from: depth and lockout follow powerlifting competition rules (IPF); bar speed and slow-down follow velocity-based training research (González-Badillo &amp; Sánchez-Medina); bar over mid-foot and hip timing are coaching conventions; the exact borderline lines and weights are our estimates. <a href="https://github.com/mydarchives/Form-check#where-the-standards-come-from">Full list</a>.</li></ul></details>`;
  return h;
}

export function markdown(r, vsHistory) {
  const s = r.set, su = r.speed_unit, L = [`# ${title(r)}`, ""];
  if (s.mean_score != null) {
    L.push(`**Set score: ${s.mean_score}/100** (${s.confidence || "high"} confidence, ${s.measured} of ${s.n_checks} checks measured per rep)  `);
    if (s.missing && s.missing.length) L.push(`Not seen from this angle, so not in the score: ${s.missing.join(", ").toLowerCase()}.  `);
  } else if (r.reps.length) L.push(`**No score:** none of the checks could be measured.  `);
  if (fin(s.best_mcv)) L.push(`Speed: best ${f(s.best_mcv)} ${su}, last ${f(s.last_mcv)} ${su}, velocity loss ${f(s.velocity_loss_pct, 0)}% (${s.effort_hint})  `);
  if (r.main_fix) L.push(`**Main fix: ${r.main_fix.label}.** ${r.main_fix.cue}`);
  L.push("", "## Reps", "", "| # | Score | Travel | Mean speed | Peak speed | Up time | Down time |", "|---|---|---|---|---|---|---|");
  r.reps.forEach((x, k) => L.push(`| ${k + 1} | ${x.score ?? "–"} | ${f(x.rom_m * 100, 0)} cm | ${f(x.mean_con_vel)} ${su} | ${f(x.peak_con_vel)} ${su} | ${f(x.con_time_s)} s | ${f(x.ecc_time_s)} s |`));
  if (r.reps.length) {
    L.push("", "## Checks", "", `| Check | Goal | ${r.reps.map((_, k) => `Rep ${k + 1}`).join(" | ")} |`, `|---|---|${"---|".repeat(r.reps.length)}`);
    r.reps[0].checks.forEach((c, ci) => L.push(`| ${c.label} | ${fmtGoal(c)} | ${r.reps.map((x) => {
      const cc = x.checks[ci];
      return cc.status === "n/a" ? "not seen" : `${MARK[cc.status]} ${fmtValue(cc.value, cc.unit)}`;
    }).join(" | ")} |`));
    L.push("", "What the numbers mean:", "");
    for (const c of r.reps[0].checks) { const t = tipFor(r.lift, c.key); if (t) L.push(`- **${c.label}**: ${t.what}`); }
  }
  if (r.fixes && r.fixes.length) {
    L.push("", "## How to fix", "");
    r.fixes.forEach((fx, n) => {
      L.push(`**${n + 1}. ${fx.label}** (rep${fx.reps.length > 1 ? "s" : ""} ${fx.reps.join(", ")}): ${fx.cue}  `);
      if (fx.how) L.push(`- How: ${fx.how}`);
      if (fx.drill) L.push(`- Drill: ${fx.drill}`);
      L.push("");
    });
  }
  if (vsHistory) {
    L.push("", `## Compared with ${vsHistory.date}`, "");
    for (const [k, ch] of Object.entries(vsHistory.changes)) {
      const [nm, d] = CHANGE_NAMES[k];
      L.push(`- ${nm}: ${f(ch.before, d)} → ${f(ch.now, d)} (${ch.delta >= 0 ? "+" : ""}${ch.delta.toFixed(d)})`);
    }
  }
  if (r.warnings.length) L.push("", "## Notes", "", ...r.warnings.map((w) => `- ${w}`));
  return L.join("\n") + "\n";
}
