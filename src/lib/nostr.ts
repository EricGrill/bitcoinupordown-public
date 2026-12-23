import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as nip19 from "nostr-tools/nip19";
import { finalizeEvent, getPublicKey, verifyEvent, type Event as NostrEvent, type EventTemplate } from "nostr-tools/pure";
import {
  attestRoot,
  callsFilePath,
  ensureDailyAttestFiles,
  settlementFilePath,
  sha256Hex,
  type CallsAttestFile,
  type SettlementAttestFile,
} from "./attest.ts";
import { zonedTimeToUtc } from "./clock.ts";
import { HORIZONS } from "./horizons.ts";
import { inspectOtsDigestProof, stampDigestWithOpenTimestamps, upgradeOpenTimestamps } from "./ots.ts";

export const SITE_BASE_URL = "https://bitcoinupordown.com";
export const NOSTR_NOTE_KIND = 1;
export const NIP03_OTS_KIND = 1040;
export const MIN_ACCEPTED_RELAYS = 3;
export const DEFAULT_RELAY_TIMEOUT_MS = 8_000;

/** Six independent public Nostr relays so calls land on at least three quickly. */
export const DEFAULT_NOSTR_RELAYS = [
  "wss://relay.damus.io",
  "wss://nos.lol",
  "wss://relay.primal.net",
  "wss://nostr.bitcoiner.social",
  "wss://nostr.oxtr.dev",
  "wss://relay.nostr.wirednet.jp",
] as const;

export type NostrPostKind = "calls" | "settlements";
export type Nip03OtsStatus = "not_yet_anchored" | "pending" | "anchored";

export type RelayPublishOutcome = {
  url: string;
  accepted: boolean;
  message?: string;
  checkedAt: string;
};

export type Nip03Record = {
  otsStatus: Nip03OtsStatus;
  otsError?: string;
  event?: NostrEvent;
  nevent?: string;
  relays: Record<string, RelayPublishOutcome>;
  acceptedRelays: string[];
  updatedAt: string;
};

export type NostrPostRecord = {
  kind: NostrPostKind;
  date: string;
  fileSha256: string;
  event: NostrEvent;
  nevent: string;
  relays: Record<string, RelayPublishOutcome>;
  acceptedRelays: string[];
  createdAt: string;
  updatedAt: string;
  nip03?: Nip03Record;
};

export type NostrIndex = {
  pubkey: string | null;
  npub: string | null;
  calls: Record<string, NostrPostRecord>;
  settlements: Record<string, NostrPostRecord>;
};

export type SiteNostrIdentity = {
  pubkey: string;
  npub: string;
};

export type SiteNostrSigner = SiteNostrIdentity & {
  secretKey: Uint8Array;
};

export type RelayPublisher = {
  publish(relayUrl: string, event: NostrEvent, timeoutMs: number): Promise<{ accepted: boolean; message?: string }>;
};

export type DigestStamper = {
  stamp(digestHex: string): Promise<Buffer>;
  upgrade(proofBytes: Buffer): Promise<{ changed: boolean; bytes: Buffer }>;
  inspect(proofBytes: Buffer, digestHex: string): { bound: boolean; bitcoinAttested: boolean };
};

export const defaultDigestStamper: DigestStamper = {
  stamp: (digestHex) => stampDigestWithOpenTimestamps(digestHex),
  upgrade: (proofBytes) => upgradeOpenTimestamps(proofBytes),
  inspect: (proofBytes, digestHex) => {
    const info = inspectOtsDigestProof(proofBytes, digestHex);
    return { bound: info.bound, bitcoinAttested: info.bitcoinAttested };
  },
};

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function parseNostrPrivateKey(raw: string): Uint8Array {
  const trimmed = raw.trim();
  if (trimmed.startsWith("nsec1")) {
    try {
      const decoded = nip19.decode(trimmed);
      if (decoded.type === "nsec" && decoded.data.length === 32) {
        return new Uint8Array(decoded.data);
      }
    } catch {
      // Fall through to sanitized error without echoing the secret.
    }
    throw new Error("NOSTR_PRIVATE_KEY is not a valid nsec key");
  }
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    return hexToBytes(trimmed.toLowerCase());
  }
  throw new Error("NOSTR_PRIVATE_KEY must be an nsec1 key or 64-character hex string");
}

export function parseNostrPublicKey(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("npub1")) {
    const decoded = nip19.decode(trimmed);
    if (decoded.type === "npub") return decoded.data.toLowerCase();
    throw new Error("NOSTR_PUBLIC_KEY is not a valid npub key");
  }
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  throw new Error("NOSTR_PUBLIC_KEY must be an npub1 key or 64-character hex string");
}

export function signerFromSecretKey(secretKey: Uint8Array): SiteNostrSigner {
  const pubkey = getPublicKey(secretKey);
  return {
    secretKey,
    pubkey,
    npub: nip19.npubEncode(pubkey),
  };
}

export function loadSiteSigner(env: Record<string, string | undefined> = process.env): SiteNostrSigner | null {
  const raw = env.NOSTR_PRIVATE_KEY?.trim();
  if (!raw) return null;
  return signerFromSecretKey(parseNostrPrivateKey(raw));
}

export function configuredSiteIdentity(
  index?: NostrIndex | null,
  env: Record<string, string | undefined> = process.env,
): SiteNostrIdentity | null {
  try {
    const signer = loadSiteSigner(env);
    if (signer) return { pubkey: signer.pubkey, npub: signer.npub };
  } catch {
    // Do not break page renders if NOSTR_PRIVATE_KEY is malformed.
  }
  const pubRaw = env.NOSTR_PUBLIC_KEY?.trim();
  if (pubRaw) {
    try {
      const pubkey = parseNostrPublicKey(pubRaw);
      return { pubkey, npub: nip19.npubEncode(pubkey) };
    } catch {
      // Fall back to persisted index identity.
    }
  }
  if (index?.pubkey && index?.npub) {
    return { pubkey: index.pubkey, npub: index.npub };
  }
  return null;
}

export function configuredRelays(env: Record<string, string | undefined> = process.env): string[] {
  const raw = env.NOSTR_RELAYS?.trim();
  if (!raw) return [...DEFAULT_NOSTR_RELAYS];
  const parsed = [
    ...new Set(
      raw
        .split(",")
        .map((item) => item.trim())
        .filter((item) => {
          try {
            const url = new URL(item);
            return url.protocol === "wss:" || url.protocol === "ws:";
          } catch {
            return false;
          }
        }),
    ),
  ];
  return parsed.length > 0 ? parsed : [...DEFAULT_NOSTR_RELAYS];
}

export function siteBaseUrl(env: Record<string, string | undefined> = process.env): string {
  const raw = env.SITE_URL?.trim();
  if (!raw) return SITE_BASE_URL;
  return raw.replace(/\/+$/, "");
}

export function nostrIndexPath(dataDir: string): string {
  return join(attestRoot(dataDir), "nostr.json");
}

export function nostrOtsPath(dataDir: string, kind: NostrPostKind, date: string): string {
  return join(attestRoot(dataDir), "nostr", `${kind}-${date}.ots`);
}

export function encodeNevent(event: NostrEvent, relays: string[] = []): string {
  return nip19.neventEncode({
    id: event.id,
    author: event.pubkey,
    kind: event.kind,
    relays: relays.slice(0, 3),
  });
}

export function nostrEventUrl(nevent: string): string {
  return `https://njump.me/${nevent}`;
}

export function nostrProfileUrl(npub: string): string {
  return `https://njump.me/${npub}`;
}

async function writeAtomic(path: string, bytes: Buffer | string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, bytes);
  await rename(temp, path);
}

async function readIfPresent(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function loadNostrIndex(dataDir: string): Promise<NostrIndex> {
  const raw = await readIfPresent(nostrIndexPath(dataDir));
  if (!raw) return { pubkey: null, npub: null, calls: {}, settlements: {} };
  const parsed = JSON.parse(raw.toString("utf8")) as Partial<NostrIndex>;
  return {
    pubkey: parsed.pubkey ?? null,
    npub: parsed.npub ?? null,
    calls: parsed.calls ?? {},
    settlements: parsed.settlements ?? {},
  };
}

async function saveNostrIndex(dataDir: string, index: NostrIndex): Promise<void> {
  await writeAtomic(nostrIndexPath(dataDir), `${JSON.stringify(index, null, 2)}\n`);
}

function formatUsd(price: number): string {
  return price.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

function horizonLabel(id: string): string {
  return HORIZONS.find((horizon) => horizon.id === id)?.label ?? id;
}

const LATE_SECONDS = 60 * 60;

/** Say so in the post itself when it was signed well after 9:00 AM. */
function lateNote(date: string, createdAt: number): string[] {
  const [year, month, day] = date.split("-").map(Number);
  const due = zonedTimeToUtc(year, month, day, 9).getTime() / 1000;
  if (createdAt - due < LATE_SECONDS) return [];
  return [`Signed late, at ${new Date(createdAt * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC.`];
}

function formatProb(probabilityUp: number): string {
  return `${Math.round(probabilityUp * 100)}% up`;
}

export function buildCallsEventTemplate(
  file: CallsAttestFile,
  fileSha256: string,
  createdAt: number,
  baseUrl = SITE_BASE_URL,
): EventTemplate {
  const spotPrice = file.calls[0]?.price;
  const lines = [
    `Bitcoin Up or Down — 9:00 AM Eastern calls (${file.date})`,
    ...lateNote(file.date, createdAt),
    ...(spotPrice != null ? [`Spot at 9:00 AM ET: ${formatUsd(spotPrice)}`] : []),
    "",
    ...file.calls.map(
      (call) =>
        `${horizonLabel(call.horizon)}: ${call.call.toUpperCase()} (${formatProb(call.probabilityUp)}) · ${call.algorithm}`,
    ),
    "",
    `Daily file SHA-256: ${fileSha256}`,
    ...(file.previousHash ? [`Previous file SHA-256: ${file.previousHash}`] : []),
    `File: ${baseUrl}/api/attest/calls/${file.date}`,
  ];
  return {
    kind: NOSTR_NOTE_KIND,
    created_at: createdAt,
    tags: [
      ["t", "bitcoin"],
      ["t", "bitcoinupordown"],
      ["x", fileSha256],
      ["r", `${baseUrl}/api/attest/calls/${file.date}`],
      ["app", "bitcoinupordown"],
      ["type", "calls"],
      ["date", file.date],
    ],
    content: lines.join("\n"),
  };
}

export function buildSettlementEventTemplate(
  file: SettlementAttestFile,
  fileSha256: string,
  createdAt: number,
  callRefs: Array<{ eventId: string; relay?: string }> = [],
  baseUrl = SITE_BASE_URL,
): EventTemplate {
  const lines = [
    `Bitcoin Up or Down — 9:00 AM Eastern settlement (${file.date})`,
    ...lateNote(file.date, createdAt),
    "",
    ...file.settlements.map((row) => {
      const outcome = row.hit ? "HIT" : "MISS";
      const actual = (row.actual ?? "unknown").toUpperCase();
      const prices =
        row.endPrice != null ? ` (${formatUsd(row.startPrice)} -> ${formatUsd(row.endPrice)})` : "";
      return `${row.callDate} ${horizonLabel(row.horizon)}: called ${row.call.toUpperCase()} (${formatProb(row.probabilityUp)}), actual ${actual}${prices} — ${outcome}`;
    }),
    "",
    `Settlement file SHA-256: ${fileSha256}`,
    ...(file.previousHash ? [`Previous file SHA-256: ${file.previousHash}`] : []),
    `File: ${baseUrl}/api/attest/settlements/${file.date}`,
  ];
  const seenRefs = new Set<string>();
  const refTags: string[][] = [];
  for (const ref of callRefs) {
    if (seenRefs.has(ref.eventId)) continue;
    seenRefs.add(ref.eventId);
    refTags.push(["e", ref.eventId, ref.relay ?? "", "mention"]);
  }
  return {
    kind: NOSTR_NOTE_KIND,
    created_at: createdAt,
    tags: [
      ["t", "bitcoin"],
      ["t", "bitcoinupordown"],
      ["x", fileSha256],
      ["r", `${baseUrl}/api/attest/settlements/${file.date}`],
      ["app", "bitcoinupordown"],
      ["type", "settlements"],
      ["date", file.date],
      ...refTags,
    ],
    content: lines.join("\n"),
  };
}

export function buildNip03EventTemplate(input: {
  target: NostrEvent;
  otsBytes: Buffer;
  createdAt: number;
  kind: NostrPostKind;
  date: string;
  relayHint?: string;
}): EventTemplate {
  return {
    kind: NIP03_OTS_KIND,
    created_at: input.createdAt,
    tags: [
      ["e", input.target.id, input.relayHint ?? ""],
      ["k", String(input.target.kind)],
      ["alt", `OpenTimestamps Bitcoin proof for bitcoinupordown.com ${input.kind} (${input.date})`],
    ],
    content: input.otsBytes.toString("base64"),
  };
}

function stripVerifiedSymbol(event: NostrEvent): NostrEvent {
  return {
    id: event.id,
    pubkey: event.pubkey,
    created_at: event.created_at,
    kind: event.kind,
    tags: event.tags,
    content: event.content,
    sig: event.sig,
  };
}

export function signNostrEvent(template: EventTemplate, secretKey: Uint8Array): NostrEvent {
  const signed = finalizeEvent(template, secretKey);
  const clean = stripVerifiedSymbol(signed);
  if (!verifyEvent(clean)) {
    throw new Error("generated Nostr event failed signature verification");
  }
  return clean;
}

/**
 * Sends one event and waits for the relay's OK. Plain WebSocket on purpose: the nostr-tools Relay
 * recurses into an uncaught exception under Node when a relay refuses the connection.
 */
export const defaultRelayPublisher: RelayPublisher = {
  publish(relayUrl: string, event: NostrEvent, timeoutMs: number) {
    return new Promise((resolve) => {
      let done = false;
      let socket: WebSocket | undefined;
      const finish = (accepted: boolean, message?: string) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ accepted, message: message || undefined });
        // Closing a socket that failed to connect fires more events; `done` already ignores them.
        if (socket?.readyState === WebSocket.OPEN) socket.close();
      };
      const timer = setTimeout(() => finish(false, "relay timed out"), timeoutMs);
      try {
        socket = new WebSocket(relayUrl);
      } catch (error) {
        finish(false, error instanceof Error ? error.message : "invalid relay");
        return;
      }
      socket.onopen = () => {
        if (done) socket?.close();
        else socket?.send(JSON.stringify(["EVENT", event]));
      };
      socket.onmessage = ({ data }) => {
        let reply: unknown;
        try {
          reply = JSON.parse(String(data));
        } catch {
          return;
        }
        if (!Array.isArray(reply) || reply[0] !== "OK" || reply[1] !== event.id) return;
        const message = String(reply[3] ?? "").slice(0, 200);
        // A relay that already holds the event has accepted it.
        finish(reply[2] === true || /^duplicate:/i.test(message), message || (reply[2] === true ? undefined : "rejected"));
      };
      socket.onerror = () => finish(false, "connection failed");
      socket.onclose = () => finish(false, "connection closed");
    });
  },
};

async function publishToRelays(input: {
  event: NostrEvent;
  relays: string[];
  existing: Record<string, RelayPublishOutcome>;
  publisher: RelayPublisher;
  timeoutMs: number;
  now: Date;
  skipExisting?: boolean;
}): Promise<{ relays: Record<string, RelayPublishOutcome>; acceptedRelays: string[] }> {
  const next: Record<string, RelayPublishOutcome> = { ...input.existing };
  const targets = input.relays.filter((url) => {
    const prev = next[url];
    if (!prev) return true;
    if (prev.accepted) return false;
    return !input.skipExisting;
  });

  if (targets.length > 0) {
    const outcomes = await Promise.all(
      targets.map(async (url): Promise<RelayPublishOutcome> => {
        try {
          const result = await input.publisher.publish(url, input.event, input.timeoutMs);
          return {
            url,
            accepted: Boolean(result.accepted),
            message: result.message,
            checkedAt: input.now.toISOString(),
          };
        } catch (error) {
          return {
            url,
            accepted: false,
            message: error instanceof Error ? error.message : "publish failed",
            checkedAt: input.now.toISOString(),
          };
        }
      }),
    );
    for (const outcome of outcomes) {
      next[outcome.url] = outcome;
    }
  }

  const acceptedRelays = Object.values(next)
    .filter((entry) => entry.accepted)
    .map((entry) => entry.url);
  return { relays: next, acceptedRelays };
}

async function advanceNip03(input: {
  dataDir: string;
  record: NostrPostRecord;
  signer: SiteNostrSigner;
  relays: string[];
  publisher: RelayPublisher;
  stamper: DigestStamper;
  timeoutMs: number;
  now: Date;
}): Promise<Nip03Record> {
  const existing: Nip03Record = input.record.nip03 ?? {
    otsStatus: "not_yet_anchored",
    relays: {},
    acceptedRelays: [],
    updatedAt: input.now.toISOString(),
  };

  const otsPath = nostrOtsPath(input.dataDir, input.record.kind, input.record.date);
  let proofBytes = await readIfPresent(otsPath);
  let otsStatus: Nip03OtsStatus = existing.otsStatus;
  let otsError: string | undefined;

  if (!proofBytes) {
    try {
      const proof = await input.stamper.stamp(input.record.event.id);
      const info = input.stamper.inspect(proof, input.record.event.id);
      if (!info.bound) {
        throw new Error("NIP-03 proof is not bound to the Nostr event id");
      }
      await writeAtomic(otsPath, proof);
      proofBytes = proof;
      otsStatus = info.bitcoinAttested ? "anchored" : "pending";
    } catch (error) {
      return {
        ...existing,
        otsStatus: "not_yet_anchored",
        otsError: error instanceof Error ? error.message : "stamp failed",
        updatedAt: input.now.toISOString(),
      };
    }
  } else {
    const info = input.stamper.inspect(proofBytes, input.record.event.id);
    if (!info.bound) {
      return {
        ...existing,
        otsStatus: "not_yet_anchored",
        otsError: "stored NIP-03 proof does not match the Nostr event id",
        updatedAt: input.now.toISOString(),
      };
    }
    if (info.bitcoinAttested) {
      otsStatus = "anchored";
    } else {
      try {
        const upgraded = await input.stamper.upgrade(proofBytes);
        if (upgraded.changed) {
          await writeAtomic(otsPath, upgraded.bytes);
          proofBytes = upgraded.bytes;
        }
        const updatedInfo = input.stamper.inspect(proofBytes, input.record.event.id);
        otsStatus = updatedInfo.bitcoinAttested ? "anchored" : "pending";
      } catch (error) {
        otsStatus = "pending";
        otsError = error instanceof Error ? error.message : "upgrade failed";
      }
    }
  }

  if (otsStatus !== "anchored" || !proofBytes) {
    return {
      ...existing,
      otsStatus,
      otsError,
      updatedAt: input.now.toISOString(),
    };
  }

  const nip03Event =
    existing.event ??
    signNostrEvent(
      buildNip03EventTemplate({
        target: input.record.event,
        otsBytes: proofBytes,
        createdAt: Math.floor(input.now.getTime() / 1000),
        kind: input.record.kind,
        date: input.record.date,
        relayHint: input.record.acceptedRelays[0],
      }),
      input.signer.secretKey,
    );

  // Try each relay once for NIP-03; relays that reject kind 1040 are recorded and not retried endlessly.
  const published = await publishToRelays({
    event: nip03Event,
    relays: input.relays,
    existing: existing.relays,
    publisher: input.publisher,
    timeoutMs: input.timeoutMs,
    now: input.now,
    skipExisting: true,
  });

  return {
    otsStatus: "anchored",
    event: nip03Event,
    nevent: encodeNevent(nip03Event, published.acceptedRelays),
    relays: published.relays,
    acceptedRelays: published.acceptedRelays,
    updatedAt: input.now.toISOString(),
  };
}

export async function publishNostrRecords(input: {
  dataDir: string;
  now: Date;
  signer?: SiteNostrSigner | null;
  relays?: string[];
  publisher?: RelayPublisher;
  stamper?: DigestStamper;
  timeoutMs?: number;
  baseUrl?: string;
}): Promise<NostrIndex> {
  const index = await loadNostrIndex(input.dataDir);
  const signer = input.signer !== undefined ? input.signer : loadSiteSigner();
  if (!signer) return index;

  const relays = input.relays ?? configuredRelays();
  const publisher = input.publisher ?? defaultRelayPublisher;
  const stamper = input.stamper ?? defaultDigestStamper;
  const timeoutMs = input.timeoutMs ?? DEFAULT_RELAY_TIMEOUT_MS;
  const baseUrl = input.baseUrl ?? siteBaseUrl();

  index.pubkey = signer.pubkey;
  index.npub = signer.npub;

  const ready = await ensureDailyAttestFiles({ dataDir: input.dataDir, now: input.now });
  const createdAt = Math.floor(input.now.getTime() / 1000);

  const ensurePost = async (kind: NostrPostKind, date: string) => {
    const filePath = kind === "calls" ? callsFilePath(input.dataDir, date) : settlementFilePath(input.dataDir, date);
    const bytes = await readIfPresent(filePath);
    if (!bytes) return;
    const fileSha256 = sha256Hex(bytes);

    let record = index[kind][date];
    if (!record) {
      const template =
        kind === "calls"
          ? buildCallsEventTemplate(JSON.parse(bytes.toString("utf8")) as CallsAttestFile, fileSha256, createdAt, baseUrl)
          : (() => {
              const parsed = JSON.parse(bytes.toString("utf8")) as SettlementAttestFile;
              const refs = parsed.settlements
                .map((row) => index.calls[row.callDate])
                .filter((callPost): callPost is NostrPostRecord => Boolean(callPost))
                .map((callPost) => ({ eventId: callPost.event.id, relay: callPost.acceptedRelays[0] }));
              return buildSettlementEventTemplate(parsed, fileSha256, createdAt, refs, baseUrl);
            })();
      const event = signNostrEvent(template, signer.secretKey);
      record = {
        kind,
        date,
        fileSha256,
        event,
        nevent: encodeNevent(event, []),
        relays: {},
        acceptedRelays: [],
        createdAt: input.now.toISOString(),
        updatedAt: input.now.toISOString(),
      };
      index[kind][date] = record;
      // Save before sending: a crash must resend this post, never sign a second version of the day.
      await saveNostrIndex(input.dataDir, index);
    }

    const needsMoreRelays =
      record.acceptedRelays.length < MIN_ACCEPTED_RELAYS ||
      relays.some((url) => !(url in record.relays));

    if (needsMoreRelays) {
      const published = await publishToRelays({
        event: record.event,
        relays,
        existing: record.relays,
        publisher,
        timeoutMs,
        now: input.now,
        skipExisting: record.acceptedRelays.length >= MIN_ACCEPTED_RELAYS,
      });
      record.relays = published.relays;
      record.acceptedRelays = published.acceptedRelays;
      record.nevent = encodeNevent(record.event, record.acceptedRelays);
      record.updatedAt = input.now.toISOString();
    }
  };

  // Phase 1: publish kind 1 posts immediately to relays and persist before touching OpenTimestamps.
  for (const date of ready.calls) {
    await ensurePost("calls", date);
  }
  for (const date of ready.settlements) {
    await ensurePost("settlements", date);
  }
  await saveNostrIndex(input.dataDir, index);

  // Phase 2: attach NIP-03 OpenTimestamps proofs once anchored in Bitcoin, if relays accept them.
  let nip03Updated = false;
  for (const kind of ["calls", "settlements"] as const) {
    for (const date of ready[kind]) {
      const record = index[kind][date];
      if (!record) continue;
      const alreadyDone =
        record.nip03?.otsStatus === "anchored" &&
        record.nip03.event != null &&
        relays.every((url) => url in (record.nip03?.relays ?? {}));
      if (alreadyDone) continue;
      record.nip03 = await advanceNip03({
        dataDir: input.dataDir,
        record,
        signer,
        relays,
        publisher,
        stamper,
        timeoutMs,
        now: input.now,
      });
      nip03Updated = true;
    }
  }
  if (nip03Updated) {
    await saveNostrIndex(input.dataDir, index);
  }

  return index;
}

const FAILED_NOSTR_RETRY_MS = 60_000;
const PENDING_NIP03_RETRY_MS = 10 * 60_000;

/** Retry quickly when fewer than three relays accepted a post; slowly while waiting for a Bitcoin block for NIP-03. */
export function retryNostrIn(index: NostrIndex): number | null {
  const posts = [...Object.values(index.calls), ...Object.values(index.settlements)];
  if (posts.length === 0) return null;
  if (posts.some((post) => post.acceptedRelays.length < MIN_ACCEPTED_RELAYS)) {
    return FAILED_NOSTR_RETRY_MS;
  }
  if (posts.some((post) => !post.nip03 || post.nip03.otsStatus === "not_yet_anchored")) {
    return FAILED_NOSTR_RETRY_MS;
  }
  if (posts.some((post) => post.nip03?.otsStatus === "pending")) {
    return PENDING_NIP03_RETRY_MS;
  }
  return null;
}

export function nostrStatusLabel(post: NostrPostRecord | undefined): string {
  if (!post) return "not yet published";
  const count = post.acceptedRelays.length;
  if (count === 0) return "relay publish pending";
  return count === 1 ? "1 relay" : `${count} relays`;
}
