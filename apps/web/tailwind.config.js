/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      // Tokens sémantiques du style « Ops Console » (voir refacto_dashboard/INSTRUCTIONS-refacto.md).
      // Les neutres restent la palette slate de Tailwind ; l'accent (bleu) ne sert qu'à l'interaction,
      // ok/warn/crit qu'à l'état.
      colors: {
        accent: { DEFAULT: "#38bdf8", muted: "rgb(56 189 248 / 0.12)", fg: "#082f49" },
        ok: "#34d399",
        warn: "#fbbf24",
        crit: "#f87171",
        "row-hover": "#162036",
      },
      fontFamily: {
        sans: ['"Inter Variable"', "Inter", "system-ui", "sans-serif"],
        mono: ['"JetBrains Mono"', "ui-monospace", "monospace"],
      },
      fontSize: {
        "2xs": ["10.5px", "14px"],
      },
    },
  },
  plugins: [],
};
