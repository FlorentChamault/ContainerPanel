import { Activity, Archive, ArrowRightLeft, Bell, BrickWall, Download, HardDrive, KeyRound, Server, ShieldCheck, type LucideIcon } from "lucide-react";

/**
 * Sections de l'Admin Area : sidebar, fil d'Ariane et palette ⌘K. `keywords` : synonymes
 * (français surtout) cherchés par la palette en plus du libellé.
 */
export const ADMIN_SECTIONS: { to: string; label: string; icon: LucideIcon; keywords: string }[] = [
  { to: "/admin/events", label: "Events", icon: Activity, keywords: "évènements événements alertes journal" },
  { to: "/admin/notifications", label: "Notifications", icon: Bell, keywords: "alertes webhook discord slack telegram ntfy" },
  { to: "/admin/services", label: "Services", icon: Server, keywords: "services système systemd redémarrer" },
  { to: "/admin/storage", label: "Stockage", icon: HardDrive, keywords: "images docker prune nettoyer volumes disque cache espace" },
  { to: "/admin/caddy", label: "Caddy", icon: ArrowRightLeft, keywords: "caddyfile proxy domaines reverse" },
  { to: "/admin/ssh", label: "SSH", icon: KeyRound, keywords: "clé deploy key git" },
  { to: "/admin/backups", label: "Backups", icon: Archive, keywords: "sauvegardes" },
  {
    to: "/admin/security",
    label: "Sécurité",
    icon: ShieldCheck,
    keywords: "2fa totp double authentification journal audit users utilisateurs compte security",
  },
  { to: "/admin/firewall", label: "Pare-feu", icon: BrickWall, keywords: "ufw firewall ports ouverts réseau sécurité" },
  { to: "/admin/updates", label: "Mises à jour", icon: Download, keywords: "updates version upgrade" },
];
