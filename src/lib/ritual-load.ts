import { guessProfile } from "./guess-service.ts";
import { loadGuessStore } from "./guess-store.ts";
import { houseLiveCalls } from "./house.ts";
import { ritualView, type RitualView } from "./ritual.ts";
import { loadStore } from "./store.ts";

export async function loadRitualView(
  dataDir: string,
  now: Date,
  pubkey: string | null,
  priceAvailable: boolean,
): Promise<RitualView> {
  const guesses = (await loadGuessStore(dataDir)).guesses;
  const predictions = (await loadStore(dataDir)).predictions;
  const house1d = houseLiveCalls(predictions)
    .filter((row) => row.horizon === "1d")
    .map((row) => ({ callDate: row.callDate, hit: row.hit, settledAt: row.settledAt }));
  let streak = 0;
  if (pubkey) {
    try {
      streak = (await guessProfile(dataDir, pubkey, now, predictions)).streak.current;
    } catch {
      streak = 0;
    }
  }
  return ritualView({
    now,
    pubkey,
    guesses,
    house1d,
    priceAvailable,
    streak,
  });
}
