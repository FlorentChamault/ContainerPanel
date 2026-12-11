import type { HTMLAttributes, ReactNode, TdHTMLAttributes, ThHTMLAttributes } from "react";

/** Tableau de données du style Ops Console. À placer dans un `Panel`. */
export function Table({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className={`w-full border-collapse text-left ${className}`}>{children}</table>
    </div>
  );
}

export function Th({ className = "", ...props }: ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      className={`border-b border-slate-800 px-3.5 py-2 text-2xs font-medium uppercase tracking-wider text-slate-500 ${className}`}
      {...props}
    />
  );
}

export function Td({ className = "", ...props }: TdHTMLAttributes<HTMLTableCellElement>) {
  return <td className={`border-b border-slate-800 px-3.5 py-2.5 align-middle ${className}`} {...props} />;
}

/** Ligne de corps de tableau ; survol en row-hover, la dernière ligne n'a pas de bordure basse. */
export function Tr({ className = "", interactive = false, ...props }: HTMLAttributes<HTMLTableRowElement> & { interactive?: boolean }) {
  return (
    <tr
      className={`hover:bg-row-hover [&:last-child>td]:border-b-0 ${interactive ? "cursor-pointer" : ""} ${className}`}
      {...props}
    />
  );
}
