import { type ReactNode, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { CleanStorageInput, StorageReport } from "@containerpanel/shared";
import { Button, CodeBlock, Tag } from "../ui";
import { api, ApiError } from "../../lib/api";
import { formatBytes } from "../../lib/format";

interface Item {
  id: string;
  label: string;
  detail: string;
  bytes: number;
  tag?: string;
}

const sum = (items: { bytes: number }[]) => items.reduce((total, i) => total + i.bytes, 0);
const day = (iso: string) => new Date(iso).toLocaleDateString();

/** Choix de ce qu'on supprime. Rien d'irréversible n'est coché d'avance. */
export default function CleanupPicker({
  report,
  cleaning,
  onClean,
  icon,
}: {
  report: StorageReport;
  cleaning: boolean;
  onClean: (selection: CleanStorageInput) => void;
  icon: ReactNode;
}) {
  const free = report.images.filter((i) => i.usedBy === null);
  const dangling = free.filter((i) => i.names.length === 0);
  const danglingBytes = dangling.reduce((total, i) => total + i.uniqueBytes, 0);
  const images: Item[] = free
    .filter((i) => i.names.length > 0)
    .map((i) => ({ id: i.id, label: i.names.join(", "), detail: `créée le ${day(i.createdAt)}`, bytes: i.uniqueBytes }));
  const containers: Item[] = report.containers.map((c) => ({
    id: c.id,
    label: c.name,
    detail: `${c.image} · ${c.status}`,
    bytes: c.sizeBytes,
  }));
  const volumes: Item[] = report.volumes.map((v) => ({
    id: v.name,
    label: v.name,
    detail: v.composeProject ? `créé par le projet Compose « ${v.composeProject} »` : "origine inconnue",
    bytes: v.sizeBytes,
    tag: v.anonymous ? "anonyme" : undefined,
  }));

  const [withDangling, setWithDangling] = useState(dangling.length > 0);
  const [withCache, setWithCache] = useState(report.buildCacheReclaimable > 0);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const pick = (items: Item[]) => items.filter((i) => chosen.has(i.id));
  const choose = (ids: string[], on: boolean) =>
    setChosen((previous) => {
      const next = new Set(previous);
      for (const id of ids) if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const total =
    (withDangling ? danglingBytes : 0) +
    (withCache ? report.buildCacheReclaimable : 0) +
    sum(pick(images)) +
    sum(pick(containers)) +
    sum(pick(volumes));
  const nothing = !withDangling && !withCache && chosen.size === 0;

  function submit() {
    const lost = pick(volumes);
    if (lost.length > 0) {
      const names = lost.slice(0, 10).map((v) => `• ${v.label} (${formatBytes(v.bytes)})`);
      if (lost.length > 10) names.push(`• et ${lost.length - 10} autres`);
      const text = `Supprimer définitivement ${lost.length} volume(s) et toutes leurs données ?\n\n${names.join("\n")}\n\nLe panel ne sauvegarde pas les volumes orphelins.`;
      if (!confirm(text)) return;
    }
    onClean({
      danglingImages: withDangling,
      buildCacheDays: withCache ? 0 : null,
      images: pick(images).map((i) => i.id),
      containers: pick(containers).map((c) => c.id),
      volumes: lost.map((v) => v.id),
    });
  }

  return (
    <>
      {report.blocked && <p className="border-b border-slate-800 px-3.5 py-2.5 text-xs text-warn">{report.blocked}</p>}
      <Row
        label="Images laissées par d'anciens builds"
        detail={`${dangling.length} image${dangling.length > 1 ? "s" : ""} sans nom, remplacée${dangling.length > 1 ? "s" : ""} par une version plus récente.`}
        bytes={danglingBytes}
        checked={withDangling}
        disabled={dangling.length === 0}
        onChange={setWithDangling}
      />
      <Row
        label="Cache de build"
        detail="Sans risque : les prochains builds seront simplement plus longs, une fois."
        bytes={report.buildCacheReclaimable}
        checked={withCache}
        disabled={report.buildCacheReclaimable === 0}
        onChange={setWithCache}
      />
      <Group
        title="Images inutilisées"
        detail="Se retéléchargent ou se reconstruisent, si leur source existe toujours."
        items={images}
        chosen={chosen}
        onChoose={choose}
      />
      <Group
        title="Conteneurs arrêtés, hors projets du panel"
        detail="Ce qui a été écrit dans le conteneur, hors volumes, est perdu."
        items={containers}
        chosen={chosen}
        onChoose={choose}
      />
      <Group
        title="Volumes orphelins"
        detail="Peuvent contenir une ancienne base de données : regardez avant de supprimer."
        items={volumes}
        chosen={chosen}
        onChoose={choose}
        preview
      />
      <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3">
        <p className="text-xs text-slate-400">
          Environ <b className="font-mono font-medium text-slate-200">{formatBytes(total)}</b> à récupérer. Les couches partagées entre
          plusieurs images ne sont pas comptées.
        </p>
        <Button variant={pick(volumes).length > 0 ? "danger" : "primary"} onClick={submit} disabled={nothing || cleaning}>
          {icon}
          {cleaning ? "Nettoyage…" : "Nettoyer la sélection"}
        </Button>
      </div>
    </>
  );
}

const BOX = "h-3.5 w-3.5 shrink-0 rounded border-slate-600 bg-slate-950 accent-accent";

function Row({
  label,
  detail,
  bytes,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  detail: string;
  bytes: number;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className={`flex items-center gap-3 border-b border-slate-800 px-3.5 py-2.5 ${disabled ? "opacity-50" : "cursor-pointer"}`}>
      <input type="checkbox" className={BOX} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="min-w-0 flex-1">
        <span className="block">{label}</span>
        <span className="block text-xs text-slate-400">{disabled ? "Rien à nettoyer." : detail}</span>
      </span>
      <span className="font-mono text-[11.5px]">{formatBytes(bytes)}</span>
    </label>
  );
}

function Group({
  title,
  detail,
  items,
  chosen,
  onChoose,
  preview = false,
}: {
  title: string;
  detail: string;
  items: Item[];
  chosen: ReadonlySet<string>;
  onChoose: (ids: string[], on: boolean) => void;
  preview?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const count = items.filter((i) => chosen.has(i.id)).length;
  if (items.length === 0) return null;
  return (
    <div className="border-b border-slate-800">
      <div className="flex items-center gap-3 px-3.5 py-2.5">
        <input
          type="checkbox"
          aria-label={`Tout sélectionner : ${title}`}
          className={BOX}
          checked={count === items.length}
          ref={(el) => {
            if (el) el.indeterminate = count > 0 && count < items.length;
          }}
          onChange={(e) => onChoose(items.map((i) => i.id), e.target.checked)}
        />
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              {title}
              <span className="font-mono text-[11px] text-slate-400">
                {count > 0 ? `${count}/` : ""}
                {items.length}
              </span>
              {open ? <ChevronDown size={14} className="text-slate-400" /> : <ChevronRight size={14} className="text-slate-400" />}
            </span>
            <span className="block text-xs text-slate-400">{detail}</span>
          </span>
        </button>
        <span className="font-mono text-[11.5px]">{formatBytes(sum(items))}</span>
      </div>
      {open && (
        <ul className="max-h-[50vh] overflow-auto border-t border-slate-800 bg-slate-950/40">
          {[...items]
            .sort((a, b) => b.bytes - a.bytes)
            .map((item) => (
              <ItemRow key={item.id} item={item} checked={chosen.has(item.id)} onChange={(on) => onChoose([item.id], on)} preview={preview} />
            ))}
        </ul>
      )}
    </div>
  );
}

function ItemRow({
  item,
  checked,
  onChange,
  preview,
}: {
  item: Item;
  checked: boolean;
  onChange: (on: boolean) => void;
  preview: boolean;
}) {
  const [listing, setListing] = useState<string | null>(null);

  async function look() {
    if (listing !== null) return setListing(null);
    setListing("Lecture…");
    try {
      const { listing: files } = await api.get<{ listing: string }>(`/api/system/storage/volumes/${encodeURIComponent(item.id)}`);
      setListing(files.split("\n").filter((l) => l && !l.startsWith("total")).join("\n") || "Volume vide.");
    } catch (err) {
      setListing(err instanceof ApiError ? err.message : "Lecture impossible.");
    }
  }

  return (
    <li className="border-b border-slate-800/60 px-3.5 py-2 last:border-b-0">
      <div className="flex items-center gap-3">
        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 pl-6">
          <input type="checkbox" className={BOX} checked={checked} onChange={(e) => onChange(e.target.checked)} />
          <span className="min-w-0">
            <span className="block break-all font-mono text-[11.5px]">
              {item.label}
              {item.tag && <Tag className="ml-2">{item.tag}</Tag>}
            </span>
            <span className="block text-[11.5px] text-slate-400">{item.detail}</span>
          </span>
        </label>
        {preview && (
          <Button size="sm" variant="ghost" onClick={look}>
            {listing === null ? "Voir le contenu" : "Masquer"}
          </Button>
        )}
        <span className="w-20 text-right font-mono text-[11.5px]">{formatBytes(item.bytes)}</span>
      </div>
      {listing !== null && <CodeBlock className="ml-6 mt-2 max-h-64 overflow-auto">{listing}</CodeBlock>}
    </li>
  );
}
