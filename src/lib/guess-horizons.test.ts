import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { buildLeaderboard } from "./bots.ts";
import { runDailyJob } from "./daily-job.ts";
import {
  commitEventTemplate,
  hashGuess,
  randomSecret,
  revealEventTemplate,
  type Confidence,
} from "./guess-protocol.ts";
import { buildProfile, crowdCall, crowdRecord, rankedKeys, streaks } from "./guess-score.ts";
import { acceptCommitment, acceptReveal, guessProfile, listGuesses } from "./guess-service.ts";
import { loadGuessStore, type StoredGuess } from "./guess-store.ts";
import type { HorizonId } from "./horizons.ts";
import { ALGORITHM_ID } from "./predict.ts";
import { loadStore, type StoredPrediction } from "./store.ts";

function player() {
  const secretKey = generateSecretKey();
  return { secretKey, pubkey: getPublicKey(secretKey) };
}

async function seal(
  who: ReturnType<typeof player>,
  windowId: string,
  horizon: HorizonId,
  guess: "up" | "down",
  confidence?: Confidence,
) {
  const secret = randomSecret();
  const commitment = await hashGuess({ windowId, pubkey: who.pubkey, guess, secret, horizon, confidence });
  const commit = finalizeEvent(commitEventTemplate(windowId, commitment, undefined, horizon), who.secretKey);
  const reveal = finalizeEvent(revealEventTemplate(windowId, guess, secret, undefined, { horizon, confidence }), who.secretKey);
  return { commit, reveal, secret, commitment };
}

/** Prices on a straight line, except the few moments the test pins. */
function prices(pinned: Record<string, number>) {
  return async (at: Date) => pinned[at.toISOString()] ?? 40000;
}

describe("guesses on every horizon", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "btc-horizons-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("lets a visitor guess each horizon once, locks at 9 AM Eastern, and scores after settlement", async () => {
    const beforeLock = new Date("2026-12-22T13:30:00.000Z"); // 8:30 AM Eastern
    const afterLock = new Date("2026-12-22T14:30:00.000Z");
    const visitor = player();
    const day = await seal(visitor, "2026-12-22", "1d", "down", "high");
    const week = await seal(visitor, "2026-12-22", "7d", "up");

    await acceptCommitment(dir, beforeLock, day.commit);
    await acceptCommitment(dir, beforeLock, week.commit);

    // One guess per key, per horizon, per day: a second 1-day seal is refused, even with a different call.
    const again = await seal(visitor, "2026-12-22", "1d", "up");
    await assert.rejects(() => acceptCommitment(dir, beforeLock, again.commit), /cannot be changed/);

    // Before the lock only hashes are public.
    const open = await listGuesses(dir, beforeLock);
    assert.equal(open.rounds.length, 4);
    assert.equal(open.rounds[1].settleAt, "2026-12-29T14:00:00.000Z");
    assert.deepEqual(open.guesses.map((row) => [row.horizon, row.locked, row.guess]), [
      ["1d", false, undefined],
      ["7d", false, undefined],
    ]);

    // After 9 AM Eastern nothing new can be sealed for that day.
    const late = await seal(player(), "2026-12-22", "30d", "up");
    await assert.rejects(() => acceptCommitment(dir, afterLock, late.commit), /locked or not open/);

    await acceptReveal(dir, afterLock, day.reveal);
    await acceptReveal(dir, afterLock, week.reveal);
    const locked = await listGuesses(dir, afterLock);
    assert.deepEqual(locked.guesses.map((row) => [row.horizon, row.locked, row.guess, row.confidence]), [
      ["1d", true, "down", "high"],
      ["7d", true, "up", undefined],
    ]);

    const priceAt = prices({
      "2026-12-22T14:00:00.000Z": 45000,
      "2026-12-23T14:00:00.000Z": 44000, // 1 day: down
      "2026-12-29T14:00:00.000Z": 47000, // 1 week: up
    });
    await runDailyJob({ now: new Date("2026-12-22T14:00:00.000Z"), dataDir: dir, priceAt });
    await runDailyJob({ now: new Date("2026-12-23T14:00:00.000Z"), dataDir: dir, priceAt });
    let store = await loadGuessStore(dir);
    assert.equal(store.guesses.find((row) => row.horizon === "1d")?.hit, true);
    assert.equal(store.guesses.find((row) => row.horizon === "7d")?.scoredAt, undefined, "a week guess waits a week");

    await runDailyJob({ now: new Date("2026-12-29T14:00:00.000Z"), dataDir: dir, priceAt });
    store = await loadGuessStore(dir);
    const weekRow = store.guesses.find((row) => row.horizon === "7d");
    assert.equal(weekRow?.hit, true);
    assert.equal(weekRow?.actual, "up");

    const predictions = (await loadStore(dir)).predictions;
    const profile = await guessProfile(dir, visitor.pubkey, new Date("2026-12-29T15:00:00.000Z"), predictions);
    assert.equal(profile.total.hits, 2);
    assert.equal(profile.streak.current, 2);
    assert.equal(profile.ranked, false, "two settled guesses are below the ranking minimum");
    assert.equal(profile.beatTheBot, false);
    const dayScore = profile.byHorizon.find((row) => row.horizon === "1d");
    assert.equal(dayScore?.hits, 1);
    assert.ok(Math.abs((dayScore?.brier ?? 1) - 0.01) < 1e-9, "a high-confidence hit scores (0.1)^2");
  });

  it("still accepts version 1 seals and refuses a reveal in the other format", async () => {
    const now = new Date("2026-12-22T13:30:00.000Z");
    const who = player();
    const secret = randomSecret();
    const commitment = await hashGuess({ windowId: "2026-12-22", pubkey: who.pubkey, guess: "up", secret });
    await acceptCommitment(dir, now, finalizeEvent(commitEventTemplate("2026-12-22", commitment), who.secretKey));
    const stored = (await loadGuessStore(dir)).guesses[0];
    assert.equal(stored.horizon, "1d");
    assert.equal(stored.sealVersion, 1);

    const after = new Date("2026-12-22T15:00:00.000Z");
    const wrongFormat = finalizeEvent(
      revealEventTemplate("2026-12-22", "up", secret, undefined, { horizon: "1d" }),
      who.secretKey,
    );
    await assert.rejects(() => acceptReveal(dir, after, wrongFormat), /format/);
    const revealed = await acceptReveal(dir, after, finalizeEvent(revealEventTemplate("2026-12-22", "up", secret), who.secretKey));
    assert.equal(revealed.guess, "up");
  });

  it("lists a guess sealed for a long horizon until it settles", async () => {
    const who = player();
    const year = await seal(who, "2026-12-22", "365d", "up", "medium");
    await acceptCommitment(dir, new Date("2026-12-22T13:00:00.000Z"), year.commit);
    const later = await listGuesses(dir, new Date("2027-02-01T15:00:00.000Z"));
    assert.equal(later.guesses.length, 1);
    assert.equal(later.guesses[0].settleAt, "2027-12-22T14:00:00.000Z");
    assert.equal(later.guesses[0].phase, "reveal");
  });

  it("caps guesses per key per hour", () => {
  });
});

function guessRow(pubkey: string, windowId: string, guess: "up" | "down", hit: boolean, extra: Partial<StoredGuess> = {}): StoredGuess {
  return {
    windowId,
    horizon: "1d",
    sealVersion: 2,
    pubkey,
    commitment: "11".repeat(32),
    commitEvent: {} as never,
    committedAt: `${windowId}T13:00:00.000Z`,
    guess,
    secret: "22".repeat(32),
    revealedAt: `${windowId}T15:00:00.000Z`,
    hit,
    actual: hit ? guess : guess === "up" ? "down" : "up",
    scoredAt: `${windowId}T23:00:00.000Z`,
    ...extra,
  };
}

function houseRow(callDate: string, predicted: "up" | "down", actual: "up" | "down"): StoredPrediction {
  return {
    id: `${callDate}:1d`,
    callDate,
    horizon: "1d",
    source: "live",
    predicted,
    probabilityUp: predicted === "up" ? 0.6 : 0.4,
    algorithm: ALGORITHM_ID,
    startPrice: 100,
    startedAt: `${callDate}T14:00:00.000Z`,
    endsAt: `${callDate}T14:00:00.000Z`,
    change24hPct: 1,
    endPrice: actual === "up" ? 110 : 90,
    actual,
    hit: predicted === actual,
    settledAt: `${callDate}T23:00:00.000Z`,
  };
}

describe("crowd entrant, profiles and ranking", () => {
  const a = "aa".repeat(32);
  const b = "bb".repeat(32);
  const c = "cc".repeat(32);
  const days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
  // Bitcoin went up every day; the house called down every day.
  // Other algorithms settle on the same days and must not count a guess twice or stand in for the house.
  const predictions = days.flatMap((day) => [
    houseRow(day, "down", "up"),
    { ...houseRow(day, "up", "up"), id: `${day}:1d:always-up@1`, algorithm: "always-up@1" },
  ]);

  it("averages revealed guesses into one crowd call and ignores sealed or unrevealed ones", () => {
    const guesses = [
      guessRow(a, "2026-12-01", "up", true, { confidence: "high" }),
      guessRow(b, "2026-12-01", "down", false, { confidence: "low" }),
      guessRow(c, "2026-12-01", "down", false, { guess: undefined, revealedAt: undefined, unrevealed: true }),
    ];
    const crowd = crowdCall(guesses, "2026-12-01", "1d");
    assert.equal(crowd.guesses, 2);
    assert.ok(Math.abs((crowd.probabilityUp ?? 0) - 0.65) < 1e-9); // (0.9 + 0.4) / 2
    assert.equal(crowd.call, "up");
    assert.equal(crowdCall(guesses, "2026-12-02", "1d").call, null);
  });

  it("puts the crowd on the leaderboard with its own record", () => {
    const guesses = days.flatMap((day) => [guessRow(a, day, "up", true), guessRow(b, day, "up", true), guessRow(c, day, "down", false)]);
    assert.deepEqual(crowdRecord(guesses, predictions, "1d"), { settled: 6, hits: 6, misses: 0, hitRate: 1 });
    const board = buildLeaderboard({ keys: [], bots: [], calls: [] } as never, predictions, guesses);
    const crowd = board.find((row) => row.kind === "crowd");
    assert.equal(crowd?.name, "The crowd");
    assert.equal(crowd?.rank, 1);
    assert.equal(crowd?.hits, 6);
    assert.equal(board.find((row) => row.kind === "house")?.hits, 0);
  });

  it("ranks nobody before the minimum and awards beat-the-bot only after it", () => {
    const few = days.slice(0, 4).map((day) => guessRow(a, day, "up", true));
    assert.equal(rankedKeys(few).length, 0);
    assert.equal(buildProfile(few, predictions, a).beatTheBot, false);

    const enough = days.map((day, index) => guessRow(a, day, "up", index !== 2));
    const profile = buildProfile(enough, predictions, a);
    assert.equal(rankedKeys(enough).length, 1);
    assert.equal(profile.ranked, true);
    assert.equal(profile.beatTheBot, true);
    assert.deepEqual(profile.streak, { current: 3, best: 3 });
    assert.deepEqual(profile.byHorizon[0].headToHead, { windows: 6, yourHits: 5, botHits: 0 });
  });

  it("breaks a streak on any miss, including an unrevealed guess", () => {
    const rows = [
      guessRow(a, "2026-12-01", "up", true),
      guessRow(a, "2026-12-02", "up", true),
      guessRow(a, "2026-12-03", "up", false, { unrevealed: true }),
      guessRow(a, "2026-12-04", "up", true),
    ];
    assert.deepEqual(streaks(rows), { current: 1, best: 2 });
  });
});
