// src/core/security/token-permission.ts
//
// Reads a site's request and says, in plain facts, which tokens someone else will
// be able to take: on-chain approvals (calldata) and signatures that work like one
// (EIP-2612 / DAI permits, Permit2, EIP-3009 transfers). Pure, no network: an
// amount is shown with decimals only for tokens the wallet knows itself, because a
// token contract can report any name and decimals it likes.

import { TypedDataEncoder, formatUnits, getAddress, type TypedDataField } from "ethers";
import { REGISTERED_TOKENS } from "../tokens/token-registry";

export type TokenGrant = {
  token: string;
  // Absent when the wallet does not know the token: `amount` is then the raw number.
  symbol?: string;
  amount: string;
  unlimited: boolean;
};

export type TokenPermission = {
  // allowance: may take up to the amount. increase: raises an existing limit.
  // collection: every NFT of a contract. transfer: takes the amount once.
  // revoke: removes a permission.
  kind: "allowance" | "increase" | "collection" | "transfer" | "revoke";
  // True for a signature: nothing happens on the network until someone uses it.
  signed: boolean;
  spender: string;
  grants: TokenGrant[];
  chainId: number | null;
  // When the permission (or the signature) ends, in seconds; null means never.
  expiry?: { of: "permission" | "signature"; at: number | null };
  // The user has to tick a box before this can be approved.
  needsConsent: boolean;
};

const SELECTOR = {
  approve: "095ea7b3",
  increaseAllowance: "39509351",
  setApprovalForAll: "a22cb465",
  permit2Approve: "87517c45",
} as const;

const MAX_UINT96 = (1n << 96n) - 1n;
// No real supply gets near this, so a limit above it is "unlimited" however it is
// spelled (2^256 - 1, 2^256 - 2, 2^160 - 1…).
const UNLIMITED_FROM = 1n << 128n;
// A date past the year 9999 is "never".
const NEVER_FROM = 253_402_300_800n;

function isUnlimited(amount: bigint): boolean {
  return amount >= UNLIMITED_FROM || amount === MAX_UINT96;
}

function groupThousands(value: string): string {
  const [whole = "0", fraction] = value.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fraction && fraction !== "0" ? `${grouped}.${fraction}` : grouped;
}

function toGrant(token: string, amount: bigint, chainId: number | null): TokenGrant {
  const known = REGISTERED_TOKENS.find(
    (item) => item.chainId === chainId && item.address.toLowerCase() === token.toLowerCase(),
  );
  return {
    token: getAddress(token.toLowerCase()),
    ...(known ? { symbol: known.symbol } : {}),
    amount: groupThousands(known ? formatUnits(amount, known.decimals) : amount.toString()),
    unlimited: isUnlimited(amount),
  };
}

function build(
  input: Omit<TokenPermission, "needsConsent" | "grants" | "kind"> & {
    kind: TokenPermission["kind"];
    amounts: { token: string; amount: bigint }[];
  },
): TokenPermission {
  const { amounts, ...rest } = input;
  const grants = amounts.map(({ token, amount }) => toGrant(token, amount, input.chainId));
  // A zero limit on a known token removes the permission. On an unknown contract the
  // same call can hand over NFT number 0, so it stays an allowance.
  const kind =
    input.kind === "allowance" &&
    grants.every((grant) => grant.symbol !== undefined && grant.amount === "0")
      ? "revoke"
      : input.kind;
  return {
    ...rest,
    kind,
    grants,
    needsConsent:
      kind !== "revoke" &&
      (input.signed ||
        kind === "collection" ||
        grants.some((grant) => grant.unlimited || grant.symbol === undefined)),
  };
}

function toExpiry(of: "permission" | "signature", seconds: bigint): TokenPermission["expiry"] {
  if (seconds <= 0n) return undefined;
  return { of, at: seconds >= NEVER_FROM ? null : Number(seconds) };
}

/** The permission a contract call hands out, or null when it is not such a call. */
export function readTransactionPermission(
  data: string | undefined,
  to: string,
  chainId: number,
): TokenPermission | null {
  if (typeof data !== "string") return null;
  const hex = data.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]+$/.test(hex)) return null;
  const selector = hex.slice(0, 8);
  const word = (index: number) => {
    const slot = hex.slice(8 + index * 64, 72 + index * 64);
    if (slot.length !== 64) throw new Error("Call data is too short.");
    return slot;
  };
  const address = (index: number) => getAddress(`0x${word(index).slice(24)}`);
  const number = (index: number) => BigInt(`0x${word(index)}`);

  try {
    switch (selector) {
      case SELECTOR.approve:
      case SELECTOR.increaseAllowance:
        return build({
          kind: selector === SELECTOR.approve ? "allowance" : "increase",
          signed: false,
          spender: address(0),
          amounts: [{ token: to, amount: number(1) }],
          chainId,
        });
      case SELECTOR.setApprovalForAll:
        return {
          kind: number(1) === 0n ? "revoke" : "collection",
          signed: false,
          spender: address(0),
          grants: [{ token: getAddress(to.toLowerCase()), amount: "0", unlimited: false }],
          chainId,
          needsConsent: number(1) !== 0n,
        };
      case SELECTOR.permit2Approve:
        return build({
          kind: "allowance",
          signed: false,
          spender: address(1),
          amounts: [{ token: address(0), amount: number(2) }],
          chainId,
          expiry: toExpiry("permission", number(3)),
        });
      default:
        return null;
    }
  } catch {
    return null;
  }
}

export type NftTransferCall = {
  from: string;
  recipient: string;
  tokenId: string;
  // More than one only for ERC-1155.
  quantity: string;
};

// safeTransferFrom of ERC-721 (with and without data) and of ERC-1155.
const NFT_TRANSFER = new Set(["42842e0e", "b88d4fde", "f242432a"]);

/** Who gets which NFT in a contract call, or null when it is not such a call. */
export function readNftTransfer(data: string | undefined): NftTransferCall | null {
  const hex = (data ?? "").toLowerCase().replace(/^0x/, "");
  if (!NFT_TRANSFER.has(hex.slice(0, 8)) || !/^[0-9a-f]{200,}$/.test(hex)) return null;
  const words = [0, 1, 2, 3].map((index) => hex.slice(8 + index * 64, 72 + index * 64));
  const isMulti = hex.startsWith("f242432a");
  if (isMulti && words[3].length !== 64) return null;
  return {
    from: getAddress(`0x${words[0].slice(24)}`),
    recipient: getAddress(`0x${words[1].slice(24)}`),
    tokenId: BigInt(`0x${words[2]}`).toString(),
    quantity: isMulti ? BigInt(`0x${words[3]}`).toString() : "1",
  };
}

type RecordLike = Record<string, unknown>;

function asRecord(value: unknown): RecordLike {
  return value && typeof value === "object" ? (value as RecordLike) : {};
}

/** Parse the typed data parameter: sites send it as an object or a JSON string. */
export function parseTypedData(raw: unknown): RecordLike | null {
  try {
    const value: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
    return value && typeof value === "object" ? (value as RecordLike) : null;
  } catch {
    return null;
  }
}

function signedTypes(typedData: RecordLike): Record<string, TypedDataField[]> {
  const { EIP712Domain: _domain, ...types } = asRecord(typedData.types);
  return types as Record<string, TypedDataField[]>;
}

/**
 * The type that is really signed. The signer works it out from `types`, so the
 * `primaryType` a site writes next to it is only a label. null when unreadable.
 */
export function signedPrimaryType(typedData: RecordLike): string | null {
  try {
    return TypedDataEncoder.from(signedTypes(typedData)).primaryType;
  } catch {
    return null;
  }
}

/** The permission a typed data signature hands out, or null when it is not one. */
export function readTypedDataPermission(typedData: RecordLike | null): TokenPermission | null {
  if (!typedData) return null;
  const primary = signedPrimaryType(typedData);
  if (!primary) return null;

  try {
    const domain = asRecord(typedData.domain);
    const message = asRecord(typedData.message);
    // Only fields listed in the type are signed; anything else in the message is noise.
    const signedFields = new Set((signedTypes(typedData)[primary] ?? []).map((f) => f.name));
    const field = (name: string) => (signedFields.has(name) ? message[name] : undefined);
    const address = (value: unknown) => getAddress(String(value).toLowerCase());
    const number = (value: unknown) => BigInt(value as string | number);
    const chainId = domain.chainId === undefined ? null : Number(number(domain.chainId));

    switch (primary) {
      case "Permit": {
        const token = address(domain.verifyingContract);
        // DAI's own form: yes or no instead of an amount.
        const isDai = signedFields.has("allowed");
        const amount = isDai
          ? field("allowed") === true || field("allowed") === "true"
            ? (1n << 256n) - 1n
            : 0n
          : number(field("value"));
        const deadline = number(field(isDai ? "expiry" : "deadline"));
        return build({
          kind: "allowance",
          signed: true,
          spender: address(field("spender")),
          amounts: [{ token, amount }],
          chainId,
          // DAI: an expiry of 0 never ends.
          expiry: isDai && deadline === 0n
            ? { of: "signature", at: null }
            : toExpiry("signature", deadline),
        });
      }

      case "TransferWithAuthorization":
      case "ReceiveWithAuthorization":
        return build({
          kind: "transfer",
          signed: true,
          spender: address(field("to")),
          amounts: [{ token: address(domain.verifyingContract), amount: number(field("value")) }],
          chainId,
          expiry: toExpiry("signature", number(field("validBefore"))),
        });

      case "PermitSingle":
      case "PermitBatch": {
        const details = [field("details")].flat().map(asRecord);
        if (details.length === 0) return null;
        const ends = details.map((item) => number(item.expiration));
        return build({
          kind: "allowance",
          signed: true,
          spender: address(field("spender")),
          amounts: details.map((item) => ({
            token: address(item.token),
            amount: number(item.amount),
          })),
          chainId,
          expiry: toExpiry("permission", ends.reduce((a, b) => (a > b ? a : b))),
        });
      }

      case "PermitTransferFrom":
      case "PermitBatchTransferFrom":
      case "PermitWitnessTransferFrom":
      case "PermitBatchWitnessTransferFrom": {
        const permitted = [field("permitted")].flat().map(asRecord);
        if (permitted.length === 0) return null;
        return build({
          kind: "transfer",
          signed: true,
          spender: address(field("spender")),
          amounts: permitted.map((item) => ({
            token: address(item.token),
            amount: number(item.amount),
          })),
          chainId,
          expiry: toExpiry("signature", number(field("deadline"))),
        });
      }

      default:
        return null;
    }
  } catch {
    return null;
  }
}
