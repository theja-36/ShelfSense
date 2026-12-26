import { LoadingStackArt } from "@/components/art/scenes";

export default function Loading() {
  return (
    <div className="grid min-h-[60vh] place-items-center" role="status" aria-live="polite">
      <div className="flex flex-col items-center gap-4">
        <div className="w-28"><LoadingStackArt /></div>
        <p className="text-[14px] text-muted-foreground">Fetching from the shelves</p>
      </div>
    </div>
  );
}
