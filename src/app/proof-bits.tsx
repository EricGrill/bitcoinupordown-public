import {
  stampStatusLabel,
  type StampIndex,
} from "@/lib/attest";
import {
  nostrEventUrl,
  nostrProfileUrl,
  nostrStatusLabel,
  type NostrPostRecord,
  type SiteNostrIdentity,
} from "@/lib/nostr";

export function StampLinks({
  date,
  kind,
  status,
}: {
  date: string;
  kind: "calls" | "settlements";
  status?: string;
}) {
  const fileHref = `/api/attest/${kind}/${date}`;
  const proofHref = `${fileHref}/proof`;
  return (
    <span className="stamp-links">
      <a href={fileHref}>{kind === "calls" ? "Daily file" : "Settlement file"}</a>
      {" · "}
      <a href={proofHref}>Bitcoin proof</a>
      {" · "}
      <span>{stampStatusLabel(status as "not_yet_anchored" | "pending" | "anchored" | undefined)}</span>
    </span>
  );
}

export function NostrLinks({
  date,
  kind,
  post,
  identity,
  compact = false,
}: {
  date: string;
  kind: "calls" | "settlements";
  post?: NostrPostRecord;
  identity: SiteNostrIdentity | null;
  compact?: boolean;
}) {
  const npub = identity?.npub ?? null;
  if (!post && !npub) {
    return <span className="stamp-links">Nostr key not configured</span>;
  }
  const jsonHref = `/api/attest/${kind}/${date}/nostr`;
  return (
    <span className="stamp-links">
      {post ? (
        <>
          <a href={nostrEventUrl(post.nevent)} target="_blank" rel="noopener noreferrer">
            {kind === "calls" ? "Signed Nostr post" : "Settlement Nostr post"}
          </a>
          {" · "}
          <a href={jsonHref}>Event JSON</a>
          {" · "}
          <span>{nostrStatusLabel(post)}</span>
          {post.nip03?.nevent && post.nip03.acceptedRelays.length > 0 ? (
            <>
              {" · "}
              <a href={nostrEventUrl(post.nip03.nevent)} target="_blank" rel="noopener noreferrer">
                NIP-03 proof
              </a>
            </>
          ) : null}
        </>
      ) : (
        <span>Nostr post pending</span>
      )}
      {npub && !compact ? (
        <>
          {" · "}
          <a href={nostrProfileUrl(npub)} target="_blank" rel="noopener noreferrer">
            <code className="nostr-key">{npub}</code>
          </a>
        </>
      ) : null}
    </span>
  );
}

export function TimestampLimits() {
  return (
    <section>
      <h2>Bitcoin timestamps</h2>
      <p className="note">
        Each morning&apos;s calls, and each settlement, are written to a canonical file and stamped with
        OpenTimestamps. Anyone can download the file and the proof and check them without trusting this site.
      </p>
      <ul className="limits">
        <li>The proof shows the file existed by that Bitcoin block&apos;s time, not at exactly 9:00 AM.</li>
        <li>
          Timestamps alone do not stop someone from stamping two different versions. The hash chain plus public
          publishing covers that.
        </li>
        <li>
          From December 23, 2026, prices are the median of Coinbase, Bitstamp, Bitfinex, Kraken and Gemini. An exchange
          with no price is left out. With fewer than three, the call or result waits and retries every 5 minutes. After
          6 hours, the site publishes the stall and <a href="/api/health/settlement">/api/health/settlement</a> turns red. Retries continue,
          and one exchange never decides. Earlier calls are scored on Coinbase, the rule they were made under.
        </li>
      </ul>
    </section>
  );
}

export function NostrWitness({
  identity,
  relays,
}: {
  identity: SiteNostrIdentity | null;
  relays: string[];
}) {
  return (
    <section>
      <h2>Nostr witness</h2>
      <p className="note">
        Each morning at 9:00 AM Eastern the site signs one Nostr post with the four calls and the daily file&apos;s
        SHA-256 hash, and a second signed post at settlement with every result including misses. Posts are sent to{" "}
        {relays.length} independent public relays, and a NIP-03 OpenTimestamps attestation is attached once anchored
        in Bitcoin when relays support it.
      </p>
      {identity ? (
        <p className="note">
          Site public key:{" "}
          <a href={nostrProfileUrl(identity.npub)} target="_blank" rel="noopener noreferrer">
            <code className="nostr-key">{identity.npub}</code>
          </a>{" "}
          (<a href="/api/attest/nostr">relay log &amp; signed events</a>)
        </p>
      ) : (
        <p className="note">
          Site Nostr signing key is not configured on this instance yet (
          <a href="/api/attest/nostr">Nostr status</a>).
        </p>
      )}
      <ul className="limits">
        <li>
          Relays may delete old posts. The Bitcoin timestamp is the lasting proof; Nostr is the immediate public
          witness.
        </li>
      </ul>
    </section>
  );
}

export type { StampIndex };
