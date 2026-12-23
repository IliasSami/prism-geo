"use client";

import { useState } from "react";
import Link from "next/link";
import { Pencil, Trash2 } from "lucide-react";
import { Button, IconButton, cn, inputClass } from "@/components/ui";
import type { Target, TaskStatus } from "@prismgeo/db";
import { Due } from "./Due";
import { STATUS_LABEL, TARGET_LABEL, targetHref } from "./labels";

export interface TaskView {
  id: string;
  title: string;
  status: TaskStatus;
  ownerEmail: string | null;
  ownerName: string;
  due: string | null;
  version: number;
  target: Target;
  mayDelete: boolean;
}
/** `version`: the one an edit began with, when that is not the current one. */
export type TaskPatch = Partial<Pick<TaskView, "title" | "status" | "ownerEmail" | "due" | "version">>;

export function TaskRow({
  task: t,
  people,
  busy,
  onChange,
  onDelete,
  showTarget = false,
}: {
  task: TaskView;
  people: Array<{ email: string; name: string }>;
  busy: boolean;
  onChange: (patch: TaskPatch) => Promise<boolean>;
  onDelete: () => void;
  showTarget?: boolean;
}) {
  const [edit, setEdit] = useState<{ title: string; due: string; version: number } | null>(null);
  const known = !t.ownerEmail || people.some((p) => p.email === t.ownerEmail);
  // Selects stay enabled while saving: disabling one drops keyboard focus out of the list
  return (
    <li className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center" aria-busy={busy}>
      {edit ? (
        <form
          className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            await onChange({ title: edit.title, due: edit.due || null, version: edit.version });
            // Also when it was refused: the row then shows the current version, with the reason above
            setEdit(null);
          }}
        >
          <div className="min-w-48 flex-1">
            <input aria-label="Task" autoFocus required minLength={3} maxLength={200} className={inputClass} value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
          </div>
          <div className="w-40">
            <input aria-label="Due" type="date" className={inputClass} value={edit.due} onChange={(e) => setEdit({ ...edit, due: e.target.value })} />
          </div>
          <Button type="submit" size="sm" variant="primary" disabled={busy}>
            Save
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>
            Cancel
          </Button>
          {t.mayDelete && (
            <IconButton aria-label="Delete task" tone="danger" disabled={busy} onClick={() => window.confirm(`Delete "${t.title}"? This cannot be undone.`) && onDelete()}>
              <Trash2 className="h-4 w-4" />
            </IconButton>
          )}
        </form>
      ) : (
        <>
          <div className="min-w-0 flex-1">
            <div className={cn("break-words font-medium", t.status === "done" ? "text-zinc-500 line-through" : "text-zinc-900")}>{t.title}</div>
            <div className="flex flex-wrap items-center gap-x-2 text-sm text-zinc-500">
              {showTarget && TARGET_LABEL[t.target.kind] && (
                <Link href={targetHref(t.target)} className="min-w-0 break-words underline-offset-2 hover:text-accent-700 hover:underline">
                  {TARGET_LABEL[t.target.kind]}: {t.target.label}
                </Link>
              )}
              <Due due={t.due} done={t.status === "done"} />
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <IconButton aria-label={`Edit task: ${t.title}`} onClick={() => setEdit({ title: t.title, due: t.due ?? "", version: t.version })}>
              <Pencil className="h-4 w-4" />
            </IconButton>
            {people.length > 1 && (
              <div className="w-36">
                <select aria-label={`Who does: ${t.title}`} className={inputClass} value={t.ownerEmail ?? ""} onChange={(e) => void onChange({ ownerEmail: e.target.value || null })}>
                  <option value="">Nobody yet</option>
                  {!known && <option value={t.ownerEmail!}>{t.ownerName}</option>}
                  {people.map((p) => (
                    <option key={p.email} value={p.email}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="w-32">
              <select aria-label={`Status of: ${t.title}`} className={inputClass} value={t.status} onChange={(e) => void onChange({ status: e.target.value as TaskStatus })}>
                {(Object.keys(STATUS_LABEL) as TaskStatus[]).map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABEL[s]}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </>
      )}
    </li>
  );
}
