"use client";

import { useSyncExternalStore } from "react";

const STORAGE_KEY = "bitcoinupordown.sinceAmount";
const listeners = new Set<() => void>();

function money(value: number) {
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
}

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function getAmount() {
  return window.localStorage.getItem(STORAGE_KEY) ?? "";
}

function getServerAmount() {
  return "";
}

function setAmount(value: string) {
  if (value.trim() === "") window.localStorage.removeItem(STORAGE_KEY);
  else window.localStorage.setItem(STORAGE_KEY, value);
  emit();
}

export function AmountWorth({ thenPrice, nowPrice }: { thenPrice: number; nowPrice: number }) {
  const amount = useSyncExternalStore(subscribe, getAmount, getServerAmount);
  const dollars = Number(amount);
  const show = amount.trim() !== "" && Number.isFinite(dollars) && dollars >= 0 && thenPrice > 0;
  const worth = show ? dollars * (nowPrice / thenPrice) : null;

  return (
    <section className="since-amount">
      <h2>What would that be worth now?</h2>
      <label>
        Dollar amount
        <input
          type="number"
          min="0"
          step="any"
          inputMode="decimal"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          placeholder="1000"
        />
      </label>
      <p className="note">This amount stays in your browser. It is not put in the URL or sent to the server.</p>
      {worth != null ? (
        <p>
          {money(dollars)} at the close then would be about <strong>{money(worth)}</strong> now.
        </p>
      ) : null}
    </section>
  );
}
