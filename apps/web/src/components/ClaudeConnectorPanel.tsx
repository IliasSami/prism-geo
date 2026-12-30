"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, CardHeader, Notice } from "@/components/ui";
import { ClaudeSteps } from "@/components/ClaudeSteps";
import { CopyButton } from "@/components/CopyButton";
import { notRunning, OfflineError, request } from "@/components/request";
import { CLAUDE_ABILITIES, CLAUDE_CHANGES, whoCan } from "@/lib/claude";

interface ConnectorInfo {
  /** People sign in through a team login; the token then works on the PrismGEO computer only. */
  teamLogin: boolean;
  /** Where Claude connects with a person's own sign-in; null without a team address. */
  address: string | null;
  /** Set-up for Claude on the PrismGEO computer; null when the page is opened from elsewhere. */
  computer: { claudeDesktop: { configPath: string; config: unknown }; claudeCode: string; httpUrl: string; token: string } | null;
}

function CopyBlock({ label, text }: { label: string; text: string }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-zinc-700">{label}</span>
        <CopyButton text={text} />
      </div>
      <pre tabIndex={0} className="overflow-x-auto whitespace-pre rounded-lg bg-zinc-950 p-3 font-mono text-xs leading-5 text-zinc-100">
        {text}
      </pre>
    </div>
  );
}

/** Settings → Claude connector: how Claude connects to PrismGEO, what it can do and for whom. */
export default function ClaudeConnectorPanel() {
  const [info, setInfo] = useState<ConnectorInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await request("/api/connector", { cache: "no-store" });
      if (!res.ok) throw new Error();
      setInfo((await res.json()) as ConnectorInfo);
      setError(null);
    } catch (e) {
      setError(e instanceof OfflineError ? notRunning() : "The Claude setup could not be loaded.");
    }
  }, []);
  useEffect(() => void load(), [load]);

  return (
    <div className="space-y-6">
      {error && <Notice tone="danger" title={error} action={<Button size="sm" onClick={load}>Try again</Button>} />}
      {!info && !error && <div className="skeleton h-48 w-full" />}

      {info?.address && (
        <Card>
          <CardHeader
            title="Connect from anywhere"
            description="For everyone listed under People. Each person signs in as themselves, and Claude gets exactly the rights of their role."
            actions={<Badge tone="success">Recommended</Badge>}
          />
          <ClaudeSteps address={info.address} />
        </Card>
      )}
      {info?.teamLogin && !info.address && (
        <Notice tone="warning" title="The team address is not known">
          Set PRISMGEO_URL to your team address (https) and restart PrismGEO. The address for Claude then appears here.
        </Notice>
      )}

      <Card className="overflow-hidden">
        <CardHeader title="What Claude can do" description={info?.teamLogin ? "Claude is only offered the tools a person's role allows. The server checks it on every request." : "Claude reads the stored results. It never sees your API keys."} />
        <ul className="divide-y divide-zinc-100">
          {CLAUDE_ABILITIES.map((a) => (
            <li key={a.title} className="grid gap-x-8 gap-y-1 px-5 py-3 md:grid-cols-[1fr_16rem]">
              <div>
                <div className="font-medium text-zinc-900">{a.title}</div>
                <p className="text-sm text-zinc-600">{a.what}</p>
                <p className="mt-0.5 break-words font-mono text-xs text-zinc-500">{a.tools.join(", ")}</p>
              </div>
              {info?.teamLogin && <p className="text-sm text-zinc-600 md:pt-0.5"><span className="sr-only">For: </span>{whoCan(a.needs)}</p>}
            </li>
          ))}
        </ul>
      </Card>

      {info?.address && (
        <Card>
          <CardHeader title="Good to know" />
          <ul className="list-disc space-y-2 py-5 pl-9 pr-5 text-sm leading-relaxed text-zinc-700 marker:text-zinc-400">
            <li>
              <strong>Ask before changes.</strong> As an admin, your own Claude can also change what is tracked and start audits. In Claude, open the connector&apos;s tool permissions and let these ask first:{" "}
              <span className="break-words font-mono text-xs">{CLAUDE_CHANGES.join(", ")}</span>.
            </li>
            <li>
              <strong>Stop someone&apos;s access.</strong> Switch them off or remove them under People. Claude loses access with their next request.
            </li>
            <li>
              <strong>See what was done.</strong> Changes and data queries made through Claude are in the activity log under People, as &ldquo;Used Claude&rdquo;.
            </li>
            <li>
              <strong>&ldquo;Not a connector that Claude supports&rdquo;?</strong> The login does not accept Claude yet. In Cloudflare, switch on Managed OAuth for this address (
              <a href="https://github.com/IliasSami/prism-geo/blob/main/deploy/team-gateway/README.md#let-claude-sign-in" target="_blank" rel="noreferrer" className="font-medium text-accent-700 underline underline-offset-2">
                steps
              </a>
              ).
            </li>
          </ul>
        </Card>
      )}

      {info && !info.computer && (
        <Notice tone="info" title="Claude on the PrismGEO computer">
          Claude Desktop and Claude Code can also connect there without signing in, with full rights. Open this page on that computer to see the setup.
        </Notice>
      )}
      {info?.computer && (
        <Card>
          <CardHeader
            title={info.teamLogin ? "On this computer, without signing in" : "On this computer"}
            description="For Claude on the computer PrismGEO runs on. It has full rights, so keep the token private."
          />
          <div className="space-y-6 p-5">
            <div className="space-y-3">
              <p className="text-sm text-zinc-600">
                <strong className="text-zinc-900">Claude Desktop:</strong> open Settings → Developer → Edit Config, merge this into{" "}
                <span className="break-all font-mono text-xs">{info.computer.claudeDesktop.configPath}</span> and restart Claude.
              </p>
              <CopyBlock label="claude_desktop_config.json" text={JSON.stringify(info.computer.claudeDesktop.config, null, 2)} />
            </div>
            <div className="space-y-3">
              <p className="text-sm text-zinc-600">
                <strong className="text-zinc-900">Claude Code:</strong> run this once in a terminal.
              </p>
              <CopyBlock label="Terminal command" text={info.computer.claudeCode} />
            </div>
          </div>
        </Card>
      )}

      {info?.computer && !info.teamLogin && (
        <Card>
          <CardHeader title="On claude.ai and in the Claude apps" description="They connect over the internet, so PrismGEO needs an https address." />
          <div className="space-y-3 p-5 text-sm leading-relaxed text-zinc-700">
            <p>
              <strong className="text-zinc-900">For a team, or to use it for long:</strong> set up the{" "}
              <a href="https://github.com/IliasSami/prism-geo/blob/main/deploy/team-gateway/README.md" target="_blank" rel="noreferrer" className="font-medium text-accent-700 underline underline-offset-2">
                free team address
              </a>
              . Everyone then signs in as themselves and no token is shared.
            </p>
            <p>
              <strong className="text-zinc-900">For yourself, for a short time:</strong> open a tunnel, for example{" "}
              <span className="break-all font-mono text-xs">cloudflared tunnel --url {info.computer.httpUrl.replace("/api/mcp", "")}</span>. In Claude, add a custom connector with the tunnel&apos;s address followed by{" "}
              <span className="font-mono text-xs">/api/mcp</span>, choose an API key as the sign-in, and send the token below as the <span className="font-mono text-xs">Authorization</span> header.
            </p>
            <Notice tone="warning">This token is then the only thing protecting your data. Close the tunnel when you are done.</Notice>
            <CopyBlock label="Connector token" text={info.computer.token} />
          </div>
        </Card>
      )}
    </div>
  );
}
