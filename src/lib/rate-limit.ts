export const HOUR_MS = 60 * 60 * 1000;

/** Free-tier limits, per fixed one-hour window. */
export const LIMITS = {
  /** Requests without a key, per IP address. */
  anonymous: 60,
  /** Requests with a key, per key. */
  key: 1000,
  /** New keys, per IP address. */
  keyCreation: 5,
  /** Sealed guesses and reveals, per IP address. */
  guess: 30,
} as const;

export type RateResult = {
  ok: boolean;
  limit: number;
  remaining: number;
  /** When the current window resets (ms since epoch). */
  resetAt: number;
};

type Bucket = { count: number; resetAt: number };

/** In-memory fixed-window counter. The app is a single process, so this is the whole picture. */
export class RateLimiter {
  private buckets = new Map<string, Bucket>();
  private lastSweep = 0;
  private windowMs: number;

  constructor(windowMs = HOUR_MS) {
    this.windowMs = windowMs;
  }

  take(id: string, limit: number, now = Date.now()): RateResult {
    this.sweep(now);
    let bucket = this.buckets.get(id);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + this.windowMs };
      this.buckets.set(id, bucket);
    }
    if (bucket.count >= limit) {
      return { ok: false, limit, remaining: 0, resetAt: bucket.resetAt };
    }
    bucket.count += 1;
    return { ok: true, limit, remaining: limit - bucket.count, resetAt: bucket.resetAt };
  }

  private sweep(now: number) {
    if (now - this.lastSweep < this.windowMs) return;
    this.lastSweep = now;
    for (const [id, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(id);
    }
  }
}

const shared = globalThis as typeof globalThis & { __btcudLimiter?: RateLimiter };

/** One limiter for every route, whichever bundle it runs in. */
export const sharedLimiter = (shared.__btcudLimiter ??= new RateLimiter());

export function rateHeaders(result: RateResult, now = Date.now()): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(result.limit),
    "X-RateLimit-Remaining": String(result.remaining),
    "X-RateLimit-Reset": String(Math.ceil(result.resetAt / 1000)),
  };
  if (!result.ok) headers["Retry-After"] = String(Math.max(1, Math.ceil((result.resetAt - now) / 1000)));
  return headers;
}

/** The caller's IP. Traefik sets X-Real-IP and replaces X-Forwarded-For from untrusted clients. */
export function clientIp(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "unknown";
}
