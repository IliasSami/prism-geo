import { requirePage } from "@/lib/team/page";
import SetupClient from "./SetupClient";

export const dynamic = "force-dynamic";

export default async function SetupPage() {
  await requirePage("clients.manage");
  return <SetupClient />;
}
