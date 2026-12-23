"use client";

import { useState } from "react";
import type { VerifyResult } from "@/lib/verify-core";

const LABELS = { pass: "Pass", fail: "FAIL", wait: "Waiting", note: "Note" } as const;

export function VerifyButton({ dates }: { dates: string[] }) {
  const [date, setDate] = useState(dates[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<VerifyResult | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const { siteSource, verifyDay } = await import("@/lib/verify-core");
      setResult(await verifyDay(siteSource(), date));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The checks could not run");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="verify-box">
      <label>
        Day{" "}
        <select value={date} onChange={(event) => setDate(event.target.value)} disabled={busy}>
          {dates.map((day) => (
            <option key={day}>{day}</option>
          ))}
        </select>
      </label>{" "}
      <button className="share-button" type="button" onClick={() => void run()} disabled={busy}>
        {busy ? "Checking…" : "Verify this"}
      </button>
      <div aria-live="polite">
        {error ? <p className="since-error">The checks could not run: {error}</p> : null}
        {result ? (
          <>
            <p>
              <strong>{result.ok ? `Nothing failed for ${result.date}.` : `Something failed for ${result.date}.`}</strong>
            </p>
            <ul className="verify-results">
              {result.checks.map((row, i) => (
                <li key={i} className={row.status}>
                  <strong>{LABELS[row.status]}</strong> {row.detail}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </div>
  );
}
