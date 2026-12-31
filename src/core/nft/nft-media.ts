// src/core/nft/nft-media.ts
//
// Reads what a creator published about an NFT. Only text fields and picture
// addresses are taken; animations, HTML and external links are ignored.

import {
  fetchJsonWithTimeout,
  normalizeMetadataUri,
  resolveTokenImageUrl,
} from "../tokens/offchain-metadata";
import { cleanNftText } from "./nft-safety";
import type { NftAttribute, NftMedia, WalletNft } from "./nft.types";

const MAX_ATTRIBUTES = 40;
const CACHE_LIMIT = 500;
const JSON_DATA_URI = /^data:application\/json[^,]*,/iu;
// Shown through <img>, where SVG scripts never run.
const IMAGE_DATA_URI = /^data:image\/(?:png|jpe?g|gif|webp|avif|svg\+xml)[;,]/iu;

const cache = new Map<string, Promise<NftMedia | null>>();

function toHttps(url: string): string {
  return url.replace(/^http:\/\//iu, "https://");
}

function decodeBase64(value: string): string {
  const binary = atob(value);
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

export function parseJsonDataUri(uri: string): unknown {
  const header = uri.match(JSON_DATA_URI)?.[0];
  if (!header) return null;
  const body = uri.slice(header.length);
  try {
    if (/;base64,$/iu.test(header)) return JSON.parse(decodeBase64(body));
  } catch {
    return null;
  }
  // Some contracts skip the URL encoding, and a stray "%" then breaks decoding.
  for (const read of [() => decodeURIComponent(body), () => body]) {
    try {
      return JSON.parse(read());
    } catch {
      // Try the text as it is.
    }
  }
  return null;
}

export function nftImageUrls(raw: unknown, baseUrl: string): string[] {
  if (typeof raw !== "string") return [];
  const value = raw.trim();
  if (IMAGE_DATA_URI.test(value)) return [value];
  if (value.startsWith("<svg")) return [`data:image/svg+xml;utf8,${encodeURIComponent(value)}`];
  return resolveTokenImageUrl(value, baseUrl).map(toHttps);
}

function readAttributes(raw: unknown): NftAttribute[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_ATTRIBUTES).flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object") return [];
    const { trait_type: trait, value } = entry as Record<string, unknown>;
    const name = cleanNftText(trait, 60);
    const text = cleanNftText(value, 80);
    return name && text ? [{ name, value: text }] : [];
  });
}

export function parseNftMetadata(json: unknown, baseUrl: string): NftMedia | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const data = json as Record<string, unknown>;
  const image = [data.image, data.image_url, data.imageUrl, data.image_data]
    .map((value) => nftImageUrls(value, baseUrl))
    .find((urls) => urls.length > 0);
  return {
    name: cleanNftText(data.name, 80),
    description: cleanNftText(data.description, 600),
    imageUrls: image ?? [],
    attributes: readAttributes(data.attributes),
  };
}

async function load(uri: string): Promise<NftMedia | null> {
  if (JSON_DATA_URI.test(uri)) return parseNftMetadata(parseJsonDataUri(uri), "");
  const found = await fetchJsonWithTimeout(normalizeMetadataUri(uri).map(toHttps));
  return found ? parseNftMetadata(found.json, found.baseUrl) : null;
}

// Never throws: an NFT whose metadata is gone still shows by its on-chain name.
export function loadNftMedia(nft: WalletNft): Promise<NftMedia | null> {
  if (nft.media || !nft.metadataUri) return Promise.resolve(nft.media);
  const uri = nft.metadataUri;
  const known = cache.get(uri);
  if (known) return known;

  const loading = load(uri).catch(() => null);
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(uri, loading);
  // A failure may be a slow gateway, so the next look tries again.
  void loading.then((media) => {
    if (!media) cache.delete(uri);
  });
  return loading;
}
