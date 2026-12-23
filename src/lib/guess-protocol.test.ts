import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import {
  commitEventTemplate,
  containsPersonalAccountFields,
  hashGuess,
  parseCommitEvent,
  parseRevealEvent,
  randomSecret,
  revealEventTemplate,
  revealMatchesCommitment,
} from "./guess-protocol.ts";
import { commitRound, revealRound } from "./guess-window.ts";

describe("sealed guess protocol", () => {
  it("hashes a guess with a secret so the direction is not in the commitment", async () => {
    const secret = "11".repeat(32);
    const pubkey = "22".repeat(32);
    const commitment = await hashGuess({ windowId: "2026-12-22", pubkey, guess: "up", secret });
    const other = await hashGuess({ windowId: "2026-12-22", pubkey, guess: "down", secret });
    assert.equal(commitment.length, 64);
    assert.notEqual(commitment, other);
    assert.equal(commitment.includes("up"), false);
  });

  it("accepts a matching reveal and detects a changed guess", async () => {
    const keys = generateSecretKey();
    const pubkey = getPublicKey(keys);
    const secret = randomSecret();
    const commitment = await hashGuess({ windowId: "2026-12-22", pubkey, guess: "up", secret });
    const commit = finalizeEvent(commitEventTemplate("2026-12-22", commitment, 1_767_000_000), keys);
    const parsed = parseCommitEvent(commit);
    assert.equal(parsed.commitment, commitment);

    const reveal = finalizeEvent(revealEventTemplate("2026-12-22", "up", secret, 1_767_000_100), keys);
    const revealed = parseRevealEvent(reveal);
    assert.equal(
      await revealMatchesCommitment({
        windowId: revealed.windowId,
        pubkey,
        guess: revealed.guess,
        secret: revealed.secret,
        commitment,
      }),
      true,
    );
    assert.equal(
      await revealMatchesCommitment({
        windowId: revealed.windowId,
        pubkey,
        guess: "down",
        secret: revealed.secret,
        commitment,
      }),
      false,
    );
  });

  it("opens sealing until 9 AM Eastern and reveal after that lock", () => {
    const before = new Date("2026-12-22T13:30:00.000Z");
    assert.equal(commitRound(before).windowId, "2026-12-22");
    assert.equal(revealRound(before).windowId, "2026-12-21");

    const after = new Date("2026-12-22T15:00:00.000Z");
    assert.equal(commitRound(after).windowId, "2026-12-23");
    assert.equal(revealRound(after).windowId, "2026-12-22");
  });

  it("flags stored emails or passwords", () => {
    assert.equal(containsPersonalAccountFields({ guesses: [{ pubkey: "ab" }] }), false);
    assert.equal(containsPersonalAccountFields({ email: "a@b.c" }), true);
    assert.equal(containsPersonalAccountFields({ password: "x" }), true);
  });
});
