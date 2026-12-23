import { getBlogPosts, renderBlogFeed } from "@/lib/blog";

export const dynamic = "force-static";

export function GET() {
  return new Response(renderBlogFeed(getBlogPosts()), {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
    },
  });
}
