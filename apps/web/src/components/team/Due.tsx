"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui";

/** "2026-12-24" as "24 Dec", without a time zone moving it to another day. */
const dueLabel = (due: string) => new Date(`${due}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** A due date; late once the day is over where the reader is, which only the browser knows. */
export function Due({ due, done }: { due: string | null; done: boolean }) {
  const [today, setToday] = useState<string | null>(null);
  useEffect(() => setToday(new Date().toLocaleDateString("en-CA")), []);
  if (!due) return null;
  return !done && today && due < today ? <Badge tone="danger">Late: {dueLabel(due)}</Badge> : <span>Due {dueLabel(due)}</span>;
}
