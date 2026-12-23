import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clientIp, RateLimiter, rateHeaders } from "./rate-limit.ts";

describe("RateLimiter", () => {
  it("allows the limit, then refuses until the window resets", () => {
    const limiter = new RateLimiter(1000);
    assert.equal(limiter.take("a", 2, 0).remaining, 1);
    assert.equal(limiter.take("a", 2, 10).remaining, 0);
    const refused = limiter.take("a", 2, 20);
    assert.equal(refused.ok, false);
    assert.equal(rateHeaders(refused, 20)["Retry-After"], "1");
    assert.equal(limiter.take("b", 2, 20).ok, true, "other callers have their own budget");
    assert.equal(limiter.take("a", 2, 1000).ok, true, "a new window starts fresh");
  });
});

describe("clientIp", () => {
  it("prefers X-Real-IP, then the first X-Forwarded-For hop", () => {
    assert.equal(clientIp(new Headers({ "x-real-ip": "1.1.1.1", "x-forwarded-for": "2.2.2.2" })), "1.1.1.1");
    assert.equal(clientIp(new Headers({ "x-forwarded-for": "2.2.2.2, 10.0.0.1" })), "2.2.2.2");
    assert.equal(clientIp(new Headers()), "unknown");
  });
});
