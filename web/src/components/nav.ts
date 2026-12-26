import { LayoutDashboard, Workflow, Boxes, SlidersHorizontal, PackageCheck, RefreshCw, Settings, Library, Gauge } from "lucide-react";

export type NavItem = { href: string; label: string; icon: typeof LayoutDashboard; exact?: boolean };

/** Grouped in the order work actually flows: bring stock in, decide, ship, then the workspace itself. */
export const NAV_GROUPS: { label: string | null; items: NavItem[] }[] = [
  { label: null, items: [{ href: "/app", label: "Overview", icon: LayoutDashboard, exact: true }] },
  {
    label: "Bring in",
    items: [
      { href: "/app/catalog", label: "Catalog", icon: Library },
      { href: "/app/sync", label: "Supplier sync", icon: RefreshCw },
    ],
  },
  {
    label: "Decide",
    items: [
      { href: "/app/products", label: "Products", icon: Boxes },
      { href: "/app/pipeline", label: "Pipeline", icon: Workflow },
      { href: "/app/scoring", label: "Scoring lab", icon: SlidersHorizontal },
    ],
  },
  { label: "Ship", items: [{ href: "/app/exports", label: "Exports", icon: PackageCheck }] },
  {
    label: "Workspace",
    items: [
      { href: "/app/usage", label: "Usage", icon: Gauge },
      { href: "/app/settings", label: "Settings", icon: Settings },
    ],
  },
];
