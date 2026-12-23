import type { Permission } from "@prismgeo/core";
import type { PageGuide } from "@/lib/guide";
import { cn } from "@/components/ui";

/** How to use a page, without the lines about things this person cannot do. */
export function GuideLines({ guide, permissions, className }: { guide: PageGuide; permissions: Permission[]; className?: string }) {
  return (
    <ul className={cn("list-disc space-y-1.5 pl-4 text-sm leading-relaxed text-zinc-600 marker:text-zinc-400", className)}>
      {guide.how
        .filter((h) => !h.needs || permissions.includes(h.needs))
        .map((h) => (
          <li key={h.text}>{h.text}</li>
        ))}
    </ul>
  );
}
