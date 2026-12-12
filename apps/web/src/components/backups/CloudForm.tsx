import { type FormEvent, useState } from "react";
import { CLOUD_PROVIDERS, CLOUD_REDIRECT_PATH, type CloudProvider, type StartCloudDestinationInput } from "@containerpanel/shared";
import CopyBlock from "../CopyBlock";
import { Button, ErrorText, Field, Input } from "../ui";
import { api, ApiError } from "../../lib/api";

const CONSOLES: Record<CloudProvider, { url: string; steps: string[]; id: string; secret: string }> = {
  drive: {
    url: "https://console.cloud.google.com/auth/clients",
    id: "ID client",
    secret: "Code secret du client",
    steps: [
      "Dans un projet Google Cloud, activez l'API Google Drive.",
      "Écran de consentement : type « Externe », puis passez l'application « En production ». En mode « Test », Google coupe l'accès au bout de 7 jours.",
      "Créez un client OAuth de type « Application Web » avec l'adresse de redirection ci-dessous.",
    ],
  },
  dropbox: {
    url: "https://www.dropbox.com/developers/apps",
    id: "App key",
    secret: "App secret",
    steps: [
      "Créez une application « Scoped access », accès « App folder » : elle ne verra que son propre dossier.",
      "Onglet Permissions : cochez account_info.read, files.metadata.read, files.metadata.write, files.content.read et files.content.write, puis « Submit ».",
      "Onglet Settings : ajoutez l'adresse de redirection ci-dessous.",
    ],
  },
};

/** Connexion par le site du fournisseur, qui ramène ensuite sur cette page. */
export default function CloudForm({ provider, onCancel }: { provider: CloudProvider; onCancel: () => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { label } = CLOUD_PROVIDERS[provider];
  const { url, steps, id, secret } = CONSOLES[provider];
  // Google et Dropbox refusent une adresse en http, sauf localhost.
  const insecure = window.location.protocol !== "https:" && window.location.hostname !== "localhost";

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const body: StartCloudDestinationInput = {
      origin: window.location.origin,
      provider,
      name: text("name"),
      clientId: text("clientId"),
      clientSecret: text("clientSecret"),
      folder: text("folder"),
      password: text("password") || undefined,
    };
    setPending(true);
    setError(null);
    try {
      const started = await api.post<{ url: string }>("/api/backups/destinations/cloud", body);
      window.location.assign(started.url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Échec de la connexion.");
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      {insecure && (
        <p className="text-xs text-warn">
          Ouvrez le panel par son domaine en HTTPS : {label} refuse de renvoyer vers une adresse en http.
        </p>
      )}
      <div className="space-y-2 rounded-md border border-slate-800 bg-slate-950/40 p-3 text-xs text-slate-400">
        <p>
          À faire une fois, dans{" "}
          <a href={url} target="_blank" rel="noreferrer" className="text-accent hover:underline">
            la console {provider === "drive" ? "Google Cloud" : "Dropbox"}
          </a>{" "}
          : le panel se connecte avec votre propre application, personne d'autre n'a accès à vos fichiers.
        </p>
        <ol className="list-decimal space-y-1 pl-4">
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <CopyBlock label="Adresse de redirection" value={window.location.origin + CLOUD_REDIRECT_PATH} />
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Field label="Nom" htmlFor="cloud-name">
          <Input id="cloud-name" name="name" required maxLength={64} defaultValue={label} />
        </Field>
        <Field
          label="Dossier"
          htmlFor="cloud-folder"
          help={provider === "drive" ? "Créé à la racine de votre Drive." : "Créé dans le dossier de l'application."}
        >
          <Input id="cloud-folder" name="folder" required maxLength={63} defaultValue="ContainerPanel" className="font-mono" />
        </Field>
        <Field label={id} htmlFor="cloud-id">
          <Input id="cloud-id" name="clientId" required autoComplete="off" className="font-mono" />
        </Field>
        <Field label={secret} htmlFor="cloud-secret">
          <Input id="cloud-secret" name="clientSecret" type="password" required autoComplete="new-password" className="font-mono" />
        </Field>
        <Field
          label="Mot de passe du dépôt (optionnel)"
          htmlFor="cloud-password"
          help="Seulement pour reprendre un dépôt existant. Sinon, il est généré."
        >
          <Input id="cloud-password" name="password" type="password" autoComplete="new-password" className="font-mono" />
        </Field>
      </div>
      {error && <ErrorText>{error}</ErrorText>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "Redirection…" : `Se connecter à ${label}`}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={pending}>
          Annuler
        </Button>
      </div>
    </form>
  );
}
