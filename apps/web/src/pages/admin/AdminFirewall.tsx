import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { FirewallReport, PortExposure } from "@containerpanel/shared";
import {
  EmptyState,
  ErrorText,
  IconButton,
  Loading,
  PageHeader,
  Panel,
  PanelHeader,
  StatusDot,
  type StatusTone,
  Table,
  Tag,
  Td,
  Th,
  Tr,
} from "../../components/ui";
import { api, ApiError } from "../../lib/api";

const EXPOSURE: Record<PortExposure, { tone: StatusTone; label: string }> = {
  public: { tone: "warn", label: "ouvert à tous" },
  restricted: { tone: "ok", label: "accès limité" },
  blocked: { tone: "ok", label: "bloqué" },
  local: { tone: "neutral", label: "local" },
};

// Faits pour être joints de l'extérieur : pas la peine de les signaler.
const EXPECTED = new Set(["sshd", "caddy"]);

const POLICIES: Record<string, string> = { deny: "bloqué", reject: "refusé", allow: "autorisé" };

export default function AdminFirewall() {
  const [report, setReport] = useState<FirewallReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showLocal, setShowLocal] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await api.get<FirewallReport>("/api/system/firewall"));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Impossible de lire l'état du pare-feu.");
    }
    setLoading(false);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const dockerPublic = report?.ports.filter((p) => p.docker && p.exposure === "public") ?? [];
  const local = report?.ports.filter((p) => p.exposure === "local") ?? [];
  const ports = report?.ports.filter((p) => showLocal || p.exposure !== "local") ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Pare-feu"
        meta={report && `lu à ${new Date(report.checkedAt).toLocaleTimeString()}`}
        actions={
          <IconButton label="Actualiser" onClick={load} disabled={loading}>
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          </IconButton>
        }
      />
      <p className="max-w-2xl text-xs text-slate-400">
        Ce que ce serveur laisse joindre de l'extérieur. Lecture seule : les règles se changent en SSH, avec la commande ufw. Un pare-feu
        chez l'hébergeur (OVH, Hetzner, AWS…) peut bloquer davantage ; il n'est pas visible d'ici.
      </p>
      {error && <ErrorText>{error}</ErrorText>}
      {!report ? (
        !error && <Loading />
      ) : (
        <>
          <Panel className="p-3.5 text-[13px]">
            {report.ufw === "active" ? (
              <StatusDot tone="ok">
                UFW actif · trafic entrant {POLICIES[report.defaultIncoming ?? ""] ?? report.defaultIncoming ?? "inconnu"} par défaut
              </StatusDot>
            ) : (
              <>
                <StatusDot tone="warn">{report.ufw === "absent" ? "UFW n'est pas installé" : "UFW est inactif"}</StatusDot>
                <p className="mt-1.5 text-xs text-slate-400">
                  Tout programme à l'écoute sur une adresse publique est joignable. Avant d'activer UFW, autorisez SSH, sinon vous perdrez
                  l'accès au serveur : <code className="font-mono text-slate-300">ufw allow OpenSSH</code>.
                </p>
              </>
            )}
            {dockerPublic.length > 0 && (
              <p className="mt-2.5 text-xs text-warn">
                {dockerPublic.length > 1 ? "Les ports" : "Le port"} {dockerPublic.map((p) => `${p.port} (${p.owner})`).join(", ")}{" "}
                {dockerPublic.length > 1 ? "sont publiés" : "est publié"} par Docker sur toutes les adresses. Docker passe avant UFW :
                aucune règle ci-dessous ne les bloque. Pour fermer, publiez-les sur{" "}
                <code className="font-mono">127.0.0.1</code> dans le fichier Compose.
              </p>
            )}
          </Panel>

          <Panel>
            <PanelHeader
              title="Ports à l'écoute"
              actions={
                local.length > 0 && (
                  <button type="button" onClick={() => setShowLocal(!showLocal)} className="text-xs text-slate-400 hover:text-slate-200">
                    {showLocal ? "Masquer" : "Afficher"} les {local.length} ports locaux
                  </button>
                )
              }
            />
            {ports.length === 0 ? (
              <EmptyState>Aucun port ouvert vers l'extérieur.</EmptyState>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Port</Th>
                    <Th>Programme</Th>
                    <Th>Accès</Th>
                    <Th>Adresses</Th>
                  </tr>
                </thead>
                <tbody>
                  {ports.map((p) => {
                    const expected = !p.docker && EXPECTED.has(p.owner ?? "");
                    return (
                      <Tr key={`${p.protocol}/${p.port}`}>
                        <Td className="whitespace-nowrap font-mono text-[11.5px]">
                          {p.port}/{p.protocol}
                        </Td>
                        <Td>
                          {p.owner ?? "—"}
                          {p.docker && <Tag className="ml-2">Docker</Tag>}
                        </Td>
                        <Td className="whitespace-nowrap">
                          <StatusDot tone={p.exposure === "public" && expected ? "ok" : EXPOSURE[p.exposure].tone}>{EXPOSURE[p.exposure].label}</StatusDot>
                        </Td>
                        <Td className="break-all font-mono text-[11.5px] text-slate-400">{p.addresses.join(", ")}</Td>
                      </Tr>
                    );
                  })}
                </tbody>
              </Table>
            )}
          </Panel>

          {report.ufw === "active" && (
            <Panel>
              <PanelHeader title="Règles UFW" description="La première règle qui correspond décide." />
              {report.rules.length === 0 ? (
                <EmptyState>Aucune règle.</EmptyState>
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>Vers</Th>
                      <Th>Action</Th>
                      <Th>Depuis</Th>
                      <Th>Commentaire</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rules.map((r, i) => (
                      <Tr key={i}>
                        <Td className="font-mono text-[11.5px]">{r.to}</Td>
                        <Td className="whitespace-nowrap font-mono text-[11.5px]">{r.action}</Td>
                        <Td className="font-mono text-[11.5px]">{r.from}</Td>
                        <Td className="text-slate-400">{r.comment ?? ""}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
