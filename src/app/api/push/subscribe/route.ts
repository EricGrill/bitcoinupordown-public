import { NextResponse } from "next/server";
import { jsonBody } from "@/lib/api-v1";
import { clientIp, LIMITS, rateHeaders, sharedLimiter } from "@/lib/rate-limit";
import { containsPersonalAccountFields } from "@/lib/guess-protocol";
import { pushConfigured, savePushSubscription } from "@/lib/push";
import { defaultDataDir } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!pushConfigured()) {
    return NextResponse.json({ error: "Notifications are not configured" }, { status: 404 });
  }
  const rate = sharedLimiter.take(`push:${clientIp(request.headers)}`, LIMITS.guess);
  if (!rate.ok) {
    return NextResponse.json({ error: "Too many requests; try later" }, { status: 429, headers: rateHeaders(rate) });
  }
  try {
    const body = (await jsonBody(request)) as {
      subscription?: { endpoint?: string; expirationTime?: number | null; keys?: { p256dh?: string; auth?: string } };
      pubkey?: string;
      reminders?: { beforeLock?: boolean; result?: boolean };
    };
    if (containsPersonalAccountFields(body)) {
      return NextResponse.json({ error: "Do not send names, emails, or passwords" }, { status: 400 });
    }
    const stored = await savePushSubscription(defaultDataDir(), {
      subscription: {
        endpoint: body.subscription?.endpoint ?? "",
        expirationTime: body.subscription?.expirationTime,
        keys: {
          p256dh: body.subscription?.keys?.p256dh ?? "",
          auth: body.subscription?.keys?.auth ?? "",
        },
      },
      pubkey: body.pubkey ?? "",
      reminders: body.reminders,
    });
    return NextResponse.json({ ok: true, endpoint: stored.endpoint });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not save subscription" },
      { status: 400 },
    );
  }
}
