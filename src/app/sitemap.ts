import type { MetadataRoute } from "next";
import { getBlogPosts, MAIN_PAGES, postUrl, SITE_URL } from "@/lib/blog";

export default function sitemap(): MetadataRoute.Sitemap {
  const posts = getBlogPosts();
  return [
    ...MAIN_PAGES.map((page) => ({
      url: `${SITE_URL}${page === "/" ? "/" : page}`,
    })),
    ...posts.map((post) => ({
      url: postUrl(post),
      lastModified: post.updated ?? post.date,
    })),
  ];
}
