import { type FormEvent, useState } from "react";
import type { StorageSettings } from "@containerpanel/shared";
import { Button, Checkbox, ErrorText, Field, Input } from "../ui";
import { api, ApiError } from "../../lib/api";

export default function StorageSettingsForm({ initial, onSaved }: { initial: StorageSettings; onSaved: (settings: StorageSettings) => void }) {
  const [settings, setSettings] = useState(initial);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function change(part: Partial<StorageSettings>) {
    setSaved(false);
    setSettings({ ...settings, ...part });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      onSaved(await api.put<StorageSettings>("/api/system/storage/settings", settings));
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Échec de l'enregistrement.");
    } finally {
      setPending(false);
    }
  }

  const percent = (key: "warningPercent" | "criticalPercent", label: string, help: string) => (
    <Field label={label} htmlFor={key} help={help}>
      <Input
        id={key}
        type="number"
        required
        min={50}
        max={99}
        value={settings[key] || ""}
        onChange={(e) => change({ [key]: e.target.valueAsNumber || 0 })}
        className="font-mono"
      />
    </Field>
  );

  return (
    <form onSubmit={submit} className="space-y-3.5 p-3.5">
      <div className="grid gap-3 md:grid-cols-2">
        {percent("warningPercent", "Avertissement à (% du disque)", "Event, notification et e-mail, une seule fois par dépassement.")}
        {percent("criticalPercent", "Critique à (% du disque)", "Même chose, au niveau critique.")}
      </div>
      <div className="space-y-2.5">
        <Checkbox
          label="Nettoyer automatiquement chaque nuit, et dès qu'un seuil est dépassé"
          checked={settings.autoClean}
          onChange={(e) => change({ autoClean: e.target.checked })}
        />
        <p className="max-w-2xl text-[11.5px] text-slate-400">
          Retire les images laissées par d'anciens builds et le cache de build ancien. Jamais un volume ni un conteneur : ceux-là ne se
          suppriment qu'à la main, ci-dessus.
        </p>
        {settings.autoClean && (
          <div className="space-y-3 border-l border-slate-800 pl-3.5">
            <Checkbox
              label="Aussi les images nommées dont rien ne se sert"
              checked={settings.unusedImages}
              onChange={(e) => change({ unusedImages: e.target.checked })}
            />
            <div className="max-w-xs">
              <Field label="Garder ce qui a moins de (jours)" htmlFor="keepDays" help="Vaut pour le cache de build et les images nommées.">
                <Input
                  id="keepDays"
                  type="number"
                  required
                  min={1}
                  max={365}
                  value={settings.keepDays || ""}
                  onChange={(e) => change({ keepDays: e.target.valueAsNumber || 0 })}
                  className="font-mono"
                />
              </Field>
            </div>
          </div>
        )}
      </div>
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
