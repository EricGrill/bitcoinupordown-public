import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { runDailyJob } from "./daily-job.ts";
import {
  commitEventTemplate,
  hashGuess,
  randomSecret,
  revealEventTemplate,
} from "./guess-protocol.ts";
import { rankedKeys, weightedCrowdGuess } from "./guess-score.ts";
import { acceptCommitment, acceptReveal, exportTrackRecord, GuessError, listGuesses } from "./guess-service.ts";
import { loadGuessStore } from "./guess-store.ts";

async function signedCommit(windowId: string, guess: "up" | "down") {
  const secretKey = generateSecretKey();
  const pubkey = getPublicKey(secretKey);
  const secret = randomSecret();
  const commitment = await hashGuess({ windowId, pubkey, guess, secret });
  const event = finalizeEvent(commitEventTemplate(windowId, commitment), secretKey);
  return { secretKey, pubkey, secret, commitment, event, guess };
}

describe("guess service", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "btc-guess-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("stores only a commitment before the lock and never writes emails or passwords", async () => {
    const now = new Date("2026-12-22T13:30:00.000Z");
    const sealed = await signedCommit("2026-12-22", "up");
    await acceptCommitment(dir, now, sealed.event);

    const listed = await listGuesses(dir, now, "2026-12-22");
    assert.equal(listed.guesses.length, 1);
    assert.equal(listed.guesses[0].commitment, sealed.commitment);
    assert.equal(listed.guesses[0].guess, undefined);
    assert.equal(listed.guesses[0].secret, undefined);

    const raw = await readFile(join(dir, "guesses.json"), "utf8");
    assert.equal(raw.includes(sealed.secret), false);
    assert.equal(raw.toLowerCase().includes("email"), false);
    assert.equal(raw.toLowerCase().includes("password"), false);
    const store = await loadGuessStore(dir);
    assert.equal(store.guesses[0].guess, undefined);
  });

  it("rejects a commitment after the 9 AM lock and a reveal that changes the guess", async () => {
    const before = new Date("2026-12-22T13:30:00.000Z");
    const after = new Date("2026-12-22T15:00:00.000Z");
    const sealed = await signedCommit("2026-12-22", "up");
    await acceptCommitment(dir, before, sealed.event);

    await assert.rejects(() => acceptCommitment(dir, after, sealed.event), GuessError);

    const changed = finalizeEvent(revealEventTemplate("2026-12-22", "down", sealed.secret), sealed.secretKey);
    await assert.rejects(() => acceptReveal(dir, after, changed), /does not match the sealed commitment/);

    const honest = finalizeEvent(revealEventTemplate("2026-12-22", "up", sealed.secret), sealed.secretKey);
    const revealed = await acceptReveal(dir, after, honest);
    assert.equal(revealed.guess, "up");
  });

  it("refuses far-future windows and drops anything unsigned the sender adds", async () => {
    const now = new Date("2026-12-22T13:30:00.000Z");
    const future = await signedCommit("2027-06-01", "up");
    await assert.rejects(() => acceptCommitment(dir, now, future.event), /not open yet/);

    const sealed = await signedCommit("2026-12-22", "up");
    await acceptCommitment(dir, now, { ...sealed.event, junk: "x" } as never);
    assert.equal("junk" in (await loadGuessStore(dir)).guesses[0].commitEvent, false);
  });

  it("keeps every guess when many arrive at once", async () => {
    const now = new Date("2026-12-22T13:30:00.000Z");
    const sealed = await Promise.all(Array.from({ length: 8 }, () => signedCommit("2026-12-22", "up")));
    await Promise.all(sealed.map((row) => acceptCommitment(dir, now, row.event)));
    assert.equal((await loadGuessStore(dir)).guesses.length, 8);
  });

  it("scores unrevealed guesses as misses and exports a checkable record", async () => {
    const prices: Record<string, number> = {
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
    const priceAt = async (at: Date) => {
      const price = prices[at.toISOString()];
      if (price == null) throw new Error(`missing price ${at.toISOString()}`);
      return price;
    };

    await runDailyJob({ now: new Date("2026-12-22T14:00:00.000Z"), dataDir: dir, priceAt });

    const revealed = await signedCommit("2026-12-22", "down");
    const hidden = await signedCommit("2026-12-22", "up");
    // Window 2026-12-22 locked at 9 AM, so commitments must be stored as if they arrived earlier.
    const storeBefore = await loadGuessStore(dir);
    storeBefore.guesses.push(
      {
        windowId: "2026-12-22",
        pubkey: revealed.pubkey,
        commitment: revealed.commitment,
        commitEvent: revealed.event,
        committedAt: "2026-12-22T13:00:00.000Z",
      },
      {
        windowId: "2026-12-22",
        pubkey: hidden.pubkey,
        commitment: hidden.commitment,
        commitEvent: hidden.event,
        committedAt: "2026-12-22T13:05:00.000Z",
      },
    );
    const { saveGuessStore } = await import("./guess-store.ts");
    await saveGuessStore(dir, storeBefore);

    const revealEvent = finalizeEvent(
      revealEventTemplate("2026-12-22", "down", revealed.secret),
      revealed.secretKey,
    );
    await acceptReveal(dir, new Date("2026-12-22T16:00:00.000Z"), revealEvent);

    await runDailyJob({ now: new Date("2026-12-23T14:00:00.000Z"), dataDir: dir, priceAt });
    const store = await loadGuessStore(dir);
    const revealedRow = store.guesses.find((guess) => guess.pubkey === revealed.pubkey);
    const hiddenRow = store.guesses.find((guess) => guess.pubkey === hidden.pubkey);
    assert.equal(revealedRow?.hit, true);
    assert.equal(hiddenRow?.hit, false);
    assert.equal(hiddenRow?.unrevealed, true);

    const exported = await exportTrackRecord(dir, revealed.pubkey, new Date("2026-12-23T15:00:00.000Z"));
    assert.equal(exported.record.hits, 1);
    assert.equal(exported.guesses[0].guess, "down");
    assert.equal(exported.guesses[0].secret, revealed.secret);
  });

  it("ranks only keys with enough settled history and weights the crowd by accuracy", () => {
    const guesses = [
      ...Array.from({ length: 5 }, (_, index) => ({
        windowId: `2026-12-0${index + 1}`,
        pubkey: "aa".repeat(32),
        commitment: "11".repeat(32),
        commitEvent: {} as never,
        committedAt: "2026-12-01T00:00:00.000Z",
        guess: "up" as const,
        secret: "22".repeat(32),
        revealedAt: "2026-12-01T15:00:00.000Z",
        hit: true,
        scoredAt: "2026-12-02T14:00:00.000Z",
      })),
      {
        windowId: "2026-12-10",
        pubkey: "bb".repeat(32),
        commitment: "11".repeat(32),
        commitEvent: {} as never,
        committedAt: "2026-12-10T00:00:00.000Z",
        guess: "down" as const,
        secret: "22".repeat(32),
        revealedAt: "2026-12-10T15:00:00.000Z",
        hit: false,
        scoredAt: "2026-12-11T14:00:00.000Z",
      },
      {
        windowId: "2026-12-22",
        pubkey: "aa".repeat(32),
        commitment: "11".repeat(32),
        commitEvent: {} as never,
        committedAt: "2026-12-22T13:00:00.000Z",
        guess: "up" as const,
        secret: "22".repeat(32),
        revealedAt: "2026-12-22T15:00:00.000Z",
      },
      {
        windowId: "2026-12-22",
        pubkey: "bb".repeat(32),
        commitment: "11".repeat(32),
        commitEvent: {} as never,
        committedAt: "2026-12-22T13:00:00.000Z",
        guess: "down" as const,
        secret: "22".repeat(32),
        revealedAt: "2026-12-22T15:00:00.000Z",
      },
    ];
    const ranked = rankedKeys(guesses);
    assert.equal(ranked.length, 1);
    assert.equal(ranked[0].pubkey, "aa".repeat(32));
    const crowd = weightedCrowdGuess(guesses, "2026-12-22");
    assert.equal(crowd.call, "up");
    assert.equal(crowd.rankedKeys, 1);
  });
});
