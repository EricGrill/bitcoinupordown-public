import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Event as NostrEvent } from "nostr-tools/pure";
import type { Call, Direction } from "./direction.ts";
import { containsPersonalAccountFields, type Confidence } from "./guess-protocol.ts";
import { isHorizonId, type HorizonId } from "./horizons.ts";

export type StoredGuess = {
  windowId: string;
  /** Missing on guesses stored before horizons; those are 1-day guesses. */
  horizon?: HorizonId;
  /** 1 for the original 1-day seal, 2 once the seal covers horizon and confidence. */
  sealVersion?: 1 | 2;
  pubkey: string;
  commitment: string;
  commitEvent: NostrEvent;
  committedAt: string;
  guess?: Call;
  confidence?: Confidence;
  secret?: string;
  revealEvent?: NostrEvent;
  revealedAt?: string;
  /** Drand round that can open `timelockCiphertext`. The plain reveal is never stored here. */
  timelockRound?: number;
  timelockCiphertext?: string;
  hit?: boolean;
  /** The settled direction, kept so confidence can be scored later. */
  actual?: Direction;
  unrevealed?: boolean;
  scoredAt?: string;
};

export type GuessStoreData = {
  guesses: StoredGuess[];
};

const EMPTY: GuessStoreData = { guesses: [] };

export function guessStorePath(dataDir: string): string {
  return join(dataDir, "guesses.json");
}

export async function loadGuessStore(dataDir: string): Promise<GuessStoreData> {
  try {
    const raw = await readFile(guessStorePath(dataDir), "utf8");
    const parsed = JSON.parse(raw) as GuessStoreData;
    const guesses = Array.isArray(parsed.guesses) ? parsed.guesses : [];
    if (containsPersonalAccountFields({ guesses })) {
      throw new Error("guess store contains personal account fields");
    }
    return { guesses };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { guesses: [] };
    throw error;
  }
}

export async function saveGuessStore(dataDir: string, data: GuessStoreData): Promise<void> {
  if (containsPersonalAccountFields(data)) {
    throw new Error("refusing to store emails, names, or passwords");
  }
  await mkdir(dataDir, { recursive: true });
  const temp = `${guessStorePath(dataDir)}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  await rename(temp, guessStorePath(dataDir));
}

const writers = globalThis as typeof globalThis & { __btcudGuessQueue?: Promise<unknown> };

/** Change the guesses one writer at a time, so two people guessing at once never overwrite each other. */
export function updateGuessStore<T>(dataDir: string, change: (store: GuessStoreData) => T | Promise<T>): Promise<T> {
  const run = (writers.__btcudGuessQueue ?? Promise.resolve()).then(async () => {
    const store = await loadGuessStore(dataDir);
    const result = await change(store);
    await saveGuessStore(dataDir, store);
    return result;
  });
  writers.__btcudGuessQueue = run.catch(() => undefined);
  return run;
}

export function guessHorizon(guess: StoredGuess): HorizonId {
  return guess.horizon && isHorizonId(guess.horizon) ? guess.horizon : "1d";
}

/** One guess per key, per horizon, per window day. */
export function findGuess(
  store: GuessStoreData,
  windowId: string,
  pubkey: string,
  horizon: HorizonId = "1d",
): StoredGuess | undefined {
  const key = pubkey.toLowerCase();
  return store.guesses.find(
    (guess) => guess.windowId === windowId && guess.pubkey === key && guessHorizon(guess) === horizon,
  );
}

export function emptyGuessStore(): GuessStoreData {
  return { ...EMPTY, guesses: [] };
}
