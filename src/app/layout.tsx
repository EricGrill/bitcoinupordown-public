import type { Metadata } from "next";
import { pageShareMetadata } from "@/lib/share-card";
import Link from "next/link";
import { measurementId } from "@/lib/analytics";
import { SiteAnalytics } from "./SiteAnalytics";
import "./globals.css";

export const metadata: Metadata = {
  ...pageShareMetadata({
    title: "Bitcoin Up or Down",
    description:
      "See whether Bitcoin is up or down over the last day, week, month, and year, plus four scored 9 AM Eastern calls and the track record.",
    path: "/",
    imagePath: "/opengraph-image",
  }),
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const id = measurementId(process.env.NEXT_PUBLIC_GOOGLE_ANALYTICS_ID);
  return (
    <html lang="en">
      <body>
        {children}
        <footer className="site-footer">
          <Link href="/why">Why this site exists</Link>
        </footer>
        {id && <SiteAnalytics googleAnalyticsId={id} />}
      </body>
    </html>
  );
}
