"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { WifiOff } from "lucide-react";
import { Button } from "@/components/ui";

const EVERY_MS = 20_000;

interface Counts {
  /** Requests waiting for this person's decision. */
  decisions: number;
  /** This person's unfinished tasks. */
  tasks: number;
}
const LiveContext = createContext<Counts>({ decisions: 0, tasks: 0 });
export const useLiveCounts = () => useContext(LiveContext);

/**
 * Keeps an open page current for the team: asks a small question every 20 seconds while the tab is
 * visible, and renders the page again only when something changed. Text being typed stays.
 */
export function LiveProvider({ brandId, enabled, children }: { brandId?: string; enabled: boolean; children: ReactNode }) {
  const router = useRouter();
  const [counts, setCounts] = useState<Counts>({ decisions: 0, tasks: 0 });
  const [lost, setLost] = useState(false);
  const seen = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled || !brandId) return;
    let ended = false;
    let failures = 0;
    seen.current = null;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch(`/api/pulse?brandId=${encodeURIComponent(brandId)}`, { cache: "no-store" });
        const d = res.ok ? ((await res.json()) as { v: string } & Counts) : null;
        if (ended) return;
        if (!d) throw new Error();
        failures = 0;
        setLost(false);
        setCounts({ decisions: d.decisions, tasks: d.tasks });
        if (seen.current !== null && seen.current !== d.v) router.refresh();
        seen.current = d.v;
      } catch {
        // One missed answer is normal (a restart, a train tunnel); two in a row are worth saying
        if (!ended && ++failures >= 2) setLost(true);
      }
    };
    void check();
    const timer = setInterval(check, EVERY_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      ended = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [brandId, enabled, router]);

  return (
    <LiveContext.Provider value={counts}>
      {children}
      {lost && (
        <div role="status" className="fixed bottom-4 left-1/2 z-[120] flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 shadow-pop">
          <WifiOff className="h-4 w-4 shrink-0" aria-hidden />
          <span className="flex-1">Not connected. Your sign-in may have expired; reload to sign in again.</span>
          <Button size="sm" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </div>
      )}
    </LiveContext.Provider>
  );
}
