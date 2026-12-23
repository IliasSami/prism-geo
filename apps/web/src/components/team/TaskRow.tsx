"use client";

import { Badge, cn, inputClass } from "@/components/ui";
import type { TargetKind, TaskStatus } from "@prismgeo/db";

export interface TaskView {
  id: string;
  title: string;
  status: TaskStatus;
  ownerEmail: string | null;
  ownerName: string;
  due: string | null;
  version: number;
  target: { kind: TargetKind; id: string; label: string };
}
export type TaskPatch = Partial<Pick<TaskView, "status" | "ownerEmail" | "due">>;

export const STATUS_LABEL: Record<TaskStatus, string> = { open: "To do", doing: "In progress", done: "Done" };
const TARGET_LABEL: Record<TargetKind, string> = { client: "", question: "Question", answer: "Answer", source: "Source" };

/** "2026-12-24" as "24 Dec", without a time zone moving it to another day. */
export const dueLabel = (due: string) => new Date(`${due}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const localToday = () => new Date().toLocaleDateString("en-CA");

export function TaskRow({ task: t, people, busy, onChange, showTarget = false }: { task: TaskView; people: Array<{ email: string; name: string }>; busy: boolean; onChange: (patch: TaskPatch) => void; showTarget?: boolean }) {
  const late = t.status !== "done" && t.due !== null && t.due < localToday();
  const known = !t.ownerEmail || people.some((p) => p.email === t.ownerEmail);
  return (
    <li className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <div className={cn("font-medium", t.status === "done" ? "text-zinc-500 line-through" : "text-zinc-900")}>{t.title}</div>
        <div className="flex flex-wrap items-center gap-x-2 text-sm text-zinc-500">
          {showTarget && TARGET_LABEL[t.target.kind] && (
            <span className="min-w-0 break-words">
              {TARGET_LABEL[t.target.kind]}: {t.target.label}
            </span>
          )}
          {t.due && (late ? <Badge tone="danger">Late: {dueLabel(t.due)}</Badge> : <span>Due {dueLabel(t.due)}</span>)}
        </div>
      </div>
      <div className="flex shrink-0 gap-2">
        <div className="w-36">
          <select aria-label={`Who does: ${t.title}`} className={inputClass} disabled={busy} value={t.ownerEmail ?? ""} onChange={(e) => onChange({ ownerEmail: e.target.value || null })}>
            <option value="">Nobody yet</option>
            {!known && <option value={t.ownerEmail!}>{t.ownerName}</option>}
            {people.map((p) => (
              <option key={p.email} value={p.email}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div className="w-32">
          <select aria-label={`Status of: ${t.title}`} className={inputClass} disabled={busy} value={t.status} onChange={(e) => onChange({ status: e.target.value as TaskStatus })}>
            {(Object.keys(STATUS_LABEL) as TaskStatus[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </div>
      </div>
    </li>
  );
}
