// src/core/transactions/incoming-transfers.service.ts
//
// Transfers received on Ethereum, BNB Chain, Base and TRON, read from the Simpl
// API (`/v1/evm/history`, `/v1/tron/history`). A plain RPC node cannot answer
// "what arrived at this address", and indexer keys must not ship in the client.
//
// Only the public address is sent. The API's token names are never trusted: a
// row is shown only for the native coin or a token this wallet already lists
// (built in or added by the user), under the wallet's own symbol and decimals.

import { formatUnits } from "ethers";
import {
  BASE_CHAIN_ID,
  BNB_SMART_CHAIN_ID,
  ETHEREUM_MAINNET_CHAIN_ID,
  TRON_MAINNET_CHAIN_ID,
  getRequiredChainById,
} from "../networks/chain-registry";
import { getTronTransactionExplorerUrl } from "../../chains/tron/tron.config";
import { TRON_TOKENS } from "../../chains/tron/tron.tokens";
import { simplMarketApi } from "../prices/simpl-market-api.service";
import { customTokenService } from "../tokens/custom-token.service";
import { getRegisteredTokensByChainId } from "../tokens/token-registry";
import type { TransactionHistoryItem } from "./transaction-history.service";

const EVM_HISTORY_CHAINS: ReadonlySet<number> = new Set([
  ETHEREUM_MAINNET_CHAIN_ID,
  BNB_SMART_CHAIN_ID,
  BASE_CHAIN_ID,
]);

const TIMEOUT_MS = 12_000;
const LIMIT = 25;

export function hasIncomingHistory(chainId: number): boolean {
  return chainId === TRON_MAINNET_CHAIN_ID || EVM_HISTORY_CHAINS.has(chainId);
}

type Token = { symbol: string; name: string; decimals: number };

// The wallet's own record of an asset, or null when the wallet does not list it.
function findToken(chainId: number, tokenAddress: string | null): Token | null {
  if (chainId === TRON_MAINNET_CHAIN_ID) {
    return (
      TRON_TOKENS.find((token) => token.contractAddress === tokenAddress) ?? null
    );
  }

  if (tokenAddress === null) {
    const { nativeCurrency } = getRequiredChainById(chainId);
    return nativeCurrency;
  }

  const wanted = tokenAddress.toLowerCase();
  return (
    [
      ...getRegisteredTokensByChainId(chainId),
      ...customTokenService.getTokensByChainId(chainId),
    ].find((token) => token.address.toLowerCase() === wanted) ?? null
  );
}

// Map one API row to a history row, or null when it is malformed or not ours to
// show. Exported for the checks.
export function mapIncomingTransfer(
  chainId: number,
  address: string,
  raw: unknown,
): TransactionHistoryItem | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;

  if (
    row.direction !== "in" ||
    typeof row.hash !== "string" ||
    !/^(0x)?[0-9a-fA-F]{64}$/.test(row.hash) ||
    typeof row.amountRaw !== "string" ||
    !/^\d{1,78}$/.test(row.amountRaw) ||
    typeof row.timestamp !== "number" ||
    !(row.timestamp > 0 && row.timestamp < 1e11)
  ) {
    return null;
  }

  const tokenAddress =
    typeof row.tokenAddress === "string" ? row.tokenAddress : null;
  const token = findToken(chainId, tokenAddress);
  if (!token) return null;

  const isTron = chainId === TRON_MAINNET_CHAIN_ID;
  const chain = getRequiredChainById(chainId);
  const createdAt = new Date(row.timestamp * 1000).toISOString();

  return {
    id: `${chainId}:${row.hash.toLowerCase()}`,
    hash: row.hash,
    chainId,
    chainName: chain.name,
    direction: "receive",
    status: "confirmed",
    assetType: tokenAddress === null ? "native" : isTron ? "trc20" : "erc20",
    assetSymbol: token.symbol,
    assetName: token.name,
    contractAddress: tokenAddress,
    amount: formatUnits(row.amountRaw, token.decimals).replace(/\.0$/, ""),
    // No sender (e.g. a block reward) reads as "from yourself", which the rows
    // take as "sender unknown" and leave out.
    fromAddress: typeof row.from === "string" ? row.from : address,
    toAddress: address,
    explorerUrl: isTron
      ? getTronTransactionExplorerUrl(row.hash)
      : `${chain.blockExplorerUrl}/tx/${row.hash}`,
    createdAt,
    updatedAt: createdAt,
  };
}

// Throws on any failure: the caller keeps the local history, and a failed read
// must never be mistaken for "nothing arrived".
export async function fetchIncomingTransfers(
  chainId: number,
  address: string,
): Promise<TransactionHistoryItem[]> {
  if (!hasIncomingHistory(chainId)) return [];

  const query = new URLSearchParams({ address, limit: String(LIMIT) });
  let path = "/v1/tron/history";
  if (chainId !== TRON_MAINNET_CHAIN_ID) {
    path = "/v1/evm/history";
    query.set("chainId", String(chainId));
  }

  const response = await fetch(`${simplMarketApi.baseUrl}${path}?${query}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Transfer history: ${response.status}`);

  const body = (await response.json()) as { items?: unknown };
  if (!Array.isArray(body?.items)) throw new Error("Transfer history: bad answer");

  return body.items
    .map((row) => mapIncomingTransfer(chainId, address, row))
    .filter((item): item is TransactionHistoryItem => item !== null);
}
