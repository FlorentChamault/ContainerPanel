// Parse la sortie `docker stats` ("12.34%" -> 12.34, "5.9MiB / 23.5GiB" -> bytes utilisés).

export function parseCpuPercent(value: string): number {
  return Number.parseFloat(value.replace("%", "")) || 0;
}

const UNIT_MULTIPLIERS: Record<string, number> = {
  B: 1,
  KiB: 1024,
  MiB: 1024 ** 2,
  GiB: 1024 ** 3,
  TiB: 1024 ** 4,
};

export function parseMemUsageBytes(value: string): number {
  const used = value.split("/")[0]?.trim() ?? "";
  const match = used.match(/^([\d.]+)\s*([A-Za-z]+)$/);
  if (!match) return 0;
  const [, amount, unit] = match;
  return Math.round(Number.parseFloat(amount) * (UNIT_MULTIPLIERS[unit] ?? 1));
}

// NetIO utilise des unités décimales (SI), pas binaires comme MemUsage :
// "796B / 1.36kB" -> kB = 1000, MB = 1e6, contrairement à MemUsage
// ("5.9MiB") qui est en base 1024. Deux tables de multiplicateurs distinctes.
const SI_MULTIPLIERS: Record<string, number> = {
  B: 1,
  kB: 1000,
  MB: 1000 ** 2,
  GB: 1000 ** 3,
  TB: 1000 ** 4,
};

function parseSiBytes(value: string): number {
  const match = value.trim().match(/^([\d.]+)\s*([A-Za-z]+)$/);
  if (!match) return 0;
  const [, amount, unit] = match;
  return Math.round(Number.parseFloat(amount) * (SI_MULTIPLIERS[unit] ?? 1));
}

export function parseNetIOBytes(value: string): { rx: number; tx: number } {
  const [rx, tx] = value.split("/").map((part) => parseSiBytes(part));
  return { rx: rx ?? 0, tx: tx ?? 0 };
}
