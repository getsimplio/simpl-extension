// src/chains/solana/solana.preview.ts
//
// What a site-supplied Solana transaction would do to the user's balances, for
// the approval window. Two layers:
//   - readSolanaTransaction: offline. Decodes the bytes, checks that the account
//     is a required signer, lists programs and flags instructions that hand over
//     control of an account.
//   - previewSolanaTransaction: asks an RPC node to simulate the same bytes and
//     compares the user's accounts before and after.
//
// The result is an estimate, not a guarantee: a program can behave differently
// once the transaction lands. Only public data goes to the RPC node (the unsigned
// transaction and account addresses); nothing is signed, logged or broadcast.

import {
  PublicKey,
  SystemProgram,
  VersionedTransaction,
  type AccountInfo,
  type AddressLookupTableAccount,
  type Connection,
} from "@solana/web3.js";
import { SOLANA_MAINNET } from "./solana.config";
import { solanaErrorFor } from "./solana.errors";
import { formatTokenAmount, lamportsToSol } from "./solana.format";
import { withSolanaRead } from "./solana.rpc";
import { resolveTokenMetadata } from "./solana.tokens";

// A serialized Solana transaction never exceeds one network packet.
const MAX_TRANSACTION_BYTES = 1232;
// The protocol allows 100, but the primary public node refuses more than 10.
const MAX_ACCOUNTS_PER_READ = 10;
const PREVIEW_TIMEOUT_MS = 15_000;

const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112";
const SYSTEM_PROGRAM = SystemProgram.programId.toBase58();
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const STAKE_PROGRAM = "Stake11111111111111111111111111111111111111";

const PROGRAM_NAMES: Record<string, string> = {
  [SYSTEM_PROGRAM]: "System",
  [TOKEN_PROGRAM]: "Token",
  [TOKEN_2022_PROGRAM]: "Token-2022",
  [STAKE_PROGRAM]: "Stake",
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: "Associated Token",
  ComputeBudget111111111111111111111111111111: "Compute Budget",
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: "Jupiter",
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: "Memo",
};

// Things that outlive the transaction, so a plain balance change hides them.
export type SolanaRisk =
  // Someone else may later spend tokens from the user's token account.
  | "delegate"
  // A token account (or the right to close it) passes to someone else.
  | "tokenOwner"
  // The wallet account itself passes to another program.
  | "accountOwner"
  // Control of a stake account passes to someone else.
  | "stakeAuthority"
  // The signed transaction never expires and can be sent at any later time.
  | "neverExpires";

export type SolanaBalanceChange = {
  // null for native SOL.
  mint: string | null;
  symbol: string;
  // Unsigned decimal amount.
  amount: string;
  direction: "out" | "in";
  // False when the token is not on the wallet's own list: its label is the mint.
  known: boolean;
};

export type SolanaTransactionPreview = {
  // ok: simulated. failed: the network says it would fail. unavailable: no node
  // answered, so the amounts are unknown.
  status: "ok" | "failed" | "unavailable";
  changes: SolanaBalanceChange[];
  risks: SolanaRisk[];
  programs: string[];
};

export type SolanaTransactionFacts = {
  transaction: VersionedTransaction;
  risks: SolanaRisk[];
  programs: string[];
};

function readU32(data: Uint8Array): number {
  if (data.length < 4) return -1;
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0, true);
}

function instructionRisk(program: string, data: Uint8Array): SolanaRisk | null {
  if (program === TOKEN_PROGRAM || program === TOKEN_2022_PROGRAM) {
    if (data[0] === 4 || data[0] === 13) return "delegate";
    if (data[0] === 6) return "tokenOwner";
  }
  if (program === SYSTEM_PROGRAM) {
    const kind = readU32(data);
    if (kind === 1 || kind === 10) return "accountOwner";
    if (kind === 4) return "neverExpires";
  }
  if (program === STAKE_PROGRAM && [1, 8, 10, 11].includes(readU32(data))) {
    return "stakeAuthority";
  }
  return null;
}

// Decode a base64 transaction for `owner`. Throws a coded SolanaError when the
// bytes are not a transaction or `owner` is not one of its required signers.
export function readSolanaTransaction(
  transactionBase64: string,
  owner: string,
): SolanaTransactionFacts {
  let transaction: VersionedTransaction;
  try {
    const binary = atob(transactionBase64);
    if (binary.length > MAX_TRANSACTION_BYTES) throw new Error("too large");
    transaction = VersionedTransaction.deserialize(
      Uint8Array.from(binary, (char) => char.charCodeAt(0)),
    );
  } catch {
    throw solanaErrorFor("BUILD_TX_FAILED", "Invalid Solana transaction.");
  }

  const { message } = transaction;
  const signers = message.staticAccountKeys
    .slice(0, message.header.numRequiredSignatures)
    .map((key) => key.toBase58());
  if (!signers.includes(owner)) throw solanaErrorFor("WRONG_SIGNER");

  const programs = new Set<string>();
  const risks = new Set<SolanaRisk>();
  for (const instruction of message.compiledInstructions) {
    // Program ids are always static keys, never loaded from a lookup table.
    const program = message.staticAccountKeys[instruction.programIdIndex]?.toBase58();
    if (!program) throw solanaErrorFor("BUILD_TX_FAILED", "Invalid Solana transaction.");
    programs.add(PROGRAM_NAMES[program] ?? program);
    const risk = instructionRisk(program, instruction.data);
    if (risk) risks.add(risk);
  }

  return { transaction, risks: [...risks], programs: [...programs] };
}

type AccountState = { lamports: number; owner: string; data: Uint8Array };

type TokenAccountState = {
  mint: string;
  owner: string;
  amount: bigint;
  delegate: string | null;
  closeAuthority: string | null;
};

function fromAccountInfo(info: AccountInfo<Uint8Array> | null): AccountState | null {
  return info
    ? { lamports: info.lamports, owner: info.owner.toBase58(), data: info.data }
    : null;
}

// Token and Token-2022 accounts share this 165-byte prefix. Token-2022 accounts
// with extensions are longer and carry an account-type byte (2) after it, which
// tells them apart from mints.
function readTokenAccount(account: AccountState | null): TokenAccountState | null {
  if (!account) return null;
  const { data, owner } = account;
  const isTokenAccount =
    (owner === TOKEN_PROGRAM && data.length === 165) ||
    (owner === TOKEN_2022_PROGRAM &&
      (data.length === 165 || (data.length > 165 && data[165] === 2)));
  if (!isTokenAccount) return null;

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const key = (offset: number) => new PublicKey(data.subarray(offset, offset + 32)).toBase58();
  // State 0 is an uninitialized account.
  if (data[108] === 0) return null;
  return {
    mint: key(0),
    owner: key(32),
    amount: view.getBigUint64(64, true),
    delegate: view.getUint32(72, true) === 1 ? key(76) : null,
    closeAuthority: view.getUint32(129, true) === 1 ? key(133) : null,
  };
}

async function readAccounts(
  connection: Connection,
  keys: PublicKey[],
): Promise<(AccountState | null)[]> {
  const batches: Promise<(AccountInfo<Uint8Array> | null)[]>[] = [];
  for (let i = 0; i < keys.length; i += MAX_ACCOUNTS_PER_READ) {
    batches.push(connection.getMultipleAccountsInfo(keys.slice(i, i + MAX_ACCOUNTS_PER_READ)));
  }
  return (await Promise.all(batches)).flat().map(fromAccountInfo);
}

// Simulate on one connection and diff the owner's balances. Exported for the
// check script, which passes a stand-in connection.
export async function simulateSolanaPreview(
  connection: Connection,
  facts: SolanaTransactionFacts,
  owner: string,
): Promise<SolanaTransactionPreview> {
  const { transaction, programs } = facts;
  const { message } = transaction;

  const tables: AddressLookupTableAccount[] = [];
  for (const lookup of message.addressTableLookups) {
    const table = (await connection.getAddressLookupTable(lookup.accountKey)).value;
    if (!table) throw solanaErrorFor("ALT_LOOKUP_FAILED");
    tables.push(table);
  }
  const accountKeys = message.getAccountKeys({ addressLookupTableAccounts: tables });
  const writable: PublicKey[] = [];
  for (let i = 0; i < accountKeys.length; i += 1) {
    const key = accountKeys.get(i);
    if (key && message.isAccountWritable(i)) writable.push(key);
  }

  const [before, simulation] = await Promise.all([
    readAccounts(connection, writable),
    connection.simulateTransaction(transaction, {
      sigVerify: false,
      replaceRecentBlockhash: true,
      accounts: { encoding: "base64", addresses: writable.map((key) => key.toBase58()) },
    }),
  ]);

  if (simulation.value.err) {
    return { status: "failed", changes: [], risks: facts.risks, programs };
  }
  const afterRaw = simulation.value.accounts;
  if (!afterRaw || afterRaw.length !== writable.length) {
    throw solanaErrorFor("SIMULATION_FAILED");
  }
  const after = afterRaw.map((account): AccountState | null =>
    account
      ? {
          lamports: account.lamports,
          owner: String(account.owner),
          data: Uint8Array.from(atob(account.data[0] ?? ""), (char) => char.charCodeAt(0)),
        }
      : null,
  );

  const risks = new Set<SolanaRisk>(facts.risks);
  const tokenDeltas = new Map<string, bigint>();
  let lamportsDelta = 0n;
  const add = (mint: string, amount: bigint) =>
    tokenDeltas.set(mint, (tokenDeltas.get(mint) ?? 0n) + amount);

  writable.forEach((key, index) => {
    const pre = before[index] ?? null;
    const post = after[index] ?? null;

    if (key.toBase58() === owner) {
      lamportsDelta = BigInt(post?.lamports ?? 0) - BigInt(pre?.lamports ?? 0);
      if (post && post.lamports > 0 && post.owner !== SYSTEM_PROGRAM) risks.add("accountOwner");
      return;
    }

    const preToken = readTokenAccount(pre);
    const postToken = readTokenAccount(post);
    const wasOwned = preToken?.owner === owner;
    const isOwned = postToken?.owner === owner;
    if (preToken && wasOwned) add(preToken.mint, -preToken.amount);
    if (postToken && isOwned) {
      add(postToken.mint, postToken.amount);
      const { delegate, closeAuthority } = postToken;
      if (delegate && delegate !== owner && delegate !== preToken?.delegate) risks.add("delegate");
      if (closeAuthority && closeAuthority !== owner && closeAuthority !== preToken?.closeAuthority) {
        risks.add("tokenOwner");
      }
    } else if (wasOwned && postToken) {
      risks.add("tokenOwner");
    }
  });

  const mints = [...tokenDeltas].filter(([, delta]) => delta !== 0n).map(([mint]) => mint);
  const mintAccounts = mints.length
    ? await readAccounts(connection, mints.map((mint) => new PublicKey(mint)))
    : [];

  const changes: SolanaBalanceChange[] = [];
  if (lamportsDelta !== 0n) {
    changes.push({
      mint: null,
      symbol: "SOL",
      amount: lamportsToSol(lamportsDelta < 0n ? -lamportsDelta : lamportsDelta),
      direction: lamportsDelta < 0n ? "out" : "in",
      known: true,
    });
  }
  mints.forEach((mint, index) => {
    const delta = tokenDeltas.get(mint) ?? 0n;
    // The decimals byte sits at offset 44 of every mint account. A wrong scale
    // would show a wrong amount, so a missing mint fails the whole preview.
    const decimals = mintAccounts[index]?.data[44];
    if (decimals === undefined) throw solanaErrorFor("SIMULATION_FAILED");
    const meta = resolveTokenMetadata(mint);
    changes.push({
      mint,
      symbol: mint === WRAPPED_SOL_MINT ? "WSOL" : meta.symbol,
      amount: formatTokenAmount(delta < 0n ? -delta : delta, decimals),
      direction: delta < 0n ? "out" : "in",
      known: meta.isVerified,
    });
  });
  // What leaves the wallet comes first.
  changes.sort((a, b) => (a.direction === b.direction ? 0 : a.direction === "out" ? -1 : 1));

  return { status: "ok", changes, risks: [...risks], programs };
}

// Preview for the approval window. Never throws for a network problem: it says
// "unavailable" so the window can tell the user that the amounts are unknown.
export async function previewSolanaTransaction(
  transactionBase64: string,
  owner: string,
): Promise<SolanaTransactionPreview> {
  const facts = readSolanaTransaction(transactionBase64, owner);
  const unavailable: SolanaTransactionPreview = {
    status: "unavailable",
    changes: [],
    risks: facts.risks,
    programs: facts.programs,
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      withSolanaRead(SOLANA_MAINNET, (connection) =>
        simulateSolanaPreview(connection, facts, owner),
      ),
      new Promise<SolanaTransactionPreview>((resolve) => {
        timer = setTimeout(() => resolve(unavailable), PREVIEW_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return unavailable;
  } finally {
    clearTimeout(timer);
  }
}
