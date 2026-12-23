import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type PushReminders = {
  beforeLock: boolean;
  result: boolean;
};

export type StoredPushSubscription = {
  endpoint: string;
  expirationTime?: number | null;
  keys: { p256dh: string; auth: string };
  pubkey: string;
  reminders: PushReminders;
  createdAt: string;
};

export type SentPush = {
  endpoint: string;
  kind: "reminder" | "result";
  windowId: string;
  sentAt: string;
};

export type PushStoreData = {
  subscriptions: StoredPushSubscription[];
  sent: SentPush[];
};

const EMPTY: PushStoreData = { subscriptions: [], sent: [] };

export function pushStorePath(dataDir: string): string {
  return join(dataDir, "push.json");
}

export async function loadPushStore(dataDir: string): Promise<PushStoreData> {
  try {
    const raw = await readFile(pushStorePath(dataDir), "utf8");
    const parsed = JSON.parse(raw) as PushStoreData;
    return {
      subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
      sent: Array.isArray(parsed.sent) ? parsed.sent : [],
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { subscriptions: [], sent: [] };
    throw error;
  }
}

export async function savePushStore(dataDir: string, data: PushStoreData): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const temp = `${pushStorePath(dataDir)}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  await rename(temp, pushStorePath(dataDir));
}

const writers = globalThis as typeof globalThis & { __btcudPushQueue?: Promise<unknown> };

export function updatePushStore<T>(dataDir: string, change: (store: PushStoreData) => T | Promise<T>): Promise<T> {
  const run = (writers.__btcudPushQueue ?? Promise.resolve()).then(async () => {
    const store = await loadPushStore(dataDir);
    const result = await change(store);
    await savePushStore(dataDir, store);
    return result;
  });
  writers.__btcudPushQueue = run.catch(() => undefined);
  return run;
}

export function emptyPushStore(): PushStoreData {
  return { subscriptions: [...EMPTY.subscriptions], sent: [...EMPTY.sent] };
}

export function sentKey(endpoint: string, kind: SentPush["kind"], windowId: string): string {
  return `${endpoint}|${kind}|${windowId}`;
}
