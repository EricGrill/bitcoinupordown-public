import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { ApiData, ApiKeyRecord } from "./api-store.ts";

export const KEY_PREFIX = "bud_";

export function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export function newApiKey(label: string, now: Date): { key: string; record: ApiKeyRecord } {
  const key = `${KEY_PREFIX}${randomBytes(24).toString("hex")}`;
  return {
    key,
    record: { id: randomUUID(), hash: hashKey(key), label, createdAt: now.toISOString() },
  };
}

/** The key sent as `Authorization: Bearer <key>` or `X-API-Key: <key>`, if any. */
export function keyFromHeaders(headers: Headers): string | null {
  const auth = headers.get("authorization");
  if (auth) {
    const match = /^Bearer\s+(\S+)\s*$/i.exec(auth);
    if (match) return match[1];
  }
  const header = headers.get("x-api-key")?.trim();
  return header || null;
}

export function findKey(data: ApiData, key: string): ApiKeyRecord | null {
  const hash = hashKey(key);
  return data.keys.find((record) => record.hash === hash) ?? null;
}
