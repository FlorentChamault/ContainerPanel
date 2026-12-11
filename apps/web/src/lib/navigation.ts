import { Activity, Archive, ArrowRightLeft, Box, Download, KeyRound, Server, User, type LucideIcon } from "lucide-react";

/**
 * Sections de l'Admin Area : sidebar, fil d'Ariane et palette ⌘K. `keywords` : synonymes
 * (français surtout) cherchés par la palette en plus du libellé.
 */
export const ADMIN_SECTIONS: { to: string; label: string; icon: LucideIcon; keywords: string }[] = [
  { to: "/admin/events", label: "Events", icon: Activity, keywords: "évènements événements alertes journal" },
  { to: "/admin/services", label: "Services", icon: Server, keywords: "services système systemd redémarrer" },
  { to: "/admin/images", label: "Images", icon: Box, keywords: "images docker prune nettoyer" },
  { to: "/admin/caddy", label: "Caddy", icon: ArrowRightLeft, keywords: "caddyfile proxy domaines reverse" },
  { to: "/admin/ssh", label: "SSH", icon: KeyRound, keywords: "clé deploy key git" },
  { to: "/admin/backups", label: "Backups", icon: Archive, keywords: "sauvegardes" },
  { to: "/admin/users", label: "Users", icon: User, keywords: "utilisateurs comptes" },
  { to: "/admin/updates", label: "Mises à jour", icon: Download, keywords: "updates version upgrade" },
];
