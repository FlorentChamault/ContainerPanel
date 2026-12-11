import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";

const CONTROL =
  "w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[13px] text-slate-200 outline-none placeholder:text-slate-500 focus:border-accent focus:ring-2 focus:ring-accent/40";

export function Field({
  label,
  htmlFor,
  help,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  help?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={htmlFor} className="block text-xs text-slate-400">
        {label}
      </label>
      {children}
      {help && <p className="text-[11.5px] text-slate-400">{help}</p>}
    </div>
  );
}

export function Input({ className = "", ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`${CONTROL} ${className}`} {...props} />;
}

export function Select({ className = "", ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={`${CONTROL} ${className}`} {...props} />;
}

export function TextArea({ className = "", ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={`${CONTROL} font-mono text-xs leading-relaxed ${className}`} {...props} />;
}

export function Checkbox({ label, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { label: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-[13px] text-slate-200">
      <input type="checkbox" className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-950 accent-accent" {...props} />
      {label}
    </label>
  );
}
