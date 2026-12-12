import { useMemo } from "react";
import { structuredPatch } from "diff";

const LINE: Record<string, string> = {
  "+": "bg-ok/10 text-ok",
  "-": "bg-crit/10 text-crit",
  " ": "text-slate-400",
};

/** Lignes ajoutées et retirées entre deux versions d'un fichier, avec un peu de contexte. */
export default function FileDiff({ before, after }: { before: string; after: string }) {
  const hunks = useMemo(() => structuredPatch("", "", before, after, "", "", { context: 3 }).hunks, [before, after]);
  if (hunks.length === 0) return <p className="text-xs text-slate-400">Aucune différence.</p>;
  return (
    <div
      role="region"
      aria-label="Modifications"
      tabIndex={0}
      className="max-h-[420px] overflow-auto rounded-md border border-slate-800 bg-slate-950 font-mono text-xs leading-relaxed"
    >
      {hunks.map((hunk) => (
        <div key={`${hunk.oldStart}-${hunk.newStart}`} className="w-max min-w-full">
          <div className="border-y border-slate-800 bg-slate-900 px-2.5 py-0.5 text-slate-500 first:border-t-0">ligne {hunk.newStart}</div>
          {hunk.lines.map((line, i) => (
            <div key={i} className={`whitespace-pre px-2.5 ${LINE[line[0]] ?? "text-slate-500"}`}>
              {line}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
