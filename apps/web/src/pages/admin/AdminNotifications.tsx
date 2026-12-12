import { useEffect, useState } from "react";
import { Plus, Send, Trash2 } from "lucide-react";
import type { EventLevel, NotificationChannel, NotificationOverview } from "@containerpanel/shared";
import ChannelForm from "../../components/notifications/ChannelForm";
import { CHANNEL_TYPES, LEVELS } from "../../components/notifications/shared";
import { Button, Checkbox, EmptyState, ErrorText, IconButton, Loading, PageHeader, Panel, PanelHeader, Select, Tag } from "../../components/ui";
import { api, ApiError } from "../../lib/api";

export default function AdminNotifications() {
  const [overview, setOverview] = useState<NotificationOverview | null>(null);
  const [adding, setAdding] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function attempt(action: () => Promise<void>) {
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "L'opération a échoué.");
    }
  }

  const refresh = async () => setOverview(await api.get<NotificationOverview>("/api/notifications"));
  useEffect(() => {
    attempt(refresh);
  }, []);

  const update = (c: NotificationChannel, change: { enabled?: boolean; minLevel?: EventLevel }) =>
    attempt(async () => setOverview(await api.patch<NotificationOverview>(`/api/notifications/${c.id}`, change)));
  const remove = (c: NotificationChannel) => {
    if (!confirm(`Retirer le canal « ${c.name} » ?`)) return;
    return attempt(async () => setOverview(await api.delete<NotificationOverview>(`/api/notifications/${c.id}`)));
  };
  const test = async (c: NotificationChannel) => {
    setTesting(c.id);
    await attempt(async () => {
      try {
        await api.post(`/api/notifications/${c.id}/test`);
        setNotice(`« ${c.name} » : message de test envoyé.`);
      } finally {
        await refresh();
      }
    });
    setTesting(null);
  };

  return (
    <div className="space-y-5">
      <PageHeader title="Notifications" />
      <p className="max-w-2xl text-xs text-slate-400">
        Recevez les events du panel sur votre téléphone ou votre messagerie : service arrêté ou défaillant, sauvegarde échouée, seuil
        dépassé, connexion suspecte.
      </p>
      {error && <ErrorText>{error}</ErrorText>}
      {notice && <p className="text-[13px] text-ok">{notice}</p>}

      {overview === null ? (
        !error && <Loading />
      ) : (
        <>
          <Panel>
            <PanelHeader
              title="Canaux"
              actions={
                !adding && (
                  <Button size="sm" onClick={() => setAdding(true)}>
                    <Plus size={13} />
                    Ajouter
                  </Button>
                )
              }
            />
            {adding && (
              <ChannelForm
                onCancel={() => setAdding(false)}
                onSaved={(o) => {
                  setAdding(false);
                  setError(null);
                  setOverview(o);
                  setNotice("Canal ajouté : vous devriez avoir reçu un message de test.");
                }}
              />
            )}
            {overview.channels.length === 0 && !adding && (
              <EmptyState>Aucun canal. Ajoutez Discord, Slack, Telegram ou ntfy : il suffit d'une adresse de webhook.</EmptyState>
            )}
            {overview.channels.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-3.5 py-3 last:border-b-0">
                <div className="min-w-0">
                  <div className="font-semibold">
                    {c.name}
                    <Tag className="ml-2">{CHANNEL_TYPES[c.type]}</Tag>
                  </div>
                  <div className="break-all font-mono text-[11px] text-slate-400">{c.target}</div>
                  {c.lastDelivery?.error && (
                    <p className="mt-1 text-xs text-crit">
                      Échec du dernier envoi ({new Date(c.lastDelivery.at).toLocaleString()}) : {c.lastDelivery.error}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    aria-label={`Niveau minimal pour ${c.name}`}
                    value={c.minLevel}
                    onChange={(e) => update(c, { minLevel: e.target.value as EventLevel })}
                    className="!w-auto"
                  >
                    {Object.entries(LEVELS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </Select>
                  <Checkbox label="Actif" checked={c.enabled} onChange={() => update(c, { enabled: !c.enabled })} />
                  <IconButton label="Envoyer un message de test" onClick={() => test(c)} disabled={testing !== null}>
                    <Send size={14} className={testing === c.id ? "animate-pulse" : ""} />
                  </IconButton>
                  <IconButton label="Retirer le canal" tone="danger" onClick={() => remove(c)}>
                    <Trash2 size={14} />
                  </IconButton>
                </div>
              </div>
            ))}
          </Panel>

          <Panel>
            <PanelHeader title="E-mail" />
            <p className="p-3.5 text-[13px] text-slate-400">
              {overview.emailTo ? (
                <>
                  Les alertes partent aussi à <span className="font-mono text-slate-200">{overview.emailTo}</span>.
                </>
              ) : (
                "Désactivé. L'envoi par e-mail se règle dans le fichier .env du panel (variables SMTP_* et ALERT_EMAIL_TO)."
              )}
            </p>
          </Panel>
        </>
      )}
    </div>
  );
}
