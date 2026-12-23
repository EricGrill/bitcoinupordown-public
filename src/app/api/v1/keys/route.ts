import { newApiKey } from "@/lib/api-keys";
import { jsonBody, preflight, v1 } from "@/lib/api-v1";
import { updateApiData } from "@/lib/api-store";
import { ApiError } from "@/lib/bots";
import { LIMITS } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/** Free, instant API key. The key is returned once and only its hash is stored. */
export function POST(request: Request) {
  return v1(request, { bucket: "keyCreation", status: 201 }, async ({ now, dataDir }) => {
    const body = await jsonBody(request);
    const label = body.label == null ? "" : body.label;
    if (typeof label !== "string" || label.length > 80) {
      throw new ApiError(400, "invalid_field", "label must be a string of at most 80 characters");
    }
    const { key, record } = newApiKey(label.trim(), now);
    await updateApiData(dataDir, (data) => {
      data.keys.push(record);
    });
    return {
      key,
      keyId: record.id,
      label: record.label,
      createdAt: record.createdAt,
      tier: "free",
      limits: { requestsPerHour: LIMITS.key },
      note: "Store this key now; it is not shown again. Send it as Authorization: Bearer <key>.",
    };
  });
}

export const OPTIONS = preflight;
