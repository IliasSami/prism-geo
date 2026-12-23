"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { OfflineError } from "@/components/request";
import { noteChange } from "./Live";

/**
 * Runs one change at a time and then shows the page as it is now, also after a refusal (someone
 * else may have been first). Not when the server could not be reached: refreshing then ends on
 * the browser's own error page and takes the message and any typed text with it.
 */
export function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    if (busy) return setError("The last change was still being saved. Make this one again."), false;
    setBusy(true);
    setError(null);
    let reached = true;
    try {
      await fn();
      return true;
    } catch (err) {
      reached = !(err instanceof OfflineError);
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
      if (reached) {
        router.refresh();
        noteChange();
      }
    }
  };
  return { busy, error, run };
}
