import type { BackupSettings } from "@containerpanel/shared";

const HOUR_STEP = { every6h: 6, every12h: 12 } as const;

// Échéances d'un jour donné (minuit local), en heure locale du serveur.
function dueTimesOn(day: Date, s: BackupSettings): Date[] {
  const at = (hour: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, s.minute);
  if (s.frequency === "weekly") return day.getDay() === s.weekday ? [at(s.hour)] : [];
  if (s.frequency === "daily") return [at(s.hour)];
  const step = HOUR_STEP[s.frequency];
  return Array.from({ length: 24 / step }, (_, i) => at((s.hour % step) + i * step));
}

function shiftDay(now: Date, days: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
}

export function lastDueBefore(now: Date, s: BackupSettings): Date {
  for (let i = 0; i <= 7; i++) {
    const due = dueTimesOn(shiftDay(now, -i), s).filter((d) => d <= now);
    if (due.length > 0) return due[due.length - 1];
  }
  throw new Error("aucune échéance passée"); // impossible : au moins une par semaine
}

export function nextDueAfter(now: Date, s: BackupSettings): Date {
  for (let i = 0; i <= 7; i++) {
    const due = dueTimesOn(shiftDay(now, i), s).find((d) => d > now);
    if (due) return due;
  }
  throw new Error("aucune échéance future"); // idem
}
