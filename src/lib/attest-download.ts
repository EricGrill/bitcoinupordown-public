import { NextResponse } from "next/server";
import {
  callsFilePath,
  inputsFilePath,
  isDateId,
  proofPath,
  readAttestBytes,
  settlementFilePath,
} from "./attest.ts";
import { defaultDataDir } from "./store.ts";

export async function downloadAttestFile(
  date: string,
  kind: "calls" | "settlements" | "inputs",
  proof: boolean,
): Promise<NextResponse> {
  if (!isDateId(date)) {
    return NextResponse.json({ error: "Invalid date" }, { status: 400 });
  }
  const pathFor = { calls: callsFilePath, settlements: settlementFilePath, inputs: inputsFilePath }[kind];
  const filePath = pathFor(defaultDataDir(), date);
  const path = proof ? proofPath(filePath) : filePath;
  const bytes = await readAttestBytes(path);
  if (!bytes) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }
  const filename = proof ? `${kind}-${date}.json.ots` : `${kind}-${date}.json`;
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "content-type": proof ? "application/octet-stream" : "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
    },
  });
}
