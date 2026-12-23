import { NextResponse } from "next/server";
import {
  configuredRelays,
  configuredSiteIdentity,
  loadNostrIndex,
  nostrEventUrl,
  nostrProfileUrl,
  type NostrPostRecord,
} from "@/lib/nostr";
import { defaultDataDir } from "@/lib/store";

export const dynamic = "force-dynamic";

function summarize(post: NostrPostRecord) {
  return {
    ...post,
    eventUrl: nostrEventUrl(post.nevent),
    nip03: post.nip03
      ? {
          ...post.nip03,
          eventUrl: post.nip03.nevent ? nostrEventUrl(post.nip03.nevent) : undefined,
        }
      : undefined,
  };
}

export async function GET() {
  const index = await loadNostrIndex(defaultDataDir());
  const identity = configuredSiteIdentity(index);
  return NextResponse.json(
    {
      pubkey: identity?.pubkey ?? null,
      npub: identity?.npub ?? null,
      profileUrl: identity ? nostrProfileUrl(identity.npub) : null,
      relays: configuredRelays(),
      calls: Object.fromEntries(Object.entries(index.calls).map(([date, post]) => [date, summarize(post)])),
      settlements: Object.fromEntries(
        Object.entries(index.settlements).map(([date, post]) => [date, summarize(post)]),
      ),
    },
    { headers: { "cache-control": "no-store" } },
  );
}
