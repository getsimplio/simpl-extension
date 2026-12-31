// src/core/nft/nft-safety.ts
//
// Anyone can put an NFT into anyone's wallet, and most unsolicited ones are
// lures: the name or picture sends the victim to a site that asks for a
// signature. This is a plain text check, so it can miss some and be wrong about
// others. It only decides where an item is shown.

const DOMAIN = /(?:https?:\/\/|www\.|\b[a-z0-9-]{2,}\s?\.\s?(?:com|net|org|io|xyz|app|site|top|live|fun|click|online|finance|events?|gifts?|lol|vip|pro|cc|us|me|co|dev|work|info|claims?)\b)/iu;
const LURE =
  /\b(?:claim|airdrop|reward|rewards|voucher|giveaway|redeem|visit|bonus|eligible|mystery box|free mint|notification)\b/iu;

export function looksLikeSpamNft(...labels: Array<string | null | undefined>): boolean {
  return labels.some((label) => {
    if (!label) return false;
    // Look-alike letters and invisible characters are used to dodge filters.
    const text = label.normalize("NFKC").replace(/[\u200B-\u200F\u2060\uFEFF]/gu, "");
    return DOMAIN.test(text) || LURE.test(text) || /\$\s?\d/u.test(text);
  });
}

// Names come from strangers: no control or direction characters, bounded length.
export function cleanNftText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value)
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/gu, "")
    .trim();
  if (!text) return null;
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}
