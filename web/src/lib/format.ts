export const usd = (n: number, digits = 2) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);

export const compact = (n: number) =>
  new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: n >= 1e5 ? 1 : 1 }).format(n);

export const pct = (n: number, d = 0) => `${n.toFixed(d)}%`;

export const SCORE_COLORS = {
  emerald: "var(--score-great)",
  cyan: "var(--score-good)",
  amber: "var(--score-mid)",
  rose: "var(--score-low)",
} as const;

export function scoreColor(score: number) {
  return score >= 80 ? SCORE_COLORS.emerald : score >= 70 ? SCORE_COLORS.cyan : score >= 55 ? SCORE_COLORS.amber : SCORE_COLORS.rose;
}
