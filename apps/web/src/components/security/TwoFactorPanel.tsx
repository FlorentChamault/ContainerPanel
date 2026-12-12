import { useEffect, useState, type FormEvent } from "react";
import { QRCodeSVG } from "qrcode.react";
import type { TwoFactorSetup, TwoFactorStatus } from "@containerpanel/shared";
import { Button, CodeBlock, ErrorText, Field, Input, Loading, Panel, PanelHeader, StatusDot } from "../ui";
import { api, ApiError } from "../../lib/api";

type Step =
  | { id: "idle" }
  | { id: "password"; next: "setup" | "renew" | "disable" }
  | { id: "scan"; setup: TwoFactorSetup }
  | { id: "codes"; codes: string[] };

const PASSWORD_STEP = {
  setup: "Continuer",
  renew: "Créer de nouveaux codes",
  disable: "Désactiver",
} as const;

export default function TwoFactorPanel({ onChange }: { onChange: () => void }) {
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [step, setStep] = useState<Step>({ id: "idle" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => api.get<TwoFactorStatus>("/api/auth/2fa").then(setStatus);
  useEffect(() => {
    refresh().catch(() => setError("Impossible de lire l'état de la double authentification."));
  }, []);

  function goTo(next: Step) {
    setStep(next);
    setPassword("");
    setCode("");
    setError(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      if (step.id === "scan") {
        const { recoveryCodes } = await api.post<{ recoveryCodes: string[] }>("/api/auth/2fa/enable", { code });
        goTo({ id: "codes", codes: recoveryCodes });
      } else if (step.id === "password" && step.next === "setup") {
        goTo({ id: "scan", setup: await api.post<TwoFactorSetup>("/api/auth/2fa/setup", { password }) });
      } else if (step.id === "password" && step.next === "renew") {
        const { recoveryCodes } = await api.post<{ recoveryCodes: string[] }>("/api/auth/2fa/recovery-codes", { password });
        goTo({ id: "codes", codes: recoveryCodes });
      } else {
        await api.post("/api/auth/2fa/disable", { password, code });
        goTo({ id: "idle" });
      }
      await refresh();
      onChange();
    } catch (err) {
      setCode("");
      setError(err instanceof ApiError ? err.message : "L'opération a échoué.");
    } finally {
      setPending(false);
    }
  }

  const codeField = (
    <Field label="Code à 6 chiffres" htmlFor="2fa-code" help={step.id === "password" ? "Ou un code de secours." : undefined}>
      <Input
        id="2fa-code"
        required
        autoFocus={step.id === "scan"}
        autoComplete="one-time-code"
        className="font-mono tracking-widest"
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
    </Field>
  );
  const buttons = (label: string, danger = false) => (
    <div className="flex gap-2">
      <Button type="submit" variant={danger ? "danger" : "primary"} disabled={pending}>
        {pending ? "Vérification…" : label}
      </Button>
      <Button variant="ghost" onClick={() => goTo({ id: "idle" })} disabled={pending}>
        Annuler
      </Button>
    </div>
  );

  return (
    <Panel>
      <PanelHeader
        title="Double authentification"
        actions={status && <StatusDot tone={status.enabled ? "ok" : "warn"}>{status.enabled ? "activée" : "désactivée"}</StatusDot>}
      />
      <div className="space-y-3 p-3.5 text-[13px]">
        {!status && !error && <Loading />}

        {step.id === "idle" && status && !status.enabled && (
          <>
            <p className="max-w-2xl text-slate-400">
              Ce compte peut lancer n'importe quel conteneur : il donne un accès complet au serveur. Avec la double authentification, votre
              mot de passe ne suffit plus, il faut aussi le code affiché par une application sur votre téléphone (Aegis, 2FAS, Google
              Authenticator, 1Password, Bitwarden…).
            </p>
            <Button variant="primary" onClick={() => goTo({ id: "password", next: "setup" })}>
              Activer
            </Button>
          </>
        )}

        {step.id === "idle" && status?.enabled && (
          <>
            <p className="text-slate-400">
              Activée le {new Date(status.enabledAt!).toLocaleDateString()}. Codes de secours restants :{" "}
              <span className={status.recoveryCodesLeft < 3 ? "text-warn" : "text-slate-200"}>{status.recoveryCodesLeft}</span>.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => goTo({ id: "password", next: "renew" })}>Nouveaux codes de secours</Button>
              <Button variant="danger" onClick={() => goTo({ id: "password", next: "disable" })}>
                Désactiver
              </Button>
            </div>
          </>
        )}

        {step.id === "password" && (
          <form onSubmit={submit} className="max-w-sm space-y-3">
            <Field label="Votre mot de passe actuel" htmlFor="2fa-password">
              <Input
                id="2fa-password"
                type="password"
                required
                autoFocus
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            {step.next === "disable" && codeField}
            {step.next === "renew" && <p className="text-xs text-slate-400">Les anciens codes ne fonctionneront plus.</p>}
            {error && <ErrorText>{error}</ErrorText>}
            {buttons(PASSWORD_STEP[step.next], step.next === "disable")}
          </form>
        )}

        {step.id === "scan" && (
          <form onSubmit={submit} className="flex flex-wrap items-start gap-5">
            {/* Fond blanc même en thème sombre : sinon beaucoup d'applications ne lisent pas le QR code. */}
            <div className="rounded-md bg-white p-3">
              <QRCodeSVG value={step.setup.uri} size={168} title="QR code à scanner avec votre application d'authentification" />
            </div>
            <div className="min-w-[260px] max-w-sm flex-1 space-y-3">
              <p className="text-slate-400">Scannez ce QR code avec votre application, puis saisissez le code qu'elle affiche.</p>
              <div>
                <p className="mb-1 text-xs text-slate-400">Impossible de scanner ? Saisissez cette clé :</p>
                <code className="break-all font-mono text-xs">{step.setup.secret.match(/.{4}/g)!.join(" ")}</code>
              </div>
              {codeField}
              {error && <ErrorText>{error}</ErrorText>}
              {buttons("Activer")}
            </div>
          </form>
        )}

        {step.id === "codes" && (
          <div className="max-w-md space-y-3">
            <p>
              <b>Codes de secours.</b> Chacun remplace une fois le code du téléphone, si vous le perdez. Conservez-les hors de ce
              serveur : ils ne seront plus affichés.
            </p>
            <CodeBlock className="columns-2">{step.codes.join("\n")}</CodeBlock>
            <div className="flex gap-2">
              <Button onClick={() => navigator.clipboard.writeText(step.codes.join("\n")).catch(() => setError("Copie refusée par le navigateur."))}>
                Copier
              </Button>
              <Button variant="primary" onClick={() => goTo({ id: "idle" })}>
                Je les ai enregistrés
              </Button>
            </div>
            {error && <ErrorText>{error}</ErrorText>}
          </div>
        )}

        {step.id === "idle" && error && <ErrorText>{error}</ErrorText>}
      </div>
    </Panel>
  );
}
