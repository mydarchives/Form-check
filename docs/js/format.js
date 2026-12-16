// Shared value formatting.
const fin = Number.isFinite;
const UNIT = {
  m: (v) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)} cm`, deg: (v) => `${v.toFixed(0)}°`,
  femur: (v) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(0)}% femur`, frac: (v) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(0)}%`,
  torso: (v) => `${v.toFixed(2)}× torso`, s: (v) => `${v.toFixed(1)} s`,
  pct: (v) => `${(v * 100).toFixed(0)}%`, arm: (v) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(0)}% upper arm`,
};
export const fmtValue = (v, unit) => (fin(v) ? (UNIT[unit] || ((x) => x.toFixed(2)))(v) : "–");

// The goal for a check, short: "≥155°", "≤0.35× torso", "±5.0 cm"
const BARE = {
  m: (v) => `${+(v * 100).toFixed(1)} cm`, deg: (v) => `${v.toFixed(0)}°`, femur: (v) => `${(v * 100).toFixed(0)}% femur`,
  frac: (v) => `${(v * 100).toFixed(0)}%`, torso: (v) => `${v.toFixed(2)}× torso`, s: (v) => `${v.toFixed(1)} s`,
  pct: (v) => `${(v * 100).toFixed(0)}%`, arm: (v) => `${(v * 100).toFixed(0)}% upper arm`,
};
export function fmtGoal(c) {
  if (!c || !fin(c.target)) return "";
  const b = (BARE[c.unit] || ((x) => x.toFixed(2)))(c.target);
  return c.kind === "min" ? `≥${b}` : c.kind === "max" ? `≤${b}` : `±${b}`;
}
