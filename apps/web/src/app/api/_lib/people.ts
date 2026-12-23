import { listMembers } from "@prismgeo/db";
import { isRole, roleCan } from "@prismgeo/core";
import { adminEmails } from "../../../lib/team/access";
import { addressesOf, type Actor } from "../../../lib/team/actor";

export interface Person {
  email: string;
  name: string;
  lastSeenAt: string | null;
}

/** The people who can work on a client's tasks and comments. */
export function peopleFor(brandId: string): Person[] {
  const members = listMembers();
  const people: Person[] = members
    .filter((m) => m.active && isRole(m.role) && roleCan(m.role, "collab") && (m.role === "admin" || !m.brandIds || m.brandIds.includes(brandId)))
    .map((m) => ({ email: m.email, name: m.name, lastSeenAt: m.lastSeenAt }));
  for (const email of adminEmails()) if (!people.some((p) => p.email === email)) people.push({ email, name: members.find((m) => m.email === email)?.name ?? email, lastSeenAt: null });
  // Nobody added yet: whoever uses this computer can still plan their own work
  return people.length ? people : [{ email: "this computer", name: "This computer", lastSeenAt: null }];
}

/** A name for an address in a record, also when the person has left the list. */
export function nameOf(email: string | null): string {
  if (!email) return "";
  if (email === "this computer") return "This computer";
  return listMembers().find((m) => m.email === email)?.name ?? email;
}

/** The address new tasks of this person go under. */
export function ownAddress(actor: Actor, people: Person[]): string | null {
  return addressesOf(actor).find((e) => people.some((p) => p.email === e)) ?? null;
}
