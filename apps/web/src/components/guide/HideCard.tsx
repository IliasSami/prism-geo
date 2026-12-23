"use client";

import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";

/** Puts a guidance card away in this browser. What it says stays on the Guide page. */
export function HideCard({ cookie, label }: { cookie: string; label: string }) {
  const router = useRouter();
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => {
        document.cookie = `${cookie}=1; path=/; max-age=31536000; samesite=lax`;
        router.refresh();
      }}
    >
      {label}
    </Button>
  );
}
