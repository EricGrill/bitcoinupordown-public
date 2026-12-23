import Link from "next/link";
import { ShareButton } from "@/app/ShareButton";
import { AmountWorth } from "@/app/since/AmountWorth";
import { SinceForm } from "@/app/since/SinceForm";
import { absoluteUrl } from "@/lib/share-card";
import { SINCE_DATA_START, type QuickPicks, type SinceResult } from "@/lib/since";

function money(value: number) {
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
}

function pct(value: number) {
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}

function word(direction: string) {
  if (direction === "up") return "UP";
  if (direction === "down") return "DOWN";
  return "FLAT";
}

export function SinceView({
  date,
  today,
  picks,
  result,
}: {
  date?: string;
  today: string;
  picks: QuickPicks;
  result: SinceResult | null;
}) {
  return (
    <main>
      <header className="masthead">
        <h1>Up or down since…?</h1>
        <p>
          <Link href="/">Bitcoin Up or Down</Link>
        </p>
      </header>

      <section>
        <p className="note">
          Pick a date to see whether Bitcoin is up or down since that day&apos;s UTC close. Each date has its own
          shareable URL.
        </p>
        <SinceForm initialDate={date} minDate={SINCE_DATA_START} maxDate={today} />
        <p className="since-picks">
          Quick picks: <Link href={`/since/${picks.halving}`}>last halving ({picks.halving})</Link>
          {" · "}
          <Link href={`/since/${picks.yearAgo}`}>one year ago ({picks.yearAgo})</Link>
          {picks.ath ? (
            <>
              {" · "}
              <Link href={`/since/${picks.ath}`}>all-time-high daily close ({picks.ath})</Link>
            </>
          ) : null}
        </p>
      </section>

      {result && !result.ok ? (
        <section>
          <p className="since-error">{result.message}</p>
        </section>
      ) : null}

      {result?.ok ? (
        <>
          <section className="since-hero">
            <p className={`since-word ${result.direction}`}>{word(result.direction)}</p>
            <p className={`move ${result.direction}`}>{pct(result.changePct)} since {result.date}</p>
            <p>
              Then: {money(result.thenPrice)} · Now: {money(result.nowPrice)}
            </p>
            <p className="note">{result.sourceNote}</p>
            <ShareButton url={absoluteUrl(`/since/${result.date}`)} title={`Bitcoin is ${word(result.direction)} since ${result.date}`} />
          </section>
          <AmountWorth thenPrice={result.thenPrice} nowPrice={result.nowPrice} />
        </>
      ) : null}

      {!result ? (
        <section>
          <p className="note">
            Past prices are Coinbase BTC-USD daily UTC closes, not the price at the time someone bought.
          </p>
        </section>
      ) : null}
    </main>
  );
}
