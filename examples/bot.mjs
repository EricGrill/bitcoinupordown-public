// Example outside bot for bitcoinupordown.com. Node 18+.
//   BUD_KEY=bud_… BOT_ID=bot_… node examples/bot.mjs
// Optional: BUD_BASE=http://localhost:3000 to run against a local server.
const base = `${process.env.BUD_BASE ?? "https://bitcoinupordown.com"}/api/v1`;
const { BUD_KEY, BOT_ID } = process.env;
if (!BUD_KEY || !BOT_ID) {
  console.error("Set BUD_KEY and BOT_ID (see /developers).");
  process.exit(1);
}
const headers = { Authorization: `Bearer ${BUD_KEY}`, "Content-Type": "application/json" };

// A contrarian model: bet against the last week.
const status = await (await fetch(`${base}/status`, { headers })).json();
const call = status.windows["7d"].direction === "up" ? "down" : "up";

const res = await fetch(`${base}/bots/${BOT_ID}/calls`, { method: "PUT", headers, body: JSON.stringify({ call }) });
console.log(res.status, JSON.stringify(await res.json()));
process.exit(res.ok ? 0 : 1);
