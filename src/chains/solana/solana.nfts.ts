// src/chains/solana/solana.nfts.ts
//
// NFTs on Solana. The Simpl gateway lists the wallet's token accounts; a token
// without decimals held as a single unit is shown as an NFT, described by its
// on-chain metadata record. Two newer kinds have no token account and can't be
// found this way: compressed NFTs and Metaplex Core assets.

import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey, type AccountInfo } from "@solana/web3.js";
import { cleanNftText, looksLikeSpamNft } from "../../core/nft/nft-safety";
import { nftId, type NftPage, type WalletNft } from "../../core/nft/nft.types";
import type { SolanaChainConfig } from "./solana.config";
import { fetchSolanaPortfolio } from "./solana.portfolio-api";
import { withSolanaRead } from "./solana.rpc";
import { METAPLEX_METADATA_PROGRAM_ID, deriveMetadataPda } from "./solana.tokens";

// The primary public node refuses larger getMultipleAccounts calls.
const ACCOUNTS_PER_READ = 10;
const MINTS_PER_PAGE = 30;

// Metaplex TokenStandard values.
const NON_FUNGIBLE = 0;
const FUNGIBLE_ASSET = 1;
const PROGRAMMABLE = 4;
const PROGRAMMABLE_EDITION = 5;

export function isNftHolding(token: { decimals: number; amount: string }): boolean {
  return token.decimals === 0 && token.amount === "1";
}

export type MetaplexRecord = {
  name: string;
  uri: string;
  tokenStandard: number | null;
  // Only a collection that confirmed the item counts.
  verifiedCollection: string | null;
  // Rules a programmable NFT must obey when it moves.
  ruleSet: string | null;
};

// Metaplex Metadata account. The tail fields were added over time, so an old
// record may simply end early.
export function parseMetaplexRecord(data: Uint8Array): MetaplexRecord | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = 1 + 32 + 32;
  const bytes = (length: number): Uint8Array => {
    if (offset + length > data.length) throw new Error("out of range");
    offset += length;
    return data.subarray(offset - length, offset);
  };
  const u8 = () => bytes(1)[0];
  const u32 = () => {
    bytes(4);
    return view.getUint32(offset - 4, true);
  };
  const text = () => new TextDecoder().decode(bytes(u32())).replace(/\0/gu, "").trim();
  const key = () => new PublicKey(bytes(32)).toBase58();

  let record: MetaplexRecord;
  try {
    const name = text();
    text(); // symbol
    record = { name, uri: text(), tokenStandard: null, verifiedCollection: null, ruleSet: null };
  } catch {
    return null;
  }
  try {
    bytes(2); // seller fee
    if (u8()) bytes(u32() * 34); // creators
    bytes(2); // sold once, mutable
    if (u8()) u8(); // edition nonce
    record.tokenStandard = u8() ? u8() : null;
    if (u8()) {
      const verified = u8() === 1;
      const collection = key();
      record.verifiedCollection = verified ? collection : null;
    }
    if (u8()) bytes(17); // uses
    if (u8()) bytes(9); // collection details
    if (u8() && u8() === 0 && u8()) record.ruleSet = key();
  } catch {
    // Shorter, older record.
  }
  return record;
}

async function readRecords(
  config: SolanaChainConfig,
  mints: string[],
): Promise<Array<MetaplexRecord | null>> {
  const batches: string[][] = [];
  for (let i = 0; i < mints.length; i += ACCOUNTS_PER_READ) {
    batches.push(mints.slice(i, i + ACCOUNTS_PER_READ));
  }
  const accounts: Array<Array<AccountInfo<Buffer> | null>> = await Promise.all(
    batches.map((batch) => {
      const keys = batch.map((mint) => deriveMetadataPda(new PublicKey(mint)));
      return withSolanaRead(config, (connection) => connection.getMultipleAccountsInfo(keys));
    }),
  );
  return accounts.flat().map((account) =>
    account?.owner.equals(METAPLEX_METADATA_PROGRAM_ID) ? parseMetaplexRecord(account.data) : null,
  );
}

export async function readMetaplexRecord(
  config: SolanaChainConfig,
  mint: string,
): Promise<MetaplexRecord | null> {
  return (await readRecords(config, [mint]))[0];
}

export function toSolanaNft(
  input: { chainId: number; owner: string; mint: string; collection: string | null },
  record: MetaplexRecord | null,
): WalletNft {
  const { chainId, owner, mint } = input;
  const name = cleanNftText(record?.name, 80);
  const collection = cleanNftText(input.collection, 60);
  const programmable =
    record?.tokenStandard === PROGRAMMABLE || record?.tokenStandard === PROGRAMMABLE_EDITION;
  return {
    id: nftId(chainId, mint, null),
    chainId,
    standard: programmable ? "solanaProgrammable" : "solana",
    owner,
    contract: mint,
    tokenId: null,
    name: name ?? `${mint.slice(0, 4)}…${mint.slice(-4)}`,
    collection,
    quantity: "1",
    suspicious:
      !record ||
      looksLikeSpamNft(name, collection) ||
      // A mass-printed item outside any collection is how most lures are made.
      (record.tokenStandard === FUNGIBLE_ASSET && !record.verifiedCollection),
    metadataUri: record?.uri || null,
    media: null,
  };
}

// Token-2022 mints can carry their name and link inside the mint account.
async function readInlineRecords(
  config: SolanaChainConfig,
  mints: string[],
): Promise<Map<string, MetaplexRecord>> {
  const found = new Map<string, MetaplexRecord>();
  for (let i = 0; i < mints.length; i += ACCOUNTS_PER_READ) {
    const batch = mints.slice(i, i + ACCOUNTS_PER_READ);
    const { value } = await withSolanaRead(config, (connection) =>
      connection.getMultipleParsedAccounts(batch.map((mint) => new PublicKey(mint))),
    );
    value.forEach((account, index) => {
      const data = account?.data;
      const extensions: unknown = data && "parsed" in data ? data.parsed?.info?.extensions : null;
      if (!Array.isArray(extensions)) return;
      const state = extensions.find((entry) => entry?.extension === "tokenMetadata")?.state;
      if (typeof state?.name !== "string") return;
      found.set(batch[index], {
        name: state.name,
        uri: typeof state.uri === "string" ? state.uri : "",
        tokenStandard: NON_FUNGIBLE,
        verifiedCollection: null,
        ruleSet: null,
      });
    });
  }
  return found;
}

// Mint lists by owner, so later pages continue the same list.
type ListedMint = { mint: string; token2022: boolean };
const listed = new Map<string, ListedMint[]>();

export async function loadSolanaNftPage(
  config: SolanaChainConfig,
  owner: string,
  cursor: string | null,
): Promise<NftPage> {
  const key = `${config.chainId}:${owner}`;
  let mints = cursor === null ? undefined : listed.get(key);
  if (!mints) {
    const { tokens } = await fetchSolanaPortfolio({ owner, importedMints: [] });
    mints = tokens
      .filter(isNftHolding)
      .map((token) => ({
        mint: token.mint,
        token2022: token.programId === TOKEN_2022_PROGRAM_ID.toBase58(),
      }));
    listed.set(key, mints);
  }

  const start = Number(cursor ?? 0);
  const page = mints.slice(start, start + MINTS_PER_PAGE);
  const records = await readRecords(config, page.map((entry) => entry.mint));
  const inline = await readInlineRecords(
    config,
    page.flatMap((entry, index) => (entry.token2022 && !records[index] ? entry.mint : [])),
  ).catch(() => new Map<string, MetaplexRecord>());

  const collections = [...new Set(records.flatMap((record) => record?.verifiedCollection ?? []))];
  const collectionRecords = await readRecords(config, collections).catch(() => []);
  const collectionNames = new Map(
    collections.map((address, index) => [address, collectionRecords[index]?.name ?? null]),
  );

  const items = page.map(({ mint }, index) => {
    const record = records[index] ?? inline.get(mint) ?? null;
    const collection = record?.verifiedCollection
      ? collectionNames.get(record.verifiedCollection) ?? null
      : null;
    return toSolanaNft({ chainId: config.chainId, owner, mint, collection }, record);
  });
  const next = start + MINTS_PER_PAGE;
  return { items, cursor: next < mints.length ? String(next) : null };
}
