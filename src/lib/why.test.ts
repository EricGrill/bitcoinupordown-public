import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MAIN_PAGES } from "./blog.ts";
import { WHY_DESCRIPTION, WHY_TITLE, whyJsonLd } from "./why.ts";

describe("why page", () => {
  it("is in the sitemap pages", () => {
    assert.ok((MAIN_PAGES as readonly string[]).includes("/why"));
  });

  it("keeps the title and description short enough for search results", () => {
    assert.ok(WHY_TITLE.length <= 60, `title is ${WHY_TITLE.length} characters`);
    assert.ok(WHY_DESCRIPTION.length <= 155, `description is ${WHY_DESCRIPTION.length} characters`);
  });

  it("describes an AboutPage that is part of the site", () => {
    const data = whyJsonLd();
    assert.equal(data["@type"], "AboutPage");
    assert.equal(data.url, "https://bitcoinupordown.com/why");
    assert.equal(data.description, WHY_DESCRIPTION);
    assert.deepEqual(data.isPartOf, {
      "@type": "WebSite",
      name: "Bitcoin Up or Down",
      url: "https://bitcoinupordown.com/",
    });
  });
});
