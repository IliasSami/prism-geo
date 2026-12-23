import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { listTasks } from "@prismgeo/db";
import { activeBrandFromCookies } from "@/app/api/_lib/brand";
import { nameOf, ownAddress, peopleFor } from "@/app/api/_lib/people";
import { maySeeTarget } from "@/app/api/_lib/targets";
import { requirePage } from "@/lib/team/page";
import { PageHeader } from "@/components/ui";
import { TasksClient } from "./TasksClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Tasks" };

/** Who does what for this client. */
export default async function TasksPage() {
  const actor = await requirePage("collab");
  const brand = await activeBrandFromCookies();
  if (!brand) redirect("/setup");
  const people = peopleFor(brand.id);
  const tasks = listTasks(brand.id)
    .filter((t) => maySeeTarget(actor, t.target))
    .map((t) => ({ id: t.id, title: t.title, status: t.status, ownerEmail: t.ownerEmail, ownerName: nameOf(t.ownerEmail), due: t.due, version: t.version, target: t.target }));
  return (
    <div className="space-y-6">
      <PageHeader title="Tasks" description={`Who does what for ${brand.name}. Tasks about a question, answer or source are made with Discuss next to it.`} />
      <TasksClient brandId={brand.id} tasks={tasks} people={people.map(({ email, name }) => ({ email, name }))} me={ownAddress(actor, people)} />
    </div>
  );
}
