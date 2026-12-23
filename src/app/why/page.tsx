import type { Metadata } from "next";
import Link from "next/link";
import { absoluteUrl, pageShareMetadata } from "@/lib/share-card";
import { WHY_DESCRIPTION, WHY_TITLE, whyJsonLd } from "@/lib/why";

const share = pageShareMetadata({
  pageTitle: WHY_TITLE,
  title: "Why I built Bitcoin Up or Down",
  description: "Put your Bitcoin call on record before it happens, then prove you said it.",
  path: "/why",
  imagePath: "/opengraph-image",
});

export const metadata: Metadata = {
  ...share,
  description: WHY_DESCRIPTION,
  alternates: { canonical: absoluteUrl("/why") },
};

export default function WhyPage() {
  return (
    <main>
      <header className="masthead">
        <h1>Why I built this site</h1>
        <p>
          <Link href="/">Bitcoin Up or Down</Link> · <Link href="/proof">Verify our calls</Link> ·{" "}
          <Link href="/blog">Blog</Link>
        </p>
      </header>

      <article className="blog-prose why">
        <p>
          I&apos;ve followed Bitcoin for years. So has almost everyone I know. And every week, someone is sure it&apos;s
          going up and someone else is sure it&apos;s going down.
        </p>
        <p>
          Then the price moves and the argument starts over. Who called it? Who said what, and when? Posts get deleted,
          screenshots get cropped, and memories get generous. Almost nobody can show what they actually said before it
          happened.
        </p>
        <p>
          I wanted one place where anyone could put a Bitcoin call on record, and later say, &ldquo;Yes, I said
          this,&rdquo; and prove it.
        </p>

        <h2>What &ldquo;on record&rdquo; means here</h2>
        <ul>
          <li>
            <strong>You commit before you know.</strong> Your guess is sealed before the 9:00 AM Eastern lock. Until then
            only a commitment hash is public, so nobody can copy your answer and you can&apos;t quietly change it.
          </li>
          <li>
            <strong>Anyone can check it.</strong> After the lock your guess is revealed, and anyone can hash it and match
            it to the commitment that was public before.
          </li>
          <li>
            <strong>The site&apos;s own record is anchored in Bitcoin.</strong> The site&apos;s calls each morning and its
            results each day are written to a file whose fingerprint is stamped into the Bitcoin blockchain with
            OpenTimestamps, and posted as a signed Nostr note. You can check the proof yourself without trusting this
            site. Visitor guesses are not in that file yet.
          </li>
          <li>
            <strong>Misses count.</strong> A guess you never reveal counts as a miss. The site&apos;s own bot is scored in
            public by the same rules, and in our backtest its 1-day call does worse than a coin flip.
          </li>
        </ul>

        <h2>What you can do today</h2>
        <ul>
          <li>
            Call Bitcoin up or down for the next day, week, month, or year. One tap, with no email, name, or password. A
            Nostr key is created in your browser the first time.
          </li>
          <li>Add how confident you are, if you want.</li>
          <li>
            See how the crowd&apos;s calls compare with the site&apos;s bot, and get ranked once you have 5 settled
            guesses.
          </li>
          <li>
            Check every call and every proof on the <Link href="/proof">Verify our calls</Link> page.
          </li>
        </ul>

        <h2>What&apos;s coming</h2>
        <p>
          Up or down is only the start. People don&apos;t just say &ldquo;up.&rdquo; They say &ldquo;$150k by next
          Christmas&rdquo; or &ldquo;it drops below $40k before summer.&rdquo; I&apos;m building the site so you can put
          any Bitcoin prediction on record in your own words, register it on-chain, and come back to it when the date
          arrives, whether you were right or wrong.
        </p>

        <h2>What this site is not</h2>
        <p>
          It is not financial advice, and it doesn&apos;t sell anything. The bot&apos;s calls come from a simple published
          rule, and its record is shown with its misses. The point is the record itself: who said what, and when.
        </p>

        <p className="why-actions">
          <Link href="/">Make your call</Link>
          <Link href="/proof">Verify our calls</Link>
        </p>
      </article>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(whyJsonLd()) }} />
    </main>
  );
}
