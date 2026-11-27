import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const origin = req.nextUrl.origin;
  if (!/^[a-f0-9]{48}$/.test(token)) return NextResponse.redirect(new URL("/app?invite=invalid", origin));
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.redirect(new URL(`/login?next=${encodeURIComponent(`/invite/${token}`)}`, origin));
  const { data, error } = await supabase.rpc("accept_invite", { p_token: token });
  if (error || !data) return NextResponse.redirect(new URL("/app?invite=invalid", origin));
  const res = NextResponse.redirect(new URL("/app?invite=accepted", origin));
  res.cookies.set("arcatic-ws", data, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 365 });
  return res;
}
