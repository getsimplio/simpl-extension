// src/core/tokens/offchain-metadata.ts
//
// Safe reading of off-chain token and NFT metadata: turns ipfs://, ar:// and
// https:// addresses into https candidates and reads the JSON behind them.
// The JSON is written by whoever made the token, so it is only ever read as
// text fields and never executed or trusted.

// IPFS gateways tried in order. The first that returns valid JSON / a loadable
// image wins — important because any single gateway (e.g. nft.storage) can be
// deprecated, rate-limited or down.
const IPFS_GATEWAYS = [
  "https://ipfs.io/ipfs/",
  "https://cloudflare-ipfs.com/ipfs/",
  "https://dweb.link/ipfs/",
  "https://gateway.pinata.cloud/ipfs/",
];

const UNSAFE_URI_SCHEMES = /^(javascript|data|file|blob):/iu;

// Extract the "<cid>/<path>" portion from any IPFS-style URL: ipfs:// , a
// path-style gateway (…/ipfs/<cid>/…), or a subdomain-style gateway
// (https://<cid>.ipfs.<host>/…). Returns null for non-IPFS URLs.
function extractIpfsPath(url: string): string | null {
  const u = url.trim();
  if (u.startsWith("ipfs://")) {
    return u.slice("ipfs://".length).replace(/^ipfs\//u, "");
  }
  const pathStyle = u.match(/^https?:\/\/[^/]+\/ipfs\/(.+)$/iu);
  if (pathStyle) return pathStyle[1];
  const subdomainStyle = u.match(
    /^https?:\/\/([a-z0-9]+)\.ipfs\.[^/]+(\/.*)?$/iu,
  );
  if (subdomainStyle) return `${subdomainStyle[1]}${subdomainStyle[2] ?? ""}`;
  return null;
}

// Gateway candidate URLs for an IPFS "<cid>/<path>".
function getIpfsGatewayCandidates(ipfsPath: string): string[] {
  const clean = ipfsPath.replace(/^\/+/u, "");
  return IPFS_GATEWAYS.map((gateway) => gateway + clean);
}

// Turn a metadata/image URI into an ordered list of safe https candidate URLs:
//   ipfs:// or any IPFS gateway URL → every gateway candidate
//   ar://                           → arweave.net
//   https:// / http://              → as-is (still expanded if it's IPFS)
//   javascript:/data:/file:/blob:   → [] (rejected)
export function normalizeMetadataUri(uri: string): string[] {
  const u = uri.trim();
  if (!u || UNSAFE_URI_SCHEMES.test(u)) return [];

  const ipfsPath = extractIpfsPath(u);
  if (ipfsPath) return getIpfsGatewayCandidates(ipfsPath);

  if (u.startsWith("ar://")) {
    return [`https://arweave.net/${u.slice("ar://".length)}`];
  }
  if (u.startsWith("https://") || u.startsWith("http://")) return [u];
  return [];
}

export type OffChainMetadata = {
  name?: unknown;
  symbol?: unknown;
  image?: unknown;
  image_url?: unknown;
  logoURI?: unknown;
  logo?: unknown;
};

// Fetch the first candidate URL that returns parseable JSON, within a per-try
// timeout. JSON only — no scripts execute; only string fields are read later.
// Returns the JSON plus the URL it came from (to resolve relative image paths).
export async function fetchJsonWithTimeout(
  urls: string[],
  timeoutMs = 6000,
): Promise<{ json: OffChainMetadata; baseUrl: string } | null> {
  for (const url of urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { accept: "application/json" },
      });
      if (!response.ok) continue;
      const json = (await response.json()) as unknown;
      if (json && typeof json === "object") {
        return { json: json as OffChainMetadata, baseUrl: url };
      }
    } catch {
      // Try the next gateway candidate.
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

export function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

// Build ordered, safe candidate URLs for a token image. Handles ipfs/ar/https
// (with gateway fallbacks) and relative paths resolved against the JSON's URL.
export function resolveTokenImageUrl(rawImage: string, baseJsonUrl: string): string[] {
  const image = rawImage.trim();
  if (!image || UNSAFE_URI_SCHEMES.test(image)) return [];

  // Absolute / scheme'd URIs (incl. ipfs:// , ar://) go through the normalizer.
  if (/^[a-z][a-z0-9+.-]*:/iu.test(image)) {
    return normalizeMetadataUri(image);
  }

  // Relative path — resolve against the JSON URL (a safe https base).
  try {
    return [new URL(image, baseJsonUrl).toString()];
  } catch {
    return [];
  }
}
