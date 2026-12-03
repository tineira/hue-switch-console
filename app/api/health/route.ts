import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

// Uptime check for monitors (Better Stack keyword "ok":true). It never touches the database:
// on Neon's Free plan a query every few minutes would keep the compute awake around the clock
// and use up the month's compute hours. No auth, nothing in the body but the flag, never cached.
export function GET() {
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
