import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { saveGuessStore } from "./guess-store.ts";
import {
  dispatchPushNotifications,
  isPushEndpoint,
  loadPushStore,
  pushConfigured,
  savePushSubscription,
  unsubscribePush,
  untilReminderWindow,
} from "./push.ts";

const pubkey = "b".repeat(64);
const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/sub-1",
  keys: { p256dh: "p256", auth: "auth" },
};

describe("web push reminders", () => {
  let dir: string;
  const previous = {
    publicKey: process.env.VAPID_PUBLIC_KEY,
    privateKey: process.env.VAPID_PRIVATE_KEY,
    subject: process.env.VAPID_SUBJECT,
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "btc-push-"));
    process.env.VAPID_PUBLIC_KEY = "test-public";
    process.env.VAPID_PRIVATE_KEY = "test-private";
    process.env.VAPID_SUBJECT = "mailto:test@example.com";
  });

  afterEach(async () => {
    restoreEnv("VAPID_PUBLIC_KEY", previous.publicKey);
    restoreEnv("VAPID_PRIVATE_KEY", previous.privateKey);
    restoreEnv("VAPID_SUBJECT", previous.subject);
    await rm(dir, { recursive: true, force: true });
  });

  it("hides push when signing keys are missing", () => {
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    assert.equal(pushConfigured(), false);
  });

  it("wakes the scheduler for the reminder hour instead of sleeping until 9:00 AM", () => {
    // 9:00 AM Eastern is 14:00 UTC here, so reminders open at 13:00 UTC.
    assert.equal(untilReminderWindow(new Date("2026-12-22T12:00:00.000Z")), 3_601_000);
    assert.equal(untilReminderWindow(new Date("2026-12-22T13:30:00.000Z")), Infinity);
    delete process.env.VAPID_PRIVATE_KEY;
    assert.equal(untilReminderWindow(new Date("2026-12-22T12:00:00.000Z")), Infinity);
  });

  it("accepts only real browser push services as endpoints", async () => {
    assert.ok(isPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc"));
    assert.ok(isPushEndpoint("https://web.push.apple.com/abc"));
    for (const endpoint of [
      "http://fcm.googleapis.com/x",
      "https://192.168.1.1/x",
      "https://localhost/x",
      "https://fcm.googleapis.com.evil.example/x",
      "https://evilpush.apple.com.example/x",
      "https://fcm.googleapis.com:8443/x",
      "not a url",
    ]) {
      assert.equal(isPushEndpoint(endpoint), false, endpoint);
    }
    await assert.rejects(
      () => savePushSubscription(dir, { subscription: { ...subscription, endpoint: "https://10.0.0.1/x" }, pubkey }),
      /browser push service/,
    );
  });

  it("stores only the subscription, public key and chosen reminders", async () => {
    await savePushSubscription(dir, {
      subscription,
      pubkey,
      reminders: { beforeLock: true, result: true },
    });
    const raw = await readFile(join(dir, "push.json"), "utf8");
    assert.equal(raw.toLowerCase().includes("email"), false);
    assert.equal(raw.toLowerCase().includes("phone"), false);
    const store = await loadPushStore(dir);
    assert.equal(store.subscriptions.length, 1);
    assert.equal(store.subscriptions[0].pubkey, pubkey);
    assert.deepEqual(store.subscriptions[0].reminders, { beforeLock: true, result: true });
  });

  it("sends one reminder and one result, with no duplicates after a restart", async () => {
    await saveGuessStore(dir, {
      guesses: [
        {
          windowId: "2026-12-22",
          horizon: "1d",
          pubkey,
          commitment: "c".repeat(64),
          commitEvent: { id: "e" } as never,
          committedAt: "2026-12-22T12:00:00.000Z",
        },
        {
          windowId: "2026-12-21",
          horizon: "1d",
          pubkey,
          commitment: "d".repeat(64),
          commitEvent: { id: "f" } as never,
          committedAt: "2026-12-21T12:00:00.000Z",
          guess: "up",
          revealedAt: "2026-12-22T14:00:01.000Z",
          scoredAt: "2026-12-22T14:00:02.000Z",
          hit: true,
        },
      ],
    });
    await savePushSubscription(dir, {
      subscription,
      pubkey,
      reminders: { beforeLock: true, result: true },
    });

    const sent: Array<{ kind: string; windowId: string }> = [];
    const send = async (_sub: unknown, payload: { kind: string; windowId: string }) => {
      sent.push({ kind: payload.kind, windowId: payload.windowId });
    };

    await dispatchPushNotifications({
      dataDir: dir,
      now: new Date("2026-12-22T13:30:00.000Z"),
      send,
      house1d: [{ callDate: "2026-12-21", hit: false, settledAt: "2026-12-22T14:00:00.000Z" }],
    });
    await dispatchPushNotifications({
      dataDir: dir,
      now: new Date("2026-12-22T15:00:00.000Z"),
      send,
      house1d: [{ callDate: "2026-12-21", hit: false, settledAt: "2026-12-22T14:00:00.000Z" }],
    });
    // Restart: same DATA_DIR, empty in-memory state.
    await dispatchPushNotifications({
      dataDir: dir,
      now: new Date("2026-12-22T13:30:00.000Z"),
      send,
      house1d: [{ callDate: "2026-12-21", hit: false, settledAt: "2026-12-22T14:00:00.000Z" }],
    });
    await dispatchPushNotifications({
      dataDir: dir,
      now: new Date("2026-12-22T15:00:00.000Z"),
      send,
      house1d: [{ callDate: "2026-12-21", hit: false, settledAt: "2026-12-22T14:00:00.000Z" }],
    });

    assert.deepEqual(
      sent.map((row) => `${row.kind}:${row.windowId}`).sort(),
      ["reminder:2026-12-22", "result:2026-12-21"],
    );
  });

  it("deletes expired subscriptions and unsubscribes in one tap", async () => {
    await savePushSubscription(dir, {
      subscription: { ...subscription, expirationTime: Date.parse("2026-12-22T12:00:00.000Z") },
      pubkey,
      reminders: { beforeLock: true, result: true },
    });
    await dispatchPushNotifications({
      dataDir: dir,
      now: new Date("2026-12-22T13:30:00.000Z"),
      send: async () => undefined,
      house1d: [],
    });
    assert.equal((await loadPushStore(dir)).subscriptions.length, 0);

    await savePushSubscription(dir, {
      subscription,
      pubkey,
      reminders: { beforeLock: true, result: true },
    });
    await unsubscribePush(dir, subscription.endpoint);
    assert.equal((await loadPushStore(dir)).subscriptions.length, 0);
  });

  it("never throws when a send fails", async () => {
    await savePushSubscription(dir, {
      subscription,
      pubkey,
      reminders: { beforeLock: true, result: true },
    });
    await dispatchPushNotifications({
      dataDir: dir,
      now: new Date("2026-12-22T13:30:00.000Z"),
      send: async () => {
        throw new Error("push service down");
      },
      house1d: [],
    });
  });
});

function restoreEnv(name: string, value: string | undefined) {
  if (value == null) delete process.env[name];
  else process.env[name] = value;
}
