// Shared look for everything drawn on a canvas (live panel, video overlay, exported video):
// a dark "heads-up display" style with neon data colours, glass cards and thin outlines.

export const C = {
  bg0: "#04070e", bg1: "#0a1324",
  card: "rgba(16,28,50,0.72)", cardHi: "rgba(24,42,74,0.78)",
  line: "rgba(120,170,255,0.18)", lineHi: "rgba(120,190,255,0.38)", grid: "rgba(110,160,255,0.07)",
  text: "#eaf2ff", soft: "#b8c8e6", muted: "#7487a8",
  accent: "#d7ff3f", cyan: "#2ee6ff", violet: "#8b7bff", pink: "#ff4fa3",
  green: "#3dffa2", amber: "#ffc53d", red: "#ff5c7a",
};
export const SANS = `"Inter", "SF Pro Display", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
export const MONO = `"JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;

export const scoreColor = (s) => (s == null ? C.muted : s >= 80 ? C.green : s >= 50 ? C.amber : C.red);
export const STATUS = { "on target": ["✓", C.green], borderline: ["~", C.amber], fix: ["✗", C.red], "n/a": ["·", C.muted] };

// "#rrggbb" + alpha -> rgba()
export function rgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// letter spacing for small caps labels (ignored where the canvas doesn't support it)
export function spacing(ctx, px) { if ("letterSpacing" in ctx) ctx.letterSpacing = `${px}px`; }

export function glow(ctx, color, blur) { ctx.shadowColor = color; ctx.shadowBlur = blur; }
export function noGlow(ctx) { ctx.shadowBlur = 0; ctx.shadowColor = "transparent"; }

export function rrect(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// rectangle with the top-left and bottom-right corners cut off
export function chamfer(ctx, x, y, w, h, c) {
  c = Math.min(c, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + c, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + h - c);
  ctx.lineTo(x + w - c, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + c); ctx.closePath();
}

// small L-shaped marks on the four corners of a box
export function brackets(ctx, x, y, w, h, len, col, lw) {
  ctx.save();
  ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.lineCap = "square";
  ctx.beginPath();
  ctx.moveTo(x, y + len); ctx.lineTo(x, y); ctx.lineTo(x + len, y);
  ctx.moveTo(x + w - len, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + len);
  ctx.moveTo(x + w, y + h - len); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - len, y + h);
  ctx.moveTo(x + len, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - len);
  ctx.stroke();
  ctx.restore();
}

// background: deep gradient, a faint grid and two soft colour glows
export function hudBackground(ctx, x, y, w, h, u, gridStep = 24) {
  ctx.save();
  const g = ctx.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, C.bg1); g.addColorStop(1, C.bg0);
  ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
  const r1 = ctx.createRadialGradient(x + w, y, 0, x + w, y, Math.max(w, h) * 0.7);
  r1.addColorStop(0, "rgba(46,230,255,0.10)"); r1.addColorStop(1, "rgba(46,230,255,0)");
  ctx.fillStyle = r1; ctx.fillRect(x, y, w, h);
  const r2 = ctx.createRadialGradient(x, y + h, 0, x, y + h, Math.max(w, h) * 0.6);
  r2.addColorStop(0, "rgba(139,123,255,0.10)"); r2.addColorStop(1, "rgba(139,123,255,0)");
  ctx.fillStyle = r2; ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = C.grid; ctx.lineWidth = Math.max(1, 0.5 * u);
  ctx.beginPath();
  const s = gridStep * u;
  for (let gx = x + s; gx < x + w; gx += s) { ctx.moveTo(gx, y); ctx.lineTo(gx, y + h); }
  for (let gy = y + s; gy < y + h; gy += s) { ctx.moveTo(x, gy); ctx.lineTo(x + w, gy); }
  ctx.stroke();
  ctx.restore();
}

// glass card: translucent fill, hairline border, a lit top edge
export function card(ctx, x, y, w, h, r, u, hi = false) {
  ctx.save();
  rrect(ctx, x, y, w, h, r);
  ctx.fillStyle = hi ? C.cardHi : C.card; ctx.fill();
  ctx.strokeStyle = hi ? C.lineHi : C.line; ctx.lineWidth = Math.max(1, 0.75 * u); ctx.stroke();
  const g = ctx.createLinearGradient(x, 0, x + w, 0);
  g.addColorStop(0, "rgba(46,230,255,0)"); g.addColorStop(0.5, "rgba(46,230,255,0.55)"); g.addColorStop(1, "rgba(46,230,255,0)");
  ctx.fillStyle = g; ctx.fillRect(x + r, y, w - 2 * r, Math.max(1, 0.8 * u));
  ctx.restore();
}

// small uppercase label with letter spacing
export function label(ctx, text, x, y, u, { size = 8.5, color = C.muted, align = "left", weight = 700, font = SANS } = {}) {
  ctx.save();
  ctx.font = `${weight} ${size * u}px ${font}`;
  spacing(ctx, 1.4 * u * (size / 9));
  ctx.fillStyle = color; ctx.textAlign = align;
  ctx.fillText(text, x, y);
  ctx.restore();
}

// score ring: segmented track, glowing arc, number in the middle
export function scoreRing(ctx, cx, cy, r, score, u, caption) {
  ctx.save();
  const lw = Math.max(2, r * 0.16), segs = 40, col = scoreColor(score);
  ctx.lineWidth = lw; ctx.lineCap = "butt";
  for (let s = 0; s < segs; s++) {
    const a0 = -Math.PI / 2 + (s / segs) * 2 * Math.PI, a1 = a0 + (2 * Math.PI / segs) * 0.62;
    ctx.strokeStyle = score != null && s / segs < score / 100 ? col : "rgba(120,170,255,0.14)";
    ctx.beginPath(); ctx.arc(cx, cy, r, a0, a1); ctx.stroke();
  }
  if (score != null) {
    glow(ctx, col, r * 0.5);
    ctx.globalAlpha = 0.35; ctx.strokeStyle = col; ctx.lineWidth = lw * 0.5;
    ctx.beginPath(); ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * Math.max(0.01, score / 100)); ctx.stroke();
    ctx.globalAlpha = 1; noGlow(ctx);
  }
  ctx.strokeStyle = "rgba(120,170,255,0.22)"; ctx.lineWidth = Math.max(1, 0.6 * u);
  ctx.beginPath(); ctx.arc(cx, cy, r - lw * 1.3, 0, 2 * Math.PI); ctx.stroke();
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillStyle = score == null ? C.muted : C.text;
  ctx.font = `800 ${r * 0.72}px ${MONO}`;
  if (score != null) glow(ctx, col, r * 0.35);
  ctx.fillText(score ?? "–", cx, cy + r * 0.04);
  noGlow(ctx);
  ctx.textBaseline = "alphabetic";
  ctx.restore();
  if (caption) label(ctx, caption, cx, cy + r + 11 * u, u, { size: 7, align: "center" });
}

// numbered badge matching the markers drawn on the body
export function badge(ctx, x, y, r, n, u) {
  ctx.save();
  ctx.beginPath();
  for (let a = 0; a < 6; a++) {
    const t = Math.PI / 6 + (a * Math.PI) / 3;
    ctx[a ? "lineTo" : "moveTo"](x + r * Math.cos(t), y + r * Math.sin(t));
  }
  ctx.closePath();
  ctx.fillStyle = "rgba(6,12,24,0.92)"; ctx.fill();
  glow(ctx, C.accent, r * 0.8);
  ctx.strokeStyle = C.accent; ctx.lineWidth = Math.max(1, r * 0.16); ctx.stroke();
  noGlow(ctx);
  ctx.fillStyle = C.accent; ctx.font = `800 ${r * 1.05}px ${MONO}`;
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(String(n), x, y + r * 0.06);
  ctx.restore();
}

// horizontal gauge (e.g. a joint angle out of 180°)
export function gauge(ctx, x, y, w, h, frac, col) {
  ctx.save();
  ctx.fillStyle = "rgba(120,170,255,0.12)"; ctx.fillRect(x, y, w, h);
  if (Number.isFinite(frac)) {
    const f = Math.max(0, Math.min(1, frac));
    const g = ctx.createLinearGradient(x, 0, x + w, 0);
    g.addColorStop(0, rgba(col, 0.15)); g.addColorStop(1, col);
    ctx.fillStyle = g; ctx.fillRect(x, y, w * f, h);
    ctx.fillStyle = "#fff"; ctx.fillRect(x + w * f - h * 0.5, y - h * 0.6, h, h * 2.2);
  }
  ctx.restore();
}
