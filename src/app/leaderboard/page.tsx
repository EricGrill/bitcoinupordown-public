import type { Metadata } from "next";
import Link from "next/link";
import { buildAlgorithmBoard, type HorizonScore } from "@/lib/algorithm-scores";
import { currentPredictionWindow } from "@/lib/clock";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { HORIZONS, type HorizonId } from "@/lib/horizons";
import { WALK_FORWARD_RANGE, WALK_FORWARD_SCORES } from "@/lib/walk-forward-live";
import { CalibrationChart } from "./CalibrationChart";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Algorithm leaderboard · Bitcoin Up or Down",
  description:
    "Live scores and backtest calibration for every 9:00 AM Eastern prediction algorithm, with sample size and the gap to always-up.",
};

function rate(value: number | null) {
  return value == null ? "—" : `${(value * 100).toFixed(1)}%`;
}

function gap(value: number | null) {
  if (value == null) return "—";
  const pct = value * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)} pp`;
}

function ScoreCells({ score }: { score: HorizonScore }) {
  return (
    <>
      <td>{score.sampleSize}</td>
      <td>{rate(score.hitRate)}</td>
      <td>{rate(score.alwaysUp.hitRate)}</td>
      <td>{gap(score.gapToAlwaysUp)}</td>
    </>
  );
}

export default async function LeaderboardPage() {
  const now = new Date();
  const window = currentPredictionWindow(now);
  let error: string | null = null;
  let board = buildAlgorithmBoard({ predictions: [], callDate: window.id });

  try {
    const store = await ensureDailyJob(now);
    board = buildAlgorithmBoard({
      predictions: store.predictions,
      callDate: window.id,
      backtest: WALK_FORWARD_SCORES,
    });
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "Could not load the leaderboard";
  }

  return (
    <main>
      <header className="masthead">
        <h1>Algorithm leaderboard</h1>
        <p>
          <Link href="/">Bitcoin Up or Down</Link> · live scores by horizon
        </p>
      </header>

      {error ? <p className="note">Leaderboard is unavailable right now: {error}</p> : null}

      <section>
        <h2>Today&apos;s calls</h2>
        <p className="note">
          Each entrant sees only data available at 9:00 AM Eastern on {window.id} and publishes a probability for
          every horizon. A changed algorithm gets a new version and starts a new record. Fade the bot is the
          opposite of the house momentum call. Its live record starts at launch. A reversed 1-day backtest would
          sit only slightly above always-up and is probably noise, not a trading edge.
        </p>
        <div className="table-scroll"><table>
          <thead>
            <tr>
              <th>Algorithm</th>
              <th>Version</th>
              {HORIZONS.map((horizon) => (
                <th key={horizon.id}>{horizon.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {board.map((row) => (
              <tr key={row.id}>
                <td>
                  {row.name}
                  <div className="note">{row.id}</div>
                </td>
                <td>{row.version}</td>
                {HORIZONS.map((horizon) => {
                  const call = row.today[horizon.id];
                  return (
                    <td key={horizon.id}>
                      {call ? `${call.predicted} · ${Math.round(call.probabilityUp * 100)}%` : "—"}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table></div>
      </section>

      {HORIZONS.map((horizon) => (
        <section key={horizon.id}>
          <h2>Live scores · {horizon.label}</h2>
          <p className="note">
            Sample size is the settled count. Gap to always-up is this algorithm&apos;s hit rate minus the always-up
            hit rate on the same settled days.
          </p>
          <div className="table-scroll"><table>
            <thead>
              <tr>
                <th>Algorithm</th>
                <th>Sample size</th>
                <th>Hit rate</th>
                <th>Always-up hit rate</th>
                <th>Gap to always-up</th>
              </tr>
            </thead>
            <tbody>
              {board
                .slice()
                .sort((a, b) => (b.live[horizon.id].hitRate ?? -1) - (a.live[horizon.id].hitRate ?? -1))
                .map((row) => (
                  <tr key={row.id}>
                    <td>{row.name}</td>
                    <ScoreCells score={row.live[horizon.id]} />
                  </tr>
                ))}
            </tbody>
          </table></div>
        </section>
      ))}

      <section>
        <h2>Walk-forward backtest</h2>
        <p className="note">
          Train on the past, test on the next period, never the reverse. These numbers use Coinbase daily UTC closes
          and are never mixed with live 9:00 AM scores.
        </p>
        {HORIZONS.map((horizon) => (
          <div key={horizon.id}>
            <h3>{horizon.label}</h3>
            <BacktestTable board={board} horizon={horizon.id} />
          </div>
        ))}
      </section>

      <section>
        <h2>Calibration · Backtest</h2>
        <p className="note">
          When an algorithm says 90% up, how often did Bitcoin actually rise? Each dot summarizes one 10-point
          probability bin. The dashed line is perfect calibration: dots above it mean the algorithm was too
          pessimistic, and dots below it mean it was too confident. Data from {WALK_FORWARD_RANGE.start} through{" "}
          {WALK_FORWARD_RANGE.end}. Backtest only, never mixed with live scores. Algorithms without a saved backtest
          are omitted.
        </p>
        {HORIZONS.map((horizon) => (
          <div className="calibration-horizon" key={horizon.id}>
            <h3>{horizon.label}</h3>
            <div className="calibration-grid">
              {board
                .filter((row) => row.backtest[horizon.id].calibration?.some((bucket) => bucket.sampleSize > 0))
                .map((row) => (
                  <CalibrationChart
                    key={row.id}
                    algorithm={row.name}
                    horizon={horizon.label}
                    score={row.backtest[horizon.id]}
                  />
                ))}
            </div>
          </div>
        ))}
      </section>

      <p className="note">
        JSON: <a href="/api/algorithms">/api/algorithms</a>
      </p>
    </main>
  );
}

function BacktestTable({
  board,
  horizon,
}: {
  board: ReturnType<typeof buildAlgorithmBoard>;
  horizon: HorizonId;
}) {
  return (
    <div className="table-scroll"><table>
      <thead>
        <tr>
          <th>Algorithm</th>
          <th>Sample size</th>
          <th>Hit rate</th>
          <th>Always-up hit rate</th>
          <th>Gap to always-up</th>
        </tr>
      </thead>
      <tbody>
        {board.map((row) => (
          <tr key={row.id}>
            <td>{row.name}</td>
            <ScoreCells score={row.backtest[horizon]} />
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}
