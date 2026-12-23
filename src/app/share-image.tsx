import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { OG_HEIGHT, OG_WIDTH, brandedCard, titleSize, type ShareCardModel } from "@/lib/share-card";

const PAPER = "#efe4cc";
const INK = "#231c14";
const MUTED = "#6d5e4b";
const UP = "#1c6b3a";
const DOWN = "#9c2424";
const MAX_CACHED = 50;

const rendered = new Map<string, Promise<ArrayBuffer>>();
let fonts: Promise<[Buffer, Buffer]> | null = null;

function loadFonts() {
  fonts ??= Promise.all([
    readFile(join(process.cwd(), "assets/fonts/libre-caslon-text-latin-400-normal.woff")),
    readFile(join(process.cwd(), "assets/fonts/libre-caslon-text-latin-700-normal.woff")),
  ]);
  return fonts;
}

function toneColor(tone: ShareCardModel["tone"]) {
  if (tone === "up") return UP;
  if (tone === "down") return DOWN;
  if (tone === "flat") return MUTED;
  return INK;
}

async function draw(card: ShareCardModel): Promise<ArrayBuffer> {
  const [regular, bold] = await loadFonts();
  const image = new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          background: PAPER,
          color: INK,
          padding: "48px 72px",
          fontFamily: "Caslon",
        }}
      >
        <div style={{ display: "flex", fontSize: 32, color: MUTED, paddingBottom: 18 }}>{card.kicker}</div>
        <div style={{ display: "flex", height: 4, background: INK }} />
        <div style={{ display: "flex", height: 1, marginTop: 4, background: INK }} />
        <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, justifyContent: "center" }}>
          <div
            style={{
              display: "flex",
              fontSize: titleSize(card.title),
              fontWeight: 700,
              color: toneColor(card.tone),
              lineHeight: 1.05,
            }}
          >
            {card.title}
          </div>
          <div style={{ display: "flex", marginTop: 14, fontSize: 46 }}>{card.detail}</div>
        </div>
        <div style={{ display: "flex", height: 1, background: INK }} />
        <div style={{ display: "flex", paddingTop: 18, fontSize: 28, color: MUTED }}>{card.footer}</div>
      </div>
    ),
    {
      width: OG_WIDTH,
      height: OG_HEIGHT,
      fonts: [
        { name: "Caslon", data: regular, weight: 400, style: "normal" },
        { name: "Caslon", data: bold, weight: 700, style: "normal" },
      ],
    },
  );
  // Reading the body here surfaces drawing errors, which a streamed response would send as a broken image.
  return image.arrayBuffer();
}

/** Drawing is CPU-heavy and production has half a core, so identical cards are drawn once. */
function drawOnce(card: ShareCardModel): Promise<ArrayBuffer> {
  const key = JSON.stringify(card);
  const known = rendered.get(key);
  if (known) return known;
  const image = draw(card);
  rendered.set(key, image);
  image.catch(() => rendered.delete(key));
  if (rendered.size > MAX_CACHED) rendered.delete(rendered.keys().next().value!);
  return image;
}

export async function renderShareImage(card: ShareCardModel): Promise<Response> {
  const body = await drawOnce(card).catch(() => drawOnce(brandedCard()));
  return new Response(body, {
    headers: { "content-type": "image/png", "cache-control": "public, max-age=300" },
  });
}
