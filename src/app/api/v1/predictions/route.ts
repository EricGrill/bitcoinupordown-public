import { preflight, v1 } from "@/lib/api-v1";
import { ApiError } from "@/lib/bots";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { houseLiveCalls } from "@/lib/house";

export const dynamic = "force-dynamic";

const MAX_LIMIT = 1000;

export function GET(request: Request) {
  return v1(request, {}, async ({ now }) => {
    const params = new URL(request.url).searchParams;
    const limit = params.has("limit") ? Number(params.get("limit")) : 30;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new ApiError(400, "invalid_limit", `limit must be an integer from 1 to ${MAX_LIMIT}`);
    }
    const before = params.get("before");
    if (before != null && !/^\d{4}-\d{2}-\d{2}$/.test(before)) {
      throw new ApiError(400, "invalid_before", "before must be a day id like 2026-12-22");
    }
    const store = await ensureDailyJob(now);
    const live = houseLiveCalls(store.predictions).filter((row) => before == null || row.callDate < before);
    // Page by day, so a day's four calls are never split across pages.
    const days = [...new Set(live.map((row) => row.callDate))].sort().reverse();
    const page = days.slice(0, limit);
    return {
      predictions: page.flatMap((day) => live.filter((row) => row.callDate === day)),
      next: days.length > limit ? page[page.length - 1] : null,
    };
  });
}

export const OPTIONS = preflight;
