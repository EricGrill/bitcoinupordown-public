import { NextResponse } from "next/server";
import { listAttestDates } from "@/lib/attest";
import { PUBLIC_SOURCE } from "@/lib/public-source";
import { defaultDataDir } from "@/lib/store";

export const dynamic = "force-dynamic";

/** Every day with a public file, so anyone can walk the whole chain. */
export async function GET() {
  const dataDir = defaultDataDir();
  const [calls, settlements] = await Promise.all([
    listAttestDates(dataDir, "calls"),
    listAttestDates(dataDir, "settlements"),
  ]);
  return NextResponse.json({ calls, settlements, source: PUBLIC_SOURCE }, { headers: { "cache-control": "no-store" } });
}
