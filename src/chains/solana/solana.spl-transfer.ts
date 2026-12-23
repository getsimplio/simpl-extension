// src/chains/solana/solana.spl-transfer.ts
//
// SPL token transfers (SPL Token and Token-2022). `prepareSplTransfer` does all
// reads and checks with public data only, so the review screen can show the real
// costs; `sendSplTransfer` prepares again on fresh state, signs and broadcasts.
//
// Every fact that decides where funds go (token program, decimals, balances,
// recipient account) is read from the chain. The Simpl gateway only supplies
// token-account addresses as hints, each of which is verified against the chain.

import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  Transaction,
  type AccountInfo,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  calculateEpochFee,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  ExtensionType,
  getAccountLen,
  getAccountTypeOfMintType,
  getAssociatedTokenAddressSync,
  getExtensionTypes,
  getMemoTransfer,
  getNonTransferable,
  getPausableConfig,
  getTransferFeeConfig,
  getTransferHook,
  unpackAccount,
  unpackMint,
  type Account,
  type Mint,
} from "@solana/spl-token";
import type { SolanaChainConfig } from "./solana.config";
import { isValidSolanaAddress } from "./solana.address";
import { withSolanaRead } from "./solana.rpc";
import { SolanaError, normalizeSolanaError, solanaErrorFor } from "./solana.errors";
import { fetchSolanaPortfolio } from "./solana.portfolio-api";
import {
  signAndBroadcastSolanaTransaction,
  type OnSubmitted,
} from "./solana.broadcast";
import type { SolanaSendResult } from "./solana.types";

const LAMPORTS_PER_SIGNATURE = 5_000n;
const COMPUTE_UNITS_BASE = 100_000;
const COMPUTE_UNITS_PER_EXTRA_SOURCE = 20_000;
// Priority fee, in micro-lamports per compute unit. The ceiling keeps it under
// ~0.00004 SOL whatever the network reports.
const MIN_PRIORITY_PRICE = 1_000;
const MAX_PRIORITY_PRICE = 200_000;
// Keeps the transaction well inside the 1232-byte limit.
const MAX_SOURCE_ACCOUNTS = 5;
// The primary public endpoint refuses larger getMultipleAccounts calls.
const ACCOUNTS_PER_READ = 10;

export type SplTransferPlan = {
  instructions: TransactionInstruction[];
  // Signature + priority fee.
  networkFeeLamports: bigint;
  // Deposit for opening the recipient's token account; 0 when it exists.
  accountRentLamports: bigint;
  // Units the recipient gets, after a Token-2022 transfer fee if there is one.
  recipientReceives: bigint;
};

type Info = AccountInfo<Buffer> | null;

function isTokenProgram(programId: PublicKey): boolean {
  return programId.equals(TOKEN_PROGRAM_ID) || programId.equals(TOKEN_2022_PROGRAM_ID);
}

// Reject mints whose rules this wallet can't honour, before anything is signed.
export function assertMintTransferable(mint: Mint): void {
  if (getNonTransferable(mint) || getPausableConfig(mint)?.paused) {
    throw solanaErrorFor("TOKEN_NOT_TRANSFERABLE");
  }
  const hook = getTransferHook(mint);
  if (hook && !hook.programId.equals(PublicKey.default)) {
    throw solanaErrorFor("TOKEN_NOT_TRANSFERABLE");
  }
}

// Size of a new associated account for `mint`, which sets the deposit. Token-2022
// adds an immutable-owner marker plus whatever the mint's own extensions need,
// except confidential transfers, which holders switch on themselves later.
// (spl-token's getAccountLenForMint gets both wrong and throws on mints with
// embedded metadata.)
export function associatedAccountSize(mint: Mint, programId: PublicKey): number {
  if (!programId.equals(TOKEN_2022_PROGRAM_ID)) return getAccountLen([]);
  const extensions = new Set<ExtensionType>([ExtensionType.ImmutableOwner]);
  for (const type of getExtensionTypes(mint.tlvData)) {
    // Undefined for mint extensions the library has no account counterpart for.
    const needed = getAccountTypeOfMintType(type) as ExtensionType | undefined;
    if (needed && needed !== ExtensionType.ConfidentialTransferAccount) {
      extensions.add(needed);
    }
  }
  return getAccountLen([...extensions]);
}

// Choose the accounts to pay from: the associated account first, then the
// largest others. Most wallets hold a token in exactly one account.
export function selectSplSources(
  accounts: Account[],
  associated: PublicKey,
  amount: bigint,
): Array<{ address: PublicKey; amount: bigint }> {
  const usable = accounts.filter((a) => !a.isFrozen && a.amount > 0n);
  const total = usable.reduce((sum, a) => sum + a.amount, 0n);

  if (total < amount) {
    const frozen = accounts.reduce((sum, a) => sum + (a.isFrozen ? a.amount : 0n), 0n);
    throw solanaErrorFor(
      total + frozen >= amount ? "TOKEN_ACCOUNT_FROZEN" : "INSUFFICIENT_TOKEN_BALANCE",
    );
  }

  const ordered = [...usable].sort((a, b) => {
    if (a.address.equals(associated)) return -1;
    if (b.address.equals(associated)) return 1;
    return a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1;
  });

  const picked: Array<{ address: PublicKey; amount: bigint }> = [];
  let left = amount;
  for (const account of ordered) {
    if (left === 0n) break;
    const part = account.amount < left ? account.amount : left;
    picked.push({ address: account.address, amount: part });
    left -= part;
  }

  if (picked.length > MAX_SOURCE_ACCOUNTS) {
    throw solanaErrorFor("TOO_MANY_TOKEN_ACCOUNTS");
  }
  return picked;
}

async function readAccounts(config: SolanaChainConfig, keys: PublicKey[]): Promise<Info[]> {
  const batches: PublicKey[][] = [];
  for (let i = 0; i < keys.length; i += ACCOUNTS_PER_READ) {
    batches.push(keys.slice(i, i + ACCOUNTS_PER_READ));
  }
  const results = await Promise.all(
    batches.map((batch) =>
      withSolanaRead(config, (connection) => connection.getMultipleAccountsInfo(batch)),
    ),
  );
  return results.flat();
}

// The owner's other token accounts for this mint. Best-effort: without it the
// wallet still pays from the associated account.
async function findTokenAccountHints(owner: string, mint: string): Promise<PublicKey[]> {
  try {
    const portfolio = await fetchSolanaPortfolio({ owner, importedMints: [mint] });
    const token = portfolio.tokens.find((entry) => entry.mint === mint);
    return (token?.tokenAccounts ?? []).slice(0, 20).map((a) => new PublicKey(a));
  } catch {
    return [];
  }
}

async function readPriorityPrice(config: SolanaChainConfig, writable: PublicKey[]): Promise<number> {
  try {
    const recent = await withSolanaRead(config, (connection) =>
      connection.getRecentPrioritizationFees({ lockedWritableAccounts: writable }),
    );
    const fees = recent.map((entry) => entry.prioritizationFee).sort((a, b) => a - b);
    const typical = fees[Math.floor(fees.length * 0.75)] ?? 0;
    return Math.min(MAX_PRIORITY_PRICE, Math.max(MIN_PRIORITY_PRICE, typical));
  } catch {
    return MIN_PRIORITY_PRICE;
  }
}

export async function prepareSplTransfer(params: {
  config: SolanaChainConfig;
  ownerAddress: string;
  mintAddress: string;
  recipient: string;
  amount: bigint;
  // Decimals the amount was entered with; must match the chain.
  expectedDecimals?: number;
}): Promise<SplTransferPlan> {
  const { config, ownerAddress, mintAddress, recipient, amount, expectedDecimals } = params;

  if (!isValidSolanaAddress(recipient)) throw solanaErrorFor("INVALID_SOLANA_ADDRESS");
  if (amount <= 0n) throw solanaErrorFor("INVALID_AMOUNT");

  try {
    const owner = new PublicKey(ownerAddress);
    const mintKey = new PublicKey(mintAddress);
    const to = new PublicKey(recipient);

    const [[mintInfo, toInfo, ownerInfo], hints] = await Promise.all([
      readAccounts(config, [mintKey, to, owner]),
      findTokenAccountHints(ownerAddress, mintAddress),
    ]);

    if (!mintInfo || !isTokenProgram(mintInfo.owner)) {
      throw solanaErrorFor("TOKEN_NOT_FOUND");
    }
    const programId = mintInfo.owner;
    const mint = unpackMint(mintKey, mintInfo, programId);
    if (expectedDecimals !== undefined && mint.decimals !== expectedDecimals) {
      throw solanaErrorFor("TOKEN_NOT_FOUND");
    }
    assertMintTransferable(mint);

    // ── Where the tokens go ──
    let destination: PublicKey;
    let destinationOwner: PublicKey | null = null;
    if (toInfo && isTokenProgram(toInfo.owner)) {
      // The user pasted a token account. Fine if it holds this token; a mint or
      // another token's account would lose the funds.
      let account: Account | null = null;
      try {
        account = unpackAccount(to, toInfo, toInfo.owner);
      } catch {
        // Not a token account (e.g. the token's own mint address).
      }
      if (!account || !account.mint.equals(mintKey)) {
        throw solanaErrorFor("RECIPIENT_NOT_WALLET");
      }
      destination = to;
    } else {
      // Programs can't own tokens they'd be able to return, and an off-curve
      // address with nothing on-chain has no known key or program behind it.
      if (toInfo?.executable || (!toInfo && !PublicKey.isOnCurve(to.toBytes()))) {
        throw solanaErrorFor("RECIPIENT_NOT_WALLET");
      }
      destinationOwner = to;
      destination = getAssociatedTokenAddressSync(
        mintKey, to, true, programId, ASSOCIATED_TOKEN_PROGRAM_ID,
      );
    }

    // ── Where they come from ──
    const associated = getAssociatedTokenAddressSync(
      mintKey, owner, true, programId, ASSOCIATED_TOKEN_PROGRAM_ID,
    );
    const candidates = [
      associated,
      ...hints.filter((hint) => !hint.equals(associated)),
    ];
    const [destinationInfo, ...sourceInfos] = await readAccounts(config, [
      destination,
      ...candidates,
    ]);

    const held: Account[] = [];
    candidates.forEach((address, index) => {
      const info = sourceInfos[index];
      if (!info || !info.owner.equals(programId)) return;
      const account = unpackAccount(address, info, programId);
      if (account.mint.equals(mintKey) && account.owner.equals(owner)) held.push(account);
    });
    if (held.some((account) => account.address.equals(destination))) {
      throw solanaErrorFor("RECIPIENT_IS_SENDER");
    }
    const sources = selectSplSources(held, associated, amount);

    // ── Recipient account state ──
    const createAccount = !destinationInfo;
    if (destinationInfo) {
      const account = unpackAccount(destination, destinationInfo, programId);
      // An associated account whose authority was handed to someone else.
      if (destinationOwner && !account.owner.equals(destinationOwner)) {
        throw solanaErrorFor("RECIPIENT_NOT_WALLET");
      }
      if (account.isFrozen) throw solanaErrorFor("RECIPIENT_FROZEN");
      if (getMemoTransfer(account)?.requireIncomingTransferMemos) {
        throw solanaErrorFor("RECIPIENT_REQUIRES_MEMO");
      }
    }

    // ── Costs ──
    const space = createAccount ? associatedAccountSize(mint, programId) : 0;
    const feeConfig = getTransferFeeConfig(mint);
    const [rent, ownerMinimum, epoch, price] = await Promise.all([
      createAccount
        ? withSolanaRead(config, (c) => c.getMinimumBalanceForRentExemption(space))
        : 0,
      withSolanaRead(config, (c) => c.getMinimumBalanceForRentExemption(0)),
      feeConfig ? withSolanaRead(config, (c) => c.getEpochInfo()) : null,
      readPriorityPrice(config, [mintKey, destination, sources[0].address]),
    ]);
    const units =
      COMPUTE_UNITS_BASE + (sources.length - 1) * COMPUTE_UNITS_PER_EXTRA_SOURCE;
    const networkFeeLamports =
      LAMPORTS_PER_SIGNATURE + (BigInt(price) * BigInt(units) + 999_999n) / 1_000_000n;
    const accountRentLamports = BigInt(rent);

    const spend = networkFeeLamports + accountRentLamports;
    const lamports = BigInt(ownerInfo?.lamports ?? 0);
    // The network lets a wallet drop to exactly zero, but not below the minimum.
    if (lamports !== spend && lamports < spend + BigInt(ownerMinimum)) {
      throw solanaErrorFor(
        createAccount ? "INSUFFICIENT_SOL_FOR_ACCOUNT" : "INSUFFICIENT_SOL_FOR_FEE",
      );
    }

    // ── Instructions ──
    const instructions: TransactionInstruction[] = [
      ComputeBudgetProgram.setComputeUnitLimit({ units }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: price }),
    ];
    if (createAccount && destinationOwner) {
      instructions.push(
        createAssociatedTokenAccountIdempotentInstruction(
          owner, destination, destinationOwner, mintKey, programId, ASSOCIATED_TOKEN_PROGRAM_ID,
        ),
      );
    }
    let recipientReceives = 0n;
    for (const source of sources) {
      instructions.push(
        createTransferCheckedInstruction(
          source.address, mintKey, destination, owner, source.amount, mint.decimals, [], programId,
        ),
      );
      const fee =
        feeConfig && epoch
          ? calculateEpochFee(feeConfig, BigInt(epoch.epoch), source.amount)
          : 0n;
      recipientReceives += source.amount - fee;
    }

    return { instructions, networkFeeLamports, accountRentLamports, recipientReceives };
  } catch (error) {
    if (error instanceof SolanaError) throw error;
    throw normalizeSolanaError(error, "BUILD_TX_FAILED");
  }
}

export async function sendSplTransfer(params: {
  config: SolanaChainConfig;
  fromSecretKey: Uint8Array;
  mintAddress: string;
  recipient: string;
  amount: bigint;
  expectedDecimals?: number;
  onSubmitted?: OnSubmitted;
}): Promise<SolanaSendResult> {
  const { config, fromSecretKey, onSubmitted, ...transfer } = params;

  let signer: Keypair;
  try {
    signer = Keypair.fromSecretKey(fromSecretKey);
  } catch {
    throw solanaErrorFor("SIGNING_FAILED");
  }

  const plan = await prepareSplTransfer({
    config,
    ownerAddress: signer.publicKey.toBase58(),
    ...transfer,
  });

  return signAndBroadcastSolanaTransaction({
    config,
    transaction: new Transaction().add(...plan.instructions),
    signer,
    onSubmitted,
  });
}
