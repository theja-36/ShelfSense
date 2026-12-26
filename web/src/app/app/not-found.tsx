import Link from "next/link";
import { LostCrateArt } from "@/components/art/scenes";
import { StatusScreen } from "@/components/status-screen";
import { buttonVariants } from "@/components/ui/button";

export default function NotFound() {
  return (
    <StatusScreen
      art={<LostCrateArt title="A crate with a question-mark tag" />}
      code="404"
      title="Nothing stored under this label"
      body="This product or page isn't in your workspace. It may belong to another workspace, or the supplier no longer lists it"
      actions={
        <>
          <Link href="/app/products" className={buttonVariants({ variant: "ink" })}>Browse products</Link>
          <Link href="/app/catalog" className={buttonVariants({ variant: "ghost" })}>Open catalog</Link>
        </>
      }
    />
  );
}
