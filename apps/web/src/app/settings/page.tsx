import { teamDbExists } from "@prismgeo/db";
import { can } from "@/lib/team/actor";
import { requirePage } from "@/lib/team/page";
import { activeBrandFromCookies } from "@/app/api/_lib/brand";
import CompetitorsPanel from "@/components/CompetitorsPanel";
import { PageHeader } from "@/components/ui";
import SettingsClient from "./SettingsClient";

export const dynamic = "force-dynamic";

/** All settings for admins. People who only manage tracking get the competitor list on its own. */
export default async function SettingsPage() {
  const actor = await requirePage("tracking.manage");
  if (can(actor, "settings.manage")) return <SettingsClient hasTeamData={teamDbExists()} place={"__prismStorage" in globalThis ? "cloud" : process.env.PRISMGEO_STANDBY_FILE ? "with-standby" : "computer"} />;
  const brand = await activeBrandFromCookies();
  return (
    <div className="space-y-6">
      <PageHeader title="Manage competitors" description={brand ? `The companies ${brand.name} is compared with.` : undefined} />
      <CompetitorsPanel brandId={brand?.id} />
    </div>
  );
}
