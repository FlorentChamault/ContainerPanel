import { useState } from "react";
import { api } from "../lib/api";
import CopyBlock from "./CopyBlock";
import { Button } from "./ui";

export default function SshKeyBox({ collapsedByDefault = false }: { collapsedByDefault?: boolean }) {
  const [open, setOpen] = useState(!collapsedByDefault);
  const [key, setKey] = useState<string | null>(null);

  async function load() {
    if (!key) setKey((await api.get<{ publicKey: string }>("/api/system/ssh-key")).publicKey);
  }

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next) await load();
  }

  if (collapsedByDefault && !open) {
    return (
      <button type="button" onClick={toggle} className="text-xs text-accent hover:underline">
        Dépôt privé ? Voir la clé SSH du serveur à ajouter en Deploy Key
      </button>
    );
  }

  return (
    <div className="space-y-2 rounded-md border border-slate-800 bg-slate-950 p-3 text-xs">
      <p className="text-slate-400">
        Clé publique du serveur — à ajouter comme <strong className="text-slate-200">Deploy Key</strong> (lecture
        seule) sur chaque dépôt privé à cloner. Pas besoin de rendre le dépôt public, ni de partager de clé de compte.
      </p>
      {key ? (
        <CopyBlock value={key} />
      ) : (
        <Button size="sm" onClick={load}>
          Charger la clé
        </Button>
      )}
      {collapsedByDefault && (
        <button type="button" onClick={toggle} className="block text-slate-400 hover:text-slate-200">
          Masquer
        </button>
      )}
    </div>
  );
}
