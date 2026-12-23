import type { Metadata } from "next";
import { SinceView } from "@/app/since/SinceView";
import { pageShareMetadata } from "@/lib/share-card";
import { loadSincePage } from "@/lib/since";

export const dynamic = "force-dynamic";

export const metadata: Metadata = pageShareMetadata({
  title: "Up or down since…? · Bitcoin Up or Down",
  description: "Pick a date to see whether Bitcoin is up or down since that day's UTC close.",
  path: "/since",
  imagePath: "/opengraph-image",
});

export default async function SinceIndexPage() {
  const page = await loadSincePage(null);
  return <SinceView today={page.today} picks={page.picks} result={page.result} />;
}
