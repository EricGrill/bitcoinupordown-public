import type { Metadata } from "next";
import Link from "next/link";
import { GuessPanel } from "@/app/GuessPanel";
import { RitualPanel } from "@/app/RitualPanel";
import { WaitingForPrices } from "@/app/WaitingForPrices";
import { loadApiData } from "@/lib/api-store";
import { buildLeaderboard, type LeaderboardEntry } from "@/lib/bots";
import { savedHouseChallengeCopy } from "@/lib/challenge";
import { currentPredictionWindow } from "@/lib/clock";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { listGuesses } from "@/lib/guess-service";
import { loadGuessStore } from "@/lib/guess-store";
import { fetchMarketQuote } from "@/lib/prices";
import { HORIZONS } from "@/lib/horizons";
import { houseLiveCalls } from "@/lib/house";
import { liveScoresByHorizon } from "@/lib/performance";
import { loadBacktestScores } from "@/lib/backtest-live";
import { backtestHorizons, type BacktestHorizonScore } from "@/lib/backtest";
import {
  loadSettlementWaits,
  settlementWaitFor,
  type SettlementWaitBook,
} from "@/lib/settlement-wait";
import { buildStatusPayload } from "@/lib/status";
import { defaultDataDir, loadStore, type StoredPrediction } from "@/lib/store";
import { WINDOWS } from "@/lib/windows";
import type { ScoreSummary } from "@/lib/score";
import type { HorizonId } from "@/lib/horizons";
import { dailyCallCard, dailyCallFromPredictions, pageShareMetadata } from "@/lib/share-card";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const now = new Date();
  const store = await loadStore(defaultDataDir()).catch(() => ({ predictions: [] as StoredPrediction[] }));
  const { date, call } = dailyCallFromPredictions(store.predictions, now);
  const card = dailyCallCard(call, date);
  return pageShareMetadata({
    pageTitle: "Bitcoin Up or Down",
    title: call ? `Bitcoin ${card.title}? ${card.detail} · ${date}` : "Bitcoin Up or Down",
    description:
      "See whether Bitcoin is up or down over the last day, week, month, and year, plus four scored 9 AM Eastern calls and the track record.",
    path: "/",
    imagePath: `/opengraph-image?d=${date}`,
  });
}

function money(value: number) {
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

function pct(value: number) {
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}

function rate(value: number | null) {
  return value == null ? "—" : `${(value * 100).toFixed(1)}%`;
}

function brier(value: number | null) {
  return value == null ? "—" : value.toFixed(3);
}

function label(direction: string) {
  if (direction === "up") return "Up";
  if (direction === "down") return "Down";
  return "Flat";
}

function odds(probabilityUp: number) {
  return `${Math.round(probabilityUp * 100)}% up`;
}

function ScoreTable({
  title,
  note,
  scores,
}: {
  title: string;
  note: string;
  scores: Record<HorizonId, ScoreSummary | BacktestHorizonScore>;
}) {
  return (
    <section>
      <h2>{title}</h2>
      <p className="note">{note}</p>
      <table>
        <thead>
          <tr>
            <th>Horizon</th>
            <th>Settled</th>
            <th>Hit rate</th>
            <th>Brier</th>
            <th>Always-up hit rate</th>
            <th>Always-up Brier</th>
          </tr>
        </thead>
        <tbody>
          {HORIZONS.map((horizon) => {
            const row = scores[horizon.id];
            return (
              <tr key={horizon.id}>
                <td>{horizon.label}</td>
                <td>{row.settled}</td>
                <td>{rate(row.hitRate)}</td>
                <td>{brier(row.brier)}</td>
                <td>{rate(row.baseline.hitRate)}</td>
                <td>{brier(row.baseline.brier)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

export default async function HomePage() {
  const now = new Date();
  let error: string | null = null;
  let status = null;
  let calls: Array<StoredPrediction | null> = HORIZONS.map(() => null);
  let live = liveScoresByHorizon([]);
  let backtest = backtestHorizons([]);
  let history: StoredPrediction[] = [];
  let leaderboard: LeaderboardEntry[] = [];
  let predictions: StoredPrediction[] = [];
  let settlementWaits: SettlementWaitBook = {};

  try {
    const quote = await fetchMarketQuote(now.getTime());
    status = buildStatusPayload(quote.points, now.getTime());
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "Could not load Bitcoin prices";
  }

  try {
    const store = await ensureDailyJob(now).catch(() => loadStore(defaultDataDir()));
    const window = currentPredictionWindow(now);
    calls = HORIZONS.map(
      (horizon) =>
        houseLiveCalls(store.predictions).find(
          (row) => row.callDate === window.id && row.horizon === horizon.id,
        ) ?? null,
    );
    live = liveScoresByHorizon(store.predictions);
    history = houseLiveCalls(store.predictions).slice().reverse();
    predictions = store.predictions;
    settlementWaits = await loadSettlementWaits(defaultDataDir());
    const guessStore = await loadGuessStore(defaultDataDir());
    leaderboard = buildLeaderboard(await loadApiData(defaultDataDir()), store.predictions, guessStore.guesses);
  } catch (caught) {
    if (!error) error = caught instanceof Error ? caught.message : "Could not load predictions";
  }

  try {
    backtest = await loadBacktestScores(now.getTime());
  } catch {
    // Live scores still render if the daily-close history is unavailable.
  }

  const guessBoard = await listGuesses(defaultDataDir(), now, undefined, predictions).catch((caught) => {
    console.error("guess board unavailable", caught);
    return null;
  });
  const day = status?.windows["24h"];
  const challenge = savedHouseChallengeCopy();

  return (
    <main>
      <header className="masthead">
        <h1>Bitcoin Up or Down</h1>
        <p>
          Four scored calls at 9:00 AM Eastern · bitcoinupordown.com · <Link href="/leaderboard">Algorithm leaderboard</Link>
          {" · "}
          <Link href="/proof">Verify our calls</Link>
          {" · "}
          <Link href="/since">Up or down since…?</Link>
          {" · "}
          <Link href="/blog">Blog</Link>
          {" · "}
          <Link href="/why">Why</Link>
        </p>
      </header>

      <section className="challenge">
        <h2>{challenge.headline}</h2>
        <p className="note">{challenge.detail}</p>
      </section>

      {error && !status ? (
        <p className="note">Price feed is unavailable right now: {error}</p>
      ) : null}
      {Object.values(settlementWaits).map((wait) => (
        <WaitingForPrices key={`${wait.rule}:${wait.at}`} wait={wait} now={now} />
      ))}
      {status ? (
        <>
          <section className="hero">
            <div>
              <div className="price">{status ? money(status.priceUsd) : "—"}</div>
              <p className={`move ${day?.direction ?? "flat"}`}>
                Last 24 hours: {day ? `${label(day.direction)} ${pct(day.changePct)}` : "—"}
              </p>
              <p className="note">Spot price in US dollars. Direction compares the latest price with the start of each window.</p>
            </div>
            <aside className="call-box">
              <h2>Today&apos;s 1-day call</h2>
              {calls[0] ? (
                <>
                  <p className={`call-word ${calls[0].predicted}`}>{label(calls[0].predicted)}</p>
                  <p className="odds">{odds(calls[0].probabilityUp)}</p>
                  <p className="note">
                    For the 24 hours from 9:00 AM Eastern on {calls[0].callDate}. Simple rule: follow
                    the last day, week, month, or year of the same length ({calls[0].algorithm}).
                  </p>
                </>
              ) : (
                <p className="note">The next calls are made at 9:00 AM Eastern.</p>
              )}
            </aside>
          </section>
        </>
      ) : null}

      <section className="why-strip">
        <p>
          Everyone has a Bitcoin prediction. This is where you put yours on record before it happens, so later you can say
          &ldquo;I said this&rdquo; and prove it. <Link href="/why">Why this site exists →</Link>
        </p>
      </section>

      {guessBoard ? <GuessPanel initialBoard={guessBoard} showPublicCommitments={false} /> : null}

      <RitualPanel priceAvailable={Boolean(status)} />

      {status ? (
        <>
          <section>
            <h2>Today&apos;s four calls</h2>
            <p className="note">Each morning at 9:00 AM Eastern the site records a probability for the next day, week, month, and year.</p>
            <div className="call-grid">
              {HORIZONS.map((horizon, index) => {
                const call = calls[index];
                return (
                  <article className="call-box" key={horizon.id}>
                    <h2>{horizon.label}</h2>
                    {call ? (
                      <>
                        <p className={`call-word ${call.predicted}`}>{label(call.predicted)}</p>
                        <p className="odds">{odds(call.probabilityUp)}</p>
                        <p className="note">Settles at 9:00 AM Eastern on {call.endsAt.slice(0, 10)}.</p>
                      </>
                    ) : (
                      <p className="note">Waiting for the 9:00 AM Eastern run.</p>
                    )}
                  </article>
                );
              })}
            </div>
          </section>

          <section>
            <h2>Up or down by window</h2>
            <table>
              <thead>
                <tr>
                  <th>Window</th>
                  <th>Then</th>
                  <th>Now</th>
                  <th>Move</th>
                  <th>Call</th>
                </tr>
              </thead>
              <tbody>
                {WINDOWS.map((window) => {
                  const row = status?.windows[window.id];
                  return (
                    <tr key={window.id}>
                      <td>{window.label}</td>
                      <td>{row ? money(row.startPrice) : "—"}</td>
                      <td>{row ? money(row.endPrice) : "—"}</td>
                      <td className={row?.direction}>{row ? pct(row.changePct) : "—"}</td>
                      <td className={row?.direction}>{row ? label(row.direction) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        </>
      ) : (
        <section>
          <h2>Today&apos;s four calls</h2>
          <div className="call-grid">
            {HORIZONS.map((horizon, index) => {
              const call = calls[index];
              return (
                <article className="call-box" key={horizon.id}>
                  <h2>{horizon.label}</h2>
                  {call ? (
                    <>
                      <p className={`call-word ${call.predicted}`}>{label(call.predicted)}</p>
                      <p className="odds">{odds(call.probabilityUp)}</p>
                    </>
                  ) : (
                    <p className="note">The next calls are made at 9:00 AM Eastern.</p>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      )}

      <ScoreTable
        title="Live track record"
        note="Settled 9:00 AM Eastern calls only. Sample size is the settled count. Always-up is the baseline of calling up with certainty."
        scores={live}
      />

      <ScoreTable
        title="Backtested track record"
        note="Backtested on Coinbase daily UTC closes from 2016-04-18 to 2026-12-20, not 9 AM prices. These numbers are never mixed with live scores. Long horizons have few independent samples; read the settled count first."
        scores={backtest}
      />

      {history.length > 0 ? (
        <section>
          <h2>Call history</h2>
          <table>
            <thead>
              <tr>
                <th>Day</th>
                <th>Horizon</th>
                <th>Call</th>
                <th>Odds</th>
                <th>Actual</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {history.map((row) => {
                const wait = settlementWaitFor(settlementWaits, row.callDate, new Date(row.endsAt));
                return (
                  <tr key={row.id}>
                    <td>{row.callDate}</td>
                    <td>{HORIZONS.find((horizon) => horizon.id === row.horizon)?.label ?? row.horizon}</td>
                    <td className={row.predicted}>{label(row.predicted)}</td>
                    <td>{odds(row.probabilityUp)}</td>
                    <td className={row.actual ?? "flat"}>{row.actual ? label(row.actual) : wait ? "Waiting" : "Open"}</td>
                    <td>{row.hit == null ? (wait ? "Waiting for prices" : "Pending") : row.hit ? "Hit" : "Miss"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ) : null}

      {leaderboard.length > 1 ? (
        <section>
          <h2>Leaderboard</h2>
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Entrant</th>
                <th>Hits</th>
                <th>Misses</th>
                <th>Hit rate</th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.map((row) => (
                <tr key={row.id}>
                  <td>{row.rank}</td>
                  <td>
                    {row.homepage ? (
                      <a href={row.homepage} rel="nofollow noopener noreferrer ugc">
                        {row.name}
                      </a>
                    ) : (
                      row.name
                    )}
                    {row.kind === "house" ? " (house)" : row.kind === "crowd" ? " (public guesses)" : ""}
                  </td>
                  <td>{row.hits}</td>
                  <td>{row.misses}</td>
                  <td>{row.hitRate == null ? "—" : `${(row.hitRate * 100).toFixed(1)}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="note">
            Outside bots enter a call before 9:00 AM Eastern and are scored like the house call. The crowd is the
            average of everyone&apos;s revealed 1-day guesses.{" "}
            <Link href="/developers">Enter your bot</Link>.
          </p>
        </section>
      ) : null}

      <section>
        <h2>API</h2>
        <p>
          Free JSON API with history, scores and a bot leaderboard: <Link href="/developers">API docs</Link> ·{" "}
          <a href="/openapi.json">openapi.json</a>
        </p>
        <p className="api-list">
          GET /api/v1/status
          <br />
          GET /api/v1/prediction
          <br />
          GET /api/v1/predictions
          <br />
          GET /api/algorithms
          <br />
          GET /api/v1/leaderboard
          <br />
          GET /api/attest/calls/YYYY-MM-DD
          <br />
          GET /api/attest/nostr
          <br />
          GET /api/guesses
          <br />
          GET /api/guesses/profile?pubkey=
        </p>
        <p className="disclaimer">
          This is a public tracker, not financial advice. The current model is deliberately simple and will be replaced later.
        </p>
      </section>
    </main>
  );
}
