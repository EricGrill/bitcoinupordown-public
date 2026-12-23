import { NextResponse } from "next/server";
import { findKey, keyFromHeaders } from "./api-keys.ts";
import { loadApiData, type ApiKeyRecord } from "./api-store.ts";
import { ApiError } from "./bots.ts";
import { clientIp, LIMITS, rateHeaders, sharedLimiter as limiter } from "./rate-limit.ts";
import { defaultDataDir } from "./store.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, X-API-Key",
  "Access-Control-Expose-Headers": "X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After",
};

export type V1Context = {
  request: Request;
  now: Date;
  dataDir: string;
  key: ApiKeyRecord | null;
};

type Options = {
  /** Writes need a key. */
  requireKey?: boolean;
  /** Key creation has its own, tighter per-IP limit. */
  bucket?: "keyCreation";
  status?: number;
};

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

export function preflight() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

/** Runs one /api/v1 request: key lookup, rate limit, CORS, JSON errors. */
export async function v1(request: Request, options: Options, handler: (ctx: V1Context) => unknown | Promise<unknown>) {
  const now = new Date();
  const dataDir = defaultDataDir();
  const ip = clientIp(request.headers);
  const respond = (body: unknown, status: number, extra: Record<string, string> = {}) =>
    NextResponse.json(body, { status, headers: { ...CORS, "Cache-Control": "no-store", ...extra } });

  let key: ApiKeyRecord | null = null;
  const sent = keyFromHeaders(request.headers);
  if (sent) {
    key = findKey(await loadApiData(dataDir), sent);
    if (!key) {
      const rate = limiter.take(`ip:${ip}`, LIMITS.anonymous, now.getTime());
      return respond(errorBody("invalid_key", "that API key is not recognized"), rate.ok ? 401 : 429, rateHeaders(rate, now.getTime()));
    }
  }

  const rate =
    options.bucket === "keyCreation"
      ? limiter.take(`new-key:${ip}`, LIMITS.keyCreation, now.getTime())
      : key
        ? limiter.take(`key:${key.id}`, LIMITS.key, now.getTime())
        : limiter.take(`ip:${ip}`, LIMITS.anonymous, now.getTime());
  const limits = rateHeaders(rate, now.getTime());
  if (!rate.ok) {
    return respond(errorBody("rate_limited", "rate limit reached; see Retry-After"), 429, limits);
  }
  if (options.requireKey && !key) {
    return respond(
      errorBody("key_required", "send your key as Authorization: Bearer <key>; get one with POST /api/v1/keys"),
      401,
      limits,
    );
  }

  try {
    const body = await handler({ request, now, dataDir, key });
    return respond(body, options.status ?? 200, limits);
  } catch (error) {
    if (error instanceof ApiError) return respond(errorBody(error.code, error.message), error.status, limits);
    console.error("api v1 request failed", error);
    return respond(errorBody("upstream_unavailable", error instanceof Error ? error.message : "request failed"), 502, limits);
  }
}

const MAX_BODY = 4096;

/** The JSON object in the request body. An empty body is an empty object. */
export async function jsonBody(request: Request, maxBytes = MAX_BODY): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.length > maxBytes) throw new ApiError(413, "body_too_large", `the request body must be under ${maxBytes} bytes`);
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new ApiError(400, "invalid_json", "the request body must be a JSON object");
}
