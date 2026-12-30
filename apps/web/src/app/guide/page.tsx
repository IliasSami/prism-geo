import type { Metadata } from "next";
import Link from "next/link";
import { ROLES } from "@prismgeo/core";
import { requirePage } from "@/lib/team/page";
import { can, permissionsOf } from "@/lib/team/actor";
import { accessConfig } from "@/lib/team/access";
import { activeBrandFromCookies } from "@/app/api/_lib/brand";
import { PAGE_GUIDES, TERMS } from "@/lib/guide";
import { CLAUDE_ABILITIES, claudeAddress } from "@/lib/claude";
import { ClaudeSteps } from "@/components/ClaudeSteps";
import { Card, CardHeader, LinkButton, PageHeader } from "@/components/ui";
import { FirstSteps } from "@/components/guide/FirstSteps";
import { GuideLines } from "@/components/guide/GuideLines";
import { AppCard } from "@/components/guide/AppCard";
import { SetupSteps } from "@/components/guide/SetupSteps";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Guide" };

/** How PrismGEO works, for the role that is reading: where to start, each page, and the words used. */
export default async function GuidePage() {
  const actor = await requirePage("view.summary");
  const brand = await activeBrandFromCookies();
  const permissions = permissionsOf(actor);
  const pages = PAGE_GUIDES.filter((p) => permissions.includes(p.needs) && (!p.teamOnly || accessConfig().enabled));
  // People who only see the summary would get nothing useful from Claude
  const claude = can(actor, "view.insights") ? claudeAddress(accessConfig().enabled) : null;
  return (
    <div className="space-y-6">
      <PageHeader title="Guide" description="PrismGEO asks AI assistants the questions your buyers ask, keeps their real answers, and counts who gets named and cited." />

      {can(actor, "settings.manage") && brand && <SetupSteps brand={brand} always />}
      {!brand && can(actor, "clients.manage") && (
        <Card>
          <CardHeader title="Start by adding a client" description="The brand to measure, its competitors, and the questions its buyers ask. It takes a few minutes." actions={<LinkButton variant="primary" href="/setup">Add a client</LinkButton>} />
        </Card>
      )}

      {brand && (
        <Card className="overflow-hidden">
          <CardHeader title="Where to start" description={`Your role is ${ROLES[actor.role].label}.`} />
          <FirstSteps role={actor.role} />
        </Card>
      )}

      <Card className="overflow-hidden">
        <CardHeader title="The pages" description="On a computer, the same help is behind the ? at the top of each page." />
        <ul className="divide-y divide-zinc-100">
          {pages.map((p) => (
            <li key={p.href} className="grid gap-x-8 gap-y-2 px-5 py-4 md:grid-cols-[14rem_1fr]">
              <div>
                <Link href={p.href} className="font-medium text-zinc-900 underline-offset-2 hover:text-accent-700 hover:underline">
                  {p.title}
                </Link>
                <p className="mt-0.5 text-sm text-zinc-500">{p.what}</p>
              </div>
              <GuideLines guide={p} permissions={permissions} />
            </li>
          ))}
        </ul>
      </Card>

      <AppCard mayManage={can(actor, "settings.manage")} />

      {claude && (
        <Card>
          <CardHeader
            title="Use it from Claude"
            description={`Ask in your own words. In your role, Claude can use: ${CLAUDE_ABILITIES.filter((a) => can(actor, a.needs) && !(a.needs === "data.export" && actor.brandIds)).map((a) => a.title.toLowerCase()).join(", ")}.`}
          />
          <ClaudeSteps address={claude} />
        </Card>
      )}

      <Card className="overflow-hidden">
        <CardHeader title="Words used here" />
        <dl className="divide-y divide-zinc-100">
          {TERMS.map((t) => (
            <div key={t.term} className="grid gap-x-8 gap-y-1 px-5 py-3 md:grid-cols-[14rem_1fr]">
              <dt className="font-medium text-zinc-900">{t.term}</dt>
              <dd className="text-base text-zinc-600">{t.meaning}</dd>
            </div>
          ))}
        </dl>
      </Card>

      {can(actor, "settings.manage") && (
        <p className="text-sm text-zinc-500">
          Installing, backups, several keys and the technical details are in the{" "}
          <a href="https://github.com/IliasSami/prism-geo#readme" target="_blank" rel="noreferrer" className="font-medium text-accent-700 hover:underline">
            documentation on GitHub
          </a>
          .
        </p>
      )}
    </div>
  );
}
