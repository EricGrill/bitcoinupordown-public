import { verifyEvent, type Event as NostrEvent, type EventTemplate } from "nostr-tools/pure";
import type { Call } from "./direction.ts";
import { isHorizonId, type HorizonId } from "./horizons.ts";

export const GUESS_EVENT_KIND = 8316;
export const GUESS_APP = "bitcoinupordown";
export const MIN_SETTLED_FOR_RANK = 5;

export type GuessPhase = "commit" | "reveal" | "settled";

/** Optional confidence. Each level is the chance of being right that the guesser claims. */
export const CONFIDENCE_LEVELS = { low: 0.6, medium: 0.75, high: 0.9 } as const;
export type Confidence = keyof typeof CONFIDENCE_LEVELS;

export function isConfidence(value: unknown): value is Confidence {
  return typeof value === "string" && Object.hasOwn(CONFIDENCE_LEVELS, value);
}

/** Chance of "up" that a guess implies. No confidence counts as a plain 60% lean. */
export function guessProbabilityUp(guess: Call, confidence?: Confidence): number {
  const p = CONFIDENCE_LEVELS[confidence ?? "low"];
  return guess === "up" ? p : 1 - p;
}

export type CommitPayload = {
  type: "commit";
  app: typeof GUESS_APP;
  windowId: string;
  /** Absent on version 1 commitments, which were always the 1-day window. */
  horizon?: HorizonId;
  commitment: string;
};

export type RevealPayload = {
  type: "reveal";
  app: typeof GUESS_APP;
  windowId: string;
  horizon?: HorizonId;
  guess: Call;
  confidence?: Confidence;
  secret: string;
};

export type SealInput = {
  windowId: string;
  pubkey: string;
  guess: Call;
  secret: string;
  /** Set for version 2 seals. Version 1 seals have no horizon and no confidence. */
  horizon?: HorizonId;
  confidence?: Confidence;
};

export function isCall(value: unknown): value is Call {
  return value === "up" || value === "down";
}

export function isHex(value: string, bytes: number): boolean {
  return new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(value);
}

export function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error("hex length must be even");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function randomSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return bytesToHex(new Uint8Array(digest));
}

export function commitmentPreimage(input: SealInput): string {
  if (!input.horizon) {
    // Version 1, unchanged so commitments sealed before horizons existed still verify.
    return JSON.stringify({
      v: 1,
      app: GUESS_APP,
      windowId: input.windowId,
      pubkey: input.pubkey.toLowerCase(),
      guess: input.guess,
      secret: input.secret.toLowerCase(),
    });
  }
  return JSON.stringify({
    v: 2,
    app: GUESS_APP,
    windowId: input.windowId,
    horizon: input.horizon,
    pubkey: input.pubkey.toLowerCase(),
    guess: input.guess,
    confidence: input.confidence ?? null,
    secret: input.secret.toLowerCase(),
  });
}

export async function hashGuess(input: SealInput): Promise<string> {
  return sha256Hex(commitmentPreimage(input));
}

export function commitEventTemplate(
  windowId: string,
  commitment: string,
  createdAt = Math.floor(Date.now() / 1000),
  horizon?: HorizonId,
): EventTemplate {
  const payload: CommitPayload = {
    type: "commit",
    app: GUESS_APP,
    windowId,
    ...(horizon ? { horizon } : {}),
    commitment,
  };
  return {
    kind: GUESS_EVENT_KIND,
    created_at: createdAt,
    tags: [
      ["app", GUESS_APP],
      ["window", windowId],
      ...(horizon ? [["horizon", horizon]] : []),
      ["commitment", commitment],
    ],
    content: JSON.stringify(payload),
  };
}

export function revealEventTemplate(
  windowId: string,
  guess: Call,
  secret: string,
  createdAt = Math.floor(Date.now() / 1000),
  seal: { horizon?: HorizonId; confidence?: Confidence } = {},
): EventTemplate {
  const payload: RevealPayload = {
    type: "reveal",
    app: GUESS_APP,
    windowId,
    ...(seal.horizon ? { horizon: seal.horizon } : {}),
    guess,
    ...(seal.confidence ? { confidence: seal.confidence } : {}),
    secret,
  };
  return {
    kind: GUESS_EVENT_KIND,
    created_at: createdAt,
    tags: [
      ["app", GUESS_APP],
      ["window", windowId],
      ...(seal.horizon ? [["horizon", seal.horizon]] : []),
      ["guess", guess],
    ],
    content: JSON.stringify(payload),
  };
}

export function parseCommitEvent(event: NostrEvent): CommitPayload {
  assertGuessEvent(event);
  const payload = JSON.parse(event.content) as CommitPayload;
  if (payload.type !== "commit" || payload.app !== GUESS_APP) {
    throw new Error("event is not a sealed guess commitment");
  }
  if (!payload.windowId || !isHex(payload.commitment, 32)) {
    throw new Error("commitment payload is incomplete");
  }
  if (payload.horizon !== undefined && !isHorizonId(payload.horizon)) {
    throw new Error("horizon must be 1d, 7d, 30d or 365d");
  }
  const windowTag = event.tags.find((tag) => tag[0] === "window")?.[1];
  const commitmentTag = event.tags.find((tag) => tag[0] === "commitment")?.[1];
  const horizonTag = event.tags.find((tag) => tag[0] === "horizon")?.[1];
  if (windowTag !== payload.windowId || commitmentTag !== payload.commitment || horizonTag !== payload.horizon) {
    throw new Error("commitment tags do not match the signed content");
  }
  return payload;
}

export function parseRevealEvent(event: NostrEvent): RevealPayload {
  assertGuessEvent(event);
  const payload = JSON.parse(event.content) as RevealPayload;
  if (payload.type !== "reveal" || payload.app !== GUESS_APP) {
    throw new Error("event is not a guess reveal");
  }
  if (!payload.windowId || !isCall(payload.guess) || !isHex(payload.secret, 32)) {
    throw new Error("reveal payload is incomplete");
  }
  if (payload.horizon !== undefined && !isHorizonId(payload.horizon)) {
    throw new Error("horizon must be 1d, 7d, 30d or 365d");
  }
  if (payload.confidence !== undefined && !isConfidence(payload.confidence)) {
    throw new Error("confidence must be low, medium or high");
  }
  const windowTag = event.tags.find((tag) => tag[0] === "window")?.[1];
  const guessTag = event.tags.find((tag) => tag[0] === "guess")?.[1];
  const horizonTag = event.tags.find((tag) => tag[0] === "horizon")?.[1];
  if (windowTag !== payload.windowId || guessTag !== payload.guess || horizonTag !== payload.horizon) {
    throw new Error("reveal tags do not match the signed content");
  }
  return payload;
}

const MAX_EVENT_CHARS = 2000;

/** Only the seven signed Nostr fields, so nothing extra a sender adds is ever stored. */
export function cleanGuessEvent(event: NostrEvent): NostrEvent {
  if (!event || typeof event !== "object") throw new Error("missing signed event");
  const { kind, tags, content, created_at, pubkey, id, sig } = event;
  const clean = { kind, tags, content, created_at, pubkey, id, sig };
  if (JSON.stringify(clean).length > MAX_EVENT_CHARS) throw new Error("signed event is too large");
  return clean;
}

export function assertGuessEvent(event: NostrEvent): void {
  if (!event || typeof event !== "object") throw new Error("missing signed event");
  if (event.kind !== GUESS_EVENT_KIND) throw new Error("unexpected event kind");
  if (!isHex(event.pubkey, 32) || !isHex(event.id, 32) || !isHex(event.sig, 64)) {
    throw new Error("event is missing a Nostr identity or signature");
  }
  const copy = {
    kind: event.kind,
    tags: event.tags,
    content: event.content,
    created_at: event.created_at,
    pubkey: event.pubkey,
    id: event.id,
    sig: event.sig,
  };
  if (!verifyEvent(copy)) throw new Error("Nostr signature is invalid");
}

export async function revealMatchesCommitment(input: SealInput & { commitment: string }): Promise<boolean> {
  const hashed = await hashGuess(input);
  return hashed === input.commitment.toLowerCase();
}

export function containsPersonalAccountFields(value: unknown): boolean {
  const seen = new Set<unknown>();
  const stack = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    if (seen.has(current)) continue;
    seen.add(current);
    if (Array.isArray(current)) {
      stack.push(...current);
      continue;
    }
    for (const [key, nested] of Object.entries(current)) {
      if (/^(email|e-mail|password|passwd|pass|name|username)$/i.test(key)) return true;
      stack.push(nested);
    }
  }
  return false;
}
