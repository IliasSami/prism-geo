import type { Target, TargetKind, TaskStatus } from "@prismgeo/db";

/** Used by server pages and in the browser alike, so not in a "use client" file. */
export const STATUS_LABEL: Record<TaskStatus, string> = { open: "To do", doing: "In progress", done: "Done" };
export const TARGET_LABEL: Record<TargetKind, string> = { client: "", question: "Question", answer: "Answer", source: "Source" };

/** The page where a comment's or task's subject can be seen. */
export function targetHref(t: Target): string {
  if (t.kind === "question") return `/prompts?q=${encodeURIComponent(t.label.slice(0, 200))}`;
  if (t.kind === "answer") return `/responses?id=${encodeURIComponent(t.id)}`;
  if (t.kind === "source") return `/citations?view=domains&q=${encodeURIComponent(t.id)}`;
  return "/tasks";
}
