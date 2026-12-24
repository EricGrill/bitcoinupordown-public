import { isSettlementStalled, waitingForPricesText, type SettlementWait } from "@/lib/settlement-wait";

export function WaitingForPrices({ wait, now }: { wait: SettlementWait; now: Date }) {
  const stalled = isSettlementStalled(wait, now);
  return (
    <p className="note" role="status">
      <strong>{stalled ? "Price quorum delayed. " : ""}</strong>
      {waitingForPricesText(wait)} Retries continue after the 6-hour deadline. One exchange never decides.
    </p>
  );
}
