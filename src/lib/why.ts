import { absoluteUrl } from "./share-card.ts";

export const WHY_TITLE = "Why Bitcoin Up or Down exists: put your call on record";
export const WHY_DESCRIPTION =
  "Everyone has a Bitcoin prediction. Almost nobody can prove what they said. This site lets you seal a call before it happens and point to it later.";

export function whyJsonLd(): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "AboutPage",
    name: WHY_TITLE,
    url: absoluteUrl("/why"),
    description: WHY_DESCRIPTION,
    isPartOf: { "@type": "WebSite", name: "Bitcoin Up or Down", url: absoluteUrl("/") },
  };
}
