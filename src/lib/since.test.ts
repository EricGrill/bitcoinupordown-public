import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  LAST_HALVING,
  SINCE_DATA_START,
  loadSincePage,
  parseSinceDate,
  quickPickDates,
  resolveSince,
  sinceMetadata,
  type SinceDeps,
} from "./since.ts";

const NOW = new Date("2026-12-22T15:00:00.000Z");

function memoryStore(initial: Record<string, number> = {}) {
  const closes = { ...initial };
  let writes = 0;
  return {
    closes,
    get writes() {
      return writes;
    },
    async get(date: string) {
      return closes[date] ?? null;
    },
    async set(date: string, close: number) {
      closes[date] = close;
      writes += 1;
    },
    async all() {
      return { ...closes };
    },
  };
}

function deps(
  overrides: Partial<SinceDeps> & { closes?: Record<string, number>; cached?: Record<string, number>; nowPrice?: number } = {},
): SinceDeps & {
  fetchCount: { daily: number; live: number };
  store: ReturnType<typeof memoryStore>;
} {
  const store = (overrides.store as ReturnType<typeof memoryStore> | undefined) ?? memoryStore(overrides.cached ?? {});
  const fetchCount = { daily: 0, live: 0 };
  const closes = overrides.closes ?? { "2024-04-20": 64994.44, "2025-12-22": 88000, "2026-12-21": 97000, "2026-12-22": 98000 };
  return {
    now: overrides.now ?? (() => NOW),
    store,
    fetchCount,
    fetchDailyClose:
      overrides.fetchDailyClose ??
      (async (date: string) => {
        fetchCount.daily += 1;
        const close = closes[date];
        if (close == null) throw new Error(`no close for ${date}`);
        return close;
      }),
    fetchLivePrice:
      overrides.fetchLivePrice ??
      (async () => {
        fetchCount.live += 1;
        return overrides.nowPrice ?? 100_000;
      }),
  };
}

describe("parseSinceDate", () => {
  it("accepts a real calendar day and rejects impossible or malformed dates", () => {
    assert.equal(parseSinceDate("2024-04-20"), "2024-04-20");
    assert.equal(parseSinceDate("2024-02-30"), null);
    assert.equal(parseSinceDate("2024-13-01"), null);
    assert.equal(parseSinceDate("04-20-2024"), null);
    assert.equal(parseSinceDate("not-a-date"), null);
    assert.equal(parseSinceDate(""), null);
  });
});

describe("resolveSince", () => {
  it("reports up with the percent move from that day's UTC close to the live price", async () => {
    const result = await resolveSince("2024-04-20", deps({ nowPrice: 97491.66 }));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.date, "2024-04-20");
    assert.equal(result.thenPrice, 64994.44);
    assert.equal(result.nowPrice, 97491.66);
    assert.equal(result.direction, "up");
    assert.ok(Math.abs(result.changePct - 50) < 0.01);
  });

  it("reports down when the live price is below that day's UTC close", async () => {
    const result = await resolveSince("2025-12-22", deps({ nowPrice: 79200 }));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.direction, "down");
    assert.ok(result.changePct < 0);
    assert.equal(result.thenPrice, 88000);
    assert.equal(result.nowPrice, 79200);
  });

  it("allows today and compares today's close with the live price", async () => {
    const result = await resolveSince("2026-12-22", deps({ nowPrice: 99000 }));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.date, "2026-12-22");
    assert.equal(result.thenPrice, 98000);
    assert.equal(result.direction, "up");
  });

  it("rejects a future date with a clear message and no direction", async () => {
    const result = await resolveSince("2026-12-23", deps());
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "future");
    assert.match(result.message, /future/i);
    assert.equal("direction" in result, false);
  });

  it("rejects a date before our daily-close history starts", async () => {
    const result = await resolveSince("2016-04-17", deps());
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "too-early");
    assert.match(result.message, /2016-04-18/);
    assert.equal(SINCE_DATA_START, "2016-04-18");
  });

  it("rejects an invalid date with a clear message", async () => {
    const result = await resolveSince("2024-02-30", deps());
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "invalid");
    assert.match(result.message, /valid date/i);
  });

  it("shows an error and never a guessed direction when the live feed fails", async () => {
    const result = await resolveSince(
      "2024-04-20",
      deps({
        fetchLivePrice: async () => {
          throw new Error("Coinbase ticker 503");
        },
      }),
    );
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "feed-failure");
    assert.match(result.message, /price feed/i);
    assert.equal("direction" in result, false);
  });

  it("shows an error and never a guessed direction when the daily close cannot be loaded", async () => {
    const result = await resolveSince(
      "2024-04-20",
      deps({
        closes: {},
        fetchDailyClose: async () => {
          throw new Error("Coinbase candles 503");
        },
      }),
    );
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "feed-failure");
    assert.equal("direction" in result, false);
  });

  it("does not refetch a past daily close that is already cached", async () => {
    const shared = deps({
      closes: { "2024-04-20": 64994.44 },
      cached: {},
      nowPrice: 100000,
    });
    const first = await resolveSince("2024-04-20", shared);
    const second = await resolveSince("2024-04-20", shared);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(shared.fetchCount.daily, 1);
    assert.equal(await shared.store.get("2024-04-20"), 64994.44);
  });

  it("does not treat today's unfinished close as a cached past close", async () => {
    const shared = deps({ nowPrice: 99000 });
    await resolveSince("2026-12-22", shared);
    await resolveSince("2026-12-22", shared);
    assert.equal(shared.fetchCount.daily, 2);
    assert.equal(await shared.store.get("2026-12-22"), null);
  });
});

describe("quickPickDates", () => {
  it("offers the last halving, one year ago, and the all-time-high daily close date", () => {
    const picks = quickPickDates(NOW, {
      "2024-03-13": 73000,
      "2024-04-20": 64994.44,
      "2025-10-06": 124000,
      "2025-12-22": 88000,
    });
    assert.equal(picks.halving, LAST_HALVING);
    assert.equal(picks.yearAgo, "2025-12-22");
    assert.equal(picks.ath, "2025-10-06");
  });
});

describe("sinceMetadata", () => {
  it("gives each date its own title and description", () => {
    const meta = sinceMetadata("2024-04-20");
    assert.match(meta.title, /2024-04-20/);
    assert.match(meta.description, /2024-04-20/);
    assert.match(meta.description, /UTC close/i);
  });
});

describe("loadSincePage", () => {
  it("persists a fetched past close so a later process does not call Coinbase again", async () => {
    const dir = await mkdtemp(join(tmpdir(), "since-closes-"));
    let closeFetches = 0;
    const fetchDailyClose = async (date: string) => {
      closeFetches += 1;
      if (date === "2024-04-20") return 64994.44;
      throw new Error(`unexpected ${date}`);
    };
    const first = await loadSincePage("2024-04-20", {
      dataDir: dir,
      now: () => NOW,
      fetchDailyClose,
      fetchLivePrice: async () => 100000,
      fetchCloseHistory: async () => {
        closeFetches += 1;
        return [
          { date: "2024-04-20", close: 64994.44 },
          { date: "2026-12-21", close: 97000 },
        ];
      },
    });
    const fetchesAfterFirst = closeFetches;
    const second = await loadSincePage("2024-04-20", {
      dataDir: dir,
      now: () => NOW,
      fetchDailyClose,
      fetchLivePrice: async () => 101000,
      fetchCloseHistory: async () => {
        throw new Error("history should be cached");
      },
    });
    assert.equal(first.result?.ok, true);
    assert.equal(second.result?.ok, true);
    assert.ok(fetchesAfterFirst >= 1);
    assert.equal(closeFetches, fetchesAfterFirst);
    const saved = JSON.parse(await readFile(join(dir, "daily-closes.json"), "utf8")) as Record<string, number>;
    assert.equal(saved["2024-04-20"], 64994.44);
  });
});
