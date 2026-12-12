import { type FormEvent, useState } from "react";
import { CLOUD_PROVIDERS, type BackupDestination, type CreateBackupDestinationInput } from "@containerpanel/shared";
import { Button, ErrorText, Field, Input, Segmented, Select } from "../ui";
import { api, ApiError } from "../../lib/api";
import CloudForm from "./CloudForm";

const PROVIDERS = {
  r2: { label: "Cloudflare R2", endpoint: "https://<ID-de-compte>.r2.cloudflarestorage.com", region: "auto" },
  b2: { label: "Backblaze B2", endpoint: "https://s3.us-west-004.backblazeb2.com", region: "us-west-004" },
  scaleway: { label: "Scaleway", endpoint: "https://s3.fr-par.scw.cloud", region: "fr-par" },
  aws: { label: "AWS S3", endpoint: "https://s3.eu-west-3.amazonaws.com", region: "eu-west-3" },
  other: { label: "Autre (compatible S3)", endpoint: "https://", region: "" },
} as const;
type Provider = keyof typeof PROVIDERS;

export default function DestinationForm({
  onCreated,
  onCancel,
}: {
  onCreated: (destination: BackupDestination, password: string) => void;
  onCancel: () => void;
}) {
  const [type, setType] = useState<"s3" | "drive" | "dropbox" | "local">("s3");
  const [provider, setProvider] = useState<Provider>("r2");
  const [endpoint, setEndpoint] = useState<string>(PROVIDERS.r2.endpoint);
  const [region, setRegion] = useState<string>(PROVIDERS.r2.region);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function chooseProvider(p: Provider) {
    setProvider(p);
    setEndpoint(PROVIDERS[p].endpoint);
    setRegion(PROVIDERS[p].region);
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const common = { name: text("name"), password: text("password") || undefined };
    const body: CreateBackupDestinationInput =
      type === "local"
        ? { type, ...common, path: text("path") || undefined }
        : {
            type: "s3",
            ...common,
            endpoint: endpoint.trim().replace(/\/+$/, ""),
            region: region.trim() || undefined,
            bucket: text("bucket"),
            prefix: text("prefix") || undefined,
            accessKeyId: text("accessKeyId"),
            secretAccessKey: text("secretAccessKey"),
          };
    setPending(true);
    setError(null);
    try {
      const created = await api.post<{ destination: BackupDestination; password: string }>("/api/backups/destinations", body);
      onCreated(created.destination, created.password);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Échec de l'ajout de la destination.");
    } finally {
      setPending(false);
    }
  }

  const cloud = type === "drive" || type === "dropbox";
  return (
    <div className="space-y-3 border-b border-slate-800 p-3.5">
      <Segmented
        mono={false}
        ariaLabel="Type de destination"
        options={[
          { value: "s3", label: "Stockage S3" },
          { value: "drive", label: CLOUD_PROVIDERS.drive.label },
          { value: "dropbox", label: CLOUD_PROVIDERS.dropbox.label },
          { value: "local", label: "Dossier du serveur" },
        ]}
        value={type}
        onChange={setType}
      />
      {cloud ? (
        <CloudForm key={type} provider={type} onCancel={onCancel} />
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Field label="Nom" htmlFor="dest-name">
              <Input id="dest-name" name="name" required maxLength={64} placeholder={type === "s3" ? "R2" : "Disque local"} />
            </Field>
            {type === "local" ? (
              <Field
                label="Dossier (optionnel)"
                htmlFor="dest-path"
                help="Vide : data/restic/repo, sur le disque du panel. Pour un autre disque, le dossier doit déjà exister."
              >
                <Input id="dest-path" name="path" placeholder="/mnt/sauvegardes" pattern="/.+" className="font-mono" />
              </Field>
            ) : (
              <>
                <Field label="Fournisseur" htmlFor="dest-provider">
                  <Select id="dest-provider" value={provider} onChange={(e) => chooseProvider(e.target.value as Provider)}>
                    {Object.entries(PROVIDERS).map(([id, p]) => (
                      <option key={id} value={id}>
                        {p.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Endpoint" htmlFor="dest-endpoint">
                  <Input id="dest-endpoint" required value={endpoint} onChange={(e) => setEndpoint(e.target.value)} className="font-mono" />
                </Field>
                <Field label="Région" htmlFor="dest-region">
                  <Input id="dest-region" value={region} onChange={(e) => setRegion(e.target.value)} className="font-mono" />
                </Field>
                <Field label="Bucket" htmlFor="dest-bucket" help="De préférence dédié aux sauvegardes.">
                  <Input id="dest-bucket" name="bucket" required className="font-mono" />
                </Field>
                <Field label="Préfixe (optionnel)" htmlFor="dest-prefix">
                  <Input id="dest-prefix" name="prefix" placeholder="mon-serveur" className="font-mono" />
                </Field>
                <Field label="Access key ID" htmlFor="dest-key">
                  <Input id="dest-key" name="accessKeyId" required autoComplete="off" className="font-mono" />
                </Field>
                <Field label="Secret access key" htmlFor="dest-secret">
                  <Input id="dest-secret" name="secretAccessKey" type="password" required autoComplete="new-password" className="font-mono" />
                </Field>
              </>
            )}
            <Field
              label="Mot de passe du dépôt (optionnel)"
              htmlFor="dest-password"
              help="Seulement pour reprendre un dépôt existant. Sinon, il est généré."
            >
              <Input id="dest-password" name="password" type="password" autoComplete="new-password" className="font-mono" />
            </Field>
          </div>
          {error && <ErrorText>{error}</ErrorText>}
          <div className="flex gap-2">
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? "Connexion…" : "Ajouter"}
            </Button>
            <Button variant="ghost" onClick={onCancel} disabled={pending}>
              Annuler
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
