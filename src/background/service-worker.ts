/// <reference types="chrome" />

// Must be first: installs the Buffer/global polyfills @solana/web3.js needs at
// runtime, before any Solana code (reached via walletService) is evaluated.
import "../polyfills/buffer";
import { walletService } from "../core/wallet/wallet.service";
import { storageRepository } from "../core/storage/storage.repository";
import {
  getChainById,
  TRON_MAINNET_CHAIN_ID,
  BITCOIN_MAINNET_CHAIN_ID,
  BITCOIN_TESTNET_CHAIN_ID,
  SOLANA_MAINNET_CHAIN_ID,
  TON_MAINNET_CHAIN_ID,
} from "../core/networks/chain-registry";
import { previewSolanaTransaction, readSolanaTransaction } from "../chains/solana/solana.preview";
import {
  TON_CONNECT_ERROR,
  TonConnectError,
  previewTonTransaction,
  readTonConnectRequest,
  readTonDappTransaction,
  resolveProofDomain,
  tonAddressReply,
  type TonConnectRequest,
  type TonDappTransaction,
  type TonProofReply,
} from "../chains/ton/ton.connect";
import { TonError } from "../chains/ton/ton.errors";
import { loadTonPurchase, purchaseContract } from "../chains/ton/ton.purchase";
import { TON_MAINNET } from "../chains/ton/ton.config";
import {
  parseTypedData,
  readTransactionPermission,
  readTypedDataPermission,
  signedPrimaryType,
} from "../core/security/token-permission";
import type { WalletAccount } from "../core/accounts/account.types";
import { WALLETCONNECT_AVAILABLE } from "../core/walletconnect/wc-availability";
import {
  migrateConnectedSites,
  findByOrigin,
  isPermissionActive,
  hasMethodPermission,
  hasAccountPermission,
  hasChainPermission,
  getPermittedAddresses,
  withSelectedAccountFirst,
  grantConnectedSitePermission,
  grantInjectedNamespace,
  revokeInjectedNamespace,
  getTonGrant,
  originsThatLostTon,
  hasSolanaPermission,
  isSolanaOrTonOnlyPermission,
  touchConnectedSitePermission,
  appendAuditEvent,
  AUDIT_LOG_KEY,
  type ConnectedSitePermission,
  type ConnectedSiteAccount,
  type ConnectedSiteChain,
  type AuditEvent,
} from "../core/permissions/connected-site-permissions";

// EVM chains the wallet supports; used to scope an injected connect grant.
const SUPPORTED_EVM_CHAIN_IDS = [1, 56, 8453, 11155111];
const DEFAULT_EVM_METHODS = [
  "eth_accounts",
  "eth_requestAccounts",
  "eth_chainId",
  "personal_sign",
  "eth_signTypedData_v4",
  "eth_sendTransaction",
  "wallet_switchEthereumChain",
];
const DEFAULT_TRON_METHODS = ["tron_accounts", "tron_sign", "tron_signMessage", "tron_sendTransaction"];
const DEFAULT_SOLANA_METHODS = ["solana_accounts", "solana_signTransaction"];
const DEFAULT_TON_METHODS = ["ton_accounts", "ton_sendTransaction"];

// ── Connected-site permission storage layer (see core/permissions) ───────────

async function readPermissions(): Promise<ConnectedSitePermission[]> {
  const stored = await chrome.storage.local.get("connectedSites");
  return migrateConnectedSites(stored["connectedSites"], new Date().toISOString());
}

async function writePermissions(perms: ConnectedSitePermission[]): Promise<void> {
  await chrome.storage.local.set({ connectedSites: perms });
}

// Active (not revoked / not expired) injected permission for an origin, or null.
async function getActiveOriginPermission(origin: string): Promise<ConnectedSitePermission | null> {
  const perm = findByOrigin(await readPermissions(), origin);
  return perm && isPermissionActive(perm, Date.now()) ? perm : null;
}

async function auditLog(event: AuditEvent): Promise<void> {
  try {
    const stored = await chrome.storage.local.get(AUDIT_LOG_KEY);
    await chrome.storage.local.set({
      [AUDIT_LOG_KEY]: appendAuditEvent(stored[AUDIT_LOG_KEY], event),
    });
  } catch {
    // Audit logging must never break a request.
  }
}

function shortAddr(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

// Grant an injected-dApp permission scoped to one account + all supported EVM
// chains + the default EVM method set (each signing/send action still requires
// its own explicit approval).
async function grantInjectedEvmPermission(
  origin: string,
  account: { id: string; address: string },
): Promise<void> {
  const perms = await readPermissions();
  const accounts: ConnectedSiteAccount[] = [
    { accountId: account.id, address: account.address, type: "evm" },
  ];
  const chains: ConnectedSiteChain[] = SUPPORTED_EVM_CHAIN_IDS.map((id) => ({
    namespace: "eip155",
    chainId: String(id),
    label: getChainById(id)?.name,
  }));
  await writePermissions(
    grantInjectedNamespace(
      perms,
      "eip155",
      { origin, accounts, chains, methods: DEFAULT_EVM_METHODS },
      new Date().toISOString(),
    ),
  );
}

// Message Settings sends after the user changes "Default open mode" so the
// service worker re-applies the toolbar-icon behavior without a reload.
export const DEFAULT_OPEN_MODE_CHANGED_MESSAGE = "SIMPL_DEFAULT_OPEN_MODE_CHANGED";

// Apply the user's "Default open mode" preference to the toolbar icon: when set
// to "sidePanel", clicking the action opens the slide-out side panel; otherwise
// it opens the classic popup (openPanelOnActionClick: false). Reads the stored,
// normalized setting — defaults to "popup" for fresh/legacy installs.
async function applyPanelBehaviorFromSettings() {
  if (!chrome.sidePanel?.setPanelBehavior) {
    console.debug("chrome.sidePanel API is not available.");
    return;
  }

  let openPanelOnActionClick = false;

  try {
    const walletState = await storageRepository.getWalletState();
    openPanelOnActionClick =
      walletState.settings.defaultOpenMode === "sidePanel";
  } catch (error) {
    console.debug("Could not read defaultOpenMode; using popup:", error);
  }

  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick });
    console.log(
      `Toolbar open mode: ${openPanelOnActionClick ? "side panel" : "popup"}.`,
    );
  } catch (error) {
    console.error("Failed to apply side panel behavior:", error);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  console.log("simpl extension installed.");
  void applyPanelBehaviorFromSettings();
  void pingWalletConnectEngine();
});

chrome.runtime.onStartup.addListener(() => {
  console.log("simpl extension started.");
  void applyPanelBehaviorFromSettings();
  void pingWalletConnectEngine();
});

// Also run once when service worker is evaluated.
void applyPanelBehaviorFromSettings();

// Re-apply the toolbar behavior when Settings changes the default open mode.
chrome.runtime.onMessage.addListener((message: { type?: string }) => {
  if (message?.type === DEFAULT_OPEN_MODE_CHANGED_MESSAGE) {
    void applyPanelBehaviorFromSettings();
  }
  return false;
});

type SimpleRuntimeMessage = {
  type?: string;
};

let walletConnectApprovalWindowId: number | null = null;

// Chrome refuses a window that would be mostly off screen, for example when the
// browser sits across two monitors. The position is a nicety, the request is not:
// fall back to Chrome's own placement.
async function createApprovalWindow(
  options: { url: string; width: number; height: number },
  left: number | undefined,
  top: number | undefined,
) {
  const base = { ...options, type: "popup" as const, focused: true };
  if (typeof left === "number" && typeof top === "number") {
    try {
      return await chrome.windows.create({ ...base, left, top });
    } catch {
      // Fall through.
    }
  }
  return chrome.windows.create(base);
}

async function openWalletConnectApprovalWindow() {
  const url = chrome.runtime.getURL("walletconnect-approval.html?surface=approval");

  const popupWidth = 400;
  const popupHeight = 720;

  let left: number | undefined;
  let top: number | undefined;

  try {
    const currentWindow = await chrome.windows.getLastFocused();

    if (
      typeof currentWindow.left === "number" &&
      typeof currentWindow.top === "number" &&
      typeof currentWindow.width === "number"
    ) {
      left = Math.max(
        0,
        currentWindow.left + currentWindow.width - popupWidth - 24,
      );
      top = Math.max(0, currentWindow.top + 72);
    }
  } catch (error) {
    console.warn("Failed to calculate WalletConnect approval window position:", error);
  }

  const createdWindow = await createApprovalWindow(
    { url, width: popupWidth, height: popupHeight },
    left,
    top,
  );

  // Track the window so closing it without acting cleans up pending WC state.
  walletConnectApprovalWindowId = createdWindow?.id ?? null;

  return createdWindow?.id;
}

// Fire-and-forget message to the offscreen engine (no service-worker handler).
function notifyWalletConnectEngine(type: string): void {
  try {
    chrome.runtime.sendMessage({ type }, () => {
      void chrome.runtime.lastError?.message;
    });
  } catch {
    // Offscreen document may be gone; nothing to clean up.
  }
}

chrome.windows?.onRemoved?.addListener((windowId) => {
  if (walletConnectApprovalWindowId !== windowId) {
    return;
  }

  walletConnectApprovalWindowId = null;

  // The approval window was closed. If the user closed it WITHOUT approving,
  // reject any still-pending proposal/request so no session is created and the
  // dApp is not left hanging. Both are no-ops if approval already cleared them.
  notifyWalletConnectEngine("SIMPLE_WALLETCONNECT_REJECT_PROPOSAL");
  notifyWalletConnectEngine("SIMPLE_WALLETCONNECT_REJECT_REQUEST");
});

chrome.runtime.onMessage.addListener(
  (
    message: SimpleRuntimeMessage,
    _sender,
    sendResponse: (response?: unknown) => void,
  ) => {
  if (message?.type === "SIMPLE_WALLETCONNECT_SET_SELECTED_CHAIN") {
    const messageWithChainId = message as { chainId?: unknown };
    const chainId = Number(messageWithChainId.chainId);

    if (!Number.isInteger(chainId) || chainId <= 0) {
      sendResponse({
        ok: false,
        error: `Invalid chainId: ${String(messageWithChainId.chainId)}`,
      });

      return true;
    }

    void walletService
      .setSelectedChainId(chainId)
      .then((walletState) => {
        sendResponse({
          ok: true,
          result: {
            chainId,
            selectedChainId: walletState.selectedChainId,
          },
        });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      });

    return true;
  }


    if (message?.type !== "SIMPLE_OPEN_WALLETCONNECT_APPROVAL_WINDOW") {
      return false;
    }

    void openWalletConnectApprovalWindow()
      .then((windowId) => {
        sendResponse({
          ok: true,
          windowId,
        });
      })
      .catch((error) => {
        console.error("Failed to open WalletConnect approval window:", error);

        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      });

    return true;
  },
);


const WALLETCONNECT_OFFSCREEN_DOCUMENT_PATH = "walletconnect-offscreen.html";

async function hasOffscreenDocument(): Promise<boolean> {
  const offscreenApi = (chrome as unknown as {
    offscreen?: {
      hasDocument?: () => Promise<boolean>;
    };
  }).offscreen;

  if (typeof offscreenApi?.hasDocument === "function") {
    return offscreenApi.hasDocument();
  }

  const clientsApi = (globalThis as unknown as {
    clients?: {
      matchAll?: () => Promise<Array<{ url?: string }>>;
    };
  }).clients;

  if (typeof clientsApi?.matchAll !== "function") {
    return false;
  }

  const extensionUrl = chrome.runtime.getURL(WALLETCONNECT_OFFSCREEN_DOCUMENT_PATH);
  const matchedClients = await clientsApi.matchAll();

  return matchedClients.some((client) => client.url === extensionUrl);
}

async function ensureWalletConnectOffscreenDocument(): Promise<void> {
  const offscreenApi = (chrome as unknown as {
    offscreen?: {
      createDocument?: (input: {
        url: string;
        reasons: string[];
        justification: string;
      }) => Promise<void>;
    };
  }).offscreen;

  if (typeof offscreenApi?.createDocument !== "function") {
    console.warn("chrome.offscreen API is not available.");
    return;
  }

  if (await hasOffscreenDocument()) {
    return;
  }

  await offscreenApi.createDocument({
    url: WALLETCONNECT_OFFSCREEN_DOCUMENT_PATH,
    reasons: ["LOCAL_STORAGE"],
    justification: "Keep WalletConnect sessions and requests active while the wallet UI is closed.",
  });
}

async function pingWalletConnectEngine(): Promise<void> {
  await ensureWalletConnectOffscreenDocument();

  // The offscreen document self-starts its WalletConnect engine.
  // Do not immediately send a ping here: on cold start the offscreen
  // script may not have registered its message listener yet.
}

if (WALLETCONNECT_AVAILABLE) {
  void pingWalletConnectEngine();
}


chrome.runtime.onMessage.addListener((message: { type?: string }) => {
  if (message?.type !== "SIMPLE_WALLETCONNECT_ENGINE_READY") {
    return false;
  }

  console.log("SIMPLE WalletConnect offscreen engine is ready.");

  return false;
});


function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

chrome.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
  if (message?.type === "SIMPLE_WALLETCONNECT_STORAGE_GET") {
    void chrome.storage.local
      .get(message.keys)
      .then((value) => {
        sendResponse({
          ok: true,
          value,
        });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: getErrorMessage(error),
        });
      });

    return true;
  }

  if (message?.type === "SIMPLE_WALLETCONNECT_STORAGE_SET") {
    void chrome.storage.local
      .set(message.items ?? {})
      .then(() => {
        sendResponse({
          ok: true,
        });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: getErrorMessage(error),
        });
      });

    return true;
  }

  if (message?.type === "SIMPLE_WALLETCONNECT_GET_SELECTED_ACCOUNT") {
    void walletService
      .bootstrap()
      .then((bootstrap) => {
        const selectedAccount = bootstrap.selectedAccount;

        if (!selectedAccount) {
          throw new Error("No selected SIMPLE account.");
        }

        sendResponse({
          ok: true,
          account: {
            address: selectedAccount.address,
            chainId: bootstrap.walletState.selectedChainId,
          },
        });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: getErrorMessage(error),
        });
      });

    return true;
  }

  if (message?.type === "SIMPLE_WALLETCONNECT_GET_SELECTED_TRON_ACCOUNT") {
    void walletService
      .getSelectedTronAccountInfo()
      .then((account) => {
        sendResponse({ ok: true, account });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: getErrorMessage(error) });
      });

    return true;
  }

  if (message?.type === "SIMPLE_WALLETCONNECT_TRON_SIGN_TRANSACTION") {
    // Sign-only: return the signed tx; the dApp decides whether to broadcast.
    void walletService
      .signTronDappTransaction({
        transaction: message.params,
        password: typeof message.password === "string" ? message.password : undefined,
      })
      .then((result) => {
        sendResponse({ ok: true, result });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: getErrorMessage(error) });
      });

    return true;
  }

  if (message?.type === "SIMPLE_WALLETCONNECT_TRON_SIGN_MESSAGE") {
    void walletService
      .signTronDappMessage({
        message: message.params,
        password: typeof message.password === "string" ? message.password : undefined,
      })
      .then((result) => {
        sendResponse({ ok: true, result: result.signature });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: getErrorMessage(error) });
      });

    return true;
  }

  if (message?.type === "SIMPLE_WALLETCONNECT_TRON_SEND_TRANSACTION") {
    // Sign AND broadcast; return the txID to the dApp.
    void walletService
      .sendTronDappTransaction({
        transaction: message.params,
        password: typeof message.password === "string" ? message.password : undefined,
      })
      .then((result) => {
        sendResponse({ ok: true, result: result.txId });
      })
      .catch((error) => {
        sendResponse({ ok: false, error: getErrorMessage(error) });
      });

    return true;
  }

  if (message?.type === "SIMPLE_WALLETCONNECT_SEND_PREPARED_TRANSACTION") {
    void walletService
      .sendSelectedPreparedTransaction({
        password: typeof message.password === "string" ? message.password : undefined,
        transaction: message.transaction,
      })
      .then((result) => {
        sendResponse({
          ok: true,
          result,
        });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: getErrorMessage(error),
        });
      });

    return true;
  }

  if (message?.type === "SIMPLE_WALLETCONNECT_PERSONAL_SIGN") {
    void walletService
      .signSelectedPersonalMessage({
        password: typeof message.password === "string" ? message.password : undefined,
        params: message.params,
      })
      .then((result) => {
        sendResponse({
          ok: true,
          result,
        });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: getErrorMessage(error),
        });
      });

    return true;
  }

  if (message?.type === "SIMPLE_WALLETCONNECT_SIGN_TYPED_DATA_V4") {
    void walletService
      .signSelectedTypedDataV4({
        password: typeof message.password === "string" ? message.password : undefined,
        params: message.params,
      })
      .then((result) => {
        sendResponse({
          ok: true,
          result,
        });
      })
      .catch((error) => {
        sendResponse({
          ok: false,
          error: getErrorMessage(error),
        });
      });

    return true;
  }

  return false;
});


// =============================================================
//  dApp Injected Provider — Connect MVP
//  Handles: eth_accounts, eth_chainId, net_version,
//           eth_requestAccounts (opens approval popup)
// =============================================================

type DappPendingApproval = {
  id: string;
  origin: string;
  kind:
    | "connect"
    | "personal_sign"
    | "typed_data"
    | "switch_chain"
    | "switch_account"
    | "transaction"
    | "tron_connect"
    | "tron_sign"
    | "solana_connect"
    | "solana_sign"
    | "ton_connect"
    | "ton_send";
  // The namespace the request came in, "evm" (default) when absent.
  namespace?: "evm" | "tron" | "solana" | "ton";
  // The wallet account and network the request was made for. The window shows
  // these, and approval refuses to use any other account.
  account?: { id: string; address: string };
  chainId?: number;
  signingParams?: { method: string; params: unknown[] };
  switchChainId?: number;
  // Target account for an explicit-approval simpl_switchAccount request.
  switchAccountId?: string;
  switchAccountAddress?: string;
  transactionParams?: {
    from: string;
    to: string;
    value?: string;
    data?: string;
    gas?: string;
    gasPrice?: string;
  };
  // TRON connect/sign context.
  tronAddress?: string;
  tronAddressHex?: string;
  tronTransaction?: unknown;
  // Solana connect/sign context: the base58 address the request was made for and
  // the unsigned base64 transaction.
  solanaAddress?: string;
  solanaTransactionBase64?: string;
  // TON context: the account the request is for (no address until it was derived
  // once), the connect request with its checked proof domain, or the transaction.
  tonAccountId?: string;
  tonAddress?: string;
  tonConnect?: { request: TonConnectRequest; proofDomain: string | null };
  tonTransaction?: TonDappTransaction;
  // Approved and being signed or sent. Closing the window can no longer reject it:
  // the site must hear what really happened.
  inFlight?: boolean;
  resolve: (result: unknown) => void;
  reject: (error: { code: number; message: string }) => void;
};

// TRON Mainnet chain id in the hex form TRON dApps expect (0x2b6653dc).
const TRON_CHAIN_ID_HEX = `0x${TRON_MAINNET_CHAIN_ID.toString(16)}`;

// Requests waiting for the user, oldest first. One window shows one request; the
// next one opens when that window is gone.
const pendingDappApprovals = new Map<string, DappPendingApproval>();
let dappApprovalWindowId: number | null = null;
// The request that window shows.
let dappApprovalWindowRequestId: string | null = null;
// A window is being created: requests arriving meanwhile wait in the queue.
let openingDappApproval = false;

// A site can't bury the user under windows: past this many it has to wait.
const MAX_PENDING_DAPP_APPROVALS_PER_ORIGIN = 5;

class DappRequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

// The wallet's account is no longer the one the request was made for.
class DappAccountChangedError extends DappRequestError {
  constructor() {
    super(4100, "The active account changed after this request was made. Ask the site to try again.");
  }
}

function dappErrorCode(pending: DappPendingApproval, error: unknown): number {
  if (error instanceof DappRequestError) return error.code;
  return pending.namespace === "ton" ? TON_CONNECT_ERROR.unknown : -32603;
}

function newDappApprovalId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

// The shown request, or null when no window is open or its request was answered.
function getShownDappApproval(): DappPendingApproval | null {
  if (dappApprovalWindowId === null || dappApprovalWindowRequestId === null) return null;
  return pendingDappApprovals.get(dappApprovalWindowRequestId) ?? null;
}

// Close the window an answered request was shown in, then show the next request.
async function closeDappApprovalWindow(windowId: number | null): Promise<void> {
  if (windowId !== null) {
    if (dappApprovalWindowId === windowId) dappApprovalWindowId = null;
    try {
      await chrome.windows.remove(windowId);
    } catch {
      // Already closed.
    }
  }
  await showNextDappApproval();
}

// Closing the window says no to the site it was showing: to that request and to
// everything else the site has in the queue. Other sites keep their place.
function rejectPendingDappApprovals(origin: string): void {
  for (const [id, pending] of pendingDappApprovals) {
    if (pending.inFlight || pending.origin !== origin) continue;
    pendingDappApprovals.delete(id);
    pending.reject({ code: 4001, message: "User rejected the request." });
  }
}

chrome.windows?.onRemoved?.addListener((windowId: number) => {
  if (dappApprovalWindowId !== windowId) return;
  const shown = getShownDappApproval();
  dappApprovalWindowId = null;
  if (shown && !shown.inFlight) rejectPendingDappApprovals(shown.origin);
  void showNextDappApproval();
});

// While a request waited in the queue its answer may have become obvious: the
// network it asks for is already active, or its account is no longer selected.
async function settleStaleDappApproval(pending: DappPendingApproval): Promise<boolean> {
  const { walletState, selectedAccount } = await walletService.bootstrap();
  if (pending.kind === "switch_chain" && pending.switchChainId === walletState.selectedChainId) {
    pendingDappApprovals.delete(pending.id);
    pending.resolve(null);
    return true;
  }
  if (pending.account && pending.account.id !== selectedAccount?.id) {
    const error = new DappAccountChangedError();
    pendingDappApprovals.delete(pending.id);
    pending.reject({ code: error.code, message: error.message });
    return true;
  }
  return false;
}

async function showNextDappApproval(): Promise<void> {
  if (openingDappApproval || getShownDappApproval()) return;
  openingDappApproval = true;
  try {
    for (;;) {
      const next = [...pendingDappApprovals.values()].find((pending) => !pending.inFlight);
      if (!next) return;
      try {
        if (await settleStaleDappApproval(next)) continue;
        const windowId = await createDappApprovalWindow(next.id);
        dappApprovalWindowId = windowId;
        dappApprovalWindowRequestId = next.id;
        return;
      } catch (error) {
        // Nobody can answer a request without a window, so don't leave it pending.
        pendingDappApprovals.delete(next.id);
        next.reject({ code: dappErrorCode(next, error), message: getErrorMessage(error) });
      }
    }
  } finally {
    openingDappApproval = false;
  }
}

async function createDappApprovalWindow(approvalId: string): Promise<number | null> {
  const url = chrome.runtime.getURL(`dapp-approval.html?id=${approvalId}`);
  const popupWidth = 400;
  const popupHeight = 680;

  let left: number | undefined;
  let top: number | undefined;

  try {
    const win = await chrome.windows.getLastFocused();
    if (
      typeof win.left === "number" &&
      typeof win.top === "number" &&
      typeof win.width === "number"
    ) {
      left = Math.max(0, win.left + win.width - popupWidth - 24);
      top = Math.max(0, win.top + 72);
    }
  } catch {
    // ignore — positioning is best-effort
  }

  const created = await createApprovalWindow(
    { url, width: popupWidth, height: popupHeight },
    left,
    top,
  );
  return created?.id ?? null;
}

// Put a request in front of the user, or in the queue behind the one on screen.
async function openDappApprovalWindow(request: DappPendingApproval): Promise<void> {
  const waiting = [...pendingDappApprovals.values()].filter(
    (pending) => pending.origin === request.origin,
  );
  if (waiting.length >= MAX_PENDING_DAPP_APPROVALS_PER_ORIGIN) {
    throw new DappRequestError(
      -32002,
      "Too many requests are waiting. Open SIMPL to answer them first.",
    );
  }
  pendingDappApprovals.set(request.id, request);

  if (getShownDappApproval() && dappApprovalWindowId !== null) {
    try {
      await chrome.windows.update(dappApprovalWindowId, { focused: true });
      return;
    } catch {
      // The window is gone without telling us.
      dappApprovalWindowId = null;
    }
  }
  await showNextDappApproval();
}

// True when the origin has an active (not revoked / not expired) permission.
// Presence-only guard — method/account/chain scoping is enforced per method.
async function getDappConnectionForOrigin(origin: string): Promise<boolean> {
  const perm = await getActiveOriginPermission(origin);
  return perm !== null && !isSolanaOrTonOnlyPermission(perm);
}

// Grant/refresh a connected-site permission on connect approval. EVM grants the
// approving account + supported EVM chains; TRON grants the TRON account + the
// TRON chain. Each signing/send action still requires its own approval.
async function saveDappConnection(
  origin: string,
  type: "evm" | "tron" | "solana" = "evm",
  account?: { id: string; address: string },
): Promise<void> {
  const perms = await readPermissions();
  const now = new Date().toISOString();

  if (type === "solana") {
    if (!account) return;
    await writePermissions(
      grantInjectedNamespace(
        perms,
        "solana",
        {
          origin,
          accounts: [{ accountId: account.id, address: account.address, type: "solana" }],
          chains: [
            { namespace: "solana", chainId: String(SOLANA_MAINNET_CHAIN_ID), label: "Solana" },
          ],
          methods: DEFAULT_SOLANA_METHODS,
        },
        now,
      ),
    );
    return;
  }

  if (type === "tron") {
    const accounts: ConnectedSiteAccount[] = account
      ? [{ accountId: account.id, address: account.address, type: "tron" }]
      : [];
    const chains: ConnectedSiteChain[] = [
      { namespace: "tron", chainId: String(TRON_MAINNET_CHAIN_ID), label: "TRON Mainnet" },
    ];
    await writePermissions(
      grantInjectedNamespace(
        perms,
        "tron",
        { origin, accounts, chains, methods: DEFAULT_TRON_METHODS },
        now,
      ),
    );
    return;
  }

  // EVM: use the given account, else the currently selected one.
  const resolved =
    account ??
    (await (async () => {
      const b = await walletService.bootstrap();
      return b.selectedAccount
        ? { id: b.selectedAccount.id, address: b.selectedAccount.address }
        : undefined;
    })());
  if (resolved) {
    await grantInjectedEvmPermission(origin, resolved);
  }
}

function extractPersonalSignDisplay(params: unknown[]): string {
  const stringParams = params.filter((p): p is string => typeof p === "string" && p.length > 0);
  const addressParam = stringParams.find((p) => /^0x[a-fA-F0-9]{40}$/.test(p));
  const rawMsg = stringParams.find((p) => p !== addressParam) ?? stringParams[0] ?? "";
  if (!rawMsg) return "";
  if (/^0x[0-9a-fA-F]*$/.test(rawMsg)) {
    try {
      const hex = rawMsg.slice(2);
      const bytes = new Uint8Array((hex.match(/.{1,2}/g) ?? []).map((b) => parseInt(b, 16)));
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return rawMsg;
    }
  }
  return rawMsg;
}

type TypedDataDisplay = {
  domainName?: string;
  verifyingContract?: string;
  primaryType?: string;
  messageJson?: string;
};

function extractTypedDataDisplay(params: unknown[]): TypedDataDisplay {
  try {
    const record = parseTypedData(params[1]);
    if (!record) return {};
    const domain = record["domain"] as Record<string, unknown> | undefined;
    return {
      domainName: typeof domain?.["name"] === "string" ? (domain["name"] as string) : undefined,
      verifyingContract: typeof domain?.["verifyingContract"] === "string" ? (domain["verifyingContract"] as string) : undefined,
      primaryType: signedPrimaryType(record) ?? undefined,
      messageJson: record["message"] ? JSON.stringify(record["message"], null, 2) : undefined,
    };
  } catch {
    return {};
  }
}

function chainName(chainId: number): string {
  return getChainById(chainId)?.name ?? `Chain ${chainId}`;
}

// Summarize a TRON transaction for the approval popup: the contract type
// (e.g. TransferContract / TriggerSmartContract) and a truncated JSON preview.
function extractTronTxDisplay(tx: unknown): {
  contractType?: string;
  json?: string;
} {
  try {
    const t = tx as { raw_data?: { contract?: Array<{ type?: string }> } };
    const contractType = t?.raw_data?.contract?.[0]?.type;
    const json = JSON.stringify(tx, null, 2);
    return {
      contractType: typeof contractType === "string" ? contractType : undefined,
      json: json.length > 4000 ? `${json.slice(0, 4000)}…` : json,
    };
  } catch {
    return {};
  }
}

// Public, sanitized account metadata handed to a connected first-party surface
// (the SIMPL dashboard). ONLY public data: id, display name, type, active flag,
// avatar seed, and public chain addresses. NEVER key material, mnemonic,
// derivation paths, encrypted vault, or raw storage records.
type SimplDashboardAccount = {
  id: string;
  name: string;
  type: "primary" | "imported" | "watch-only";
  isActive: boolean;
  avatarSeed: string;
  addresses: {
    evm?: string;
    tron?: string;
    btc?: string;
    btcChange?: string;
    btcTestnet?: string;
    solana?: string;
    ton?: string;
  };
};

// The dashboard shows Bitcoin history, and there the wallet's own change must not
// look like money sent. Other sites have no use for that address, so they never
// get it.
const DASHBOARD_ORIGIN = "https://app.getsimpl.io";

function withBitcoinChange(
  meta: SimplDashboardAccount,
  account: WalletAccount,
): SimplDashboardAccount {
  const change =
    "bitcoinAddresses" in account
      ? account.bitcoinAddresses?.[BITCOIN_MAINNET_CHAIN_ID]?.change
      : undefined;
  return change && change !== meta.addresses.btc
    ? { ...meta, addresses: { ...meta.addresses, btcChange: change } }
    : meta;
}

function toSafeAccountMeta(
  account: WalletAccount,
  selectedAccountId: string | null,
): SimplDashboardAccount {
  const typeMap: Record<WalletAccount["type"], SimplDashboardAccount["type"]> = {
    mnemonic: "primary",
    importedMnemonic: "imported",
    privateKey: "imported",
    watch: "watch-only",
  };

  // Only addresses already derived + persisted on the record are exposed — this
  // never triggers derivation and never touches key material.
  const addresses: SimplDashboardAccount["addresses"] = { evm: account.address };
  if ("tronAddress" in account && account.tronAddress) addresses.tron = account.tronAddress;
  if ("solanaAddress" in account && account.solanaAddress) addresses.solana = account.solanaAddress;
  if ("tonAddress" in account && account.tonAddress) addresses.ton = account.tonAddress;
  if ("bitcoinAddresses" in account && account.bitcoinAddresses) {
    const mainnet = account.bitcoinAddresses[BITCOIN_MAINNET_CHAIN_ID];
    const testnet = account.bitcoinAddresses[BITCOIN_TESTNET_CHAIN_ID];
    if (mainnet?.receive) addresses.btc = mainnet.receive;
    if (testnet?.receive) addresses.btcTestnet = testnet.receive;
  }

  return {
    id: account.id,
    name: account.label,
    type: typeMap[account.type],
    isActive: account.id === selectedAccountId,
    avatarSeed: account.address,
    addresses,
  };
}

// The accounts one site was granted, each with only the addresses it was granted.
function toGrantedAccountMeta(
  accounts: WalletAccount[],
  selectedAccountId: string | null,
  perm: ConnectedSitePermission,
): SimplDashboardAccount[] {
  return accounts
    .filter((account) => hasAccountPermission(perm, account.address))
    .map((account) => {
      const meta = toSafeAccountMeta(account, selectedAccountId);
      const { evm, tron, solana, ton } = meta.addresses;
      const granted = (address: string | undefined) =>
        address !== undefined && perm.accounts.some((item) => item.address === address);
      return {
        ...meta,
        addresses: {
          evm,
          ...(granted(tron) ? { tron } : {}),
          ...(granted(solana) ? { solana } : {}),
          ...(granted(ton) ? { ton } : {}),
        },
      };
    });
}

// Routes the wallet UI may be deep-linked to from a first-party surface. Opening
// the wallet exposes no data, so this needs no connection — but the route is
// allow-listed so an arbitrary value can't drive navigation.
const WALLET_OPEN_ROUTES = new Set(["accounts", "settings", "home"]);

async function openWalletToRoute(route: string): Promise<void> {
  const safeRoute = WALLET_OPEN_ROUTES.has(route) ? route : "accounts";
  const url = chrome.runtime.getURL(`popup.html?route=${encodeURIComponent(safeRoute)}`);
  await chrome.windows.create({
    url,
    type: "popup",
    width: 400,
    height: 640,
    focused: true,
  });
}

async function broadcastProviderEvent(
  event: string,
  // The same data for every connected site, or what this one site may see
  // (undefined: nothing to tell it).
  data: unknown | ((perm: ConnectedSitePermission, origin: string) => unknown),
  namespace: "evm" | "tron" = "evm",
): Promise<void> {
  // Deliver provider events ONLY to tabs whose origin is an actively CONNECTED
  // site. Sending to every tab leaked the wallet's full multi-account address
  // set (e.g. simpl_accountsChanged / accountsChanged) to any background page
  // that merely embeds the inpage provider. Per EIP-1193 an unconnected dApp has
  // no accounts, so no account/chain event is due to it. Connected dApps are
  // unaffected — they keep receiving events. (Permissions read once, not per tab.)
  const [tabs, perms] = await Promise.all([chrome.tabs.query({}), readPermissions()]);
  const now = Date.now();
  for (const tab of tabs) {
    if (tab.id === undefined || !tab.url) continue;
    let origin: string;
    try {
      origin = new URL(tab.url).origin;
    } catch {
      continue;
    }
    const perm = findByOrigin(perms, origin);
    if (!perm || !isPermissionActive(perm, now) || isSolanaOrTonOnlyPermission(perm)) continue;
    const payload = typeof data === "function" ? data(perm, origin) : data;
    if (payload === undefined) continue;
    chrome.tabs
      .sendMessage(tab.id, { type: "SIMPL_PROVIDER_EVENT", event, data: payload, namespace })
      .catch(() => {});
  }
}

async function handleDappRequest(
  message: { method: string; params: unknown[]; origin: string },
  sendResponse: (response: unknown) => void,
): Promise<void> {
  const { method, origin } = message;

  try {
    const bootstrap = await walletService.bootstrap();
    const address = bootstrap.selectedAccount?.address ?? null;
    const chainId = bootstrap.walletState.selectedChainId;
    const isWatchOnly = bootstrap.selectedAccount?.type === "watch";
    // What the user is looking at now: every request is tied to it.
    const pinned = {
      ...(bootstrap.selectedAccount
        ? { account: { id: bootstrap.selectedAccount.id, address: bootstrap.selectedAccount.address } }
        : {}),
      chainId,
    };

    // Watch-only accounts cannot sign or send. Reject up-front with a clear
    // error instead of opening a signing approval that can never succeed.
    if (
      isWatchOnly &&
      (method === "personal_sign" ||
        method === "eth_signTypedData_v4" ||
        method === "eth_sendTransaction")
    ) {
      sendResponse({
        ok: false,
        error: {
          code: 4100,
          message:
            "Watch-only accounts can view balances and activity, but cannot sign transactions.",
        },
      });
      return;
    }

    switch (method) {
      case "eth_accounts": {
        // Return ONLY the accounts this origin was granted (and that still exist
        // in the wallet) — never the whole wallet, never an unpermitted account.
        const perm = await getActiveOriginPermission(origin);
        const walletAddrs = new Set(
          bootstrap.walletState.accounts.map((a) => a.address.toLowerCase()),
        );
        const permitted = perm
          ? getPermittedAddresses(perm, "evm").filter((a) => walletAddrs.has(a.toLowerCase()))
          : [];
        sendResponse({ ok: true, result: withSelectedAccountFirst(permitted, address) });
        return;
      }

      case "eth_chainId": {
        sendResponse({ ok: true, result: `0x${chainId.toString(16)}` });
        return;
      }

      case "net_version": {
        sendResponse({ ok: true, result: String(chainId) });
        return;
      }

      case "eth_requestAccounts": {
        // Active permission with at least one still-valid account → return it,
        // no popup.
        const perm = await getActiveOriginPermission(origin);
        const walletAddrs = new Set(
          bootstrap.walletState.accounts.map((a) => a.address.toLowerCase()),
        );
        const permitted = perm
          ? getPermittedAddresses(perm, "evm").filter((a) => walletAddrs.has(a.toLowerCase()))
          : [];
        if (permitted.length > 0) {
          await writePermissions(
            touchConnectedSitePermission(await readPermissions(), { origin }, new Date().toISOString()),
          );
          sendResponse({ ok: true, result: withSelectedAccountFirst(permitted, address) });
          return;
        }

        // Wallet locked — cannot show account in approval UI.
        if (!address) {
          sendResponse({
            ok: false,
            error: {
              code: 4900,
              message: "Wallet is locked. Please unlock SIMPL Wallet first.",
            },
          });
          return;
        }

        // Asked twice (pages often do): the first window already covers it.
        for (const existing of pendingDappApprovals.values()) {
          if (existing.origin === origin && existing.kind === "connect") {
            sendResponse({
              ok: false,
              error: {
                code: -32002,
                message: "A connection request is already pending. Open SIMPL to continue.",
              },
            });
            return;
          }
        }

        // New origin — open approval popup.
        const approvalId = newDappApprovalId();

        await openDappApprovalWindow({
          id: approvalId,
          origin,
          kind: "connect",
          ...pinned,
          resolve: (result) => sendResponse({ ok: true, result }),
          reject: (error) => sendResponse({ ok: false, error }),
        });
        return;
      }

      case "personal_sign": {
        const perm = await getActiveOriginPermission(origin);
        if (!perm) {
          sendResponse({ ok: false, error: { code: 4100, message: "Unauthorized. Connect the site first." } });
          return;
        }
        if (!hasMethodPermission(perm, "personal_sign")) {
          void auditLog({ type: "method_rejected", at: new Date().toISOString(), origin, method });
          sendResponse({ ok: false, error: { code: 4100, message: "This site is not permitted to request signatures. Reconnect to grant it." } });
          return;
        }
        if (!address) {
          sendResponse({ ok: false, error: { code: 4900, message: "Wallet is locked." } });
          return;
        }
        // The signer address (personal_sign params: [message, address]) must be
        // one the site was granted.
        const signer = (message.params.find(
          (p): p is string => typeof p === "string" && /^0x[a-fA-F0-9]{40}$/.test(p),
        ) ?? address);
        if (!hasAccountPermission(perm, signer)) {
          sendResponse({ ok: false, error: { code: 4100, message: "This account is not permitted for this site." } });
          return;
        }
        const signApprovalId = newDappApprovalId();
        await openDappApprovalWindow({
          id: signApprovalId,
          origin,
          kind: "personal_sign",
          ...pinned,
          signingParams: { method, params: message.params },
          resolve: (result) => sendResponse({ ok: true, result }),
          reject: (error) => sendResponse({ ok: false, error }),
        });
        return;
      }

      case "eth_signTypedData_v4": {
        const perm = await getActiveOriginPermission(origin);
        if (!perm) {
          sendResponse({ ok: false, error: { code: 4100, message: "Unauthorized. Connect the site first." } });
          return;
        }
        if (!hasMethodPermission(perm, "eth_signTypedData_v4")) {
          void auditLog({ type: "method_rejected", at: new Date().toISOString(), origin, method });
          sendResponse({ ok: false, error: { code: 4100, message: "This site is not permitted to request signatures. Reconnect to grant it." } });
          return;
        }
        if (!address) {
          sendResponse({ ok: false, error: { code: 4900, message: "Wallet is locked." } });
          return;
        }
        // The signer address (typedData params: [address, data]) must be granted.
        const signer = (message.params.find(
          (p): p is string => typeof p === "string" && /^0x[a-fA-F0-9]{40}$/.test(p),
        ) ?? address);
        if (!hasAccountPermission(perm, signer)) {
          sendResponse({ ok: false, error: { code: 4100, message: "This account is not permitted for this site." } });
          return;
        }
        // The label must name the type that is really signed.
        const typedData = parseTypedData(message.params[1]);
        const signedType = typedData ? signedPrimaryType(typedData) : null;
        const label = typedData?.primaryType;
        if (signedType !== null && label !== undefined && label !== signedType) {
          sendResponse({ ok: false, error: { code: -32602, message: "Typed data primaryType does not match its types." } });
          return;
        }
        const tdApprovalId = newDappApprovalId();
        await openDappApprovalWindow({
          id: tdApprovalId,
          origin,
          kind: "typed_data",
          ...pinned,
          signingParams: { method, params: message.params },
          resolve: (result) => sendResponse({ ok: true, result }),
          reject: (error) => sendResponse({ ok: false, error }),
        });
        return;
      }

      case "wallet_switchEthereumChain": {
        const connected = await getDappConnectionForOrigin(origin);
        if (!connected) {
          sendResponse({ ok: false, error: { code: 4100, message: "Unauthorized. Connect the site first." } });
          return;
        }

        // Parse chainId from params[0].chainId (hex string or number).
        const rawParam = (message.params[0] as Record<string, unknown> | undefined)?.chainId;
        if (rawParam === undefined || rawParam === null) {
          sendResponse({ ok: false, error: { code: -32602, message: "Missing chainId parameter." } });
          return;
        }
        const requestedChainId =
          typeof rawParam === "number"
            ? rawParam
            : Number.parseInt(String(rawParam), 16);
        if (!Number.isFinite(requestedChainId) || requestedChainId <= 0) {
          sendResponse({ ok: false, error: { code: -32602, message: "Invalid chainId." } });
          return;
        }

        // Check supported.
        const requestedChain = getChainById(requestedChainId);
        if (!requestedChain) {
          sendResponse({ ok: false, error: { code: 4902, message: "Unrecognized chain." } });
          return;
        }

        // Already active — return null immediately per EIP-3326.
        if (requestedChainId === chainId) {
          sendResponse({ ok: true, result: null });
          return;
        }

        // The active network is shared by the whole wallet, so a site never changes
        // it without a window, even when it already has access to that network.
        const switchApprovalId = newDappApprovalId();
        await openDappApprovalWindow({
          id: switchApprovalId,
          origin,
          kind: "switch_chain",
          switchChainId: requestedChainId,
          resolve: (result) => sendResponse({ ok: true, result }),
          reject: (error) => sendResponse({ ok: false, error }),
        });
        return;
      }

      // First-party network switch for SIMPL surfaces (e.g. the dashboard).
      // Namespace-agnostic: works for EVM and non-EVM chains alike, and routes
      // through the SAME approval popup as wallet_switchEthereumChain — so the
      // dashboard never opens a standalone wallet window. A locked wallet is
      // unlocked inside that approval popup before the switch is applied.
      case "simpl_switchChain": {
        const rawChainId = (message.params[0] as Record<string, unknown> | undefined)?.chainId;
        // Accept a numeric chainId (or hex/decimal string) in params[0].chainId.
        const requestedChainId =
          typeof rawChainId === "number"
            ? rawChainId
            : typeof rawChainId === "string"
              ? Number.parseInt(rawChainId, rawChainId.startsWith("0x") ? 16 : 10)
              : Number.NaN;

        const connected = await getDappConnectionForOrigin(origin);
        const matchedChain = Number.isFinite(requestedChainId) ? getChainById(requestedChainId) : null;

        if (import.meta.env.DEV) {
          console.debug("[simpl:bg] simpl_switchChain", {
            origin,
            rawChainId,
            rawChainIdType: typeof rawChainId,
            requestedChainId,
            matchedChain: matchedChain
              ? { chainId: matchedChain.chainId, family: matchedChain.family, name: matchedChain.name }
              : null,
            selectedChainId: chainId,
            connected,
          });
        }

        // Connection guard — namespace-agnostic (same connectedSites check as
        // every other dApp method; not EVM-specific).
        if (!connected) {
          sendResponse({ ok: false, error: { code: 4100, message: "Unauthorized. Connect the site first." } });
          return;
        }

        if (!Number.isFinite(requestedChainId)) {
          sendResponse({ ok: false, error: { code: -32602, message: "Invalid chainId." } });
          return;
        }

        if (!matchedChain) {
          sendResponse({
            ok: false,
            error: {
              code: 4902,
              message: "Unrecognized chain.",
              data: { chainId: requestedChainId },
            },
          });
          return;
        }

        // Already active — succeed immediately, no approval popup.
        if (requestedChainId === chainId) {
          sendResponse({ ok: true, result: null });
          return;
        }

        const simplSwitchApprovalId = newDappApprovalId();
        await openDappApprovalWindow({
          id: simplSwitchApprovalId,
          origin,
          kind: "switch_chain",
          switchChainId: requestedChainId,
          resolve: (result) => sendResponse({ ok: true, result }),
          reject: (error) => sendResponse({ ok: false, error }),
        });
        if (import.meta.env.DEV) {
          console.debug("[simpl:bg] simpl_switchChain → approval popup", {
            approvalId: simplSwitchApprovalId,
            switchChainId: requestedChainId,
          });
        }
        return;
      }

      case "eth_sendTransaction": {
        const perm = await getActiveOriginPermission(origin);
        if (!perm) {
          sendResponse({ ok: false, error: { code: 4100, message: "Unauthorized: connect wallet first." } });
          return;
        }
        if (!hasMethodPermission(perm, "eth_sendTransaction")) {
          void auditLog({ type: "method_rejected", at: new Date().toISOString(), origin, method });
          sendResponse({ ok: false, error: { code: 4100, message: "This site is not permitted to send transactions. Reconnect to grant it." } });
          return;
        }
        if (!address) {
          sendResponse({ ok: false, error: { code: 4900, message: "Wallet is locked." } });
          return;
        }
        // The current network must be one this site was granted.
        if (!hasChainPermission(perm, { namespace: "eip155", chainId: String(chainId) })) {
          sendResponse({ ok: false, error: { code: 4100, message: "This network is not permitted for this site." } });
          return;
        }

        const txParam = message.params[0] as Record<string, unknown> | undefined;
        if (!txParam || typeof txParam !== "object") {
          sendResponse({ ok: false, error: { code: -32602, message: "Invalid transaction parameters." } });
          return;
        }

        const txTo = typeof txParam["to"] === "string" ? txParam["to"] : null;
        if (!txTo) {
          sendResponse({ ok: false, error: { code: -32602, message: "Invalid transaction parameters." } });
          return;
        }

        // A site that names the network means that one, not whichever is active.
        const txChainId = txParam["chainId"];
        if (txChainId !== undefined && txChainId !== null && Number(txChainId) !== chainId) {
          sendResponse({ ok: false, error: { code: -32602, message: "Transaction chainId does not match the active network." } });
          return;
        }

        const txFrom = typeof txParam["from"] === "string" ? txParam["from"] : null;
        if (txFrom && txFrom.toLowerCase() !== address.toLowerCase()) {
          sendResponse({ ok: false, error: { code: 4100, message: "Transaction from address does not match active account." } });
          return;
        }
        // The signer account must be one the site was granted.
        if (!hasAccountPermission(perm, txFrom ?? address)) {
          sendResponse({ ok: false, error: { code: 4100, message: "This account is not permitted for this site." } });
          return;
        }

        const txApprovalId = newDappApprovalId();
        await openDappApprovalWindow({
          id: txApprovalId,
          origin,
          kind: "transaction",
          ...pinned,
          transactionParams: {
            from: txFrom ?? address,
            to: txTo,
            value: typeof txParam["value"] === "string" ? txParam["value"] : undefined,
            data: typeof txParam["data"] === "string" ? txParam["data"] : undefined,
            gas: typeof txParam["gas"] === "string" ? txParam["gas"] : undefined,
            gasPrice: typeof txParam["gasPrice"] === "string" ? txParam["gasPrice"] : undefined,
          },
          resolve: (result) => sendResponse({ ok: true, result }),
          reject: (error) => sendResponse({ ok: false, error }),
        });
        return;
      }

      // ── SIMPL first-party account methods ──────────────────────────────
      // Richer account metadata + active-account switching + deep-linking the
      // wallet UI. Used by the SIMPL dashboard. Gated on the same connect
      // approval model as eth_* methods; never expose key material.

      case "simpl_getAccounts": {
        const connected = await getDappConnectionForOrigin(origin);
        // Only the SIMPL dashboard gets the full list. Any other connected site
        // sees the accounts and addresses it was granted, nothing more.
        if (!connected) {
          sendResponse({ ok: true, result: [] });
          return;
        }
        const perm = await getActiveOriginPermission(origin);
        const { accounts, selectedAccountId } = bootstrap.walletState;
        const result =
          origin === DASHBOARD_ORIGIN
            ? accounts.map((a) => withBitcoinChange(toSafeAccountMeta(a, selectedAccountId), a))
            : perm
              ? toGrantedAccountMeta(accounts, selectedAccountId, perm)
              : [];
        sendResponse({ ok: true, result });
        return;
      }

      // Switch the active signer account. `simpl_switchAccount` is the preferred
      // name (accepts accountId); `simpl_setActiveAccount` is kept as an alias.
      //
      // SECURITY: the active account decides which key signs the next
      // transaction/message, so a connected dApp must NOT be able to reassign it
      // silently. This routes through the same explicit user-approval popup as
      // wallet_switchEthereumChain — the account only changes after the user
      // confirms. (Was previously applied immediately for any connected origin.)
      case "simpl_switchAccount":
      case "simpl_setActiveAccount": {
        const connected = await getDappConnectionForOrigin(origin);
        if (!connected) {
          sendResponse({ ok: false, error: { code: 4100, message: "Unauthorized. Connect the site first." } });
          return;
        }
        const param = message.params[0] as Record<string, unknown> | undefined;
        const targetId =
          typeof param?.["accountId"] === "string"
            ? (param["accountId"] as string)
            : typeof param?.["id"] === "string"
              ? (param["id"] as string)
              : null;
        const targetAddress = typeof param?.["address"] === "string" ? (param["address"] as string) : null;
        const match = bootstrap.walletState.accounts.find(
          (a) =>
            (targetId !== null && a.id === targetId) ||
            (targetAddress !== null && a.address.toLowerCase() === targetAddress.toLowerCase()),
        );
        if (!match) {
          sendResponse({ ok: false, error: { code: -32602, message: "Unknown account." } });
          return;
        }
        // Already active — no-op success, no approval popup.
        if (match.id === bootstrap.walletState.selectedAccountId) {
          sendResponse({ ok: true, result: [match.address] });
          return;
        }

        const switchAccountApprovalId = newDappApprovalId();
        await openDappApprovalWindow({
          id: switchAccountApprovalId,
          origin,
          kind: "switch_account",
          switchAccountId: match.id,
          switchAccountAddress: match.address,
          resolve: (result) => sendResponse({ ok: true, result }),
          reject: (error) => sendResponse({ ok: false, error }),
        });
        return;
      }

      case "simpl_openWallet": {
        const param = message.params[0] as Record<string, unknown> | undefined;
        const route = typeof param?.["route"] === "string" ? (param["route"] as string) : "accounts";
        await openWalletToRoute(route);
        sendResponse({ ok: true, result: true });
        return;
      }

      default: {
        sendResponse({
          ok: false,
          error: { code: 4200, message: `Method not supported: ${method}` },
        });
        return;
      }
    }
  } catch (err) {
    sendResponse({
      ok: false,
      error: {
        code: err instanceof DappRequestError ? err.code : -32603,
        message: getErrorMessage(err),
      },
    });
  }
}

// =============================================================
//  TRON Injected Provider (TronLink-compatible) — Connect MVP
//  Requests arrive with namespace "tron" so they never collide
//  with the EVM provider. Accounts are always TRON base58 (T...),
//  never EVM 0x addresses. chainId is the TRON mainnet id.
// =============================================================
async function handleTronDappRequest(
  message: { method: string; params: unknown[]; origin: string },
  sendResponse: (response: unknown) => void,
): Promise<void> {
  const { method, origin } = message;

  // Resolve the selected account's TRON address (base58 + hex). Returns null
  // when the wallet is locked or has no TRON-capable account.
  const getInfo = () =>
    walletService.getSelectedTronAccountInfo().catch(() => null);

  try {
    switch (method) {
      // Silent: current accounts if already connected, else [].
      case "tron_accounts":
      case "eth_accounts": {
        const connected = await getDappConnectionForOrigin(origin);
        if (!connected) {
          sendResponse({ ok: true, result: [] });
          return;
        }
        const info = await getInfo();
        sendResponse({ ok: true, result: info ? [info.base58] : [] });
        return;
      }

      // Silent hydrate for window.tronWeb.defaultAddress — only when connected.
      case "tron_getAccount": {
        const connected = await getDappConnectionForOrigin(origin);
        if (!connected) {
          sendResponse({ ok: true, result: null });
          return;
        }
        const info = await getInfo();
        sendResponse({
          ok: true,
          result: info
            ? { base58: info.base58, hex: info.hex, chainId: TRON_CHAIN_ID_HEX }
            : null,
        });
        return;
      }

      case "tron_chainId":
      case "eth_chainId": {
        sendResponse({ ok: true, result: TRON_CHAIN_ID_HEX });
        return;
      }

      case "net_version": {
        sendResponse({ ok: true, result: String(TRON_MAINNET_CHAIN_ID) });
        return;
      }

      case "tron_requestAccounts":
      case "eth_requestAccounts": {
        const info = await getInfo();

        // Wallet locked / no TRON account — cannot show or return an address.
        if (!info) {
          sendResponse({
            ok: false,
            error: {
              code: 4900,
              message: "Wallet is locked. Please unlock SIMPL Wallet first.",
            },
          });
          return;
        }

        // Already connected — return the TRON address immediately.
        if (await getDappConnectionForOrigin(origin)) {
          sendResponse({ ok: true, result: [info.base58] });
          return;
        }

        // A connect approval for this origin is already open — EIP-1193 -32002.
        for (const existing of pendingDappApprovals.values()) {
          if (existing.origin === origin && existing.kind === "tron_connect") {
            sendResponse({
              ok: false,
              error: {
                code: -32002,
                message: "A connection request is already pending. Open SIMPL to continue.",
              },
            });
            return;
          }
        }

        const approvalId = newDappApprovalId();
        await openDappApprovalWindow({
          id: approvalId,
          origin,
          kind: "tron_connect",
          namespace: "tron",
          tronAddress: info.base58,
          tronAddressHex: info.hex,
          resolve: (result) => sendResponse({ ok: true, result }),
          reject: (error) => sendResponse({ ok: false, error }),
        });
        return;
      }

      // Return the connected account as a permission object if connected.
      case "wallet_getPermissions":
      case "tron_getPermissions": {
        const connected = await getDappConnectionForOrigin(origin);
        const info = connected ? await getInfo() : null;
        sendResponse({
          ok: true,
          result: info
            ? [
                {
                  parentCapability: "tron_accounts",
                  caveats: [
                    { type: "restrictReturnedAccounts", value: [info.base58] },
                  ],
                },
              ]
            : [],
        });
        return;
      }

      case "tron_signTransaction":
      case "tron_sign": {
        if (!(await getDappConnectionForOrigin(origin))) {
          sendResponse({
            ok: false,
            error: { code: 4100, message: "Unauthorized. Connect the site first." },
          });
          return;
        }

        const { selectedAccount } = await walletService.bootstrap();
        const info = await getInfo();
        if (!info || !selectedAccount) {
          sendResponse({ ok: false, error: { code: 4900, message: "Wallet is locked." } });
          return;
        }

        const tx = message.params[0];
        if (!tx || typeof tx !== "object") {
          sendResponse({
            ok: false,
            error: { code: -32602, message: "Invalid TRON transaction." },
          });
          return;
        }

        const approvalId = newDappApprovalId();
        await openDappApprovalWindow({
          id: approvalId,
          origin,
          kind: "tron_sign",
          account: { id: selectedAccount.id, address: selectedAccount.address },
          namespace: "tron",
          tronAddress: info.base58,
          tronAddressHex: info.hex,
          tronTransaction: tx,
          resolve: (result) => sendResponse({ ok: true, result }),
          reject: (error) => sendResponse({ ok: false, error }),
        });
        return;
      }

      default: {
        sendResponse({
          ok: false,
          error: { code: 4200, message: `Method not supported: ${method}` },
        });
        return;
      }
    }
  } catch (err) {
    sendResponse({
      ok: false,
      error: {
        code: err instanceof DappRequestError ? err.code : -32603,
        message: getErrorMessage(err),
      },
    });
  }
}

// =============================================================
//  Solana requests on window.simpl
//  A site needs its own Solana approval: being connected for EVM
//  or TRON is not enough to see the Solana address or to ask for
//  a signature. Transactions are signed and handed back, never
//  broadcast from here.
// =============================================================
async function handleSolanaDappRequest(
  message: { method: string; params: unknown[]; origin: string },
  sendResponse: (response: unknown) => void,
): Promise<void> {
  const { method, origin } = message;
  const fail = (code: number, text: string) =>
    sendResponse({ ok: false, error: { code, message: text } });

  try {
    const [perm, info] = await Promise.all([
      getActiveOriginPermission(origin),
      walletService.getSelectedSolanaAccountInfo().catch(() => null),
    ]);
    const address = info?.base58 ?? null;

    switch (method) {
      // Silent: the address if this site was granted it, else [].
      case "solana_accounts": {
        const granted = perm && address && hasSolanaPermission(perm, method, address);
        sendResponse({ ok: true, result: granted ? [address] : [] });
        return;
      }

      case "solana_requestAccounts": {
        if (!info) {
          fail(4900, "This account does not support Solana.");
          return;
        }
        if (perm && address && hasSolanaPermission(perm, "solana_accounts", address)) {
          sendResponse({ ok: true, result: [address] });
          return;
        }
        for (const existing of pendingDappApprovals.values()) {
          if (existing.origin === origin && existing.kind === "solana_connect") {
            fail(-32002, "A connection request is already pending. Open SIMPL to continue.");
            return;
          }
        }
        const approvalId = newDappApprovalId();
        await openDappApprovalWindow({
          id: approvalId,
          origin,
          kind: "solana_connect",
          namespace: "solana",
          // Without an address yet, the window asks for the password to derive it.
          ...(address ? { solanaAddress: address } : {}),
          resolve: (result) => sendResponse({ ok: true, result }),
          reject: (error) => sendResponse({ ok: false, error }),
        });
        return;
      }

      case "solana_signTransaction": {
        if (!perm || !address || !hasSolanaPermission(perm, method, address)) {
          void auditLog({ type: "method_rejected", at: new Date().toISOString(), origin, method });
          fail(4100, "This site has no Solana access. Call solana_requestAccounts first.");
          return;
        }
        const transaction = message.params[0];
        if (typeof transaction !== "string" || transaction.length === 0) {
          fail(-32602, "Invalid Solana transaction (expected a base64 string).");
          return;
        }
        // Unreadable bytes, or a transaction this account does not sign, never
        // reach the approval window.
        try {
          readSolanaTransaction(transaction, address);
        } catch (err) {
          fail(-32602, getErrorMessage(err));
          return;
        }
        const approvalId = newDappApprovalId();
        await openDappApprovalWindow({
          id: approvalId,
          origin,
          kind: "solana_sign",
          namespace: "solana",
          solanaAddress: address,
          solanaTransactionBase64: transaction,
          resolve: (result) => sendResponse({ ok: true, result }),
          reject: (error) => sendResponse({ ok: false, error }),
        });
        return;
      }

      default: {
        fail(4200, `Method not supported: ${method}`);
        return;
      }
    }
  } catch (err) {
    fail(err instanceof DappRequestError ? err.code : -32603, getErrorMessage(err));
  }
}

// =============================================================
//  TON requests (TON Connect, window.simpl.tonconnect)
//  Like Solana, TON access is its own grant. The site keeps the
//  account it was connected to, whichever one is selected later.
//  Errors carry TON Connect codes; the page script maps the rest.
// =============================================================
function tonConnectReply(request: TonConnectRequest, publicKey: string, proof: TonProofReply | null) {
  return request.items.map((name) => {
    if (name === "ton_addr") return tonAddressReply(publicKey);
    if (name === "ton_proof" && proof) return proof;
    return {
      name,
      error: { code: TON_CONNECT_ERROR.notSupported, message: "Not supported." },
    };
  });
}

// TON Connect answers one request at a time: this site's previous one is not
// finished. Requests of other sites wait in the common queue.
function hasOpenTonRequest(origin: string): boolean {
  const open = [...pendingDappApprovals.values()].some(
    (pending) => pending.origin === origin && pending.namespace === "ton",
  );
  if (open && dappApprovalWindowId !== null) {
    void chrome.windows.update(dappApprovalWindowId, { focused: true }).catch(() => {});
  }
  return open;
}

async function handleTonDappRequest(
  message: { method: string; params: unknown[]; origin: string },
  sendResponse: (response: unknown) => void,
): Promise<void> {
  const { method, origin } = message;
  const openRequest = async (
    request: Pick<
      DappPendingApproval,
      "kind" | "tonAccountId" | "tonAddress" | "tonConnect" | "tonTransaction"
    >,
  ) => {
    if (hasOpenTonRequest(origin)) {
      throw new TonConnectError(
        TON_CONNECT_ERROR.unknown,
        "Another request is already open in SIMPL. Finish it first.",
      );
    }
    const id = newDappApprovalId();
    await openDappApprovalWindow({
      id,
      origin,
      namespace: "ton",
      ...request,
      resolve: (result) => sendResponse({ ok: true, result }),
      reject: (error) => sendResponse({ ok: false, error }),
    });
  };

  try {
    const perm = await getActiveOriginPermission(origin);

    switch (method) {
      // Silent: the connection this site already has.
      case "ton_restoreConnection": {
        const grant = getTonGrant(perm, "ton_accounts");
        if (!grant || !(await walletService.hasTonAccount(grant.accountId, grant.address))) {
          throw new TonConnectError(TON_CONNECT_ERROR.unknownApp, "This site is not connected.");
        }
        sendResponse({ ok: true, result: [tonAddressReply(grant.publicKey)] });
        return;
      }

      case "ton_connect": {
        const request = readTonConnectRequest(message.params[0]);
        const info = await walletService.getSelectedTonAccountInfo().catch(() => null);
        if (!info) {
          throw new TonConnectError(
            TON_CONNECT_ERROR.unknown,
            "The selected SIMPL account does not support TON.",
          );
        }
        const grant = getTonGrant(perm, "ton_accounts");
        if (grant && request.proofPayload === null && grant.address === info.address) {
          sendResponse({ ok: true, result: tonConnectReply(request, grant.publicKey, null) });
          return;
        }
        const proofDomain =
          request.proofPayload === null
            ? null
            : await resolveProofDomain(origin, request.manifestUrl);
        await openRequest({
          kind: "ton_connect",
          tonAccountId: info.accountId,
          ...(info.address ? { tonAddress: info.address } : {}),
          tonConnect: { request, proofDomain },
        });
        return;
      }

      case "ton_sendTransaction": {
        const grant = getTonGrant(perm, method);
        if (!grant || !(await walletService.hasTonAccount(grant.accountId, grant.address))) {
          void auditLog({ type: "method_rejected", at: new Date().toISOString(), origin, method });
          throw new TonConnectError(TON_CONNECT_ERROR.unknownApp, "This site is not connected.");
        }
        // A request the wallet can't read or send never reaches the window.
        const transaction = readTonDappTransaction(message.params, grant.address);
        await openRequest({
          kind: "ton_send",
          tonAccountId: grant.accountId,
          tonAddress: grant.address,
          tonTransaction: transaction,
        });
        return;
      }

      case "ton_disconnect": {
        await writePermissions(
          revokeInjectedNamespace(await readPermissions(), "ton", origin, new Date().toISOString()),
        );
        void auditLog({ type: "site_revoked", at: new Date().toISOString(), origin, detail: "TON" });
        sendResponse({ ok: true, result: {} });
        return;
      }

      default:
        throw new TonConnectError(
          TON_CONNECT_ERROR.notSupported,
          `Method not supported: ${method}`,
        );
    }
  } catch (err) {
    sendResponse({
      ok: false,
      error: {
        code: err instanceof TonConnectError ? err.code : TON_CONNECT_ERROR.unknown,
        message: getErrorMessage(err),
      },
    });
  }
}

// Tell a site's open pages when it loses TON access, wherever that happened
// (Connected sites, a wallet reset).
chrome.storage.onChanged.addListener((changes, area) => {
  const change = area === "local" ? changes["connectedSites"] : undefined;
  if (!change) return;
  const now = new Date();
  const lost = originsThatLostTon(
    migrateConnectedSites(change.oldValue, now.toISOString()),
    migrateConnectedSites(change.newValue, now.toISOString()),
    now.getTime(),
  );
  if (lost.length === 0) return;
  void chrome.tabs.query({}).then((tabs) => {
    for (const tab of tabs) {
      if (tab.id === undefined || !tab.url || !URL.canParse(tab.url)) continue;
      if (!lost.includes(new URL(tab.url).origin)) continue;
      chrome.tabs
        .sendMessage(tab.id, { type: "SIMPL_PROVIDER_EVENT", event: "disconnect", namespace: "ton" })
        .catch(() => {});
    }
  });
});

// The approval window asks for the balance changes separately, so it opens at
// once and fills them in when the network answers.
chrome.runtime.onMessage.addListener(
  (message: any, _sender, sendResponse: (response: unknown) => void) => {
    if (message?.type !== "SIMPL_DAPP_SOLANA_PREVIEW") return false;

    const pending = pendingDappApprovals.get(message.id as string);
    if (!pending?.solanaTransactionBase64 || !pending.solanaAddress) {
      sendResponse({ ok: false, error: "Approval not found." });
      return true;
    }
    void previewSolanaTransaction(pending.solanaTransactionBase64, pending.solanaAddress)
      .then((preview) => sendResponse({ ok: true, preview }))
      .catch((err) => sendResponse({ ok: false, error: getErrorMessage(err) }));
    return true;
  },
);

// Same for a TON payment that may buy an NFT: the window asks what it buys.
chrome.runtime.onMessage.addListener(
  (message: any, _sender, sendResponse: (response: unknown) => void) => {
    if (message?.type !== "SIMPL_DAPP_TON_PURCHASE") return false;

    const transaction = pendingDappApprovals.get(message.id as string)?.tonTransaction;
    if (!transaction) {
      sendResponse({ ok: false, error: "Approval not found." });
      return true;
    }
    void loadTonPurchase(TON_MAINNET, transaction)
      .then((purchase) => sendResponse({ ok: true, purchase }))
      .catch((err) => sendResponse({ ok: false, error: getErrorMessage(err) }));
    return true;
  },
);

// Route dApp RPC requests from content scripts. TRON, Solana and TON
// requests go to their own handlers; everything else uses the EVM handler.
chrome.runtime.onMessage.addListener(
  (message: any, sender, sendResponse: (response: unknown) => void) => {
    if (message?.type !== "SIMPL_DAPP_REQUEST") return false;

    // The browser's own record of the sender comes first; the origin in the message
    // is only a fallback.
    const request = {
      method: message.method as string,
      params: Array.isArray(message.params) ? (message.params as unknown[]) : [],
      origin: sender.origin ?? (message.origin as string | undefined) ?? sender.url ?? "",
    };

    if (message.namespace === "tron") {
      void handleTronDappRequest(request, sendResponse);
    } else if (message.namespace === "solana") {
      // The browser's own record of the sender, not the origin in the message.
      void handleSolanaDappRequest(
        { ...request, origin: sender.origin ?? request.origin },
        sendResponse,
      );
    } else if (message.namespace === "ton") {
      // Same: the origin decides what a proof may name.
      if (!sender.origin) return false;
      void handleTonDappRequest({ ...request, origin: sender.origin }, sendResponse);
    } else {
      void handleDappRequest(request, sendResponse);
    }

    return true; // keep channel open for async response
  },
);

// Approval popup queries pending approval details.
chrome.runtime.onMessage.addListener(
  (message: any, _sender, sendResponse: (response: unknown) => void) => {
    if (message?.type !== "SIMPL_DAPP_GET_PENDING") return false;

    const id = message.id as string;
    const pending = pendingDappApprovals.get(id);

    if (!pending) {
      sendResponse({ ok: false, error: "Approval request not found or already handled." });
      return true;
    }

    void walletService
      .bootstrap()
      .then((bootstrap) => {
        sendResponse({
          ok: true,
          pending: {
            origin: pending.origin,
            address: (pending.account ?? bootstrap.selectedAccount)?.address ?? null,
            chainId: pending.chainId ?? bootstrap.walletState.selectedChainId,
            kind: pending.kind,
            ...(pending.kind === "personal_sign"
              ? { displayMessage: extractPersonalSignDisplay(pending.signingParams?.params ?? []) }
              : {}),
            ...(pending.kind === "typed_data"
              ? {
                  typedDataDisplay: extractTypedDataDisplay(pending.signingParams?.params ?? []),
                  tokenPermission: readTypedDataPermission(
                    parseTypedData(pending.signingParams?.params[1]),
                  ),
                }
              : {}),
            ...(pending.kind === "switch_chain" && pending.switchChainId !== undefined
              ? {
                  switchChain: {
                    requestedChainId: pending.switchChainId,
                    requestedChainName: chainName(pending.switchChainId),
                    currentChainId: bootstrap.walletState.selectedChainId,
                    currentChainName: chainName(bootstrap.walletState.selectedChainId),
                  },
                }
              : {}),
            ...(pending.kind === "switch_account" && pending.switchAccountId
              ? {
                  switchAccount: (() => {
                    const requested = bootstrap.walletState.accounts.find(
                      (a) => a.id === pending.switchAccountId,
                    );
                    const current = bootstrap.selectedAccount;
                    return {
                      requestedAccountLabel: requested?.label ?? "Account",
                      requestedAccountAddress: pending.switchAccountAddress ?? requested?.address ?? "",
                      currentAccountLabel: current?.label ?? "Account",
                      currentAccountAddress: current?.address ?? "",
                    };
                  })(),
                }
              : {}),
            ...(pending.kind === "transaction" &&
            pending.transactionParams &&
            pending.chainId !== undefined
              ? {
                  transaction: {
                    from: pending.transactionParams.from,
                    to: pending.transactionParams.to,
                    value: pending.transactionParams.value ?? "0x0",
                    data: pending.transactionParams.data,
                    networkName: chainName(pending.chainId),
                    nativeCurrencySymbol:
                      getChainById(pending.chainId)?.nativeCurrency.symbol ?? "ETH",
                  },
                  tokenPermission: readTransactionPermission(
                    pending.transactionParams.data,
                    pending.transactionParams.to,
                    pending.chainId,
                  ),
                }
              : {}),
            // TRON connect/sign: override with the TRON base58 address and a
            // TRON-Mainnet network label (the popup must never show a 0x addr).
            ...(pending.namespace === "tron"
              ? {
                  address: pending.tronAddress ?? null,
                  network: "TRON Mainnet",
                  chainIdHex: TRON_CHAIN_ID_HEX,
                  ...(pending.kind === "tron_sign"
                    ? { tronTransaction: extractTronTxDisplay(pending.tronTransaction) }
                    : {}),
                }
              : {}),
            ...(pending.namespace === "solana"
              ? { address: pending.solanaAddress ?? null, network: "Solana" }
              : {}),
            ...(pending.namespace === "ton"
              ? {
                  address: pending.tonAddress ?? null,
                  network: "TON",
                  tonProofDomain: pending.tonConnect?.proofDomain ?? null,
                  ...(pending.tonTransaction && pending.tonAddress
                    ? {
                        tonTransaction: previewTonTransaction(
                          pending.tonTransaction.messages,
                          pending.tonAddress,
                        ),
                        tonMayBePurchase: purchaseContract(pending.tonTransaction) !== null,
                      }
                    : {}),
                }
              : {}),
          },
        });
      })
      .catch((err) => {
        sendResponse({ ok: false, error: getErrorMessage(err) });
      });

    return true;
  },
);

// Approval popup — user clicked "Connect".
chrome.runtime.onMessage.addListener(
  (message: any, _sender, sendResponse: (response: unknown) => void) => {
    if (message?.type !== "SIMPL_DAPP_APPROVE") return false;

    const id = message.id as string;
    const pending = pendingDappApprovals.get(id);

    if (!pending) {
      sendResponse({ ok: false, error: "Approval not found." });
      return true;
    }

    const password = typeof message.password === "string" ? message.password : undefined;
    if (pending.inFlight) {
      sendResponse({ ok: false, error: "This request is already being processed." });
      return true;
    }
    const windowId = dappApprovalWindowRequestId === id ? dappApprovalWindowId : null;
    pending.inFlight = true;

    void walletService
      .bootstrap()
      .then(async (bootstrap) => {
        const address = bootstrap.selectedAccount?.address;
        if (!address) {
          pendingDappApprovals.delete(id);
          pending.reject({ code: 4900, message: "Wallet is locked." });
          sendResponse({ ok: false, error: "Wallet is locked.", final: true });
          return;
        }
        if (pending.account && pending.account.id !== bootstrap.selectedAccount?.id) {
          throw new DappAccountChangedError();
        }

        if (pending.kind === "connect") {
          pendingDappApprovals.delete(id);
          await saveDappConnection(pending.origin, "evm", pending.account);
          void auditLog({ type: "site_connected", at: new Date().toISOString(), origin: pending.origin, detail: shortAddr(address) });
          pending.resolve([address]);
        } else if (pending.kind === "tron_connect") {
          pendingDappApprovals.delete(id);
          await saveDappConnection(
            pending.origin,
            "tron",
            pending.tronAddress ? { id: pending.tronAddress, address: pending.tronAddress } : undefined,
          );
          void auditLog({ type: "site_connected", at: new Date().toISOString(), origin: pending.origin, detail: "TRON" });
          pending.resolve(pending.tronAddress ? [pending.tronAddress] : []);
          // Notify the site's TRON provider so window.tronWeb hydrates immediately.
          const onlyThisSite = (data: unknown) => (_perm: ConnectedSitePermission, origin: string) =>
            origin === pending.origin ? data : undefined;
          await broadcastProviderEvent("connect", onlyThisSite({ chainId: TRON_CHAIN_ID_HEX }), "tron");
          await broadcastProviderEvent("accountsChanged", onlyThisSite(pending.tronAddress ? [pending.tronAddress] : []), "tron");
          await broadcastProviderEvent("chainChanged", onlyThisSite({ chainId: TRON_CHAIN_ID_HEX }), "tron");
        } else if (pending.kind === "tron_sign") {
          const signed = await walletService.signTronDappTransaction({
            transaction: pending.tronTransaction,
            expectedAccountId: pending.account?.id,
            password,
          });
          pendingDappApprovals.delete(id);
          void auditLog({ type: "method_approved", at: new Date().toISOString(), origin: pending.origin, method: "tron_sign" });
          pending.resolve(signed);
        } else if (pending.kind === "solana_connect") {
          const solanaAddress =
            pending.solanaAddress ?? (await walletService.deriveSelectedSolanaAddress(password));
          pendingDappApprovals.delete(id);
          await saveDappConnection(pending.origin, "solana", {
            id: solanaAddress,
            address: solanaAddress,
          });
          void auditLog({ type: "site_connected", at: new Date().toISOString(), origin: pending.origin, detail: "Solana" });
          pending.resolve([solanaAddress]);
        } else if (pending.kind === "solana_sign") {
          const { signedTransaction } = await walletService.signSolanaDappTransaction({
            transactionBase64: pending.solanaTransactionBase64 ?? "",
            expectedAddress: pending.solanaAddress ?? "",
            password,
          });
          pendingDappApprovals.delete(id);
          void auditLog({ type: "method_approved", at: new Date().toISOString(), origin: pending.origin, method: "solana_signTransaction" });
          pending.resolve(signedTransaction);
        } else if (pending.kind === "ton_connect" && pending.tonConnect) {
          const { request, proofDomain } = pending.tonConnect;
          const accountId = pending.tonAccountId ?? "";
          const { address: tonAddress, publicKey, proof } = await walletService.connectTonDapp({
            accountId,
            proof:
              request.proofPayload !== null && proofDomain !== null
                ? { domain: proofDomain, payload: request.proofPayload }
                : null,
            password,
          });
          pendingDappApprovals.delete(id);
          await writePermissions(
            grantInjectedNamespace(
              await readPermissions(),
              "ton",
              {
                origin: pending.origin,
                accounts: [{ accountId, address: tonAddress, type: "ton", publicKey }],
                chains: [{ namespace: "ton", chainId: String(TON_MAINNET_CHAIN_ID), label: "TON" }],
                methods: DEFAULT_TON_METHODS,
              },
              new Date().toISOString(),
            ),
          );
          void auditLog({ type: "site_connected", at: new Date().toISOString(), origin: pending.origin, detail: "TON" });
          pending.resolve(tonConnectReply(request, publicKey, proof));
        } else if (pending.kind === "ton_send" && pending.tonTransaction) {
          const { boc } = await walletService.sendTonDappTransaction({
            accountId: pending.tonAccountId ?? "",
            address: pending.tonAddress ?? "",
            transaction: pending.tonTransaction,
            password,
          });
          pendingDappApprovals.delete(id);
          void auditLog({ type: "method_approved", at: new Date().toISOString(), origin: pending.origin, method: "ton_sendTransaction" });
          pending.resolve(boc);
        } else if (pending.kind === "personal_sign") {
          const result = await walletService.signSelectedPersonalMessage({
            params: pending.signingParams?.params ?? [],
            expectedAccountId: pending.account?.id,
            password,
          });
          pendingDappApprovals.delete(id);
          void auditLog({ type: "method_approved", at: new Date().toISOString(), origin: pending.origin, method: "personal_sign" });
          pending.resolve(result.signature);
        } else if (pending.kind === "typed_data") {
          const result = await walletService.signSelectedTypedDataV4({
            params: pending.signingParams?.params ?? [],
            expectedAccountId: pending.account?.id,
            password,
          });
          pendingDappApprovals.delete(id);
          void auditLog({ type: "method_approved", at: new Date().toISOString(), origin: pending.origin, method: "eth_signTypedData_v4" });
          pending.resolve(result.signature);
        } else if (pending.kind === "switch_chain" && pending.switchChainId !== undefined) {
          await walletService.setSelectedChainId(pending.switchChainId);
          // Record the newly-approved chain on the site's permission: transactions
          // are only accepted on networks it was granted.
          const chainPerms = await readPermissions();
          const current = findByOrigin(chainPerms, pending.origin);
          if (current) {
            const nextChains: ConnectedSiteChain[] = hasChainPermission(current, {
              namespace: "eip155",
              chainId: String(pending.switchChainId),
            })
              ? current.chains
              : [
                  ...current.chains,
                  {
                    namespace: "eip155" as const,
                    chainId: String(pending.switchChainId),
                    label: getChainById(pending.switchChainId)?.name,
                  },
                ];
            await writePermissions(
              grantConnectedSitePermission(
                chainPerms,
                {
                  origin: current.origin,
                  source: current.source,
                  ...(current.topic ? { topic: current.topic } : {}),
                  ...(current.name ? { name: current.name } : {}),
                  ...(current.icon ? { icon: current.icon } : {}),
                  accounts: current.accounts,
                  chains: nextChains,
                  methods: current.methods,
                  ...(current.expiresAt ? { expiresAt: current.expiresAt } : {}),
                },
                new Date().toISOString(),
              ),
            );
          }
          pendingDappApprovals.delete(id);
          void auditLog({ type: "chain_switch_approved", at: new Date().toISOString(), origin: pending.origin, detail: String(pending.switchChainId) });
          pending.resolve(null);
          await broadcastProviderEvent("chainChanged", `0x${pending.switchChainId.toString(16)}`);
        } else if (pending.kind === "switch_account" && pending.switchAccountId) {
          const { walletState: nextState, selectedAccount: nextSelected } =
            await walletService.selectAccount({ accountId: pending.switchAccountId });
          // Add the newly-active account to this site's permission so
          // eth_accounts reflects it.
          const acctPerms = await readPermissions();
          const currentPerm = findByOrigin(acctPerms, pending.origin);
          if (currentPerm && !hasAccountPermission(currentPerm, nextSelected.address)) {
            await writePermissions(
              grantConnectedSitePermission(
                acctPerms,
                {
                  origin: currentPerm.origin,
                  source: currentPerm.source,
                  ...(currentPerm.topic ? { topic: currentPerm.topic } : {}),
                  ...(currentPerm.name ? { name: currentPerm.name } : {}),
                  ...(currentPerm.icon ? { icon: currentPerm.icon } : {}),
                  accounts: [
                    ...currentPerm.accounts,
                    { accountId: nextSelected.id, address: nextSelected.address, type: "evm" },
                  ],
                  chains: currentPerm.chains,
                  methods: currentPerm.methods,
                  ...(currentPerm.expiresAt ? { expiresAt: currentPerm.expiresAt } : {}),
                },
                new Date().toISOString(),
              ),
            );
          }
          pendingDappApprovals.delete(id);
          void auditLog({ type: "account_switch_approved", at: new Date().toISOString(), origin: pending.origin, detail: shortAddr(nextSelected.address) });
          // Tell connected sites about the new active account, each only about the
          // accounts it was granted; the dashboard gets the full list.
          await broadcastProviderEvent("accountsChanged", (perm: ConnectedSitePermission) =>
            hasAccountPermission(perm, nextSelected.address)
              ? withSelectedAccountFirst(getPermittedAddresses(perm, "evm"), nextSelected.address)
              : undefined,
          );
          await broadcastProviderEvent(
            "simpl_accountsChanged",
            (perm: ConnectedSitePermission, origin: string) =>
              origin === DASHBOARD_ORIGIN
                ? nextState.accounts.map((a) => toSafeAccountMeta(a, nextState.selectedAccountId))
                : toGrantedAccountMeta(nextState.accounts, nextState.selectedAccountId, perm),
          );
          pending.resolve([nextSelected.address]);
        } else if (
          pending.kind === "transaction" &&
          pending.transactionParams &&
          pending.chainId !== undefined
        ) {
          // The network from the request, not the active one: the user may have
          // switched since, and the window showed this one.
          const result = await walletService.sendPreparedTransactionForChain({
            chainId: pending.chainId,
            expectedAccountId: pending.account?.id,
            transaction: {
              to: pending.transactionParams.to,
              value: pending.transactionParams.value,
              data: pending.transactionParams.data,
              gas: pending.transactionParams.gas,
              gasPrice: pending.transactionParams.gasPrice,
            },
            password,
          });
          pendingDappApprovals.delete(id);
          void auditLog({ type: "method_approved", at: new Date().toISOString(), origin: pending.origin, method: "eth_sendTransaction" });
          pending.resolve(result.hash);
        }
        sendResponse({ ok: true });

        // Close the approval window.
        await closeDappApprovalWindow(windowId);
      })
      .catch((err) => {
        pending.inFlight = false;
        // connect and the switches have no retry; the signing kinds stay pending so
        // the user can correct the password. Nothing is left to retry when the
        // account changed, the window was closed meanwhile, or a TON message may
        // still have gone through (signing again could pay twice).
        const uncertain = err instanceof TonError && err.code === "TON_SEND_UNCONFIRMED";
        if (
          pending.kind === "connect" ||
          pending.kind === "tron_connect" ||
          pending.kind === "switch_chain" ||
          pending.kind === "switch_account" ||
          err instanceof DappAccountChangedError ||
          uncertain ||
          getShownDappApproval() !== pending
        ) {
          pendingDappApprovals.delete(id);
          pending.reject({ code: dappErrorCode(pending, err), message: getErrorMessage(err) });
        }
        // `final`: the request is answered, there is nothing left to retry.
        sendResponse({
          ok: false,
          error: getErrorMessage(err),
          final: !pendingDappApprovals.has(id),
          ...(err instanceof DappAccountChangedError ? { reason: "accountChanged" } : {}),
        });
      });

    return true;
  },
);

// Approval popup — user clicked "Reject".
chrome.runtime.onMessage.addListener(
  (message: any, _sender, sendResponse: (response: unknown) => void) => {
    if (message?.type !== "SIMPL_DAPP_REJECT") return false;

    const id = message.id as string;
    const pending = pendingDappApprovals.get(id);

    if (pending && !pending.inFlight) {
      pendingDappApprovals.delete(id);
      const rejectAudit: AuditEvent["type"] =
        pending.kind === "connect" || pending.kind === "tron_connect" || pending.kind === "solana_connect" || pending.kind === "ton_connect"
          ? "site_rejected"
          : pending.kind === "switch_chain"
            ? "chain_switch_rejected"
            : pending.kind === "switch_account"
              ? "account_switch_rejected"
              : "method_rejected";
      void auditLog({ type: rejectAudit, at: new Date().toISOString(), origin: pending.origin });
      pending.reject({ code: 4001, message: "User rejected the request." });
    }

    sendResponse({ ok: true });

    // Close the approval window.
    void closeDappApprovalWindow(dappApprovalWindowRequestId === id ? dappApprovalWindowId : null);

    return true;
  },
);
