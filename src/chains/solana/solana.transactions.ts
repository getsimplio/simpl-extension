// src/chains/solana/solana.transactions.ts
//
// Solana transaction building (native SOL transfer), status polling and activity
// loading. On-chain amounts are integer lamports (bigint).
//
// SECURITY: the signing secret key (Uint8Array) is passed in by the wallet
// service and used only with the local web3.js signer. It is never logged,
// persisted, or sent to the RPC provider. We do not echo raw signing errors.

import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  sendAndConfirmTransaction,
  type ParsedTransactionMeta,
  type ParsedTransactionWithMeta,
} from "@solana/web3.js";
import {
  getSolanaTransactionExplorerUrl,
  SOL_FEE_RESERVE_LAMPORTS,
  type SolanaChainConfig,
} from "./solana.config";
import { SOLANA_MAINNET_CHAIN_ID } from "../../core/networks/chain-registry";
import { isValidSolanaAddress } from "./solana.address";
import { fetchSolanaPortfolio } from "./solana.portfolio-api";
import { resolveTokenMetadata } from "./solana.tokens";
import {
  resolveHealthySolanaConnection,
  withSolanaRead,
} from "./solana.rpc";
import { normalizeSolanaError, solanaErrorFor } from "./solana.errors";
import type { SolanaActivityItem, SolanaSendResult } from "./solana.types";
import type { TransactionHistoryStatus } from "../../core/transactions/transaction-history.service";

// Binary-safe base64 → bytes (no reliance on a global Buffer polyfill).
function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// --- Broadcast an already-signed serialized Solana transaction --------------
//
// Used by the cross-chain (LI.FI) Solana-source path: the provider supplies a
// serialized transaction, the wallet signs it locally, and we submit the signed
// bytes to a healthy Solana RPC. We deliberately DO NOT rebuild the transaction
// (its blockhash + instructions come from the provider) and we never confirm
// across endpoints (which could double-send). The returned signature is tracked
// as "submitted"; final status comes from the gateway's /status endpoint.
export async function sendRawSolanaTransaction(params: {
  signedTransactionBase64: string;
  config: SolanaChainConfig;
}): Promise<SolanaSendResult> {
  let rawTx: Uint8Array;
  try {
    rawTx = base64ToBytes(params.signedTransactionBase64);
  } catch {
    throw solanaErrorFor(
      "BUILD_TX_FAILED",
      "Could not prepare this route. Try again.",
    );
  }

  const connection = await resolveHealthySolanaConnection(params.config);
  try {
    const signature = await connection.sendRawTransaction(rawTx, {
      maxRetries: 3,
    });
    return { signature };
  } catch (error) {
    throw normalizeSolanaError(error, "BROADCAST_FAILED");
  }
}

// --- Send native SOL -----------------------------------------------------

export type SendSolTransactionParams = {
  fromSecretKey: Uint8Array;
  toAddress: string;
  amountLamports: bigint;
  config: SolanaChainConfig;
};

// Validate, balance-check (leaving lamports for the fee), build a
// SystemProgram.transfer, sign locally and broadcast with confirmation.
// Returns the transaction signature.
//
// The broadcast endpoint is resolved up front via a health probe and then used
// for the WHOLE send — we never retry a broadcast across endpoints, which could
// double-send. Only the up-front read (health probe + balance) is fallback-safe.
export async function sendSolTransaction(
  params: SendSolTransactionParams,
): Promise<SolanaSendResult> {
  const { fromSecretKey, toAddress, amountLamports, config } = params;

  if (!isValidSolanaAddress(toAddress)) {
    throw solanaErrorFor("INVALID_SOLANA_ADDRESS");
  }

  if (amountLamports <= 0n) {
    throw solanaErrorFor("INVALID_AMOUNT");
  }

  let signer: Keypair;
  try {
    signer = Keypair.fromSecretKey(fromSecretKey);
  } catch {
    throw solanaErrorFor("SIGNING_FAILED");
  }

  const recipient = new PublicKey(toAddress);
  // Pick a known-good endpoint (rotates past 403/429/outage) and use it for the
  // whole send so the broadcast is never duplicated across endpoints.
  const connection = await resolveHealthySolanaConnection(config);

  let lamportsBalance: number;
  try {
    lamportsBalance = await connection.getBalance(signer.publicKey);
  } catch (error) {
    throw normalizeSolanaError(error);
  }

  // Keep a small reserve so the network fee is always covered.
  if (BigInt(lamportsBalance) < amountLamports + SOL_FEE_RESERVE_LAMPORTS) {
    throw solanaErrorFor("INSUFFICIENT_BALANCE");
  }

  let transaction: Transaction;
  try {
    transaction = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: signer.publicKey,
        toPubkey: recipient,
        lamports: amountLamports,
      }),
    );
  } catch (error) {
    throw normalizeSolanaError(error, "BUILD_TX_FAILED");
  }

  try {
    const signature = await sendAndConfirmTransaction(
      connection,
      transaction,
      [signer],
      { commitment: "confirmed" },
    );

    return { signature };
  } catch (error) {
    // Never echo the cause — it could embed key material.
    const normalized = normalizeSolanaError(error, "BROADCAST_FAILED");
    throw normalized;
  }
}

// --- Status --------------------------------------------------------------

export async function getSolanaTransactionStatus(
  config: SolanaChainConfig,
  signature: string,
): Promise<TransactionHistoryStatus> {
  try {
    const { value } = await withSolanaRead(config, (connection) =>
      connection.getSignatureStatus(signature, {
        searchTransactionHistory: true,
      }),
    );

    if (!value) {
      // Not yet visible to the node — treat as still pending, not failed.
      return "submitted";
    }

    if (value.err) {
      return "failed";
    }

    if (
      value.confirmationStatus === "confirmed" ||
      value.confirmationStatus === "finalized"
    ) {
      return "confirmed";
    }

    return "submitted";
  } catch {
    return "submitted";
  }
}

// --- Activity ------------------------------------------------------------

function accountKeyToString(key: unknown): string {
  if (key instanceof PublicKey) {
    return key.toBase58();
  }

  const pubkey = (key as { pubkey?: unknown }).pubkey;
  if (pubkey instanceof PublicKey) {
    return pubkey.toBase58();
  }
  if (typeof pubkey === "string") {
    return pubkey;
  }

  return typeof key === "string" ? key : String(key ?? "");
}

// Lamport crumbs are the usual carrier of spam memos on Solana.
const SOL_DUST_LAMPORTS = 10_000n;
// A token transfer can also cost its sender the rent of a new token account
// (0.00204 SOL). That is a cost of the transfer, not a second transfer.
const TOKEN_TX_SOL_NOISE_LAMPORTS = 3_000_000n;

export type SolanaMovement = Pick<
  SolanaActivityItem,
  "direction" | "token" | "amountRaw" | "counterparty"
>;

type TokenBalances = ParsedTransactionMeta["postTokenBalances"];

// Balance change per holder. The other side of a transfer is whoever changed the
// most in the opposite direction.
function toMovement(
  changes: Map<string, bigint>,
  address: string,
  token: SolanaMovement["token"],
): SolanaMovement | null {
  const own = changes.get(address) ?? 0n;
  if (own === 0n) return null;
  let counterparty: string | null = null;
  let largest = 0n;
  for (const [holder, change] of changes) {
    const opposite = own > 0n ? -change : change;
    if (holder !== address && opposite > largest) {
      largest = opposite;
      counterparty = holder;
    }
  }
  return {
    direction: own > 0n ? "incoming" : "outgoing",
    token,
    amountRaw: own > 0n ? own : -own,
    counterparty,
  };
}

// What a confirmed transaction moved in or out of `address`: any number of
// tokens, plus SOL when it is more than fees and rent. Empty for transactions
// that only cost a fee.
export function describeSolanaTransaction(
  tx: ParsedTransactionWithMeta,
  address: string,
): SolanaMovement[] {
  const meta = tx.meta;
  if (!meta || meta.err) return [];

  const mints = new Map<
    string,
    { decimals: number; changes: Map<string, bigint> }
  >();
  const addBalances = (balances: TokenBalances, sign: bigint) => {
    for (const { mint, owner, uiTokenAmount } of balances ?? []) {
      if (!owner) continue;
      const entry = mints.get(mint) ?? {
        decimals: uiTokenAmount.decimals,
        changes: new Map<string, bigint>(),
      };
      mints.set(mint, entry);
      entry.changes.set(
        owner,
        (entry.changes.get(owner) ?? 0n) + sign * BigInt(uiTokenAmount.amount),
      );
    }
  };
  addBalances(meta.postTokenBalances, 1n);
  addBalances(meta.preTokenBalances, -1n);

  const movements: SolanaMovement[] = [];
  for (const [mint, { decimals, changes }] of mints) {
    const movement = toMovement(changes, address, { mint, decimals });
    if (movement) movements.push(movement);
  }

  const lamports = new Map<string, bigint>();
  tx.transaction.message.accountKeys.map(accountKeyToString).forEach((key, i) => {
    let change =
      BigInt(meta.postBalances[i] ?? 0) - BigInt(meta.preBalances[i] ?? 0);
    // The first account pays the fee; that is not part of the transfer.
    if (i === 0) change += BigInt(meta.fee ?? 0);
    lamports.set(key, change);
  });
  const sol = toMovement(lamports, address, null);
  const noise = movements.length > 0 ? TOKEN_TX_SOL_NOISE_LAMPORTS : 0n;
  const minimum =
    sol?.direction === "incoming" && noise === 0n ? SOL_DUST_LAMPORTS : noise;
  if (sol && sol.amountRaw >= minimum) movements.push(sol);

  return movements;
}

// One getTransaction call. web3.js is bypassed on purpose: public nodes refuse
// its batched getParsedTransactions, and it rejects version 1 transactions,
// which mainnet already has. One unreadable transaction yields null, so it can't
// take the rest of the history with it.
async function readTransaction(
  endpoint: string,
  signature: string,
): Promise<ParsedTransactionWithMeta | null> {
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getTransaction",
        params: [
          signature,
          {
            encoding: "jsonParsed",
            commitment: "confirmed",
            maxSupportedTransactionVersion: 1,
          },
        ],
      }),
      signal: AbortSignal.timeout(TRANSACTION_TIMEOUT_MS),
    });
    const body = (await response.json()) as {
      result?: ParsedTransactionWithMeta | null;
    };
    return body.result ?? null;
  } catch {
    return null;
  }
}

const TRANSACTION_TIMEOUT_MS = 8_000;
const TRANSACTION_READERS = 5;
const MAX_TOKEN_ACCOUNTS = 10;

async function readTransactions(
  endpoint: string,
  signatures: string[],
): Promise<Array<ParsedTransactionWithMeta | null>> {
  const out: Array<ParsedTransactionWithMeta | null> = [];
  for (let i = 0; i < signatures.length; i += TRANSACTION_READERS) {
    out.push(
      ...(await Promise.all(
        signatures
          .slice(i, i + TRANSACTION_READERS)
          .map((signature) => readTransaction(endpoint, signature)),
      )),
    );
  }
  return out;
}

// A token sent to the wallet lands on its token account, and the transaction
// does not have to mention the wallet itself. So those accounts are asked too.
// Without them the SOL part of the history still loads.
async function listTokenAccounts(
  config: SolanaChainConfig,
  owner: string,
  customMints: string[],
): Promise<PublicKey[]> {
  if (config.chainId !== SOLANA_MAINNET_CHAIN_ID) return [];
  try {
    const { tokens } = await fetchSolanaPortfolio({
      owner,
      importedMints: customMints,
    });
    return tokens
      .filter(
        ({ mint }) =>
          resolveTokenMetadata(mint).isVerified || customMints.includes(mint),
      )
      .flatMap((token) => token.tokenAccounts ?? [])
      .slice(0, MAX_TOKEN_ACCOUNTS)
      .map((account) => new PublicKey(account));
  } catch {
    return [];
  }
}

// Load recent activity for `address`: the latest signatures of the wallet and
// its token accounts, then each transaction's balance changes. DEX flows show as
// what left and what arrived; swaps made here keep the wallet's own swap row.
export async function loadSolanaActivity(
  config: SolanaChainConfig,
  address: string,
  customMints: string[] = [],
  limit = 15,
): Promise<SolanaActivityItem[]> {
  if (!isValidSolanaAddress(address)) {
    return [];
  }

  const owner = new PublicKey(address);
  const tokenAccounts = await listTokenAccounts(config, address, customMints);

  const { signatures, endpoint } = await withSolanaRead(
    config,
    async (connection) => {
      const pages = await Promise.all(
        [owner, ...tokenAccounts].map((account) =>
          connection.getSignaturesForAddress(account, { limit }),
        ),
      );
      const unique = new Map(
        pages.flat().map((entry) => [entry.signature, entry]),
      );
      return {
        endpoint: connection.rpcEndpoint,
        signatures: [...unique.values()]
          .sort((a, b) => b.slot - a.slot)
          .slice(0, limit),
      };
    },
  );

  const parsedTxs = await readTransactions(
    endpoint,
    signatures.map((entry) => entry.signature),
  );
  if (signatures.length > 0 && parsedTxs.every((tx) => tx === null)) {
    throw normalizeSolanaError(new Error("No Solana transaction could be read"));
  }

  const items: SolanaActivityItem[] = [];

  for (let index = 0; index < signatures.length; index += 1) {
    const sigInfo = signatures[index];
    const tx = parsedTxs[index];
    const explorerUrl = getSolanaTransactionExplorerUrl(
      config,
      sigInfo.signature,
    );

    const confirmed =
      sigInfo.confirmationStatus === "confirmed" ||
      sigInfo.confirmationStatus === "finalized";
    const blockTime = sigInfo.blockTime ?? tx?.blockTime ?? null;

    // Without details there is no direction or amount to state. The wallet's own
    // sends are listed from its local records meanwhile.
    if (!tx?.meta) continue;

    for (const movement of describeSolanaTransaction(tx, address)) {
      items.push({
        ...movement,
        signature: sigInfo.signature,
        feeLamports: BigInt(tx.meta.fee ?? 0),
        confirmed,
        blockTime,
        explorerUrl,
      });
    }
  }

  return items.sort((a, b) => {
    if (a.confirmed !== b.confirmed) {
      return a.confirmed ? 1 : -1; // pending first
    }
    return (b.blockTime ?? 0) - (a.blockTime ?? 0);
  });
}
