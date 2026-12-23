// src/core/permissions/connected-site-permissions.ts
//
// Versioned Connected-Sites permission model shared by the dApp provider
// (service worker), the WalletConnect engine (offscreen) and the UI. Pure —
// no chrome / DOM / WalletKit deps — so every caller reads the raw
// `connectedSites` array from its own storage layer, runs these helpers, and
// writes the result back. Also the single source of truth for the local audit
// trail.
//
// Design intent (Stage 3): a connected site holds an EXPLICIT, scoped grant —
// which accounts, which chains, which methods — with created/used/expiry
// timestamps and revocation. Legacy v1 records (a bare `{origin, type}` entry)
// migrate to v2 with EMPTY scopes: we prefer a re-approval over silently
// granting broad access.

export const CONNECTED_SITE_PERMISSION_VERSION = 2 as const;

export type ChainNamespace = "eip155" | "tron" | "solana" | "bip122" | "ton";
export type AccountType = "evm" | "tron" | "solana" | "bitcoin" | "ton";
export type PermissionSource = "injected" | "walletconnect";

export type ConnectedSiteAccount = {
  accountId: string;
  address: string;
  type: AccountType;
  label?: string;
  // TON only: sites need the key, and it can't be read from the address.
  publicKey?: string;
};

export type ConnectedSiteChain = {
  namespace: ChainNamespace;
  chainId: string;
  label?: string;
};

export type ConnectedSitePermission = {
  version: 2;
  id: string;
  origin: string;
  name?: string;
  icon?: string;
  source: PermissionSource;
  topic?: string;
  accounts: ConnectedSiteAccount[];
  chains: ConnectedSiteChain[];
  methods: string[];
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  expiresAt?: string;
  revokedAt?: string;
};

// ── audit trail ──────────────────────────────────────────────────────────────

export type AuditEventType =
  | "site_connected"
  | "site_rejected"
  | "site_revoked"
  | "site_permission_updated"
  | "walletconnect_connected"
  | "walletconnect_rejected"
  | "walletconnect_revoked"
  | "method_approved"
  | "method_rejected"
  | "chain_switch_approved"
  | "chain_switch_rejected"
  | "account_switch_approved"
  | "account_switch_rejected";

export type AuditEvent = {
  type: AuditEventType;
  at: string;
  origin?: string;
  topic?: string;
  method?: string;
  // A short, already-public identifier only (e.g. a shortened address or chain
  // id). NEVER a signature, raw tx, seed, private key or message body.
  detail?: string;
};

export const AUDIT_LOG_KEY = "permissionAuditLog";
export const AUDIT_LOG_MAX = 300;

// ── helpers ──────────────────────────────────────────────────────────────────

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function normalizeAccounts(value: unknown): ConnectedSiteAccount[] {
  if (!Array.isArray(value)) return [];
  const out: ConnectedSiteAccount[] = [];
  for (const item of value) {
    const r = asRecord(item);
    const address = str(r.address);
    const accountId = str(r.accountId) ?? address;
    const type = r.type;
    if (!address || !accountId) continue;
    out.push({
      accountId,
      address,
      type: (["evm", "tron", "solana", "bitcoin", "ton"].includes(type as string)
        ? (type as AccountType)
        : "evm"),
      ...(str(r.label) ? { label: str(r.label) } : {}),
      ...(str(r.publicKey) ? { publicKey: str(r.publicKey) } : {}),
    });
  }
  return out;
}

function normalizeChains(value: unknown): ConnectedSiteChain[] {
  if (!Array.isArray(value)) return [];
  const out: ConnectedSiteChain[] = [];
  for (const item of value) {
    const r = asRecord(item);
    const chainId = str(r.chainId);
    const namespace = r.namespace;
    if (!chainId) continue;
    out.push({
      namespace: (["eip155", "tron", "solana", "bip122", "ton"].includes(namespace as string)
        ? (namespace as ChainNamespace)
        : "eip155"),
      chainId,
      ...(str(r.label) ? { label: str(r.label) } : {}),
    });
  }
  return out;
}

// Migrate a single raw connectedSites entry to a v2 permission. A v1 entry
// (no version, or version < 2) is migrated with EMPTY accounts/chains/methods
// so no scoped access is silently carried over — the site must re-approve.
export function migrateEntry(raw: unknown, nowIso: string): ConnectedSitePermission | null {
  const r = asRecord(raw);
  const origin = str(r.origin) ?? str(r.id);
  if (!origin) return null;

  const source: PermissionSource =
    r.source === "walletconnect" || r.source === "injected"
      ? r.source
      : r.type === "walletconnect"
        ? "walletconnect"
        : "injected";

  const isV2 = r.version === CONNECTED_SITE_PERMISSION_VERSION;

  return {
    version: CONNECTED_SITE_PERMISSION_VERSION,
    id: str(r.id) ?? origin,
    origin,
    ...(str(r.name) ? { name: str(r.name) } : {}),
    ...(str(r.icon) ?? str(r.iconUrl) ? { icon: str(r.icon) ?? str(r.iconUrl) } : {}),
    source,
    ...(str(r.topic) ? { topic: str(r.topic) } : {}),
    // v1 has no scope data → empty (safe). v2 keeps its scopes.
    accounts: isV2 ? normalizeAccounts(r.accounts) : [],
    chains: isV2 ? normalizeChains(r.chains) : [],
    methods: isV2 ? stringArray(r.methods) : [],
    createdAt: str(r.createdAt) ?? str(r.connectedAt) ?? nowIso,
    updatedAt: str(r.updatedAt) ?? nowIso,
    ...(str(r.lastUsedAt) ? { lastUsedAt: str(r.lastUsedAt) } : {}),
    ...(str(r.expiresAt) ? { expiresAt: str(r.expiresAt) } : {}),
    ...(str(r.revokedAt) ? { revokedAt: str(r.revokedAt) } : {}),
  };
}

export function migrateConnectedSites(raw: unknown, nowIso: string): ConnectedSitePermission[] {
  if (!Array.isArray(raw)) return [];
  const out: ConnectedSitePermission[] = [];
  for (const entry of raw) {
    const migrated = migrateEntry(entry, nowIso);
    if (migrated) out.push(migrated);
  }
  return out;
}

// ── predicates ───────────────────────────────────────────────────────────────

export function isPermissionExpired(perm: ConnectedSitePermission, nowMs: number): boolean {
  if (!perm.expiresAt) return false;
  const t = Date.parse(perm.expiresAt);
  return Number.isFinite(t) && nowMs > t;
}

export function isPermissionActive(perm: ConnectedSitePermission, nowMs: number): boolean {
  return !perm.revokedAt && !isPermissionExpired(perm, nowMs);
}

export function hasAccountPermission(perm: ConnectedSitePermission, address: string): boolean {
  const a = address.toLowerCase();
  return perm.accounts.some((acc) => acc.address.toLowerCase() === a);
}

export function hasChainPermission(
  perm: ConnectedSitePermission,
  chain: { namespace?: ChainNamespace; chainId: string },
): boolean {
  return perm.chains.some(
    (c) =>
      c.chainId === chain.chainId &&
      (chain.namespace === undefined || c.namespace === chain.namespace),
  );
}

export function hasMethodPermission(perm: ConnectedSitePermission, method: string): boolean {
  return perm.methods.includes(method);
}

export function getPermittedAddresses(
  perm: ConnectedSitePermission,
  type?: AccountType,
): string[] {
  return perm.accounts
    .filter((a) => type === undefined || a.type === type)
    .map((a) => a.address);
}

/**
 * Reorder a permitted-address list so the wallet's CURRENTLY SELECTED account
 * comes first, when the origin is authorized for it.
 *
 * Per EIP-1193 `eth_accounts[0]` is the active account — dApps key their whole
 * UI on it. Permissions are stored in grant order and approving a
 * `simpl_switchAccount` APPENDS the newly-selected account, so index 0 stayed
 * pinned to whichever account the site first connected with and no dApp ever
 * observed an account switch.
 *
 * Ordering ONLY: never adds, removes, or exposes an address the origin was not
 * already granted. A selected account the origin cannot use leaves the list
 * untouched, so an unpermitted address can never reach index 0.
 */
export function withSelectedAccountFirst(
  permitted: string[],
  selected: string | null | undefined,
): string[] {
  if (!selected) return permitted;
  const idx = permitted.findIndex((a) => a.toLowerCase() === selected.toLowerCase());
  if (idx <= 0) return permitted;
  const active = permitted[idx] as string;
  return [active, ...permitted.slice(0, idx), ...permitted.slice(idx + 1)];
}

// ── lookups ──────────────────────────────────────────────────────────────────

export function findByOrigin(
  perms: ConnectedSitePermission[],
  origin: string,
): ConnectedSitePermission | null {
  return perms.find((p) => p.origin === origin && p.source === "injected") ?? null;
}

export function findByTopic(
  perms: ConnectedSitePermission[],
  topic: string,
): ConnectedSitePermission | null {
  return perms.find((p) => p.topic === topic) ?? null;
}

// ── mutations (return a new array; never mutate input) ─────────────────────────

export type GrantInput = {
  origin: string;
  source: PermissionSource;
  topic?: string;
  name?: string;
  icon?: string;
  accounts: ConnectedSiteAccount[];
  chains: ConnectedSiteChain[];
  methods: string[];
  expiresAt?: string;
};

// Upsert a permission. Matches an existing record by topic (WalletConnect) or by
// origin+source (injected). Scopes are REPLACED with the granted set (an approval
// defines the current scope), timestamps updated, and any prior revocation
// cleared.
export function grantConnectedSitePermission(
  perms: ConnectedSitePermission[],
  input: GrantInput,
  nowIso: string,
): ConnectedSitePermission[] {
  const match = input.topic
    ? perms.find((p) => p.topic === input.topic)
    : perms.find((p) => p.origin === input.origin && p.source === input.source);

  const base: ConnectedSitePermission = match ?? {
    version: CONNECTED_SITE_PERMISSION_VERSION,
    id: input.topic ?? input.origin,
    origin: input.origin,
    source: input.source,
    accounts: [],
    chains: [],
    methods: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const next: ConnectedSitePermission = {
    ...base,
    version: CONNECTED_SITE_PERMISSION_VERSION,
    origin: input.origin,
    source: input.source,
    ...(input.topic ? { topic: input.topic } : base.topic ? { topic: base.topic } : {}),
    ...(input.name ?? base.name ? { name: input.name ?? base.name } : {}),
    ...(input.icon ?? base.icon ? { icon: input.icon ?? base.icon } : {}),
    accounts: input.accounts,
    chains: input.chains,
    methods: input.methods,
    createdAt: base.createdAt,
    updatedAt: nowIso,
    lastUsedAt: nowIso,
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
  };
  // Explicitly drop any prior revocation on a fresh grant.
  delete next.revokedAt;

  const rest = perms.filter((p) => p !== match);
  return [next, ...rest];
}

function methodNamespace(method: string): ChainNamespace {
  if (method.startsWith("tron_")) return "tron";
  if (method.startsWith("solana_")) return "solana";
  if (method.startsWith("ton_")) return "ton";
  return "eip155";
}

const NAMESPACE_ACCOUNT_TYPE: Record<ChainNamespace, AccountType> = {
  eip155: "evm",
  tron: "tron",
  solana: "solana",
  bip122: "bitcoin",
  ton: "ton",
};

// Grant one namespace to an injected site and keep what the user already granted
// it in the others. The provider asks for each namespace in its own window, so
// approving Solana must not drop EVM access, and the other way round.
export function grantInjectedNamespace(
  perms: ConnectedSitePermission[],
  namespace: ChainNamespace,
  input: Omit<GrantInput, "source" | "topic" | "expiresAt">,
  nowIso: string,
): ConnectedSitePermission[] {
  const found = findByOrigin(perms, input.origin);
  const current = found && isPermissionActive(found, Date.parse(nowIso)) ? found : null;
  const accountType = NAMESPACE_ACCOUNT_TYPE[namespace];
  return grantConnectedSitePermission(
    perms,
    {
      ...input,
      source: "injected",
      accounts: [
        ...(current?.accounts.filter((a) => a.type !== accountType) ?? []),
        ...input.accounts,
      ],
      chains: [
        ...(current?.chains.filter((c) => c.namespace !== namespace) ?? []),
        ...input.chains,
      ],
      methods: [
        ...(current?.methods.filter((m) => methodNamespace(m) !== namespace) ?? []),
        ...input.methods,
      ],
    },
    nowIso,
  );
}

// Take one namespace back from an injected site (it asked to disconnect) and keep
// the others. A record with nothing left is removed.
export function revokeInjectedNamespace(
  perms: ConnectedSitePermission[],
  namespace: ChainNamespace,
  origin: string,
  nowIso: string,
): ConnectedSitePermission[] {
  const accountType = NAMESPACE_ACCOUNT_TYPE[namespace];
  return perms.flatMap((perm) => {
    if (perm.origin !== origin || perm.source !== "injected") return [perm];
    const accounts = perm.accounts.filter((a) => a.type !== accountType);
    if (accounts.length === 0) return [];
    return [
      {
        ...perm,
        accounts,
        chains: perm.chains.filter((c) => c.namespace !== namespace),
        methods: perm.methods.filter((m) => methodNamespace(m) !== namespace),
        updatedAt: nowIso,
      },
    ];
  });
}

// A site that was only given Solana or TON access has no claim on the EVM or
// TRON accounts, so checks that look only for "is connected" must not accept it.
export function isSolanaOrTonOnlyPermission(perm: ConnectedSitePermission): boolean {
  return (
    perm.accounts.length > 0 &&
    perm.accounts.every((a) => a.type === "solana" || a.type === "ton")
  );
}

// The TON account a site was given, if it may use `method`. It stays the same
// for the whole connection, whichever account is selected in the wallet.
export function getTonGrant(
  perm: ConnectedSitePermission | null,
  method: string,
): (ConnectedSiteAccount & { publicKey: string }) | null {
  if (!perm || !hasMethodPermission(perm, method)) return null;
  const account = perm.accounts.find((a) => a.type === "ton");
  return account?.publicKey ? { ...account, publicKey: account.publicKey } : null;
}

// Origins that had TON access and no longer do, so their open pages can be told.
export function originsThatLostTon(
  before: ConnectedSitePermission[],
  after: ConnectedSitePermission[],
  nowMs: number,
): string[] {
  const granted = (perms: ConnectedSitePermission[]) =>
    perms
      .filter((p) => p.source === "injected" && isPermissionActive(p, nowMs))
      .filter((p) => getTonGrant(p, "ton_accounts"))
      .map((p) => p.origin);
  const remaining = new Set(granted(after));
  return granted(before).filter((origin) => !remaining.has(origin));
}

// Solana addresses are case-sensitive, unlike EVM ones.
export function hasSolanaPermission(
  perm: ConnectedSitePermission,
  method: string,
  address: string,
): boolean {
  return (
    hasMethodPermission(perm, method) &&
    perm.accounts.some((a) => a.type === "solana" && a.address === address)
  );
}

// Remove a permission entirely (user revoke / WC disconnect). Matches by id,
// origin or topic.
export function revokeConnectedSitePermission(
  perms: ConnectedSitePermission[],
  key: { id?: string; origin?: string; topic?: string },
): ConnectedSitePermission[] {
  return perms.filter((p) => {
    if (key.topic && p.topic === key.topic) return false;
    if (key.id && p.id === key.id) return false;
    if (key.origin && p.origin === key.origin) return false;
    return true;
  });
}

// Soft-mark a permission as expired/revoked (used for WC session lifecycle when
// we want the record to persist as an inactive tombstone rather than vanish).
export function markPermissionRevoked(
  perms: ConnectedSitePermission[],
  key: { origin?: string; topic?: string },
  nowIso: string,
): ConnectedSitePermission[] {
  return perms.map((p) =>
    (key.topic && p.topic === key.topic) || (key.origin && p.origin === key.origin)
      ? { ...p, revokedAt: nowIso, updatedAt: nowIso }
      : p,
  );
}

export function touchConnectedSitePermission(
  perms: ConnectedSitePermission[],
  key: { origin?: string; topic?: string },
  nowIso: string,
): ConnectedSitePermission[] {
  return perms.map((p) =>
    (key.topic && p.topic === key.topic) ||
    (key.origin && p.origin === key.origin && p.source === "injected")
      ? { ...p, lastUsedAt: nowIso }
      : p,
  );
}

// ── audit log ────────────────────────────────────────────────────────────────

export function appendAuditEvent(log: unknown, event: AuditEvent): AuditEvent[] {
  const existing = Array.isArray(log) ? (log as AuditEvent[]) : [];
  return [event, ...existing].slice(0, AUDIT_LOG_MAX);
}
