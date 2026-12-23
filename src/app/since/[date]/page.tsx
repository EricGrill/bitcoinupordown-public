import type { Metadata } from "next";
import { SinceView } from "@/app/since/SinceView";
import { pageShareMetadata } from "@/lib/share-card";
import { loadSincePage, parseSinceDate, sinceMetadata, utcDate } from "@/lib/since";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ date: string }> }): Promise<Metadata> {
  const { date } = await params;
  const parsed = parseSinceDate(date);
  return pageShareMetadata({
    ...sinceMetadata(date),
    path: parsed ? `/since/${parsed}` : "/since",
    // The day in the URL makes social sites fetch a fresh image instead of an old cached one.
    imagePath: parsed ? `/since/${parsed}/opengraph-image?d=${utcDate(new Date())}` : "/opengraph-image",
  });
}

export default async function SinceDatePage({ params }: { params: Promise<{ date: string }> }) {
  const { date } = await params;
  const page = await loadSincePage(date);
  return <SinceView date={date} today={page.today} picks={page.picks} result={page.result} />;
}
