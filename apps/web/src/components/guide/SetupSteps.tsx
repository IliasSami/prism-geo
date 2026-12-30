import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { AlertTriangle, ArrowRight, Check } from "lucide-react";
import { getRawDb, getSettings, type BrandRecord } from "@prismgeo/db";
import { Card, CardHeader, LinkButton, cn, plural } from "@/components/ui";
import { RunAuditButton } from "@/components/CrawlModal";
import { setupCounts } from "@/components/insights/data";
import { getEngineViews, getLatestAudit } from "@/components/insights/engine-state";
import { HIDE_SETUP } from "@/lib/guide";
import { HideCard } from "./HideCard";

interface Step {
  done: boolean;
  warn?: boolean;
  title: string;
  detail: ReactNode;
  action?: ReactNode;
}

/** What is still missing, read from the data itself, so it is right however something was set up. */
function stepsFor(brand: BrandRecord): Step[] {
  const counts = setupCounts(brand.id);
  const latest = getLatestAudit(brand.id);
  const enginesOff = getEngineViews(brand.id).every((v) => !v.enabled);
  const running = Boolean(getRawDb().prepare("SELECT 1 FROM crawl_batches WHERE brand_id = ? AND status = 'running'").get(brand.id));
  const { providerLocation: location } = getSettings<{ providerLocation?: string }>("engine_settings", {});
  const { scheduleEnabled, schedulePromptsPerDay } = getSettings<{ scheduleEnabled?: boolean; schedulePromptsPerDay?: number }>("crawler_settings", {});
  const tried = counts.answers === 0 && !running && Boolean(latest);
  const go = (href: string, label: string, primary = false) => (
    <LinkButton href={href} variant={primary ? "primary" : "secondary"}>
      {label} <ArrowRight className="h-4 w-4" aria-hidden />
    </LinkButton>
  );

  const audit: Step = {
    done: counts.answers > 0,
    warn: tried,
    title: running && !counts.answers ? "The first audit is running" : tried ? "Tried a first audit: no answers yet" : "Run a first audit",
    detail: counts.answers
      ? `${plural(counts.answers, "answer")} stored`
      : running
        ? "Answers appear on Overview as they come in. You can leave this page."
        : enginesOff
          ? "Every engine is switched off in Settings, so an audit has nothing to ask. Switch at least one on first."
          : tried
            ? latest?.outcome.reason
              ? `${latest.outcome.reason.title}. Fix that, then run it again.`
              : "Every run failed. See Engines for the reason, then run it again."
            : "Start small: 10 questions, asked once each, take a few minutes.",
    action: running ? undefined : enginesOff ? (
      go("/settings?tab=engines", "Switch engines on", true)
    ) : tried ? (
      <div className="flex flex-wrap gap-2">
        {go("/engines", "See how to fix", true)}
        <RunAuditButton label="Run again" variant="secondary" />
      </div>
    ) : (
      <RunAuditButton label="Run audit" />
    ),
  };

  return [
    { done: counts.prompts > 0, title: "Add the questions your buyers ask", detail: counts.prompts ? `${plural(counts.prompts, "active question")}` : "Written the way a buyer would type them", action: go("/prompts", "Add questions") },
    { done: counts.competitors > 0, title: "Add the competitors to compare with", detail: counts.competitors ? `${counts.competitors} tracked` : "Name and website of each one", action: go("/settings?tab=competitors", "Add competitors") },
    { done: Boolean(location), title: "Choose where your buyers are", detail: location ? `Asked from ${location}` : "Answers differ by country. United States is used until you choose and save.", action: go("/settings?tab=engines", "Choose the country") },
    audit,
    {
      done: scheduleEnabled === true,
      title: "Turn on the daily audit",
      detail: scheduleEnabled ? `Up to ${plural(schedulePromptsPerDay ?? 15, "question")} a day${process.env.PRISMGEO_STANDBY_FILE || "__prismStorage" in globalThis ? "" : ", while PrismGEO is running"}` : "Asks some questions every day, so the numbers stay current without you",
      action: go("/settings?tab=schedule", "Open the schedule"),
    },
  ];
}

/**
 * The setup checklist for whoever runs PrismGEO. On Overview and Today it stays until everything
 * is done or it is put away; `always` keeps it (before the first answers, and on the Guide page).
 */
export async function SetupSteps({ brand, always = false }: { brand: BrandRecord; always?: boolean }) {
  const steps = stepsFor(brand);
  const left = steps.filter((s) => !s.done).length;
  if (!always && (!left || (await cookies()).has(HIDE_SETUP))) return null;
  // The first open step is the one to do now; the others are offered more quietly
  return (
    <Card className="overflow-hidden">
      <CardHeader
        title={left ? `Set up ${brand.name}` : `${brand.name} is set up`}
        description={left ? `${steps.length - left} of ${steps.length} steps done. Nothing is shown as a result until an engine has really answered.` : "Everything needed for steady results is in place."}
        actions={!always && <HideCard cookie={HIDE_SETUP} label="Hide" />}
      />
      <ol className="divide-y divide-zinc-100">
        {steps.map((s, i) => (
          <li key={i} className="flex flex-wrap items-center gap-4 px-5 py-4">
            <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold", s.done ? "bg-emerald-100 text-emerald-800" : s.warn ? "bg-amber-100 text-amber-800" : "bg-zinc-100 text-zinc-700")}>
              {s.done ? <Check className="h-4 w-4" aria-hidden /> : s.warn ? <AlertTriangle className="h-4 w-4" aria-hidden /> : i + 1}
              <span className="sr-only">{s.done ? "Done: " : s.warn ? "Needs attention: " : `Step ${i + 1}: `}</span>
            </span>
            <div className="min-w-0 flex-1 basis-52">
              <div className={cn("font-medium", s.done ? "text-zinc-500" : "text-zinc-900")}>{s.title}</div>
              <div className="text-sm text-zinc-500">{s.detail}</div>
            </div>
            {!s.done && s.action}
          </li>
        ))}
      </ol>
    </Card>
  );
}
