// scripts/check-permissions.ts
//
// Unit smoke for the versioned Connected-Sites permission model
// (src/core/permissions/connected-site-permissions.ts): migration safety,
// scope predicates, grant/revoke/expiry, and audit-log capping.
//
// Run: npm run check:permissions

import {
  CONNECTED_SITE_PERMISSION_VERSION,
  migrateConnectedSites,
  migrateEntry,
  isPermissionExpired,
  isPermissionActive,
  hasAccountPermission,
  hasChainPermission,
  hasMethodPermission,
  getPermittedAddresses,
  withSelectedAccountFirst,
  findByOrigin,
  findByTopic,
  grantConnectedSitePermission,
  revokeConnectedSitePermission,
  markPermissionRevoked,
  touchConnectedSitePermission,
  appendAuditEvent,
  grantInjectedNamespace,
  hasSolanaPermission,
  getTonGrant,
  originsThatLostTon,
  revokeInjectedNamespace,
  isSolanaOrTonOnlyPermission,
  AUDIT_LOG_MAX,
  type ConnectedSitePermission,
} from "../src/core/permissions/connected-site-permissions";

let failures = 0;
function check(name: string, passed: boolean, detail?: string): void {
  if (passed) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const NOW = "2026-07-03T00:00:00.000Z";
const NOW_MS = Date.parse(NOW);

console.log("START CONNECTED-SITES PERMISSION CHECK\n");

// ── Migration safety (v1 → v2) ──────────────────────────────────────────────
console.log("Migration v1 → v2:");
const v1 = [
  { id: "https://a.xyz", origin: "https://a.xyz", type: "walletconnect", name: "A", iconUrl: "x", connectedAt: "2026-01-01T00:00:00.000Z", lastUsedAt: "2026-02-01T00:00:00.000Z" },
  { id: "https://b.xyz", origin: "https://b.xyz", type: "evm" },
];
const migrated = migrateConnectedSites(v1, NOW);
check("all entries migrate", migrated.length === 2);
check("version stamped to 2", migrated.every((p) => p.version === CONNECTED_SITE_PERMISSION_VERSION));
check("v1 grants NO accounts (no silent broad grant)", migrated.every((p) => p.accounts.length === 0));
check("v1 grants NO chains", migrated.every((p) => p.chains.length === 0));
check("v1 grants NO methods", migrated.every((p) => p.methods.length === 0));
check("source inferred (walletconnect / injected)",
  migrated[0].source === "walletconnect" && migrated[1].source === "injected");
check("identity + timestamps preserved",
  migrated[0].name === "A" && migrated[0].createdAt === "2026-01-01T00:00:00.000Z");
check("malformed entry dropped", migrateConnectedSites([null, {}, 5, "x"], NOW).length === 0);

// A v2 record round-trips with scopes intact.
const v2raw = {
  version: 2,
  id: "t1",
  origin: "https://d.xyz",
  source: "walletconnect",
  topic: "t1",
  accounts: [{ accountId: "a1", address: "0xAbC0000000000000000000000000000000000001", type: "evm" }],
  chains: [{ namespace: "eip155", chainId: "eip155:1" }],
  methods: ["personal_sign"],
  createdAt: NOW,
  updatedAt: NOW,
};
const v2 = migrateEntry(v2raw, NOW);
check("v2 record keeps its scopes", !!v2 && v2.accounts.length === 1 && v2.methods.length === 1);

// ── Predicates ───────────────────────────────────────────────────────────────
console.log("\nScope predicates:");
const perm: ConnectedSitePermission = {
  version: 2,
  id: "https://dapp.xyz",
  origin: "https://dapp.xyz",
  source: "injected",
  accounts: [{ accountId: "a1", address: "0xAbC0000000000000000000000000000000000001", type: "evm" }],
  chains: [{ namespace: "eip155", chainId: "1" }],
  methods: ["eth_accounts", "personal_sign"],
  createdAt: NOW,
  updatedAt: NOW,
};
check("hasAccountPermission is case-insensitive",
  hasAccountPermission(perm, "0xabc0000000000000000000000000000000000001"));
check("hasAccountPermission false for other address",
  !hasAccountPermission(perm, "0x0000000000000000000000000000000000000009"));
check("hasChainPermission true for granted chain", hasChainPermission(perm, { namespace: "eip155", chainId: "1" }));
check("hasChainPermission false for other chain", !hasChainPermission(perm, { namespace: "eip155", chainId: "56" }));
check("hasMethodPermission true", hasMethodPermission(perm, "personal_sign"));
check("hasMethodPermission false", !hasMethodPermission(perm, "eth_sendTransaction"));
check("getPermittedAddresses returns evm addr", getPermittedAddresses(perm, "evm").length === 1);

// ── Active-account ordering (eth_accounts[0] must be the SELECTED account) ───
// Regression: permissions are stored in grant order and a simpl_switchAccount
// approval APPENDS the new account, so index 0 stayed pinned to the account the
// site first connected with — dApps never observed an account switch.
console.log("\nActive-account ordering:");
const A = "0xAAaAaA00000000000000000000000000000000aa";
const B = "0xBbBbBb00000000000000000000000000000000bb";
const C = "0xCcCcCc00000000000000000000000000000000cc";
const granted = [A, B, C];

check("selected account moves to index 0", withSelectedAccountFirst(granted, C)[0] === C);
check("relative order of the rest is preserved",
  withSelectedAccountFirst(granted, C).join() === [C, A, B].join());
check("no address is added or dropped",
  withSelectedAccountFirst(granted, C).length === granted.length &&
    granted.every((a) => withSelectedAccountFirst(granted, C).includes(a)));
check("input array is not mutated", granted.join() === [A, B, C].join());
check("selected already first → unchanged",
  withSelectedAccountFirst(granted, A).join() === granted.join());
check("address casing is ignored when matching",
  withSelectedAccountFirst(granted, B.toUpperCase())[0] === B);
check("returns the PERMITTED casing, not the caller's",
  withSelectedAccountFirst(granted, B.toUpperCase())[0] !== B.toUpperCase());
check("UNPERMITTED selected account never reaches index 0",
  withSelectedAccountFirst(granted, "0xDdDdDd00000000000000000000000000000000dd").join() ===
    granted.join());
check("locked wallet (no selection) → unchanged", withSelectedAccountFirst(granted, null).join() === granted.join());
check("undefined selection → unchanged", withSelectedAccountFirst(granted, undefined).join() === granted.join());
check("empty permission list stays empty", withSelectedAccountFirst([], A).length === 0);

// ── Expiry / active ─────────────────────────────────────────────────────────
console.log("\nExpiry / active:");
const expired = { ...perm, expiresAt: "2020-01-01T00:00:00.000Z" };
const future = { ...perm, expiresAt: "2999-01-01T00:00:00.000Z" };
const revoked = { ...perm, revokedAt: NOW };
check("expired → isPermissionExpired true", isPermissionExpired(expired, NOW_MS));
check("future expiry → not expired", !isPermissionExpired(future, NOW_MS));
check("no expiry → not expired", !isPermissionExpired(perm, NOW_MS));
check("expired → not active", !isPermissionActive(expired, NOW_MS));
check("revoked → not active", !isPermissionActive(revoked, NOW_MS));
check("fresh → active", isPermissionActive(perm, NOW_MS));

// ── Grant (upsert) ───────────────────────────────────────────────────────────
console.log("\nGrant / upsert:");
let store: ConnectedSitePermission[] = [];
store = grantConnectedSitePermission(
  store,
  {
    origin: "https://x.xyz",
    source: "injected",
    accounts: [{ accountId: "a", address: "0x1", type: "evm" }],
    chains: [{ namespace: "eip155", chainId: "1" }],
    methods: ["eth_accounts", "personal_sign"],
  },
  NOW,
);
check("grant creates a record", store.length === 1 && findByOrigin(store, "https://x.xyz") !== null);
check("granted scopes present", findByOrigin(store, "https://x.xyz")!.methods.includes("personal_sign"));
// Re-grant replaces scopes (approval defines the current scope).
store = grantConnectedSitePermission(
  store,
  { origin: "https://x.xyz", source: "injected", accounts: [{ accountId: "a", address: "0x1", type: "evm" }], chains: [], methods: ["eth_accounts"] },
  NOW,
);
check("re-grant does not duplicate", store.length === 1);
check("re-grant replaces methods", !findByOrigin(store, "https://x.xyz")!.methods.includes("personal_sign"));
// WalletConnect grant keyed by topic.
store = grantConnectedSitePermission(
  store,
  { origin: "https://wc.xyz", source: "walletconnect", topic: "topic-1", accounts: [], chains: [], methods: ["eth_sendTransaction"], expiresAt: "2999-01-01T00:00:00.000Z" },
  NOW,
);
check("wc grant keyed by topic", findByTopic(store, "topic-1") !== null);
check("wc grant carries expiry", !!findByTopic(store, "topic-1")!.expiresAt);

// ── Revoke ───────────────────────────────────────────────────────────────────
console.log("\nRevoke:");
const afterRevokeTopic = revokeConnectedSitePermission(store, { topic: "topic-1" });
check("revoke by topic removes the record", findByTopic(afterRevokeTopic, "topic-1") === null);
const afterRevokeOrigin = revokeConnectedSitePermission(store, { origin: "https://x.xyz" });
check("revoke by origin removes the record", findByOrigin(afterRevokeOrigin, "https://x.xyz") === null);
const marked = markPermissionRevoked(store, { topic: "topic-1" }, NOW);
check("markPermissionRevoked sets revokedAt (tombstone)",
  marked.find((p) => p.topic === "topic-1")?.revokedAt === NOW);
check("marked tombstone is inactive", !isPermissionActive(marked.find((p) => p.topic === "topic-1")!, NOW_MS));

// ── Touch ────────────────────────────────────────────────────────────────────
console.log("\nTouch:");
const touched = touchConnectedSitePermission(store, { topic: "topic-1" }, "2027-01-01T00:00:00.000Z");
check("touch updates lastUsedAt", touched.find((p) => p.topic === "topic-1")?.lastUsedAt === "2027-01-01T00:00:00.000Z");

// ── Audit log cap ─────────────────────────────────────────────────────────────
console.log("\nAudit log:");
let log: ReturnType<typeof appendAuditEvent> = [];
for (let i = 0; i < AUDIT_LOG_MAX + 50; i += 1) {
  log = appendAuditEvent(log, { type: "site_connected", at: NOW, origin: `https://s${i}.xyz` });
}
check(`audit log capped at ${AUDIT_LOG_MAX}`, log.length === AUDIT_LOG_MAX);
check("newest event first", log[0].origin === `https://s${AUDIT_LOG_MAX + 49}.xyz`);

console.log("");
// ── one grant per namespace on an injected site ─────────────────────────────
console.log("\nInjected namespaces:");
const SITE = "https://sol.example";
const solGrant = {
  origin: SITE,
  accounts: [{ accountId: "s", address: "SoLAddr", type: "solana" as const }],
  chains: [{ namespace: "solana" as const, chainId: "1" }],
  methods: ["solana_accounts", "solana_signTransaction"],
};
const evmGrant = {
  origin: SITE,
  accounts: [{ accountId: "e", address: "0xabc", type: "evm" as const }],
  chains: [{ namespace: "eip155" as const, chainId: "1" }],
  methods: ["eth_accounts", "personal_sign"],
};
const solOnly = findByOrigin(grantInjectedNamespace([], "solana", solGrant, NOW), SITE)!;
check("a Solana-only site is recognised as such", isSolanaOrTonOnlyPermission(solOnly));
check("a Solana-only site gets no EVM method", !hasMethodPermission(solOnly, "personal_sign"));
const both = findByOrigin(grantInjectedNamespace([solOnly], "eip155", evmGrant, NOW), SITE)!;
check("an EVM grant keeps the Solana one",
  hasSolanaPermission(both, "solana_signTransaction", "SoLAddr") && hasMethodPermission(both, "personal_sign"));
check("a site with both is not Solana-only", !isSolanaOrTonOnlyPermission(both));
check("the Solana address must match exactly", !hasSolanaPermission(both, "solana_accounts", "soladdr"));
const evmOnly = findByOrigin(grantInjectedNamespace([], "eip155", evmGrant, NOW), SITE)!;
check("an EVM connection gives no Solana access",
  !hasSolanaPermission(evmOnly, "solana_signTransaction", "SoLAddr"));
const afterRevoke = findByOrigin(
  grantInjectedNamespace([{ ...both, revokedAt: NOW }], "eip155", evmGrant, NOW), SITE)!;
check("a new grant does not revive revoked Solana access",
  !hasSolanaPermission(afterRevoke, "solana_accounts", "SoLAddr"));

const tonGrant = {
  origin: SITE,
  accounts: [{ accountId: "t", address: "UQton", type: "ton" as const, publicKey: "ab" }],
  chains: [{ namespace: "ton" as const, chainId: "1" }],
  methods: ["ton_accounts", "ton_sendTransaction"],
};
const tonOnly = grantInjectedNamespace([], "ton", tonGrant, NOW);
const tonStored = migrateConnectedSites(JSON.parse(JSON.stringify(tonOnly)), NOW);
check("a TON grant survives storage with its public key",
  getTonGrant(tonStored[0], "ton_sendTransaction")?.publicKey === "ab");
check("a TON-only site has no claim on EVM or TRON accounts", isSolanaOrTonOnlyPermission(tonOnly[0]));
check("a Solana site has no TON access", getTonGrant(solOnly, "ton_accounts") === null);
const withTon = grantInjectedNamespace([both], "ton", tonGrant, NOW);
const withoutTon = revokeInjectedNamespace(withTon, "ton", SITE, NOW);
check("a TON disconnect keeps the EVM and Solana access",
  getTonGrant(withoutTon[0], "ton_accounts") === null &&
    hasMethodPermission(withoutTon[0], "personal_sign") &&
    hasSolanaPermission(withoutTon[0], "solana_accounts", "SoLAddr"));
check("a TON-only site disappears after a disconnect",
  revokeInjectedNamespace(tonOnly, "ton", SITE, NOW).length === 0);
const nowMs = Date.parse(NOW);
check("lost TON access is noticed", originsThatLostTon(withTon, withoutTon, nowMs).join() === SITE);
check("a revoked site is noticed", originsThatLostTon(tonOnly, [], nowMs).join() === SITE);
check("other changes are not", originsThatLostTon(withoutTon, [], nowMs).length === 0);

if (failures > 0) {
  console.log(`PERMISSION CHECK FAILED — ${failures} failing check(s)`);
  process.exit(1);
}
console.log("PERMISSION CHECK PASSED");
