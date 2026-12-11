// Shared value formatting.
const fin = Number.isFinite;
const UNIT = {
  m: (v) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)} cm`, deg: (v) => `${v.toFixed(0)}°`,
  femur: (v) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(0)}% femur`, frac: (v) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(0)}%`,
  torso: (v) => `${v.toFixed(2)}× torso`,
};
export const fmtValue = (v, unit) => (fin(v) ? (UNIT[unit] || ((x) => x.toFixed(2)))(v) : "–");
