"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { getPublicKey } from "nostr-tools";
import { formatCountdown, msUntilNextLock } from "@/lib/clock";
import { hexToBytes } from "@/lib/guess-protocol";
import { BROWSER_KEY_STORAGE, GUESS_SEALED_EVENT, type RitualView } from "@/lib/ritual";

function storedPubkey(): string | null {
  try {
    const hex = window.localStorage.getItem(BROWSER_KEY_STORAGE);
    if (!hex) return null;
    return getPublicKey(hexToBytes(hex));
  } catch {
    return null;
  }
}

function isIosBrowser(): boolean {
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  return ios && !standalone;
}

let cachedNow = 0;

function nowSnapshot() {
  if (!cachedNow) cachedNow = Date.now();
  return cachedNow;
}

function subscribeToBrowser(onStoreChange: () => void) {
  const emit = () => {
    cachedNow = Date.now();
    onStoreChange();
  };
  window.addEventListener("storage", emit);
  window.addEventListener("focus", emit);
  const tick = window.setInterval(emit, 1000);
  return () => {
    window.removeEventListener("storage", emit);
    window.removeEventListener("focus", emit);
    window.clearInterval(tick);
  };
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

export function RitualPanel({ priceAvailable }: { priceAvailable: boolean }) {
  const now = useSyncExternalStore(subscribeToBrowser, nowSnapshot, () => 0);
  const pubkey = useSyncExternalStore(subscribeToBrowser, storedPubkey, () => null);
  const iosHint = useSyncExternalStore(subscribeToBrowser, isIosBrowser, () => false);
  const [view, setView] = useState<RitualView | null>(null);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushPublicKey, setPushPublicKey] = useState<string | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const params = new URLSearchParams();
      if (pubkey) params.set("pubkey", pubkey);
      if (!priceAvailable) params.set("price", "0");
      const response = await fetch(`/api/ritual?${params.toString()}`);
      const payload = (await response.json()) as RitualView & { error?: string };
      if (!cancelled && response.ok) setView(payload);
    }
    void load();
    const reload = () => void load();
    const refresh = window.setInterval(reload, 60_000);
    window.addEventListener(GUESS_SEALED_EVENT, reload);
    return () => {
      cancelled = true;
      window.removeEventListener(GUESS_SEALED_EVENT, reload);
      window.clearInterval(refresh);
    };
  }, [pubkey, priceAvailable]);

  useEffect(() => {
    let cancelled = false;
    async function loadPush() {
      const response = await fetch("/api/push/config");
      const payload = (await response.json()) as { enabled?: boolean; publicKey?: string | null };
      if (cancelled) return;
      setPushEnabled(Boolean(payload.enabled && payload.publicKey));
      setPushPublicKey(payload.publicKey ?? null);
      if (!payload.enabled || !("serviceWorker" in navigator) || !("PushManager" in window)) return;
      const registration = await navigator.serviceWorker.register("/sw.js");
      const existing = await registration.pushManager.getSubscription();
      if (!cancelled) setSubscribed(Boolean(existing));
    }
    void loadPush().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const countdown = formatCountdown(msUntilNextLock(new Date(now)));
  const guessed = Boolean(view?.guessed);
  const showNotify = pushEnabled && guessed;

  async function enableNotifications() {
    setError(null);
    setNotice(null);
    if (!pubkey || !pushPublicKey) return;
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setError("Notifications stay off until the browser allows them.");
        return;
      }
      const registration = await navigator.serviceWorker.register("/sw.js");
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(pushPublicKey) as BufferSource,
      });
      const json = subscription.toJSON();
      const response = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pubkey,
          subscription: {
            endpoint: json.endpoint,
            expirationTime: json.expirationTime ?? null,
            keys: json.keys,
          },
          reminders: { beforeLock: true, result: true },
        }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Could not save the subscription");
      setSubscribed(true);
      setNotice("Reminders are on. You will get one reminder before the lock and your result after settlement.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not turn notifications on");
    }
  }

  async function disableNotifications() {
    setError(null);
    try {
      const registration = await navigator.serviceWorker.getRegistration("/sw.js");
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await fetch("/api/push/unsubscribe", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        });
        await subscription.unsubscribe();
      }
      setSubscribed(false);
      setNotice("Notifications are off.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not turn notifications off");
    }
  }

  return (
    <section className="ritual">
      <h2>9:00 AM Eastern</h2>
      {view && (view.kind === "hit" || view.kind === "miss" || view.kind === "price-unavailable") ? (
        <p className={`ritual-result ${view.kind === "hit" ? "up" : view.kind === "miss" ? "down" : ""}`}>{view.headline}</p>
      ) : (
        <p className="ritual-result">{view?.headline ?? "Checking today's ritual…"}</p>
      )}
      <p className="ritual-countdown" aria-live="polite">
        {view?.beforeLock === false ? "Next lock in" : "Locks in"} {countdown}
      </p>
      <p className="note">
        {guessed ? "You have guessed for this lock." : "You have not guessed yet."} {view?.detail}
      </p>
      {showNotify ? (
        <div className="guess-actions">
          {subscribed ? (
            <button type="button" onClick={() => void disableNotifications()}>
              Turn notifications off
            </button>
          ) : (
            <button type="button" onClick={() => void enableNotifications()}>
              Remind me before the lock and send my result
            </button>
          )}
        </div>
      ) : null}
      {iosHint && showNotify ? (
        <p className="note">On iPhone, web push works only after you add this site to the Home Screen.</p>
      ) : null}
      {notice ? <p className="note">{notice}</p> : null}
      {error ? <p className="down">{error}</p> : null}
    </section>
  );
}
