"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { Badge, Button, Card, CardHeader, Field, Notice, buttonClass, inputClass, cn } from "../ui";
import { formatLocal } from "../LocalTime";
import { notRunning, OfflineError, request } from "../request";

type ChannelId = "alerts" | "team";
interface Channel {
  id: string;
  connectedAt: string;
  lastAt: string | null;
  error: string | null;
}
interface Status {
  alerts: Channel | null;
  team: Channel | null;
  problems: boolean;
  dailySummary: boolean;
}

const CHANNELS: Array<{ id: ChannelId; title: string; description: string; option: "problems" | "dailySummary"; optionLabel: string; optionHint: string }> = [
  {
    id: "alerts",
    title: "Problems",
    description: "For you: a private channel, or your own messages.",
    option: "problems",
    optionLabel: "Report problems",
    optionHint: "A missed audit, an engine without answers for two days, a human check or sign-in, a refused key, an empty balance. Each once, then once a day while it lasts.",
  },
  {
    id: "team",
    title: "Team",
    description: "The channel where your team follows the results.",
    option: "dailySummary",
    optionLabel: "Send a daily summary",
    optionHint: "One message when the day's questions are done: how many answers named each client, per engine.",
  },
];

/** Settings → Slack: how to make a webhook, and one connection per channel. Everything saves at once. */
export function SlackPanel() {
  const [status, setStatus] = useState<Status | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await request("/api/settings/slack", { cache: "no-store" });
      if (!res.ok) throw new Error();
      setStatus((await res.json()) as Status);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof OfflineError ? notRunning() : "The Slack connection could not be loaded.");
    }
  }, []);
  useEffect(() => void load(), [load]);

  /** Returns the reason when it did not work. */
  const send = async (body: object): Promise<string | null> => {
    try {
      const res = await request("/api/settings/slack", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if ("dailySummary" in data) setStatus(data as Status);
      return res.ok ? null : data.error || "That did not work. Try again.";
    } catch (e) {
      return e instanceof OfflineError ? notRunning() : "That did not work. Try again.";
    }
  };

  return (
    <>
      <Card>
        <CardHeader
          title="Create a webhook in Slack"
          description="A webhook is a secret address that lets PrismGEO post to one channel. It cannot read anything in your Slack."
          actions={
            <a href="https://api.slack.com/apps?new_app=1" target="_blank" rel="noreferrer" className={buttonClass("secondary", "sm")}>
              Open Slack <ExternalLink className="h-4 w-4" aria-hidden />
            </a>
          }
        />
        <ol className="list-decimal space-y-2 py-5 pl-10 pr-5 text-sm text-zinc-700">
          <li>Create a new app from scratch, name it PrismGEO and choose your workspace. Slack may ask an admin to approve it.</li>
          <li>Open <strong>Incoming Webhooks</strong> and switch on <strong>Activate Incoming Webhooks</strong>.</li>
          <li>Choose <strong>Add New Webhook to Workspace</strong>, pick the channel and allow it. For a private channel you must be a member.</li>
          <li>Copy the new address and paste it below. For a second channel, add another webhook to the same app.</li>
        </ol>
      </Card>
      {loadError && (
        <Notice tone="danger" title={loadError} action={<Button size="sm" onClick={load}>Try again</Button>} />
      )}
      {status && CHANNELS.map((c) => <ChannelCard key={c.id} channel={c} state={status[c.id]} on={status[c.option]} send={send} />)}
    </>
  );
}

function ChannelCard({ channel, state, on, send }: { channel: (typeof CHANNELS)[number]; state: Channel | null; on: boolean; send: (body: object) => Promise<string | null> }) {
  const [webhook, setWebhook] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const field = `slack-${channel.id}`;

  const run = async (body: object, success: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    const reason = await send(body);
    setBusy(false);
    setError(reason);
    if (!reason) {
      setDone(success);
      setWebhook("");
    }
  };

  return (
    <Card>
      <CardHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {channel.title}
            {state ? <Badge tone={state.error ? "danger" : "success"}>{state.error ? "Not working" : "Connected"}</Badge> : <Badge>Not connected</Badge>}
          </span>
        }
        description={channel.description}
      />
      <div className="space-y-4 p-5">
        {state ? (
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <div className="min-w-0 text-zinc-700">
              <span className="font-mono">{state.id}</span>
              <span className="text-zinc-500"> · connected {formatLocal(state.connectedAt)}</span>
              {state.lastAt && !state.error && <span className="text-zinc-500"> · last message {formatLocal(state.lastAt)}</span>}
              {state.error && !error && <p className="mt-1 text-red-700">{state.error}</p>}
            </div>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => run({ action: "test", channel: channel.id }, "Test sent. Look in Slack.")}>
                Send a test
              </Button>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => window.confirm("Disconnect this channel? PrismGEO forgets the address and stops posting there.") && run({ action: "disconnect", channel: channel.id }, "Disconnected.")}
              >
                Disconnect
              </Button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run({ action: "connect", channel: channel.id, webhook }, "Connected. A first message is in Slack.");
            }}
          >
            <Field label="Webhook address" htmlFor={field} hintId={`${field}-hint`} hint="PrismGEO sends a test message and saves the address only if Slack accepts it.">
              <div className="flex gap-2">
                <input
                  id={field}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="https://hooks.slack.com/services/…"
                  aria-describedby={error ? `${field}-error` : `${field}-hint`}
                  aria-invalid={Boolean(error)}
                  value={webhook}
                  onChange={(e) => setWebhook(e.target.value)}
                  className={cn(inputClass, "font-mono")}
                />
                <Button type="submit" variant="primary" disabled={busy || !webhook.trim()}>
                  {busy ? "Connecting…" : "Connect"}
                </Button>
              </div>
            </Field>
          </form>
        )}
        <div aria-live="polite" className="text-sm empty:hidden">
          {error && <p id={`${field}-error`} className="text-red-700">{error}</p>}
          {done && <p className="text-emerald-800">{done}</p>}
        </div>
        <label className={cn("flex items-start gap-3 text-sm", !state && "opacity-60")}>
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-accent-600"
            checked={on}
            disabled={!state || busy}
            onChange={(e) => run({ action: "switch", [channel.option]: e.target.checked }, "Saved.")}
          />
          <span>
            <span className="font-medium text-zinc-800">{channel.optionLabel}</span>
            <span className="block text-zinc-500">{channel.optionHint}</span>
          </span>
        </label>
      </div>
    </Card>
  );
}
