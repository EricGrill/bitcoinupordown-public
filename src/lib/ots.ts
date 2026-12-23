import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const OpenTimestamps = require("opentimestamps/index.js") as typeof import("opentimestamps/index.js");
const { DetachedTimestampFile, Ops, Notary } = OpenTimestamps;

export type OtsInspect = {
  bound: boolean;
  fileDigest: string;
  bitcoinAttested: boolean;
  pending: boolean;
};

function sha256(bytes: Buffer): Buffer {
  return createHash("sha256").update(bytes).digest();
}

function detachedFromDigest(digest: Buffer) {
  return DetachedTimestampFile.fromHash(new Ops.OpSHA256(), Array.from(digest));
}

function detachedFromFile(fileBytes: Buffer) {
  return detachedFromDigest(sha256(fileBytes));
}

function serialize(detached: InstanceType<typeof DetachedTimestampFile>): Buffer {
  return Buffer.from(detached.serializeToBytes());
}

export function inspectOtsProof(proofBytes: Buffer, fileBytes?: Buffer): OtsInspect {
  const detached = DetachedTimestampFile.deserialize(Array.from(proofBytes));
  const digest = Buffer.from(detached.fileDigest()).toString("hex");
  let bitcoinAttested = false;
  let pending = false;
  detached.timestamp.allAttestations().forEach((attestation) => {
    if (attestation instanceof Notary.PendingAttestation) pending = true;
    if (attestation instanceof Notary.BitcoinBlockHeaderAttestation) bitcoinAttested = true;
  });
  const bound = fileBytes == null ? true : sha256(fileBytes).toString("hex") === digest;
  return { bound, fileDigest: digest, bitcoinAttested, pending };
}

export function inspectOtsDigestProof(proofBytes: Buffer, digestHex: string): OtsInspect {
  const info = inspectOtsProof(proofBytes);
  return { ...info, bound: info.fileDigest === digestHex.toLowerCase() };
}

export function verifyOtsBindsFile(fileBytes: Buffer, proofBytes: Buffer): boolean {
  try {
    return inspectOtsProof(proofBytes, fileBytes).bound;
  } catch {
    return false;
  }
}

export async function stampWithOpenTimestamps(
  fileBytes: Buffer,
  options?: { calendars?: string[] },
): Promise<Buffer> {
  const detached = detachedFromFile(fileBytes);
  await OpenTimestamps.stamp(detached, options?.calendars ? { calendars: options.calendars } : undefined);
  const proof = serialize(detached);
  const info = inspectOtsProof(proof, fileBytes);
  if (!info.pending && !info.bitcoinAttested) {
    throw new Error("OpenTimestamps calendars did not accept the stamp");
  }
  return proof;
}

export async function stampDigestWithOpenTimestamps(
  digestHex: string,
  options?: { calendars?: string[] },
): Promise<Buffer> {
  if (!/^[0-9a-f]{64}$/i.test(digestHex)) {
    throw new Error("digest must be a 32-byte hex SHA-256 hash");
  }
  const detached = detachedFromDigest(Buffer.from(digestHex, "hex"));
  await OpenTimestamps.stamp(detached, options?.calendars ? { calendars: options.calendars } : undefined);
  const proof = serialize(detached);
  const info = inspectOtsDigestProof(proof, digestHex);
  if (!info.pending && !info.bitcoinAttested) {
    throw new Error("OpenTimestamps calendars did not accept the stamp");
  }
  return proof;
}

export async function upgradeOpenTimestamps(proofBytes: Buffer): Promise<{ changed: boolean; bytes: Buffer }> {
  const detached = DetachedTimestampFile.deserialize(Array.from(proofBytes));
  const changed = await OpenTimestamps.upgrade(detached);
  return { changed, bytes: serialize(detached) };
}
