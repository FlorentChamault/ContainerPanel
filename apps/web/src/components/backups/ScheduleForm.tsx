import { type FormEvent, useState } from "react";
import type { BackupFrequency, BackupOverview, BackupSettings } from "@containerpanel/shared";
import { Button, Checkbox, ErrorText, Field, Input, Select } from "../ui";
import { api, ApiError } from "../../lib/api";

const FREQUENCIES: Record<BackupFrequency, string> = {
  every6h: "Toutes les 6 heures",
  every12h: "Toutes les 12 heures",
  daily: "Tous les jours",
  weekly: "Toutes les semaines",
};
const WEEKDAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const KEEP: { key: "keepLast" | "keepDaily" | "keepWeekly" | "keepMonthly"; label: string }[] = [
  { key: "keepLast", label: "Dernières" },
  { key: "keepDaily", label: "Quotidiennes" },
  { key: "keepWeekly", label: "Hebdomadaires" },
  { key: "keepMonthly", label: "Mensuelles" },
];
const pad = (n: number) => String(n).padStart(2, "0");

export default function ScheduleForm({ initial, onSaved }: { initial: BackupSettings; onSaved: (o: BackupOverview) => void }) {
  const [settings, setSettings] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function change(values: Partial<BackupSettings>) {
    setSettings((s) => ({ ...s, ...values }));
    setSaved(false);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      onSaved(await api.put<BackupOverview>("/api/backups/settings", settings));
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Échec de l'enregistrement.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3.5 p-3.5">
      <Checkbox label="Sauvegarder automatiquement" checked={settings.enabled} onChange={(e) => change({ enabled: e.target.checked })} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Fréquence" htmlFor="sched-frequency">
          <Select
            id="sched-frequency"
            value={settings.frequency}
            onChange={(e) => change({ frequency: e.target.value as BackupFrequency })}
          >
            {Object.entries(FREQUENCIES).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        {settings.frequency === "weekly" && (
          <Field label="Jour" htmlFor="sched-weekday">
            <Select id="sched-weekday" value={settings.weekday} onChange={(e) => change({ weekday: Number(e.target.value) })}>
              {WEEKDAYS.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label={settings.frequency.startsWith("every") ? "À partir de" : "Heure"} htmlFor="sched-time" help="Heure du serveur">
          <Input
            id="sched-time"
            type="time"
            required
            value={`${pad(settings.hour)}:${pad(settings.minute)}`}
            onChange={(e) => {
              const [hour, minute] = e.target.value.split(":").map(Number);
              if (Number.isInteger(hour) && Number.isInteger(minute)) change({ hour, minute });
            }}
            className="font-mono"
          />
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1 text-xs text-slate-400">Nombre de sauvegardes à conserver, par projet</legend>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {KEEP.map(({ key, label }) => (
            <Field key={key} label={label} htmlFor={`sched-${key}`}>
              <Input
                id={`sched-${key}`}
                type="number"
                min={0}
                max={1000}
                required
                value={settings[key]}
                onChange={(e) => change({ [key]: Math.trunc(Number(e.target.value)) })}
                className="font-mono"
              />
            </Field>
          ))}
        </div>
      </fieldset>
      <Checkbox
        label="Inclure le panel lui-même (base, .env, Caddyfile, clé SSH)"
        checked={settings.includePanel}
        onChange={(e) => change({ includePanel: e.target.checked })}
      />
      {error && <ErrorText>{error}</ErrorText>}
      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "Enregistrement…" : "Enregistrer"}
        </Button>
        {saved && <span className="text-xs text-ok">Enregistré.</span>}
      </div>
    </form>
  );
}
