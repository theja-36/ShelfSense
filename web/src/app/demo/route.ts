import { NextResponse, type NextRequest } from "next/server";

export function GET(req: NextRequest) {
  const res = NextResponse.redirect(new URL("/app", req.nextUrl.origin));
  res.cookies.set("arcatic-demo", "1", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 7 });
  return res;
}
