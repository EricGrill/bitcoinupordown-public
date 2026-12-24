export function measurementId(value?: string): string | undefined {
  const id = value?.trim();
  return id && /^G-[A-Z0-9]+$/.test(id) ? id : undefined;
}

// Never forward arbitrary paths, profile keys, dates, queries or fragments.
const publicPaths = new Set(["/", "/blog", "/developers", "/leaderboard", "/proof", "/since", "/why"]);

export function analyticsLocation(pathname: string): string {
  const path = pathname.split(/[?#]/, 1)[0];
  const section = "/" + path.split("/")[1];
  const safe = publicPaths.has(path) ? path
    : ["/profile", "/blog", "/since"].includes(section) ? section : "/other";
  return "https://bitcoinupordown.com" + safe;
}
