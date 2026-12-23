import { preflight, v1 } from "@/lib/api-v1";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return v1(request, {}, () => ({
    name: "Bitcoin Up or Down API",
    version: "v1",
    docs: "https://bitcoinupordown.com/developers",
    openapi: "https://bitcoinupordown.com/openapi.json",
    endpoints: [
      "GET /api/v1/status",
      "GET /api/v1/prediction",
      "GET /api/v1/predictions",
      "GET /api/v1/performance",
      "GET /api/v1/algorithms",
      "GET /api/v1/leaderboard",
      "POST /api/v1/keys",
      "POST /api/v1/bots",
      "GET /api/v1/bots/{id}",
      "PUT /api/v1/bots/{id}/calls",
    ],
  }));
}

export const OPTIONS = preflight;
