"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ListTodo, Plus } from "lucide-react";
import { Button, Card, CardHeader, EmptyState, Field, Notice, cn, inputClass } from "@/components/ui";
import { send } from "@/components/team/send";
import { TaskRow, type TaskPatch, type TaskView } from "@/components/team/TaskRow";

const EMPTY = { title: "", ownerEmail: "", due: "" };

export function TasksClient({ brandId, tasks, people, me }: { brandId: string; tasks: TaskView[]; people: Array<{ email: string; name: string }>; me: string | null }) {
  const router = useRouter();
  const [mine, setMine] = useState(false);
  const [form, setForm] = useState({ ...EMPTY, ownerEmail: me ?? "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
      router.refresh();
    }
  };
  const shown = mine ? tasks.filter((t) => t.ownerEmail === me) : tasks;
  const open = shown.filter((t) => t.status !== "done");
  const done = shown.filter((t) => t.status === "done");
  const row = (t: TaskView) => <TaskRow key={t.id} task={t} people={people} busy={busy} showTarget onChange={(patch: TaskPatch) => void change(() => send("PATCH", "/api/tasks", { id: t.id, version: t.version, ...patch }))} />;

  return (
    <div className="space-y-6">
      {error && <Notice tone="danger">{error}</Notice>}
      <Card>
        <CardHeader title="Add a task" />
        <form
          className="grid gap-4 p-5 md:grid-cols-[1fr_12rem_10rem_auto] md:items-end"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await change(() => send("POST", "/api/tasks", { brandId, title: form.title, ownerEmail: form.ownerEmail || null, due: form.due || null }))) setForm({ ...EMPTY, ownerEmail: form.ownerEmail });
          }}
        >
          <Field label="What has to be done" htmlFor="new-title">
            <input id="new-title" required minLength={3} maxLength={200} className={inputClass} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </Field>
          <Field label="Who does it" htmlFor="new-owner">
            <select id="new-owner" className={inputClass} value={form.ownerEmail} onChange={(e) => setForm({ ...form, ownerEmail: e.target.value })}>
              <option value="">Nobody yet</option>
              {people.map((p) => (
                <option key={p.email} value={p.email}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Due" htmlFor="new-due">
            <input id="new-due" type="date" className={inputClass} value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} />
          </Field>
          <Button type="submit" variant="primary" disabled={busy}>
            <Plus className="h-4 w-4" aria-hidden /> Add
          </Button>
        </form>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader
          title={`To do (${open.length})`}
          actions={
            me && (
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-zinc-100 p-1" role="group" aria-label="Whose tasks">
                {[false, true].map((m) => (
                  <button key={String(m)} type="button" aria-pressed={mine === m} onClick={() => setMine(m)} className={cn("h-8 rounded-md px-3 text-sm font-medium transition tap-target", mine === m ? "bg-white text-zinc-900 shadow-card" : "text-zinc-600 hover:text-zinc-900")}>
                    {m ? "Mine" : "Everyone's"}
                  </button>
                ))}
              </div>
            )
          }
        />
        {open.length === 0 ? <EmptyState icon={<ListTodo className="h-5 w-5" />} title="Nothing to do" description={mine ? "You have no unfinished tasks." : "Add a task above, or use Discuss next to a question, answer or source."} /> : <ul className="divide-y divide-zinc-100 px-2">{open.map(row)}</ul>}
      </Card>

      {done.length > 0 && (
        <Card className="overflow-hidden">
          <details>
            <summary className="cursor-pointer px-5 py-4 text-md font-semibold text-zinc-900 hover:bg-zinc-50">Done ({done.length})</summary>
            <ul className="divide-y divide-zinc-100 border-t border-zinc-100 px-2">{done.map(row)}</ul>
          </details>
        </Card>
      )}
    </div>
  );
}
