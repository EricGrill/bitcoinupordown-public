import { NextResponse } from "next/server";
import { isDateId } from "@/lib/attest";
import { loadNostrIndex, nostrEventUrl, nostrProfileUrl, type NostrPostKind } from "@/lib/nostr";
import { defaultDataDir } from "@/lib/store";

export async function nostrPostResponse(date: string, kind: NostrPostKind): Promise<NextResponse> {
  if (!isDateId(date)) {
    return NextResponse.json({ error: "Invalid date" }, { status: 400 });
  }
  const index = await loadNostrIndex(defaultDataDir());
  const post = index[kind][date];
  if (!post) {
    return NextResponse.json({ error: "Nostr post not found" }, { status: 404 });
  }
  return NextResponse.json(
    {
      pubkey: post.event.pubkey,
      npub: index.npub,
      profileUrl: index.npub ? nostrProfileUrl(index.npub) : null,
      eventUrl: nostrEventUrl(post.nevent),
      ...post,
      nip03: post.nip03
        ? {
            ...post.nip03,
            eventUrl: post.nip03.nevent ? nostrEventUrl(post.nip03.nevent) : undefined,
          }
        : undefined,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
