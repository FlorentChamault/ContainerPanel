import { type FormEvent, type ReactNode, useState } from "react";
import type { CreateNotificationChannelInput, EventLevel, NotificationChannelType, NotificationOverview } from "@containerpanel/shared";
import { Button, ErrorText, Field, Input, Segmented, Select } from "../ui";
import { api, ApiError } from "../../lib/api";
import { CHANNEL_TYPES, LEVELS } from "./shared";

const HELP: Record<NotificationChannelType, ReactNode> = {
  discord: "Dans Discord : paramètres du salon > Intégrations > Webhooks > Nouveau webhook > Copier l'URL.",
  slack: "Dans Slack : créez une application sur api.slack.com/apps, activez « Incoming Webhooks », puis copiez l'URL du webhook.",
  telegram: (
    <>
      Créez un bot avec @BotFather et copiez son jeton, puis envoyez un premier message au bot (un bot ne peut pas écrire en premier).
      L'identifiant de conversation est le nombre <code className="font-mono">chat.id</code> affiché par{" "}
      <code className="font-mono">https://api.telegram.org/bot&lt;jeton&gt;/getUpdates</code>.
    </>
  ),
  ntfy: "Installez l'application ntfy et abonnez-vous au même sujet. Sur ntfy.sh, quiconque connaît le nom du sujet peut le lire : choisissez-en un impossible à deviner.",
};

export default function ChannelForm({ onSaved, onCancel }: { onSaved: (overview: NotificationOverview) => void; onCancel: () => void }) {
  const [type, setType] = useState<NotificationChannelType>("discord");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const common = { name: text("name"), minLevel: text("minLevel") as EventLevel };
    const body: CreateNotificationChannelInput =
      type === "telegram"
        ? { type, ...common, botToken: text("botToken"), chatId: text("chatId") }
        : type === "ntfy"
          ? { type, ...common, url: text("url"), token: text("token") || undefined }
          : { type, ...common, url: text("url") };
    setPending(true);
    setError(null);
    try {
      onSaved(await api.post<NotificationOverview>("/api/notifications", body));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Échec de l'ajout du canal.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3 border-b border-slate-800 p-3.5">
      <Segmented
        mono={false}
        ariaLabel="Service"
        options={Object.entries(CHANNEL_TYPES).map(([value, label]) => ({ value: value as NotificationChannelType, label }))}
        value={type}
        onChange={(t) => [setType(t), setError(null)]}
      />
      <p className="max-w-3xl text-xs text-slate-400">{HELP[type]}</p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Field label="Nom" htmlFor="channel-name">
          <Input id="channel-name" name="name" required maxLength={64} placeholder="Mon téléphone" />
        </Field>
        <Field label="Recevoir" htmlFor="channel-level">
          <Select id="channel-level" name="minLevel" defaultValue="info">
            {Object.entries(LEVELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        {type === "telegram" ? (
          <>
            <Field label="Jeton du bot" htmlFor="channel-bot">
              <Input id="channel-bot" name="botToken" type="password" required autoComplete="off" className="font-mono" />
            </Field>
            <Field label="Identifiant de conversation" htmlFor="channel-chat">
              <Input id="channel-chat" name="chatId" required placeholder="123456789" className="font-mono" />
            </Field>
          </>
        ) : (
          <Field label={type === "ntfy" ? "Adresse du sujet" : "URL du webhook"} htmlFor="channel-url">
            <Input
              key={type}
              id="channel-url"
              name="url"
              type="url"
              required
              autoComplete="off"
              placeholder={{ discord: "https://discord.com/api/webhooks/…", slack: "https://hooks.slack.com/services/…", ntfy: "https://ntfy.sh/mon-sujet-secret" }[type]}
              className="font-mono"
            />
          </Field>
        )}
        {type === "ntfy" && (
          <Field label="Jeton d'accès (optionnel)" htmlFor="channel-token" help="Pour un sujet protégé.">
            <Input id="channel-token" name="token" type="password" autoComplete="off" className="font-mono" />
          </Field>
        )}
      </div>
      {error && <ErrorText>{error}</ErrorText>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "Envoi du test…" : "Tester et ajouter"}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={pending}>
          Annuler
        </Button>
      </div>
    </form>
  );
}
