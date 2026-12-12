import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";
import type { LogLine, LogQuery, LogResult } from "@containerpanel/shared";
import { execDocker } from "./compose.js";
import { dockerEnv } from "./dockerEnv.js";

// Logs des conteneurs d'un projet, lus au fil de l'eau : un service bavard peut en
// avoir des gigaoctets, rien n'est gardé en mémoire au-delà de ce qui est renvoyé.

interface Source {
  service: string;
  container: string;
}

export async function logSources(projectDir: string, services?: string[]): Promise<Source[]> {
  const { stdout } = await execDocker([
    "ps",
    "-a",
    "--no-trunc",
    "--filter",
    `label=com.docker.compose.project.working_dir=${resolve(projectDir)}`,
    "--filter",
    "label=com.docker.compose.oneoff=False",
    "--format",
    '{{.ID}} {{.Label "com.docker.compose.service"}}',
  ]);
  return stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [container, service] = line.split(" ");
      return { container, service };
    })
    .filter((source) => !services || services.includes(source.service));
}

// --- Filtre ----------------------------------------------------------------------

// Mots entiers d'une erreur, niveaux pino (50, 60) et codes HTTP 5xx d'un access log.
const ERROR = /\b(?:errors?|err|fatal|panic|exception|critical|crit|emerg|alert|traceback|unhandled|uncaught|segfault|failed|failure)\b|\w(?:Error|Exception)\b|"level":(?:50|60)\b|" 5\d\d /i;

export function lineFilter({ q, errors }: Pick<LogQuery, "q" | "errors">): (text: string) => boolean {
  const words = (q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const excluded = words.filter((w) => w.length > 1 && w.startsWith("-")).map((w) => w.slice(1));
  const required = words.filter((w) => !(w.length > 1 && w.startsWith("-")));
  return (text) => {
    if (errors && !ERROR.test(text)) return false;
    if (words.length === 0) return true;
    const lower = text.toLowerCase();
    return required.every((w) => lower.includes(w)) && !excluded.some((w) => lower.includes(w));
  };
}

// --- Lecture ---------------------------------------------------------------------

type Selection = Pick<LogQuery, "since" | "until" | "q" | "errors"> & { tail?: number };

// Lignes retenues d'un conteneur, par paquets : une promesse par ligne coûterait
// bien plus cher que la lecture elle-même.
async function* readSource(source: Source, selection: Selection, signal: AbortSignal, counter = { read: 0 }): AsyncGenerator<LogLine[]> {
  const options = [
    ...(selection.since ? ["--since", selection.since] : []),
    ...(selection.until ? ["--until", selection.until] : []),
    ...(selection.tail ? ["--tail", String(selection.tail)] : []),
  ];
  const matches = lineFilter(selection);
  // 2>&1 : stdout et stderr du conteneur dans un seul tube, donc dans l'ordre.
  const child = spawn("sh", ["-c", 'exec docker logs --timestamps "$@" 2>&1', "sh", ...options, source.container], {
    env: dockerEnv,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const stop = () => void child.kill("SIGKILL");
  child.on("error", () => {});
  signal.addEventListener("abort", stop);
  if (signal.aborted) stop();

  const decoder = new StringDecoder("utf-8");
  let rest = "";
  try {
    for await (const chunk of child.stdout) {
      const parts = (rest + decoder.write(chunk as Buffer)).split("\n");
      rest = parts.pop()!;
      counter.read += parts.length;
      const batch: LogLine[] = [];
      for (const line of parts) {
        const space = line.indexOf(" ");
        // Message de docker lui-même (conteneur disparu…), sans date.
        if (space < 20 || line[4] !== "-" || line[10] !== "T") continue;
        let text = line.slice(space + 1);
        if (text.endsWith("\r")) text = text.slice(0, -1);
        if (text.includes("\u001b")) text = stripVTControlCharacters(text);
        if (matches(text)) batch.push({ service: source.service, at: line.slice(0, space), text });
      }
      if (batch.length > 0) yield batch;
    }
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}

const byDate = (a: LogLine, b: LogLine) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);

// Fusionne les services par date. Docker écrit des dates de longueur fixe : les
// comparer comme du texte suffit.
async function* merge(sources: AsyncGenerator<LogLine[]>[]): AsyncGenerator<LogLine[]> {
  const heads: { source: AsyncGenerator<LogLine[]>; lines: LogLine[]; index: number }[] = [];
  for (const source of sources) {
    const first = await source.next();
    if (!first.done) heads.push({ source, lines: first.value, index: 0 });
  }
  let batch: LogLine[] = [];
  while (heads.length > 0) {
    let head = heads[0];
    for (const other of heads) if (other.lines[other.index].at < head.lines[head.index].at) head = other;
    batch.push(head.lines[head.index++]);
    if (head.index === head.lines.length) {
      const next = await head.source.next();
      if (next.done) heads.splice(heads.indexOf(head), 1);
      else Object.assign(head, { lines: next.value, index: 0 });
    }
    if (batch.length >= 1000) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length > 0) yield batch;
}

const SEARCH_TIMEOUT_MS = 30_000;
// Docker lit environ 80 000 lignes par seconde. Sans cette limite, un journal de
// plusieurs gigaoctets occuperait un cœur pendant des minutes.
const SEARCH_LINES = 200_000;
// Suivi en direct : relancé toutes les quelques secondes, il ne relit que la fin.
const RECENT_MS = 60_000;
const RECENT_LINES = 20_000;
// Une ligne de plusieurs mégaoctets (JSON, image en base64…) figerait la page.
const MAX_LINE = 4000;

export async function searchLogs(projectDir: string, query: LogQuery): Promise<LogResult> {
  const { limit } = query;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);
  const filtered = !!query.q?.trim() || !!query.errors || !!query.since;
  // Avec une fin de période, Docker compterait depuis la fin du journal, pas de la
  // période : on lit alors depuis le début, jusqu'à la limite de temps.
  const started = new Date();
  const recent = !!query.since && started.getTime() - Date.parse(query.since) < RECENT_MS;
  const tail = query.until ? undefined : recent ? RECENT_LINES : filtered ? SEARCH_LINES : limit;
  try {
    const results = await Promise.all(
      (await logSources(projectDir, query.services)).map(async (source) => {
        let kept: LogLine[] = [];
        let matched = 0;
        const counter = { read: 0 };
        for await (const batch of readSource(source, { ...query, tail }, controller.signal, counter)) {
          matched += batch.length;
          kept = kept.concat(batch).slice(-limit);
        }
        return { kept, matched, cut: filtered && tail !== undefined && counter.read >= tail };
      }),
    );
    const lines = results
      .flatMap((r) => r.kept)
      .sort(byDate)
      .slice(-limit)
      .map((line) => (line.text.length > MAX_LINE ? { ...line, text: `${line.text.slice(0, MAX_LINE)} […]` } : line));
    return {
      lines,
      matched: results.reduce((total, r) => total + r.matched, 0),
      incomplete: controller.signal.aborted || results.some((r) => r.cut),
      readAt: started.toISOString(),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function* exportLogs(projectDir: string, query: LogQuery, signal: AbortSignal): AsyncGenerator<string> {
  const single = query.services?.length === 1;
  const sources = (await logSources(projectDir, query.services)).map((source) => readSource(source, query, signal));
  for await (const batch of merge(sources)) {
    yield batch.map(({ service, at, text }) => (single ? `${at} ${text}\n` : `${at} ${service} | ${text}\n`)).join("");
  }
}
