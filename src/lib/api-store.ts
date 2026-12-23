import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Call } from "./direction.ts";

/** A developer API key. Only the SHA-256 hash is stored; the key itself is shown once. */
export type ApiKeyRecord = {
  id: string;
  hash: string;
  label: string;
  createdAt: string;
};

/** An outside bot. It enters a call for each 9:00 AM window and is scored like the house algorithm. */
export type BotRecord = {
  id: string;
  name: string;
  description?: string;
  homepage?: string;
  ownerKeyId: string;
  createdAt: string;
};

export type BotCall = {
  botId: string;
  /** The prediction window id (the 9:00 AM Eastern day it starts on), e.g. "2026-12-23". */
  windowId: string;
  call: Call;
  submittedAt: string;
};

export type ApiData = {
  keys: ApiKeyRecord[];
  bots: BotRecord[];
  calls: BotCall[];
};

export function apiStorePath(dataDir: string): string {
  return join(dataDir, "api.json");
}

export async function loadApiData(dataDir: string): Promise<ApiData> {
  try {
    const parsed = JSON.parse(await readFile(apiStorePath(dataDir), "utf8")) as Partial<ApiData>;
    return {
      keys: Array.isArray(parsed.keys) ? parsed.keys : [],
      bots: Array.isArray(parsed.bots) ? parsed.bots : [],
      calls: Array.isArray(parsed.calls) ? parsed.calls : [],
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { keys: [], bots: [], calls: [] };
    throw error;
  }
}

async function saveApiData(dataDir: string, data: ApiData): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const temp = `${apiStorePath(dataDir)}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  await rename(temp, apiStorePath(dataDir));
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Read, change and save the API data one writer at a time, so two requests never
 * overwrite each other. The app runs as a single process, so an in-process queue is enough.
 */
export function updateApiData<T>(dataDir: string, change: (data: ApiData) => T | Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const data = await loadApiData(dataDir);
    const result = await change(data);
    await saveApiData(dataDir, data);
    return result;
  });
  queue = run.catch(() => undefined);
  return run;
}
