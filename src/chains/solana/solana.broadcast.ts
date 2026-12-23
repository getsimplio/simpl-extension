// src/chains/solana/solana.broadcast.ts
//
// Sign once, then deliver those exact bytes until the network either confirms
// them or can no longer accept them.
//
// A Solana signature identifies the transaction, so sending the same signed
// bytes again — also through another endpoint — can never pay twice. Signing a
// SECOND transaction can. So "try again" is only ever suggested once the first
// transaction is proven dead: rejected by simulation, failed on-chain, or past
// its last valid block height without landing. When none of that can be
// established the signature is returned as submitted, for the activity list to
// follow up on.

import { SendTransactionError, type Keypair, type Transaction } from "@solana/web3.js";
import { base58 } from "@scure/base";
import { getSolanaRpcUrls, type SolanaChainConfig } from "./solana.config";
import { createSolanaConnection, withSolanaRead } from "./solana.rpc";
import { SolanaError, solanaErrorFor } from "./solana.errors";
import type { SolanaSendResult } from "./solana.types";

const RESEND_INTERVAL_MS = 2_000;
const SEND_TIMEOUT_MS = 8_000;
// A blockhash lives ~60–90 s; this only bounds the wait if RPC reads keep failing.
const MAX_WAIT_MS = 120_000;

export type OnSubmitted = (hash: string) => void;

type SubmitOutcome =
  | { kind: "accepted" }
  // The node simulated the transaction and refused it: it never hit the network.
  | { kind: "rejected"; error: SolanaError }
  // The endpoint turned the request away without forwarding it.
  | { kind: "refused" }
  // Timeout or broken connection: it may or may not have been forwarded.
  | { kind: "unknown" };

// Classify a sendRawTransaction failure. Only a simulation verdict counts as a
// rejection; anything else stays "unknown".
export function classifySolanaSendError(error: unknown): SubmitOutcome {
  const text = (error instanceof Error ? error.message : String(error ?? ""))
    .toLowerCase();

  if (text.includes("already been processed") || text.includes("alreadyprocessed")) {
    return { kind: "accepted" };
  }
  // A node that is behind doesn't know a fresh blockhash yet, and a blocked or
  // rate-limited endpoint never reads the request: neither is a verdict.
  if (text.includes("blockhash not found") || /\b(401|403|429)\b/.test(text)) {
    return { kind: "refused" };
  }
  const isVerdict =
    error instanceof SendTransactionError || text.includes("simulation failed");
  if (!isVerdict) {
    return { kind: "unknown" };
  }
  if (
    text.includes("insufficient lamports") ||
    text.includes("insufficient funds for rent") ||
    text.includes("insufficient funds for fee") ||
    text.includes("no record of a prior credit")
  ) {
    return { kind: "rejected", error: solanaErrorFor("INSUFFICIENT_SOL_FOR_FEE") };
  }
  return { kind: "rejected", error: solanaErrorFor("TRANSFER_REJECTED") };
}

async function submitOnce(
  config: SolanaChainConfig,
  rawTx: Uint8Array,
  skipPreflight: boolean,
): Promise<SubmitOutcome> {
  let unknown = false;
  for (const url of getSolanaRpcUrls(config)) {
    try {
      const connection = createSolanaConnection(url, { timeoutMs: SEND_TIMEOUT_MS });
      await connection.sendRawTransaction(rawTx, { skipPreflight, maxRetries: 3 });
      return { kind: "accepted" };
    } catch (error) {
      const outcome = classifySolanaSendError(error);
      if (outcome.kind === "accepted") return outcome;
      // Once an endpoint may have forwarded it, a later "no" isn't final.
      if (outcome.kind === "rejected" && !unknown) return outcome;
      if (outcome.kind !== "refused") unknown = true;
    }
  }
  return { kind: unknown ? "unknown" : "refused" };
}

export async function signAndBroadcastSolanaTransaction(params: {
  config: SolanaChainConfig;
  transaction: Transaction;
  signer: Keypair;
  // Called with the signature right before the first broadcast, so the caller
  // can record the transfer even if the popup is closed while it confirms.
  onSubmitted?: OnSubmitted;
}): Promise<SolanaSendResult> {
  const { config, transaction, signer, onSubmitted } = params;

  const { blockhash, lastValidBlockHeight } = await withSolanaRead(
    config,
    (connection) => connection.getLatestBlockhash("confirmed"),
  );

  let rawTx: Uint8Array;
  let signature: string;
  try {
    transaction.feePayer = signer.publicKey;
    transaction.recentBlockhash = blockhash;
    transaction.sign(signer);
    rawTx = transaction.serialize();
    signature = base58.encode(new Uint8Array(transaction.signature!));
  } catch {
    // Never echo the cause — it could embed key material.
    throw solanaErrorFor("SIGNING_FAILED");
  }

  onSubmitted?.(signature);

  // Until an attempt was "accepted" or "unknown" the network can't have the
  // transaction, so a rejection is final and safe to report.
  let mayBeInFlight = false;
  const deadline = Date.now() + MAX_WAIT_MS;

  for (;;) {
    const outcome = await submitOnce(config, rawTx, mayBeInFlight);
    if (outcome.kind === "rejected" && !mayBeInFlight) throw outcome.error;
    if (outcome.kind !== "refused") mayBeInFlight = true;

    await new Promise((resolve) => setTimeout(resolve, RESEND_INTERVAL_MS));

    try {
      // Height first: if the transaction is still missing in a status read that
      // happened AFTER the height passed the limit, it can never land.
      const { height, status } = await withSolanaRead(config, async (connection) => {
        const currentHeight = await connection.getBlockHeight("confirmed");
        const { value } = await connection.getSignatureStatus(signature, {
          searchTransactionHistory: currentHeight > lastValidBlockHeight,
        });
        return { height: currentHeight, status: value };
      });

      if (status?.err) {
        throw solanaErrorFor("TRANSACTION_FAILED");
      }
      if (
        status?.confirmationStatus === "confirmed" ||
        status?.confirmationStatus === "finalized"
      ) {
        return { signature };
      }
      if (!status && height > lastValidBlockHeight) {
        throw solanaErrorFor("TRANSACTION_EXPIRED");
      }
    } catch (error) {
      if (
        error instanceof SolanaError &&
        (error.code === "TRANSACTION_FAILED" || error.code === "TRANSACTION_EXPIRED")
      ) {
        throw error;
      }
      // A failed status read says nothing about the transaction: keep going.
    }

    if (Date.now() > deadline) {
      if (!mayBeInFlight) throw solanaErrorFor("SOLANA_NETWORK_ERROR");
      return { signature };
    }
  }
}
