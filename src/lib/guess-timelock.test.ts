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
import { acceptCommitment, acceptReveal, GuessError, listGuesses } from "./guess-service.ts";
import { loadGuessStore } from "./guess-store.ts";
import { dueTimelockCount, openDueTimelocks, openGuessTimelock, roundAtOrAfter } from "./guess-timelock.ts";
import { horizonTimes } from "./guess-window.ts";

const BEFORE_LOCK = new Date("2026-12-22T13:30:00.000Z");
const AFTER_LOCK = new Date("2026-12-22T15:00:00.000Z");
const SETTLE = new Date("2026-12-23T14:00:00.000Z");

async function sealedGuess(windowId: string, guess: "up" | "down", version: 1 | 2 = 2) {
  const secretKey = generateSecretKey();
  const pubkey = getPublicKey(secretKey);
  const secret = randomSecret();
  const horizon = version === 2 ? ("1d" as const) : undefined;
  const commitment = await hashGuess({ windowId, pubkey, guess, secret, horizon });
  const commit = finalizeEvent(commitEventTemplate(windowId, commitment, undefined, horizon), secretKey);
  const reveal = finalizeEvent(
    version === 1
      ? revealEventTemplate(windowId, guess, secret)
      : revealEventTemplate(windowId, guess, secret, undefined, { horizon: "1d" }),
    secretKey,
  );
  return { secretKey, pubkey, secret, commitment, commit, reveal, guess };
}

function fakeCiphertext(reveal: unknown): string {
  return `tlock-test:${Buffer.from(JSON.stringify(reveal), "utf8").toString("base64")}`;
}

describe("time-locked automatic reveal", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "btc-tlock-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("maps the 9:00 AM Eastern lock to a drand round at or just after that instant", () => {
    const { lockAt } = horizonTimes("2026-12-22", "1d", BEFORE_LOCK);
    const round = roundAtOrAfter(lockAt);
    assert.ok(round >= 1);
    const genesisMs = 1_692_803_367_000;
    const periodMs = 3_000;
    const roundTime = genesisMs + (round - 1) * periodMs;
    assert.ok(roundTime >= lockAt.getTime());
    assert.ok(roundTime - lockAt.getTime() < periodMs);
  });

  it("refuses to open a time-locked reveal before the 9:00 AM lock", async () => {
    const sealed = await sealedGuess("2026-12-22", "up");
    const { lockAt } = horizonTimes("2026-12-22", "1d", BEFORE_LOCK);
    await acceptCommitment(dir, BEFORE_LOCK, sealed.commit, {
      round: roundAtOrAfter(lockAt),
      ciphertext: fakeCiphertext(sealed.reveal),
    });

    let decryptCalls = 0;
    await assert.rejects(
      () =>
        openGuessTimelock(dir, BEFORE_LOCK, sealed.pubkey, "2026-12-22", "1d", async () => {
          decryptCalls += 1;
          return JSON.stringify(sealed.reveal);
        }),
      (error: unknown) => error instanceof GuessError && /before the lock|9:00 AM/.test(error.message),
    );
    assert.equal(decryptCalls, 0, "the server must not try to decrypt before the lock");

    const listed = await listGuesses(dir, BEFORE_LOCK, "2026-12-22");
    assert.equal(listed.guesses[0].guess, undefined);
    assert.equal(listed.guesses[0].secret, undefined);
    const raw = await readFile(join(dir, "guesses.json"), "utf8");
    assert.equal(raw.includes(sealed.secret), false);
    assert.equal(raw.includes('"guess":"up"'), false);
  });

  it("refuses a tampered opened reveal and does not count it", async () => {
    const sealed = await sealedGuess("2026-12-22", "up");
    const { lockAt } = horizonTimes("2026-12-22", "1d", BEFORE_LOCK);
    await acceptCommitment(dir, BEFORE_LOCK, sealed.commit, {
      round: roundAtOrAfter(lockAt),
      ciphertext: fakeCiphertext(sealed.reveal),
    });

    const tampered = finalizeEvent(revealEventTemplate("2026-12-22", "down", sealed.secret, undefined, { horizon: "1d" }), sealed.secretKey);
    await assert.rejects(
      () => openGuessTimelock(dir, AFTER_LOCK, sealed.pubkey, "2026-12-22", "1d", async () => JSON.stringify(tampered)),
      /does not match the sealed commitment/,
    );

    const store = await loadGuessStore(dir);
    assert.equal(store.guesses[0].revealedAt, undefined);
    assert.equal(store.guesses[0].guess, undefined);

    const opened = await openGuessTimelock(dir, AFTER_LOCK, sealed.pubkey, "2026-12-22", "1d", async () =>
      JSON.stringify(sealed.reveal),
    );
    assert.equal(opened.guess, "up");
  });

  it("retries opening after a time-lock network outage and then scores without a return visit", async () => {
    const sealed = await sealedGuess("2026-12-22", "down");
    const { lockAt } = horizonTimes("2026-12-22", "1d", BEFORE_LOCK);
    await acceptCommitment(dir, BEFORE_LOCK, sealed.commit, {
      round: roundAtOrAfter(lockAt),
      ciphertext: fakeCiphertext(sealed.reveal),
    });

    let attempts = 0;
    const decrypt = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("drand unavailable");
      return JSON.stringify(sealed.reveal);
    };

    const first = await openDueTimelocks(dir, AFTER_LOCK, decrypt);
    assert.equal(first.opened, 0);
    assert.equal(first.failed, 1);
    assert.equal((await loadGuessStore(dir)).guesses[0].revealedAt, undefined);

    const second = await openDueTimelocks(dir, AFTER_LOCK, decrypt);
    assert.equal(second.opened, 1);
    assert.equal(attempts, 2);
    assert.equal((await loadGuessStore(dir)).guesses[0].guess, "down");

    const priceAt = async (at: Date) => (at.toISOString() === "2026-12-23T14:00:00.000Z" ? 44000 : 45000);
    await runDailyJob({ now: new Date("2026-12-22T14:00:00.000Z"), dataDir: dir, priceAt });
    await runDailyJob({
      now: SETTLE,
      dataDir: dir,
      priceAt,
    });
    const scored = (await loadGuessStore(dir)).guesses[0];
    assert.equal(scored.hit, true);
    assert.equal(scored.unrevealed, false);
  });

  it("does not retry a broken payload on every pass, and still opens the good one beside it", async () => {
    const bad = await sealedGuess("2026-12-22", "up");
    const good = await sealedGuess("2026-12-22", "down");
    const { lockAt } = horizonTimes("2026-12-22", "1d", BEFORE_LOCK);
    const round = roundAtOrAfter(lockAt);
    await acceptCommitment(dir, BEFORE_LOCK, bad.commit, { round, ciphertext: "broken payload ".repeat(4) });
    let badCalls = 0;
    const decrypt = async (ciphertext: string) => {
      if (ciphertext.startsWith("broken")) {
        badCalls += 1;
        throw new Error("cannot decrypt");
      }
      return JSON.stringify(good.reveal);
    };
    await acceptCommitment(dir, BEFORE_LOCK, good.commit, { round, ciphertext: fakeCiphertext(good.reveal) });
    assert.equal(await dueTimelockCount(dir, BEFORE_LOCK), 0, "nothing is due before the lock");
    assert.equal(await dueTimelockCount(dir, AFTER_LOCK), 2);

    assert.equal((await openDueTimelocks(dir, AFTER_LOCK, decrypt)).opened, 1);
    for (let pass = 0; pass < 10; pass += 1) await openDueTimelocks(dir, AFTER_LOCK, decrypt);
    assert.equal(badCalls, 3);
    await openDueTimelocks(dir, new Date(AFTER_LOCK.getTime() + 61_000), decrypt);
    assert.equal(badCalls, 4, "it is retried once the wait is over");
  });

  it("still verifies version 1 and version 2 seals after the time-lock path exists", async () => {
    const v1 = await sealedGuess("2026-12-22", "up", 1);
    const v2 = await sealedGuess("2026-12-22", "down", 2);
    await acceptCommitment(dir, BEFORE_LOCK, v1.commit);
    await acceptCommitment(dir, BEFORE_LOCK, v2.commit);

    const stored = await loadGuessStore(dir);
    assert.equal(stored.guesses.find((row) => row.pubkey === v1.pubkey)?.sealVersion, 1);
    assert.equal(stored.guesses.find((row) => row.pubkey === v2.pubkey)?.sealVersion, 2);

    const revealedV1 = await acceptReveal(dir, AFTER_LOCK, v1.reveal);
    const revealedV2 = await acceptReveal(dir, AFTER_LOCK, v2.reveal);
    assert.equal(revealedV1.guess, "up");
    assert.equal(revealedV2.guess, "down");
  });

  it("still seals a guess when the time-lock network is down at guess time", async () => {
    const sealed = await sealedGuess("2026-12-22", "up");
    const stored = await acceptCommitment(dir, BEFORE_LOCK, sealed.commit);
    assert.equal(stored.commitment, sealed.commitment);
    assert.equal(stored.timelockCiphertext, undefined);
    const listed = await listGuesses(dir, BEFORE_LOCK, "2026-12-22");
    assert.equal(listed.guesses[0].guess, undefined);
  });
});
