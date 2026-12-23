import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { blogPostJsonLd, formatBlogDate, getBlogPost, getBlogPosts, postUrl, SITE_URL } from "@/lib/blog";

export const dynamicParams = false;

export function generateStaticParams() {
  return getBlogPosts().map(({ slug }) => ({ slug }));
}

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const post = getBlogPost(slug);
  if (!post) return {};
  const url = postUrl(post);
  const image = post.image.startsWith("http") ? post.image : `${SITE_URL}${post.image}`;
  return {
    title: `${post.title} · Bitcoin Up or Down`,
    description: post.description,
    authors: [{ name: post.author }],
    alternates: { canonical: url },
    openGraph: {
      type: "article",
      title: post.title,
      description: post.description,
      url,
      publishedTime: post.date,
      modifiedTime: post.updated ?? post.date,
      authors: [post.author],
      images: [{ url: image, alt: post.imageAlt }],
    },
    twitter: {
      card: "summary_large_image",
      title: post.title,
      description: post.description,
      images: [image],
    },
  };
}

export default async function BlogPostPage({ params }: Props) {
  const { slug } = await params;
  const post = getBlogPost(slug);
  if (!post) notFound();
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
      <article className="blog-post">
        <p className="note">
          <Link href="/blog">All posts</Link>
        </p>
        <h2>{post.title}</h2>
        <p className="lead">{post.description}</p>
        <p className="note">
          By {post.author} · <time dateTime={post.date}>{formatBlogDate(post.date)}</time> · {post.readingMinutes} min read
        </p>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="blog-cover" src={post.image} alt={post.imageAlt} width={1200} height={630} />
        <div className="blog-prose">
          <Markdown remarkPlugins={[remarkGfm]} skipHtml>
            {post.body}
          </Markdown>
        </div>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(blogPostJsonLd(post)) }} />
      </article>
    </main>
  );
}
