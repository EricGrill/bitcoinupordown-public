import { preflight, v1 } from "@/lib/api-v1";
import { loadApiData } from "@/lib/api-store";
import { HOUSE_ALGORITHMS, publicBot } from "@/lib/bots";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return v1(request, {}, async ({ dataDir }) => {
    const data = await loadApiData(dataDir);
    return {
      algorithms: [
        ...HOUSE_ALGORITHMS,
        ...data.bots.map((bot) => ({ ...publicBot(bot), kind: "bot" as const })),
      ],
    };
  });
}

export const OPTIONS = preflight;
