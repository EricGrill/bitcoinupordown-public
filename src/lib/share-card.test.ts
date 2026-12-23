import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildProfile } from "./guess-score.ts";
import type { StoredGuess } from "./guess-store.ts";
import {
  brandedCard,
  cardOrBranded,
  cardText,
  dailyCallCard,
  pageShareMetadata,
  profileShareCard,
  shortKey,
  sinceShareCard,
} from "./share-card.ts";
import type { StoredPrediction } from "./store.ts";

const KEY = "ab".repeat(32);

function settledGuess(windowId: string, hit: boolean, horizon: StoredGuess["horizon"] = "1d"): StoredGuess {
  return {
    windowId,
    horizon,
    pubkey: KEY,
    commitment: "11".repeat(32),
    commitEvent: {} as never,
    committedAt: `${windowId}T13:00:00.000Z`,
    guess: hit ? "up" : "down",
    secret: "22".repeat(32),
    revealedAt: `${windowId}T15:00:00.000Z`,
    hit,
    scoredAt: `${windowId}T14:00:00.000Z`,
    actual: "up",
  };
}

function houseCall(callDate: string, hit: boolean): StoredPrediction {
  return {
    id: `${callDate}-1d`,
    predicted: "up",
    algorithm: "momentum-24h",
    startPrice: 100,
    startedAt: `${callDate}T14:00:00.000Z`,
    endsAt: `${callDate}T14:00:00.000Z`,
    change24hPct: 1,
    horizon: "1d",
    probabilityUp: 0.62,
    source: "live",
    callDate,
    hit,
    actual: hit ? "up" : "down",
    settledAt: `${callDate}T14:00:00.000Z`,
    endPrice: hit ? 110 : 90,
  };
}

describe("share cards", () => {
  it("writes the head-to-head line over the same settled days, plus the streak", () => {
    const guesses = [
      settledGuess("2026-12-01", true),
      settledGuess("2026-12-02", true),
      settledGuess("2026-12-03", true),
      settledGuess("2026-12-04", true),
      settledGuess("2026-12-05", true),
      settledGuess("2026-12-06", true),
      settledGuess("2026-12-07", true),
      settledGuess("2026-12-08", false),
      settledGuess("2026-12-09", false),
      settledGuess("2026-12-10", false),
    ];
    const predictions = [
      houseCall("2026-12-01", true),
      houseCall("2026-12-02", true),
      houseCall("2026-12-03", true),
      houseCall("2026-12-04", true),
      houseCall("2026-12-05", false),
      houseCall("2026-12-06", false),
      houseCall("2026-12-07", false),
      houseCall("2026-12-08", false),
      houseCall("2026-12-09", false),
      houseCall("2026-12-10", false),
    ];
    const card = profileShareCard(buildProfile(guesses, predictions, KEY));
    assert.equal(card.title, "I'm 7-3, the bot is 4-6");
    assert.match(card.detail, /Streak 0/);
    assert.match(card.footer, /Same 10 settled calls/);
    assert.equal(cardText(card).includes(KEY), false);
    assert.equal(card.kicker, `Guesser ${shortKey(KEY)}`);
  });

  it("invites a new key to play instead of showing 0-0", () => {
    const card = profileShareCard(buildProfile([], [], KEY));
    assert.equal(card.title, "Play today's call");
    assert.equal(cardText(card).includes("0-0"), false);
    assert.equal(cardText(card).includes("I'm 0"), false);
  });

  it("keeps a sealed guess off the card", () => {
    const sealed: StoredGuess = {
      windowId: "2026-12-22",
      horizon: "1d",
      pubkey: KEY,
      commitment: "11".repeat(32),
      commitEvent: {} as never,
      committedAt: "2026-12-22T13:00:00.000Z",
      guess: "down",
      secret: "22".repeat(32),
    };
    const card = profileShareCard(buildProfile([sealed], [houseCall("2026-12-22", true)], KEY));
    const text = cardText(card);
    assert.equal(card.title, "Play today's call");
    assert.equal(/\bdown\b/i.test(text), false);
    assert.equal(/\bup\b/i.test(text), false);
    assert.equal(text.includes(KEY), false);
    assert.equal(text.includes(sealed.secret ?? ""), false);
  });

  it("dates the daily-call card and falls back to a branded card when loading fails", async () => {
    const dated = dailyCallCard(
      { callDate: "2026-12-22", predicted: "up", probabilityUp: 0.62 },
      "2026-12-22",
    );
    assert.match(dated.kicker, /2026-12-22/);
    assert.equal(dated.title, "UP");
    assert.equal(dated.detail, "62% chance of up, says the bot");
    const down = dailyCallCard({ callDate: "2026-12-22", predicted: "down", probabilityUp: 0.49 }, "2026-12-22");
    assert.equal(down.title, "DOWN");
    assert.equal(down.detail, "51% chance of down, says the bot");

    const failed = await cardOrBranded(async () => {
      throw new Error("price feed down");
    });
    assert.deepEqual(failed, brandedCard("The price feed is unavailable."));
  });

  it("uses absolute bitcoinupordown.com Open Graph and Twitter URLs", () => {
    const metadata = pageShareMetadata({
      title: "Bitcoin Up or Down",
      description: "Today's call",
      path: "/",
      imagePath: "/opengraph-image?d=2026-12-22",
    });
    assert.equal(metadata.openGraph?.url, "https://bitcoinupordown.com/");
    const images = metadata.openGraph?.images;
    const image = Array.isArray(images) ? images[0] : images;
    assert.equal(
      typeof image === "object" && image && "url" in image ? image.url : image,
      "https://bitcoinupordown.com/opengraph-image?d=2026-12-22",
    );
    assert.equal(metadata.twitter && "card" in metadata.twitter ? metadata.twitter.card : undefined, "summary_large_image");
  });

  it("shows the giant since-page direction and percentage", () => {
    const card = sinceShareCard({ ok: true, date: "2024-04-20", changePct: 12.5, direction: "up" }, "2026-12-22");
    assert.match(card.footer, /as of 2026-12-22/);
    assert.equal(card.title, "UP");
    assert.equal(card.detail, "+12.50%");
    const failed = sinceShareCard({ ok: false, code: "feed-failure" }, "2026-12-22");
    assert.match(failed.detail, /price feed is unavailable/);
    assert.doesNotMatch(sinceShareCard({ ok: false, code: "future" }, "2026-12-22").detail, /price feed/);
    assert.equal(failed.title, brandedCard().title);
  });
});
