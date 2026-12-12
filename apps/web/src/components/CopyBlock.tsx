import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "./ui";

/** Valeur à recopier ailleurs (clé publique, adresse, secret), avec son bouton. */
export default function CopyBlock({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="space-y-1">
      {label && <div className="text-xs text-slate-400">{label}</div>}
      <div className="flex items-start gap-2">
        <code className="min-w-0 flex-1 break-all rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-slate-300">
          {value}
        </code>
        <Button size="sm" onClick={copy} aria-label={label ? `Copier : ${label}` : "Copier"}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? "Copié" : "Copier"}
        </Button>
      </div>
    </div>
  );
}
