import { NextResponse } from "next/server";
import { pushConfigured, vapidPublicKey } from "@/lib/push";

export const dynamic = "force-dynamic";

export function GET() {
  const enabled = pushConfigured();
  return NextResponse.json({
    enabled,
    publicKey: enabled ? vapidPublicKey() : null,
  });
}
