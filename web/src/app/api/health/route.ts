import { NextResponse } from "next/server";

// Liveness only. Deliberately reports nothing about integrations: credentials are per workspace (BYOK).
export function GET() {
  return NextResponse.json({ ok: true });
}
