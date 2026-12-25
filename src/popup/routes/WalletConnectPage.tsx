import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";

import { walletService } from "../../core/wallet/wallet.service";
import { t, useTranslation } from "../../i18n";
type WalletConnectPageProps = {
  onBack: () => void;
  onConnected?: () => void | Promise<void>;
};

type ConnectedSite = {
  id: string;
  origin: string;
  name?: string;
  iconUrl?: string;
  type?: "evm" | "tron" | "walletconnect";
  connectedAt?: string;
  lastUsedAt?: string;
};

type WalletConnectProposal = {
  id: number;
  params: {
    id?: number;
    proposer?: {
      metadata?: {
        name?: string;
        description?: string;
        url?: string;
        icons?: string[];
      };
    };
    requiredNamespaces?: Record<string, WalletConnectNamespace>;
    optionalNamespaces?: Record<string, WalletConnectNamespace>;
  };
};

type WalletConnectNamespace = {
  chains?: string[];
  methods?: string[];
  events?: string[];
};

type WalletConnectPendingRequest = {
  topic: string;
  id: number;
  method: string;
  params: unknown;
};

type WcError = {
  title: string;
  subtitle: string;
  action: string;
};

type WalletKitClient = {
  on?: (event: string, handler: (event: any) => void) => void;
  off?: (event: string, handler: (event: any) => void) => void;
  pair?: (params: { uri: string }) => Promise<unknown>;
  approveSession?: (params: { id: number; namespaces: Record<string, unknown> }) => Promise<unknown>;
  rejectSession?: (params: { id: number; reason: unknown }) => Promise<unknown>;
  respondSessionRequest?: (params: {
    topic: string;
    response: {
      id: number;
      jsonrpc: "2.0";
      result?: unknown;
      error?: {
        code: number;
        message: string;
      };
    };
  }) => Promise<unknown>;
  core?: {
    pairing?: {
      pair?: (params: { uri: string }) => Promise<unknown>;
    };
  };
};

type WalletSnapshot = {
  address: string;
  chainId: number;
};

const CONNECTED_SITES_KEY = "connectedSites";
const PENDING_WALLETCONNECT_REQUEST_KEY = "pendingWalletConnectRequest";
import {
  migrateConnectedSites,
  isPermissionActive,
  revokeConnectedSitePermission,
  type ConnectedSitePermission,
} from "../../core/permissions/connected-site-permissions";
import {
  parseTypedData,
  readTransactionPermission,
  readTypedDataPermission,
  type TokenPermission,
} from "../../core/security/token-permission";
import {
  RiskConsent,
  TokenPermissionRisks,
  TokenPermissionRows,
} from "../components/TokenPermission";

const PAIR_TIMEOUT_MS = 30_000;

function BackIcon() {
  return <span style={{ fontSize: 22, lineHeight: 1 }}>‹</span>;
}

function LinkIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="19"
      height="19"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9" />
      <path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1" />
    </svg>
  );
}

function getChromeStorageLocal() {
  return (globalThis as unknown as {
    chrome?: {
      storage?: {
        local?: {
          get?: (
            keys: string[] | string | null,
            callback: (items: Record<string, unknown>) => void,
          ) => void;
          set?: (items: Record<string, unknown>, callback?: () => void) => void;
        };
      };
    };
  }).chrome?.storage?.local;
}

function chromeStorageGet(keys: string[] | string | null): Promise<Record<string, unknown>> {
  const storage = getChromeStorageLocal();
  const get = storage?.get;

  if (!storage || typeof get !== "function") {
    return Promise.resolve({});
  }

  return new Promise((resolve) => {
    try {
      get.call(storage, keys, (items: Record<string, unknown>) => {
        resolve(items ?? {});
      });
    } catch {
      resolve({});
    }
  });
}

function chromeStorageSet(items: Record<string, unknown>): Promise<void> {
  const storage = getChromeStorageLocal();
  const set = storage?.set;

  if (!storage || typeof set !== "function") {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    try {
      set.call(storage, items, () => resolve());
    } catch {
      resolve();
    }
  });
}

function safeParsePendingWalletConnectRequest(
  value: unknown,
): WalletConnectPendingRequest | null {
  const record = asRecord(value);
  const topic = typeof record.topic === "string" ? record.topic : "";
  const id = typeof record.id === "number" ? record.id : Number(record.id);
  const method = typeof record.method === "string" ? record.method : "";

  if (!topic || !Number.isFinite(id) || !method) {
    return null;
  }

  return {
    topic,
    id,
    method,
    params: record.params,
  };
}

async function readPendingWalletConnectRequest(): Promise<WalletConnectPendingRequest | null> {
  const stored = await chromeStorageGet(PENDING_WALLETCONNECT_REQUEST_KEY);
  const fromChrome = safeParsePendingWalletConnectRequest(
    stored[PENDING_WALLETCONNECT_REQUEST_KEY],
  );

  if (fromChrome) {
    return fromChrome;
  }

  try {
    const raw = localStorage.getItem(PENDING_WALLETCONNECT_REQUEST_KEY);
    return safeParsePendingWalletConnectRequest(raw ? JSON.parse(raw) : null);
  } catch {
    return null;
  }
}

async function savePendingWalletConnectRequest(request: WalletConnectPendingRequest) {
  await chromeStorageSet({
    [PENDING_WALLETCONNECT_REQUEST_KEY]: request,
  });

  try {
    localStorage.setItem(PENDING_WALLETCONNECT_REQUEST_KEY, JSON.stringify(request));
  } catch {
    // Local storage can be unavailable in some extension surfaces.
  }
}

async function clearPendingWalletConnectRequest() {
  await chromeStorageSet({
    [PENDING_WALLETCONNECT_REQUEST_KEY]: null,
  });

  try {
    localStorage.removeItem(PENDING_WALLETCONNECT_REQUEST_KEY);
  } catch {
    // Local storage can be unavailable in some extension surfaces.
  }
}

function sendWalletConnectEngineMessage<TResponse = { ok?: boolean; error?: string }>(
  message: Record<string, unknown>,
): Promise<TResponse> {
  return new Promise((resolve, reject) => {
    const runtime = (globalThis as unknown as {
      chrome?: {
        runtime?: {
          sendMessage?: (
            message: unknown,
            callback?: (response?: TResponse) => void,
          ) => void;
          lastError?: {
            message?: string;
          };
        };
      };
    }).chrome?.runtime;

    if (typeof runtime?.sendMessage !== "function") {
      reject(new Error("Chrome runtime messaging is not available."));
      return;
    }

    runtime.sendMessage(message, (response?: TResponse) => {
      const lastError = runtime.lastError?.message;

      if (lastError) {
        reject(new Error(lastError));
        return;
      }

      resolve(response as TResponse);
    });
  });
}

function openWalletConnectApprovalWindow() {
  const runtime = (globalThis as unknown as {
    chrome?: {
      runtime?: {
        sendMessage?: (
          message: unknown,
          callback?: (response?: unknown) => void,
        ) => void;
        lastError?: {
          message?: string;
        };
      };
    };
  }).chrome?.runtime;

  if (typeof runtime?.sendMessage !== "function") {
    return;
  }

  try {
    runtime.sendMessage(
      {
        type: "SIMPLE_OPEN_WALLETCONNECT_APPROVAL_WINDOW",
      },
      () => {
        // Access lastError to avoid unchecked runtime error noise.
        void runtime.lastError?.message;
      },
    );
  } catch {
    // Approval window auto-open is best-effort.
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }

  return {};
}

function safeParseConnectedSites(value: unknown): ConnectedSite[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const sites: ConnectedSite[] = [];

  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }

    const record = item as Record<string, unknown>;
    const origin = typeof record.origin === "string" ? record.origin.trim() : "";

    if (!origin) {
      continue;
    }

    const site: ConnectedSite = {
      id:
        typeof record.id === "string" && record.id.trim()
          ? record.id
          : origin,
      origin,
    };

    if (typeof record.name === "string" && record.name.trim()) {
      site.name = record.name;
    }

    if (typeof record.iconUrl === "string" && record.iconUrl.trim()) {
      site.iconUrl = record.iconUrl;
    }

    if (
      record.type === "evm" ||
      record.type === "tron" ||
      record.type === "walletconnect"
    ) {
      site.type = record.type;
    }

    if (typeof record.connectedAt === "string" && record.connectedAt.trim()) {
      site.connectedAt = record.connectedAt;
    }

    if (typeof record.lastUsedAt === "string" && record.lastUsedAt.trim()) {
      site.lastUsedAt = record.lastUsedAt;
    }

    sites.push(site);
  }

  return sites;
}

// Read the versioned permission model (active grants only). Returning v2
// permissions here — and writing them back verbatim — ensures the sessions list
// / disconnect in this page never downgrades the scoped connectedSites schema.
async function readConnectedSites(): Promise<ConnectedSitePermission[]> {
  const now = new Date().toISOString();
  const stored = await chromeStorageGet(CONNECTED_SITES_KEY);
  let raw = stored[CONNECTED_SITES_KEY];

  if (!Array.isArray(raw)) {
    try {
      const ls = localStorage.getItem(CONNECTED_SITES_KEY);
      raw = ls ? JSON.parse(ls) : [];
    } catch {
      raw = [];
    }
  }

  return migrateConnectedSites(raw, now).filter((p) => isPermissionActive(p, Date.now()));
}

async function writeConnectedSites(sites: ConnectedSitePermission[]) {
  await chromeStorageSet({
    [CONNECTED_SITES_KEY]: sites,
  });

  try {
    localStorage.setItem(CONNECTED_SITES_KEY, JSON.stringify(sites));
  } catch {
    // Local storage can be unavailable in some extension surfaces.
  }
}

function normalizeOrigin(value?: string): string {
  if (!value) {
    return "walletconnect://unknown";
  }

  try {
    return new URL(value).origin;
  } catch {
    return value;
  }
}

function getProposalSite(proposal: WalletConnectProposal): ConnectedSite {
  const metadata = proposal.params.proposer?.metadata;
  const origin = normalizeOrigin(metadata?.url);
  const iconUrl = metadata?.icons?.find(Boolean);

  return {
    id: origin,
    origin,
    name: metadata?.name,
    iconUrl,
    type: "walletconnect",
  };
}

function getNamespace(proposal: WalletConnectProposal, key: string): WalletConnectNamespace {
  return {
    ...(proposal.params.optionalNamespaces?.[key] ?? {}),
    ...(proposal.params.requiredNamespaces?.[key] ?? {}),
  };
}

// Sanitized proposal snapshot returned by the offscreen engine
// (SIMPLE_WALLETCONNECT_GET_PENDING_PROPOSAL). Mirrors SanitizedPendingProposal
// in walletconnect-offscreen.ts — contains NO raw proposal payload.
type SanitizedProposal = {
  id: number;
  peerName: string;
  peerUrl: string;
  peerIcon?: string;
  requestedChains: string[];
  requiredMethods: string[];
  optionalMethods: string[];
  requestedTron: boolean;
  address: string;
  createdAt: string;
  expiry?: number;
};

async function fetchPendingWalletConnectProposal(): Promise<SanitizedProposal | null> {
  const response = await sendWalletConnectEngineMessage<{
    ok?: boolean;
    proposal?: SanitizedProposal | null;
  }>({
    type: "SIMPLE_WALLETCONNECT_GET_PENDING_PROPOSAL",
  });

  return response?.ok ? response.proposal ?? null : null;
}

// Adapt the sanitized snapshot to the WalletConnectProposal shape the approval UI
// already renders (getProposalSite / getNamespace). The displayed method list is
// the union of required + supported-optional methods.
function toDisplayProposal(sanitized: SanitizedProposal): WalletConnectProposal {
  const methods = uniqueStrings([...sanitized.requiredMethods, ...sanitized.optionalMethods]);

  return {
    id: sanitized.id,
    params: {
      id: sanitized.id,
      proposer: {
        metadata: {
          name: sanitized.peerName,
          url: sanitized.peerUrl,
          icons: sanitized.peerIcon ? [sanitized.peerIcon] : [],
        },
      },
      requiredNamespaces: {
        eip155: {
          chains: sanitized.requestedChains,
          methods,
          events: [],
        },
      },
      optionalNamespaces: {},
    },
  };
}

function uniqueStrings(values: Array<string | undefined>): string[] {
  return Array.from(
    new Set(
      values
        .filter((value): value is string => Boolean(value))
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  );
}

function getSelectedAddressFromWalletState(walletState: Record<string, unknown>): string {
  const selectedAccountId =
    typeof walletState.selectedAccountId === "string"
      ? walletState.selectedAccountId
      : typeof asRecord(walletState.accounts).selectedAccountId === "string"
        ? String(asRecord(walletState.accounts).selectedAccountId)
        : "";

  const accountLists = [
    walletState.accounts,
    asRecord(walletState.accounts).items,
    asRecord(walletState.accounts).list,
  ];

  for (const list of accountLists) {
    if (!Array.isArray(list)) {
      continue;
    }

    const records = list
      .map((item) => asRecord(item))
      .filter((item) => typeof item.address === "string");

    const selected = records.find((item) => {
      return (
        selectedAccountId &&
        (item.id === selectedAccountId || item.accountId === selectedAccountId)
      );
    });

    const fallback = selected ?? records[0];

    if (typeof fallback?.address === "string" && fallback.address) {
      return fallback.address;
    }
  }

  const selectedAccount = asRecord(walletState.selectedAccount);

  if (typeof selectedAccount.address === "string" && selectedAccount.address) {
    return selectedAccount.address;
  }

  throw new Error("Selected account was not found.");
}

function getSelectedChainIdFromWalletState(walletState: Record<string, unknown>): number {
  const chainId =
    typeof walletState.selectedChainId === "number"
      ? walletState.selectedChainId
      : typeof walletState.chainId === "number"
        ? walletState.chainId
        : 1;

  return Number.isFinite(chainId) && chainId > 0 ? chainId : 1;
}

async function readWalletSnapshot(): Promise<WalletSnapshot> {
  const stored = await chromeStorageGet(["walletState"]);
  const walletState = asRecord(stored.walletState);

  if (Object.keys(walletState).length === 0) {
    try {
      const raw = localStorage.getItem("walletState");
      const parsed = raw ? JSON.parse(raw) : null;
      Object.assign(walletState, asRecord(parsed));
    } catch {
      // Ignore malformed local storage.
    }
  }

  return {
    address: getSelectedAddressFromWalletState(walletState),
    chainId: getSelectedChainIdFromWalletState(walletState),
  };
}

// NOTE: The WalletConnect runtime (WalletKit + Core) has a SINGLE owner — the
// offscreen engine (see src/background/walletconnect-offscreen.ts). This page is
// purely a UI bridge: it pairs via SIMPLE_WALLETCONNECT_PAIR and approves/rejects
// proposals and requests via SIMPLE_WALLETCONNECT_*_PROPOSAL / *_REQUEST messages.
// It must NOT create its own WalletKit client — a second client would not hold
// the pending proposal and could not honour approveSession/rejectSession.

function toHexChainId(chainId: number): string {
  return `0x${chainId.toString(16)}`;
}

function getJsonRpcResult(method: string, snapshot: WalletSnapshot): unknown {
  switch (method) {
    case "eth_requestAccounts":
    case "eth_accounts":
      return [snapshot.address];

    case "eth_chainId":
      return toHexChainId(snapshot.chainId);

    case "net_version":
      return String(snapshot.chainId);

    case "wallet_getCapabilities":
      return {
        [toHexChainId(snapshot.chainId)]: {},
      };

    default:
      throw new Error(`${method} is not supported yet.`);
  }
}

type WalletConnectPreparedTransaction = {
  to: string;
  data?: string;
  value?: string;
  gas?: string;
  gasPrice?: string;
};

function getFirstRequestParam(params: unknown): Record<string, unknown> {
  if (Array.isArray(params)) {
    return asRecord(params[0]);
  }

  return asRecord(params);
}

function getOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];

  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();

  return trimmed ? trimmed : undefined;
}

function normalizeWalletConnectTransaction(params: unknown): WalletConnectPreparedTransaction {
  const tx = getFirstRequestParam(params);
  const to = getOptionalString(tx, "to");

  if (!to) {
    throw new Error("Transaction target address is missing.");
  }

  const transaction: WalletConnectPreparedTransaction = {
    to,
  };

  const data = getOptionalString(tx, "data");
  const value = getOptionalString(tx, "value");
  const gas = getOptionalString(tx, "gas");
  const gasPrice = getOptionalString(tx, "gasPrice");

  if (data) transaction.data = data;
  if (value) transaction.value = value;
  if (gas) transaction.gas = gas;
  if (gasPrice) transaction.gasPrice = gasPrice;

  return transaction;
}

function getWalletConnectTransactionChainId(params: unknown): number | null {
  const tx = getFirstRequestParam(params);
  const rawChainId = tx.chainId;

  if (typeof rawChainId !== "string" && typeof rawChainId !== "number") {
    return null;
  }

  const chainId =
    typeof rawChainId === "number"
      ? rawChainId
      : rawChainId.toLowerCase().startsWith("0x")
        ? Number.parseInt(rawChainId, 16)
        : Number(rawChainId);

  return Number.isFinite(chainId) && chainId > 0 ? chainId : null;
}

function getWalletConnectTransactionFrom(params: unknown): string | null {
  const tx = getFirstRequestParam(params);
  return getOptionalString(tx, "from") ?? null;
}

function assertTransactionFromMatchesWallet(params: unknown, snapshot: WalletSnapshot) {
  const from = getWalletConnectTransactionFrom(params);

  if (!from) {
    return;
  }

  if (from.toLowerCase() !== snapshot.address.toLowerCase()) {
    throw new Error("Transaction sender does not match the selected SIMPLE account.");
  }
}

function shortHash(hash: string): string {
  return hash.length > 14 ? `${hash.slice(0, 8)}…${hash.slice(-6)}` : hash;
}

function getTransactionPreviewValue(params: unknown, key: string): string {
  const tx = getFirstRequestParam(params);
  return getOptionalString(tx, key) ?? "—";
}

function getApproveButtonLabel(method: string): string {
  switch (method) {
    case "wallet_switchEthereumChain":
      return "Approve network switch";

    case "eth_sendTransaction":
      return "Confirm transaction";

    case "eth_signTypedData_v4":
      return "Sign message";

    case "wallet_watchAsset":
      return "Add token";

    default:
      return "Approve";
  }
}

function canAutoRespondToMethod(method: string): boolean {
  return [
    "eth_requestAccounts",
    "eth_accounts",
    "eth_chainId",
    "net_version",
    "wallet_getCapabilities",
  ].includes(method);
}

function canApprovePendingRequest(method: string): boolean {
  return (
    method === "wallet_switchEthereumChain" ||
    method === "eth_sendTransaction" ||
    method === "eth_signTypedData_v4" ||
    method === "personal_sign" ||
    method === "wallet_watchAsset" ||
    method === "tron_signTransaction" ||
    method === "tron_signMessage" ||
    method === "tron_sendTransaction"
  );
}

function getPendingRequestActionLabel(method: string): string {
  switch (method) {
    case "wallet_switchEthereumChain":
      return "Approve network switch";

    case "personal_sign":
    case "eth_sign":
    case "eth_signTypedData":
    case "eth_signTypedData_v3":
    case "eth_signTypedData_v4":
      return "Signature confirmation required";

    case "eth_sendTransaction":
      return "Transaction confirmation required";

    case "tron_signMessage":
      return "Message signature required";

    case "tron_signTransaction":
      return "Signature confirmation required";

    case "tron_sendTransaction":
      return "Transaction confirmation required";

    default:
      return "Unsupported request";
  }
}

function formatRequestParams(params: unknown): string {
  try {
    const formatted = JSON.stringify(params ?? null, null, 2);
    return formatted.length > 2400 ? `${formatted.slice(0, 2400)}…` : formatted;
  } catch {
    return String(params ?? "");
  }
}

function getWalletWatchAssetPreviewForUi(params: unknown) {
  const direct = Array.isArray(params) ? params[0] : params;

  if (!direct || typeof direct !== "object") {
    return formatRequestParams(params);
  }

  const record = direct as Record<string, unknown>;
  const options = record.options;

  if (!options || typeof options !== "object") {
    return formatRequestParams(params);
  }

  const optionsRecord = options as Record<string, unknown>;

  return [
    `Type: ${typeof record.type === "string" ? record.type : "ERC20"}`,
    `Symbol: ${typeof optionsRecord.symbol === "string" ? optionsRecord.symbol : "—"}`,
    `Address: ${typeof optionsRecord.address === "string" ? optionsRecord.address : "—"}`,
    `Decimals: ${
      typeof optionsRecord.decimals === "number" || typeof optionsRecord.decimals === "string"
        ? String(optionsRecord.decimals)
        : "18"
    }`,
  ].join("\n");
}


function parseWalletConnectChainIdForUi(chainNamespace?: string) {
  if (!chainNamespace?.startsWith("eip155:")) {
    return null;
  }

  const parsed = Number(chainNamespace.slice("eip155:".length));

  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function getWalletConnectChainDisplayNameForUi(chainNamespace?: string) {
  const chainId = parseWalletConnectChainIdForUi(chainNamespace);

  switch (chainId) {
    case 1:
      return "Ethereum";
    case 56:
      return "BNB Smart Chain";
    case 8453:
      return "Base";
    case 11155111:
      return "Sepolia";
    default:
      return chainId ? `Chain ${chainId}` : null;
  }
}


function getWalletConnectTokenPermission(
  method: string,
  params: unknown,
  chainNamespace?: string,
): TokenPermission | null {
  if (method === "eth_signTypedData_v4") {
    return readTypedDataPermission(parseTypedData(Array.isArray(params) ? params[1] : null));
  }
  const chainId = parseWalletConnectChainIdForUi(chainNamespace);
  if (method !== "eth_sendTransaction" || chainId === null) return null;
  const tx = getFirstRequestParam(params);
  const to = getOptionalString(tx, "to");
  return to ? readTransactionPermission(getOptionalString(tx, "data"), to, chainId) : null;
}

function simpleDecodeHexUtf8(value: string) {
  const hex = value.startsWith("0x") ? value.slice(2) : value;

  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return value;
  }

  try {
    const bytes = new Uint8Array(
      hex.match(/.{2}/g)?.map((part) => parseInt(part, 16)) ?? [],
    );

    return new TextDecoder("utf-8")
      .decode(bytes)
      .replace(/\u0000/g, "")
      .trim();
  } catch {
    return value;
  }
}

function getSimplePersonalSignPreview(params: unknown) {
  const values = Array.isArray(params) ? params : [];

  const hexMessage = values.find(
    (value): value is string =>
      typeof value === "string" &&
      value.startsWith("0x") &&
      value.length > 42 &&
      !/^0x[a-fA-F0-9]{40}$/.test(value),
  );

  if (!hexMessage) {
    return formatRequestParams(params);
  }

  const decoded = simpleDecodeHexUtf8(hexMessage);

  return decoded || hexMessage;
}

function getSimpleWalletConnectPreview(method: string, params: unknown) {
  if (method === "personal_sign") {
    return getSimplePersonalSignPreview(params);
  }

  if (method === "eth_signTypedData_v4") {
    const values = Array.isArray(params) ? params : [];
    const candidate = values[1] ?? values[0] ?? params;

    if (typeof candidate === "string") {
      try {
        return JSON.stringify(JSON.parse(candidate), null, 2);
      } catch {
        return candidate;
      }
    }

    return formatRequestParams(candidate);
  }

  return formatRequestParams(params);
}


function decodeWcHexUtf8V2(value: string) {
  const hex = value.startsWith("0x") ? value.slice(2) : value;

  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return value;
  }

  const bytes = hex.match(/.{1,2}/g)?.map((part) => parseInt(part, 16)) ?? [];

  if (bytes.length === 0 || bytes.some((byte) => Number.isNaN(byte))) {
    return value;
  }

  try {
    return new TextDecoder("utf-8", { fatal: false })
      .decode(new Uint8Array(bytes))
      .replace(/\u0000/g, "")
      .trim();
  } catch {
    return value;
  }
}

function flattenWcStringsV2(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }

  if (Array.isArray(value)) {
    return value.flatMap((item) => flattenWcStringsV2(item));
  }

  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).flatMap((item) =>
      flattenWcStringsV2(item),
    );
  }

  return [];
}

function isWcAddressV2(value: string) {
  return /^0x[a-fA-F0-9]{40}$/.test(value);
}

function getWcPersonalSignPreviewV2(params: unknown) {
  const strings = flattenWcStringsV2(params);

  const hexMessage = strings.find(
    (value) =>
      value.startsWith("0x") &&
      value.length > 42 &&
      !isWcAddressV2(value),
  );

  if (hexMessage) {
    const decoded = decodeWcHexUtf8V2(hexMessage);

    if (decoded && decoded !== hexMessage) {
      return decoded;
    }

    return hexMessage;
  }

  const nonAddressText = strings.find((value) => !isWcAddressV2(value));

  return nonAddressText || formatRequestParams(params);
}

function getWcTypedDataPreviewV2(params: unknown) {
  const values = Array.isArray(params) ? params : [];
  const candidate = values[1] ?? values[0] ?? params;

  if (typeof candidate === "string") {
    try {
      return JSON.stringify(JSON.parse(candidate), null, 2);
    } catch {
      return candidate;
    }
  }

  return formatRequestParams(candidate);
}

function getWcPreviewTextV2(method: string, params: unknown) {
  if (method === "personal_sign") {
    return getWcPersonalSignPreviewV2(params);
  }

  if (method === "eth_signTypedData_v4") {
    return getWcTypedDataPreviewV2(params);
  }

  if (method === "eth_sendTransaction") {
    return [
      `From: ${getTransactionPreviewValue(params, "from")}`,
      `To: ${getTransactionPreviewValue(params, "to")}`,
      `Value: ${getTransactionPreviewValue(params, "value")}`,
      `Gas: ${getTransactionPreviewValue(params, "gas")}`,
      `Chain: ${getWalletConnectTransactionChainId(params) ?? "Selected network"}`,
    ].join("\n");
  }

  return formatRequestParams(params);
}

type WalletConnectApprovalView = {
  title: string;
  description: string;
  status: string;
  previewTitle: string;
  previewText: string;
  primaryLabel: string;
  requiresPassword: boolean;
};

// Best-effort human-readable preview of a tron_signMessage payload. Accepts a
// bare string, [string], or { message|data|text }, and decodes hex to UTF-8 when
// possible. Falls back to the raw params dump.
function getTronWcMessagePreview(params: unknown): string {
  try {
    let value: unknown = Array.isArray(params) ? params[0] : params;

    if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      value = record.message ?? record.data ?? record.text;
    }

    if (typeof value === "string" && value.length > 0) {
      if (/^0x[0-9a-fA-F]+$/.test(value) && value.length % 2 === 0) {
        try {
          const hex = value.slice(2);
          const bytes = new Uint8Array(
            (hex.match(/.{1,2}/g) ?? []).map((byte) => parseInt(byte, 16)),
          );
          return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } catch {
          return value;
        }
      }
      return value;
    }
  } catch {
    // fall through to raw dump
  }

  return formatRequestParams(params);
}

function getWalletConnectApprovalView(
  method: string,
  params: unknown,
): WalletConnectApprovalView {
  switch (method) {
    case "personal_sign":
      return {
        title: "Sign message",
        description: t("wc.signMessageDesc"),
        status: t("wc.signatureRequired"),
        previewTitle: t("wc.messagePreview"),
        previewText: getWcPreviewTextV2(method, params),
        primaryLabel: "Sign",
        requiresPassword: true,
      };

    case "eth_signTypedData_v4":
      return {
        title: "Sign typed data",
        description: t("wc.signTypedDataDesc"),
        status: t("wc.typedDataRequired"),
        previewTitle: t("wc.typedDataPreview"),
        previewText: getWcPreviewTextV2(method, params),
        primaryLabel: "Sign",
        requiresPassword: true,
      };

    case "eth_sendTransaction":
      return {
        title: "Confirm transaction",
        description: t("wc.transactionDesc"),
        status: t("wc.transactionConfirmationRequired"),
        previewTitle: t("wc.transactionPreview"),
        previewText: getWcPreviewTextV2(method, params),
        primaryLabel: "Confirm transaction",
        requiresPassword: true,
      };

    case "tron_signTransaction":
      return {
        title: t("wc.signTronTx"),
        description: t("wc.signTronTxDesc"),
        status: t("wc.tronSignatureRequired"),
        previewTitle: t("wc.transactionPreview"),
        previewText: formatRequestParams(params),
        primaryLabel: "Sign transaction",
        requiresPassword: true,
      };

    case "tron_signMessage":
      return {
        title: t("wc.signTronMessage"),
        description: t("wc.signTronMessageDesc"),
        status: t("wc.messageSignatureRequired"),
        previewTitle: t("wc.messagePreview"),
        previewText: getTronWcMessagePreview(params),
        primaryLabel: "Sign message",
        requiresPassword: true,
      };

    case "tron_sendTransaction":
      return {
        title: t("wc.sendTronTx"),
        description: t("wc.sendTronTxDesc"),
        status: t("wc.transactionConfirmationRequired"),
        previewTitle: t("wc.transactionPreview"),
        previewText: formatRequestParams(params),
        primaryLabel: "Send transaction",
        requiresPassword: true,
      };

    case "wallet_watchAsset":
      return {
        title: t("wc.addToken"),
        description: t("wc.addTokenDesc"),
        status: t("wc.tokenAddRequest"),
        previewTitle: t("wc.tokenPreview"),
        previewText: getWalletWatchAssetPreviewForUi(params),
        primaryLabel: "Add token",
        requiresPassword: false,
      };

    case "wallet_switchEthereumChain":
      return {
        title: "Switch network",
        description: t("wc.switchNetworkDesc"),
        status: t("wc.networkSwitchRequest"),
        previewTitle: t("wc.networkPreview"),
        previewText: formatRequestParams(params),
        primaryLabel: "Switch network",
        requiresPassword: false,
      };

    case "wallet_addEthereumChain":
      return {
        title: t("wc.addNetwork"),
        description: t("wc.addNetworkDesc"),
        status: t("wc.networkAddRequest"),
        previewTitle: t("wc.networkPreview"),
        previewText: formatRequestParams(params),
        primaryLabel: "Add network",
        requiresPassword: false,
      };

    case "wallet_getCapabilities":
      return {
        title: t("wc.walletCapabilities"),
        description: t("wc.walletCapabilitiesDesc"),
        status: t("wc.capabilityRequest"),
        previewTitle: t("wc.requestPreview"),
        previewText: formatRequestParams(params),
        primaryLabel: "Approve",
        requiresPassword: false,
      };

    default:
      return {
        title: t("wc.confirmRequest"),
        description: t("wc.genericRequestDesc"),
        status: t("wc.unsupportedRequest"),
        previewTitle: t("wc.requestPreview"),
        previewText: formatRequestParams(params),
        primaryLabel: "Approve",
        requiresPassword: false,
      };
  }
}



function isHexAddress(value: string) {
  return /^0x[a-fA-F0-9]{40}$/.test(value);
}

function decodeHexToReadableText(value: string) {
  const hex = value.startsWith("0x") ? value.slice(2) : value;

  if (!hex || hex.length % 2 !== 0 || !/^[a-fA-F0-9]+$/.test(hex)) {
    return value;
  }

  try {
    const bytes = new Uint8Array(
      hex.match(/.{1,2}/g)?.map((chunk) => parseInt(chunk, 16)) ?? [],
    );

    const decoded = new TextDecoder("utf-8", { fatal: false })
      .decode(bytes)
      .replace(/\u0000/g, "")
      .trim();

    return decoded || value;
  } catch {
    return value;
  }
}

function collectStringsFromUnknown(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }

  if (Array.isArray(value)) {
    return value.flatMap((item) => collectStringsFromUnknown(item));
  }

  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).flatMap((item) =>
      collectStringsFromUnknown(item),
    );
  }

  return [];
}

function getReadablePersonalSignPreview(params: unknown) {
  const strings = collectStringsFromUnknown(params);

  const messageCandidate =
    strings.find(
      (value) =>
        value.startsWith("0x") &&
        value.length > 42 &&
        !isHexAddress(value),
    ) ??
    strings.find((value) => !isHexAddress(value)) ??
    "";

  if (!messageCandidate) {
    return formatRequestParams(params);
  }

  const readable = messageCandidate.startsWith("0x")
    ? decodeHexToReadableText(messageCandidate)
    : messageCandidate;

  return readable.trim() || formatRequestParams(params);
}

function getReadableTypedDataPreview(params: unknown) {
  const values = Array.isArray(params) ? params : [];
  const typedData = values[1] ?? values[0] ?? params;

  if (typeof typedData === "string") {
    try {
      return JSON.stringify(JSON.parse(typedData), null, 2);
    } catch {
      return typedData;
    }
  }

  return formatRequestParams(typedData);
}

function getWalletConnectApprovalPreview(method: string, params: unknown) {
  if (method === "personal_sign") {
    return getReadablePersonalSignPreview(params);
  }

  if (method === "eth_signTypedData_v4") {
    return getReadableTypedDataPreview(params);
  }

  if (method === "eth_sendTransaction") {
    return [
      `From: ${getTransactionPreviewValue(params, "from")}`,
      `To: ${getTransactionPreviewValue(params, "to")}`,
      `Value: ${getTransactionPreviewValue(params, "value")}`,
      `Gas: ${getTransactionPreviewValue(params, "gas")}`,
      `Chain: ${
        getWalletConnectTransactionChainId(params) ?? "Selected network"
      }`,
    ].join("\n");
  }

  return formatRequestParams(params);
}


function decodeWalletConnectHexMessage(value: string) {
  const hex = value.startsWith("0x") ? value.slice(2) : value;

  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return value;
  }

  try {
    const bytes = new Uint8Array(
      hex.match(/.{1,2}/g)?.map((part) => parseInt(part, 16)) ?? [],
    );

    const decoded = new TextDecoder()
      .decode(bytes)
      .replace(/\u0000/g, "")
      .trim();

    return decoded || value;
  } catch {
    return value;
  }
}

function getPersonalSignMessagePreview(params: unknown) {
  if (!Array.isArray(params)) {
    return formatRequestParams(params);
  }

  const messageCandidate = params.find(
    (value): value is string =>
      typeof value === "string" &&
      value.startsWith("0x") &&
      value.length > 10,
  );

  if (!messageCandidate) {
    return formatRequestParams(params);
  }

  return decodeWalletConnectHexMessage(messageCandidate);
}

function getTypedDataMessagePreview(params: unknown) {
  if (!Array.isArray(params)) {
    return formatRequestParams(params);
  }

  const typedDataCandidate = params[1] ?? params[0];

  if (typeof typedDataCandidate !== "string") {
    return formatRequestParams(typedDataCandidate ?? params);
  }

  try {
    return JSON.stringify(JSON.parse(typedDataCandidate), null, 2);
  } catch {
    return typedDataCandidate;
  }
}


function decodeHexUtf8Preview(value: string) {
  const normalized = value.startsWith("0x") ? value.slice(2) : value;

  if (!normalized || normalized.length % 2 !== 0) {
    return value;
  }

  try {
    const bytes = normalized.match(/.{1,2}/g)?.map((byte) => parseInt(byte, 16)) ?? [];

    if (bytes.some((byte) => Number.isNaN(byte))) {
      return value;
    }

    const decoded = new TextDecoder()
      .decode(new Uint8Array(bytes))
      .replace(/\u0000/g, "")
      .trim();

    return decoded || value;
  } catch {
    return value;
  }
}

function formatPersonalSignPreview(params: unknown) {
  const values = Array.isArray(params) ? params : [];

  const stringValues = values.filter(
    (value): value is string => typeof value === "string",
  );

  const hexMessage =
    stringValues.find((value) => value.startsWith("0x") && value.length > 10) ??
    stringValues[0];

  if (!hexMessage) {
    return formatRequestParams(params);
  }

  const decoded = hexMessage.startsWith("0x")
    ? decodeHexUtf8Preview(hexMessage)
    : hexMessage;

  return decoded;
}

function formatTypedDataPreview(params: unknown) {
  const values = Array.isArray(params) ? params : [];
  const typedData = values.length > 1 ? values[1] : values[0];

  if (typeof typedData === "string") {
    try {
      return JSON.stringify(JSON.parse(typedData), null, 2);
    } catch {
      return typedData;
    }
  }

  return formatRequestParams(typedData ?? params);
}


function extractSwitchChainId(params: unknown): number {
  const firstParam = Array.isArray(params) ? params[0] : params;
  const record = asRecord(firstParam);
  const rawChainId = record.chainId;

  if (typeof rawChainId !== "string" && typeof rawChainId !== "number") {
    throw new Error("Switch network request does not include chainId.");
  }

  const chainId =
    typeof rawChainId === "number"
      ? rawChainId
      : rawChainId.toLowerCase().startsWith("0x")
        ? Number.parseInt(rawChainId, 16)
        : Number(rawChainId);

  if (!Number.isFinite(chainId) || chainId <= 0) {
    throw new Error("Switch network request includes an invalid chainId.");
  }

  return chainId;
}

async function updateSelectedChainId(chainId: number) {
  const stored = await chromeStorageGet(["walletState"]);
  const walletState = asRecord(stored.walletState);

  const nextWalletState = {
    ...walletState,
    selectedChainId: chainId,
  };

  await chromeStorageSet({
    walletState: nextWalletState,
  });

  try {
    localStorage.setItem("walletState", JSON.stringify(nextWalletState));
  } catch {
    // Local storage can be unavailable in some extension surfaces.
  }
}

function makeWcError(
  reason: "uri" | "timeout" | "relay" | "proposal" | "generic",
  rawMessage?: string,
): WcError {
  switch (reason) {
    case "uri":
      return {
        title: t("wc.invalidLink"),
        subtitle: t("wc.invalidLinkSub"),
        action: t("common.retry"),
      };
    case "timeout":
      return {
        title: t("wc.timedOut"),
        subtitle: t("wc.timedOutSub"),
        action: t("common.retry"),
      };
    case "relay":
      return {
        title: t("wc.failed"),
        subtitle: t("wc.failedSub"),
        action: t("common.retry"),
      };
    case "proposal":
      return {
        title: t("wc.expired"),
        subtitle: t("wc.expiredSub"),
        action: t("common.retry"),
      };
    default: {
      const isRelayError =
        rawMessage != null &&
        /relay|websocket|network|offline|unreachable|failed to fetch|socket/i.test(rawMessage);

      if (isRelayError) {
        return {
          title: t("wc.failed"),
          subtitle: t("wc.failedSub"),
          action: t("common.retry"),
        };
      }

      const isProposalError =
        rawMessage != null &&
        /expired|rejected|cancelled|not found|invalid proposal/i.test(rawMessage);

      if (isProposalError) {
        return {
          title: t("wc.expired"),
          subtitle: t("wc.expiredSub"),
          action: t("common.retry"),
        };
      }

      return {
        title: t("wc.connectionFailed"),
        subtitle: rawMessage ?? t("wc.unexpectedError"),
        action: t("common.retry"),
      };
    }
  }
}

async function respondUnsupported(client: WalletKitClient, topic: string, id: number, message: string) {
  await client.respondSessionRequest?.({
    topic,
    response: {
      id,
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message,
      },
    },
  });
}

export default function WalletConnectPage({
  onBack,
  onConnected,
}: WalletConnectPageProps) {
  const [uri, setUri] = useState("");
  const [proposal, setProposal] = useState<WalletConnectProposal | null>(null);
  const { t } = useTranslation();
  const [status, setStatus] = useState(t("wc.ready"));
  const [wcError, setWcError] = useState<WcError | null>(null);
  const [isPairing, setIsPairing] = useState(false);
  const [isApproving, setIsApproving] = useState(false);
  const [pendingRequest, setPendingRequest] = useState<WalletConnectPendingRequest | null>(null);
  const [isResponding, setIsResponding] = useState(false);
  const [approvalPassword, setApprovalPassword] = useState("");
  // The request whose risk was ticked: the next one starts unticked.
  const [riskAcceptedFor, setRiskAcceptedFor] = useState<number | null>(null);
  const [sessions, setSessions] = useState<ConnectedSitePermission[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);

  const site = useMemo(() => {
    return proposal ? getProposalSite(proposal) : null;
  }, [proposal]);

  useEffect(() => {
    const searchParams = new URLSearchParams(window.location.search);
    const surface = searchParams.get("surface");

    if (surface !== "approval") {
      return;
    }

    setStatus(t("wc.restoringSessions"));

    // A session proposal (connection request) takes precedence over a pending
    // signing request. Both surface in this same approval window.
    void (async () => {
      const sanitized = await fetchPendingWalletConnectProposal();

      if (sanitized) {
        setProposal(toDisplayProposal(sanitized));
        setWcError(null);
        setStatus(t("wc.waitingApproval"));
        return;
      }

      const request = await readPendingWalletConnectRequest();

      if (!request) {
        setStatus(t("wc.ready"));
        return;
      }

      setPendingRequest(request);
      setWcError(null);
      setStatus(t("wc.waitingApproval"));
    })();
  }, []);

  async function loadSessions() {
    setSessionsLoading(true);

    try {
      const sites = await readConnectedSites();
      setSessions(sites);
    } finally {
      setSessionsLoading(false);
    }
  }

  async function disconnectSession(id: string) {
    const current = await readConnectedSites();
    const target = current.find((site) => site.id === id || site.origin === id);
    const next = revokeConnectedSitePermission(current, { id });
    await writeConnectedSites(next);
    setSessions(next);
    // Tear down the live WalletConnect session too.
    if (target?.source === "walletconnect" && target.topic) {
      void sendWalletConnectEngineMessage({
        type: "SIMPLE_WALLETCONNECT_DISCONNECT_SESSION",
        topic: target.topic,
      }).catch(() => {});
    }
  }

  // The offscreen engine processes (and auto-approves or rejects) the session
  // proposal asynchronously after pairing. If approval failed — e.g. an
  // unsupported TRON method/chain — it records the reason in storage. Surface a
  // fresh error (newer than this pairing attempt) so the user sees why.
  async function surfaceRecentProposalError(since: number): Promise<void> {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));

      const stored = await chromeStorageGet("lastWalletConnectProposalError");
      const err = stored["lastWalletConnectProposalError"] as
        | { message?: string; createdAt?: string }
        | undefined;

      if (
        err?.message &&
        err.createdAt &&
        new Date(err.createdAt).getTime() >= since
      ) {
        setWcError(makeWcError("generic", err.message));
        setStatus(t("wc.connectionFailedShort"));
        return;
      }
    }
  }

  async function pair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const nextUri = uri.trim();

    if (!nextUri.startsWith("wc:")) {
      setWcError(makeWcError("uri"));
      return;
    }

    const pairStartedAt = Date.now();
    setIsPairing(true);
    setWcError(null);
    setStatus(t("wc.connecting"));

    try {
      const pairingPromise = sendWalletConnectEngineMessage<{
        ok?: boolean;
        error?: string;
      }>({
        type: "SIMPLE_WALLETCONNECT_PAIR",
        uri: nextUri,
      });

      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("PAIR_TIMEOUT")), PAIR_TIMEOUT_MS);
      });

      const response = await Promise.race([pairingPromise, timeoutPromise]);

      if (!response?.ok) {
        throw new Error(response?.error ?? "WalletConnect pairing failed.");
      }

      setUri("");
      setStatus(t("wc.waitingDappApproval"));
      await onConnected?.();
      await loadSessions();
      await surfaceRecentProposalError(pairStartedAt);
    } catch (nextError) {
      const msg = nextError instanceof Error ? nextError.message : "";

      if (msg === "PAIR_TIMEOUT") {
        setWcError(makeWcError("timeout"));
        setStatus(t("wc.connectionTimedOut"));
      } else {
        setWcError(makeWcError("generic", msg));
        setStatus(t("wc.connectionFailedShort"));
      }
    } finally {
      setIsPairing(false);
    }
  }

  // Approve routes through the offscreen engine — the sole WalletKit owner. The
  // engine builds the approved namespaces from the supported allowlist, calls
  // approveSession, and only then records the connected site.
  async function approveProposal() {
    if (!proposal) {
      return;
    }

    setIsApproving(true);
    setWcError(null);
    setStatus(t("wc.approvingSession"));

    try {
      const response = await sendWalletConnectEngineMessage<{
        ok?: boolean;
        error?: string;
      }>({
        type: "SIMPLE_WALLETCONNECT_APPROVE_PROPOSAL",
      });

      if (!response?.ok) {
        throw new Error(response?.error ?? t("wc.approvalFailed"));
      }

      setProposal(null);
      setUri("");
      setStatus(t("wc.sessionApproved"));
      await onConnected?.();
      await loadSessions();

      const searchParams = new URLSearchParams(window.location.search);
      if (searchParams.get("surface") === "approval") {
        window.setTimeout(() => window.close(), 700);
      }
    } catch (nextError) {
      const msg = nextError instanceof Error ? nextError.message : "";
      setWcError(makeWcError("generic", msg));
      setStatus(t("wc.approvalFailed"));
    } finally {
      setIsApproving(false);
    }
  }

  async function rejectProposal() {
    if (!proposal) {
      return;
    }

    setIsApproving(true);
    setWcError(null);
    setStatus(t("wc.rejectingSession"));

    try {
      const response = await sendWalletConnectEngineMessage<{
        ok?: boolean;
        error?: string;
      }>({
        type: "SIMPLE_WALLETCONNECT_REJECT_PROPOSAL",
      });

      if (!response?.ok) {
        throw new Error(response?.error ?? "");
      }

      setProposal(null);
      setStatus(t("wc.sessionRejected"));

      const searchParams = new URLSearchParams(window.location.search);
      if (searchParams.get("surface") === "approval") {
        window.setTimeout(() => window.close(), 300);
      }
    } catch (nextError) {
      const msg = nextError instanceof Error ? nextError.message : "";
      setWcError(makeWcError("proposal", msg));
    } finally {
      setIsApproving(false);
    }
  }

  async function approvePendingRequest() {
    if (!pendingRequest) {
      return;
    }

    setIsResponding(true);
    setWcError(null);
    setStatus(`Approving ${pendingRequest.method}…`);

    try {
      const needsPassword = ["eth_sendTransaction", "eth_signTypedData_v4", "personal_sign", "tron_signTransaction", "tron_signMessage", "tron_sendTransaction"].includes(
        pendingRequest.method,
      );

      const password = approvalPassword.trim();

      if (needsPassword && !password) {
        throw new Error(t("wc.passwordRequired"));
      }

      const response = await sendWalletConnectEngineMessage<{
        ok?: boolean;
        error?: string;
        result?: unknown;
      }>({
        type: "SIMPLE_WALLETCONNECT_APPROVE_REQUEST",
        requestId: pendingRequest.id,
        password,
      });

      if (!response?.ok) {
        throw new Error(response?.error ?? t("wc.requestApprovalFailed"));
      }

      setPendingRequest(null);
      setApprovalPassword("");
      await clearPendingWalletConnectRequest();

      if (pendingRequest.method === "eth_sendTransaction") {
        setStatus(t("wc.txSubmitted"));
      } else if (pendingRequest.method === "eth_signTypedData_v4") {
        setStatus(t("wc.messageSigned"));
      } else {
        setStatus(t("wc.requestApproved"));
      }

      const searchParams = new URLSearchParams(window.location.search);
      if (searchParams.get("surface") === "approval") {
        window.setTimeout(() => window.close(), 700);
      }
    } catch (nextError) {
      console.error("WalletConnect request approval failed:", nextError);

      const msg = nextError instanceof Error ? nextError.message : "";
      setWcError(makeWcError("generic", msg));
      setStatus(t("wc.requestApprovalFailed"));
    } finally {
      setIsResponding(false);
    }
  }

  async function rejectPendingRequest() {
    if (!pendingRequest) {
      return;
    }

    setIsResponding(true);
    setWcError(null);
    setStatus(t("wc.rejectingRequest"));

    try {
      const response = await sendWalletConnectEngineMessage<{
        ok?: boolean;
        error?: string;
      }>({
        type: "SIMPLE_WALLETCONNECT_REJECT_REQUEST",
        requestId: pendingRequest.id,
      });

      if (!response?.ok) {
        throw new Error(response?.error ?? t("wc.requestRejectionFailed"));
      }

      setPendingRequest(null);
      setApprovalPassword("");
      await clearPendingWalletConnectRequest();
      setStatus(t("wc.requestRejected"));

      const searchParams = new URLSearchParams(window.location.search);
      if (searchParams.get("surface") === "approval") {
        window.setTimeout(() => window.close(), 300);
      }
    } catch (nextError) {
      const msg = nextError instanceof Error ? nextError.message : "";
      setWcError(makeWcError("generic", msg));
      setStatus(t("wc.requestRejectionFailed"));
    } finally {
      setIsResponding(false);
    }
  }

  useEffect(() => {
    // WalletConnect runtime is owned by the offscreen engine.
    // This page is only a UI bridge: pair URI, show pending approval,
    // and send Confirm / Reject messages to the engine.
    void sendWalletConnectEngineMessage({
      type: "SIMPLE_WALLETCONNECT_ENGINE_PING",
    }).catch((nextError) => {
      console.warn("WalletConnect engine ping failed:", nextError);
    });

    void loadSessions();
  }, []);

  if (pendingRequest) {
    const method = pendingRequest.method;
    const requestedWalletConnectChainName =
      getWalletConnectChainDisplayNameForUi(
        (pendingRequest as { chainId?: string }).chainId,
      );
    const shouldShowNetworkSwitchNotice =
      method === "eth_sendTransaction" && Boolean(requestedWalletConnectChainName);

    const requiresPassword =
      method === "eth_sendTransaction" ||
      method === "eth_signTypedData_v4" ||
      method === "personal_sign" ||
      method === "tron_signTransaction" ||
      method === "tron_signMessage" ||
      method === "tron_sendTransaction";

    // Same reading as in the site approval window: what the request lets someone do
    // with the user's tokens.
    const permission = getWalletConnectTokenPermission(
      method,
      pendingRequest.params,
      (pendingRequest as { chainId?: string }).chainId,
    );

    const canApprove =
      !isResponding &&
      (!permission?.needsConsent || riskAcceptedFor === pendingRequest.id) &&
      (!requiresPassword || approvalPassword.trim().length > 0);

    const requestTitle =
      method === "personal_sign" || method === "eth_signTypedData_v4"
        ? t("approval.signMessage")
        : method === "wallet_watchAsset"
          ? t("wc.addToken")
          : method === "eth_sendTransaction"
            ? t("approval.confirmTransaction")
            : t("wc.confirmRequest");

    const approveLabel =
      method === "personal_sign" || method === "eth_signTypedData_v4"
        ? t("approval.sign")
        : method === "wallet_watchAsset"
          ? t("wc.addToken")
          : method === "eth_sendTransaction"
            ? t("approval.confirm")
            : t("approval.approve");

    const statusLabel =
      method === "personal_sign" || method === "eth_signTypedData_v4"
        ? t("wc.signatureRequired")
        : method === "wallet_watchAsset"
          ? t("wc.tokenApprovalRequired")
          : method === "eth_sendTransaction"
            ? t("wc.transactionConfirmationRequired")
            : t("wc.approvalRequired");

    const previewTitle =
      method === "personal_sign" || method === "eth_signTypedData_v4"
        ? t("approval.messagePreview")
        : method === "eth_sendTransaction"
          ? t("wc.transactionPreview")
          : t("wc.requestPreview");

    const approvalView = getWalletConnectApprovalView(
      method,
      pendingRequest.params,
    );

    const previewText = approvalView.previewText;
    const txPreviewText =
      method === "eth_sendTransaction" && requestedWalletConnectChainName
        ? previewText.replace(
            "Chain: Selected network",
            `Chain: ${requestedWalletConnectChainName}`,
          )
        : previewText;

    return (
      <main
        style={{
          position: "fixed",
          inset: 0,
          height: "100dvh",
          minHeight: "100dvh",
          width: "100vw",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          background: "var(--bg-muted)",
          color: "var(--ink-1)",
          boxSizing: "border-box",
        }}
      >
        <header
          style={{
            height: 56,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            gap: 12,
            padding: "0 14px",
            borderBottom: "1px solid var(--line)",
            background: "var(--bg-muted)",
            width: "100%",
            boxSizing: "border-box",
          }}
        >
          <button
            type="button"
            aria-label={t("common.back")}
            onClick={onBack}
            style={{
              width: 34,
              height: 34,
              border: "none",
              borderRadius: "var(--radius-card)",
              background: "transparent",
              color: "var(--ink-1)",
              cursor: "pointer",
              fontSize: 18,
              lineHeight: "30px",
              padding: 0,
            }}
          >
            ‹
          </button>

          <div
            style={{
              fontSize: 16,
              fontWeight: 600,
              letterSpacing: "-0.02em",
            }}
          >
            {t("wc.confirmRequest")}
          </div>
        </header>

        <section
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            padding: "14px 14px 164px",
            width: "100%",
            display: "grid",
            gap: 14,
            alignContent: "start",
            boxSizing: "border-box",
          }}
        >
          <div style={{ display: "grid", gap: 14 }}>
            <div
              style={{
                width: 46,
                height: 46,
                borderRadius: "var(--radius-control)",
                background: "var(--ink-1)",
                color: "var(--bg-surface)",
                display: "grid",
                placeItems: "center",
                fontSize: 15,
                fontWeight: 600,
              }}
            >
              WC
            </div>

            <div style={{ display: "grid", gap: 7 }}>
              <h1
                style={{
                  margin: 0,
                  fontSize: 18,
                  lineHeight: "27px",
                  letterSpacing: "-0.01em",
                  fontWeight: 600,
                }}
              >
                {requestTitle}
              </h1>

              <p
                style={{
                  margin: 0,
                  color: "var(--ink-3)",
                  fontSize: 13,
                  lineHeight: "19px",
                }}
              >
                {approvalView.description}
              </p>
            </div>
          </div>

          <div className="appr-card">
            {permission ? <TokenPermissionRows permission={permission} /> : null}
            <div
              style={{
                display: "grid",
                padding: "10px 14px",
                gap: 8,
                fontSize: 13,
                lineHeight: "19px",
              }}
            >
              <div>
                <strong>{t("wc.methodLabel")}</strong> {method}
              </div>
              <div>
                <strong>{t("wc.statusLabel")}</strong> {approvalView.status}
              </div>
            </div>

            <div
              style={{
                border: "1px solid var(--line)",
                borderRadius: "var(--radius-card)",
                background: "var(--bg-muted)",
                padding: 14,
                display: "grid",
                gap: 10,
                overflow: "hidden",
                boxSizing: "border-box",
              }}
            >
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  letterSpacing: "-0.01em",
                }}
              >
                {approvalView.previewTitle}
              </div>

              <pre
                style={{
                  margin: 0,
                  maxHeight: 128,
                  overflowY: "auto",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  overflowWrap: "anywhere",
                  fontFamily:
                    'Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
                  color: "var(--ink-3)",
                  fontSize: 12,
                  lineHeight: "18px",
                }}
              >
                {String(txPreviewText).trim() ||
                  t("wc.noReadablePreview")}
              </pre>
            </div>

            <div
              style={{
                display: "grid",
                gap: 8,
                padding: 14,
              }}
            >
              <div
                style={{
                  color: "var(--ink-1)",
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                {t("wc.rawRequestData")}
              </div>

              <div
                style={{
                  overflow: "hidden",
                  border: "1px solid var(--line)",
                  borderRadius: "var(--radius-card)",
                  background: "var(--bg-surface)",
                  boxSizing: "border-box",
                }}
              >
                <div
                  style={{
                    minHeight: 36,
                    padding: "0 10px 0 12px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    borderBottom: "1px solid var(--line)",
                    background: "var(--bg-muted)",
                    color: "var(--ink-3)",
                    fontSize: 12,
                    fontWeight: 600,
                    boxSizing: "border-box",
                  }}
                >
                  <span>{t("wc.requestBody")}</span>

                  <button
                    type="button"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();

                      void navigator.clipboard?.writeText(
                        formatRequestParams(pendingRequest.params),
                      );
                    }}
                    style={{
                      height: 26,
                      minWidth: 58,
                      padding: "0 10px",
                      border: "1px solid var(--line-strong)",
                      borderRadius: "var(--radius-small)",
                      background: "var(--bg-surface)",
                      color: "var(--ink-1)",
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    {t("common.copy")}
                  </button>
                </div>

                <div
                  style={{
                    height: 112,
                    maxHeight: 112,
                    overflowY: "auto",
                    overflowX: "hidden",
                    padding: 12,
                    background: "var(--bg-muted)",
                    boxSizing: "border-box",
                    scrollbarWidth: "thin",
                  }}
                >
                  <pre
                    style={{
                      margin: 0,
                      color: "var(--ink-2)",
                      fontFamily:
                        'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
                      fontSize: 11,
                      lineHeight: "17px",
                      whiteSpace: "pre-wrap",
                      overflowWrap: "anywhere",
                      wordBreak: "break-word",
                    }}
                  >
                    {formatRequestParams(pendingRequest.params)}
                  </pre>
                </div>
              </div>
            </div>
          </div>

          {permission ? <TokenPermissionRisks permission={permission} /> : null}
          {permission?.needsConsent ? (
            <RiskConsent
              checked={riskAcceptedFor === pendingRequest.id}
              disabled={isResponding}
              onChange={(checked) => setRiskAcceptedFor(checked ? pendingRequest.id : null)}
            />
          ) : null}

          {requiresPassword ? (
            <label
              style={{
                display: "grid",
                gap: 8,
              }}
            >
              <span
                style={{
                  fontSize: 12,
                  letterSpacing: "0.16em",
                  textTransform: "uppercase",
                  fontWeight: 600,
                  color: "var(--ink-2)",
                }}
              >
                {t("common.walletPassword")}
              </span>

              <input
                type="password"
                value={approvalPassword}
                onChange={(event) => setApprovalPassword(event.target.value)}
                placeholder={t("common.enterWalletPassword")}
                autoFocus
                onKeyDown={(event) => {
                  if (event.key === "Enter" && canApprove) {
                    event.preventDefault();
                    void approvePendingRequest();
                  }
                }}
                style={{
                  width: "100%",
                  minWidth: 0,
                  height: 46,
                  borderRadius: "var(--radius-control)",
                  border: "1px solid var(--line)",
                  background: "var(--bg-surface)",
                  padding: "0 14px",
                  fontSize: 15,
                  outline: "none",
                  boxSizing: "border-box",
                }}
              />

              <span
                style={{
                  color: "var(--ink-3)",
                  fontSize: 12,
                  lineHeight: "16px",
                }}
              >
                {t("wc.signAvailableAfterPassword")}
              </span>
            </label>
          ) : null}

          {shouldShowNetworkSwitchNotice ? (
            <div
              style={{
                borderRadius: "var(--radius-card)",
                background: "var(--warn-soft)",
                color: "var(--warn)",
                padding: "10px 12px",
                fontSize: 12,
                lineHeight: "17px",
                fontWeight: 600,
                border: "1px solid var(--warn-soft)",
              }}
            >
              {t("wc.willSwitchNetwork", { chain: requestedWalletConnectChainName ?? "" })}
            </div>
          ) : null}

          <div
            style={{
              borderRadius: "var(--radius-card)",
              background: "var(--bg-muted)",
              color: "var(--ink-3)",
              padding: "10px 12px",
              fontSize: 12,
              lineHeight: "17px",
            }}
          >
            {t("wc.requestReceived", { method })}
          </div>
        </section>

        <footer
          style={{
            position: "fixed",
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 50,
            borderTop: "1px solid var(--line)",
            background: "var(--bg-muted)",
            padding: "10px 14px 14px",
            width: "100%",
            display: "grid",
            gap: 10,
            boxSizing: "border-box",
          }}
        >
          <button
            type="button"
            className="btn primary lg full"
            onClick={() => void approvePendingRequest()}
            disabled={!canApprove}
            style={{
              width: "100%",
              height: 46,
              borderRadius: "var(--radius-control)",
              border: "none",
              background: canApprove ? "var(--ink-1)" : "var(--line-strong)",
              color: "var(--bg-surface)",
              fontSize: 16,
              fontWeight: 600,
              cursor: canApprove ? "pointer" : "default",
            }}
          >
            {isResponding ? t("common.processing") : approveLabel}
          </button>

          <button
            type="button"
            className="btn secondary lg full"
            onClick={() => void rejectPendingRequest()}
            disabled={isResponding}
            style={{
              width: "100%",
              height: 46,
              borderRadius: "var(--radius-control)",
              border: "1px solid var(--line-strong)",
              background: "var(--bg-surface)",
              color: "var(--ink-1)",
              fontSize: 16,
              fontWeight: 600,
              cursor: isResponding ? "default" : "pointer",
            }}
          >
            {t("approval.reject")}
          </button>
        </footer>
      </main>
    );
  }

  return (
    <main
      style={{
        height: "100vh",
        minHeight: "100vh",
        width: "100%",
        overflowY: "auto",
        overflowX: "hidden",
        background: "var(--bg, var(--bg-surface))",
        color: "var(--text-primary, var(--ink-1))",
      }}
    >
      <header
        style={{
          position: "sticky",
          top: 0,
          zIndex: 20,
          height: 56,
          borderBottom: "1px solid var(--border, var(--bg-muted))",
          background: "var(--bg, var(--bg-surface))",
        }}
      >
        <div
          style={{
            width: "100%",
            maxWidth: 680,
            height: "100%",
            margin: "0 auto",
            padding: "0 12px",
            boxSizing: "border-box",
            display: "grid",
            gridTemplateColumns: "44px 1fr 44px",
            alignItems: "center",
          }}
        >
          <button
            type="button"
            onClick={onBack}
            aria-label={t("common.back")}
            style={{
              width: 36,
              height: 36,
              border: 0,
              background: "transparent",
              color: "var(--text-primary, var(--ink-1))",
              cursor: "pointer",
              padding: 0,
            }}
          >
            <BackIcon />
          </button>

          <div
            style={{
              fontSize: 15,
              lineHeight: "20px",
              fontWeight: 600,
            }}
          >
            WalletConnect
          </div>

          <div />
        </div>
      </header>

      <section
        style={{
          width: "100%",
          maxWidth: 680,
          margin: "0 auto",
          padding: "20px 14px 24px",
          boxSizing: "border-box",
        }}
      >
        <h1
          style={{
            margin: 0,
            maxWidth: 520,
            fontSize: 18,
            lineHeight: "24px",
            letterSpacing: "-0.01em",
            fontWeight: 600,
          }}
        >
          WalletConnect
        </h1>

        <p
          style={{
            margin: "14px 0 0",
            maxWidth: 560,
            color: "var(--text-secondary, var(--ink-3))",
            fontSize: 14,
            lineHeight: "21px",
          }}
        >
          {t("wc.pasteUriDesc")}
        </p>

        <form onSubmit={pair} style={{ marginTop: 34, display: "grid", gap: 12 }}>
          <label style={{ display: "grid", gap: 8 }}>
            <span
              style={{
                color: "var(--text-primary, var(--ink-1))",
                fontSize: 12,
                lineHeight: "16px",
                letterSpacing: "0.2em",
                textTransform: "uppercase",
              }}
            >
              {t("wc.uriLabel")}
            </span>

            <textarea
              value={uri}
              placeholder="wc:..."
              onChange={(event) => setUri(event.target.value)}
              style={{
                width: "100%",
                minHeight: 96,
                border: "1px solid var(--border, var(--line))",
                borderRadius: "var(--radius-card)",
                background: "var(--bg, var(--bg-surface))",
                color: "var(--text-primary, var(--ink-1))",
                padding: "12px 14px",
                boxSizing: "border-box",
                font: "inherit",
                fontSize: 13,
                lineHeight: "19px",
                resize: "vertical",
              }}
            />
          </label>

          <button
            type="submit"
            className="btn primary lg full"
            disabled={isPairing || isApproving}
          >
            {isPairing ? t("wc.connectingShort") : t("approval.connect")}
          </button>
        </form>

        <div
          style={{
            marginTop: 18,
            padding: 16,
            borderRadius: "var(--radius-card)",
            background: "var(--bg-muted)",
            color: "var(--text-secondary, var(--ink-3))",
            fontSize: 13,
            lineHeight: "19px",
          }}
        >
          {status}
        </div>

        {wcError ? (
          <div
            style={{
              marginTop: 14,
              padding: "14px 16px",
              borderRadius: "var(--radius-card)",
              background: "var(--danger-soft)",
              border: "1px solid var(--danger-soft)",
            }}
          >
            <div
              style={{
                fontSize: 14,
                fontWeight: 600,
                color: "var(--danger)",
                letterSpacing: "-0.01em",
              }}
            >
              {wcError.title}
            </div>

            <div
              style={{
                marginTop: 5,
                fontSize: 13,
                lineHeight: "18px",
                color: "var(--danger)",
              }}
            >
              {wcError.subtitle}
            </div>

            <button
              type="button"
              onClick={() => setWcError(null)}
              style={{
                marginTop: 12,
                height: 34,
                padding: "0 14px",
                border: "1px solid var(--danger-soft)",
                borderRadius: "var(--radius-small)",
                background: "var(--bg-surface)",
                color: "var(--danger)",
                fontSize: 13,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {wcError.action}
            </button>
          </div>
        ) : null}


        <section style={{ marginTop: 32 }}>
          <div
            style={{
              fontSize: 11,
              letterSpacing: "0.14em",
              textTransform: "uppercase",
              color: "var(--text-secondary, var(--ink-3))",
              marginBottom: 10,
            }}
          >
            {t("wc.activeSessions")}
          </div>

          {sessionsLoading ? (
            <div
              style={{
                padding: "14px 16px",
                borderRadius: "var(--radius-card)",
                background: "var(--bg-sunken, var(--bg-muted))",
                fontSize: 13,
                color: "var(--text-secondary, var(--ink-3))",
              }}
            >
              {t("wc.restoringSessions")}
            </div>
          ) : sessions.length === 0 ? (
            <div
              style={{
                padding: "20px 16px",
                borderRadius: "var(--radius-card)",
                background: "var(--bg-sunken, var(--bg-muted))",
                textAlign: "center",
              }}
            >
              <div
                style={{
                  fontSize: 14,
                  fontWeight: 600,
                  color: "var(--text-primary, var(--ink-1))",
                  letterSpacing: "-0.01em",
                }}
              >
                {t("wc.noSessions")}
              </div>

              <div
                style={{
                  marginTop: 6,
                  fontSize: 13,
                  lineHeight: "18px",
                  color: "var(--text-secondary, var(--ink-3))",
                }}
              >
                {t("wc.noSessionsSub")}
              </div>
            </div>
          ) : (
            <div
              style={{
                border: "1px solid var(--border, var(--line))",
                borderRadius: "var(--radius-card)",
                overflow: "hidden",
              }}
            >
              {sessions.map((session, index) => (
                <div
                  key={session.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    padding: "12px 14px",
                    background: "var(--bg, var(--bg-surface))",
                    borderTop: index === 0 ? "none" : "1px solid var(--border, var(--bg-muted))",
                  }}
                >
                  {session.icon ? (
                    <img
                      src={session.icon}
                      alt=""
                      width={36}
                      height={36}
                      style={{ borderRadius: "var(--radius-control)", flexShrink: 0, objectFit: "cover" }}
                    />
                  ) : (
                    <div
                      style={{
                        width: 36,
                        height: 36,
                        borderRadius: "var(--radius-control)",
                        background: "var(--bg-sunken, var(--bg-muted))",
                        flexShrink: 0,
                        display: "grid",
                        placeItems: "center",
                        fontSize: 14,
                        fontWeight: 600,
                        color: "var(--text-secondary, var(--ink-3))",
                      }}
                    >
                      {(session.name ?? session.origin).slice(0, 1).toUpperCase()}
                    </div>
                  )}

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        color: "var(--text-primary, var(--ink-1))",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {session.name ?? session.origin}
                    </div>

                    {session.name ? (
                      <div
                        style={{
                          fontSize: 12,
                          color: "var(--text-secondary, var(--ink-3))",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {session.origin}
                      </div>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    onClick={() => void disconnectSession(session.id)}
                    style={{
                      flexShrink: 0,
                      height: 30,
                      padding: "0 12px",
                      border: "1px solid var(--border, var(--line))",
                      borderRadius: "var(--radius-small)",
                      background: "transparent",
                      color: "var(--text-primary, var(--ink-1))",
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    {t("wc.disconnect")}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {site && proposal ? (
          <section
            style={{
              marginTop: 28,
              border: "1px solid var(--border, var(--line))",
              borderRadius: "var(--radius-card)",
              padding: 18,
            }}
          >
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: "var(--radius-small)",
                background: "var(--text-primary, var(--ink-1))",
                color: "var(--bg-surface)",
                display: "grid",
                placeItems: "center",
              }}
            >
              <LinkIcon />
            </div>

            <div
              style={{
                marginTop: 16,
                fontSize: 18,
                lineHeight: "24px",
                fontWeight: 600,
                letterSpacing: "-0.02em",
              }}
            >
              {t("wc.connectSiteQuestion", { site: site.name ?? site.origin })}
            </div>

            <p
              style={{
                margin: "6px 0 0",
                color: "var(--text-secondary, var(--ink-3))",
                fontSize: 13,
                lineHeight: "19px",
              }}
            >
              {t("wc.proposalPermissionNote")}
            </p>

            <div
              style={{
                marginTop: 16,
                display: "grid",
                gap: 8,
                color: "var(--text-secondary, var(--ink-3))",
                fontSize: 12,
                lineHeight: "17px",
              }}
            >
              <div>{t("wc.originLabel", { origin: site.origin })}</div>
              <div>
                {t("wc.requiredMethods")}{" "}
                {getNamespace(proposal, "eip155").methods?.join(", ") || t("common.none")}
              </div>
            </div>

            <div style={{ display: "grid", gap: 10, marginTop: 18 }}>
              <button
                type="button"
                className="btn primary lg full"
                disabled={isApproving}
                onClick={() => void approveProposal()}
              >
                {isApproving ? t("wc.approving") : t("wc.approveConnection")}
              </button>

              <button
                type="button"
                className="btn secondary lg full"
                disabled={isApproving}
                onClick={() => void rejectProposal()}
              >
                {t("approval.reject")}
              </button>
            </div>
          </section>
        ) : null}
      </section>
    </main>
  );
}
