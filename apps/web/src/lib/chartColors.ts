// Couleurs des séries de graphes — identiques à celles utilisées avant la refacto,
// centralisées ici pour ne plus avoir d'hex en dur dans les pages.
export const CHART = {
  cpu: "#38bdf8",
  mem: "#a78bfa",
  disk: "#fb923c",
  rx: "#34d399",
  tx: "#f472b6",
} as const;

// Ordre catégoriel validé (surface sombre) — palette dataviz, jamais cyclé :
// voir /references/palette.md du skill dataviz (ΔE CVD adjacent ≥ 8.4 dark).
export const CATEGORICAL_COLORS = [
  "#3987e5", // bleu
  "#d95926", // orange
  "#199e70", // aqua
  "#c98500", // jaune
  "#d55181", // magenta
  "#9085e9", // violet
  "#e66767", // rouge
];

// Couleurs d'état pour les tracés SVG (mêmes valeurs que les tokens Tailwind accent/warn/crit).
export const SEVERITY = {
  accent: "#38bdf8",
  warn: "#fbbf24",
  crit: "#f87171",
} as const;
