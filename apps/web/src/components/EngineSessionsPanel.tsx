"use client";

import { useCallback, useEffect, useState } from "react";
import { LogIn, LogOut, Loader2, Plus, RefreshCw, ShieldCheck } from "lucide-react";
import { ENGINES } from "@prismgeo/core";
import { Badge, Button, Card, CardHeader, Notice, cn, inputClass } from "./ui";
import { formatLocal } from "./LocalTime";
import { notRunning } from "./request";
import { useViewer } from "./team/Access";

interface SessionStatus {
  engine: string;
  account: string;
  label: string | null;
  active: boolean;
  connected: boolean;
  connecting: boolean;
  connectedAt: string | null;
  state: "signed_in" | "not_signed_in" | "expired" | "checking" | "not_connected";
  signedInDetected: boolean;
  sessionExpiresAt: string | null;
  verifiedAt: string | null;
  lastError: string | null;
}

const ENGINE_INFO: Record<string, { name: string; benefit: string }> = {
  google_aio: { name: ENGINES.google_aio.label, benefit: "Google account: fewer \"unusual traffic\" checks (a SerpApi key or the DataForSEO data provider is the dependable route)" },
  gemini: { name: ENGINES.gemini.label, benefit: "Google account: the signed-in Gemini model instead of the logged-out tier" },
  chatgpt: { name: ENGINES.chatgpt.label, benefit: "Free account: higher limits; answers come from Temporary Chats, so your history does not shape them" },
  perplexity: { name: ENGINES.perplexity.label, benefit: "Free account: removes the logged-out query cap" },
  copilot: { name: ENGINES.copilot.label, benefit: "Microsoft account: required, Copilot has no logged-out chat" },
};
const ORDER = ["google_aio", "gemini", "chatgpt", "perplexity", "copilot"];

const STATE_BADGE: Record<SessionStatus["state"], { label: string; tone: "success" | "neutral" | "warning" } | null> = {
  signed_in: { label: "Signed in", tone: "success" },
  checking: { label: "Checking…", tone: "neutral" },
  not_signed_in: { label: "Not signed in", tone: "warning" },
  expired: { label: "Session expired", tone: "warning" },
  not_connected: null,
};

/**
 * Lets the user sign in to each engine in a visible browser window on this machine, with one or
 * more accounts per engine (labelled personas such as "US founder"). The crawler reuses the first
 * account with a verified session. Credentials are typed into the engine's own sign-in page and
 * never pass through PrismGEO.
 */
export default function EngineSessionsPanel({ enabled }: { enabled?: Record<string, unknown> } = {}) {
  /** On another device the sign-in window would open out of sight: say so before opening it. */
  const remote = useViewer()?.remote === true;
  const [sessions, setSessions] = useState<SessionStatus[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ engine: string; label: string } | null>(null);
  /** True once a load has answered; until then the skeleton shows. */
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  /** False on a server without a screen (headless, Docker): sign-in windows cannot open there. */
  const [canOpenWindow, setCanOpenWindow] = useState(true);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/engines/sessions", { cache: "no-store" });
      const data = res.ok ? ((await res.json()) as { sessions?: SessionStatus[]; canOpenWindow?: boolean }) : null;
      if (!Array.isArray(data?.sessions)) throw new Error();
      setSessions(data.sessions);
      setCanOpenWindow(data.canOpenWindow !== false);
      setLoaded(true);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Poll while a sign-in window is open or a saved session is being checked
  useEffect(() => {
    if (!sessions.some((s) => s.connecting || s.state === "checking")) return;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [sessions, load]);

  const act = async (method: "POST" | "DELETE", body: Record<string, string>) => {
    const key = `${body.engine}@${body.account ?? body.label ?? "default"}`;
    setError(null);
    setPending(key);
    try {
      const res = await fetch("/api/engines/sessions", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok) setError((await res.json().catch(() => ({}))).error || "Request failed");
    } catch {
      setError(notRunning());
    } finally {
      setPending(null);
      setTimeout(load, 600);
    }
  };

  const connect = (body: Record<string, string>) => {
    if (remote && !window.confirm("The sign-in window opens on the computer PrismGEO runs on, not on this device. Someone has to sign in there within 15 minutes. Open it?")) return;
    void act("POST", body);
  };

  const engines = ORDER.filter((e) => sessions.some((s) => s.engine === e));

  return (
    <Card>
      <CardHeader
        title="Signed-in sessions"
        description="Connect opens a browser window on the computer running PrismGEO. Sign in with your own account; the window closes by itself when that worked. Add more accounts per engine to compare buyer personas or markets; audits use the first account with a valid session and skip ones that expired. A session counts only when PrismGEO finds the service's sign-in in it, and it is checked again before every audit. PrismGEO never sees your password."
      />
      {error && (
        <div className="px-5 pt-4">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
      {loaded && canOpenWindow && remote && (
        <div className="px-5 pt-4">
          <Notice tone="info">You are on another device. Signing in happens on the computer PrismGEO runs on; checking a session works from here.</Notice>
        </div>
      )}
      {loaded && !canOpenWindow && (
        <div className="px-5 pt-4">
          <Notice tone="warning">
            This server has no screen to open a sign-in window on (a headless server or Docker), so accounts cannot be connected here. Engines run logged out and Copilot stays off.
          </Notice>
        </div>
      )}
      {loadFailed && (
        <div className="px-5 pt-4">
          <Notice
            tone="danger"
            action={
              <Button size="sm" onClick={load}>
                Retry
              </Button>
            }
          >
            {loaded ? "Could not refresh the sessions; what is shown may be out of date." : "Could not load the signed-in sessions."}
          </Notice>
        </div>
      )}
      <ul className="grid gap-3 p-5 lg:grid-cols-2">
        {!loaded && !loadFailed && [0, 1, 2, 3].map((i) => <li key={i} className="skeleton h-[96px] rounded-xl" aria-hidden="true" />)}
        {loaded && (
          <li className="rounded-xl border border-dashed border-zinc-200 p-3.5 lg:col-span-2">
            <div className="text-base font-medium text-zinc-900">{ENGINES.google_ai_mode.label}</div>
            <p className="mt-0.5 text-sm text-zinc-500">
              No account to connect: Google blocks automated browsers in AI Mode, so it is answered through a SerpApi key, the DataForSEO data provider or an Apify token (Settings → Engines &amp; access → keys).
            </p>
          </li>
        )}
        {engines.map((engine) => {
          const info = ENGINE_INFO[engine] || { name: engine, benefit: "" };
          const accounts = sessions.filter((s) => s.engine === engine);
          const hasSaved = accounts.some((s) => s.state !== "not_connected" || s.connecting);
          return (
            <li key={engine} className="rounded-xl border border-zinc-200 p-3.5 transition-colors hover:border-zinc-300">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-base font-medium text-zinc-900">{info.name}</div>
                  <p className="mt-0.5 text-sm text-zinc-500">{info.benefit}</p>
                </div>
                {!hasSaved && (
                  <Button size="sm" variant="secondary" onClick={() => connect({ engine })} disabled={pending !== null || !canOpenWindow} aria-label={`Connect ${info.name}`}>
                    {pending === `${engine}@default` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogIn className="h-3.5 w-3.5" />} Connect
                  </Button>
                )}
              </div>

              {hasSaved && (
                <ul className="mt-3 space-y-2">
                  {accounts.map((s) => {
                    const key = `${s.engine}@${s.account}`;
                    const busy = pending === key;
                    const badge = s.connecting ? (s.signedInDetected ? STATE_BADGE.signed_in : null) : STATE_BADGE[s.state];
                    const name = s.label || (s.account === "default" ? "Main account" : s.account);
                    const body = { engine: s.engine, account: s.account };
                    return (
                      <li key={key} className={cn("rounded-lg px-3 py-2", s.active ? "bg-emerald-50/60 ring-1 ring-emerald-200" : "bg-zinc-50")}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="truncate text-sm font-medium text-zinc-800">{name}</span>
                            {s.connecting && !s.signedInDetected && <Badge tone="info">Waiting for sign-in</Badge>}
                            {badge && <Badge tone={badge.tone}>{s.connecting && s.signedInDetected ? "Signed in" : badge.label}</Badge>}
                            {s.active && (enabled?.[s.engine] === false ? <Badge tone="outline">Engine switched off</Badge> : <Badge tone="accent">Used in audits</Badge>)}
                          </div>
                          {s.connecting ? (
                            <div className="flex shrink-0 items-center gap-1">
                              <Loader2 className="h-4 w-4 animate-spin text-accent-600" aria-hidden />
                              <Button size="sm" variant="ghost" onClick={() => act("POST", { ...body, action: "close" })} disabled={busy} aria-label={`Close the ${info.name} ${name} sign-in window`}>
                                Close the window
                              </Button>
                            </div>
                          ) : (
                            <div className="flex shrink-0 flex-wrap justify-end gap-1">
                              {s.state === "signed_in" && (
                                <Button size="sm" variant="ghost" onClick={() => act("POST", { ...body, action: "verify" })} disabled={busy} aria-label={`Check ${info.name} ${name}`}>
                                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />} Check
                                </Button>
                              )}
                              <Button size="sm" variant={s.state === "signed_in" ? "ghost" : "primary"} onClick={() => connect(body)} disabled={busy || !canOpenWindow} aria-label={`Sign in to ${info.name} ${name}`}>
                                <RefreshCw className="h-3.5 w-3.5" /> {s.state === "signed_in" ? "Reconnect" : "Sign in"}
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => {
                                  if (window.confirm(`Forget ${name} for ${info.name}? The saved sign-in is deleted from the PrismGEO computer; someone has to sign in there again to use it.`)) act("DELETE", body);
                                }}
                                disabled={busy}
                                aria-label={`Forget ${info.name} ${name}`}>
                                <LogOut className="h-3.5 w-3.5" /> Forget
                              </Button>
                            </div>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-zinc-500">
                          {s.connecting
                            ? s.signedInDetected
                              ? "Signed in. The window closes by itself and saves the session; close it yourself after switching accounts."
                              : "A sign-in window opened on the computer running PrismGEO. Sign in there within 15 minutes; this says “Signed in” when it worked."
                            : s.state === "signed_in"
                              ? `Checked ${formatLocal(s.verifiedAt || s.connectedAt || new Date().toISOString())}${s.sessionExpiresAt ? ` · valid until ${new Date(s.sessionExpiresAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}` : ""}`
                              : s.state === "checking"
                                ? "Checking the saved session…"
                                : s.state === "expired"
                                  ? s.lastError || "The saved sign-in expired. Click Sign in to renew it."
                                  : s.lastError || "No signed-in session was found. Sign in again."}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}

              {hasSaved &&
                (adding?.engine === engine ? (
                  <form
                    className="mt-3 flex flex-wrap items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!adding.label.trim()) return;
                      connect({ engine, label: adding.label.trim() });
                      setAdding(null);
                    }}
                  >
                    <input
                      autoFocus
                      aria-label={`Label for another ${info.name} account`}
                      placeholder="e.g. UK ecom manager"
                      value={adding.label}
                      onChange={(e) => setAdding({ engine, label: e.target.value })}
                      className={cn(inputClass, "h-8 max-w-[220px] text-sm")}
                    />
                    <Button size="sm" variant="secondary" type="submit" disabled={!adding.label.trim()}>
                      <LogIn className="h-3.5 w-3.5" /> Sign in
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setAdding(null)}>
                      Cancel
                    </Button>
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={() => setAdding({ engine, label: "" })}
                    className="mt-2 inline-flex items-center gap-1 rounded-md px-1 py-1 text-sm font-medium text-accent-700 hover:underline"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add another account
                  </button>
                ))}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
