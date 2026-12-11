import { useEffect, useRef, useState } from "react";
import { Download, RefreshCw, RotateCw } from "lucide-react";
import type { UpdateInfo, UpdateRunState } from "@containerpanel/shared";
import { Button, CodeBlock, ErrorText, Loading, PageHeader, Panel, PanelHeader, StatusDot, type StatusTone } from "../../components/ui";
import { api, ApiError } from "../../lib/api";

const POLL_IDLE_MS = 60_000;
const POLL_ACTIVE_MS = 2_000;

const RUN_STATE: Record<UpdateRunState, { tone: StatusTone; label: string }> = {
  running: { tone: "warn", label: "en cours" },
  success: { tone: "ok", label: "réussie" },
  up_to_date: { tone: "ok", label: "déjà à jour" },
  failed: { tone: "crit", label: "échouée, rien n'a changé" },
  rolled_back: { tone: "warn", label: "annulée, version précédente restaurée" },
  rollback_failed: { tone: "crit", label: "échec critique" },
};

function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : "—";
}

export default function AdminUpdates() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [requesting, setRequesting] = useState(false);
  // Le panel redémarre pendant la mise à jour : les requêtes échouent un moment, ce n'est pas une erreur.
  const [unreachable, setUnreachable] = useState(false);
  // Les sessions vivent en mémoire côté API : le redémarrage de fin de mise à jour déconnecte.
  const [sessionExpired, setSessionExpired] = useState(false);
  // Version du code JavaScript chargé dans cet onglet (le bundle ne change qu'au rechargement de la page).
  const loadedVersion = useRef<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  const active = (!!info?.pending || unreachable) && !sessionExpired;

  async function load(): Promise<UpdateInfo | null> {
    try {
      const next = await api.get<UpdateInfo>("/api/system/update");
      loadedVersion.current ??= next.currentVersion;
      setInfo(next);
      setUnreachable(false);
      return next;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setSessionExpired(true);
      else setUnreachable(true);
      return null;
    }
  }

  useEffect(() => {
    load().then((first) => {
      // Juste après un redémarrage (une mise à jour, par exemple), l'API n'a pas encore vérifié.
      if (first?.checkEnabled && !first.checkedAt) void check();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const timer = setInterval(load, active ? POLL_ACTIVE_MS : POLL_IDLE_MS);
    return () => clearInterval(timer);
  }, [active]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [info?.logTail]);

  async function check() {
    setError(null);
    setChecking(true);
    try {
      setInfo(await api.post<UpdateInfo>("/api/system/update/check"));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Échec de la vérification.");
    } finally {
      setChecking(false);
    }
  }

  async function startUpdate() {
    if (!info?.latestVersion) return;
    if (
      !confirm(
        `Mettre à jour ContainerPanel de v${info.currentVersion} vers ${info.latestVersion} ?\n\n` +
          "Le panel sera indisponible pendant environ une minute (compilation puis redémarrage). Les conteneurs des projets ne sont pas touchés. " +
          "La base est sauvegardée avant, et la version actuelle est remise en place automatiquement si la nouvelle ne démarre pas.",
      )
    )
      return;
    setError(null);
    setRequesting(true);
    try {
      setInfo(await api.post<UpdateInfo>("/api/system/update"));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Impossible de lancer la mise à jour.");
    } finally {
      setRequesting(false);
    }
  }

  if (sessionExpired) {
    return (
      <div>
        <PageHeader title="Mises à jour" />
        <Panel className="flex flex-wrap items-center justify-between gap-3 p-3.5">
          <span className="text-slate-300">
            Le panel a redémarré et votre session a expiré. Reconnectez-vous pour voir le résultat de la mise à jour.
          </span>
          <Button variant="primary" onClick={() => window.location.reload()}>
            Se reconnecter
          </Button>
        </Panel>
      </div>
    );
  }

  if (!info) {
    return (
      <div>
        <PageHeader title="Mises à jour" />
        {unreachable ? <ErrorText>Impossible de joindre l'API.</ErrorText> : <Loading />}
      </div>
    );
  }

  const run = info.run;
  const runMeta = run ? RUN_STATE[run.state] : null;
  const needsReload = !!loadedVersion.current && loadedVersion.current !== info.currentVersion;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Mises à jour"
        actions={
          <Button onClick={check} disabled={checking || !info.checkEnabled} title="git ls-remote --tags origin">
            <RefreshCw size={13} className={checking ? "animate-spin" : ""} />
            {checking ? "Vérification…" : "Vérifier maintenant"}
          </Button>
        }
      />

      {error && <ErrorText>{error}</ErrorText>}

      {needsReload && (
        <Panel className="flex flex-wrap items-center justify-between gap-3 border-ok/40 p-3.5">
          <span className="text-ok">ContainerPanel est passé en v{info.currentVersion}. Rechargez la page pour utiliser la nouvelle interface.</span>
          <Button variant="primary" onClick={() => window.location.reload()}>
            <RotateCw size={13} /> Recharger
          </Button>
        </Panel>
      )}

      <Panel>
        <div className="grid grid-cols-1 sm:grid-cols-3">
          <div className="border-b border-slate-800 px-3.5 py-3 sm:border-b-0 sm:border-r">
            <div className="text-2xs uppercase tracking-wider text-slate-500">Version installée</div>
            <div className="mt-0.5 font-mono text-[15px]">v{info.currentVersion}</div>
            <div className="font-mono text-[11px] text-slate-500">schéma de base v{info.schemaVersion}</div>
          </div>
          <div className="border-b border-slate-800 px-3.5 py-3 sm:border-b-0 sm:border-r">
            <div className="text-2xs uppercase tracking-wider text-slate-500">Dernière version publiée</div>
            <div className={`mt-0.5 font-mono text-[15px] ${info.updateAvailable ? "text-accent" : ""}`}>{info.latestVersion ?? "—"}</div>
            <div className="text-[11px]">
              {!info.checkEnabled ? (
                <span className="text-slate-500">vérification désactivée</span>
              ) : info.updateAvailable ? (
                <span className="text-accent">mise à jour disponible</span>
              ) : info.latestVersion ? (
                <StatusDot tone="ok">à jour</StatusDot>
              ) : null}
            </div>
          </div>
          <div className="px-3.5 py-3">
            <div className="text-2xs uppercase tracking-wider text-slate-500">Dernière vérification</div>
            <div className="mt-0.5 font-mono text-[13px]">{formatDate(info.checkedAt)}</div>
            <div className="text-[11px] text-slate-500">{info.checkEnabled ? "automatique toutes les quelques heures" : "UPDATE_CHECK=false dans .env"}</div>
          </div>
        </div>

        {info.checkError && (
          <div className="border-t border-slate-800 px-3.5 py-2.5 text-xs text-crit">
            {info.checkError}
            <div className="mt-1 text-slate-400">
              L'utilisateur du service doit pouvoir lire l'origin du dépôt (dépôt public en HTTPS, ou clé de déploiement).
            </div>
          </div>
        )}

        {info.updateAvailable && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 px-3.5 py-3">
            {info.triggerInstalled ? (
              <span className="text-xs text-slate-400">
                Compilation sur le serveur puis redémarrage du panel (environ une minute). Les conteneurs des projets continuent de tourner.
              </span>
            ) : (
              <span className="text-xs text-warn">
                Le déclencheur de mise à jour n'est pas installé sur ce serveur : mettez à jour en ligne de commande (voir ci-dessous) ou relancez
                install.sh.
              </span>
            )}
            <Button variant="primary" onClick={startUpdate} disabled={!info.triggerInstalled || info.pending || requesting}>
              <Download size={13} />
              {info.pending ? "Mise à jour en cours…" : `Mettre à jour vers ${info.latestVersion}`}
            </Button>
          </div>
        )}
      </Panel>

      {(run || info.pending) && (
        <Panel>
          <PanelHeader
            title="Dernière exécution"
            actions={
              unreachable ? (
                <StatusDot tone="warn" pulse>
                  redémarrage du panel…
                </StatusDot>
              ) : info.pending && (!run || run.state !== "running") ? (
                <StatusDot tone="warn" pulse>
                  démarrage…
                </StatusDot>
              ) : runMeta ? (
                <StatusDot tone={runMeta.tone} pulse={run?.state === "running"}>
                  {runMeta.label}
                </StatusDot>
              ) : null
            }
          />
          {run && (
            <div className="space-y-1 px-3.5 py-3 text-xs">
              <div className="font-mono text-slate-400">
                {run.from} → {run.to ?? "?"} · {formatDate(run.startedAt)}
                {run.finishedAt && ` → ${new Date(run.finishedAt).toLocaleTimeString()}`}
              </div>
              <div className={runMeta?.tone === "crit" ? "text-crit" : "text-slate-300"}>{run.message}</div>
            </div>
          )}
          {info.logTail && (
            <div className="px-3.5 pb-3.5">
              <div ref={logRef} className="max-h-[360px] overflow-y-auto rounded-md">
                <CodeBlock>{info.logTail}</CodeBlock>
              </div>
            </div>
          )}
        </Panel>
      )}

      <Panel>
        <PanelHeader title="En ligne de commande" />
        <div className="space-y-2 px-3.5 py-3 text-xs text-slate-400">
          <p>Même procédure que le bouton, utile si le panel ne répond plus ou pour choisir une version précise :</p>
          <CodeBlock>{`sudo <dossier d'installation>/scripts/update.sh          # dernière version publiée
sudo <dossier d'installation>/scripts/update.sh v0.2.0   # version précise (retour arrière compris)`}</CodeBlock>
          <p>
            Avant de redémarrer sur la nouvelle version, la base est sauvegardée dans <span className="font-mono">data/backups/</span> (5
            dernières gardées). Si la nouvelle version ne démarre pas, le code, la base et les units systemd précédents sont remis en place
            automatiquement.
          </p>
        </div>
      </Panel>
    </div>
  );
}
