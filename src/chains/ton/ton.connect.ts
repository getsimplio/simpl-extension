// src/chains/ton/ton.connect.ts
//
// TON Connect, the protocol TON sites use to talk to wallets: the address reply,
// the ownership proof (`ton_proof`), and reading a site's `sendTransaction`.
// Spec: github.com/ton-blockchain/ton-connect/tree/main/spec
//
// Everything a site sends is untrusted. The only secret here is the key passed to
// signTonProof by the wallet service; it is used once and never stored or logged.

import {
  Address,
  Cell,
  beginCell,
  internal,
  loadStateInit,
  storeStateInit,
  type MessageRelaxed,
} from "@ton/core";
import { sign, type KeyPair } from "@ton/crypto";
import { WalletContractV4 } from "@ton/ton";
import { sha256 } from "@noble/hashes/sha2.js";
import { validateCustomRpcUrl } from "../../core/network/endpoint-inventory";
import { formatTonTokenAmount, nanoToTon } from "./ton.format";
import { getJettonWalletAddress } from "./ton.jetton-transfer";
import { TON_NATIVE_SYMBOL, TRUSTED_JETTONS, type TrustedJetton } from "./ton.tokens";

export const TON_CONNECT_MAINNET = "-239";
// What the v4 wallet contract executes in one go.
export const TON_CONNECT_MAX_MESSAGES = 4;

const MAX_PROOF_PAYLOAD_BYTES = 2048;
const MAX_PARAMS_LENGTH = 256 * 1024;
const MAX_MANIFEST_LENGTH = 64 * 1024;
const MANIFEST_TIMEOUT_MS = 8_000;

export const TON_CONNECT_ERROR = {
  unknown: 0,
  badRequest: 1,
  manifestNotFound: 2,
  manifestContent: 3,
  unknownApp: 100,
  rejected: 300,
  notSupported: 400,
} as const;

export class TonConnectError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "TonConnectError";
  }
}

const badRequest = (message: string) =>
  new TonConnectError(TON_CONNECT_ERROR.badRequest, message);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

// ── connect ──────────────────────────────────────────────────────────────────

export type TonConnectRequest = {
  manifestUrl: string;
  // Names of the requested items, in the site's order.
  items: string[];
  proofPayload: string | null;
};

export function readTonConnectRequest(raw: unknown): TonConnectRequest {
  const request = asRecord(raw);
  if (typeof request.manifestUrl !== "string" || !Array.isArray(request.items)) {
    throw badRequest("Invalid connect request.");
  }
  const items = request.items.map(asRecord);
  const address = items.find((item) => item.name === "ton_addr");
  if (!address || items.length > 10 || items.some((item) => typeof item.name !== "string")) {
    throw badRequest("Invalid connect request items.");
  }
  if (address.network !== undefined && String(address.network) !== TON_CONNECT_MAINNET) {
    throw badRequest("SIMPL supports TON mainnet only.");
  }
  const proof = items.find((item) => item.name === "ton_proof");
  if (
    proof &&
    (typeof proof.payload !== "string" ||
      new TextEncoder().encode(proof.payload).length > MAX_PROOF_PAYLOAD_BYTES)
  ) {
    throw badRequest("Invalid ton_proof payload.");
  }
  return {
    manifestUrl: request.manifestUrl,
    items: items.map((item) => item.name as string),
    proofPayload: proof ? (proof.payload as string) : null,
  };
}

// The domain a proof may name for a site at `origin`. A proof is a login, so a
// site must not get one that is valid elsewhere: the manifest may only name the
// site's own host or a parent of it (page app.example.com, manifest example.com).
export function proofDomainFor(origin: string, appUrl: string): string {
  let site: URL;
  let app: URL;
  try {
    site = new URL(origin);
    app = new URL(appUrl);
  } catch {
    throw new TonConnectError(TON_CONNECT_ERROR.manifestContent, "Invalid app URL in the manifest.");
  }
  // Over plain http anyone on the network could pose as the site.
  if (site.protocol !== "https:") {
    throw badRequest("ton_proof is available on https sites only.");
  }
  const allowed =
    /[^.]\.[^.]/.test(app.hostname) &&
    (site.hostname === app.hostname || site.hostname.endsWith(`.${app.hostname}`));
  if (!allowed) {
    throw new TonConnectError(
      TON_CONNECT_ERROR.manifestContent,
      `The app manifest names ${app.hostname}, but the request came from ${site.hostname}.`,
    );
  }
  return app.host;
}

// Read the site's manifest and return the domain for its proof.
export async function resolveProofDomain(
  origin: string,
  manifestUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (!validateCustomRpcUrl(manifestUrl).valid) {
    throw new TonConnectError(TON_CONNECT_ERROR.manifestNotFound, "Invalid manifest URL.");
  }
  let response: Response;
  let text: string;
  try {
    response = await fetchImpl(manifestUrl, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS),
    });
    text = await response.text();
  } catch {
    // Unreachable, or closed to other origins. The site's own host is always a
    // safe domain, and normally the one the manifest names.
    return proofDomainFor(origin, origin);
  }
  if (!response.ok) {
    throw new TonConnectError(TON_CONNECT_ERROR.manifestNotFound, "App manifest not found.");
  }
  let url: unknown;
  try {
    if (text.length > MAX_MANIFEST_LENGTH) throw new Error("too large");
    url = asRecord(JSON.parse(text)).url;
  } catch {
    url = undefined;
  }
  if (typeof url !== "string") {
    throw new TonConnectError(TON_CONNECT_ERROR.manifestContent, "Invalid app manifest.");
  }
  return proofDomainFor(origin, url);
}

export type TonAddressReply = {
  name: "ton_addr";
  address: string;
  network: string;
  publicKey: string;
  walletStateInit: string;
};

export function tonAddressReply(publicKeyHex: string): TonAddressReply {
  const wallet = WalletContractV4.create({
    workchain: 0,
    publicKey: Buffer.from(publicKeyHex, "hex"),
  });
  return {
    name: "ton_addr",
    address: wallet.address.toRawString(),
    network: TON_CONNECT_MAINNET,
    publicKey: publicKeyHex,
    walletStateInit: beginCell()
      .store(storeStateInit(wallet.init))
      .endCell()
      .toBoc()
      .toString("base64"),
  };
}

export type TonProofReply = {
  name: "ton_proof";
  proof: {
    timestamp: number;
    domain: { lengthBytes: number; value: string };
    signature: string;
    payload: string;
  };
};

// The digest a `ton_proof` signs. The 0xffff prefix keeps it from ever being a
// valid on-chain message.
export function tonProofDigest(input: {
  address: Address;
  domain: string;
  timestamp: number;
  payload: string;
}): Buffer {
  const workchain = Buffer.alloc(4);
  workchain.writeInt32BE(input.address.workChain);
  const domain = Buffer.from(input.domain, "utf8");
  const domainLength = Buffer.alloc(4);
  domainLength.writeUInt32LE(domain.length);
  // 64-bit little-endian, written as two halves.
  const timestamp = Buffer.alloc(8);
  timestamp.writeUInt32LE(input.timestamp % 2 ** 32, 0);
  timestamp.writeUInt32LE(Math.floor(input.timestamp / 2 ** 32), 4);
  const message = Buffer.concat([
    Buffer.from("ton-proof-item-v2/", "utf8"),
    workchain,
    input.address.hash,
    domainLength,
    domain,
    timestamp,
    Buffer.from(input.payload, "utf8"),
  ]);
  return Buffer.from(
    sha256(
      Buffer.concat([
        Buffer.from([0xff, 0xff]),
        Buffer.from("ton-connect", "utf8"),
        Buffer.from(sha256(message)),
      ]),
    ),
  );
}

export function signTonProof(input: {
  keyPair: KeyPair;
  address: string;
  domain: string;
  payload: string;
}): TonProofReply {
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = tonProofDigest({
    address: Address.parse(input.address),
    domain: input.domain,
    timestamp,
    payload: input.payload,
  });
  return {
    name: "ton_proof",
    proof: {
      timestamp,
      domain: { lengthBytes: Buffer.byteLength(input.domain, "utf8"), value: input.domain },
      signature: sign(digest, input.keyPair.secretKey).toString("base64"),
      payload: input.payload,
    },
  };
}

// ── sendTransaction ──────────────────────────────────────────────────────────

export type TonDappMessage = {
  // User-friendly form, as the site gave it: it carries the bounce flag.
  address: string;
  amountNano: string;
  payload: string | null;
  stateInit: string | null;
};

export type TonDappTransaction = {
  messages: TonDappMessage[];
  // Unix seconds, or null when the site set no limit.
  validUntil: number | null;
};

function readCell(value: unknown, what: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw badRequest(`Invalid ${what}.`);
  try {
    // Some sites send the URL-safe alphabet.
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    return Cell.fromBase64(base64).toBoc().toString("base64");
  } catch {
    throw badRequest(`Invalid ${what}.`);
  }
}

function readMessage(raw: unknown): TonDappMessage {
  const message = asRecord(raw);
  const { address, amount, extra_currency: extra } = message;

  if (typeof address !== "string" || !Address.isFriendly(address)) {
    throw badRequest("A message address must be in the user-friendly format.");
  }
  let isTestOnly: boolean;
  try {
    isTestOnly = Address.parseFriendly(address).isTestOnly;
  } catch {
    throw badRequest("Invalid message address.");
  }
  if (isTestOnly) throw badRequest("Testnet addresses are not supported.");

  if (typeof amount !== "string" || !/^\d{1,30}$/.test(amount)) {
    throw badRequest("A message amount must be a string of nanocoins.");
  }
  if (extra !== undefined && extra !== null && Object.keys(asRecord(extra)).length > 0) {
    throw badRequest("Extra currencies are not supported.");
  }

  const stateInit = readCell(message.stateInit, "message stateInit");
  if (stateInit) {
    try {
      loadStateInit(Cell.fromBase64(stateInit).beginParse());
    } catch {
      throw badRequest("Invalid message stateInit.");
    }
  }
  return {
    address,
    amountNano: BigInt(amount).toString(),
    payload: readCell(message.payload, "message payload"),
    stateInit,
  };
}

// Read `sendTransaction` params for the connected `owner`. Throws a
// TonConnectError for anything this wallet must not or cannot send.
export function readTonDappTransaction(
  params: unknown,
  owner: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): TonDappTransaction {
  let request: Record<string, unknown>;
  try {
    const text = (params as unknown[])[0];
    if (typeof text !== "string" || text.length > MAX_PARAMS_LENGTH) throw new Error("params");
    request = asRecord(JSON.parse(text));
  } catch {
    throw badRequest("Invalid transaction request.");
  }

  const { network, from, valid_until: until, messages, items } = request;
  if (network !== undefined && network !== null && String(network) !== TON_CONNECT_MAINNET) {
    throw badRequest("SIMPL supports TON mainnet only.");
  }
  if (from !== undefined && from !== null) {
    let matches = false;
    try {
      matches = Address.parse(String(from)).equals(Address.parse(owner));
    } catch {
      // Not an address: no match.
    }
    if (!matches) throw badRequest("The sender is not the connected account.");
  }

  let validUntil: number | null = null;
  if (until !== undefined && until !== null) {
    if (typeof until !== "number" || !Number.isFinite(until)) {
      throw badRequest("Invalid valid_until.");
    }
    // Some sites send milliseconds.
    validUntil = Math.floor(until > 1e11 ? until / 1000 : until);
    if (validUntil <= nowSeconds) throw badRequest("The request has expired.");
  }

  if (items !== undefined) {
    throw new TonConnectError(TON_CONNECT_ERROR.notSupported, "Structured items are not supported.");
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    throw badRequest("The request has no messages.");
  }
  if (messages.length > TON_CONNECT_MAX_MESSAGES) {
    throw badRequest(`At most ${TON_CONNECT_MAX_MESSAGES} messages are supported.`);
  }
  return { messages: messages.map(readMessage), validUntil };
}

export function toTonMessage(message: TonDappMessage): MessageRelaxed {
  const { address, isBounceable } = Address.parseFriendly(message.address);
  return internal({
    to: address,
    value: BigInt(message.amountNano),
    bounce: isBounceable,
    init: message.stateInit
      ? loadStateInit(Cell.fromBase64(message.stateInit).beginParse())
      : undefined,
    body: message.payload ? Cell.fromBase64(message.payload) : undefined,
  });
}

// ── what a transaction does ──────────────────────────────────────────────────
//
// On TON everything leaves the wallet through these messages: GRAM as their
// value, tokens and NFTs through an instruction to their contract. So what goes
// out can be read offline. What comes back cannot, and the window says so.

export type TonRisk =
  // Moves a token that is not on the wallet's list, so its amount is unknown.
  | "unknownToken"
  | "nft"
  // An instruction to one of the user's known token accounts that is not a
  // readable transfer.
  | "unreadableToken";

export type TonActionKind = "transfer" | "token" | "burn" | "nft" | "call";

export type TonAction = {
  kind: TonActionKind;
  // Who gets the asset, or the contract that is called.
  recipient: string;
  // GRAM sent with this message, including gas for the contract.
  gram: string;
  // Known tokens only.
  token: { symbol: string; amount: string } | null;
  comment: string | null;
};

export type TonTransactionPreview = {
  outgoing: { symbol: string; amount: string }[];
  actions: TonAction[];
  risks: TonRisk[];
};

const OP_COMMENT = 0;
const OP_JETTON_TRANSFER = 0xf8a7ea5;
const OP_JETTON_BURN = 0x595f07bc;
const OP_NFT_TRANSFER = 0x5fcc3d14;

type Instruction =
  | { kind: "transfer"; comment: string | null }
  | { kind: "token"; amount: bigint; recipient: Address }
  | { kind: "burn"; amount: bigint }
  | { kind: "nft"; recipient: Address }
  | { kind: "call" };

function readInstruction(payload: string | null): Instruction {
  if (!payload) return { kind: "transfer", comment: null };
  try {
    const slice = Cell.fromBase64(payload).beginParse();
    if (slice.remainingBits === 0 && slice.remainingRefs === 0) {
      return { kind: "transfer", comment: null };
    }
    const op = slice.loadUint(32);
    if (op === OP_COMMENT) {
      // Direction overrides could make the text read as something else.
      const text = slice.loadStringTail().replace(/[\u202a-\u202e\u2066-\u2069]/g, "");
      return { kind: "transfer", comment: text.slice(0, 500) };
    }
    if (op === OP_JETTON_TRANSFER) {
      slice.skip(64);
      return { kind: "token", amount: slice.loadCoins(), recipient: slice.loadAddress() };
    }
    if (op === OP_JETTON_BURN) {
      slice.skip(64);
      return { kind: "burn", amount: slice.loadCoins() };
    }
    if (op === OP_NFT_TRANSFER) {
      slice.skip(64);
      return { kind: "nft", recipient: slice.loadAddress() };
    }
  } catch {
    // Not a layout this wallet reads.
  }
  return { kind: "call" };
}

function trustedJettonAt(contract: Address, owner: Address): TrustedJetton | null {
  return (
    TRUSTED_JETTONS.find((jetton) => getJettonWalletAddress(jetton, owner).equals(contract)) ?? null
  );
}

const friendly = (address: Address) => address.toString({ bounceable: false });

export type TonOutflow = {
  gramNano: bigint;
  jettons: Map<TrustedJetton, bigint>;
};

function analyse(messages: TonDappMessage[], owner: string) {
  const ownerAddress = Address.parse(owner);
  const outflow: TonOutflow = { gramNano: 0n, jettons: new Map() };
  const risks = new Set<TonRisk>();

  const actions = messages.map((message): TonAction => {
    const contract = Address.parse(message.address);
    const value = BigInt(message.amountNano);
    outflow.gramNano += value;

    const jetton = trustedJettonAt(contract, ownerAddress);
    const instruction = readInstruction(message.payload);
    const action: TonAction = {
      kind: instruction.kind,
      recipient: message.address,
      gram: nanoToTon(value),
      token: null,
      comment: null,
    };

    if (instruction.kind === "token" || instruction.kind === "burn") {
      if (instruction.kind === "token") action.recipient = friendly(instruction.recipient);
      if (jetton) {
        outflow.jettons.set(jetton, (outflow.jettons.get(jetton) ?? 0n) + instruction.amount);
        action.token = {
          symbol: jetton.symbol,
          amount: formatTonTokenAmount(instruction.amount, jetton.decimals),
        };
      } else {
        risks.add("unknownToken");
      }
    } else if (jetton && message.payload) {
      action.kind = "call";
      risks.add("unreadableToken");
    } else if (instruction.kind === "nft") {
      action.recipient = friendly(instruction.recipient);
      risks.add("nft");
    } else if (instruction.kind === "transfer") {
      action.comment = instruction.comment;
      if (message.stateInit) action.kind = "call";
    }
    return action;
  });

  return { outflow, risks, actions };
}

export function tonOutflow(messages: TonDappMessage[], owner: string): TonOutflow {
  return analyse(messages, owner).outflow;
}

export function previewTonTransaction(
  messages: TonDappMessage[],
  owner: string,
): TonTransactionPreview {
  const { outflow, risks, actions } = analyse(messages, owner);
  return {
    outgoing: [
      ...[...outflow.jettons].map(([jetton, amount]) => ({
        symbol: jetton.symbol,
        amount: formatTonTokenAmount(amount, jetton.decimals),
      })),
      { symbol: TON_NATIVE_SYMBOL, amount: nanoToTon(outflow.gramNano) },
    ],
    actions,
    risks: [...risks],
  };
}
