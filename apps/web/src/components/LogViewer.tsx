import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Download, Search } from "lucide-react";
import type { LogLine, LogResult } from "@containerpanel/shared";
import { Button, Checkbox, ErrorText, Input, Panel, Select } from "./ui";
import { buttonClasses } from "./ui/Button";
import { api, ApiError } from "../lib/api";

const PERIODS = { last: "Dernières lignes", "15": "15 minutes", "60": "1 heure", "360": "6 heures", "1440": "24 heures", "10080": "7 jours", custom: "Choisir…" };
type Period = keyof typeof PERIODS;

const LIMIT = 1000;
const MAX_SHOWN = 3000;
const LIVE_MS = 3000;
// Relit un peu de ce qu'on a déjà : une ligne peut arriver en retard dans le journal.
const OVERLAP_MS = 5000;
const CONTEXT_MS = 60_000;

const COLORS = ["text-sky-300", "text-violet-300", "text-teal-300", "text-amber-300", "text-pink-300", "text-lime-300", "text-orange-300"];

const lineKey = (l: LogLine) => `${l.at} ${l.service} ${l.text}`;
const at = (ms: number) => new Date(ms).toISOString();

function query(params: Record<string, string | undefined>): string {
  const entries = Object.entries(params).filter((e): e is [string, string] => !!e[1]);
  return new URLSearchParams(entries).toString();
}

/** Logs d'un projet : recherche, période, suivi en direct, export. */
export default function LogViewer({
  projectId,
  services,
  service,
  onService,
}: {
  projectId: string;
  services: string[];
  /** null : tous les services. */
  service: string | null;
  onService: (service: string | null) => void;
}) {
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [errors, setErrors] = useState(false);
  const [period, setPeriod] = useState<Period>("last");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [live, setLive] = useState(true);
  const [focus, setFocus] = useState<LogLine | null>(null);
  const [result, setResult] = useState<LogResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Une frappe ne relance pas une lecture de journal : on attend une pause.
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), 400);
    return () => clearTimeout(timer);
  }, [typed]);

  const range = useCallback((): { since?: string; until?: string } => {
    if (period === "last") return {};
    if (period === "custom") return { since: from && at(Date.parse(from)), until: to && at(Date.parse(to)) };
    return { since: at(Date.now() - Number(period) * 60_000) };
  }, [period, from, to]);

  const filters = useMemo(() => ({ services: service ?? undefined, q, errors: errors ? "true" : undefined }), [service, q, errors]);
  const canFollow = !focus && !(period === "custom" && to);
  const following = live && canFollow;

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const read = (params: Record<string, string | undefined>) =>
      api.get<LogResult>(`/api/projects/${projectId}/logs?${query({ limit: String(LIMIT), ...params })}`);

    async function follow(previous: LogResult) {
      let next = previous;
      try {
        const fresh = await read({ ...filters, since: at(Date.parse(previous.readAt) - OVERLAP_MS) });
        const known = new Set(previous.lines.slice(-LIMIT).map(lineKey));
        const added = fresh.lines.filter((l) => !known.has(lineKey(l)));
        next = {
          ...previous,
          readAt: fresh.readAt,
          matched: previous.matched + added.length,
          lines: added.length > 0 ? [...previous.lines, ...added].slice(-MAX_SHOWN) : previous.lines,
        };
        if (!cancelled) {
          setResult(next);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(message(err));
      }
      if (!cancelled) timer = setTimeout(() => follow(next), LIVE_MS);
    }

    async function start() {
      setLoading(true);
      try {
        let first: LogResult;
        if (focus) {
          const center = Date.parse(focus.at);
          const around = (ms: number) => read({ services: service ?? undefined, since: at(center - ms), until: at(center + ms), limit: "5000" });
          first = await around(CONTEXT_MS);
          // Service très bavard : la ligne cherchée est sortie de ce qui est renvoyé.
          if (!first.lines.some((l) => lineKey(l) === lineKey(focus))) first = await around(2000);
        } else {
          first = await read({ ...filters, ...range() });
        }
        if (cancelled) return;
        setResult(first);
        setError(null);
        if (following) timer = setTimeout(() => follow(first), LIVE_MS);
      } catch (err) {
        if (!cancelled) {
          setResult(null);
          setError(message(err));
        }
      }
      if (!cancelled) setLoading(false);
    }
    void start();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [projectId, service, filters, range, focus, following]);

  // Reste en bas tant que le lecteur n'est pas remonté.
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const focused = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (focus) focused.current?.scrollIntoView({ block: "center" });
    else if (box.current && atBottom.current) box.current.scrollTop = box.current.scrollHeight;
  }, [result, focus]);

  const words = useMemo(
    () => (focus ? [] : q.toLowerCase().split(/\s+/).filter((w) => w && !(w.length > 1 && w.startsWith("-")))),
    [q, focus],
  );
  const lines = result?.lines ?? [];
  const filtered = !!q || errors || period !== "last";

  return (
    <Panel>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-800 px-3.5 py-2.5">
        <Select aria-label="Service" value={service ?? ""} onChange={(e) => onService(e.target.value || null)} className="!w-auto">
          <option value="">Tous les services</option>
          {services.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </Select>
        <div className="relative min-w-52 flex-1">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" aria-hidden />
          <Input
            type="search"
            aria-label="Rechercher dans les logs"
            placeholder="Rechercher : timeout -healthcheck"
            title="Les mots doivent tous être dans la ligne ; « -mot » l'exclut."
            value={typed}
            onChange={(e) => {
              setFocus(null);
              setTyped(e.target.value);
            }}
            maxLength={200}
            className="!pl-7"
          />
        </div>
        <Select
          aria-label="Période"
          value={period}
          onChange={(e) => {
            setFocus(null);
            setPeriod(e.target.value as Period);
          }}
          className="!w-auto"
        >
          {Object.entries(PERIODS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
        <Checkbox
          label="Erreurs"
          title="Lignes qui ressemblent à une erreur : error, fatal, exception, HTTP 5xx…"
          checked={errors}
          onChange={(e) => {
            setFocus(null);
            setErrors(e.target.checked);
          }}
        />
        <Checkbox label="En direct" checked={following} disabled={!canFollow} onChange={(e) => setLive(e.target.checked)} />
        <a
          href={`/api/projects/${projectId}/logs/export?${query({ ...filters, ...range() })}`}
          className={buttonClasses("secondary", "sm")}
          title="Tout le journal correspondant aux filtres, sans limite de lignes"
          download
        >
          <Download size={13} />
          Exporter
        </a>
        {period === "custom" && (
          <div className="flex w-full flex-wrap items-center gap-2 text-xs text-slate-400">
            Du
            <Input type="datetime-local" aria-label="Début" value={from} onChange={(e) => setFrom(e.target.value)} className="!w-auto" />
            au
            <Input type="datetime-local" aria-label="Fin" value={to} onChange={(e) => setTo(e.target.value)} className="!w-auto" />
          </div>
        )}
      </div>

      {error && (
        <div className="px-3.5 py-2.5">
          <ErrorText>{error}</ErrorText>
        </div>
      )}
      {focus && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-3.5 py-2 text-xs text-slate-400">
          <span>Autour du {new Date(focus.at).toLocaleString()}, sans filtre.</span>
          <Button size="sm" onClick={() => setFocus(null)}>
            Retour aux résultats
          </Button>
        </div>
      )}
      <div
        ref={box}
        onScroll={({ currentTarget: el }) => (atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40)}
        aria-busy={loading}
        className={`h-[60vh] overflow-auto bg-slate-950 py-2 font-mono text-[11.5px] leading-relaxed text-slate-300 ${loading ? "opacity-60" : ""}`}
      >
        {lines.length === 0 && (
          <p className="px-3.5 text-slate-500">{loading ? "Lecture…" : filtered ? "Aucune ligne ne correspond." : "Aucun log pour le moment."}</p>
        )}
        {lines.map((line) => {
          const target = focus !== null && lineKey(line) === lineKey(focus);
          return (
            <div
              key={lineKey(line)}
              ref={target ? focused : undefined}
              className={`group flex gap-3 px-3.5 ${target ? "bg-accent/15" : "hover:bg-row-hover"}`}
            >
              <button
                type="button"
                disabled={focus !== null}
                onClick={() => {
                  atBottom.current = false;
                  setFocus(line);
                }}
                title={`${line.at}\nVoir les lignes autour`}
                className="shrink-0 self-start whitespace-nowrap text-slate-500 enabled:group-hover:text-accent"
              >
                {shortDate(line.at)}
              </button>
              {service === null && services.length > 1 && (
                <span className={`w-24 shrink-0 truncate ${COLORS[Math.max(0, services.indexOf(line.service)) % COLORS.length]}`} title={line.service}>
                  {line.service}
                </span>
              )}
              <span className="min-w-0 whitespace-pre-wrap break-words">{highlight(line.text, words)}</span>
            </div>
          );
        })}
      </div>
      <p className="border-t border-slate-800 px-3.5 py-2 text-xs text-slate-400 empty:hidden">
        {result && !focus && filtered && `${result.matched.toLocaleString()} ligne${result.matched > 1 ? "s" : ""} trouvée${result.matched > 1 ? "s" : ""}`}
        {result && !focus && filtered && result.matched > lines.length && `, les ${lines.length.toLocaleString()} dernières affichées`}
        {result && !focus && filtered && ". "}
        {result?.incomplete && (
          <span className="text-warn">Journal trop volumineux : seule une partie a été parcourue. Choisissez une période plus courte, ou exportez. </span>
        )}
        {!focus && "Cliquez sur l'heure d'une ligne pour voir ce qui l'entoure."}
      </p>
    </Panel>
  );
}

const message = (err: unknown) => (err instanceof ApiError ? err.message : "Impossible de lire les logs.");

const today = () => new Date().toDateString();
function shortDate(iso: string): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString(undefined, { hour12: false });
  return date.toDateString() === today() ? time : `${date.toLocaleDateString(undefined, { day: "2-digit", month: "2-digit" })} ${time}`;
}

function highlight(text: string, words: string[]): ReactNode {
  if (words.length === 0) return text;
  const pattern = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return text.split(pattern).map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="rounded-sm bg-warn/30 text-slate-100">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}
