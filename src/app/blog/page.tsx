import type { Metadata } from "next";
import Link from "next/link";
import { formatBlogDate, getBlogPosts } from "@/lib/blog";

export const metadata: Metadata = {
  title: "Blog · Bitcoin Up or Down",
  description: "Plain notes on the scored 9:00 AM Eastern Bitcoin calls. Live scores and backtests stay separate.",
  alternates: { canonical: "https://bitcoinupordown.com/blog" },
  openGraph: {
    title: "Blog · Bitcoin Up or Down",
    description: "Plain notes on the scored 9:00 AM Eastern Bitcoin calls. Live scores and backtests stay separate.",
    url: "https://bitcoinupordown.com/blog",
    type: "website",
  },
};

export default function BlogIndexPage() {
  const posts = getBlogPosts();
  return (
    <main>
      <header className="masthead">
        <h1>
          <Link href="/">Bitcoin Up or Down</Link>
        </h1>
        <p>
          <Link href="/blog">Blog</Link> · <Link href="/leaderboard">Algorithm leaderboard</Link>
        </p>
      </header>
      <section>
        <h2>Blog</h2>
        <p className="note">
          Notes on how the calls are scored. Sample sizes come first. Live results and backtests are never mixed.
        </p>
        {posts.length ? (
          <ul className="blog-list">
            {posts.map((post) => (
              <li key={post.slug}>
                <article>
                  <p className="note">
                    By {post.author} · <time dateTime={post.date}>{formatBlogDate(post.date)}</time> · {post.readingMinutes} min
                    read
                  </p>
                  <h3>
                    <Link href={`/blog/${post.slug}`}>{post.title}</Link>
                  </h3>
                  <p>{post.description}</p>
                </article>
              </li>
            ))}
          </ul>
        ) : (
          <div className="call-box">
            <h3>No published posts yet</h3>
            <p className="note">
              The first article is still a draft. Meanwhile you can read today&apos;s calls on the{" "}
              <Link href="/">homepage</Link> or compare algorithms on the <Link href="/leaderboard">leaderboard</Link>.
            </p>
          </div>
        )}
      </section>
    </main>
  );
}
