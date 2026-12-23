import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  collectBlogPosts,
  getBlogPosts,
  parseBlogPost,
  publishedBlogPosts,
  renderBlogFeed,
  renderBlogSitemap,
} from "./blog.ts";

const published = (extra = "", body = "## The saved scores\n\nAlways-up won on hit rate.") =>
  `---
title: Why momentum loses to always saying up
description: Saved 2016-2026 backtest scores show the simple momentum bot hitting less often than always calling up, with sample sizes listed first.
date: 2026-12-22
author: Eric Grill
tags:
  - backtest
  - momentum
image: /blog/images/momentum-vs-always-up.png
imageAlt: Paper chart comparing momentum and always-up hit rates
${extra}---

${body}
`;

describe("blog Markdown posts", () => {
  it("reads folded Pages CMS descriptions and unquoted titles that start with a digit", () => {
    const folded = published().replace(
      "description: Saved 2016-2026 backtest scores show the simple momentum bot hitting less often than always calling up, with sample sizes listed first.",
      "description: >-\n  Saved 2016-2026 backtest scores show the simple momentum bot\n  hitting less often than always calling up, with sample sizes listed first.",
    );
    const parsed = parseBlogPost("momentum-vs-always-up.md", folded);
    assert.equal(parsed?.description, "Saved 2016-2026 backtest scores show the simple momentum bot hitting less often than always calling up, with sample sizes listed first.");

    const digitTitle = parseBlogPost(
      "2026-sample-note.md",
      published().replace("title: Why momentum loses to always saying up", "title: 2026 sample note on saved scores"),
    );
    assert.equal(digitTitle?.title, "2026 sample note on saved scores");
    assert.equal(digitTitle?.slug, "2026-sample-note");
  });

  it("keeps drafts and non-boolean draft values unpublished", () => {
    assert.equal(parseBlogPost("draft.md", published("draft: true\n")), null);
    assert.equal(parseBlogPost("ready.md", published("draft: false\n"))?.slug, "ready");
    assert.throws(() => parseBlogPost("bad-draft.md", published('draft: "true"\n')), /draft must be true or false/);
    assert.throws(() => parseBlogPost("yes-draft.md", published("draft: yes\n")), /draft must be true or false/);
    assert.throws(() => parseBlogPost("null-draft.md", published("draft: null\n")), /draft must be true or false/);

    const posts = collectBlogPosts([
      { name: "live.md", source: published("draft: false\n") },
      { name: "hidden.md", source: published("draft: true\n") },
    ]);
    assert.deepEqual(posts.map((post) => post.slug), ["live"]);
  });

  it("rejects duplicate slugs from two Markdown files", () => {
    assert.throws(
      () =>
        collectBlogPosts([
          { name: "same-slug.md", source: published() },
          { name: "same-slug.md", source: published("draft: false\n") },
        ]),
      /Duplicate blog slug: same-slug/,
    );
  });

  it("omits drafts from the feed and sitemap and includes published posts", () => {
    const posts = publishedBlogPosts([
      { name: "live-note.md", source: published("draft: false\n") },
      { name: "secret-draft.md", source: published("draft: true\n") },
    ]);
    const feed = renderBlogFeed(posts);
    const sitemap = renderBlogSitemap(posts, ["/", "/blog", "/leaderboard", "/developers"]);
    assert.match(feed, /<link>https:\/\/bitcoinupordown.com\/blog\/live-note<\/link>/);
    assert.doesNotMatch(feed, /secret-draft/);
    assert.match(sitemap, /<loc>https:\/\/bitcoinupordown.com\/blog\/live-note<\/loc>/);
    assert.match(sitemap, /<loc>https:\/\/bitcoinupordown.com\/blog<\/loc>/);
    assert.match(sitemap, /<loc>https:\/\/bitcoinupordown.com\/<\/loc>/);
    assert.doesNotMatch(sitemap, /secret-draft/);
  });

  it("loads only published Markdown from a content directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "blog-"));
    try {
      await mkdir(join(dir, "src/content/blog"), { recursive: true });
      await writeFile(join(dir, "src/content/blog/live-note.md"), published("draft: false\n"));
      await writeFile(join(dir, "src/content/blog/secret-draft.md"), published("draft: true\n"));
      await writeFile(join(dir, "src/content/blog/notes.txt"), "not a post");
      const posts = getBlogPosts(dir);
      assert.deepEqual(posts.map((post) => post.slug), ["live-note"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps the committed starter draft off the published list", () => {
    assert.equal(
      getBlogPosts().some((post) => post.slug === "momentum-vs-always-up"),
      false,
    );
  });
});
