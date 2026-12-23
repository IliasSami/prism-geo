"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardHeader, Field, Notice, inputClass, textareaClass } from "@/components/ui";
import { send } from "@/components/team/send";
import { LIMITS, questionLines, tooLongMessage } from "@/app/api/_lib/limits";

interface Answer {
  merged: boolean;
  leftOut: { answered: number; requested: number };
}

/** Two short forms: questions (one per line) and a competitor. */
export function SuggestForms({ brandId }: { brandId: string }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [competitor, setCompetitor] = useState({ name: "", domain: "" });
  const [reason, setReason] = useState({ questions: "", competitor: "" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const lines = questionLines(text);
  const problem = tooLongMessage(lines.tooLong);

  const submit = async (body: object): Promise<boolean> => {
    setBusy(true);
    setMessage(null);
    try {
      const a = await send<Answer>("POST", "/api/requests", { brandId, ...body });
      const skipped = [a.leftOut.answered && `${a.leftOut.answered} already tracked`, a.leftOut.requested && `${a.leftOut.requested} already suggested`].filter(Boolean).join(", ");
      setMessage({ ok: true, text: `${a.merged ? "Someone suggested this already; you were added to it." : "Sent. Someone who can decide it sees it now."}${skipped ? ` Left out: ${skipped}.` : ""}` });
      return true;
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
      return false;
    } finally {
      setBusy(false);
      router.refresh();
    }
  };

  return (
    <div className="space-y-4">
      {message && <Notice tone={message.ok ? "success" : "danger"}>{message.text}</Notice>}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Suggest questions" />
          <form
            className="space-y-4 p-5"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await submit({ kind: "questions", prompts: lines.questions, reason: reason.questions })) setText(""), setReason({ ...reason, questions: "" });
            }}
          >
            <Field label="Questions, one per line" htmlFor="suggest-questions" hint={problem ?? "Write them the way a buyer would ask an AI assistant."}>
              <textarea id="suggest-questions" rows={3} className={textareaClass} value={text} onChange={(e) => setText(e.target.value)} />
            </Field>
            <Field label="Why (optional)" htmlFor="suggest-questions-why">
              <input id="suggest-questions-why" maxLength={500} className={inputClass} value={reason.questions} onChange={(e) => setReason({ ...reason, questions: e.target.value })} />
            </Field>
            <Button type="submit" variant="primary" disabled={busy || !lines.questions.length || Boolean(problem) || lines.questions.length > LIMITS.prompts}>
              Send
            </Button>
          </form>
        </Card>
        <Card>
          <CardHeader title="Suggest a competitor" />
          <form
            className="space-y-4 p-5"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await submit({ kind: "competitor", ...competitor, reason: reason.competitor })) setCompetitor({ name: "", domain: "" }), setReason({ ...reason, competitor: "" });
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name" htmlFor="suggest-name">
                <input id="suggest-name" required minLength={2} maxLength={LIMITS.name} className={inputClass} value={competitor.name} onChange={(e) => setCompetitor({ ...competitor, name: e.target.value })} />
              </Field>
              <Field label="Website" htmlFor="suggest-domain">
                <input id="suggest-domain" required placeholder="example.com" className={inputClass} value={competitor.domain} onChange={(e) => setCompetitor({ ...competitor, domain: e.target.value })} />
              </Field>
            </div>
            <Field label="Why (optional)" htmlFor="suggest-competitor-why">
              <input id="suggest-competitor-why" maxLength={500} className={inputClass} value={reason.competitor} onChange={(e) => setReason({ ...reason, competitor: e.target.value })} />
            </Field>
            <Button type="submit" variant="primary" disabled={busy}>
              Send
            </Button>
          </form>
        </Card>
      </div>
    </div>
  );
}
