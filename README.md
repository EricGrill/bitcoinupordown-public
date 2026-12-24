# bitcoinupordown.com

Shows whether Bitcoin is up or down, publishes that as an API, and records four scored 9:00 AM Eastern calls: 1 day, 1 week, 1 month, and 1 year.

## What it does

- Homepage: spot price, up/down for the last 24 hours, week, month, and year, today's four calls with probabilities, a challenge headline from the saved 1-day backtest, live scores, and a separate backtest. Proof hashes, Nostr details, and public commitments live on `/proof`.
- `/since` and `/since/YYYY-MM-DD`: whether Bitcoin is up or down since a date's Coinbase daily UTC close, with a shareable URL for each date.
- `/why`: why the site exists and what "on record" means.
- `/blog`, `/blog/<slug>`, `/blog/feed.xml`, and `/sitemap.xml` — Markdown posts in `src/content/blog`. Drafts stay unpublished.
- `/leaderboard` and `GET /api/algorithms` — every versioned algorithm's live scores by horizon, sample size, and gap to always-up.
- Share cards: dated 1200×630 Open Graph images for the homepage call, `/profile/<pubkey>` and `/since/<date>`.
- `GET /api/status` — price and up/down for `24h`, `7d`, `30d`, `365d`.
- `GET /api/prediction` — the current 9 AM Eastern calls, including `probabilityUp`.
- `GET /api/performance` — live and backtested hit rate, Brier score, always-up baseline, and sample size for each horizon. The two score sets are never mixed.
- `GET` or `POST /api/cron/daily` — settle finished calls and open today's four calls. If `CRON_SECRET` is set, send `Authorization: Bearer …`.
- `/api/v1/*`: the free, versioned public API with history, scores, API keys, rate limits and a bot leaderboard. Docs at `/developers`, spec at `/openapi.json`.
- `GET /api/guesses` — sealed public guesses. Before the 9:00 AM Eastern lock only the commitment hash is stored.
- `POST /api/guesses` — accept a signed Nostr commitment for one horizon (`1d`, `7d`, `30d`, `365d`). No email or password. An optional time-locked reveal may be stored with the commitment; the server cannot read it before the lock.
- `POST /api/guesses/reveal` — reveal a locked guess, with its optional confidence. A changed guess fails the hash check. Automatic opening uses the same checks.
- `GET /api/guesses/profile?pubkey=` — a key's score by horizon, hit streaks, and the "beat the bot" badge. Also at `/profile/<pubkey>`.
- `GET /api/guesses/record?pubkey=` — signed track record anyone can verify.
- `GET /api/attest/nostr` — site Nostr public key, configured relays, and signed call/settlement posts with per-relay acceptance records (`GET /api/attest/calls/{date}/nostr` and `GET /api/attest/settlements/{date}/nostr` return one day's signed event).

People guess with a Nostr key from a browser extension, or by creating a key in the browser. A new visitor can seal a 1-day guess with one tap: the key is created on that tap, and the signed reveal is time-locked to a drand round at or just after the 9:00 AM Eastern lock so the server can open it without a return visit. The private key never goes to the server. After the guess the site offers a key backup and keeps reminding until it is saved. Other horizons and optional confidence (low 60%, medium 75%, high 90%) stay one step away. Every horizon locks at 9:00 AM Eastern and a guess cannot be changed. One guess per key, per horizon, per day, plus rate limits per IP and per key. Manual reveal remains available, including for guesses sealed before time-lock. Unrevealed guesses count as misses. Nobody is ranked, and nobody gets the "beat the bot" badge, before 5 settled guesses; the badge also needs more hits than the house call on the same days.

The crowd is its own leaderboard entrant: the plain average of every revealed guess for a day and horizon (one key, one vote, weighted by stated confidence), scored against the same 9:00 AM prices as the house call. Version 1 seals (1-day only, from before horizons) still verify; version 2 seals also cover the horizon and confidence.

The homepage house call is still momentum over the same horizon (`momentum-24h`, `momentum-7d`, `momentum-30d`, `momentum-365d`): if Bitcoin rose over the last day, the 1-day call is up; if it rose over the last week, the 1-week call is up; and so on. That move is mapped to a probability of going up, clamped between 5% and 95%.

Six core algorithms publish every morning on all four horizons: always-up (`always-up@1`), momentum (`momentum@1`), fade the bot (`fade@1`, the opposite of momentum, with probability `1 - p`), a realized-volatility model (`realized-vol@1`), walk-forward logistic regression (`logit-returns@1`), and a blend (`blend@1`). Fade stays out of the blend, and its live record starts at launch. If Deribit's free public options or DVOL feed is available, options-implied odds (`options-implied@1`) compete as well. Each algorithm sees only prices and quotes stamped at or before 9:00 AM Eastern. A changed algorithm gets a new version id and starts a new record.

Calls are made and scored from the price at exactly 9:00 AM Eastern on the start and end dates, looked up by the minute and saved, so a late or repeated run gives the same result. From December 23, 2026 that price is the median of Coinbase, Bitstamp, Bitfinex, Kraken and Gemini. An exchange with no price in the last 15 minutes is left out. With fewer than three, the call or result waits and retries every 5 minutes. After 6 hours `GET /api/health/settlement` returns 503; `GET /api/health` stays green, because the container check probes it and a stall must not take the site down. Earlier calls are scored on Coinbase, the rule they were made under.

The prediction clock uses `America/New_York`, so the call stays at 9:00 AM Eastern through daylight saving time.

The homepage shows a live countdown to that lock, whether the saved key has guessed, and a returning guesser's latest 1-day result. Optional browser notifications use Web Push. They stay hidden unless `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` are set in the runtime environment. Subscriptions store only the push endpoint, the public key, and the chosen reminders.

History is stored in `DATA_DIR/predictions.sqlite` (default `./data`). On first start, existing `predictions.json` rows are copied in and kept.

Live scores use 9 AM Eastern prices. Backtested scores use Coinbase daily UTC closes from 2016-04-18 to 2026-12-20 and are labeled separately.

Each morning the site also writes a canonical calls file under `DATA_DIR/attest/calls/`, holding all four calls and their probabilities, chained to the previous file's SHA-256, and stamps that file with OpenTimestamps. Settlement files live under `DATA_DIR/attest/settlements/` the same way, one per day on which calls settled. Download the JSON and `.ots` proof beside each call. A failed stamp is retried and shown as "not yet anchored".

## Verify

```bash
npm ci
npm run verify                       # every day so far
npm run verify -- --date 2026-12-23  # one day
```

`verify` reads only public files. It checks the hash chain, our signature against a key pinned in `src/lib/public-source.ts`, and the Bitcoin timestamp against two block explorers. It then reruns every algorithm on the published inputs, rescores every result, and asks the exchanges for the prices again. Each problem is named. `WAIT` means a proof or a result is not due yet. The button on `/proof` runs the same checks in a browser, except asking the exchanges again.

- `GET /api/attest` lists every day with a public file.
- `GET /api/attest/inputs/YYYY-MM-DD` holds each exchange price, the daily closes, the options quote, and every algorithm's odds. The day's calls file names its SHA-256 and the public commit of the code.
- December 22, 2026 came before published inputs. Its inputs were added later, and three of its models are labelled as not reproducible.

The OpenTimestamps proof shows the file existed by the Bitcoin block's time, not at exactly 9:00 AM. Timestamps alone do not stop two different versions from being stamped; the hash chain is what makes a rewritten day break every later link.

When `NOSTR_PRIVATE_KEY` is configured, the site also signs one Nostr post (`kind: 1`) at 9:00 AM Eastern containing all four calls and the daily file's SHA-256 hash, and a second signed post at settlement with every result including misses. Each post is published to six independent public relays (configurable via `NOSTR_RELAYS`), per-relay acceptance is saved under `DATA_DIR/attest/nostr.json`, and a NIP-03 (`kind: 1040`) OpenTimestamps attestation is attached once anchored in Bitcoin for relays that support it. Relay failures are retried in the background and never block the 9:00 AM call.

Relays may delete old posts. The Bitcoin timestamp is the lasting proof; Nostr is the immediate public witness.

API keys (SHA-256 hashes only), bots and bot calls are stored in `DATA_DIR/api.json`.

## Public API (v1)

Free only; there is no paid tier.

- Without a key: 60 requests per hour per IP. With a key from `POST /api/v1/keys`: 1,000 per hour per key. New keys: 5 per hour per IP. The counters are in memory, so a restart resets them.
- Outside bots register with `POST /api/v1/bots`, then `PUT /api/v1/bots/{id}/calls` with `{"call":"up"|"down"}` before 9:00 AM Eastern. Each bot is scored against the same 9:00 AM prices as the house call and ranked on `GET /api/v1/leaderboard` and the homepage.
- `examples/bot.mjs` is a working example bot.

## Public guesses

Public guesses live in `DATA_DIR/guesses.json` and contain keys, hashes, and revealed guesses only.

## Local

```bash
npm ci
npm test
npm run dev
```

Open http://localhost:3000.
