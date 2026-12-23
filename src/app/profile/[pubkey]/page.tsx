import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ProfileView, type Profile } from "@/app/GuessPanel";
import { ShareButton } from "@/app/ShareButton";
import { guessProfile } from "@/lib/guess-service";
import { absoluteUrl, pageShareMetadata, profileShareCard, shortKey } from "@/lib/share-card";
import { buildProfile } from "@/lib/guess-score";
import { loadGuessStore } from "@/lib/guess-store";
import { defaultDataDir, loadStore } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ pubkey: string }> }): Promise<Metadata> {
  const { pubkey } = await params;
  if (!/^[0-9a-fA-F]{64}$/.test(pubkey)) {
    return pageShareMetadata({
      title: "Guesser · Bitcoin Up or Down",
      description: "A public guesser's settled record.",
      path: "/",
      imagePath: "/opengraph-image",
    });
  }
  const [guesses, store] = await Promise.all([loadGuessStore(defaultDataDir()), loadStore(defaultDataDir())]);
  const card = profileShareCard(buildProfile(guesses.guesses, store.predictions, pubkey));
  return pageShareMetadata({
    title: `${card.title} · Guesser ${shortKey(pubkey)}`,
    description: `${card.detail} ${card.footer}`,
    path: `/profile/${pubkey.toLowerCase()}`,
    imagePath: `/profile/${pubkey.toLowerCase()}/opengraph-image`,
  });
}

/** A guesser's public profile. Keys are public; nothing here identifies a person. */
export default async function ProfilePage({ params }: { params: Promise<{ pubkey: string }> }) {
  const { pubkey } = await params;
  if (!/^[0-9a-fA-F]{64}$/.test(pubkey)) notFound();
  const store = await loadStore(defaultDataDir());
  const profile = (await guessProfile(defaultDataDir(), pubkey, new Date(), store.predictions)) as Profile;
  const shareUrl = absoluteUrl(`/profile/${profile.pubkey}`);
  return (
    <main>
      <header className="masthead">
        <h1>Guesser {pubkey.slice(0, 12)}</h1>
        <p>
          <code>{profile.pubkey}</code> · <Link href="/">Back to Bitcoin Up or Down</Link>
        </p>
        <ShareButton url={shareUrl} title={`Guesser ${shortKey(profile.pubkey)}`} />
      </header>
      <section className="guess-panel">
        <ProfileView profile={profile} />
      </section>
    </main>
  );
}
