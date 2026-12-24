import { requiresAnalyticsConsent } from "@/lib/analytics-consent";
import { visitorCountry } from "@/lib/visitor-country";

export function GET(request: Request) {
  return Response.json({ required: requiresAnalyticsConsent(visitorCountry(request.headers)) }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
