import { type FormEvent, useEffect, useState } from "react";
import type { ScheduledTask, TaskInput } from "@containerpanel/shared";
import { Button, Checkbox, ErrorText, Field, Input, Segmented, Select, TextArea } from "../ui";
import { api, ApiError } from "../../lib/api";
import { PRESETS } from "./schedule";

export default function TaskForm({
  projectId,
  services,
  task,
  onSaved,
  onCancel,
}: {
  projectId: string;
  services: string[];
  task?: ScheduledTask;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [input, setInput] = useState<TaskInput>(
    () =>
      task ?? {
        name: "",
        service: services[0],
        mode: "exec",
        command: "",
        user: null,
        schedule: "0 3 * * *",
        timeoutMinutes: 60,
        enabled: true,
      },
  );
  const [custom, setCustom] = useState(!PRESETS.some((p) => p.schedule === input.schedule));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (part: Partial<TaskInput>) => setInput((previous) => ({ ...previous, ...part }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    const { name, service, mode, command, user, schedule, timeoutMinutes, enabled } = input;
    const body: TaskInput = { name, service, mode, command, user, schedule, timeoutMinutes, enabled };
    try {
      if (task) await api.put(`/api/projects/${projectId}/tasks/${task.id}`, body);
      else await api.post(`/api/projects/${projectId}/tasks`, body);
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Échec de l'enregistrement.");
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3 border-b border-slate-800 p-3.5">
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Nom" htmlFor="task-name">
          <Input
            id="task-name"
            required
            autoFocus
            maxLength={64}
            placeholder="Nettoyage des sessions"
            value={input.name}
            onChange={(e) => change({ name: e.target.value })}
          />
        </Field>
        <Field label="Service" htmlFor="task-service">
          <Select id="task-service" value={input.service} onChange={(e) => change({ service: e.target.value })}>
            {/* Le service d'une tâche existante a pu être retiré du projet. */}
            {[...new Set([...services, input.service])].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Commande" htmlFor="task-command" help="Exécutée par sh, dans le dossier de travail du conteneur. Ses variables d'environnement sont disponibles.">
        <TextArea
          id="task-command"
          required
          rows={2}
          maxLength={2000}
          spellCheck={false}
          placeholder="php artisan schedule:run"
          value={input.command}
          onChange={(e) => change({ command: e.target.value })}
        />
      </Field>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Fréquence" htmlFor="task-preset">
          <Select
            id="task-preset"
            value={custom ? "" : input.schedule}
            onChange={(e) => {
              setCustom(!e.target.value);
              if (e.target.value) change({ schedule: e.target.value });
            }}
          >
            {PRESETS.map((p) => (
              <option key={p.schedule} value={p.schedule}>
                {p.label}
              </option>
            ))}
            <option value="">Expression cron…</option>
          </Select>
          <Preview schedule={input.schedule} />
        </Field>
        {custom && (
          <Field label="Expression cron" htmlFor="task-schedule" help="Minute, heure, jour du mois, mois, jour de la semaine.">
            <Input
              id="task-schedule"
              required
              maxLength={100}
              spellCheck={false}
              value={input.schedule}
              onChange={(e) => change({ schedule: e.target.value })}
              className="font-mono"
            />
          </Field>
        )}
      </div>
      <details className="text-[13px]" open={input.mode === "run" || input.user !== null}>
        <summary className="cursor-pointer text-xs text-slate-400 hover:text-slate-200">Options</summary>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <Field
            label="Où la lancer"
            help={
              input.mode === "exec"
                ? "Le service doit tourner à l'heure prévue."
                : "Même image, mêmes variables et volumes, retiré à la fin. Marche aussi si le service est arrêté."
            }
          >
            <div>
              <Segmented
                mono={false}
                ariaLabel="Où la lancer"
                options={[
                  { value: "exec", label: "Conteneur en marche" },
                  { value: "run", label: "Conteneur temporaire" },
                ]}
                value={input.mode}
                onChange={(mode) => change({ mode })}
              />
            </div>
          </Field>
          <Field label="Utilisateur (optionnel)" htmlFor="task-user" help="Vide : celui de l'image. Exemple : www-data.">
            <Input
              id="task-user"
              value={input.user ?? ""}
              onChange={(e) => change({ user: e.target.value.trim() || null })}
              className="font-mono"
            />
          </Field>
          <Field label="Durée maximale (minutes)" htmlFor="task-timeout" help="Au-delà, la commande est arrêtée.">
            <Input
              id="task-timeout"
              type="number"
              required
              min={1}
              max={1440}
              value={input.timeoutMinutes || ""}
              onChange={(e) => change({ timeoutMinutes: e.target.valueAsNumber || 0 })}
              className="font-mono"
            />
          </Field>
        </div>
      </details>
      <Checkbox label="Active" checked={input.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
      {error && <ErrorText>{error}</ErrorText>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "Enregistrement…" : task ? "Enregistrer" : "Ajouter"}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={pending}>
          Annuler
        </Button>
      </div>
    </form>
  );
}

/** Prochains passages, calculés par le serveur avec la même règle que l'exécution. */
function Preview({ schedule }: { schedule: string }) {
  const [preview, setPreview] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      api
        .get<{ runs: string[]; timeZone: string }>(`/api/cron/next?${new URLSearchParams({ schedule })}`)
        .then(({ runs, timeZone }) => {
          const format = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short", timeZone });
          return { ok: true, text: `Prochaines : ${runs.map(format).join(" · ")} (heure du serveur, ${timeZone})` };
        })
        .catch((err) => ({ ok: false, text: err instanceof ApiError ? err.message : "Aperçu indisponible." }))
        .then((next) => !cancelled && setPreview(next));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [schedule]);
  return <p className={`min-h-4 text-[11.5px] ${preview?.ok === false ? "text-crit" : "text-slate-400"}`}>{preview?.text}</p>;
}
