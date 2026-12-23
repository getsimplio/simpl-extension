// scripts/check-solana-preview.ts
//
// What the approval window says about a site's Solana transaction: signer and
// size checks, flagged instructions, and balance changes read from a simulated
// result. A stand-in connection answers instead of an RPC node, so there is no
// network here. Run with: npm run check:solana-preview

import {
  Keypair,
  PublicKey,
  StakeProgram,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type Connection,
} from "@solana/web3.js";
import {
  AuthorityType,
  createApproveInstruction,
  createSetAuthorityInstruction,
  createTransferCheckedInstruction,
} from "@solana/spl-token";
import {
  readSolanaTransaction,
  simulateSolanaPreview,
} from "../src/chains/solana/solana.preview";

let failures = 0;
function check(name: string, passed: boolean, detail?: unknown): void {
  if (passed) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.log(`  ✗ ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const user = Keypair.generate();
const other = Keypair.generate().publicKey;
const userKey = user.publicKey.toBase58();
const tokenAccount = Keypair.generate().publicKey;
const otherTokenAccount = Keypair.generate().publicKey;
const unknownMint = Keypair.generate().publicKey;
const BLOCKHASH = Keypair.generate().publicKey.toBase58();

function encode(instructions: TransactionInstruction[], payer = user.publicKey): string {
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: BLOCKHASH,
    instructions,
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString("base64");
}

type Account = { lamports: number; owner: PublicKey; data: Uint8Array };

const wallet = (lamports: number, owner = SystemProgram.programId): Account => ({
  lamports,
  owner,
  data: new Uint8Array(),
});

function token(
  mint: PublicKey,
  owner: PublicKey,
  amount: bigint,
  extra: { delegate?: PublicKey; closeAuthority?: PublicKey } = {},
): Account {
  const data = new Uint8Array(165);
  const view = new DataView(data.buffer);
  data.set(mint.toBytes(), 0);
  data.set(owner.toBytes(), 32);
  view.setBigUint64(64, amount, true);
  data[108] = 1;
  if (extra.delegate) {
    view.setUint32(72, 1, true);
    data.set(extra.delegate.toBytes(), 76);
  }
  if (extra.closeAuthority) {
    view.setUint32(129, 1, true);
    data.set(extra.closeAuthority.toBytes(), 133);
  }
  return { lamports: 2_039_280, owner: TOKEN_PROGRAM, data };
}

function mint(decimals: number): Account {
  const data = new Uint8Array(82);
  data[44] = decimals;
  return { lamports: 1, owner: TOKEN_PROGRAM, data };
}

function connection(
  before: Record<string, Account>,
  after: Record<string, Account>,
  err: unknown = null,
): Connection {
  return {
    // The primary public node refuses reads of more than 10 accounts.
    getMultipleAccountsInfo: async (keys: PublicKey[]) => {
      if (keys.length > 10) throw new Error("A maximum of 10 accounts is allowed");
      return keys.map((key) => before[key.toBase58()] ?? null);
    },
    simulateTransaction: async (
      _tx: VersionedTransaction,
      config: { accounts: { addresses: string[] } },
    ) => ({
      value: {
        err,
        accounts: config.accounts.addresses.map((address) => {
          const account = after[address];
          return account
            ? {
                lamports: account.lamports,
                owner: account.owner.toBase58(),
                data: [Buffer.from(account.data).toString("base64"), "base64"],
              }
            : null;
        }),
      },
    }),
  } as unknown as Connection;
}

const preview = (
  tx: string,
  before: Record<string, Account>,
  after: Record<string, Account>,
  err?: unknown,
) => simulateSolanaPreview(connection(before, after, err), readSolanaTransaction(tx, userKey), userKey);

const transferSol = SystemProgram.transfer({
  fromPubkey: user.publicKey,
  toPubkey: other,
  lamports: 1,
});
const moveTokens = createTransferCheckedInstruction(
  tokenAccount,
  USDC,
  otherTokenAccount,
  user.publicKey,
  1n,
  6,
);

console.log("Reading the transaction:");
const refuses = (name: string, tx: string) => {
  let refused = false;
  try {
    readSolanaTransaction(tx, userKey);
  } catch {
    refused = true;
  }
  check(name, refused);
};
refuses("text that is not a transaction is refused", "not a transaction");
refuses("a transaction for another signer is refused", encode([
  SystemProgram.transfer({ fromPubkey: other, toPubkey: user.publicKey, lamports: 1 }),
], other));
refuses("bytes over the packet limit are refused", Buffer.alloc(1233, 1).toString("base64"));

const risksOf = (instruction: TransactionInstruction) =>
  readSolanaTransaction(encode([instruction]), userKey).risks.join();
check("a plain transfer raises no flag", risksOf(transferSol) === "");
check("approve is flagged", risksOf(createApproveInstruction(tokenAccount, other, user.publicKey, 5n)) === "delegate");
check("setAuthority is flagged", risksOf(createSetAuthorityInstruction(
  tokenAccount, user.publicKey, AuthorityType.AccountOwner, other)) === "tokenOwner");
check("assign is flagged", risksOf(SystemProgram.assign({
  accountPubkey: user.publicKey, programId: other })) === "accountOwner");
check("a durable nonce is flagged", risksOf(SystemProgram.nonceAdvance({
  noncePubkey: other, authorizedPubkey: user.publicKey })) === "neverExpires");
check("a stake authority change is flagged", risksOf(StakeProgram.authorize({
  stakePubkey: other,
  authorizedPubkey: user.publicKey,
  newAuthorizedPubkey: other,
  stakeAuthorizationType: { index: 0 },
}).instructions[0]!) === "stakeAuthority");

console.log("\nBalance changes:");
const swap = await preview(
  encode([transferSol, moveTokens]),
  {
    [userKey]: wallet(3_000_000_000),
    [tokenAccount.toBase58()]: token(USDC, user.publicKey, 10_000_000n),
    [USDC.toBase58()]: mint(6),
  },
  {
    [userKey]: wallet(1_499_995_000),
    [tokenAccount.toBase58()]: token(USDC, user.publicKey, 220_250_000n),
  },
);
check("a swap shows what leaves first, then what arrives",
  swap.changes.map((c) => `${c.direction} ${c.amount} ${c.symbol}`).join("; ") ===
    "out 1.500005 SOL; in 210.25 USDC", swap);
check("a clean swap raises no flag", swap.risks.length === 0, swap.risks);

const unknown = await preview(
  encode([moveTokens]),
  {
    [userKey]: wallet(10),
    [tokenAccount.toBase58()]: token(unknownMint, user.publicKey, 700n),
    [unknownMint.toBase58()]: mint(2),
  },
  {
    [userKey]: wallet(10),
    [tokenAccount.toBase58()]: token(unknownMint, user.publicKey, 0n),
  },
);
check("a token off the wallet's list is marked and keeps its full mint",
  unknown.changes.length === 1 && unknown.changes[0]!.known === false &&
    unknown.changes[0]!.amount === "7" && unknown.changes[0]!.mint === unknownMint.toBase58(), unknown);

const stolen = await preview(
  encode([moveTokens]),
  {
    [userKey]: wallet(10),
    [tokenAccount.toBase58()]: token(USDC, user.publicKey, 9_000_000n),
    [USDC.toBase58()]: mint(6),
  },
  {
    [userKey]: wallet(10, other),
    [tokenAccount.toBase58()]: token(USDC, other, 9_000_000n),
  },
);
check("a token account that changes hands counts as leaving",
  stolen.changes[0]?.direction === "out" && stolen.changes[0]?.amount === "9", stolen);
check("hidden owner changes are flagged",
  stolen.risks.includes("tokenOwner") && stolen.risks.includes("accountOwner"), stolen.risks);

const delegated = await preview(
  encode([moveTokens]),
  { [userKey]: wallet(10), [tokenAccount.toBase58()]: token(USDC, user.publicKey, 5n) },
  {
    [userKey]: wallet(10),
    [tokenAccount.toBase58()]: token(USDC, user.publicKey, 5n, { delegate: other }),
  },
);
check("a delegate set inside another program is flagged",
  delegated.risks.join() === "delegate" && delegated.changes.length === 0, delegated);

const failed = await preview(encode([transferSol]), {}, {}, { InstructionError: [0, "Custom"] });
check("a failing transaction shows no amounts", failed.status === "failed" && failed.changes.length === 0);

if (failures > 0) {
  console.log(`\nSOLANA PREVIEW CHECK FAILED (${failures})`);
  process.exit(1);
}
console.log("\nSOLANA PREVIEW CHECK PASSED");
