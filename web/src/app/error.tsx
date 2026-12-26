"use client";

import { useEffect } from "react";
import Link from "next/link";
import { RotateCcw } from "lucide-react";
import { SpilledCratesArt } from "@/components/art/scenes";
import { StatusScreen } from "@/components/status-screen";
import { Button, buttonVariants } from "@/components/ui/button";

export default function RootError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <main className="grid min-h-screen place-items-center">
      <StatusScreen
        art={<SpilledCratesArt title="A toppled stack of crates next to a safety cone" />}
        title="Something toppled over"
        body="This page failed to load. Try again in a moment"
        actions={
          <>
            <Button variant="ink" onClick={() => retry()}><RotateCcw className="size-4" /> Try again</Button>
            <Link href="/" className={buttonVariants({ variant: "ghost" })}>Public site</Link>
          </>
        }
      />
    </main>
  );
}
