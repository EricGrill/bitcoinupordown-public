import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";

export const SITE_URL = "https://bitcoinupordown.com";
export const BLOG_AUTHOR = "Eric Grill";
export const MAIN_PAGES = ["/", "/since", "/blog", "/leaderboard", "/proof", "/developers", "/why"] as const;

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type BlogPost = {
  slug: string;
  title: string;
  description: string;
  date: string;
  updated?: string;
  author: string;
  tags: string[];
  image: string;
  imageAlt: string;
  canonical?: string;
  body: string;
  readingMinutes: number;
};

function textField(filename: string, fields: Record<string, unknown>, key: string): string {
  const value = fields[key];
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${filename}: ${key} is required`);
  }
  return value.trim();
}

function optionalText(fields: Record<string, unknown>, key: string): string | undefined {
  const value = fields[key];
  if (value == null || value === "") return undefined;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${key} must be a string`);
  }
  return value.trim();
}

function isoDate(filename: string, value: string, key: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new Error(`${filename}: ${key} must be a real YYYY-MM-DD date`);
  }
  return value;
}

/** Parse one Markdown post. Drafts return null. Invalid draft values throw and never publish. */
export function parseBlogPost(filename: string, source: string): BlogPost | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source);
  if (!match) throw new Error(`${filename}: missing YAML frontmatter`);
  const data: unknown = parse(match[1]);
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`${filename}: frontmatter must be a mapping`);
  }
  const fields = data as Record<string, unknown>;
  if (fields.draft !== undefined && typeof fields.draft !== "boolean") {
    throw new Error(`${filename}: draft must be true or false`);
  }
  if (fields.draft === true) return null;

  const slug = filename.replace(/\.md$/i, "");
  if (!SLUG_RE.test(slug)) {
    throw new Error(`${filename}: use a lowercase, hyphenated slug`);
  }

  const tags = fields.tags ?? [];
  if (!Array.isArray(tags) || tags.length < 1 || tags.some((tag) => typeof tag !== "string" || !tag.trim())) {
    throw new Error(`${filename}: tags must be a list of 1–5 non-empty strings`);
  }

  const body = source.slice(match[0].length).trim();
  if (!body) throw new Error(`${filename}: body is required`);

  const updated = optionalText(fields, "updated");
  const canonical = optionalText(fields, "canonical");
  if (canonical && !/^https?:\/\/\S+$/.test(canonical)) {
    throw new Error(`${filename}: canonical must be a full http(s) URL`);
  }

  return {
    slug,
    title: textField(filename, fields, "title"),
    description: textField(filename, fields, "description"),
    date: isoDate(filename, textField(filename, fields, "date"), "date"),
    ...(updated ? { updated: isoDate(filename, updated, "updated") } : {}),
    author: textField(filename, fields, "author"),
    tags: [...new Set(tags.map((tag: string) => tag.trim()))].slice(0, 5),
    image: textField(filename, fields, "image"),
    imageAlt: textField(filename, fields, "imageAlt"),
    ...(canonical ? { canonical } : {}),
    body,
    readingMinutes: Math.max(1, Math.ceil(body.split(/\s+/).length / 200)),
  };
}

export function collectBlogPosts(files: { name: string; source: string }[]): BlogPost[] {
  const posts = files
    .filter(({ name }) => name.endsWith(".md"))
    .map(({ name, source }) => parseBlogPost(name, source))
    .filter((post): post is BlogPost => post !== null)
    .sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
  const slugs = new Set<string>();
  for (const post of posts) {
    if (slugs.has(post.slug)) throw new Error(`Duplicate blog slug: ${post.slug}`);
    slugs.add(post.slug);
  }
  return posts;
}

export function publishedBlogPosts(files: { name: string; source: string }[]): BlogPost[] {
  return collectBlogPosts(files);
}

export function blogContentDir(root = process.cwd()): string {
  return path.join(root, "src/content/blog");
}

export function getBlogPosts(root = process.cwd()): BlogPost[] {
  const dir = blogContentDir(root);
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => ({
      name: entry.name,
      source: readFileSync(path.join(dir, entry.name), "utf8"),
    }));
  return collectBlogPosts(files);
}

export function getBlogPost(slug: string, root = process.cwd()): BlogPost | undefined {
  return getBlogPosts(root).find((post) => post.slug === slug);
}

export function formatBlogDate(date: string): string {
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(date));
}

export function postUrl(post: BlogPost): string {
  return post.canonical ?? `${SITE_URL}/blog/${post.slug}`;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function renderBlogFeed(posts: BlogPost[]): string {
  const items = posts
    .map((post) => {
      const url = postUrl(post);
      return `    <item>
      <title>${escapeXml(post.title)}</title>
      <link>${escapeXml(url)}</link>
      <guid>${escapeXml(url)}</guid>
      <pubDate>${new Date(`${post.date}T00:00:00Z`).toUTCString()}</pubDate>
      <description>${escapeXml(post.description)}</description>
    </item>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Bitcoin Up or Down blog</title>
    <link>${SITE_URL}/blog</link>
    <description>Plain notes on the scored Bitcoin calls, with live and backtested results kept apart.</description>
${items}
  </channel>
</rss>
`;
}

export function renderBlogSitemap(posts: BlogPost[], pages: readonly string[] = MAIN_PAGES): string {
  const urls = [
    ...pages.map((page) => `  <url><loc>${SITE_URL}${page === "/" ? "/" : page}</loc></url>`),
    ...posts.map((post) => {
      const lastmod = post.updated ?? post.date;
      return `  <url><loc>${escapeXml(postUrl(post))}</loc><lastmod>${lastmod}</lastmod></url>`;
    }),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>
`;
}

export function blogPostJsonLd(post: BlogPost): Record<string, unknown> {
  const url = postUrl(post);
  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.description,
    url,
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    image: post.image.startsWith("http") ? post.image : `${SITE_URL}${post.image}`,
    datePublished: post.date,
    dateModified: post.updated ?? post.date,
    author: { "@type": "Person", name: post.author },
    publisher: { "@type": "Organization", name: "Bitcoin Up or Down", url: SITE_URL },
    keywords: post.tags,
  };
}
