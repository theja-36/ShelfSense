"use client";

import { useEffect } from "react";
import Link from "next/link";
import { RotateCcw } from "lucide-react";
import { SpilledCratesArt } from "@/components/art/scenes";
import { StatusScreen } from "@/components/status-screen";
import { Button, buttonVariants } from "@/components/ui/button";

export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    // Only the digest is safe to show; the message may carry server details.
    console.error(error);
  }, [error]);
  const digest = typeof error === "object" && error && "digest" in error ? String((error as { digest?: unknown }).digest ?? "") : "";
  return (
    <StatusScreen
      art={<SpilledCratesArt title="A toppled stack of crates next to a safety cone" />}
      code={digest ? `Reference ${digest}` : undefined}
      title="This aisle hit a snag"
      body="Something failed while loading this page. Your data is safe. Try again, and if it keeps happening, come back in a few minutes"
      actions={
        <>
          <Button variant="ink" onClick={() => retry()}><RotateCcw className="size-4" /> Try again</Button>
          <Link href="/app" className={buttonVariants({ variant: "ghost" })}>Go to overview</Link>
        </>
      }
    />
  );
}
