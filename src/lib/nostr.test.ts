import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import * as nip19 from "nostr-tools/nip19";
import { generateSecretKey, verifyEvent, type Event as NostrEvent } from "nostr-tools/pure";
import { callsFilePath, settlementFilePath, sha256Hex } from "./attest.ts";
import { runDailyJob } from "./daily-job.ts";
import {
  configuredRelays,
  configuredSiteIdentity,
  DEFAULT_NOSTR_RELAYS,
  defaultRelayPublisher,
  loadNostrIndex,
  NIP03_OTS_KIND,
  NOSTR_NOTE_KIND,
  nostrIndexPath,
  nostrOtsPath,
  parseNostrPrivateKey,
  publishNostrRecords,
  retryNostrIn,
  signNostrEvent,
  signerFromSecretKey,
  type DigestStamper,
  type RelayPublisher,
} from "./nostr.ts";
import { houseLiveCalls } from "./house.ts";
import { loadStore } from "./store.ts";

const NINE_AM: Record<string, number> = {
  "2025-12-22T14:00:00.000Z": 90000,
  "2025-12-23T14:00:00.000Z": 90000,
  "2026-11-22T14:00:00.000Z": 60000,
  "2026-11-23T14:00:00.000Z": 60000,
  "2026-12-15T14:00:00.000Z": 46000,
  "2026-12-16T14:00:00.000Z": 46000,
  "2026-12-21T14:00:00.000Z": 44000,
  "2026-12-22T14:00:00.000Z": 45000,
  "2026-12-23T14:00:00.000Z": 44500,
};

const TEST_RELAYS = [
  "wss://relay1.example.test",
  "wss://relay2.example.test",
  "wss://relay3.example.test",
  "wss://relay4.example.test",
  "wss://relay5.example.test",
];

async function priceAt(at: Date): Promise<number> {
  const price = NINE_AM[at.toISOString()];
  if (price == null) throw new Error(`unexpected timestamp: ${at.toISOString()}`);
  return price;
}

function fakeDigestProof(digestHex: string, anchored: boolean): Buffer {
  return Buffer.concat([
    Buffer.from(anchored ? "OTSANCD" : "OTSPEND"),
    Buffer.from(digestHex, "hex"),
  ]);
}

function fakeDigestStamper(options?: { anchorOnUpgrade?: boolean; anchorImmediately?: boolean }): DigestStamper & {
  stamps: number;
  upgrades: number;
} {
  let anchored = Boolean(options?.anchorImmediately);
  const stamper = {
    stamps: 0,
    upgrades: 0,
    async stamp(digestHex: string) {
      stamper.stamps += 1;
      return fakeDigestProof(digestHex, anchored);
    },
    async upgrade(proofBytes: Buffer) {
      stamper.upgrades += 1;
      if (options?.anchorOnUpgrade && proofBytes.subarray(0, 7).toString() === "OTSPEND") {
        anchored = true;
        return {
          changed: true,
          bytes: Buffer.concat([Buffer.from("OTSANCD"), proofBytes.subarray(7)]),
        };
      }
      return { changed: false, bytes: proofBytes };
    },
    inspect(proofBytes: Buffer, digestHex: string) {
      const tag = proofBytes.subarray(0, 7).toString();
      const digest = proofBytes.subarray(7).toString("hex");
      return {
        bound: (tag === "OTSPEND" || tag === "OTSANCD") && digest === digestHex.toLowerCase(),
        bitcoinAttested: tag === "OTSANCD",
      };
    },
  };
  return stamper;
}

describe("Nostr configuration and keys", () => {
  it("defaults to at least five independent public wss relays", () => {
    assert.ok(DEFAULT_NOSTR_RELAYS.length >= 5);
    const hosts = new Set(DEFAULT_NOSTR_RELAYS.map((url) => new URL(url).host));
    assert.equal(hosts.size, DEFAULT_NOSTR_RELAYS.length);
    for (const url of DEFAULT_NOSTR_RELAYS) {
      assert.equal(new URL(url).protocol, "wss:");
    }
  });

  it("parses nsec and hex private keys without echoing secrets on error", () => {
    const sk = generateSecretKey();
    const hex = Buffer.from(sk).toString("hex");
    const nsec = nip19.nsecEncode(sk);

    assert.deepEqual(parseNostrPrivateKey(hex), sk);
    assert.deepEqual(parseNostrPrivateKey(nsec), sk);

    const bogus = "nsec1thisisdefinitelynotavalidsecretkey123456";
    assert.throws(
      () => parseNostrPrivateKey(bogus),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message.includes(bogus), false);
        return true;
      },
    );
  });

  it("parses custom NOSTR_RELAYS and ignores invalid entries", () => {
    const relays = configuredRelays({
      NOSTR_RELAYS: "wss://a.example, https://bad.example, wss://b.example, wss://a.example",
    });
    assert.deepEqual(relays, ["wss://a.example", "wss://b.example"]);
  });

  it("resolves site public identity from private key, public key, or index without exposing secrets", () => {
    const signer = signerFromSecretKey(generateSecretKey());
    const fromPrivate = configuredSiteIdentity(null, { NOSTR_PRIVATE_KEY: nip19.nsecEncode(signer.secretKey) });
    assert.deepEqual(fromPrivate, { pubkey: signer.pubkey, npub: signer.npub });

    const fromPublic = configuredSiteIdentity(null, { NOSTR_PUBLIC_KEY: signer.npub });
    assert.deepEqual(fromPublic, { pubkey: signer.pubkey, npub: signer.npub });
  });
});

describe("Nostr daily call and settlement publishing", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "btc-nostr-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const run = (now: string) => runDailyJob({ now: new Date(now), dataDir: dir, priceAt });

  it("signs one kind-1 morning post with all four calls and the daily file SHA-256 hash across five relays", async () => {
    const signer = signerFromSecretKey(generateSecretKey());
    await run("2026-12-22T14:00:00.000Z");

    const received: Array<{ url: string; event: NostrEvent }> = [];
    const publisher: RelayPublisher = {
      async publish(url, event) {
        received.push({ url, event });
        return { accepted: true, message: "stored" };
      },
    };
    const stamper = fakeDigestStamper();

    const index = await publishNostrRecords({
      dataDir: dir,
      now: new Date("2026-12-22T14:00:05.000Z"),
      signer,
      relays: TEST_RELAYS,
      publisher,
      stamper,
    });

    const post = index.calls["2026-12-22"];
    assert.ok(post);
    assert.equal(post.event.kind, NOSTR_NOTE_KIND);
    assert.equal(post.event.pubkey, signer.pubkey);
    assert.equal(verifyEvent(post.event), true);

    const dailyBytes = await readFile(callsFilePath(dir, "2026-12-22"));
    const dailyHash = sha256Hex(dailyBytes);
    assert.equal(post.fileSha256, dailyHash);
    assert.ok(post.event.content.includes(dailyHash));
    assert.ok(post.event.content.includes("1 day: UP"));
    assert.ok(post.event.content.includes("1 week: DOWN"));
    assert.ok(post.event.content.includes("1 month: DOWN"));
    assert.ok(post.event.content.includes("1 year: DOWN"));
    assert.deepEqual(
      post.event.tags.find((tag) => tag[0] === "x"),
      ["x", dailyHash],
    );

    assert.equal(post.acceptedRelays.length, 5);
    assert.equal(received.filter((item) => item.event.kind === NOSTR_NOTE_KIND).length, 5);

    const decoded = nip19.decode(post.nevent);
    assert.equal(decoded.type, "nevent");
    assert.equal(decoded.data.id, post.event.id);
    assert.equal(decoded.data.author, signer.pubkey);
    assert.equal(decoded.data.relays?.length, 3);

    // Ensure no private key material is ever written to nostr.json.
    const rawIndex = await readFile(nostrIndexPath(dir), "utf8");
    const secretHex = Buffer.from(signer.secretKey).toString("hex");
    assert.equal(rawIndex.includes(secretHex), false);
    assert.equal(rawIndex.includes("nsec1"), false);
  });

  it("signs a second kind-1 settlement post including misses and referencing the call post", async () => {
    const signer = signerFromSecretKey(generateSecretKey());
    const publisher: RelayPublisher = {
      async publish() {
        return { accepted: true };
      },
    };
    const stamper = fakeDigestStamper();

    await run("2026-12-22T14:00:00.000Z");
    await publishNostrRecords({
      dataDir: dir,
      now: new Date("2026-12-22T14:00:05.000Z"),
      signer,
      relays: TEST_RELAYS,
      publisher,
      stamper,
    });

    await run("2026-12-23T14:00:00.000Z");
    const index = await publishNostrRecords({
      dataDir: dir,
      now: new Date("2026-12-23T14:00:05.000Z"),
      signer,
      relays: TEST_RELAYS,
      publisher,
      stamper,
    });

    const settlement = index.settlements["2026-12-23"];
    assert.ok(settlement);
    assert.equal(settlement.event.kind, NOSTR_NOTE_KIND);
    assert.equal(verifyEvent(settlement.event), true);

    const settlementBytes = await readFile(settlementFilePath(dir, "2026-12-23"));
    const settlementHash = sha256Hex(settlementBytes);
    assert.equal(settlement.fileSha256, settlementHash);
    assert.ok(settlement.event.content.includes(settlementHash));
    assert.ok(settlement.event.content.includes("MISS"));
    assert.ok(settlement.event.content.includes("actual DOWN"));

    const callPost = index.calls["2026-12-22"];
    assert.ok(callPost);
    assert.ok(settlement.event.tags.some((tag) => tag[0] === "e" && tag[1] === callPost.event.id));
  });

  it("saves a signed post before sending it, so a crash cannot sign a second version of the day", async () => {
    const signer = signerFromSecretKey(generateSecretKey());
    await run("2026-12-22T14:00:00.000Z");
    const sent: string[] = [];
    const saved: Array<string | undefined> = [];
    await publishNostrRecords({
      dataDir: dir,
      now: new Date("2026-12-22T14:00:05.000Z"),
      signer,
      relays: TEST_RELAYS,
      publisher: {
        async publish(_url, event) {
          if (event.kind === NOSTR_NOTE_KIND) {
            sent.push(event.id);
            saved.push((await loadNostrIndex(dir)).calls["2026-12-22"]?.event.id);
          }
          return { accepted: true };
        },
      },
      stamper: fakeDigestStamper(),
    });
    assert.equal(sent.length, TEST_RELAYS.length);
    assert.deepEqual(saved, sent);
  });

  it("says in the post when it was signed late", async () => {
    const signer = signerFromSecretKey(generateSecretKey());
    await run("2026-12-22T14:00:00.000Z");
    const publisher: RelayPublisher = { publish: async () => ({ accepted: true }) };
    const index = await publishNostrRecords({
      dataDir: dir,
      now: new Date("2026-12-23T03:40:00.000Z"),
      signer,
      relays: TEST_RELAYS,
      publisher,
      stamper: fakeDigestStamper(),
    });
    assert.match(index.calls["2026-12-22"].event.content, /Signed late, at 2026-12-23 03:40 UTC\./);
  });

  it("never blocks 9:00 AM calls when all relays fail, and retries only unaccepted relays with the same event id", async () => {
    const signer = signerFromSecretKey(generateSecretKey());
    await run("2026-12-22T14:00:00.000Z");

    const failingPublisher: RelayPublisher = {
      async publish(url) {
        if (url === TEST_RELAYS[0]) throw new Error("ECONNREFUSED");
        return { accepted: false, message: "relay unavailable" };
      },
    };
    const stamper = fakeDigestStamper();

    const first = await publishNostrRecords({
      dataDir: dir,
      now: new Date("2026-12-22T14:00:05.000Z"),
      signer,
      relays: TEST_RELAYS,
      publisher: failingPublisher,
      stamper,
    });

    // The 9:00 AM calls are still safely recorded in SQLite.
    const store = await loadStore(dir);
    assert.equal(houseLiveCalls(store.predictions).length, 4);

    const firstPost = first.calls["2026-12-22"];
    assert.ok(firstPost);
    assert.equal(firstPost.acceptedRelays.length, 0);
    assert.equal(firstPost.relays[TEST_RELAYS[0]]?.message, "ECONNREFUSED");
    assert.equal(retryNostrIn(first), 60_000);

    // Retry when 4 of 5 relays recover: must keep exact same signed event ID and only publish to unaccepted relays.
    const retriedUrls: string[] = [];
    const partialPublisher: RelayPublisher = {
      async publish(url, event) {
        if (event.kind === NOSTR_NOTE_KIND) retriedUrls.push(url);
        if (url === TEST_RELAYS[4]) return { accepted: false, message: "rate limited" };
        return { accepted: true, message: "ok" };
      },
    };

    const second = await publishNostrRecords({
      dataDir: dir,
      now: new Date("2026-12-22T14:01:05.000Z"),
      signer,
      relays: TEST_RELAYS,
      publisher: partialPublisher,
      stamper,
    });

    const secondPost = second.calls["2026-12-22"];
    assert.ok(secondPost);
    assert.equal(secondPost.event.id, firstPost.event.id);
    assert.equal(secondPost.event.sig, firstPost.event.sig);
    assert.equal(secondPost.acceptedRelays.length, 4);
    assert.equal(secondPost.relays[TEST_RELAYS[4]]?.accepted, false);
    assert.equal(retriedUrls.length, 5);

    // A third run with >=3 accepted relays does not re-publish the kind-1 event.
    retriedUrls.length = 0;
    await publishNostrRecords({
      dataDir: dir,
      now: new Date("2026-12-22T14:02:05.000Z"),
      signer,
      relays: TEST_RELAYS,
      publisher: partialPublisher,
      stamper,
    });
    assert.equal(retriedUrls.length, 0);
  });

  it("attaches a NIP-03 kind-1040 OpenTimestamps proof once anchored in Bitcoin and tolerates relays that reject it", async () => {
    const signer = signerFromSecretKey(generateSecretKey());
    await run("2026-12-22T14:00:00.000Z");

    const nip03Attempts: string[] = [];
    const publisher: RelayPublisher = {
      async publish(url, event) {
        if (event.kind === NIP03_OTS_KIND) {
          nip03Attempts.push(url);
          if (url === TEST_RELAYS[0] || url === TEST_RELAYS[1]) {
            return { accepted: true, message: "stored" };
          }
          return { accepted: false, message: "blocked: kind 1040 unsupported" };
        }
        return { accepted: true, message: "stored" };
      },
    };
    const stamper = fakeDigestStamper({ anchorOnUpgrade: true });

    // Run 1: kind 1 published, OTS stamp is pending (not yet Bitcoin-attested), so no kind 1040 yet.
    const first = await publishNostrRecords({
      dataDir: dir,
      now: new Date("2026-12-22T14:00:05.000Z"),
      signer,
      relays: TEST_RELAYS,
      publisher,
      stamper,
    });
    assert.equal(first.calls["2026-12-22"]?.nip03?.otsStatus, "pending");
    assert.equal(first.calls["2026-12-22"]?.nip03?.event, undefined);
    assert.equal(nip03Attempts.length, 0);
    assert.equal(retryNostrIn(first), 10 * 60_000);

    // Run 2: OTS proof upgrades to anchored -> NIP-03 kind 1040 signed & sent to relays.
    const second = await publishNostrRecords({
      dataDir: dir,
      now: new Date("2026-12-22T15:00:05.000Z"),
      signer,
      relays: TEST_RELAYS,
      publisher,
      stamper,
    });
    const post = second.calls["2026-12-22"];
    assert.ok(post?.nip03?.event);
    assert.equal(post.nip03.otsStatus, "anchored");
    assert.equal(post.nip03.event.kind, NIP03_OTS_KIND);
    assert.equal(verifyEvent(post.nip03.event), true);
    assert.deepEqual(
      post.nip03.event.tags.find((tag) => tag[0] === "e")?.[1],
      post.event.id,
    );
    assert.deepEqual(
      post.nip03.event.tags.find((tag) => tag[0] === "k"),
      ["k", "1"],
    );

    const storedOts = await readFile(nostrOtsPath(dir, "calls", "2026-12-22"));
    assert.equal(post.nip03.event.content, storedOts.toString("base64"));
    assert.equal(
      createHash("sha256").update(Buffer.from(post.nip03.event.content, "base64")).digest("hex"),
      createHash("sha256").update(storedOts).digest("hex"),
    );

    assert.deepEqual(post.nip03.acceptedRelays, [TEST_RELAYS[0], TEST_RELAYS[1]]);
    assert.equal(post.nip03.relays[TEST_RELAYS[2]]?.accepted, false);
    assert.equal(retryNostrIn(second), null);

    // Run 3: does not spam relays that already rejected kind 1040.
    nip03Attempts.length = 0;
    await publishNostrRecords({
      dataDir: dir,
      now: new Date("2026-12-22T16:00:05.000Z"),
      signer,
      relays: TEST_RELAYS,
      publisher,
      stamper,
    });
    assert.equal(nip03Attempts.length, 0);
  });

  it("skips cleanly when NOSTR_PRIVATE_KEY is not configured", async () => {
    await run("2026-12-22T14:00:00.000Z");
    const index = await publishNostrRecords({
      dataDir: dir,
      now: new Date("2026-12-22T14:00:05.000Z"),
      signer: null,
    });
    assert.equal(index.pubkey, null);
    assert.deepEqual(index.calls, {});
    const reloaded = await loadNostrIndex(dir);
    assert.equal(reloaded.pubkey, null);
  });
});

function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  }
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function decodeWsClientFrame(buf: Buffer): { opcode: number; payload: Buffer; bytesRead: number } | null {
  if (buf.length < 6) return null;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  if (!masked) return null;
  let length = buf[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buf.length < 8) return null;
    length = buf.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    return null;
  }
  const bytesRead = offset + 4 + length;
  if (buf.length < bytesRead) return null;
  const mask = buf.subarray(offset, offset + 4);
  const payload = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) {
    payload[i] = buf[offset + 4 + i] ^ mask[i % 4];
  }
  return { opcode, payload, bytesRead };
}

async function startMockNostrRelay(handler: (event: NostrEvent) => [boolean, string] | null) {
  const server = createServer();
  const sockets = new Set<import("node:stream").Duplex>();
  const received: NostrEvent[] = [];
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    let pending: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length > 0) {
        const frame = decodeWsClientFrame(pending);
        if (!frame) return;
        pending = pending.subarray(frame.bytesRead);
        if (frame.opcode === 0x08) {
          socket.write(Buffer.from([0x88, 0x00]));
          socket.end();
          return;
        }
        if (frame.opcode !== 0x01) continue;
        const parsed = JSON.parse(frame.payload.toString("utf8")) as unknown[];
        if (parsed[0] === "EVENT" && parsed[1] && typeof parsed[1] === "object") {
          const event = parsed[1] as NostrEvent;
          received.push(event);
          const reply = handler(event);
          if (reply) {
            const [ok, reason] = reply;
            socket.write(encodeWsTextFrame(JSON.stringify(["OK", event.id, ok, reason])));
          }
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}`,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        sockets.clear();
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

describe("defaultRelayPublisher WebSocket wire protocol", () => {
  it("reports a refused connection as an ordinary failure", async () => {
    const signer = signerFromSecretKey(generateSecretKey());
    const event = signNostrEvent({ kind: NOSTR_NOTE_KIND, created_at: 1, tags: [], content: "x" }, signer.secretKey);
    const uncaught: unknown[] = [];
    const listener = (error: unknown) => uncaught.push(error);
    process.on("uncaughtException", listener);
    const result = await defaultRelayPublisher.publish("ws://127.0.0.1:1", event, 2_000);
    await new Promise((resolve) => setTimeout(resolve, 50));
    process.off("uncaughtException", listener);
    assert.deepEqual(result, { accepted: false, message: "connection failed" });
    assert.equal(uncaught.length, 0);
  });

  it("publishes a signed event over WebSocket and records OK true, duplicate, OK false, and timeouts", async () => {
    const signer = signerFromSecretKey(generateSecretKey());
    const event = signNostrEvent(
      {
        kind: NOSTR_NOTE_KIND,
        created_at: 1766412000,
        tags: [["t", "bitcoinupordown"]],
        content: "wire test",
      },
      signer.secretKey,
    );

    const accepting = await startMockNostrRelay(() => [true, "stored"]);
    const duplicate = await startMockNostrRelay(() => [false, "duplicate: already have this event"]);
    const rejecting = await startMockNostrRelay(() => [false, "blocked: unsupported kind"]);
    const silent = await startMockNostrRelay(() => null);

    try {
      const okResult = await defaultRelayPublisher.publish(accepting.url, event, 3000);
      assert.equal(okResult.accepted, true);
      assert.equal(accepting.received.length, 1);
      assert.equal(verifyEvent(accepting.received[0]), true);

      const dupResult = await defaultRelayPublisher.publish(duplicate.url, event, 3000);
      assert.equal(dupResult.accepted, true);

      const rejResult = await defaultRelayPublisher.publish(rejecting.url, event, 3000);
      assert.equal(rejResult.accepted, false);
      assert.match(rejResult.message ?? "", /unsupported kind/);

      const timedOut = await defaultRelayPublisher.publish(silent.url, event, 250);
      assert.equal(timedOut.accepted, false);
      assert.match(timedOut.message ?? "", /timed out/);
    } finally {
      await Promise.all([accepting.close(), duplicate.close(), rejecting.close(), silent.close()]);
    }
  });
});
