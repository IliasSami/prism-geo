"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import Link from "next/link";
import { Eye } from "lucide-react";
import { ROLES, type Permission, type Role } from "@prismgeo/core";
import { Button } from "@/components/ui";
import { notRunning } from "@/components/request";

export interface Viewer {
  name: string;
  email: string;
  role: Role;
  /** An admin looking at the app as another role. */
  previewing: boolean;
  /** Signed in through the team login, not on the computer PrismGEO runs on. */
  remote: boolean;
  /** A team login is set up, so there may be other people. */
  team: boolean;
  permissions: Permission[];
}

const AccessContext = createContext<Viewer | null>(null);

export function AccessProvider({ viewer, children }: { viewer: Viewer | null; children: ReactNode }) {
  return <AccessContext.Provider value={viewer}>{children}</AccessContext.Provider>;
}

export const useViewer = () => useContext(AccessContext);

/** Whether to show something. Only for tidiness: the server checks every page and request itself. */
export function useCan(permission: Permission): boolean {
  return useContext(AccessContext)?.permissions.includes(permission) ?? false;
}

export function Can({ do: permission, children }: { do: Permission; children: ReactNode }) {
  return useCan(permission) ? <>{children}</> : null;
}

/** A link for people who may open the page, and the same text for everyone else. */
export function CanLink({ do: permission, href, className, children }: { do: Permission; href: string; className?: string; children: ReactNode }) {
  return useCan(permission) ? (
    <Link href={href} className={className}>
      {children}
    </Link>
  ) : (
    <span>{children}</span>
  );
}

/** Switches the role preview and reloads, so every part of the page is rendered again for that role. */
export async function setPreview(role: Role | null): Promise<string | null> {
  try {
    const res = await fetch("/api/team/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ role }) });
    if (!res.ok) return ((await res.json().catch(() => null)) as { error?: string } | null)?.error || "The preview could not be changed.";
  } catch {
    return notRunning();
  }
  window.location.assign(role ? "/" : "/team");
  return null;
}

export function PreviewBar() {
  const viewer = useViewer();
  const [error, setError] = useState<string | null>(null);
  if (!viewer?.previewing) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900 md:px-6" role="status">
      <span className="flex items-center gap-2">
        <Eye className="h-4 w-4 shrink-0" aria-hidden />
        {error || `You are seeing PrismGEO as: ${ROLES[viewer.role].label}`}
      </span>
      <Button size="sm" onClick={async () => setError(await setPreview(null))}>
        End preview
      </Button>
    </div>
  );
}
