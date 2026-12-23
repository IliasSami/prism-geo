"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, Field, Notice, inputClass } from "@/components/ui";
import { Markdown, makeHighlighter } from "@/components/answers/Markdown";
import { send } from "@/components/team/send";

const plain = makeHighlighter([]);
export function FrozenReportText({ markdown }: { markdown: string }) {
  return <Markdown text={markdown} highlight={plain} />;
}

export function FreezeForm({ brandId }: { brandId: string }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card>
      <form
        className="space-y-3 p-5"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            const { report } = await send<{ report: { id: string } }>("POST", "/api/reports", { brandId, title });
            setTitle("");
            router.push(`/reports?id=${encodeURIComponent(report.id)}`);
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Notice tone="danger">{error}</Notice>}
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-60 flex-1">
            <Field label="Keep today's numbers as" htmlFor="report-title">
              <input id="report-title" required minLength={3} maxLength={120} placeholder="December review" className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} />
            </Field>
          </div>
          <Button type="submit" variant="primary" disabled={busy}>
            Keep report
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function RemoveReport({ id, title }: { id: string; title: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button
        variant="danger"
        onClick={async () => {
          if (!window.confirm(`Delete "${title}"? This cannot be undone.`)) return;
          try {
            await send("DELETE", "/api/reports", { id });
            router.push("/reports");
            router.refresh();
          } catch (err) {
            setError((err as Error).message);
          }
        }}
      >
        Delete
      </Button>
      {error && <span role="alert" className="text-sm text-red-700">{error}</span>}
    </>
  );
}
