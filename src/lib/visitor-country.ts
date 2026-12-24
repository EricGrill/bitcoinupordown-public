import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { Reader, type CountryResponse } from "mmdb-lib";

let database: Reader<CountryResponse> | null | undefined;

function openDatabase(): Reader<CountryResponse> | null {
  if (database !== undefined) return database;
  try {
    database = new Reader<CountryResponse>(
      gunzipSync(readFileSync(path.join(process.cwd(), "assets/dbip/dbip-country-lite.mmdb.gz"))),
    );
  } catch (error) {
    // Every visitor is then asked for consent, so say why in the server log.
    console.error("Country database unavailable", error);
    database = null;
  }
  return database;
}

/**
 * The visitor's ISO country code, or null when unknown. The address is looked up
 * in a bundled database, so it is not stored or sent anywhere.
 *
 * Only the last X-Forwarded-For entry is used: our own proxy (Traefik) writes it,
 * while anything before it could have been supplied by the client.
 */
export function visitorCountry(headers: Headers): string | null {
  const address = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  if (!address || !isIP(address)) return null;
  return openDatabase()?.get(address)?.country?.iso_code ?? null;
}
