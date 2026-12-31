// src/core/nft/nft.service.ts
//
// One way to list NFTs for every network that has them.

import { getSolanaConfigByChainId } from "../../chains/solana/solana.config";
import { loadSolanaNftPage } from "../../chains/solana/solana.nfts";
import { getTonConfigByChainId } from "../../chains/ton/ton.config";
import { loadTonNftPage } from "../../chains/ton/ton.nfts";
import { getChainFamily } from "../networks/chain-registry";
import { readSavedNft } from "./evm-nft";
import { nftStore } from "./nft-store";
import type { NftPage } from "./nft.types";

// Just-sent items stay out of the list while indexers and nodes catch up.
const SENT_GRACE_MS = 5 * 60_000;
const sent = new Map<string, number>();

export function markNftSent(id: string): void {
  sent.set(id, Date.now());
}

function isJustSent(id: string): boolean {
  return Date.now() - (sent.get(id) ?? 0) < SENT_GRACE_MS;
}

async function loadEvmPage(chainId: number, owner: string): Promise<NftPage> {
  const saved = nftStore.listSaved(chainId, owner);
  const results = await Promise.allSettled(saved.map((entry) => readSavedNft(entry, owner)));
  const failed = results.find((result) => result.status === "rejected");
  const items = results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
  if (failed && items.length === 0) throw failed.reason;
  // A whole contract and one of its tokens may both be saved.
  return { items: [...new Map(items.map((item) => [item.id, item])).values()], cursor: null };
}

export async function loadNftPage(input: {
  chainId: number;
  owner: string;
  cursor: string | null;
}): Promise<NftPage> {
  const { chainId, owner, cursor } = input;
  const family = getChainFamily(chainId);
  let page: NftPage = { items: [], cursor: null };
  if (family === "evm") {
    page = await loadEvmPage(chainId, owner);
  } else if (family === "solana") {
    const config = getSolanaConfigByChainId(chainId);
    if (config) page = await loadSolanaNftPage(config, owner, cursor);
  } else if (family === "ton") {
    const config = getTonConfigByChainId(chainId);
    if (config) page = await loadTonNftPage(config, owner, cursor);
  }
  return { ...page, items: page.items.filter((item) => !isJustSent(item.id)) };
}
