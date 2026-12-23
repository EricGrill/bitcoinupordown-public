import { jsonBody, preflight, v1 } from "@/lib/api-v1";
import { updateApiData } from "@/lib/api-store";
import { submitCall } from "@/lib/bots";

export const dynamic = "force-dynamic";

/** Enter (or change) the bot's call for the open window, before its 9:00 AM Eastern lock. */
function enter(request: Request, context: { params: Promise<{ id: string }> }) {
  return v1(request, { requireKey: true }, async ({ now, dataDir, key }) => {
    const { id } = await context.params;
    const body = await jsonBody(request);
    return updateApiData(dataDir, (data) => submitCall(data, key!.id, id, body, now));
  });
}

export const PUT = enter;
export const POST = enter;
export const OPTIONS = preflight;
