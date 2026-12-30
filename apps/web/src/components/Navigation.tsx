"use client";

import { useState, useEffect, useRef } from "react";
import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { LayoutDashboard, Users, Target, Link2, MessageSquareText, ListChecks, Cpu, Settings, Menu, X, BookOpen, ChevronDown, UserCog, Sun, Inbox, ListTodo, FileText, LogOut, RotateCw, Smartphone } from "lucide-react";
import type { Permission } from "@prismgeo/core";
import { ROLES } from "@prismgeo/core";
import { useViewer } from "./team/Access";
import { useLiveCounts } from "./team/Live";
import { BrandSwitcher } from "./BrandSwitcher";
import { LogoMark } from "./brand/Logo";
import { tabsFor } from "@/lib/app";

/**
 * Shared work, five decision pages, and setup. Labels are the page titles. Old URLs (/sov, /competitors,
 * /fan-out, /brand) redirect, see next.config.
 */
export const navigationGroups: Array<{ title: string; items: Array<{ label: string; href: string; icon: typeof Users; needs: Permission; teamOnly?: boolean }> }> = [
  {
    title: "Work",
    items: [
      { label: "Today", href: "/today", icon: Sun, needs: "collab" },
      { label: "Tasks", href: "/tasks", icon: ListTodo, needs: "collab" },
      { label: "Requests", href: "/requests", icon: Inbox, needs: "tracking.suggest", teamOnly: true },
      { label: "Reports", href: "/reports", icon: FileText, needs: "view.summary" },
    ],
  },
  {
    title: "Insights",
    items: [
      { label: "Overview", href: "/", icon: LayoutDashboard, needs: "view.summary" },
      { label: "Competitors", href: "/visibility", icon: Users, needs: "view.summary" },
      { label: "Gaps", href: "/opportunities", icon: Target, needs: "view.insights" },
      { label: "Sources", href: "/citations", icon: Link2, needs: "view.insights" },
      { label: "Answers", href: "/responses", icon: MessageSquareText, needs: "view.answers" },
    ],
  },
  {
    title: "Setup",
    items: [
      { label: "Questions", href: "/prompts", icon: ListChecks, needs: "view.insights" },
      { label: "Engines", href: "/engines", icon: Cpu, needs: "view.engines" },
      { label: "Settings", href: "/settings", icon: Settings, needs: "settings.manage" },
      { label: "People", href: "/team", icon: UserCog, needs: "team.manage" },
    ],
  },
];

/** A thin bar at the top of the window while the clicked page loads. */
function PendingBar() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <span className="pointer-events-none fixed inset-x-0 top-0 z-[150] h-0.5 overflow-hidden bg-accent-100" role="progressbar" aria-label="Loading page">
      <span className="block h-full w-2/5 bg-accent-600 animate-nav-progress" />
    </span>
  );
}

/** Pages that show one client's data; before the first client exists they have nothing to show. */
const NEEDS_CLIENT = new Set(["/", "/visibility", "/opportunities", "/citations", "/responses", "/prompts", "/today", "/tasks", "/requests", "/reports"]);

function NavLinks({ pathname, onNavigate, hasClient }: { pathname: string; onNavigate?: () => void; hasClient: boolean }) {
  const viewer = useViewer();
  const permissions = viewer?.permissions ?? [];
  const live = useLiveCounts();
  const waiting: Record<string, { n: number; what: string }> = { "/requests": { n: live.decisions, what: "waiting for your decision" }, "/tasks": { n: live.tasks, what: "assigned to you" } };
  // Pages the role does not open are left out, and so is a group with none left
  const groups = navigationGroups.map((g) => ({ ...g, items: g.items.filter((i) => permissions.includes(i.needs) && (!i.teamOnly || viewer?.team)) })).filter((g) => g.items.length);
  return (
    <div className="space-y-5">
      {!hasClient && permissions.includes("clients.manage") && (
        <p className="rounded-lg bg-zinc-100 px-2.5 py-2 text-xs text-zinc-600">
          Add your first client to open these pages.{" "}
          <Link href="/setup" onClick={onNavigate} className="font-medium text-accent-700 hover:underline">
            Add a client
          </Link>
        </p>
      )}
      {groups.map((group) => (
        <div key={group.title}>
          <div className="px-2.5 pb-1.5 text-xs font-medium text-zinc-500">{group.title}</div>
          <ul className="space-y-0.5">
            {group.items.map((item) => {
              const isActive = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
              if (!hasClient && NEEDS_CLIENT.has(item.href))
                return (
                  <li key={item.href}>
                    <span aria-disabled="true" title="Add a client first" className="flex h-9 cursor-not-allowed items-center gap-2.5 rounded-lg px-2.5 text-base text-zinc-400">
                      <item.icon className="h-4 w-4 shrink-0" aria-hidden />
                      {item.label}
                      <span className="sr-only"> (add a client first)</span>
                    </span>
                  </li>
                );
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={isActive ? "page" : undefined}
                    className={`group relative flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-base transition duration-150 ${
                      isActive ? "bg-white font-medium text-zinc-900 shadow-card ring-1 ring-zinc-200" : "text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-900"
                    }`}
                  >
                    <item.icon className={`h-4 w-4 shrink-0 transition-colors ${isActive ? "text-accent-600" : "text-zinc-500 group-hover:text-zinc-700"}`} aria-hidden />
                    {item.label}
                    {waiting[item.href]?.n > 0 && (
                      <span className="ml-auto rounded-full bg-accent-100 px-1.5 text-xs font-medium text-accent-800 tabular">
                        {waiting[item.href].n}
                        <span className="sr-only"> {waiting[item.href].what}</span>
                      </span>
                    )}
                    <PendingBar />
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

const PAGES = new Map(navigationGroups.flatMap((g) => g.items.map((i) => [i.href, i] as const)));

/** The bottom of a phone's screen, where a thumb reaches: the pages used most, and the menu. */
function TabBar({ pathname, menuOpen, onMenu }: { pathname: string; menuOpen: boolean; onMenu: (e: React.MouseEvent<HTMLElement>) => void }) {
  const viewer = useViewer();
  const live = useLiveCounts();
  const tabs = tabsFor(viewer?.permissions ?? [], Boolean(viewer?.team)).flatMap((href) => PAGES.get(href) ?? []);
  const look = "relative flex h-14 w-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg text-xs transition-colors";
  return (
    <nav aria-label="Main pages" className="fixed inset-x-0 bottom-0 z-40 border-t border-zinc-200 bg-white/95 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop-blur md:hidden">
      <ul className="mx-auto flex max-w-lg px-1">
        {tabs.map((t) => {
          const active = t.href === "/" ? pathname === "/" : pathname.startsWith(t.href);
          return (
            <li key={t.href} className="min-w-0 flex-1">
              <Link href={t.href} aria-current={active ? "page" : undefined} className={`${look} ${active ? "font-semibold text-accent-700" : "text-zinc-600"}`}>
                <t.icon className="h-5 w-5" aria-hidden />
                <span className="max-w-full truncate">{t.label}</span>
                {t.href === "/tasks" && live.tasks > 0 && (
                  <span className="absolute left-1/2 top-1 ml-1.5 min-w-4 rounded-full bg-accent-600 px-1 text-center text-xs font-medium leading-4 text-white tabular">
                    {live.tasks}
                    <span className="sr-only"> assigned to you</span>
                  </span>
                )}
                <PendingBar />
              </Link>
            </li>
          );
        })}
        <li className="min-w-0 flex-1">
          <button type="button" onClick={onMenu} aria-haspopup="dialog" aria-expanded={menuOpen} className={`${look} text-zinc-600`}>
            <Menu className="h-5 w-5" aria-hidden />
            <span>Menu</span>
            {live.decisions > 0 && (
              <span className="absolute left-1/2 top-1 ml-1.5 min-w-4 rounded-full bg-accent-600 px-1 text-center text-xs font-medium leading-4 text-white tabular">
                {live.decisions}
                <span className="sr-only"> waiting for your decision</span>
              </span>
            )}
          </button>
        </li>
      </ul>
    </nav>
  );
}

/** The team starts at Today; someone working alone starts at the results. */
const useHome = () => {
  const viewer = useViewer();
  return viewer?.team && viewer.permissions.includes("collab") ? "/today" : "/";
};

function Logo() {
  return (
    <Link href={useHome()} className="flex min-h-9 items-center gap-2 rounded-lg text-zinc-900" aria-label="PrismGEO home">
      <LogoMark className="h-7 w-7" />
      <span className="text-md font-semibold tracking-tight">
        Prism<span className="text-zinc-500">GEO</span>
      </span>
    </Link>
  );
}

export function Navigation({
  brandId = "",
  brandName,
  brandDomain,
  mobileActions,
}: {
  brandId?: string;
  brandName?: string;
  brandDomain?: string;
  /** Rendered in the mobile top bar (e.g. the Run audit button). */
  mobileActions?: React.ReactNode;
}) {
  const pathname = usePathname();
  const viewer = useViewer();
  const home = useHome();
  const [mobileOpen, setMobileOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);

  // Any navigation closes the menu (including "Add a client" from the switcher)
  useEffect(() => setMobileOpen(false), [pathname]);

  // While open: body scroll locked, focus trapped inside, Escape closes; focus returns on close
  useEffect(() => {
    if (!mobileOpen) {
      if (wasOpen.current) openerRef.current?.focus();
      wasOpen.current = false;
      return;
    }
    wasOpen.current = true;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return setMobileOpen(false);
      if (e.key !== "Tab" || !panelRef.current) return;
      const items = [...panelRef.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), [tabindex]:not([tabindex='-1'])")].filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
      else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [mobileOpen]);

  const openMenu = (e: React.MouseEvent<HTMLElement>) => {
    openerRef.current = e.currentTarget;
    setMobileOpen(true);
  };

  const footer = (
    <div className="flex items-center justify-between px-2.5 text-xs text-zinc-500">
      {viewer?.remote ? (
        <span className="min-w-0">
          <span className="block truncate font-medium text-zinc-700">{viewer.name}</span>
          <span className="block truncate">{ROLES[viewer.role].label}</span>
        </span>
      ) : (
        <span>Self-hosted · MIT</span>
      )}
      {viewer?.remote && (
        <a href="/cdn-cgi/access/logout" className="tap-target ml-auto inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg hover:bg-zinc-200/60 hover:text-zinc-700" aria-label="Sign out" title="Sign out">
          <LogOut className="h-4 w-4" aria-hidden />
        </a>
      )}
      <Link
        href="/guide"
        aria-current={pathname === "/guide" ? "page" : undefined}
        className="tap-target inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-zinc-600 hover:bg-zinc-200/60 hover:text-zinc-900"
      >
        <BookOpen className="h-4 w-4" aria-hidden />
        Guide
      </Link>
    </div>
  );

  return (
    <>
      {/* Mobile top bar: menu, the client being viewed, and Run */}
      <div className="sticky top-0 z-40 flex min-h-14 items-center justify-between gap-2 border-b border-zinc-200 bg-white/95 px-2 pt-[env(safe-area-inset-top)] backdrop-blur md:hidden">
        <div className="flex min-w-0 items-center gap-1">
          {/* With a client the menu is in the tab bar */}
          {!brandId && <button
            type="button"
            onClick={openMenu}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-zinc-600 hover:bg-zinc-100"
            aria-label="Open menu"
            aria-expanded={mobileOpen}
          >
            <Menu className="h-5 w-5" aria-hidden />
          </button>}
          <Link href={home} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-zinc-900" aria-label="PrismGEO home">
            <LogoMark className="h-6 w-6" />
          </Link>
          {brandName ? (
            <button
              type="button"
              onClick={openMenu}
              className="flex min-w-0 items-center gap-1 rounded-lg px-1.5 text-left hover:bg-zinc-100"
              aria-label={`Client: ${brandName}. Open menu to switch client`}
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold leading-tight text-zinc-900">{brandName}</span>
                {brandDomain && <span className="block truncate text-xs leading-tight text-zinc-500">{brandDomain}</span>}
              </span>
              <ChevronDown className="h-4 w-4 shrink-0 text-zinc-500" aria-hidden />
            </button>
          ) : (
            <span className="text-md font-semibold tracking-tight text-zinc-900">
              Prism<span className="text-zinc-500">GEO</span>
            </span>
          )}
        </div>
        {mobileActions}
      </div>

      {brandId && <TabBar pathname={pathname} menuOpen={mobileOpen} onMenu={openMenu} />}

      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-zinc-900/30 backdrop-blur-[2px] animate-fade-in" onClick={() => setMobileOpen(false)} aria-hidden="true" />
          <div ref={panelRef} className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col gap-4 overflow-y-auto bg-zinc-50 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] pt-[max(0.75rem,env(safe-area-inset-top))] shadow-pop animate-drawer-in">
            <div className="flex items-center justify-between">
              <Logo />
              <button
                ref={closeRef}
                type="button"
                onClick={() => setMobileOpen(false)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-200/60"
                aria-label="Close menu"
              >
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>
            <BrandSwitcher currentBrandId={brandId} currentBrandName={brandName} currentBrandDomain={brandDomain} onNavigate={() => setMobileOpen(false)} />
            <Link href="/guide#app" onClick={() => setMobileOpen(false)} className="browser-only flex h-11 items-center gap-2.5 rounded-lg border border-zinc-300 bg-white px-2.5 font-medium text-zinc-800">
              <Smartphone className="h-4 w-4 text-accent-600" aria-hidden /> Install the app
            </Link>
            <nav className="flex-1" aria-label="Main">
              <NavLinks hasClient={Boolean(brandId)} pathname={pathname} onNavigate={() => setMobileOpen(false)} />
            </nav>
            {/* An installed app has no reload button of its own */}
            <button type="button" onClick={() => window.location.reload()} className="app-only h-11 items-center gap-2.5 rounded-lg px-2.5 font-medium text-zinc-600 hover:bg-zinc-200/50">
              <RotateCw className="h-4 w-4" aria-hidden /> Reload
            </button>
            {footer}
          </div>
        </div>
      )}

      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col gap-4 border-r border-zinc-200 bg-zinc-50 p-3 md:flex">
        <div className="px-1 pt-1">
          <Logo />
        </div>
        <BrandSwitcher currentBrandId={brandId} currentBrandName={brandName} currentBrandDomain={brandDomain} />
        <nav className="flex-1 overflow-y-auto" aria-label="Main">
          <NavLinks hasClient={Boolean(brandId)} pathname={pathname} />
        </nav>
        {footer}
      </aside>
    </>
  );
}
