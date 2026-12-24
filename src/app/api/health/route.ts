import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Liveness only: the container check probes this. Put job and price alarms on their own paths. */
export async function GET() {
  return NextResponse.json({ ok: true });
}
