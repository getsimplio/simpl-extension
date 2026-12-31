// src/popup/send-errors.ts
//
// Localized text for the coded errors of Solana and TON sends. Codes without an
// entry (and errors without a code) keep their own message.

import type { TranslationKey } from "../i18n";

const KEY_BY_CODE: Record<string, TranslationKey> = {
  // Solana
  INSUFFICIENT_TOKEN_BALANCE: "send.err.insufficientToken",
  INSUFFICIENT_SOL_FOR_FEE: "send.err.solFee",
  INSUFFICIENT_SOL_FOR_ACCOUNT: "send.err.solAccount",
  TOKEN_NOT_FOUND: "send.err.tokenUnknown",
  TOKEN_NOT_TRANSFERABLE: "send.err.tokenRestricted",
  TOKEN_ACCOUNT_FROZEN: "send.err.frozen",
  TOO_MANY_TOKEN_ACCOUNTS: "send.err.tooManyAccounts",
  RECIPIENT_NOT_WALLET: "send.err.notWallet",
  RECIPIENT_FROZEN: "send.err.recipientFrozen",
  RECIPIENT_REQUIRES_MEMO: "send.err.recipientMemo",
  RECIPIENT_IS_SENDER: "send.err.self",
  TRANSFER_REJECTED: "send.err.rejected",
  TRANSACTION_FAILED: "send.err.failed",
  TRANSACTION_EXPIRED: "send.err.expired",
  SOLANA_NETWORK_ERROR: "send.err.network",
  // NFT
  NFT_NOT_FOUND: "nft.err.notFound",
  NFT_NOT_OWNED: "nft.err.notOwned",
  NFT_BAD_RECIPIENT: "nft.err.recipient",
  NFT_BAD_QUANTITY: "nft.err.quantity",
  NFT_TRANSFER_BLOCKED: "nft.err.blocked",
  NFT_LOCKED: "nft.err.locked",
  NFT_NO_GAS: "nft.err.noGas",
  NFT_NETWORK: "send.err.network",
  // TON
  TON_INSUFFICIENT_JETTON_BALANCE: "send.err.insufficientToken",
  TON_INSUFFICIENT_FOR_JETTON_FEE: "send.err.tonFee",
  TON_SEND_UNSUPPORTED: "send.err.tokenUnknown",
  TON_RECIPIENT_NOT_WALLET: "send.err.notWallet",
  TON_TESTNET_ADDRESS: "send.err.testnet",
  TON_COMMENT_TOO_LONG: "send.err.commentTooLong",
  TON_MESSAGE_EXPIRED: "send.err.expired",
  TON_SEND_UNCONFIRMED: "send.err.unconfirmed",
  TON_PROVIDER_UNAVAILABLE: "send.err.network",
  TON_SEQNO_FETCH_FAILED: "send.err.network",
  TON_JETTON_FETCH_FAILED: "send.err.network",
};

export function hasSendErrorMessage(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code in KEY_BY_CODE;
}

export function getSendErrorMessage(
  error: unknown,
  t: (key: TranslationKey) => string,
): string {
  const code = (error as { code?: unknown } | null)?.code;
  const key = typeof code === "string" ? KEY_BY_CODE[code] : undefined;
  if (key) return t(key);
  return error instanceof Error ? error.message : String(error);
}

// The transfer may still go through: its history row must stay pending.
export function isUnconfirmedSend(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "TON_SEND_UNCONFIRMED";
}
