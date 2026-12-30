"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { WifiOff } from "lucide-react";
import { request } from "@/components/request";
import { Button } from "@/components/ui";

const EVERY_MS = 20_000;

interface Counts {
  /** Requests waiting for this person's decision. */
  decisions: number;
  /** This person's unfinished tasks. */
  tasks: number;
  /** Changes whenever there is something new to show. */
  version: string | null;
}
const CHANGED = "prismgeo:changed";
/** After a change made here: the counts in the menu follow at once instead of at the next check. */
export const noteChange = () => window.dispatchEvent(new Event(CHANGED));

const NOTHING: Counts = { decisions: 0, tasks: 0, version: null };
const LiveContext = createContext<Counts>(NOTHING);
export const useLiveCounts = () => useContext(LiveContext);

/**
 * Keeps an open page current for the team: asks a small question every 20 seconds while the tab is
 * visible, and renders the page again only when something changed. Text being typed stays.
 */
export function LiveProvider({ brandId, enabled, children }: { brandId?: string; enabled: boolean; children: ReactNode }) {
  const router = useRouter();
  const [counts, setCounts] = useState<Counts>(NOTHING);
  const [lost, setLost] = useState<string | null>(null);
  const seen = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled || !brandId) return;
    let ended = false;
    let failures = 0;
    seen.current = null;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await request(`/api/pulse?brandId=${encodeURIComponent(brandId)}`, { cache: "no-store" });
        if (!res.ok) throw new Error(res.status === 401 || res.status === 403 || res.status === 404 ? "You no longer have access to this. Reload the page." : "PrismGEO had a problem. New results may be missing here.");
        const d = (await res.json()) as { v: string; decisions: number; tasks: number };
        if (ended) return;
        failures = 0;
        setLost(null);
        setCounts((c) => (c.version === d.v && c.decisions === d.decisions && c.tasks === d.tasks ? c : { decisions: d.decisions, tasks: d.tasks, version: d.v }));
        if (seen.current !== null && seen.current !== d.v) router.refresh();
        seen.current = d.v;
      } catch (err) {
        // One missed answer is normal (a restart, a train tunnel); two in a row are worth saying
        if (!ended && ++failures >= 2) setLost((err as Error).message);
      }
    };
    void check();
    const timer = setInterval(check, EVERY_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener(CHANGED, check);
    return () => {
      ended = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener(CHANGED, check);
    };
  }, [brandId, enabled, router]);

  return (
    <LiveContext.Provider value={counts}>
      {children}
      {lost && (
        <div role="status" className="fixed bottom-[calc(1rem+var(--tab-bar))] left-1/2 z-[120] flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 shadow-pop">
          <WifiOff className="h-4 w-4 shrink-0" aria-hidden />
          <span className="flex-1">{lost}</span>
          <Button size="sm" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </div>
      )}
    </LiveContext.Provider>
  );
}
