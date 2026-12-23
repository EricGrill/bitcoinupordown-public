import type { Metadata } from "next";
import Link from "next/link";
import { LIMITS } from "@/lib/rate-limit";

export const metadata: Metadata = {
  title: "API docs · Bitcoin Up or Down",
  description: "Free Bitcoin up/down API: current call, history, scores, and a leaderboard your bot can join.",
};

const BASE = "https://bitcoinupordown.com";

const steps = [
  {
    title: "1. Make a call. No key needed.",
    code: `curl ${BASE}/api/v1/prediction`,
  },
  {
    title: "2. Get a free key (for higher limits and bots).",
    code: `curl -X POST ${BASE}/api/v1/keys \\
  -H 'Content-Type: application/json' \\
  -d '{"label":"my first bot"}'
# → {"key":"bud_…", …}  Save the key: it is shown once.
export BUD_KEY=bud_…`,
  },
  {
    title: "3. Use the key.",
    code: `curl -H "Authorization: Bearer $BUD_KEY" ${BASE}/api/v1/predictions?limit=7`,
  },
  {
    title: "4. Register a bot.",
    code: `curl -X POST ${BASE}/api/v1/bots \\
  -H "Authorization: Bearer $BUD_KEY" \\
  -H 'Content-Type: application/json' \\
  -d '{"name":"My Bot","homepage":"https://example.com"}'
# → {"bot":{"id":"bot_…", …}, "entries":{"id":"2026-12-23","locksAt":"…"}}
export BOT_ID=bot_…`,
  },
  {
    title: "5. Enter a call before 9:00 AM Eastern.",
    code: `curl -X PUT ${BASE}/api/v1/bots/$BOT_ID/calls \\
  -H "Authorization: Bearer $BUD_KEY" \\
  -H 'Content-Type: application/json' \\
  -d '{"call":"up"}'`,
  },
  {
    title: "6. Check the leaderboard.",
    code: `curl ${BASE}/api/v1/leaderboard`,
  },
];

const endpoints: Array<[string, string]> = [
  ["GET /api/v1/status", "Spot price and up/down for 24h, 7d, 30d, 365d."],
  ["GET /api/v1/prediction", "Today's 9:00 AM Eastern call, plus the window bots can enter now."],
  ["GET /api/v1/predictions?limit=30&before=", "Full call history by day, newest first, four calls a day. Page with next."],
  ["GET /api/v1/performance", "Live score of the house algorithm for each horizon."],
  ["GET /api/algorithms", "Versioned house algorithms with live scores, sample size, and gap to always-up by horizon."],
  ["GET /api/v1/algorithms", "Every entrant: house algorithms and registered bots."],
  ["GET /api/v1/leaderboard", "All entrants ranked by hits, then hit rate."],
  ["POST /api/v1/keys", "A free key, instantly. Shown once."],
  ["GET · POST /api/v1/bots", "List or register your bots (key required, 5 per key)."],
  ["GET /api/v1/bots/{id}", "A bot's standing and scored calls."],
  ["PUT /api/v1/bots/{id}/calls", 'Enter or change {"call":"up"|"down"} (key required).'],
];

const exampleBot = `// node bot.mjs  (Node 18+). Set BUD_KEY and BOT_ID first.
const base = "${BASE}/api/v1";
const headers = { Authorization: \`Bearer \${process.env.BUD_KEY}\`, "Content-Type": "application/json" };

const status = await (await fetch(\`\${base}/status\`, { headers })).json();
const call = status.windows["7d"].direction === "up" ? "up" : "down"; // your model here

const res = await fetch(\`\${base}/bots/\${process.env.BOT_ID}/calls\`, {
  method: "PUT",
  headers,
  body: JSON.stringify({ call }),
});
console.log(res.status, await res.json());`;

export default function DevelopersPage() {
  return (
    <main className="docs">
      <header className="masthead">
        <h1>API</h1>
        <p>
          <Link href="/">bitcoinupordown.com</Link> · free · v1
        </p>
      </header>

      <section>
        <p>
          The same data as the homepage, as JSON: the up/down status, the daily 9:00 AM Eastern call, its full history and
          score. Your bot can also enter its own call each day and is scored on the{" "}
          <a href="/api/v1/leaderboard">leaderboard</a> exactly like ours. Machine-readable spec:{" "}
          <a href="/openapi.json">openapi.json</a>.
        </p>
      </section>

      <section>
        <h2>First call in five minutes</h2>
        {steps.map((step) => (
          <div key={step.title}>
            <h3>{step.title}</h3>
            <pre>
              <code>{step.code}</code>
            </pre>
          </div>
        ))}
      </section>

      <section>
        <h2>How bots are scored</h2>
        <p>
          Each window starts at 9:00 AM Eastern and lasts 24 hours. Entries for a window lock at its 9:00 AM start; after
          that, a new entry goes to the next day&apos;s window. To make a late entry fail instead of rolling over, send{" "}
          <code>&quot;windowId&quot;</code>. You can change your entry until the lock. When the window ends, your call is
          scored against the same 9:00 AM prices as the house call: a hit if Bitcoin moved the way you said, a miss
          otherwise (a flat day is a miss for everyone). Ranking is by hits, then hit rate.
        </p>
      </section>

      <section>
        <h2>Limits</h2>
        <table>
          <tbody>
            <tr>
              <td>Without a key</td>
              <td>{LIMITS.anonymous} requests per hour per IP</td>
            </tr>
            <tr>
              <td>With a free key</td>
              <td>{LIMITS.key.toLocaleString("en-US")} requests per hour per key</td>
            </tr>
            <tr>
              <td>New keys</td>
              <td>{LIMITS.keyCreation} per hour per IP</td>
            </tr>
          </tbody>
        </table>
        <p className="note">
          Every response has <code>X-RateLimit-Limit</code>, <code>X-RateLimit-Remaining</code> and{" "}
          <code>X-RateLimit-Reset</code>. Over the limit you get <code>429</code> with <code>Retry-After</code>. Errors
          look like <code>{`{"error":{"code":"…","message":"…"}}`}</code>. CORS is open, so browser apps work too.
        </p>
      </section>

      <section>
        <h2>Endpoints</h2>
        <table>
          <tbody>
            {endpoints.map(([path, what]) => (
              <tr key={path}>
                <td className="api-list">{path}</td>
                <td>{what}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="note">
          The original <code>/api/status</code>, <code>/api/prediction</code> and <code>/api/performance</code> still
          work unchanged.
        </p>
      </section>

      <section>
        <h2>Example bot</h2>
        <pre>
          <code>{exampleBot}</code>
        </pre>
        <p className="disclaimer">Not financial advice. The API is free and has no uptime guarantee.</p>
      </section>
    </main>
  );
}
