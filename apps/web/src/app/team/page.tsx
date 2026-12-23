import type { Metadata } from "next";
import { requirePage } from "@/lib/team/page";
import { accessConfig, companyDomains } from "@/lib/team/access";
import { Notice, PageHeader } from "@/components/ui";
import { TeamClient } from "./TeamClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "People" };

/** People and roles: who may open PrismGEO, what each role allows, and what was done. */
export default async function TeamPage() {
  await requirePage("team.manage");
  const config = accessConfig();
  const ready = config.issuer && config.audience;
  return (
    <div className="space-y-6">
      <PageHeader title="People" description="Who can open PrismGEO, what they can do, and which clients they see." />
      {!config.enabled ? (
        <Notice tone="info" title="Team login is not switched on yet">
          You can add people and preview each role now. They can sign in once a secure address is connected.
        </Notice>
      ) : !ready ? (
        <Notice tone="danger" title="Team login is not set up correctly, so nobody can sign in">
          Check PRISMGEO_ACCESS_TEAM_DOMAIN (like example.cloudflareaccess.com) and PRISMGEO_ACCESS_AUD, then restart PrismGEO.
        </Notice>
      ) : !companyDomains().length ? (
        <Notice tone="danger" title="No company domain is set, so nobody can sign in">
          Add PRISMGEO_TEAM_DOMAINS (like example.com) to .env and restart PrismGEO. Only addresses that end in it can sign in; public mail services such as gmail.com never count.
        </Notice>
      ) : null}
      <TeamClient />
    </div>
  );
}
