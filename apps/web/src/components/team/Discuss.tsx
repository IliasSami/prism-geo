"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { MessageCircle, Trash2 } from "lucide-react";
import type { TargetKind } from "@prismgeo/db";
import { Button, Field, IconButton, Notice, buttonClass, cn, inputClass, textareaClass } from "@/components/ui";
import { Drawer } from "@/components/answers/Drawer";
import { LocalTime } from "@/components/LocalTime";
import { OfflineError, request } from "@/components/request";
import { useCan, useViewer } from "./Access";
import { noteChange, useLiveCounts } from "./Live";
import { send } from "./send";
import { TaskRow, type TaskView } from "./TaskRow";

interface Discussion {
  comments: Array<{ id: string; body: string; author: string; createdAt: string; canDelete: boolean }>;
  tasks: TaskView[];
  people: Array<{ email: string; name: string }>;
  me: string | null;
}

/** Text typed but not sent, kept while this page is open: closing a panel by accident loses nothing. */
interface Draft {
  body: string;
  task: { title: string; ownerEmail: string; due: string } | null;
}
const drafts = new Map<string, Draft>();

/** Comments and tasks about one question, answer or source. */
export function DiscussPanel({ kind, id, brandId }: { kind: TargetKind; id: string; brandId?: string }) {
  const router = useRouter();
  const draftKey = `${brandId ?? ""}:${kind}:${id}`;
  const { version } = useLiveCounts();
  const team = useViewer()?.team;
  const [data, setData] = useState<Discussion | null>(null);
  const [body, setBody] = useState(() => drafts.get(draftKey)?.body ?? "");
  const [task, setTask] = useState<Draft["task"]>(() => drafts.get(draftKey)?.task ?? null);
  useEffect(() => {
    if (body || task) drafts.set(draftKey, { body, task });
    else drafts.delete(draftKey);
  }, [draftKey, body, task]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const qs = new URLSearchParams({ kind, id, ...(brandId ? { brandId } : {}) });
    try {
      const res = await request(`/api/comments?${qs}`, { cache: "no-store" });
      const d = await res.json().catch(() => null);
      if (!res.ok) throw new Error(d?.error || "The discussion could not be loaded.");
      setData(d as Discussion);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [kind, id, brandId]);
  // Again whenever the team's work changes, so an open discussion shows what others write
  useEffect(() => {
    void load();
  }, [load, version]);

  /** Forgets what was sent at once, also when the panel is closed before this has finished. */
  const sent = (part: keyof Draft) => {
    const d = drafts.get(draftKey);
    if (d) drafts.set(draftKey, { ...d, [part]: part === "body" ? "" : null });
  };

  /** Runs a change, then shows the result here and in the page behind. */
  const change = async (fn: () => Promise<unknown>): Promise<boolean> => {
    if (busy) return setError("The last change was still being saved. Make this one again."), false;
    setBusy(true);
    setError(null);
    let reached = true;
    try {
      await fn();
      return true;
    } catch (err) {
      reached = !(err instanceof OfflineError);
      setError((err as Error).message);
      return false;
    } finally {
      if (reached) {
        await load();
        router.refresh();
        noteChange();
      }
      setBusy(false);
    }
  };

  if (!data) return error ? <Notice tone="danger">{error}</Notice> : <div className="skeleton h-32 w-full" aria-busy="true" aria-label="Loading the discussion" />;
  const target = { kind, id };
  return (
    <div className="space-y-6">
      {error && <Notice tone="danger">{error}</Notice>}
      <section aria-label="Tasks">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-zinc-900">Tasks</h3>
          {!task && (
            <Button size="sm" onClick={() => setTask({ title: "", ownerEmail: data.me ?? "", due: "" })}>
              Add a task
            </Button>
          )}
        </div>
        {task && (
          <form
            className="mb-3 space-y-3 rounded-lg border border-zinc-200 p-3"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await change(async () => {
                await send("POST", "/api/tasks", { brandId, target, title: task.title, ownerEmail: task.ownerEmail || null, due: task.due || null });
                sent("task");
              })) setTask(null);
            }}
          >
            <Field label="What has to be done" htmlFor="task-title">
              <input id="task-title" autoFocus required minLength={3} maxLength={200} className={inputClass} value={task.title} onChange={(e) => setTask({ ...task, title: e.target.value })} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              {data.people.length > 1 && (
              <Field label="Who does it" htmlFor="task-owner">
                <select id="task-owner" className={inputClass} value={task.ownerEmail} onChange={(e) => setTask({ ...task, ownerEmail: e.target.value })}>
                  <option value="">Nobody yet</option>
                  {data.people.map((p) => (
                    <option key={p.email} value={p.email}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
              )}
              <Field label="Due" htmlFor="task-due">
                <input id="task-due" type="date" className={inputClass} value={task.due} onChange={(e) => setTask({ ...task, due: e.target.value })} />
              </Field>
            </div>
            <div className="flex gap-2">
              <Button type="submit" variant="primary" size="sm" disabled={busy}>
                Add task
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setTask(null)}>
                Cancel
              </Button>
            </div>
          </form>
        )}
        {data.tasks.length === 0 ? (
          !task && <p className="text-sm text-zinc-500">No tasks for this yet.</p>
        ) : (
          <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
            {data.tasks.map((t) => (
              <TaskRow key={t.id} task={t} people={data.people} busy={busy} onChange={(patch) => change(() => send("PATCH", "/api/tasks", { id: t.id, version: t.version, ...patch }))} onDelete={() => void change(() => send("DELETE", "/api/tasks", { id: t.id }))} />
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Comments">
        <h3 className="mb-2 text-sm font-semibold text-zinc-900">Comments</h3>
        {data.comments.length > 0 && (
          <ul className="mb-3 space-y-3">
            {data.comments.map((c) => (
              <li key={c.id} className="flex items-start gap-2">
                <div className="min-w-0 flex-1 rounded-lg bg-zinc-50 px-3 py-2">
                  <div className="text-xs text-zinc-500">
                    <span className="font-medium text-zinc-800">{c.author}</span> · <LocalTime iso={c.createdAt} />
                  </div>
                  <p className="mt-0.5 whitespace-pre-wrap break-words text-base text-zinc-800">{c.body}</p>
                </div>
                {c.canDelete && (
                  <IconButton aria-label={`Delete the comment by ${c.author}`} tone="danger" disabled={busy} onClick={() => window.confirm("Delete this comment?") && void change(() => send("DELETE", "/api/comments", { id: c.id }))}>
                    <Trash2 className="h-4 w-4" />
                  </IconButton>
                )}
              </li>
            ))}
          </ul>
        )}
        <form
          className="space-y-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (body.trim() && (await change(async () => {
                await send("POST", "/api/comments", { brandId, target, body });
                sent("body");
              }))) setBody("");
          }}
        >
          <textarea aria-label="Write a comment" placeholder={team ? "Write a comment for the team" : "Write a note"} rows={3} maxLength={4000} className={textareaClass} value={body} onChange={(e) => setBody(e.target.value)} />
          <Button type="submit" size="sm" disabled={busy || !body.trim()}>
            Comment
          </Button>
        </form>
      </section>
    </div>
  );
}

/** Opens the discussion of one thing; shows how much is there already. */
export function DiscussButton({ kind, id, label, brandId, count = 0, compact = false }: { kind: TargetKind; id: string; label: string; brandId?: string; count?: number; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!useCan("collab")) return null;
  const name = count ? `Discuss (${count})` : "Discuss";
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`${name}: ${label}`}
        title={name}
        className={compact ? "inline-flex h-9 min-w-9 items-center justify-center gap-1 rounded-lg px-2 text-sm text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 tap-target" : buttonClass("secondary", "sm")}
      >
        <MessageCircle className={cn("h-4 w-4", count > 0 && "text-accent-600")} aria-hidden />
        {compact ? count > 0 && <span className="tabular">{count}</span> : name}
      </button>
      <Drawer open={open} onClose={() => setOpen(false)} title={label} label="Discussion">
        {open && <DiscussPanel kind={kind} id={id} brandId={brandId} />}
      </Drawer>
    </>
  );
}
