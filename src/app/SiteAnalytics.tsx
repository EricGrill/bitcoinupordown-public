"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { analyticsLocation } from "@/lib/analytics";

declare global {
  interface Window {
    dataLayer?: unknown[];
  }
}

const CONSENT_KEY = "bitcoinupordown.analytics-consent.v1";
type Choice = "accepted" | "declined";
type Consent = Choice | "checking" | "required" | "optional";

function readChoice(): Choice | null {
  try {
    const value = localStorage.getItem(CONSENT_KEY);
    return value === "accepted" || value === "declined" ? value : null;
  } catch { return null; }
}

function disableGoogle(id: string) {
  // Google's opt-out flag also stops an already downloaded gtag script.
  const frame = document.querySelector<HTMLIFrameElement>("#analytics-frame");
  if (frame?.contentWindow) Object.assign(frame.contentWindow, { [`ga-disable-${id}`]: true });
  for (const entry of document.cookie.split(";")) {
    const name = entry.trim().split("=")[0];
    if (name !== "_ga" && !name.startsWith("_ga_")) continue;
    const expired = `${name}=; Max-Age=0; Path=/`;
    document.cookie = expired;
    // GA's default domain is the highest available parent domain.
    const labels = location.hostname.split(".");
    for (let i = 0; i < labels.length - 1; i++) {
      document.cookie = `${expired}; Domain=${labels.slice(i).join(".")}`;
    }
  }
}

async function resolveConsent(signal: AbortSignal): Promise<Consent> {
  const saved = readChoice();
  if (saved) return saved;
  try {
    const response = await fetch("/api/analytics-consent", {
      cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal,
    });
    if (response.ok) {
      const result = await response.json();
      if (result.required === false) return readChoice() ?? "optional";
    }
  } catch { /* Network failure is treated like an unknown location. */ }
  return readChoice() ?? "required";
}

/** Google Analytics is mounted only after the consent gate. */
export function SiteAnalytics({ googleAnalyticsId }: { googleAnalyticsId?: string }) {
  const [consent, setConsent] = useState<Consent>("checking");
  const [editing, setEditing] = useState(false);
  const allowed = consent === "accepted" || consent === "optional";

  useEffect(() => {
    if (!googleAnalyticsId) return;
    const controller = new AbortController();
    let active = true;
    const timeout = window.setTimeout(() => controller.abort(), 5000);
    void resolveConsent(controller.signal).then((result) => {
      if (!active) return;
      if (result === "declined" || result === "required") disableGoogle(googleAnalyticsId);
      setConsent(result);
    }).finally(() => window.clearTimeout(timeout));
    return () => { active = false; controller.abort(); window.clearTimeout(timeout); };
  }, [googleAnalyticsId]);

  useEffect(() => {
    if (!googleAnalyticsId) return;
    function syncChoice(event: StorageEvent) {
      if (event.key === CONSENT_KEY && event.newValue === "declined") {
        disableGoogle(googleAnalyticsId!);
        setConsent("declined");
        setEditing(false);
        // A loaded script cannot be unloaded by React. Restart with no script.
        if (allowed) location.reload();
      }
    }
    window.addEventListener("storage", syncChoice);
    return () => window.removeEventListener("storage", syncChoice);
  }, [googleAnalyticsId, allowed]);

  function choose(choice: Choice) {
    if (!googleAnalyticsId) return;
    let saved = false;
    try { localStorage.setItem(CONSENT_KEY, choice); saved = true; } catch { /* Browser storage unavailable. */ }
    if (choice === "declined") disableGoogle(googleAnalyticsId);
    setConsent(choice);
    setEditing(false);
    if (choice === "declined" && allowed && saved) location.reload();
  }

  if (!googleAnalyticsId) return null;
  return (
    <footer className="analytics">
      <button type="button" className="analytics-settings" onClick={() => setEditing(true)} disabled={consent === "checking"}>
        Analytics settings
      </button>
      <small>IP geolocation by <a href="https://db-ip.com/" rel="noreferrer">DB-IP</a></small>
      {(consent === "required" || editing) && (
        <section className="analytics-consent" aria-label="Analytics cookies">
          <p>May we use Google Analytics cookies to understand which pages people visit? You can use the whole site either way.</p>
          <div className="analytics-choices">
            <button type="button" onClick={() => choose("accepted")}>Accept</button>
            <button type="button" onClick={() => choose("declined")}>Decline</button>
          </div>
        </section>
      )}
      {allowed && <GoogleAnalytics id={googleAnalyticsId} />}
    </footer>
  );
}

// Enhanced measurement reads search terms and links directly from the document,
// even with a sanitized page_location. Give it a blank, query-free document
// with no referrer or history changes, and pass only our own page metadata.
function GoogleAnalytics({ id }: { id: string }) {
  const pathname = usePathname();
  const [frame, setFrame] = useState<Window | null>(null);
  const previous = useRef<string | null>(null);

  useEffect(() => {
    if (!frame || previous.current === pathname) return;
    const layer = (frame.dataLayer ??= []);
    const gtag: (...args: unknown[]) => void = function () {
      // gtag.js expects arguments objects, not arrays.
      // eslint-disable-next-line prefer-rest-params
      layer.push(arguments);
    };
    const page = {
      page_location: analyticsLocation(pathname),
      page_referrer: previous.current ? analyticsLocation(previous.current) : "",
      page_title: "Bitcoin Up or Down",
    };
    // Set defaults before loading the tag, including for automatic engagement hits.
    const options = {
      send_page_view: false,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
    };
    gtag("set", { ...page, ...options });
    if (!previous.current) {
      gtag("js", new Date());
      gtag("config", id, options);
      const script = frame.document.createElement("script");
      script.src = `https://www.googletagmanager.com/gtag/js?id=${id}`;
      frame.document.head.append(script);
    }
    gtag("event", "page_view", { ...page, send_to: id });
    previous.current = pathname;
  }, [frame, id, pathname]);

  return (
    <iframe
      hidden
      id="analytics-frame"
      title="Analytics"
      referrerPolicy="no-referrer"
      src="/analytics.html"
      onLoad={(event) => setFrame(event.currentTarget.contentWindow)}
    />
  );
}
