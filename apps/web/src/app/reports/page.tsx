import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Download, FileText } from "lucide-react";
import { getFrozenReport, listFrozenReports } from "@prismgeo/db";
import { activeBrandFromCookies } from "@/app/api/_lib/brand";
import { requirePage } from "@/lib/team/page";
import { can } from "@/lib/team/actor";
import { Card, CardHeader, EmptyState, LinkButton, Notice, PageHeader, buttonClass, plural } from "@/components/ui";
import { LocalTime } from "@/components/LocalTime";
import { FreezeForm, FrozenReportText, RemoveReport } from "./ReportsClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Reports" };

/** Reports kept as they were on the day, so everyone can refer to the same numbers. */
export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const actor = await requirePage("view.summary");
  const brand = await activeBrandFromCookies();
  if (!brand) redirect("/setup");
  const { id } = await searchParams;
  const one = id ? getFrozenReport(id) : undefined;

  if (one && one.brandId === brand.id) {
    return (
      <div className="space-y-6">
        <PageHeader
          title={one.title}
          description={
            <>
              Kept by {one.createdName} on <LocalTime iso={one.createdAt} />, from {plural(one.answers, "answer")}. These numbers do not change.
            </>
          }
          actions={
            <>
              <LinkButton href="/reports">All reports</LinkButton>
              <a href={`/api/reports?id=${encodeURIComponent(one.id)}`} className={buttonClass("secondary", "md")}>
                <Download className="h-4 w-4" aria-hidden /> Download
              </a>
              {can(actor, "team.manage") && <RemoveReport id={one.id} title={one.title} />}
            </>
          }
        />
        <Card className="p-5 md:p-8">
          <FrozenReportText markdown={one.markdown} />
        </Card>
      </div>
    );
  }

  const reports = listFrozenReports(brand.id);
  return (
    <div className="space-y-6">
      <PageHeader title="Reports" description="The live pages move with every audit. A kept report stays as it was, so everyone can refer to the same numbers." />
      {id && <Notice tone="warning">That report does not exist for {brand.name}. It may belong to another client, or it was deleted.</Notice>}
      {can(actor, "data.export") && <FreezeForm brandId={brand.id} />}
      <Card className="overflow-hidden">
        <CardHeader title="Kept reports" />
        {reports.length === 0 ? (
          <EmptyState icon={<FileText className="h-5 w-5" />} title="No reports kept yet" description="Keep one before a meeting or at the end of a month." />
        ) : (
          <ul className="divide-y divide-zinc-100">
            {reports.map((r) => (
              <li key={r.id}>
                <Link href={`/reports?id=${encodeURIComponent(r.id)}`} className="flex flex-wrap items-baseline justify-between gap-x-4 px-5 py-3.5 transition-colors hover:bg-zinc-50">
                  <span className="font-medium text-zinc-900">{r.title}</span>
                  <span className="text-sm text-zinc-500 tabular">
                    {r.createdName} · <LocalTime iso={r.createdAt} /> · {plural(r.answers, "answer")}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
