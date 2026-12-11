// Shared value formatting.
const fin = Number.isFinite;
const UNIT = {
  m: (v) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)} cm`, deg: (v) => `${v.toFixed(0)}°`,
  femur: (v) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(0)}% femur`, frac: (v) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(0)}%`,
  torso: (v) => `${v.toFixed(2)}× torso`, s: (v) => `${v.toFixed(1)} s`,
  pct: (v) => `${(v * 100).toFixed(0)}%`, arm: (v) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(0)}% upper arm`,
};
export const fmtValue = (v, unit) => (fin(v) ? (UNIT[unit] || ((x) => x.toFixed(2)))(v) : "–");
