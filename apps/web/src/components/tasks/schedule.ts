export const PRESETS = [
  { schedule: "*/5 * * * *", label: "Toutes les 5 minutes" },
  { schedule: "0 * * * *", label: "Toutes les heures" },
  { schedule: "0 3 * * *", label: "Chaque nuit à 3 h" },
  { schedule: "0 3 * * 1", label: "Chaque lundi à 3 h" },
  { schedule: "0 3 1 * *", label: "Le 1er du mois à 3 h" },
];

export const describeSchedule = (schedule: string): string => PRESETS.find((p) => p.schedule === schedule)?.label ?? schedule;
