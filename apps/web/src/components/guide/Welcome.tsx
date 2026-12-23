import { cookies } from "next/headers";
import { ROLES } from "@prismgeo/core";
import { Card, CardHeader, LinkButton } from "@/components/ui";
import type { Actor } from "@/lib/team/actor";
import { HIDE_WELCOME } from "@/lib/guide";
import { FirstSteps } from "./FirstSteps";
import { HideCard } from "./HideCard";

/** For someone who joined a team: what this is, their role, and where to start. Until they put it away. */
export async function Welcome({ actor, brandName }: { actor: Actor; brandName: string }) {
  // Whoever runs PrismGEO on this computer gets the setup steps instead
  if (actor.kind === "owner" && actor.role === actor.realRole) return null;
  if ((await cookies()).has(HIDE_WELCOME)) return null;
  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Welcome to PrismGEO"
        description={`It asks AI assistants what buyers ask, and shows how often they name ${brandName} and its competitors. Your role is ${ROLES[actor.role].label}: ${ROLES[actor.role].description.charAt(0).toLowerCase()}${ROLES[actor.role].description.slice(1)}. A good start:`}
        actions={
          <>
            <LinkButton size="sm" href="/guide">
              Open the guide
            </LinkButton>
            <HideCard cookie={HIDE_WELCOME} label="Got it" />
          </>
        }
      />
      <FirstSteps role={actor.role} />
    </Card>
  );
}
