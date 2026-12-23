/** Reads an OpenTimestamps proof and replays it, in Node or a browser, without trusting any library or server. */

const MAGIC = [
  0x00, 0x4f, 0x70, 0x65, 0x6e, 0x54, 0x69, 0x6d, 0x65, 0x73, 0x74, 0x61, 0x6d, 0x70, 0x73, 0x00, 0x00, 0x50, 0x72,
  0x6f, 0x6f, 0x66, 0x00, 0xbf, 0x89, 0xe2, 0xe8, 0x84, 0xe8, 0x92, 0x94,
];
const BITCOIN = "0588960d73d71901";
const PENDING = "83dfe30d2ef90c8e";

export type OtsProof = {
  fileDigest: string;
  /** For each Bitcoin block named by the proof, the Merkle root the file's hash leads to. */
  bitcoin: Array<{ height: number; merkleRoot: string }>;
  pending: number;
};

export function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice()));
}

function join(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

class Reader {
  private at = 0;
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  take(length: number): Uint8Array {
    if (this.at + length > this.bytes.length) throw new Error("the proof file is cut short");
    this.at += length;
    return this.bytes.slice(this.at - length, this.at);
  }

  byte(): number {
    return this.take(1)[0];
  }

  varuint(): number {
    let value = 0;
    for (let shift = 0; shift < 49; shift += 7) {
      const byte = this.byte();
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
    throw new Error("the proof file holds a number that is too large");
  }

  varbytes(): Uint8Array {
    const length = this.varuint();
    if (length > 8192) throw new Error("the proof file holds a value that is too long");
    return this.take(length);
  }

  get done(): boolean {
    return this.at === this.bytes.length;
  }
}

export async function readOtsProof(bytes: Uint8Array): Promise<OtsProof> {
  const reader = new Reader(bytes);
  if (toHex(reader.take(MAGIC.length)) !== toHex(Uint8Array.from(MAGIC))) throw new Error("not an OpenTimestamps proof");
  if (reader.varuint() !== 1) throw new Error("unknown OpenTimestamps version");
  if (reader.byte() !== 0x08) throw new Error("the proof does not start from a SHA-256 hash");
  const digest = reader.take(32);
  const proof: OtsProof = { fileDigest: toHex(digest), bitcoin: [], pending: 0 };

  const step = async (tag: number, message: Uint8Array, depth: number): Promise<void> => {
    if (tag === 0x00) {
      const kind = toHex(reader.take(8));
      const payload = new Reader(reader.varbytes());
      if (kind === BITCOIN) {
        if (message.length !== 32) throw new Error("the proof does not end in a Merkle root");
        // Block explorers print the root with its bytes reversed.
        proof.bitcoin.push({ height: payload.varuint(), merkleRoot: toHex(message.slice().reverse()) });
      } else if (kind === PENDING) proof.pending += 1;
      return;
    }
    let next: Uint8Array;
    if (tag === 0xf0) next = join(message, reader.varbytes());
    else if (tag === 0xf1) next = join(reader.varbytes(), message);
    else if (tag === 0x08) next = await sha256(message);
    else throw new Error(`the proof uses an unsupported step 0x${tag.toString(16)}`);
    await timestamp(next, depth + 1);
  };

  const timestamp = async (message: Uint8Array, depth: number): Promise<void> => {
    if (depth > 512) throw new Error("the proof file is nested too deeply");
    let tag = reader.byte();
    while (tag === 0xff) {
      await step(reader.byte(), message, depth);
      tag = reader.byte();
    }
    await step(tag, message, depth);
  };

  await timestamp(digest, 0);
  if (!reader.done) throw new Error("the proof file has extra data at the end");
  return proof;
}

export type BlockHeader = { merkleRoot: string; time: number; sources: string[] };

const EXPLORERS = ["https://blockstream.info/api", "https://mempool.space/api"];

/** Ask two independent block explorers. They must agree; one is enough if the other is down. */
export async function fetchBlockHeader(height: number): Promise<BlockHeader | null> {
  const get = async (url: string) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`${url} returned ${response.status}`);
    return response;
  };
  const answers = await Promise.allSettled(
    EXPLORERS.map(async (base) => {
      const hash = (await (await get(`${base}/block-height/${height}`)).text()).trim();
      const block = (await (await get(`${base}/block/${hash}`)).json()) as { merkle_root: string; timestamp: number };
      return { merkleRoot: block.merkle_root, time: block.timestamp, source: new URL(base).host };
    }),
  );
  const blocks = answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : []));
  if (blocks.length === 0) return null;
  if (blocks.some((block) => block.merkleRoot !== blocks[0].merkleRoot)) {
    throw new Error(`block explorers disagree about block ${height}`);
  }
  return { merkleRoot: blocks[0].merkleRoot, time: blocks[0].time, sources: blocks.map((block) => block.source) };
}
