import type { Metadata } from "next";
import { headers } from "next/headers";
import { Lock } from "lucide-react";
import { ROLES } from "@prismgeo/core";
import { Card, EmptyState, LinkButton, PageHeader, buttonClass } from "@/components/ui";
import { can, permissionsOf } from "@/lib/team/actor";
import { accessConfig, isCompanyEmail, verifiedEmail } from "@/lib/team/access";
import { pageActor } from "@/lib/team/page";
import { visibleBrands } from "@/app/api/_lib/brand";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "No access" };

/** The one page without a guard: it shows no workspace data, only why another page did not open. */
export default async function NoAccessPage() {
  const actor = await pageActor();
  const noClient = actor && !can(actor, "clients.manage") && visibleBrands(actor).length === 0;
  // Through the team address someone is signed in, even when the team list does not know them
  const email = !actor && accessConfig().enabled ? await verifiedEmail(new Headers(await headers())) : null;
  const outside = email !== null && !isCompanyEmail(email);
  const signedIn = actor ? actor.kind === "member" : accessConfig().enabled;
  return (
    <div className="space-y-6">
      <PageHeader title={actor ? "No access" : outside ? "Use your work address" : "You are not on the team list"} />
      <Card>
        <EmptyState
          icon={<Lock className="h-5 w-5" />}
          title={outside ? "Only company addresses can sign in" : !actor ? "Ask an admin to add you" : noClient ? "No client is shared with you yet" : "Your role does not open this page"}
          description={
            outside
              ? "You signed in with an address outside the company. Sign out and use your work e-mail."
              : !actor
              ? "You signed in, but this address is not on the PrismGEO team list, or it was switched off. An admin adds people under People."
              : noClient
                ? "Ask an admin to choose which clients you can see."
                : `You are signed in as ${ROLES[actor.role].label}. Ask an admin if you need this page.`
          }
          action={actor && !noClient && permissionsOf(actor).includes("view.summary") ? <LinkButton href="/">Back to Overview</LinkButton> : signedIn ? <a href="/cdn-cgi/access/logout" className={buttonClass("secondary", "md")}>Sign in with another address</a> : undefined}
        />
      </Card>
    </div>
  );
}
