import type { Permission } from "@prismgeo/core";

/** PrismGEO as an app on a phone: the address to open there, and the tabs at the bottom of the screen. */

/** The https address phones can open and install PrismGEO from; null when there is none. */
export function appAddress(url: string | undefined = process.env.PRISMGEO_URL): string | null {
  try {
    const u = new URL(url || "");
    return u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** The pages used most, best first. A team starts with its shared work, one person with the results. */
const TEAM_TABS: Array<[href: string, needs: Permission]> = [["/today", "collab"], ["/", "view.summary"], ["/opportunities", "view.insights"], ["/tasks", "collab"], ["/visibility", "view.summary"], ["/reports", "view.summary"]];
const SOLO_TABS: typeof TEAM_TABS = [["/", "view.summary"], ["/visibility", "view.summary"], ["/opportunities", "view.insights"], ["/responses", "view.answers"]];

/** Up to four tabs this person may open; the fifth place is the menu. */
export function tabsFor(permissions: readonly string[], team: boolean): string[] {
  return (team ? TEAM_TABS : SOLO_TABS).filter(([, needs]) => permissions.includes(needs)).map(([href]) => href).slice(0, 4);
}
