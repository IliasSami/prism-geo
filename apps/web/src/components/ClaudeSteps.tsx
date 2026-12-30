import { CopyButton } from "@/components/CopyButton";

const link = "font-medium text-accent-700 underline underline-offset-2 hover:text-accent-800";

/** How a person connects their own Claude through the team address. Used in Settings and the Guide. */
export function ClaudeSteps({ address }: { address: string }) {
  return (
    <div className="space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-3">
        <div className="min-w-0">
          <div className="text-sm font-medium text-zinc-700">Connector address</div>
          <div className="break-all font-mono text-sm text-zinc-900">{address}</div>
        </div>
        <CopyButton text={address} label="Copy address" />
      </div>
      <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed text-zinc-700">
        <li>
          <strong>With your team&apos;s plugin</strong> (a .zip file from your admin): in Claude, open{" "}
          <a href="https://claude.ai/customize/plugins/yours" target="_blank" rel="noreferrer" className={link}>
            your plugins
          </a>
          , choose <strong>Add → Upload plugin</strong> and select the file.
          <br />
          <strong>Without a plugin:</strong> open{" "}
          <a href="https://claude.ai/customize/connectors" target="_blank" rel="noreferrer" className={link}>
            Connectors
          </a>
          , add a custom connector and paste the address above.
        </li>
        <li>
          Choose <strong>Connect</strong> and sign in with your work address, the same way as on this website. No token is needed.
        </li>
        <li>Start a new chat and ask, for example: &ldquo;How often did AI assistants name us this week?&rdquo;</li>
      </ol>
      <p className="text-sm text-zinc-500">
        It works on claude.ai and in the Claude apps. On a Claude Team or Enterprise plan, an Owner adds the connector for everyone first. Your role here decides what Claude can see.
      </p>
    </div>
  );
}
