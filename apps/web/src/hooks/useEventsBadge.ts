import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import type { Event } from "@containerpanel/shared";
import { api } from "../lib/api";

const STORAGE_KEY = "containerpanel.lastSeenEventsAt";
const POLL_MS = 15000;
// Navigateur qui n'a encore jamais ouvert Events : on compte les dernières 24 h
// plutôt que tout l'historique (ou rien du tout).
const FIRST_VISIT_WINDOW_MS = 24 * 60 * 60 * 1000;

function readLastSeen(): number {
  const raw = localStorage.getItem(STORAGE_KEY);
  const parsed = raw ? Date.parse(raw) : NaN;
  return Number.isNaN(parsed) ? Date.now() - FIRST_VISIT_WINDOW_MS : parsed;
}

export interface EventsBadge {
  count: number;
  /** Niveau le plus grave parmi les events non vus. */
  level: "critical" | "warning" | null;
}

/**
 * Nombre d'events `critical`/`warning` plus récents que la dernière visite de /admin/events.
 * La date de dernière visite vit en localStorage (pas de colonne en base) ; elle avance tant
 * que la page Events est ouverte, et se synchronise entre onglets via l'évènement `storage`.
 */
export function useEventsBadge(): EventsBadge {
  const { pathname } = useLocation();
  const onEventsPage = pathname.startsWith("/admin/events");
  const [events, setEvents] = useState<Event[]>([]);
  const [lastSeen, setLastSeen] = useState(readLastSeen);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api
        .get<Event[]>("/api/system/events")
        .then((e) => !cancelled && setEvents(e))
        .catch(() => {});
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  // Sur la page Events, tout ce qui est affiché est « vu » (y compris ce qui arrive pendant la visite).
  useEffect(() => {
    if (!onEventsPage) return;
    const now = new Date();
    localStorage.setItem(STORAGE_KEY, now.toISOString());
    setLastSeen(now.getTime());
  }, [onEventsPage, events]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) setLastSeen(readLastSeen());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const unseen = events.filter(
    (e) => (e.level === "critical" || e.level === "warning") && new Date(e.createdAt).getTime() > lastSeen,
  );
  return {
    count: unseen.length,
    level: unseen.some((e) => e.level === "critical") ? "critical" : unseen.length ? "warning" : null,
  };
}
