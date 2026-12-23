import { NextResponse } from "next/server";
import type { Event as NostrEvent } from "nostr-tools/pure";
import { jsonBody } from "./api-v1.ts";
import { ApiError } from "./bots.ts";
import { containsPersonalAccountFields } from "./guess-protocol.ts";
import { GuessError } from "./guess-error.ts";
import { clientIp, LIMITS, rateHeaders, sharedLimiter } from "./rate-limit.ts";

/** Rate limit, read and check a signed guess event, then answer with what `accept` returns. */
export async function handleGuessPost(
  request: Request,
  accept: (event: NostrEvent, body: Record<string, unknown>) => Promise<unknown>,
) {
  const rate = sharedLimiter.take(`guess:${clientIp(request.headers)}`, LIMITS.guess);
  const headers = rateHeaders(rate);
  if (!rate.ok) return NextResponse.json({ error: "Too many guesses from this address; try later" }, { status: 429, headers });
  try {
    const body = (await jsonBody(request, 24_576)) as { event?: NostrEvent };
    if (containsPersonalAccountFields(body)) throw new GuessError("Do not send names, emails, or passwords");
    if (!body.event) throw new GuessError("a signed event is required");
    return NextResponse.json(await accept(body.event, body), { headers });
  } catch (error) {
    const status = error instanceof GuessError || error instanceof ApiError ? error.status : 400;
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not accept guess" }, { status, headers });
  }
}
