import Link from "next/link";
import { LostCrateArt } from "@/components/art/scenes";
import { StatusScreen } from "@/components/status-screen";
import { buttonVariants } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="grid min-h-screen place-items-center">
      <StatusScreen
        art={<LostCrateArt title="A crate with a question-mark tag" />}
        code="404"
        title="This crate isn't on any shelf"
        body="The page you asked for doesn't exist, or it was moved. Check the address, or go back to where you were working"
        actions={
          <>
            <Link href="/app" className={buttonVariants({ variant: "ink" })}>Go to overview</Link>
            <Link href="/" className={buttonVariants({ variant: "ghost" })}>Public site</Link>
          </>
        }
      />
    </main>
  );
}
