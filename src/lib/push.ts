import { msUntilNextLock } from "./clock.ts";
import { commitRound } from "./guess-window.ts";
import { guessHorizon, loadGuessStore, type StoredGuess } from "./guess-store.ts";
import { houseLiveCalls } from "./house.ts";
import { personalResultLine } from "./ritual.ts";
import { streaks } from "./guess-score.ts";
import {
  sentKey,
  updatePushStore,
  type PushReminders,
  type StoredPushSubscription,
} from "./push-store.ts";
import { loadStore } from "./store.ts";

export { loadPushStore } from "./push-store.ts";

export const REMINDER_LEAD_MS = 60 * 60 * 1000;

/** How long until reminders may go out. The scheduler otherwise sleeps straight through to 9:00 AM. */
export function untilReminderWindow(now: Date): number {
  if (!pushConfigured()) return Infinity;
  const wait = msUntilNextLock(now) - REMINDER_LEAD_MS;
  return wait > 0 ? wait + 1_000 : Infinity;
}

const MAX_SUBSCRIPTIONS = 5_000;
const PUSH_TIMEOUT_MS = 10_000;
const PUSH_HOSTS = ["fcm.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"];

/** The server posts to this address, so accept only the browsers' own push services. */
export function isPushEndpoint(endpoint: string): boolean {
  if (endpoint.length > 1_024) return false;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return false;
    return PUSH_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
}

export type PushPayload = {
  kind: "reminder" | "result";
  windowId: string;
  title: string;
  body: string;
};

export type PushSender = (
  subscription: Pick<StoredPushSubscription, "endpoint" | "keys" | "expirationTime">,
  payload: PushPayload,
) => Promise<void>;

export type House1d = { callDate: string; hit?: boolean; settledAt?: string };

export function pushConfigured(): boolean {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT);
}

export function vapidPublicKey(): string | null {
  return pushConfigured() ? process.env.VAPID_PUBLIC_KEY ?? null : null;
}

function cleanPubkey(pubkey: string): string {
  const key = pubkey.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("pubkey must be 32-byte hex");
  return key;
}

function cleanReminders(reminders: Partial<PushReminders> | undefined): PushReminders {
  return {
    beforeLock: reminders?.beforeLock !== false,
    result: reminders?.result !== false,
  };
}

export async function savePushSubscription(
  dataDir: string,
  input: {
    subscription: {
      endpoint: string;
      expirationTime?: number | null;
      keys: { p256dh: string; auth: string };
    };
    pubkey: string;
    reminders?: Partial<PushReminders>;
  },
): Promise<StoredPushSubscription> {
  if (!input.subscription?.endpoint || !input.subscription.keys?.p256dh || !input.subscription.keys?.auth) {
    throw new Error("a push subscription with endpoint and keys is required");
  }
  if (!isPushEndpoint(input.subscription.endpoint)) throw new Error("this is not a known browser push service");
  if (input.subscription.keys.p256dh.length > 200 || input.subscription.keys.auth.length > 100) {
    throw new Error("the push subscription keys are not valid");
  }
  const stored: StoredPushSubscription = {
    endpoint: input.subscription.endpoint,
    expirationTime: input.subscription.expirationTime ?? null,
    keys: { p256dh: input.subscription.keys.p256dh, auth: input.subscription.keys.auth },
    pubkey: cleanPubkey(input.pubkey),
    reminders: cleanReminders(input.reminders),
    createdAt: new Date().toISOString(),
  };
  return updatePushStore(dataDir, (store) => {
    store.subscriptions = store.subscriptions.filter((row) => row.endpoint !== stored.endpoint);
    if (store.subscriptions.length >= MAX_SUBSCRIPTIONS) throw new Error("reminders are full right now");
    store.subscriptions.push(stored);
    return stored;
  });
}

export async function unsubscribePush(dataDir: string, endpoint: string): Promise<void> {
  await updatePushStore(dataDir, (store) => {
    store.subscriptions = store.subscriptions.filter((row) => row.endpoint !== endpoint);
    store.sent = store.sent.filter((row) => row.endpoint !== endpoint);
  });
}

function expired(subscription: StoredPushSubscription, now: Date): boolean {
  return subscription.expirationTime != null && subscription.expirationTime <= now.getTime();
}

function gone(error: unknown): boolean {
  const status = (error as { statusCode?: number; status?: number }).statusCode ?? (error as { status?: number }).status;
  return status === 404 || status === 410;
}

async function defaultSend(
  subscription: Pick<StoredPushSubscription, "endpoint" | "keys" | "expirationTime">,
  payload: PushPayload,
): Promise<void> {
  const webpush = await import("web-push");
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT as string,
    process.env.VAPID_PUBLIC_KEY as string,
    process.env.VAPID_PRIVATE_KEY as string,
  );
  await webpush.sendNotification(
    {
      endpoint: subscription.endpoint,
      expirationTime: subscription.expirationTime ?? undefined,
      keys: subscription.keys,
    },
    JSON.stringify(payload),
    { timeout: PUSH_TIMEOUT_MS },
  );
}

function alreadySent(sent: Set<string>, endpoint: string, kind: PushPayload["kind"], windowId: string): boolean {
  return sent.has(sentKey(endpoint, kind, windowId));
}

function latestScored1d(guesses: StoredGuess[], pubkey: string): StoredGuess | undefined {
  return guesses
    .filter((guess) => guess.pubkey === pubkey && guessHorizon(guess) === "1d" && guess.scoredAt)
    .sort((a, b) => b.windowId.localeCompare(a.windowId))[0];
}

export async function dispatchPushNotifications(input: {
  dataDir: string;
  now: Date;
  send?: PushSender;
  house1d?: House1d[];
}): Promise<void> {
  if (!pushConfigured()) return;
  const send = input.send ?? defaultSend;
  const now = input.now;
  const guesses = (await loadGuessStore(input.dataDir)).guesses;
  const house1d =
    input.house1d ??
    houseLiveCalls((await loadStore(input.dataDir)).predictions)
      .filter((row) => row.horizon === "1d")
      .map((row) => ({ callDate: row.callDate, hit: row.hit, settledAt: row.settledAt }));

  const untilLock = msUntilNextLock(now);
  const reminderDue = untilLock > 0 && untilLock <= REMINDER_LEAD_MS;
  const reminderWindow = commitRound(now).windowId;

  await updatePushStore(input.dataDir, async (store) => {
    store.subscriptions = store.subscriptions.filter((row) => !expired(row, now));
    const sent = new Set(store.sent.map((row) => sentKey(row.endpoint, row.kind, row.windowId)));
    const keep: StoredPushSubscription[] = [];

    for (const subscription of store.subscriptions) {
      let drop = false;
      const payloads: PushPayload[] = [];

      if (reminderDue && subscription.reminders.beforeLock && !alreadySent(sent, subscription.endpoint, "reminder", reminderWindow)) {
        payloads.push({
          kind: "reminder",
          windowId: reminderWindow,
          title: "Guess locks at 9:00 AM Eastern",
          body: "The daily Bitcoin guess locks soon. Open bitcoinupordown.com to seal yours.",
        });
      }

      const scored = latestScored1d(guesses, subscription.pubkey);
      if (
        scored?.scoredAt &&
        Date.parse(scored.scoredAt) <= now.getTime() &&
        subscription.reminders.result &&
        !alreadySent(sent, subscription.endpoint, "result", scored.windowId)
      ) {
        const house = house1d.find((row) => row.callDate === scored.windowId);
        const streak = streaks(guesses.filter((guess) => guess.pubkey === subscription.pubkey && guess.scoredAt)).current;
        payloads.push({
          kind: "result",
          windowId: scored.windowId,
          title: "Your 9:00 AM result",
          body: personalResultLine(Boolean(scored.hit), house?.hit ?? null, streak),
        });
      }

      for (const payload of payloads) {
        try {
          await send(subscription, payload);
          store.sent.push({
            endpoint: subscription.endpoint,
            kind: payload.kind,
            windowId: payload.windowId,
            sentAt: now.toISOString(),
          });
          sent.add(sentKey(subscription.endpoint, payload.kind, payload.windowId));
        } catch (error) {
          if (gone(error)) {
            drop = true;
            break;
          }
          console.error("web push send failed", error);
        }
      }

      if (!drop) keep.push(subscription);
    }

    store.subscriptions = keep;
    const live = new Set(keep.map((row) => row.endpoint));
    store.sent = store.sent.filter((row) => live.has(row.endpoint));
  });
}

export async function dispatchPushSafely(input: {
  dataDir: string;
  now: Date;
  send?: PushSender;
  house1d?: House1d[];
}): Promise<void> {
  try {
    await dispatchPushNotifications(input);
  } catch (error) {
    console.error("web push dispatch failed", error);
  }
}
