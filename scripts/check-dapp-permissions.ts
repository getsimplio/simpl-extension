// scripts/check-dapp-permissions.ts
//
// dApp permission regression gate. Static checks that a connected dApp cannot
// silently change wallet-global state or sign after revoke:
//   - simpl_switchAccount / simpl_setActiveAccount route through explicit
//     approval (no inline selectAccount in the request handler),
//   - simpl_switchChain / wallet_switchEthereumChain are connection-guarded +
//     approval-gated,
//   - a request keeps the account and network it was made for,
//   - every request gets its own window, one after another,
//   - the active account is only changed inside the approval handler,
//   - sensitive dApp methods are connection-guarded,
//   - revoke removes the origin from connectedSites (which gates every method).
//
// Run: npm run check:dapp

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");

let failures = 0;
function check(name: string, passed: boolean, detail?: string): void {
  if (passed) {
    console.log(`  ✓ ${name}`);
  } else {
    failures += 1;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const sw = readFileSync(resolve(root, "src/background/service-worker.ts"), "utf8");

// Extract the `{ ... }` body of a `case "<method>":` block via brace matching.
// Handles stacked fall-through labels (e.g. `case "a":\n case "b": { ... }`) by
// starting at the first `{` after the label and matching to its close.
function caseSlice(method: string): string {
  const label = sw.indexOf(`case "${method}"`);
  if (label === -1) return "";
  const open = sw.indexOf("{", label);
  if (open === -1) return "";
  let depth = 0;
  for (let i = open; i < sw.length; i += 1) {
    if (sw[i] === "{") depth += 1;
    else if (sw[i] === "}") {
      depth -= 1;
      if (depth === 0) return sw.slice(label, i + 1);
    }
  }
  return sw.slice(label, label + 4000);
}

console.log("START dApp PERMISSION REGRESSION CHECK\n");

// ── simpl_switchAccount: must NOT switch silently ───────────────────────────
console.log("simpl_switchAccount / simpl_setActiveAccount:");
const switchAcctSlice = caseSlice("simpl_switchAccount");
check("handler exists", switchAcctSlice.length > 0);
check(
  "routes through explicit approval (kind: switch_account)",
  /kind:\s*"switch_account"/.test(switchAcctSlice),
);
check(
  "does NOT call walletService.selectAccount inline in the request handler",
  !/walletService\.selectAccount/.test(switchAcctSlice),
);
check(
  "connection-guarded (getDappConnectionForOrigin)",
  /getDappConnectionForOrigin/.test(switchAcctSlice),
);
// The active account may only change inside the approval handler.
const approveHandlerIdx = sw.indexOf("SIMPL_DAPP_APPROVE");
check(
  "selectAccount is only reachable via the SIMPL_DAPP_APPROVE handler",
  approveHandlerIdx !== -1 &&
    sw.indexOf("walletService.selectAccount") > approveHandlerIdx,
);

// ── simpl_switchChain: connection + approval gated (if present in mainline) ──
console.log("\nsimpl_switchChain:");
const switchChainSlice = caseSlice("simpl_switchChain");
if (switchChainSlice.length === 0) {
  check("not in mainline — nothing to guard", true);
} else {
  check("connection-guarded (getDappConnectionForOrigin)", /getDappConnectionForOrigin/.test(switchChainSlice));
  check("approval-gated (kind: switch_chain + openDappApprovalWindow)",
    /kind:\s*"switch_chain"/.test(switchChainSlice) && /openDappApprovalWindow/.test(switchChainSlice));
  check("does NOT call setSelectedChainId inline in the request handler",
    !/walletService\.setSelectedChainId/.test(switchChainSlice));
}

// ── wallet_switchEthereumChain: a window every time, granted network or not ──
console.log("\nwallet_switchEthereumChain:");
const ethSwitchSlice = caseSlice("wallet_switchEthereumChain");
check("connection-guarded (getDappConnectionForOrigin)", /getDappConnectionForOrigin/.test(ethSwitchSlice));
check("always opens an approval (kind: switch_chain)",
  /kind:\s*"switch_chain"/.test(ethSwitchSlice) && /openDappApprovalWindow/.test(ethSwitchSlice));
check("does NOT change the network inline, even when it is already granted",
  !/setSelectedChainId|hasChainPermission/.test(ethSwitchSlice));
check("no site request handler changes the network, only the SIMPL_DAPP_APPROVE handler",
  !/setSelectedChainId/.test(sw.slice(sw.indexOf("async function handleDappRequest"), approveHandlerIdx)));

// ── a request keeps the account and network it was made for ─────────────────
console.log("\nPinned account and network:");
for (const method of ["eth_requestAccounts", "personal_sign", "eth_signTypedData_v4", "eth_sendTransaction"]) {
  check(`${method} stores the account and network`, /\.\.\.pinned,/.test(caseSlice(method)));
}
check("tron_sign stores the account", /kind: "tron_sign",\s*account: \{/.test(caseSlice("tron_signTransaction")));
const approveHandler = sw.slice(approveHandlerIdx);
check("approval refuses another account",
  /pending\.account\.id !== bootstrap\.selectedAccount\?\.id/.test(approveHandler));
check("a transaction is sent on the network from the request",
  /sendPreparedTransactionForChain\(\{\s*chainId: pending\.chainId,\s*expectedAccountId/.test(approveHandler) &&
    !/sendSelectedPreparedTransaction/.test(approveHandler));
check("the window shows the stored network",
  /networkName: chainName\(pending\.chainId\)/.test(sw));

// ── request queue ───────────────────────────────────────────────────────────
console.log("\nRequest queue:");
check("requests are only added through openDappApprovalWindow",
  (sw.match(/pendingDappApprovals\.set\(/g) ?? []).length === 1);
check("the next request is shown after an answer and after the window is closed",
  /function closeDappApprovalWindow[\s\S]{0,500}await showNextDappApproval\(\)/.test(sw) &&
    /onRemoved\?\.addListener[\s\S]{0,500}void showNextDappApproval\(\)/.test(sw));
check("one site can't fill the queue", /waiting\.length >= MAX_PENDING_DAPP_APPROVALS_PER_ORIGIN/.test(sw));

// ── sensitive methods require an active permission ──────────────────────────
console.log("\nSensitive dApp methods require an active permission:");
for (const method of ["eth_sendTransaction", "personal_sign", "eth_signTypedData_v4"]) {
  const slice = caseSlice(method);
  check(
    `${method} resolves an active permission (getActiveOriginPermission)`,
    /getActiveOriginPermission/.test(slice),
  );
}
check(
  "simpl_getAccounts is connection-guarded",
  /getDappConnectionForOrigin/.test(caseSlice("simpl_getAccounts")),
);
check(
  "the Bitcoin change address goes to the dashboard only",
  /origin === DASHBOARD_ORIGIN\s*\? accounts\.map\(\(a\) => withBitcoinChange/.test(caseSlice("simpl_getAccounts")) &&
    (sw.match(/btcChange/g) ?? []).length === 2 &&
    (sw.match(/withBitcoinChange/g) ?? []).length === 2,
);

check(
  "other sites get only the accounts and addresses they were granted",
  /toGrantedAccountMeta/.test(caseSlice("simpl_getAccounts")) &&
    /function toGrantedAccountMeta[\s\S]{0,300}hasAccountPermission\(perm, account\.address\)/.test(sw),
);
check(
  "account events are scoped to each site's own grant",
  !/broadcastProviderEvent\("accountsChanged", \[/.test(sw) &&
    !/"simpl_accountsChanged",\s*nextState\.accounts/.test(sw),
);

// ── permission scoping (account / chain / method) ───────────────────────────
console.log("\nPermission scoping:");
const acctsSlice = caseSlice("eth_accounts");
check(
  "eth_accounts returns only permitted addresses (getPermittedAddresses), never the raw selected address",
  /getPermittedAddresses/.test(acctsSlice) && !/result:\s*connected\s*&&\s*address/.test(acctsSlice),
);
const reqAcctsSlice = caseSlice("eth_requestAccounts");
check("eth_requestAccounts gates on an active permission", /getActiveOriginPermission/.test(reqAcctsSlice));
for (const method of ["personal_sign", "eth_signTypedData_v4"]) {
  const slice = caseSlice(method);
  check(`${method} checks method + account permission`,
    /hasMethodPermission/.test(slice) && /hasAccountPermission/.test(slice));
}
const sendSlice = caseSlice("eth_sendTransaction");
check("eth_sendTransaction checks method + chain + account permission",
  /hasMethodPermission/.test(sendSlice) && /hasChainPermission/.test(sendSlice) && /hasAccountPermission/.test(sendSlice));
check("connect approval grants a scoped permission",
  /grantInjectedEvmPermission|grantConnectedSitePermission/.test(sw));

// ── Solana needs its own grant and its own window ───────────────────────────
console.log("\nSolana:");
const solSign = caseSlice("solana_signTransaction");
check("signing checks the Solana grant, not just a connection",
  /hasSolanaPermission/.test(solSign) && !/getDappConnectionForOrigin/.test(solSign));
check("signing opens an approval and never signs inline",
  /kind:\s*"solana_sign"/.test(solSign) && /openDappApprovalWindow/.test(solSign) &&
    !/signSolanaDappTransaction/.test(solSign));
check("the origin comes from the browser, not from the message",
  /handleSolanaDappRequest\(\s*\{ \.\.\.request, origin: sender\.origin/.test(sw) &&
    /origin: sender\.origin \?\? \(message\.origin/.test(sw));
check("the signature is tied to the address shown", /expectedAddress: pending\.solanaAddress/.test(sw));

// ── TON Connect: own grant, own window, honest answer ───────────────────────
console.log("\nTON:");
const tonSend = caseSlice("ton_sendTransaction");
check("sending checks the TON grant, not just a connection",
  /getTonGrant/.test(tonSend) && !/getDappConnectionForOrigin/.test(tonSend));
check("sending opens an approval and never sends inline",
  /kind:\s*"ton_send"/.test(tonSend) && !/sendTonDappTransaction/.test(tonSend));
check("the origin comes from the browser only",
  /handleTonDappRequest\(\{ \.\.\.request, origin: sender\.origin \}/.test(sw));
check("closing the window does not reject a transaction that is being sent",
  /function rejectPendingDappApprovals[\s\S]{0,200}if \(pending\.inFlight \|\| /.test(sw));
const inpage = readFileSync(resolve(root, "src/inpage/inpage.ts"), "utf8");
const { version } = JSON.parse(readFileSync(resolve(root, "public/manifest.json"), "utf8")) as { version: string };
check("the version told to TON sites matches the manifest", inpage.includes(`appVersion: "${version}"`));

// ── watch-only cannot sign/send via dApp (rejected early, no approval) ──────
console.log("\nWatch-only dApp guard:");
check(
  "watch-only signing/send is rejected before opening an approval",
  /isWatchOnly[\s\S]{0,200}personal_sign[\s\S]{0,200}eth_sendTransaction[\s\S]{0,200}cannot sign/.test(sw) ||
    /isWatchOnly\s*&&[\s\S]{0,300}sendResponse[\s\S]{0,200}cannot sign transactions/.test(sw),
);

// ── revoke removes access ────────────────────────────────────────────────────
console.log("\nRevoke:");
check(
  "presence guard resolves an active permission (getActiveOriginPermission)",
  /function getDappConnectionForOrigin[\s\S]{0,200}getActiveOriginPermission/.test(sw),
);
check(
  "readPermissions is backed by the connectedSites store (migrated)",
  /function readPermissions[\s\S]{0,300}connectedSites[\s\S]{0,120}migrateConnectedSites/.test(sw),
);
const connectedSitesPagePath = resolve(root, "src/popup/routes/ConnectedSitesPage.tsx");
check("ConnectedSitesPage exists", existsSync(connectedSitesPagePath));
if (existsSync(connectedSitesPagePath)) {
  const page = readFileSync(connectedSitesPagePath, "utf8");
  check(
    "disconnectSite removes the site + writes connectedSites",
    /disconnectSite[\s\S]{0,260}writeConnectedSites/.test(page),
  );
  check(
    "revoke of a WalletConnect site disconnects the session by topic",
    /SIMPLE_WALLETCONNECT_DISCONNECT_SESSION/.test(page),
  );
  check("disconnectAll clears connections", /disconnectAll/.test(page));
}

console.log("");
if (failures > 0) {
  console.log(`dApp PERMISSION CHECK FAILED — ${failures} failing check(s)`);
  process.exit(1);
}
console.log("dApp PERMISSION CHECK PASSED");
