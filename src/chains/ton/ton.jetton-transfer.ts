// src/chains/ton/ton.jetton-transfer.ts
//
// Pure building blocks of a jetton (TEP-74) transfer: where the sender's jetton
// wallet lives, what the transfer message contains, and what it costs. No
// network access and no key material here; ton.transactions.ts signs and sends.
//
// A jetton balance sits in a separate contract, the holder's "jetton wallet".
// The sender's own wallet asks that contract to transfer, attaching GRAM for
// gas, and the unspent part comes back.
//
// The jetton wallet address is computed locally from the pinned wallet code. The
// gateway also reports one, but pointing a transfer at the wrong contract could
// move a different token, so it is only used as a cross-check.

import { Address, beginCell, contractAddress, type Cell } from "@ton/core";
import type { TrustedJetton } from "./ton.tokens";
import { tonErrorFor } from "./ton.errors";

const OP_JETTON_TRANSFER = 0xf8a7ea5;

// GRAM attached to the transfer. Covers gas, including deploying the recipient's
// jetton wallet on their first receipt; what is left is refunded to the sender.
export const JETTON_ATTACHED_NANO = 50_000_000n; // 0.05
// Fee of the sender's own wallet for the outgoing message, on top of the above.
export const JETTON_WALLET_FEE_NANO = 10_000_000n; // 0.01
// GRAM that must be on the balance to send any jetton.
export const JETTON_FEE_RESERVE_NANO = JETTON_ATTACHED_NANO + JETTON_WALLET_FEE_NANO;

// Smallest forward amount that makes the recipient's wallet emit a transfer
// notification. Exchanges need the notification to see the deposit and comment.
const FORWARD_NANO = 1n;

// Longest comment accepted, in UTF-8 bytes.
export const TON_COMMENT_MAX_BYTES = 200;

// Text comment as a message body (op 0 + text), or null when empty.
export function buildTonComment(comment: string | undefined): Cell | null {
  const text = comment?.trim() ?? "";
  if (text.length === 0) return null;
  if (new TextEncoder().encode(text).length > TON_COMMENT_MAX_BYTES) {
    throw tonErrorFor("TON_COMMENT_TOO_LONG");
  }
  return beginCell().storeUint(0, 32).storeStringTail(text).endCell();
}

// The `owner`'s wallet contract for `jetton`. All trusted jettons store
// (status, balance, owner, master) and keep their code in a library cell
// referenced by hash, so the hash is all that has to be pinned.
export function getJettonWalletAddress(jetton: TrustedJetton, owner: Address): Address {
  const code = beginCell()
    .storeUint(2, 8) // library cell tag
    .storeBuffer(Buffer.from(jetton.walletCodeHash, "hex"), 32)
    .endCell({ exotic: true });
  const data = beginCell()
    .storeUint(0, 4)
    .storeCoins(0)
    .storeAddress(owner)
    .storeAddress(Address.parse(jetton.master))
    .endCell();
  return contractAddress(0, { code, data });
}

// Body of the message to the sender's own jetton wallet.
export function buildJettonTransferBody(params: {
  amount: bigint;
  recipient: Address;
  // Receives the unspent GRAM.
  sender: Address;
  comment?: string;
  queryId?: bigint;
}): Cell {
  const comment = buildTonComment(params.comment);
  return beginCell()
    .storeUint(OP_JETTON_TRANSFER, 32)
    .storeUint(params.queryId ?? 0n, 64)
    .storeCoins(params.amount)
    .storeAddress(params.recipient)
    .storeAddress(params.sender)
    .storeBit(false) // no custom payload
    .storeCoins(FORWARD_NANO)
    .storeMaybeRef(comment)
    .endCell();
}
