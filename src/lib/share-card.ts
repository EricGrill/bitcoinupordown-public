import type { Metadata } from "next";
import { currentPredictionWindow } from "./clock.ts";
import { houseLiveCalls } from "./house.ts";
import type { Profile } from "./guess-score.ts";
import type { StoredPrediction } from "./store.ts";

export const SITE_ORIGIN = "https://bitcoinupordown.com";
export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

export type ShareTone = "up" | "down" | "flat" | "ink";

export type ShareCardModel = {
  kicker: string;
  title: string;
  detail: string;
  footer: string;
  tone: ShareTone;
};

export function absoluteUrl(path: string): string {
  return new URL(path, SITE_ORIGIN).toString();
}

/** Short words such as UP fill the card; whole sentences still fit on two lines. */
export function titleSize(title: string): number {
  if (title.length <= 4) return 250;
  if (title.length <= 20) return 88;
  return 76;
}

/** Public cards show a short key prefix, never a name or the full key. */
export function shortKey(pubkey: string): string {
  return pubkey.slice(0, 12);
}

export function brandedCard(detail = "Daily calls, public guesses, and a scored track record."): ShareCardModel {
  return {
    kicker: "Bitcoin Up or Down",
    title: "bitcoinupordown.com",
    detail,
    footer: "Paper, ink, and a 9:00 AM Eastern call.",
    tone: "ink",
  };
}

export function dailyCallCard(
  call: Pick<StoredPrediction, "callDate" | "predicted" | "probabilityUp"> | null,
  date: string,
): ShareCardModel {
  if (!call) {
    return {
      kicker: `Daily call · ${date}`,
      title: "Next call at 9:00 AM Eastern",
      detail: "Play along at bitcoinupordown.com",
      footer: date,
      tone: "ink",
    };
  }
  const up = Math.round(call.probabilityUp * 100);
  const odds = call.predicted === "up" ? up : 100 - up;
  return {
    kicker: `Today's 1-day call · ${call.callDate}`,
    title: call.predicted === "up" ? "UP" : "DOWN",
    detail: `${odds}% chance of ${call.predicted}, says the bot`,
    footer: "bitcoinupordown.com · scored in public, misses included",
    tone: call.predicted,
  };
}

export function dailyCallFromPredictions(
  predictions: StoredPrediction[],
  now: Date,
): { date: string; call: StoredPrediction | null } {
  const date = currentPredictionWindow(now).id;
  const call =
    houseLiveCalls(predictions).find((row) => row.callDate === date && row.horizon === "1d") ?? null;
  return { date, call };
}

function headToHeadTotals(profile: Profile): { windows: number; yourHits: number; botHits: number } {
  return profile.byHorizon.reduce(
    (sum, row) => ({
      windows: sum.windows + row.headToHead.windows,
      yourHits: sum.yourHits + row.headToHead.yourHits,
      botHits: sum.botHits + row.headToHead.botHits,
    }),
    { windows: 0, yourHits: 0, botHits: 0 },
  );
}

/** Share-card copy for a profile. Uses settled scores only; sealed guesses never appear. */
export function profileShareCard(profile: Profile): ShareCardModel {
  const key = shortKey(profile.pubkey);
  if (profile.total.settled === 0) {
    return {
      kicker: `Guesser ${key}`,
      title: "Play today's call",
      detail: "No settled guesses yet. Make a call and come back after it settles.",
      footer: "bitcoinupordown.com",
      tone: "ink",
    };
  }

  const headToHead = headToHeadTotals(profile);
  const title = headToHead.windows
    ? `I'm ${headToHead.yourHits}-${headToHead.windows - headToHead.yourHits}, the bot is ${headToHead.botHits}-${headToHead.windows - headToHead.botHits}`
    : `I'm ${profile.total.hits}-${profile.total.misses}`;

  return {
    kicker: `Guesser ${key}`,
    title,
    detail: `Streak ${profile.streak.current} · best ${profile.streak.best}`,
    footer: headToHead.windows
      ? `Same ${headToHead.windows} settled ${headToHead.windows === 1 ? "call" : "calls"} · bitcoinupordown.com`
      : "bitcoinupordown.com",
    tone: "ink",
  };
}

export function sinceShareCard(result: {
  ok: true;
  date: string;
  changePct: number;
  direction: "up" | "down" | "flat";
} | { ok: false; code?: string }, asOf: string): ShareCardModel {
  if (!result.ok) {
    return brandedCard(
      result.code && result.code !== "feed-failure"
        ? "Is Bitcoin up or down since your date?"
        : "The price feed is unavailable.",
    );
  }
  const sign = result.changePct > 0 ? "+" : "";
  const word = result.direction === "up" ? "UP" : result.direction === "down" ? "DOWN" : "FLAT";
  return {
    kicker: `Bitcoin since ${result.date}`,
    title: word,
    detail: `${sign}${result.changePct.toFixed(2)}%`,
    footer: `bitcoinupordown.com · as of ${asOf}, from the daily UTC close`,
    tone: result.direction,
  };
}

export function cardText(card: ShareCardModel): string {
  return `${card.kicker} ${card.title} ${card.detail} ${card.footer}`;
}

export async function cardOrBranded(load: () => Promise<ShareCardModel>): Promise<ShareCardModel> {
  try {
    return await load();
  } catch {
    return brandedCard("The price feed is unavailable.");
  }
}

export function pageShareMetadata(input: {
  title: string;
  description: string;
  path: string;
  imagePath: string;
  /** Browser-tab and search title, when it should differ from the shared one. */
  pageTitle?: string;
}): Metadata {
  const url = absoluteUrl(input.path);
  const image = absoluteUrl(input.imagePath);
  return {
    metadataBase: new URL(SITE_ORIGIN),
    title: input.pageTitle ?? input.title,
    description: input.description,
    openGraph: {
      title: input.title,
      description: input.description,
      url,
      siteName: "Bitcoin Up or Down",
      type: "website",
      images: [{ url: image, width: OG_WIDTH, height: OG_HEIGHT, alt: input.title }],
    },
    twitter: {
      card: "summary_large_image",
      title: input.title,
      description: input.description,
      images: [image],
    },
  };
}
