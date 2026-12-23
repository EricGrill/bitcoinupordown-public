import { NextResponse } from "next/server";
import { unsubscribePush } from "@/lib/push";
import { defaultDataDir } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { endpoint?: string };
    if (!body.endpoint) return NextResponse.json({ error: "endpoint is required" }, { status: 400 });
    await unsubscribePush(defaultDataDir(), body.endpoint);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not turn notifications off" },
      { status: 400 },
    );
  }
}
