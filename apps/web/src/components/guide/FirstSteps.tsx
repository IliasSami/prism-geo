import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { Role } from "@prismgeo/core";
import { FIRST_STEPS } from "@/lib/guide";

/** The first three things to do in this role, each a link. */
export function FirstSteps({ role }: { role: Role }) {
  return (
    <ol className="divide-y divide-zinc-100">
      {FIRST_STEPS[role].map((s, i) => (
        <li key={s.href}>
          <Link href={s.href} className="group flex min-h-12 items-center gap-3 px-5 py-2.5 transition-colors hover:bg-zinc-50">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-sm font-semibold text-zinc-700" aria-hidden>
              {i + 1}
            </span>
            <span className="flex-1 font-medium text-zinc-900">{s.text}</span>
            <ArrowRight className="h-4 w-4 text-zinc-400 transition-colors group-hover:text-accent-700" aria-hidden />
          </Link>
        </li>
      ))}
    </ol>
  );
}
