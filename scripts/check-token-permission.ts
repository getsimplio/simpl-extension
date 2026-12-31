// scripts/check-token-permission.ts
//
// What the approval windows say about a request that hands out token access:
// on-chain approvals and the signatures that work like one. No network.
// Run with: npm run check:token-permission

import { AbiCoder, id } from "ethers";
import {
  readNftTransfer,
  readTransactionPermission,
  readTypedDataPermission,
  signedPrimaryType,
} from "../src/core/security/token-permission";

let failures = 0;
function check(name: string, passed: boolean, detail?: unknown): void {
  if (passed) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.log(`  ✗ ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
const UNKNOWN = "0x00000000000000000000000000000000000000AA";
const SPENDER = "0x1111111111111111111111111111111111111111";
const OWNER = "0x2222222222222222222222222222222222222222";
const MAX = (1n << 256n) - 1n;

function call(signature: string, values: unknown[]): string {
  const types = signature.slice(signature.indexOf("(") + 1, -1).split(",");
  return id(signature).slice(0, 10) + AbiCoder.defaultAbiCoder().encode(types, values).slice(2);
}

console.log("START TOKEN PERMISSION CHECK\n\nTransactions:");
{
  const single = readNftTransfer(call("safeTransferFrom(address,address,uint256)", [OWNER, SPENDER, 1204n]));
  check("an NFT transfer names the recipient and the token",
    single?.from === OWNER && single.recipient === SPENDER && single.tokenId === "1204" && single.quantity === "1", single);
  const several = readNftTransfer(
    call("safeTransferFrom(address,address,uint256,uint256,bytes)", [OWNER, SPENDER, 7n, 3n, "0x"]));
  check("an ERC-1155 transfer names the quantity", several?.tokenId === "7" && several.quantity === "3", several);
  check("other calls and cut-off data are not NFT transfers",
    readNftTransfer(call("transfer(address,uint256)", [SPENDER, 1n])) === null &&
      readNftTransfer("0x42842e0e00") === null && readNftTransfer(undefined) === null);
}
{
  const approve = (amount: bigint, to = USDT, chainId = 1) =>
    readTransactionPermission(call("approve(address,uint256)", [SPENDER, amount]), to, chainId);

  const limited = approve(1_234_500_000n);
  check("a limited approval shows the token, amount and spender",
    limited?.kind === "allowance" && limited.spender === SPENDER &&
      limited.grants[0]?.symbol === "USDT" && limited.grants[0].amount === "1,234.5" &&
      !limited.needsConsent, limited);
  for (const [label, amount] of [
    ["2^256 - 1", MAX], ["2^256 - 2", MAX - 1n], ["2^160 - 1", (1n << 160n) - 1n], ["2^96 - 1", (1n << 96n) - 1n],
  ] as const) {
    const p = approve(amount);
    check(`${label} is unlimited and needs consent`, p?.grants[0]?.unlimited === true && p.needsConsent, p);
  }
  check("a zero limit on a known token removes access", approve(0n)?.kind === "revoke");
  const zeroUnknown = approve(0n, UNKNOWN);
  check("a zero on an unknown contract is not called a removal (it can be NFT 0)",
    zeroUnknown?.kind === "allowance" && zeroUnknown.needsConsent, zeroUnknown);
  const unknown = approve(5_000_000n, UNKNOWN);
  check("an unknown token shows the raw number and needs consent",
    unknown?.grants[0]?.symbol === undefined && unknown?.grants[0]?.amount === "5,000,000" && unknown.needsConsent, unknown);
  check("a token is known only on its own network", approve(1n, USDT, 56)?.grants[0]?.symbol === undefined);

  const increase = readTransactionPermission(call("increaseAllowance(address,uint256)", [SPENDER, 1_000_000n]), USDC, 1);
  check("increaseAllowance raises a limit", increase?.kind === "increase" && increase.grants[0]?.amount === "1", increase);

  const all = readTransactionPermission(call("setApprovalForAll(address,bool)", [SPENDER, true]), UNKNOWN, 1);
  check("setApprovalForAll(true) is the whole collection and needs consent",
    all?.kind === "collection" && all.needsConsent && all.spender === SPENDER, all);
  check("setApprovalForAll(false) removes access",
    readTransactionPermission(call("setApprovalForAll(address,bool)", [SPENDER, false]), UNKNOWN, 1)?.kind === "revoke");

  const permit2 = readTransactionPermission(
    call("approve(address,address,uint160,uint48)", [USDC, SPENDER, (1n << 160n) - 1n, 1_900_000_000n]), UNKNOWN, 1);
  check("a Permit2 approval names the token inside the call",
    permit2?.grants[0]?.symbol === "USDC" && permit2.grants[0].unlimited && permit2.expiry?.at === 1_900_000_000, permit2);

  check("a plain transfer is not an approval",
    readTransactionPermission(call("transfer(address,uint256)", [SPENDER, 1n]), USDT, 1) === null);
  check("cut call data is not read", readTransactionPermission("0x095ea7b3" + "0".repeat(100), USDT, 1) === null);
  check("no data is not an approval", readTransactionPermission(undefined, USDT, 1) === null);
}

console.log("\nSignatures:");
{
  const f = (list: string) => list.split(",").map((item) => {
    const [type, name] = item.trim().split(" ");
    return { type: type!, name: name! };
  });
  const domain = { name: "USD Coin", version: "2", chainId: 1, verifyingContract: USDC };
  const permitTypes = { EIP712Domain: [], Permit: f("address owner, address spender, uint256 value, uint256 nonce, uint256 deadline") };
  const permit = {
    domain, primaryType: "Permit", types: permitTypes,
    message: { owner: OWNER, spender: SPENDER, value: "2500000", nonce: 0, deadline: 1_900_000_000 },
  };
  const p = readTypedDataPermission(permit);
  check("Permit shows token, amount, spender, network and end",
    p?.signed === true && p.needsConsent && p.grants[0]?.symbol === "USDC" && p.grants[0].amount === "2.5" &&
      p.spender === SPENDER && p.chainId === 1 && p.expiry?.at === 1_900_000_000, p);
  const forever = readTypedDataPermission({ ...permit, message: { ...permit.message, value: MAX.toString(), deadline: MAX.toString() } });
  check("an unlimited Permit without an end says so", forever?.grants[0]?.unlimited === true && forever.expiry?.at === null, forever);
  check("fields that are not signed are ignored",
    readTypedDataPermission({ ...permit, message: { ...permit.message, allowed: false } })?.grants[0]?.amount === "2.5");
  check("a wrong primaryType label does not hide a Permit",
    readTypedDataPermission({ ...permit, primaryType: "Login" })?.kind === "allowance" &&
      signedPrimaryType({ ...permit, primaryType: "Login" }) === "Permit");

  const dai = readTypedDataPermission({
    domain: { ...domain, verifyingContract: UNKNOWN }, primaryType: "Permit",
    types: { Permit: f("address holder, address spender, uint256 nonce, uint256 expiry, bool allowed") },
    message: { holder: OWNER, spender: SPENDER, nonce: 0, expiry: 0, allowed: true },
  });
  check("the DAI form is unlimited and never ends", dai?.grants[0]?.unlimited === true && dai.expiry?.at === null, dai);

  const permit2Domain = { name: "Permit2", chainId: 1, verifyingContract: "0x000000000022D473030F116dDEE9F6B43aC78BA3" };
  const details = (token: string, amount: string) => ({ token, amount, expiration: 1_900_000_000, nonce: 0 });
  const batch = readTypedDataPermission({
    domain: permit2Domain, primaryType: "PermitBatch",
    types: {
      PermitBatch: f("PermitDetails[] details, address spender, uint256 sigDeadline"),
      PermitDetails: f("address token, uint160 amount, uint48 expiration, uint48 nonce"),
    },
    message: { details: [details(USDC, "1000000"), details(USDT, ((1n << 160n) - 1n).toString())], spender: SPENDER, sigDeadline: 1_800_000_000 },
  });
  check("a Permit2 batch lists every token",
    batch?.grants.length === 2 && batch.grants[0]?.amount === "1" && batch.grants[1]?.unlimited === true && batch.expiry?.of === "permission", batch);

  const transfer = readTypedDataPermission({
    domain: permit2Domain, primaryType: "PermitTransferFrom",
    types: {
      PermitTransferFrom: f("TokenPermissions permitted, address spender, uint256 nonce, uint256 deadline"),
      TokenPermissions: f("address token, uint256 amount"),
    },
    message: { permitted: { token: USDC, amount: "7000000" }, spender: SPENDER, nonce: 1, deadline: 1_900_000_000 },
  });
  check("a Permit2 transfer takes the amount once", transfer?.kind === "transfer" && transfer.grants[0]?.amount === "7" && transfer.needsConsent, transfer);

  const auth = readTypedDataPermission({
    domain, primaryType: "TransferWithAuthorization",
    types: { TransferWithAuthorization: f("address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce") },
    message: { from: OWNER, to: SPENDER, value: "9000000", validAfter: 0, validBefore: 1_900_000_000, nonce: "0x" + "0".repeat(64) },
  });
  check("an EIP-3009 authorization is a transfer", auth?.kind === "transfer" && auth.spender === SPENDER && auth.grants[0]?.amount === "9", auth);

  check("other typed data is not a permission",
    readTypedDataPermission({ domain, primaryType: "Mail", types: { Mail: f("address to, string contents") }, message: { to: OWNER, contents: "hi" } }) === null);
  check("unreadable values are not guessed",
    readTypedDataPermission({ ...permit, message: { ...permit.message, value: "lots" } }) === null);
  check("nothing in, nothing out", readTypedDataPermission(null) === null);
}

console.log("");
if (failures > 0) {
  console.log(`TOKEN PERMISSION CHECK FAILED — ${failures} failing check(s)`);
  process.exit(1);
}
console.log("TOKEN PERMISSION CHECK PASSED");
