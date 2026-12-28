import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight } from "lucide-react";
import type { Role } from "@prismgeo/core";
import type { Target } from "@prismgeo/db";
import { activeBrandFromCookies } from "@/app/api/_lib/brand";
import { can } from "@/lib/team/actor";
import { requirePage } from "@/lib/team/page";
import { requestView } from "@/lib/team/request-view";
import { auditState, commentsFor, decisionsFor, hereNow, spending, tasksFor, trackingChanges } from "@/lib/team/today";
import { buildReport } from "@/lib/report";
import { rateBasis } from "@/components/insights/parts";
import { Badge, Card, CardHeader, PageHeader, Stat, engineLabel, plural } from "@/components/ui";
import { SetupSteps } from "@/components/guide/SetupSteps";
import { Welcome } from "@/components/guide/Welcome";
import { LocalTime } from "@/components/LocalTime";
import { RequestList } from "@/components/team/RequestList";
import { Due } from "@/components/team/Due";
import { STATUS_LABEL, TARGET_LABEL, targetHref } from "@/components/team/labels";
import { accessConfig } from "@/lib/team/access";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Today" };

type Block = "numbers" | "decisions" | "tasks" | "team" | "audits" | "spending" | "comments" | "changes";
/** What each role needs first. Blocks a role may not see are left out before anything is loaded. */
const ORDER: Partial<Record<Role, Block[]>> = {
  founder: ["numbers", "team", "spending", "comments", "changes", "audits"],
  decision_maker: ["numbers", "team", "comments", "changes"],
  content: ["tasks", "comments", "numbers", "changes"],
  analyst: ["tasks", "audits", "changes", "comments", "numbers"],
};
const DEFAULT_ORDER: Block[] = ["decisions", "tasks", "audits", "numbers", "spending", "changes", "comments"];

const linkCls = "tap-target inline-flex h-9 items-center gap-1 text-sm font-medium text-accent-700 hover:text-accent-800";
const usd = (n: number) => `$${n.toFixed(2)}`;

const DAILY: Record<ReturnType<typeof auditState>["daily"], string> = {
  off: "The daily audit is switched off.",
  later: "Today's daily audit has not started yet.",
  soon: "The daily audit starts within the hour.",
  due: "Today's daily audit is under way.",
  done: "Today's daily audit has run.",
};

/** The team's start page: what needs this person first, then what happened. */
export default async function TodayPage() {
  const actor = await requirePage("collab");
  const brand = await activeBrandFromCookies();
  if (!brand) redirect("/setup");
  const team = accessConfig().enabled;
  const here = team ? hereNow(brand.id) : [];

  const blocks: Record<Block, () => ReactNode> = {
    numbers: () => {
      const report = buildReport(brand);
      const you = report.entities.find((e) => e.isTarget);
      const rival = report.entities.find((e) => !e.isTarget && e.mentioned.hits > 0);
      if (!you || !report.allAnswers) return null;
      return (
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat label="Named in answers" tone="accent" href="/" value={you.mentioned.n ? `${you.mentioned.pct}%` : "–"} hint={you.mentioned.n ? `${rateBasis(you.mentioned)} · likely ${you.mentioned.low}–${you.mentioned.high}%` : "No unbranded answers yet"} />
          <Stat label="Your site cited" href="/citations" value={you.cited.n ? `${you.cited.pct}%` : "–"} hint={you.cited.n ? `${rateBasis(you.cited)} whose answers show sources` : "No answers with sources yet"} />
          <Stat label="Top rival" href="/visibility" value={rival?.name ?? "None yet"} valueClassName="text-xl leading-9" hint={rival ? `Named in ${rival.mentioned.pct}%` : "No tracked competitor named"} />
        </div>
      );
    },
    decisions: () => {
      if (!team || (!can(actor, "crawl.run") && !can(actor, "tracking.manage"))) return null;
      const open = decisionsFor(actor, brand.id);
      return (
        <Card className="overflow-hidden">
          <CardHeader title={`Waiting for your decision (${open.length})`} actions={<More href="/requests">All requests</More>} />
          <RequestList requests={open.slice(0, 5).map((r) => requestView(actor, r))} empty={<p className="px-5 py-5 text-base text-zinc-500">Nothing waits for you.</p>} />
        </Card>
      );
    },
    tasks: () => {
      const { mine } = tasksFor(actor, brand.id);
      return (
        <Card className="overflow-hidden">
          <CardHeader title="Your tasks" actions={<More href="/tasks">All tasks</More>} />
          <TaskList tasks={mine} empty="Nothing is assigned to you." />
        </Card>
      );
    },
    team: () => {
      const { team: tasks } = tasksFor(actor, brand.id);
      return (
        <Card className="overflow-hidden">
          <CardHeader title={`The team is working on (${tasks.length})`} actions={<More href="/tasks">All tasks</More>} />
          <TaskList tasks={tasks} empty="No open tasks." />
        </Card>
      );
    },
    audits: () => {
      if (!can(actor, "view.engines")) return null;
      const a = auditState(brand);
      return (
        <Card className="overflow-hidden">
          <CardHeader title="Audits" description={DAILY[a.daily]} actions={team && <More href="/requests">Requests</More>} />
          <div className="space-y-4 px-5 py-4 text-base text-zinc-800">
            <p className="tabular">
              {a.running ? (
                <>
                  Running now: {a.running.done} of {a.running.total} questions asked.
                </>
              ) : a.lastFinished ? (
                <>
                  Nothing is running. The last audit finished <LocalTime iso={a.lastFinished} />.
                </>
              ) : (
                "No audit has run yet."
              )}
              {a.queue.length > 0 && ` ${plural(a.queue.length, "audit")} from the team in the queue.`}
            </p>
            {a.fresh.length > 0 && (
              <div>
                <div className="mb-2 text-sm font-medium text-zinc-700">Questions answered in the last 7 days, of {a.active}</div>
                <ul className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
                  {a.fresh.map((f) => (
                    <li key={f.engine} className="flex items-center gap-3 text-sm">
                      <span className="w-36 shrink-0 text-zinc-700">{engineLabel(f.engine)}</span>
                      <span className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-200" aria-hidden>
                        <span className="absolute inset-y-0 left-0 rounded-full bg-accent-600" style={{ width: `${a.active ? Math.min(100, (f.n / a.active) * 100) : 0}%` }} />
                      </span>
                      <span className="w-8 text-right text-zinc-900 tabular">{f.n}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </Card>
      );
    },
    spending: () => {
      if (!can(actor, "view.spend")) return null;
      const s = spending();
      return (
        <Card className="overflow-hidden">
          <CardHeader title="Spending" description="All clients together, UTC days" />
          <dl className="grid gap-4 px-5 py-4 sm:grid-cols-3">
            <Figure label="Paid answers today" value={usd(s.todayUsd)} hint={s.dailyLimitUsd > 0 ? `of ${usd(s.dailyLimitUsd)} at most` : "paid answers are off"} />
            <Figure label="Paid answers this month" value={usd(s.monthUsd)} hint="recorded with the answers" />
            <Figure label="SerpApi searches this month" value={String(s.searches)} hint={s.searchLimit ? `of ${s.searchLimit} at most` : "no limit set"} />
          </dl>
        </Card>
      );
    },
    comments: () => {
      const comments = commentsFor(actor, brand.id);
      if (!comments.length) return null;
      return (
        <Card className="overflow-hidden">
          <CardHeader title="Latest comments" />
          <ul className="divide-y divide-zinc-100">
            {comments.map((c) => (
              <li key={c.id}>
                <Link href={targetHref(c.target)} className="block px-5 py-3 transition-colors hover:bg-zinc-50">
                  <div className="text-sm text-zinc-500">
                    <span className="font-medium text-zinc-800">{c.authorName}</span> · <LocalTime iso={c.createdAt} />
                    {c.target.kind !== "client" && <> · {c.target.label}</>}
                  </div>
                  <p className="mt-0.5 line-clamp-2 break-words text-base text-zinc-800">{c.body}</p>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      );
    },
    changes: () => {
      const changes = trackingChanges(brand.id);
      if (!changes.length) return null;
      return (
        <Card className="overflow-hidden">
          <CardHeader title="Changes to what is measured" description="Numbers before and after one of these may not compare." />
          <ul className="divide-y divide-zinc-100">
            {changes.map((c) => (
              <li key={c.id} className="flex flex-wrap items-baseline justify-between gap-x-4 px-5 py-2.5 text-base text-zinc-800">
                <span>
                  {c.action}
                  {c.detail && <span className="text-zinc-500"> ({c.detail})</span>}
                </span>
                <span className="text-sm text-zinc-500">
                  {c.name} · <LocalTime iso={c.at} />
                </span>
              </li>
            ))}
          </ul>
        </Card>
      );
    },
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Today" description={`${brand.name}${here.length ? ` · here now: ${here.map((p) => p.name).join(", ")}` : ""}`} />
      <Welcome actor={actor} brandName={brand.name} />
      {can(actor, "settings.manage") && <SetupSteps brand={brand} />}
      {(ORDER[actor.role] ?? DEFAULT_ORDER).map((b) => (
        <div key={b} className="empty:hidden">
          {blocks[b]()}
        </div>
      ))}
    </div>
  );
}

function More({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className={linkCls}>
      {children} <ArrowRight className="h-4 w-4" aria-hidden />
    </Link>
  );
}

function Figure({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div>
      <dt className="text-sm text-zinc-500">{label}</dt>
      <dd className="text-xl font-semibold text-zinc-900 tabular">{value}</dd>
      <dd className="text-sm text-zinc-500">{hint}</dd>
    </div>
  );
}

function TaskList({ tasks, empty }: { tasks: Array<{ id: string; title: string; status: keyof typeof STATUS_LABEL; due: string | null; ownerName?: string; target: Target }>; empty: string }) {
  if (!tasks.length) return <p className="px-5 py-5 text-base text-zinc-500">{empty}</p>;
  return (
    <ul className="divide-y divide-zinc-100">
      {tasks.slice(0, 8).map((t) => (
        <li key={t.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 py-3">
          <span className="min-w-0">
            <span className="font-medium text-zinc-900">{t.title}</span>
            {t.target.kind !== "client" && (
              <Link href={targetHref(t.target)} className="block break-words text-sm text-zinc-500 underline-offset-2 hover:text-accent-700 hover:underline">
                {TARGET_LABEL[t.target.kind]}: {t.target.label}
              </Link>
            )}
          </span>
          <span className="flex items-center gap-2 text-sm text-zinc-500">
            {t.ownerName !== undefined && <span>{t.ownerName || "Nobody yet"}</span>}
            <Due due={t.due} done={t.status === "done"} />
            <Badge tone={t.status === "doing" ? "accent" : "outline"}>{STATUS_LABEL[t.status]}</Badge>
          </span>
        </li>
      ))}
    </ul>
  );
}
