"use client";

import { useEffect, useState } from "react";
import { ENGINE_IDS, ENGINES } from "@prismgeo/core";
import { ArrowRight } from "lucide-react";
import { Badge, Card, CardHeader, cn, type Tone } from "@/components/ui";
import type { KeyStatus } from "./ApiKeyField";

interface Session {
  engine: string;
  account: string;
  label: string | null;
  active: boolean;
  state: "signed_in" | "not_signed_in" | "expired" | "checking" | "not_connected";
}

type Service = "dataforseo" | "serpapi" | "apify" | "openai" | "gemini" | "perplexity";
const SERVICE: Record<Service, { name: string; paid: boolean }> = {
  serpapi: { name: "SerpApi", paid: false },
  gemini: { name: "Gemini key", paid: false },
  dataforseo: { name: "DataForSEO", paid: true },
  openai: { name: "OpenAI", paid: true },
  perplexity: { name: "Perplexity key", paid: true },
  apify: { name: "Apify", paid: true },
};

const split = (v: string | undefined) => String(v ?? "").split(/[\s,;]+/).filter(Boolean);

/**
 * Settings → Engines & access, first card: for each engine, the browser account it uses, the keys
 * saved for it and how well they work, and the order an audit tries them in. Reads what is saved
 * (not the unsaved draft), so it shows what the next audit does.
 */
export function AccessOverview({
  enabled,
  mode,
  saved,
  keyStatus,
  paidCapUsd,
}: {
  enabled: Record<string, unknown>;
  mode: string;
  /** Saved keys per service, masked, one per line. */
  saved: Record<string, string>;
  keyStatus: Record<string, KeyStatus[]> | undefined;
  paidCapUsd: number;
}) {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  useEffect(() => {
    fetch("/api/engines/sessions", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setSessions(Array.isArray(d?.sessions) ? d.sessions : []))
      .catch(() => setSessions([]));
  }, []);

  const keyChip = (svc: Service) => {
    const total = split(saved[svc]).length;
    if (!total) return null;
    const st = keyStatus?.[svc];
    const working = st ? st.filter((s) => s.status === "connected" || s.status === "saved").length : null;
    const tone: Tone = working === null ? "neutral" : working === total ? "success" : working === 0 ? "danger" : "warning";
    const text = working === null ? `${total} saved` : `${working} of ${total} working`;
    return { svc, total, tone, text };
  };

  return (
    <Card>
      <CardHeader
        title="Accounts and keys"
        description="What each engine is asked through, in the order an audit tries it: the browser on the PrismGEO computer first (signed in when an account is connected), then free key allowances, then paid routes within today's limit. Add or check accounts and keys in the sections below."
      />
      <div className="overflow-x-auto p-5 pt-3">
        <table className="w-full min-w-[640px] text-left text-sm">
          <caption className="sr-only">Accounts and keys per engine</caption>
          <thead>
            <tr className="border-b border-zinc-200 text-xs uppercase tracking-wide text-zinc-500">
              <th scope="col" className="py-2 pr-4 font-medium">Engine</th>
              <th scope="col" className="py-2 pr-4 font-medium">Browser account</th>
              <th scope="col" className="py-2 pr-4 font-medium">Keys</th>
              <th scope="col" className="py-2 font-medium">Asked through, in order</th>
            </tr>
          </thead>
          <tbody>
            {ENGINE_IDS.map((id) => {
              const info = ENGINES[id];
              const off = enabled[id] === false;
              const accounts = (sessions ?? []).filter((s) => s.engine === id);
              const active = accounts.find((s) => s.active);
              const connected = accounts.filter((s) => s.state === "signed_in").length;
              const chips = info.routes.keyed.map(keyChip).filter((c): c is NonNullable<ReturnType<typeof keyChip>> => c !== null);
              const usable = chips.filter((c) => c.tone !== "danger");
              const browser = info.routes.browser && mode !== "byok" ? [active ? `Browser, signed in${active.label ? ` (${active.label})` : ""}` : "Browser, logged out"] : [];
              const keyed = mode === "stealth" ? [] : usable.map((c) => `${SERVICE[c.svc].name}${c.total > 1 ? ` (${c.total} keys)` : ""}${SERVICE[c.svc].paid ? ` · paid, up to $${paidCapUsd.toFixed(2)}/day` : ""}`);
              // "Keys and provider only": a key route replaces the browser; engines without one still use it
              const order = mode === "byok" && keyed.length === 0 && info.routes.browser ? [active ? "Browser, signed in" : "Browser, logged out"] : [...browser, ...keyed];
              const needsAccount = info.routes.signIn === "required" && !active;
              return (
                <tr key={id} className={cn("border-b border-zinc-100 align-top", off && "opacity-50")}>
                  <th scope="row" className="py-2.5 pr-4 font-medium text-zinc-900">
                    {info.label}
                    {off && <span className="ml-2 text-xs font-normal text-zinc-500">Off</span>}
                  </th>
                  <td className="py-2.5 pr-4">
                    {!info.routes.browser ? (
                      <span className="text-zinc-500">None: Google blocks automated browsers here</span>
                    ) : sessions === null ? (
                      <span className="text-zinc-400">Checking…</span>
                    ) : connected > 0 ? (
                      <span className="flex flex-wrap items-center gap-1.5">
                        <Badge tone="success">Signed in</Badge>
                        <span className="text-zinc-600">
                          {active?.label || (active?.account === "default" ? "Main account" : active?.account)}
                          {accounts.length > 1 ? ` · ${connected} of ${accounts.length} accounts` : ""}
                        </span>
                      </span>
                    ) : info.routes.signIn === "required" ? (
                      <Badge tone="danger">Needs a signed-in account</Badge>
                    ) : (
                      <span className="text-zinc-600">Logged out{accounts.some((s) => s.state === "expired" || s.state === "not_signed_in") ? " (a saved session expired)" : ""}</span>
                    )}
                  </td>
                  <td className="py-2.5 pr-4">
                    {info.routes.keyed.length === 0 ? (
                      <span className="text-zinc-500">No key route</span>
                    ) : chips.length === 0 ? (
                      <span className="text-zinc-500">None saved</span>
                    ) : (
                      <span className="flex flex-wrap gap-1.5">
                        {chips.map((c) => (
                          <Badge key={c.svc} tone={c.tone} title={`${SERVICE[c.svc].name}: ${c.text}`}>
                            {SERVICE[c.svc].name} · {c.text}
                          </Badge>
                        ))}
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 text-zinc-700">
                    {off ? (
                      <span className="text-zinc-500">Not asked</span>
                    ) : needsAccount ? (
                      <span className="text-red-700">Not asked until an account is signed in</span>
                    ) : order.length === 0 ? (
                      <span className="text-red-700">No route: add a key below</span>
                    ) : (
                      <span className="flex flex-wrap items-center gap-1">
                        {order.map((step, i) => (
                          <span key={step} className="inline-flex items-center gap-1">
                            {i > 0 && <ArrowRight className="h-3 w-3 text-zinc-400" aria-label="then" />}
                            {step}
                          </span>
                        ))}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
