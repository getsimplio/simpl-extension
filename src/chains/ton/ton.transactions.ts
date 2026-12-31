// src/chains/ton/ton.transactions.ts
//
// Native Toncoin and jetton sends: wallet-state read, transfer build/sign, broadcast and
// confirmation. TON wallets are SMART CONTRACTS, so a "send" is an external-in
// message to the sender's own wallet contract carrying one internal transfer.
// We build and sign it with the SAME audited @ton SDK WalletContractV4 used for
// address derivation (no hand-rolled contract code BoC), then broadcast the
// serialized message via the centralized TON API client (Simpl gateway
// `POST /v1/ton/send-boc`). The gateway fronts the upstream broadcast provider
// server-side; no provider key ships in this bundle and the gateway only ever
// receives the already-signed BOC.
//
// Fees: TON has no cheap exact pre-flight fee estimate without full emulation,
// so we DON'T guess a precise number — we keep a conservative fee RESERVE
// (TON_FEE_RESERVE_NANO) free in the wallet and surface it as the estimated
// (max) network fee. The actual fee is paid from the wallet balance
// (PAY_GAS_SEPARATELY), never carved out of the sent amount.
//
// SECURITY: the signing secret key is passed in by the wallet service, used only
// with the local SDK signer, and never logged, persisted or sent to any API.

import {
  Address,
  beginCell,
  external,
  internal,
  storeMessage,
  SendMode,
  type MessageRelaxed,
} from "@ton/core";
import type { KeyPair } from "@ton/crypto";
import { WalletContractV4 } from "@ton/ton";
import {
  getTonAddressExplorerUrl,
  type TonChainConfig,
} from "./ton.config";
import {
  JETTON_ATTACHED_NANO,
  JETTON_FEE_RESERVE_NANO,
  buildJettonTransferBody,
  buildTonComment,
  getJettonWalletAddress,
} from "./ton.jetton-transfer";
import { NFT_ATTACHED_NANO, NFT_FEE_RESERVE_NANO, buildNftTransferBody } from "./ton.nfts";
import { toTonMessage, tonOutflow, type TonDappMessage } from "./ton.connect";
import { buildTonSwapMessage, tonSwapGasNeeded, type TonSwapOrder } from "./ton.swap";
import { getTonJettonBalances } from "./ton.jettons";
import type { TrustedJetton } from "./ton.tokens";
import { isValidTonAddress } from "./ton.address";
import { TonError, normalizeTonError, tonErrorFor } from "./ton.errors";
import { mapTonAccountState } from "./ton.balance";
import { tonApiClient, type TonTxStatusDto } from "../../core/ton/tonApiClient";
import type { TonAccountState } from "./ton.types";
import type { TransactionHistoryStatus } from "../../core/transactions/transaction-history.service";

// Conservative network-fee reserve kept free in the wallet on every send. A
// simple v4 transfer costs well under this (~0.005–0.01 TON, a bit more for the
// first deploy + forwarding); 0.05 TON is a safe upper bound for the MVP and is
// shown to the user as the estimated (max) fee.
export const TON_FEE_RESERVE_NANO = 50_000_000n; // 0.05 TON

// --- Wallet state (balance + deployment + seqno) -------------------------

export type TonWalletInformation = {
  balanceNano: bigint;
  state: TonAccountState;
  // Contract seqno; 0 for a not-yet-deployed (uninit/nonexist) wallet.
  seqno: number;
  deployed: boolean;
};

// Read balance + deployment state + seqno in one gateway call (via the
// centralized client). Used for the send pre-flight (balance/fee checks and the
// seqno the transfer is signed for). No key ships in this bundle.
export async function getTonWalletInformation(
  address: string,
  config: TonChainConfig,
): Promise<TonWalletInformation> {
  const payload = await tonApiClient.getWalletInfo(config, address);

  let balanceNano: bigint;
  try {
    balanceNano = BigInt(payload.balanceNano ?? 0);
  } catch {
    balanceNano = 0n;
  }
  if (balanceNano < 0n) balanceNano = 0n;

  const state = mapTonAccountState(payload.state, balanceNano);
  const deployed = payload.isActive === true || state === "active";

  // A deployed wallet always has a seqno. Signing with a guessed one would only
  // produce a message the network drops.
  if (deployed && !Number.isInteger(payload.seqno)) {
    throw tonErrorFor("TON_SEQNO_FETCH_FAILED");
  }

  return {
    balanceNano,
    state,
    seqno: Number.isInteger(payload.seqno) ? (payload.seqno as number) : 0,
    // A deployed wallet contract is the "active" state; the gateway also
    // surfaces an explicit isActive flag.
    deployed,
  };
}

// --- Amount / balance guard (pure, testable) -----------------------------

// Throw a coded error when `amountNano` can't be sent from `balanceNano` while
// keeping the fee reserve free. Order matters: invalid amount → over balance →
// no room for fee. Pure so it can be unit-tested without the network.
export function assertTonSendAmount(
  balanceNano: bigint,
  amountNano: bigint,
): void {
  if (amountNano <= 0n) {
    throw tonErrorFor("TON_INVALID_AMOUNT");
  }
  if (amountNano > balanceNano) {
    throw tonErrorFor("TON_INSUFFICIENT_BALANCE");
  }
  if (amountNano + TON_FEE_RESERVE_NANO > balanceNano) {
    throw tonErrorFor("TON_INSUFFICIENT_BALANCE_FOR_FEE");
  }
}

// --- Send native TON -----------------------------------------------------

// How long a signed message stays valid. The wallet contract refuses it later.
const MESSAGE_TTL_SECONDS = 60;
// Extra wait after expiry for the last blocks to show up in the gateway.
const EXPIRY_GRACE_MS = 15_000;
const SEQNO_POLL_MS = 2_500;

type TonSignBase = {
  config: TonChainConfig;
  // Signing material from the wallet service (service-layer only).
  keyPair: KeyPair;
  // Sender wallet address (user-friendly), for the explorer link + sanity check.
  fromAddress: string;
  // Called with the message hash right before the broadcast, so the caller can
  // record the transfer even if the popup is closed while it is processed.
  onSubmitted?: (hash: string) => void;
};

type TonSendBase = TonSignBase & {
  toAddress: string;
  // Text comment for the recipient. Exchanges use it to credit the deposit.
  comment?: string;
};

export type SendNativeTonParams = TonSendBase & { amountNano: bigint };

export type SendJettonParams = TonSendBase & {
  jetton: TrustedJetton;
  // Integer base units of the jetton.
  amount: bigint;
};

export type SendNativeTonResult = {
  // External-message hash (hex), used as the activity row id + reconciliation key.
  hash: string;
  explorerUrl: string | null;
};

// Resolve the recipient Address and the bounce flag. A user-friendly address
// encodes the sender's intent (EQ = bounceable, UQ = non-bounceable); we respect
// it. Raw addresses default to non-bounceable so funds aren't returned when the
// recipient wallet isn't deployed yet. Testnet-only addresses are refused.
export function resolveRecipient(toAddress: string): { address: Address; bounce: boolean } {
  const trimmed = toAddress.trim();
  if (!isValidTonAddress(trimmed)) {
    throw tonErrorFor("TON_INVALID_RECIPIENT");
  }
  if (Address.isRaw(trimmed)) {
    return { address: Address.parse(trimmed), bounce: false };
  }
  const friendly = Address.parseFriendly(trimmed);
  if (friendly.isTestOnly) {
    throw tonErrorFor("TON_TESTNET_ADDRESS");
  }
  return { address: friendly.address, bounce: friendly.isBounceable };
}

export async function sendNativeTon(
  params: SendNativeTonParams,
): Promise<SendNativeTonResult> {
  const { config, fromAddress, toAddress, amountNano } = params;

  const { address: recipient, bounce } = resolveRecipient(toAddress);
  const comment = buildTonComment(params.comment);
  if (amountNano <= 0n) {
    throw tonErrorFor("TON_INVALID_AMOUNT");
  }

  // Pre-flight: balance + deployment + seqno.
  const info = await getTonWalletInformation(fromAddress, config);
  // Balance / fee-reserve guard (throws TON_INSUFFICIENT_BALANCE[_FOR_FEE]).
  assertTonSendAmount(info.balanceNano, amountNano);

  return signAndBroadcast(params, info, [
    internal({
      to: recipient,
      value: amountNano,
      bounce,
      body: comment ?? undefined,
    }),
  ]);
}

export type JettonTransferPlan = {
  info: TonWalletInformation;
  sender: Address;
  recipient: Address;
  jettonWallet: Address;
};

// All reads and checks of a jetton transfer, with public data only.
export async function prepareJettonTransfer(params: {
  config: TonChainConfig;
  fromAddress: string;
  toAddress: string;
  jetton: TrustedJetton;
  amount: bigint;
  comment?: string;
}): Promise<JettonTransferPlan> {
  const { config, fromAddress, toAddress, jetton, amount } = params;

  const sender = Address.parse(fromAddress);
  const { address: recipient } = resolveRecipient(toAddress);
  buildTonComment(params.comment); // length check
  if (amount <= 0n) {
    throw tonErrorFor("TON_INVALID_AMOUNT");
  }

  // Tokens sent to the token contract itself or to a token wallet are lost.
  const jettonWallet = getJettonWalletAddress(jetton, sender);
  if (
    recipient.equals(Address.parse(jetton.master)) ||
    recipient.equals(jettonWallet)
  ) {
    throw tonErrorFor("TON_RECIPIENT_NOT_WALLET");
  }

  const [info, jettons] = await Promise.all([
    getTonWalletInformation(fromAddress, config),
    getTonJettonBalances(fromAddress, config),
  ]);

  const held = jettons.find((entry) => entry.master === jetton.master);
  if (!held || held.rawBalance < amount) {
    throw tonErrorFor("TON_INSUFFICIENT_JETTON_BALANCE");
  }
  // The issuer changed the wallet contract, or the gateway is wrong. Either way
  // the pinned address can't be trusted to hold the funds.
  if (held.walletAddress && !Address.parse(held.walletAddress).equals(jettonWallet)) {
    throw tonErrorFor("TON_SEND_UNSUPPORTED");
  }
  if (info.balanceNano < JETTON_FEE_RESERVE_NANO) {
    throw tonErrorFor("TON_INSUFFICIENT_FOR_JETTON_FEE");
  }

  return { info, sender, recipient, jettonWallet };
}

export async function sendJetton(params: SendJettonParams): Promise<SendNativeTonResult> {
  const plan = await prepareJettonTransfer(params);

  return signAndBroadcast(params, plan.info, [
    internal({
      to: plan.jettonWallet,
      value: JETTON_ATTACHED_NANO,
      // If the jetton wallet refuses, the attached GRAM returns.
      bounce: true,
      body: buildJettonTransferBody({
        amount: params.amount,
        recipient: plan.recipient,
        sender: plan.sender,
        comment: params.comment,
      }),
    }),
  ]);
}

export type SendTonNftParams = Omit<TonSendBase, "comment"> & {
  // NFT item contract.
  nftAddress: string;
};

// Checks an NFT transfer with public data only. Who owns the item is enforced by
// its own contract: a transfer from anyone else is refused and the gas returns.
export async function prepareTonNftTransfer(
  params: Pick<SendTonNftParams, "config" | "fromAddress" | "toAddress" | "nftAddress">,
): Promise<{ info: TonWalletInformation; item: Address; recipient: Address }> {
  const item = Address.parse(params.nftAddress);
  const { address: recipient } = resolveRecipient(params.toAddress);
  if (recipient.equals(item) || recipient.equals(Address.parse(params.fromAddress))) {
    throw tonErrorFor("TON_RECIPIENT_NOT_WALLET");
  }
  const info = await getTonWalletInformation(params.fromAddress, params.config);
  if (info.balanceNano < NFT_FEE_RESERVE_NANO) {
    throw tonErrorFor("TON_INSUFFICIENT_FOR_JETTON_FEE");
  }
  return { info, item, recipient };
}

export async function sendTonNft(params: SendTonNftParams): Promise<SendNativeTonResult> {
  const { info, item, recipient } = await prepareTonNftTransfer(params);
  return signAndBroadcast(params, info, [
    internal({
      to: item,
      value: NFT_ATTACHED_NANO,
      bounce: true,
      body: buildNftTransferBody({ recipient, sender: Address.parse(params.fromAddress) }),
    }),
  ]);
}

// Free GRAM required per outgoing message of a site's transaction, for the
// wallet's own fee. Gas for the called contracts is part of the messages.
const DAPP_FEE_PER_MESSAGE_NANO = 10_000_000n; // 0.01

export type SendTonDappParams = TonSignBase & {
  // Already validated by readTonDappTransaction and approved by the user.
  messages: TonDappMessage[];
  // Unix seconds; the site's own limit.
  validUntil: number | null;
};

// Send a site's messages as they are. A message the balance does not cover would
// be dropped silently (IGNORE_ERRORS), so the totals are checked first.
export async function sendTonDappMessages(
  params: SendTonDappParams,
): Promise<SendNativeTonResult & { boc: string }> {
  const { config, fromAddress, messages, validUntil } = params;
  const { gramNano, jettons } = tonOutflow(messages, fromAddress);

  const [info, held] = await Promise.all([
    getTonWalletInformation(fromAddress, config),
    jettons.size > 0 ? getTonJettonBalances(fromAddress, config) : [],
  ]);
  if (gramNano > info.balanceNano) {
    throw tonErrorFor("TON_INSUFFICIENT_BALANCE");
  }
  if (gramNano + DAPP_FEE_PER_MESSAGE_NANO * BigInt(messages.length) > info.balanceNano) {
    throw tonErrorFor("TON_INSUFFICIENT_BALANCE_FOR_FEE");
  }
  for (const [jetton, amount] of jettons) {
    const balance = held.find((entry) => entry.master === jetton.master)?.rawBalance ?? 0n;
    if (balance < amount) throw tonErrorFor("TON_INSUFFICIENT_JETTON_BALANCE");
  }

  return signAndBroadcast(params, info, messages.map(toTonMessage), validUntil);
}

export type SendTonSwapParams = TonSignBase & {
  order: TonSwapOrder;
  // Jetton master from the trusted list, or null for GRAM.
  offerMaster: string | null;
  askMaster: string | null;
  amount: bigint;
  minAskAmount: bigint;
};

// Start a swap on STON.fi. The result, a refund and unspent gas all return to the
// sender; see ton.swap.ts for what the server can and cannot influence.
export async function sendTonSwap(params: SendTonSwapParams): Promise<SendNativeTonResult> {
  const { config, fromAddress, order, offerMaster, askMaster, amount, minAskAmount } = params;
  const message = buildTonSwapMessage({
    order,
    offerMaster,
    askMaster,
    amount,
    minAskAmount,
    owner: Address.parse(fromAddress),
  });
  const gas = tonSwapGasNeeded(order.router, offerMaster === null, askMaster === null);
  if (gas === null) throw tonErrorFor("TON_SEND_UNSUPPORTED");

  const [info, jettons] = await Promise.all([
    getTonWalletInformation(fromAddress, config),
    offerMaster === null ? null : getTonJettonBalances(fromAddress, config),
  ]);
  if (jettons) {
    const master = Address.parse(offerMaster as string);
    const held = jettons.find((entry) => Address.parse(entry.master).equals(master));
    if (!held || held.rawBalance < amount) {
      throw tonErrorFor("TON_INSUFFICIENT_JETTON_BALANCE");
    }
    if (held.walletAddress && !Address.parse(held.walletAddress).equals(message.to)) {
      throw tonErrorFor("TON_SEND_UNSUPPORTED");
    }
  }
  if (info.balanceNano < gas + (offerMaster === null ? amount : 0n)) {
    throw tonErrorFor("TON_INSUFFICIENT_BALANCE_FOR_FEE");
  }

  return signAndBroadcast(params, info, [
    internal({ to: message.to, value: message.value, bounce: true, body: message.body }),
  ]);
}

// Build + sign one external message and see it through to acceptance.
async function signAndBroadcast(
  params: TonSignBase,
  info: TonWalletInformation,
  messages: MessageRelaxed[],
  expiresAt: number | null = null,
): Promise<SendNativeTonResult & { boc: string }> {
  const { config, keyPair, fromAddress, onSubmitted } = params;

  if (info.state === "frozen") {
    throw tonErrorFor("TON_WALLET_NOT_ACTIVE");
  }

  const wallet = WalletContractV4.create({
    workchain: 0,
    publicKey: keyPair.publicKey,
  });
  if (!wallet.address.equals(Address.parse(fromAddress))) {
    throw tonErrorFor("TON_SIGN_FAILED");
  }

  // Gas is paid separately (from balance, not from the sent amount);
  // IGNORE_ERRORS keeps a failed action from bouncing the whole external
  // message. A not-yet-deployed wallet (seqno 0) carries its StateInit so this
  // first send also deploys the contract.
  const validUntil = Math.min(
    Math.floor(Date.now() / 1000) + MESSAGE_TTL_SECONDS,
    expiresAt ?? Number.POSITIVE_INFINITY,
  );
  let bocBase64: string;
  let msgHash: string;
  try {
    const transfer = wallet.createTransfer({
      seqno: info.seqno,
      secretKey: keyPair.secretKey,
      sendMode: SendMode.PAY_GAS_SEPARATELY | SendMode.IGNORE_ERRORS,
      timeout: validUntil,
      messages,
    });

    const extMessage = external({
      to: wallet.address,
      init: info.deployed ? undefined : wallet.init,
      body: transfer,
    });

    const extCell = beginCell().store(storeMessage(extMessage)).endCell();
    bocBase64 = extCell.toBoc().toString("base64");
    msgHash = extCell.hash().toString("hex");
  } catch (error) {
    throw normalizeTonError(error, "TON_SIGN_FAILED");
  }

  onSubmitted?.(msgHash);
  await deliverMessage(config, fromAddress, bocBase64, info.seqno, validUntil);

  return {
    hash: msgHash,
    boc: bocBase64,
    // Link to the sender account page — Tonviewer reliably surfaces the outgoing
    // tx there (an external-message hash does not resolve at /transaction/).
    explorerUrl: getTonAddressExplorerUrl(config, fromAddress),
  };
}

// Broadcast the signed message until the wallet contract has processed it.
//
// The contract executes each seqno once, so repeating the SAME message can't pay
// twice, and an advanced seqno proves it was accepted. A user retry signs a new
// message, so an error saying "nothing was sent" is only raised once this one
// has expired unprocessed. A failed broadcast call alone proves nothing: the
// gateway may have forwarded the message before the connection broke.
async function deliverMessage(
  config: TonChainConfig,
  fromAddress: string,
  boc: string,
  signedSeqno: number,
  validUntil: number,
): Promise<void> {
  let accepted = false;

  for (;;) {
    if (!accepted && Date.now() / 1000 < validUntil) {
      try {
        // The gateway receives ONLY the already-signed BOC.
        accepted = (await tonApiClient.sendBoc(config, boc)).ok !== false;
      } catch {
        // Retried on the next round.
      }
    }

    await new Promise((resolve) => setTimeout(resolve, SEQNO_POLL_MS));

    // Decided before the read, so the read is guaranteed to happen after expiry.
    const expired = Date.now() > validUntil * 1000 + EXPIRY_GRACE_MS;
    try {
      const { seqno } = await getTonWalletInformation(fromAddress, config);
      if (seqno > signedSeqno) return;
      if (expired) throw tonErrorFor("TON_MESSAGE_EXPIRED");
    } catch (error) {
      if (error instanceof TonError && error.code === "TON_MESSAGE_EXPIRED") throw error;
      if (expired) throw tonErrorFor("TON_SEND_UNCONFIRMED");
    }
  }
}

// --- Confirmation / reconciliation ---------------------------------------

// Map a gateway tx-status DTO onto the wallet's shared status. Safe by default:
// anything not clearly resolved is "submitted" (never a false "failed"), so a
// pending / unknown / transient state can't wrongly mark a real, funds-moving
// send as failed. Pure — unit-testable without the network.
export function mapTonTxStatus(
  tx: TonTxStatusDto | null,
): TransactionHistoryStatus {
  if (!tx) return "submitted";

  // Prefer the gateway's normalized status when present.
  const status = (tx.status ?? "").toLowerCase();
  // The gateway says "success"; "confirmed" is an older alias.
  if (status === "success" || status === "confirmed") return "confirmed";
  if (status === "failed") return "failed";
  if (status === "submitted" || status === "pending" || status === "unknown") {
    return "submitted";
  }
  // Fall back to the raw success/aborted signals.
  if (tx.success === true) return "confirmed";
  if (tx.success === false || tx.aborted === true) return "failed";
  return "submitted";
}

// Resolve a sent external message to its on-chain transaction status via the
// centralized client (`GET /v1/ton/tx/status?account=&hash=`). The gateway needs
// the sender account to locate the message on-chain; without it (or on any
// transient failure) we degrade safely to "submitted".
export async function getTonTransactionStatus(
  config: TonChainConfig,
  account: string,
  hash: string,
): Promise<TransactionHistoryStatus> {
  if (!account) return "submitted";
  const tx = await tonApiClient.getTxStatus(config, account, hash);
  return mapTonTxStatus(tx);
}

// Poll a sent message to confirmation. Throws TON_CONFIRMATION_TIMEOUT if it
// neither confirms nor fails within the window.
export async function waitForTonTransaction(
  config: TonChainConfig,
  account: string,
  hash: string,
  timeoutMs: number,
): Promise<"confirmed" | "failed"> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const status = await getTonTransactionStatus(config, account, hash);
    if (status === "confirmed") return "confirmed";
    if (status === "failed") return "failed";
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }

  throw tonErrorFor("TON_CONFIRMATION_TIMEOUT");
}
