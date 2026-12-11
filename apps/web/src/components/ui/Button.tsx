import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Link, type LinkProps } from "react-router-dom";

type Variant = "primary" | "secondary" | "danger" | "ghost";
type Size = "md" | "sm";

const VARIANTS: Record<Variant, string> = {
  primary: "border-accent bg-accent font-semibold text-accent-fg hover:brightness-110",
  secondary: "border-slate-700 text-slate-200 hover:border-slate-500",
  danger: "border-crit/35 text-crit hover:border-crit/70 hover:bg-crit/10",
  ghost: "border-transparent text-slate-400 hover:text-slate-200",
};

const SIZES: Record<Size, string> = {
  md: "px-3 py-1.5 text-[12.5px]",
  sm: "px-2.5 py-1 text-xs",
};

export function buttonClasses(variant: Variant = "secondary", size: Size = "md", extra = "") {
  return `inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${VARIANTS[variant]} ${SIZES[size]} ${extra}`;
}

export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size }) {
  return <button type={type} className={buttonClasses(variant, size, className)} {...props} />;
}

export function ButtonLink({
  variant = "secondary",
  size = "md",
  className = "",
  ...props
}: LinkProps & { variant?: Variant; size?: Size }) {
  return <Link className={buttonClasses(variant, size, className)} {...props} />;
}

/** Bouton carré 28 px pour une icône seule. `label` sert d'aria-label et de tooltip par défaut. */
export function IconButton({
  label,
  title,
  tone = "default",
  className = "",
  children,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> & {
  label: string;
  tone?: "default" | "danger" | "ok";
  children: ReactNode;
}) {
  const tones = {
    default: "text-slate-400 hover:text-slate-100",
    danger: "text-crit hover:bg-crit/10",
    ok: "text-ok hover:bg-ok/10",
  };
  return (
    <button
      type="button"
      aria-label={label}
      title={title ?? label}
      className={`grid h-7 w-7 shrink-0 place-items-center rounded-md border border-slate-700 transition-colors hover:border-slate-500 disabled:cursor-not-allowed disabled:opacity-50 ${tones[tone]} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}
