import assert from "node:assert/strict";
import { test } from "node:test";
import { analyticsLocation, measurementId } from "./analytics.ts";
import { requiresAnalyticsConsent } from "./analytics-consent.ts";
import { visitorCountry } from "./visitor-country.ts";

test("missing or malformed measurement IDs disable analytics", () => {
  for (const value of [undefined, "", " ", "UA-123", "G-", "G-ABC&extra"]) {
    assert.equal(measurementId(value), undefined);
  }
  assert.equal(measurementId(" G-8BL1JMP7G3 "), "G-8BL1JMP7G3");
});

test("analytics only receives public section names on the canonical domain", () => {
  for (const [path, section] of [
    ["/?q=private", "/"], ["/developers#private", "/developers"],
    ["/profile/private", "/profile"], ["/since/private", "/since"],
    ["/blog/private", "/blog"], ["/private", "/other"], ["/why", "/why"],
  ]) {
    assert.equal(analyticsLocation(path), "https://bitcoinupordown.com" + section);
  }
});

test("EU, UK and unknown locations need explicit opt-in", () => {
  for (const country of [null, "", "XX", "ZZ", "GB", "UK", "de", "FR", "IE", "SE"]) {
    assert.equal(requiresAnalyticsConsent(country), true);
  }
  assert.equal(requiresAnalyticsConsent("US"), false);
});

test("country lookup uses only the proxy's last address and fails closed", () => {
  const lookup = (value: string) => visitorCountry(new Headers({ "x-forwarded-for": value }));
  assert.equal(lookup("8.8.8.8"), "US");
  assert.equal(lookup("8.8.8.8, 81.2.69.142"), "GB");
  assert.equal(lookup("193.99.144.80"), "DE");
  assert.equal(lookup("8.8.8.8, invalid"), null);
  assert.equal(visitorCountry(new Headers()), null);
});
