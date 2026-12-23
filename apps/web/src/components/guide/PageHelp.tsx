"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CircleHelp } from "lucide-react";
import { guideFor } from "@/lib/guide";
import { useViewer } from "@/components/team/Access";
import { GuideLines } from "./GuideLines";

/** The "?" in the header: what this page is for and how to read it. */
export function PageHelp() {
  const pathname = usePathname();
  const viewer = useViewer();
  const guide = guideFor(pathname);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const onClick = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  if (!guide || !viewer?.permissions.includes(guide.needs)) return null;
  return (
    <div ref={root} className="relative">
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        aria-label={`About this page: ${guide.title}`}
        title="About this page"
        className="tap-target inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-300 bg-white text-zinc-600 shadow-sm transition hover:border-zinc-400"
      >
        <CircleHelp className="h-4 w-4" aria-hidden />
      </button>
      {open && (
        <div
          ref={panel}
          id={id}
          tabIndex={-1}
          role="dialog"
          aria-label={`About ${guide.title}`}
          className="absolute right-0 top-11 z-50 w-[360px] rounded-xl border border-zinc-200 bg-white p-4 shadow-pop outline-none animate-fade-in"
        >
          <div className="text-sm font-medium text-zinc-900">{guide.title}</div>
          <p className="mt-0.5 text-sm text-zinc-600">{guide.what}</p>
          <GuideLines guide={guide} permissions={viewer.permissions} className="mt-3" />
          <Link href="/guide" className="mt-3 inline-flex min-h-9 items-center text-sm font-medium text-accent-700 hover:text-accent-800">
            Open the full guide
          </Link>
        </div>
      )}
    </div>
  );
}
