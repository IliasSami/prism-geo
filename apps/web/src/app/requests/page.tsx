import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Inbox } from "lucide-react";
import { LIVE_REQUEST, listRequests } from "@prismgeo/db";
import { activeBrandFromCookies } from "@/app/api/_lib/brand";
import { requirePage } from "@/lib/team/page";
import { requestView } from "@/lib/team/request-view";
import { Card, CardHeader, EmptyState, PageHeader } from "@/components/ui";
import { RequestList } from "@/components/team/RequestList";
import { SuggestForms } from "./SuggestForms";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Requests" };

/** What the team asked for: audits, questions and competitors, with who decided what. */
export default async function RequestsPage() {
  const actor = await requirePage("tracking.suggest");
  const brand = await activeBrandFromCookies();
  if (!brand) redirect("/setup");
  const all = listRequests({ brandId: brand.id, limit: 100 }).map((r) => requestView(actor, r));
  const live = all.filter((r) => LIVE_REQUEST.includes(r.status));
  const past = all.filter((r) => !LIVE_REQUEST.includes(r.status));
  return (
    <div className="space-y-6">
      <PageHeader title="Requests" description="Suggest a question or competitor, or ask for an audit with the button at the top. Audits wait for the daily one, so no work is done twice." />
      <SuggestForms brandId={brand.id} />
      <Card className="overflow-hidden">
        <CardHeader title="Open" />
        {live.length === 0 ? <EmptyState icon={<Inbox className="h-5 w-5" />} title="No open requests" description="What the team asks for shows up here until it is decided and done." /> : <RequestList requests={live} />}
      </Card>
      {past.length > 0 && (
        <Card className="overflow-hidden">
          <CardHeader title="Finished" />
          <RequestList requests={past} />
        </Card>
      )}
    </div>
  );
}
