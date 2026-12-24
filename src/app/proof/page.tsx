import type { Metadata } from "next";
import Link from "next/link";
import { NostrLinks, NostrWitness, StampLinks, TimestampLimits } from "@/app/proof-bits";
import { VerifyButton } from "@/app/VerifyButton";
import { WaitingForPrices } from "@/app/WaitingForPrices";
import { loadStampIndex, settlementDate, type StampIndex } from "@/lib/attest";
import { currentPredictionWindow } from "@/lib/clock";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { listGuesses } from "@/lib/guess-service";
import { HORIZONS } from "@/lib/horizons";
import { houseLiveCalls } from "@/lib/house";
import {
  configuredRelays,
  configuredSiteIdentity,
  loadNostrIndex,
  type NostrIndex,
} from "@/lib/nostr";
import { PUBLIC_SOURCE } from "@/lib/public-source";
import {
  loadSettlementWaits,
  settlementWaitFor,
  type SettlementWaitBook,
} from "@/lib/settlement-wait";
import { defaultDataDir, loadStore, type StoredPrediction } from "@/lib/store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Verify our calls · Bitcoin Up or Down",
  description: "Hashes, Bitcoin timestamps, Nostr posts, and public guess commitments for the 9:00 AM Eastern calls.",
};

function label(direction: string) {
  if (direction === "up") return "Up";
  if (direction === "down") return "Down";
  return "Flat";
}

function odds(probabilityUp: number) {
  return `${Math.round(probabilityUp * 100)}% up`;
}

const HORIZON_LABELS = { "1d": "1 day", "7d": "1 week", "30d": "1 month", "365d": "1 year" } as const;

export default async function ProofPage() {
  const now = new Date();
  let history: StoredPrediction[] = [];
  let stamps: StampIndex = { calls: {}, settlements: {} };
  let nostr: NostrIndex = { pubkey: null, npub: null, calls: {}, settlements: {} };
  let predictions: StoredPrediction[] = [];
  let settlementWaits: SettlementWaitBook = {};
  let error: string | null = null;

  try {
    const store = await ensureDailyJob(now).catch(() => loadStore(defaultDataDir()));
    history = houseLiveCalls(store.predictions).slice().reverse();
    stamps = await loadStampIndex(defaultDataDir());
    predictions = store.predictions;
    settlementWaits = await loadSettlementWaits(defaultDataDir());
    nostr = await loadNostrIndex(defaultDataDir());
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "Could not load proof records";
  }

  const guessBoard = await listGuesses(defaultDataDir(), now, undefined, predictions).catch((caught) => {
    console.error("guess board unavailable", caught);
    return null;
  });
  const window = currentPredictionWindow(now);
  const today = history.find((row) => row.callDate === window.id)?.callDate ?? history[0]?.callDate;
  const siteNostr = configuredSiteIdentity(nostr);
  const nostrRelays = configuredRelays();

  return (
    <main>
      <header className="masthead">
        <h1>Verify our calls</h1>
        <p>
          <Link href="/">Bitcoin Up or Down</Link> · hashes, timestamps, Nostr, and public commitments
        </p>
      </header>

      {error ? <p className="note">Proof records are unavailable right now: {error}</p> : null}

      {Object.values(settlementWaits).map((wait) => (
        <WaitingForPrices key={`${wait.rule}:${wait.at}`} wait={wait} now={now} />
      ))}

      {today ? (
        <section>
          <h2>Today&apos;s files</h2>
          <p className="note">
            <StampLinks date={today} kind="calls" status={stamps.calls[today]?.status} />
          </p>
          <p className="note">
            <NostrLinks date={today} kind="calls" post={nostr.calls[today]} identity={siteNostr} />
          </p>
          <p className="note">
            Canonical JSON: <a href={`/api/attest/calls/${today}`}>/api/attest/calls/{today}</a>
            {" · "}
            Input prices: <a href={`/api/attest/inputs/${today}`}>/api/attest/inputs/{today}</a>
            {" · "}
            Bitcoin proof: <a href={`/api/attest/calls/${today}/proof`}>/api/attest/calls/{today}/proof</a>
            {" · "}
            Nostr event: <a href={`/api/attest/calls/${today}/nostr`}>/api/attest/calls/{today}/nostr</a>
            {" · "}
            Site Nostr log: <a href="/api/attest/nostr">/api/attest/nostr</a>
          </p>
        </section>
      ) : (
        <section>
          <h2>Today&apos;s files</h2>
          <p className="note">
            The next calls are made at 9:00 AM Eastern. Site Nostr log: <a href="/api/attest/nostr">/api/attest/nostr</a>
          </p>
        </section>
      )}

      {history.length > 0 ? (
        <section>
          <h2>Don&apos;t trust, verify</h2>
          <p className="note">
            The button reruns our calls and scores in your browser, checks our signature, and follows the timestamp to a
            Bitcoin block using two public block explorers.
          </p>
          <VerifyButton dates={[...new Set(history.map((row) => row.callDate))]} />
          <p className="note">
            This page is still our code. To check without trusting it, and to ask the exchanges for the prices again, run{" "}
            <code>npm run verify</code> from the <a href={PUBLIC_SOURCE.repo}>public source</a> (MIT licence).
          </p>
        </section>
      ) : null}

      {history.length > 0 ? (
        <section>
          <h2>Call history with proofs</h2>
          <table>
            <thead>
              <tr>
                <th>Day</th>
                <th>Horizon</th>
                <th>Call</th>
                <th>Odds</th>
                <th>Actual</th>
                <th>Result</th>
                <th>Timestamp</th>
                <th>Nostr</th>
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
                    <td>
                      <StampLinks date={row.callDate} kind="calls" status={stamps.calls[row.callDate]?.status} />
                      {row.settledAt ? (
                        <>
                          <br />
                          <StampLinks
                            date={settlementDate(row)}
                            kind="settlements"
                            status={stamps.settlements[settlementDate(row)]?.status}
                          />
                        </>
                      ) : null}
                    </td>
                    <td>
                      <NostrLinks
                        date={row.callDate}
                        kind="calls"
                        post={nostr.calls[row.callDate]}
                        identity={siteNostr}
                        compact
                      />
                      {row.settledAt ? (
                        <>
                          <br />
                          <NostrLinks
                            date={settlementDate(row)}
                            kind="settlements"
                            post={nostr.settlements[settlementDate(row)]}
                            identity={siteNostr}
                            compact
                          />
                        </>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ) : null}

      <TimestampLimits />
      <NostrWitness identity={siteNostr} relays={nostrRelays} />

      <section>
        <h2>Public commitments</h2>
        <p className="note">
          Before the 9:00 AM Eastern lock only the commitment hash is public. After the lock the guess is revealed and
          anyone can hash it and check the commitment.{" "}
          <a href="/api/guesses">GET /api/guesses</a>
        </p>
        {!guessBoard || guessBoard.guesses.length === 0 ? (
          <p className="note">No sealed guesses yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Window</th>
                <th>Horizon</th>
                <th>Key</th>
                <th>Commitment</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {guessBoard.guesses.map((guess) => (
                <tr key={`${guess.windowId}-${guess.horizon}-${guess.pubkey}`}>
                  <td>{guess.windowId}</td>
                  <td>{HORIZON_LABELS[guess.horizon]}</td>
                  <td>
                    <a href={`/profile/${guess.pubkey}`}>
                      <code>{guess.pubkey.slice(0, 12)}</code>
                    </a>
                  </td>
                  <td>
                    <code>{guess.commitment}</code>
                  </td>
                  <td>
                    {guess.revealed ? `${guess.guess}${guess.confidence ? ` (${guess.confidence})` : ""} · ` : ""}
                    {guess.scoredAt
                      ? guess.unrevealed
                        ? "Miss (not revealed)"
                        : guess.hit
                          ? "Hit"
                          : "Miss"
                      : guess.locked
                        ? guess.revealed
                          ? `Locked — settles ${guess.settleAt.slice(0, 10)}`
                          : "Locked — reveal it to count"
                        : "Sealed — locks at 9:00 AM Eastern"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}
