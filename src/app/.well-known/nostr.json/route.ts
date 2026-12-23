import { NextResponse } from "next/server";
import { configuredRelays, configuredSiteIdentity, loadNostrIndex } from "@/lib/nostr";
import { defaultDataDir } from "@/lib/store";

export const dynamic = "force-dynamic";

/** NIP-05: lets Nostr clients confirm that our signing key belongs to this domain. */
export async function GET() {
  const identity = configuredSiteIdentity(await loadNostrIndex(defaultDataDir()));
  if (!identity) return NextResponse.json({ names: {} });
  return NextResponse.json(
    { names: { _: identity.pubkey }, relays: { [identity.pubkey]: configuredRelays() } },
    { headers: { "access-control-allow-origin": "*" } },
  );
}
