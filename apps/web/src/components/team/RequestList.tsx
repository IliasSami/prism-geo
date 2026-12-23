"use client";

import { useRef, useState, type ReactNode } from "react";
import type { RequestKind, RequestStatus } from "@prismgeo/db";
import { Badge, Button, Notice, engineLabel, plural, type Tone } from "@/components/ui";
import { LocalTime } from "@/components/LocalTime";
import { useAction } from "./useAction";
import { send } from "./send";

/** A request as the pages show it, built on the server (requestView). */
export interface RequestView {
  id: string;
  kind: RequestKind;
  status: RequestStatus;
  title: string;
  lines: string[];
  engines: string[];
  answered: number;
  total: number;
  waiting: string | null;
  reason: string | null;
  note: string | null;
  createdName: string;
  createdAt: string;
  decidedBy: string | null;
  supporters: string[];
  mayDecide: boolean;
  mayCancel: boolean;
  maySupport: boolean;
}

const STATUS: Record<RequestStatus, { label: string; tone: Tone }> = {
  open: { label: "Waiting for a decision", tone: "warning" },
  queued: { label: "In the queue", tone: "info" },
  running: { label: "Running", tone: "accent" },
  done: { label: "Done", tone: "success" },
  declined: { label: "Declined", tone: "outline" },
  cancelled: { label: "Cancelled", tone: "outline" },
  failed: { label: "Not finished", tone: "danger" },
};

/** Questions of one request shown without unfolding. */
const SHOWN = 5;

const DONE = { approve: "Approved.", decline: "Declined.", cancel: "Cancelled.", support: "You were added to it." } as const;
type Action = keyof typeof DONE;

/** Stays on the page when the last request is gone (`empty`), so what happened to it can be read. */
export function RequestList({ requests, empty }: { requests: RequestView[]; empty?: ReactNode }) {
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  const status = useRef<HTMLDivElement>(null);
  const act = async (r: RequestView, action: Action) => {
    let note: string | undefined;
    if (action === "decline") {
      const typed = window.prompt(`Why not? ${r.createdName} sees this (you can leave it empty).`);
      if (typed === null) return;
      note = typed.trim() || undefined;
    }
    setDone(null);
    if (await run(() => send("PATCH", "/api/requests", { id: r.id, action, note }))) setDone(`${r.title}: ${DONE[action]}`);
    // The button that was pressed is usually gone now
    status.current?.focus();
  };
  return (
    <>
      <div ref={status} role="status" tabIndex={-1} className="outline-none">
        {(error || done) && (
          <div className="p-4">
            <Notice tone={error ? "danger" : "success"}>{error || done}</Notice>
          </div>
        )}
      </div>
      {requests.length === 0 && empty}
      <ul className="divide-y divide-zinc-100">
        {requests.map((r) => (
          <li key={r.id} className="flex flex-col gap-3 px-5 py-4 md:flex-row md:items-start">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-zinc-900">{r.title}</span>
                <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
              </div>
              {r.lines.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-5 text-base text-zinc-800">
                  {r.lines.slice(0, SHOWN).map((l) => (
                    <li key={l} className="break-words">
                      {l}
                    </li>
                  ))}
                </ul>
              )}
              {r.lines.length > SHOWN && (
                <details>
                  <summary className="cursor-pointer text-sm font-medium text-accent-700">{r.lines.length - SHOWN} more</summary>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5 text-base text-zinc-800">
                    {r.lines.slice(SHOWN).map((l) => (
                      <li key={l} className="break-words">
                        {l}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {r.kind === "audit" && (
                <p className="text-sm text-zinc-600 tabular">
                  {r.engines.length > 0 && <>{r.engines.map(engineLabel).join(", ")} · </>}
                  {r.answered} of {plural(r.total, "answer")}
                </p>
              )}
              {r.waiting && <p className="text-sm text-zinc-600">{r.waiting}</p>}
              {r.reason && <p className="whitespace-pre-wrap break-words text-sm text-zinc-700">“{r.reason}”</p>}
              <p className="text-sm text-zinc-500">
                {r.createdName}
                {r.supporters.length > 0 && <>, also wanted by {r.supporters.join(", ")}</>} · <LocalTime iso={r.createdAt} />
                {r.decidedBy && r.decidedBy !== r.createdName && <> · decided by {r.decidedBy}</>}
              </p>
              {r.note && <p className="text-sm text-zinc-700">{r.note}</p>}
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              {r.mayDecide && r.status === "open" && (
                <>
                  <Button size="sm" variant="primary" disabled={busy} onClick={() => act(r, "approve")}>
                    Approve
                  </Button>
                  <Button size="sm" disabled={busy} onClick={() => act(r, "decline")}>
                    Decline
                  </Button>
                </>
              )}
              {r.maySupport && (
                <Button size="sm" disabled={busy} onClick={() => act(r, "support")}>
                  I want this too
                </Button>
              )}
              {r.mayCancel && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => window.confirm(r.status === "running" ? "Stop this audit? Answers so far are kept." : "Cancel this request?") && void act(r, "cancel")}>
                  {r.status === "running" ? "Stop" : "Cancel"}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
