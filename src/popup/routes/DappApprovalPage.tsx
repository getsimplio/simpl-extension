import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  FileSignature,
  Globe,
  KeyRound,
  LockKeyhole,
  Network,
  PenLine,
  TriangleAlert,
  UserRound,
  X,
  type LucideIcon,
} from "lucide-react";
import { t, useTranslation } from "../../i18n";
import { formatChainBadge } from "../../core/networks/chain-display";
import type { SolanaTransactionPreview } from "../../chains/solana/solana.preview";
import { readNftTransfer, type TokenPermission } from "../../core/security/token-permission";
import {
  RiskConsent,
  TokenPermissionRisks,
  TokenPermissionRows,
} from "../components/TokenPermission";
import type { TonAction, TonTransactionPreview } from "../../chains/ton/ton.connect";
import type { TonPurchase } from "../../chains/ton/ton.purchase";
import { NftImage } from "../components/NftImage";
import "../components/nft.css";

// chrome is a global in extension pages
declare const chrome: typeof globalThis extends { chrome: infer C } ? C : never;

// ─── Types ────────────────────────────────────────────────────────────────────

type TypedDataDisplay = {
  domainName?: string;
  verifyingContract?: string;
  primaryType?: string;
  messageJson?: string;
};

type SwitchChainData = {
  requestedChainId: number;
  requestedChainName: string;
  currentChainId: number;
  currentChainName: string;
};

type SwitchAccountData = {
  requestedAccountLabel: string;
  requestedAccountAddress: string;
  currentAccountLabel: string;
  currentAccountAddress: string;
};

type TransactionDisplayData = {
  from: string;
  to: string;
  value: string;
  data?: string;
  networkName: string;
  nativeCurrencySymbol: string;
};

type TronTxDisplay = {
  contractType?: string;
  json?: string;
};

type PendingData = {
  origin: string;
  address: string | null;
  chainId: number;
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
  // Human network label provided for TRON, Solana and TON (e.g. "TRON Mainnet").
  network?: string;
  chainIdHex?: string;
  displayMessage?: string;
  typedDataDisplay?: TypedDataDisplay;
  switchChain?: SwitchChainData;
  switchAccount?: SwitchAccountData;
  transaction?: TransactionDisplayData;
  // What a signature or a transaction lets someone else do with the user's tokens.
  tokenPermission?: TokenPermission | null;
  tronTransaction?: TronTxDisplay;
  // The domain a TON ownership proof will name, null when none was asked for.
  tonProofDomain?: string | null;
  tonTransaction?: TonTransactionPreview;
  // The payment has the shape of an NFT purchase; what it buys is asked separately.
  tonMayBePurchase?: boolean;
};

type PageState =
  | { status: "loading" }
  | { status: "locked" }
  | { status: "ready"; data: PendingData }
  | { status: "error"; message: string };

// ─── Helpers ──────────────────────────────────────────────────────────────────

function shortAddress(addr: string): string {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

// Chain labels come from the shared registry helper (chain-display.ts) — no
// hardcoded per-screen subset. Unknown chains render safely as "Unknown network".
function chainLabel(chainId: number): string {
  return formatChainBadge(chainId);
}

function safeHostname(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return origin;
  }
}

function formatHexEth(hexValue: string, symbol: string): string {
  try {
    const wei = BigInt(hexValue);
    if (wei === 0n) return `0 ${symbol}`;
    const eth = Number(wei) / 1e18;
    const formatted = eth < 0.000001 ? "< 0.000001" : eth.toFixed(6).replace(/\.?0+$/, "");
    return `${formatted} ${symbol}`;
  } catch {
    return `${hexValue} (raw)`;
  }
}

function isZeroHex(value: string | undefined): boolean {
  try {
    return BigInt(value ?? "0x0") === 0n;
  } catch {
    return false;
  }
}

// ─── Design tokens (match WalletConnectPage exactly) ─────────────────────────

const C = {
  bg: "var(--bg-canvas)",
  fg: "var(--ink-1)",
  fgMuted: "var(--ink-3)",
  fgDim: "var(--ink-3)",
  border: "var(--line)",
  cardBg: "var(--bg-card)",
  cardBorder: "var(--line)",
  previewBg: "var(--bg-muted)",
  previewBorder: "var(--line)",
  previewText: "var(--ink-3)",
  warnBg: "var(--warn-soft)",
  warnBorder: "var(--warn-soft)",
  warnText: "var(--warn)",
  noticeBg: "var(--bg-muted)",
  noticeText: "var(--ink-3)",
  danger: "var(--danger)",
  monoFont: "var(--font-mono)",
};

// ─── Shared layout shells ─────────────────────────────────────────────────────

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main style={{
      position: "fixed", inset: 0,
      height: "100dvh", minHeight: "100dvh", width: "100vw",
      display: "flex", flexDirection: "column",
      overflow: "hidden",
      background: C.bg, color: C.fg,
      boxSizing: "border-box",
    }}>
      {children}
    </main>
  );
}

function ApprovalHeader({ title, onClose, disabled }: { title: string; onClose: () => void; disabled?: boolean }) {
  useEffect(() => {
    document.title = `simpl: ${title}`;
  }, [title]);

  return (
    <header style={{
      height: 48, flexShrink: 0,
      display: "flex", alignItems: "center", gap: 8,
      padding: "0 14px",
      borderBottom: `1px solid ${C.border}`,
      background: C.bg,
      boxSizing: "border-box",
    }}>
      <button
        type="button"
        aria-label={t("common.close")}
        onClick={onClose}
        disabled={disabled}
        style={{
          width: 34, height: 34,
          border: "none", borderRadius: "var(--radius-card)",
          background: "transparent",
          color: C.fg,
          cursor: "pointer",
          display: "grid", placeItems: "center",
          marginLeft: -8, padding: 0, flexShrink: 0,
        }}
      >
        <X size={18} strokeWidth={1.8} aria-hidden="true" />
      </button>
      <h1 style={{ margin: 0, fontSize: 15, lineHeight: "20px", fontWeight: 600 }}>{title}</h1>
    </header>
  );
}

function ScrollSection({ children }: { children: React.ReactNode }) {
  return (
    <section style={{
      flex: 1, minHeight: 0,
      overflowY: "auto",
      padding: "14px 14px 90px",
      width: "100%",
      display: "grid", gap: 14,
      alignContent: "start",
      boxSizing: "border-box",
    }}>
      {children}
    </section>
  );
}

function ApprovalFooter({
  primaryLabel,
  onPrimary,
  onReject,
  working,
  primaryDisabled,
}: {
  primaryLabel: string;
  onPrimary: () => void;
  onReject: () => void;
  working: boolean;
  primaryDisabled?: boolean;
}) {
  const blocked = working || primaryDisabled;
  return (
    <footer style={{
      position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 50,
      borderTop: `1px solid ${C.border}`,
      background: C.bg,
      padding: "10px 14px 14px",
      display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8,
      boxSizing: "border-box",
    }}>
      <button
        type="button"
        onClick={onReject}
        disabled={working}
        style={{
          width: "100%", height: 46,
          borderRadius: "var(--radius-control)",
          border: "1px solid var(--line-strong)",
          background: C.cardBg,
          color: C.fg,
          fontSize: 14, fontWeight: 600,
          cursor: working ? "default" : "pointer",
        }}
      >
        {t("approval.reject")}
      </button>
      <button
        type="button"
        onClick={onPrimary}
        disabled={blocked}
        style={{
          width: "100%", height: 46,
          borderRadius: "var(--radius-control)", border: "none",
          background: blocked ? "var(--bg-muted)" : C.fg,
          color: blocked ? "var(--ink-3)" : "var(--bg-surface)",
          fontSize: 14, fontWeight: 600,
          cursor: blocked ? "default" : "pointer",
        }}
      >
        {working ? t("common.processing") : primaryLabel}
      </button>
    </footer>
  );
}

// ─── Reusable sub-components ──────────────────────────────────────────────────

// What is asked and by whom. The header already names the request, so a title is
// shown only when it says something else (the site's name).
function RequestIntro({ icon: Icon, title, text }: { icon: LucideIcon; title?: string; text: string }) {
  return (
    <div className="appr-intro">
      <span className="appr-intro__icon">
        <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
      </span>
      <div>
        {title ? <h2>{title}</h2> : null}
        <p>{text}</p>
      </div>
    </div>
  );
}

// "Now" and "after" as two table rows.
function ChangeRows({ rows }: { rows: { label: string; value: string; address?: string }[] }) {
  return (
    <dl className="appr-rows">
      {rows.map((row) => (
        <div key={row.label}>
          <dt>{row.label}</dt>
          <dd>
            {row.value}
            {row.address ? <span>{shortAddress(row.address)}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ApprovalCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="appr-card">
      {children}
    </div>
  );
}

function AccountRow({ address }: { address: string }) {
  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 10,
      padding: "8px 10px",
      border: `1px solid ${C.previewBorder}`,
      borderRadius: "var(--radius-card)",
      background: C.previewBg,
      boxSizing: "border-box",
    }}>
      <div style={{
        width: 30, height: 30, borderRadius: "var(--radius-control)",
        background: C.fg, opacity: 0.12, flexShrink: 0,
      }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 11, color: C.fgMuted, marginBottom: 1 }}>{t("approval.wallet")}</div>
        <div style={{
          fontSize: 13, fontWeight: 600,
          fontFamily: C.monoFont,
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
        }}>
          {shortAddress(address)}
        </div>
      </div>
      <div style={{
        fontSize: 11, fontWeight: 600,
        color: "var(--secure)",
        background: "var(--secure-soft)",
        padding: "2px 8px", borderRadius: "var(--radius-small)",
        flexShrink: 0,
      }}>
        {t("approval.active")}
      </div>
    </div>
  );
}

function PreviewBox({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{
      border: `1px solid ${C.previewBorder}`,
      borderRadius: "var(--radius-card)",
      background: C.previewBg,
      padding: 14,
      display: "grid", gap: 10,
      overflow: "hidden",
      boxSizing: "border-box",
    }}>
      <div style={{ fontSize: 13, fontWeight: 600, letterSpacing: "-0.01em" }}>
        {title}
      </div>
      {children}
    </div>
  );
}

function MonoPre({ text }: { text: string }) {
  return (
    <pre style={{
      margin: 0,
      maxHeight: 128, overflowY: "auto",
      whiteSpace: "pre-wrap", wordBreak: "break-word", overflowWrap: "anywhere",
      fontFamily: C.monoFont,
      color: C.previewText,
      fontSize: 12, lineHeight: "18px",
    }}>
      {text.trim() || t("approval.empty")}
    </pre>
  );
}

function SigningWarning({ typedData }: { typedData?: boolean }) {
  return (
    <div style={{
      borderRadius: "var(--radius-card)",
      border: "1px solid var(--warn)",
      color: C.fg,
      padding: "10px 12px",
      fontSize: 12, lineHeight: "17px", fontWeight: 500,
    }}>
      {t(typedData ? "approval.typedDataWarning" : "approval.signingWarning")}
    </div>
  );
}

function TransactionWarning() {
  return (
    <div style={{
      borderRadius: "var(--radius-card)",
      border: "1px solid var(--warn)",
      color: C.fg,
      padding: "10px 12px",
      fontSize: 12, lineHeight: "17px", fontWeight: 500,
    }}>
      {t("approval.transactionWarning")}
    </div>
  );
}

function OriginNotice({ domain, method }: { domain: string; method: string }) {
  return (
    <div style={{
      borderRadius: "var(--radius-card)",
      background: C.noticeBg,
      color: C.noticeText,
      padding: "10px 12px",
      fontSize: 12, lineHeight: "17px",
    }}>
      {t("approval.requestedBy", { method, domain })}
    </div>
  );
}

function PasswordInput({
  value,
  onChange,
  onEnter,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  onEnter?: () => void;
  disabled?: boolean;
}) {
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <label style={{
        fontSize: 11, fontWeight: 600, letterSpacing: "0.12em",
        textTransform: "uppercase", color: C.fgMuted,
      }}>
        {t("common.walletPassword")}
      </label>
      <input
        type="password"
        autoComplete="current-password"
        placeholder={t("approval.enterPasswordToSign")}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && value.trim() && onEnter) onEnter();
        }}
        style={{
          width: "100%", height: 44,
          borderRadius: "var(--radius-card)",
          border: `1px solid ${C.cardBorder}`,
          background: C.cardBg,
          padding: "0 14px",
          fontSize: 15,
          color: C.fg,
          outline: "none",
          boxSizing: "border-box",
        }}
      />
    </div>
  );
}

function ErrorLine({ message }: { message: string }) {
  return (
    <div style={{ color: C.danger, fontSize: 13, lineHeight: "18px", fontWeight: 600 }}>
      {message}
    </div>
  );
}

// What the transaction does to the balances, as the network simulates it.
// null while the network has not answered yet.
function SolanaChanges({ preview }: { preview: SolanaTransactionPreview | null }) {
  if (!preview) {
    return <p className="appr-note" role="status">{t("approval.solanaChecking")}</p>;
  }
  if (preview.status !== "ok") {
    return (
      <p className="appr-note appr-note--danger" role="alert">
        {t(preview.status === "failed" ? "approval.solanaWillFail" : "approval.solanaUnknown")}
      </p>
    );
  }
  if (preview.changes.length === 0) {
    return <p className="appr-note">{t("approval.solanaNoChanges")}</p>;
  }
  return (
    <dl className="appr-rows appr-rows--amounts">
      {preview.changes.map((change) => (
        <div key={change.mint ?? "SOL"}>
          <dt>{t(change.direction === "out" ? "approval.solanaOut" : "approval.solanaIn")}</dt>
          <dd>
            {change.direction === "out" ? "−" : "+"}
            {change.amount} {change.symbol}
            {change.known ? null : (
              <span>
                {t("approval.solanaUnknownToken")} {change.mint}
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const SOLANA_RISK_TEXT = {
  delegate: "approval.solanaRiskDelegate",
  tokenOwner: "approval.solanaRiskTokenOwner",
  accountOwner: "approval.solanaRiskAccountOwner",
  stakeAuthority: "approval.solanaRiskStake",
  neverExpires: "approval.solanaRiskNeverExpires",
} as const;

const TON_ACTION_TEXT = {
  transfer: "approval.tonKindTransfer",
  token: "approval.tonKindToken",
  burn: "approval.tonKindBurn",
  nft: "approval.tonKindNft",
  call: "approval.tonKindCall",
} as const;

const TON_RISK_TEXT = {
  unknownToken: "approval.tonRiskUnknownToken",
  nft: "approval.tonRiskNft",
  unreadableToken: "approval.tonRiskUnreadableToken",
} as const;

// One message of a TON transaction. The recipient is shown in full: it is the
// thing to compare with the site.
function TonActionRows({ action }: { action: TonAction }) {
  const isCall = action.kind === "call" || action.kind === "burn";
  const asset =
    action.kind === "token" || action.kind === "burn"
      ? action.token
        ? `${action.token.amount} ${action.token.symbol}`
        : t("approval.solanaUnknownToken")
      : null;
  return (
    <dl className="appr-rows">
      <div>
        <dt>{t(TON_ACTION_TEXT[action.kind])}</dt>
        <dd>{asset ?? (action.kind === "nft" ? "NFT" : `${action.gram} GRAM`)}</dd>
      </div>
      <div>
        <dt>{t(isCall ? "approval.tonContract" : "approval.tonRecipient")}</dt>
        <dd>
          <span>{action.recipient}</span>
        </dd>
      </div>
      {action.comment ? (
        <div>
          <dt>{t("approval.tonComment")}</dt>
          <dd>{action.comment}</dd>
        </div>
      ) : null}
    </dl>
  );
}

// The NFT a payment buys, and how the amount splits.
function TonPurchaseRows({
  purchase,
  contract,
}: {
  purchase: Extract<TonPurchase, { status: "open" }>;
  contract: string;
}) {
  return (
    <>
      <div className="appr-nft">
        <NftImage urls={purchase.imageUrls} alt="" />
        <div>
          <strong>{purchase.name}</strong>
          <span>{purchase.collection}</span>
        </div>
      </div>
      <dl className="appr-rows">
        <div>
          <dt>{t("approval.tonBuyPrice")}</dt>
          <dd>{purchase.price} GRAM</dd>
        </div>
        <div>
          <dt>{t("approval.tonBuyAttached")}</dt>
          <dd>{purchase.attached} GRAM</dd>
        </div>
        <div>
          <dt>{t("approval.tonBuyMarket")}</dt>
          <dd>{purchase.market}</dd>
        </div>
        <div>
          <dt>{t("approval.tonBuyNftAddress")}</dt>
          <dd>
            <span>{purchase.nft}</span>
          </dd>
        </div>
        <div>
          <dt>{t("approval.tonContract")}</dt>
          <dd>
            <span>{contract}</span>
          </dd>
        </div>
      </dl>
    </>
  );
}

// ─── Page component ───────────────────────────────────────────────────────────

export default function DappApprovalPage() {
  const { t } = useTranslation();
  const [state, setState] = useState<PageState>({ status: "loading" });
  const [working, setWorking] = useState(false);
  const [password, setPassword] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [solanaPreview, setSolanaPreview] = useState<SolanaTransactionPreview | null>(null);
  // undefined while the wallet is still asking what the payment buys.
  const [tonPurchase, setTonPurchase] = useState<TonPurchase | undefined>(undefined);
  const [riskAccepted, setRiskAccepted] = useState(false);
  // The request was answered with an error, so there is nothing left to approve.
  const [finished, setFinished] = useState(false);

  const approvalId = new URLSearchParams(location.search).get("id") ?? "";

  useEffect(() => {
    if (!approvalId) {
      setState({ status: "error", message: t("approval.missingId") });
      return;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (chrome as any).runtime.sendMessage(
      { type: "SIMPL_DAPP_GET_PENDING", id: approvalId },
      (response: { ok: boolean; pending?: PendingData; error?: string } | null) => {
        if (!response?.ok) {
          setState({ status: "error", message: response?.error ?? t("approval.requestNotFound") });
          return;
        }
        const pending = response.pending!;
        // A first Solana or TON connection may still have to derive its address.
        if (
          !pending.address &&
          pending.kind !== "solana_connect" &&
          pending.kind !== "ton_connect"
        ) {
          setState({ status: "locked" });
          return;
        }
        setState({ status: "ready", data: pending });
        if (pending.tonMayBePurchase) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (chrome as any).runtime.sendMessage(
            { type: "SIMPL_DAPP_TON_PURCHASE", id: approvalId },
            (res: { ok: boolean; purchase?: TonPurchase } | null) => {
              setTonPurchase(res?.purchase ?? null);
            },
          );
        }
        if (pending.kind !== "solana_sign") return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (chrome as any).runtime.sendMessage(
          { type: "SIMPL_DAPP_SOLANA_PREVIEW", id: approvalId },
          (res: { ok: boolean; preview?: SolanaTransactionPreview } | null) => {
            setSolanaPreview(
              res?.preview ?? { status: "unavailable", changes: [], risks: [], programs: [] },
            );
          },
        );
      },
    );
  }, [approvalId]);

  function reject() {
    setWorking(true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (chrome as any).runtime.sendMessage(
      { type: "SIMPL_DAPP_REJECT", id: approvalId },
      () => { window.close(); },
    );
  }

  function approve() {
    if (state.status !== "ready" || finished) return;
    setWorking(true);
    setErrorMsg("");
    const needsPassword = state.data.kind === "personal_sign" || state.data.kind === "typed_data" || state.data.kind === "transaction" || state.data.kind === "tron_sign" || state.data.kind === "solana_sign" || state.data.kind === "solana_connect" || state.data.kind === "ton_connect" || state.data.kind === "ton_send";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (chrome as any).runtime.sendMessage(
      {
        type: "SIMPL_DAPP_APPROVE",
        id: approvalId,
        ...(needsPassword ? { password } : {}),
      },
      (response: { ok: boolean; error?: string; final?: boolean; reason?: string } | null) => {
        if (response?.ok) {
          window.close();
        } else {
          setWorking(false);
          setFinished(Boolean(response?.final));
          setErrorMsg(
            response?.reason === "accountChanged"
              ? t("approval.accountChanged")
              : (response?.error ?? t("approval.actionFailed")),
          );
        }
      },
    );
  }

  // ── Loading ──

  if (state.status === "loading") {
    return (
      <Shell>
        <div style={{
          flex: 1,
          display: "flex", alignItems: "center", justifyContent: "center",
        }}>
          <span style={{ color: C.fgMuted, fontSize: 14 }}>{t("common.loading")}</span>
        </div>
      </Shell>
    );
  }

  // ── Error ──

  if (state.status === "error") {
    return (
      <Shell>
        <div style={{
          flex: 1,
          display: "flex", flexDirection: "column",
          alignItems: "center", justifyContent: "center",
          gap: 12, padding: 24,
        }}>
          <TriangleAlert size={28} strokeWidth={1.6} color={C.warnText} aria-hidden="true" />
          <p style={{ color: C.fgMuted, fontSize: 14, textAlign: "center", margin: 0 }}>
            {state.message}
          </p>
          <button
            type="button"
            onClick={() => window.close()}
            style={{
              marginTop: 8, height: 40, padding: "0 20px",
              borderRadius: "var(--radius-card)", border: `1px solid ${C.cardBorder}`,
              background: C.cardBg, color: C.fg,
              fontSize: 14, fontWeight: 600, cursor: "pointer",
            }}
          >
            {t("common.close")}
          </button>
        </div>
      </Shell>
    );
  }

  // ── Locked ──

  if (state.status === "locked") {
    return (
      <Shell>
        <div style={{
          flex: 1,
          display: "flex", flexDirection: "column",
          alignItems: "center", justifyContent: "center",
          gap: 16, padding: 24,
        }}>
          <LockKeyhole size={28} strokeWidth={1.6} color={C.fgMuted} aria-hidden="true" />
          <p style={{ fontWeight: 600, fontSize: 17, margin: 0, letterSpacing: "-0.02em" }}>
            {t("approval.walletLockedTitle")}
          </p>
          <p style={{ color: C.fgMuted, fontSize: 13, textAlign: "center", margin: 0, lineHeight: "19px" }}>
            {t("approval.walletLockedBody")}
          </p>
          <div style={{ display: "flex", gap: 10, marginTop: 4 }}>
            <button
              type="button"
              onClick={() => {
                // Open the wallet so the user can unlock / finish setup, then
                // retry the dApp action. This request stays pending; it is NOT
                // auto-approved, and closing this window rejects it safely.
                try {
                  window.open(chrome.runtime.getURL("popup.html"), "_blank");
                } catch {
                  /* fall back to close */
                }
              }}
              style={{
                height: 46, padding: "0 24px",
                borderRadius: "var(--radius-card)", border: "none",
                background: C.fg, color: C.cardBg,
                fontSize: 15, fontWeight: 600, cursor: "pointer",
              }}
            >
              {t("approval.openWalletToUnlock")}
            </button>
            <button
              type="button"
              onClick={reject}
              style={{
                height: 46, padding: "0 24px",
                borderRadius: "var(--radius-card)", border: `1px solid ${C.cardBorder}`,
                background: C.cardBg, color: C.fg,
                fontSize: 15, fontWeight: 600, cursor: "pointer",
              }}
            >
              {t("common.close")}
            </button>
          </div>
        </div>
      </Shell>
    );
  }

  // ── Ready ──

  const { data } = state;
  const domain = safeHostname(data.origin);
  const kind = data.kind ?? "connect";

  // ── personal_sign ──

  if (kind === "personal_sign") {
    return (
      <Shell>
        <ApprovalHeader title={t("approval.signMessage")} onClose={reject} disabled={working} />
        <ScrollSection>
          <RequestIntro
            icon={PenLine}
            text={t("approval.signMessageDesc", { domain })}
          />

          <ApprovalCard>
            <AccountRow address={data.address!} />
            <PreviewBox title={t("approval.messagePreview")}>
              <MonoPre text={data.displayMessage ?? ""} />
            </PreviewBox>
          </ApprovalCard>

          <SigningWarning />

          <div className="appr-form">
            <PasswordInput
              value={password}
              onChange={setPassword}
              onEnter={password.trim() ? approve : undefined}
              disabled={working}
            />
            {errorMsg && <ErrorLine message={errorMsg} />}
          </div>

          <OriginNotice domain={domain} method="personal_sign" />
        </ScrollSection>
        <ApprovalFooter
          primaryLabel={t("approval.sign")}
          onPrimary={approve}
          onReject={reject}
          working={working}
          primaryDisabled={finished || !password.trim()}
        />
      </Shell>
    );
  }

  // ── typed_data ──

  if (kind === "typed_data") {
    const td = data.typedDataDisplay ?? {};
    const permission = data.tokenPermission ?? null;
    const canSign =
      Boolean(password.trim()) && !finished && (!permission?.needsConsent || riskAccepted);
    return (
      <Shell>
        <ApprovalHeader title={t(permission ? "approval.signPermission" : "approval.signTypedData")} onClose={reject} disabled={working} />
        <ScrollSection>
          <RequestIntro
            icon={permission ? KeyRound : PenLine}
            text={t(permission ? "approval.spendPermissionDesc" : "approval.signTypedDataDesc", { domain })}
          />

          <ApprovalCard>
            {permission ? <TokenPermissionRows permission={permission} /> : null}
            <AccountRow address={data.address!} />

            {(td.domainName || td.primaryType || td.verifyingContract) && (
              <PreviewBox title={t("approval.details")}>
                <div style={{ display: "grid", gap: 8 }}>
                  {td.domainName && (
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                      <span style={{ color: C.fgMuted }}>{t("approval.app")}</span>
                      <span style={{ fontWeight: 600 }}>{td.domainName}</span>
                    </div>
                  )}
                  {td.primaryType && (
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                      <span style={{ color: C.fgMuted }}>{t("common.type")}</span>
                      <span style={{ fontWeight: 600 }}>{td.primaryType}</span>
                    </div>
                  )}
                  {td.verifyingContract && (
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                      <span style={{ color: C.fgMuted }}>{t("common.contract")}</span>
                      <span style={{ fontFamily: C.monoFont, fontSize: 12 }}>
                        {shortAddress(td.verifyingContract)}
                      </span>
                    </div>
                  )}
                </div>
              </PreviewBox>
            )}

            {td.messageJson && (
              <PreviewBox title={t("approval.dataPreview")}>
                <MonoPre text={td.messageJson} />
              </PreviewBox>
            )}
          </ApprovalCard>

          {permission ? <TokenPermissionRisks permission={permission} /> : <SigningWarning typedData />}

          <div className="appr-form">
            {permission?.needsConsent ? (
              <RiskConsent checked={riskAccepted} disabled={working} onChange={setRiskAccepted} />
            ) : null}
            <PasswordInput
              value={password}
              onChange={setPassword}
              onEnter={canSign ? approve : undefined}
              disabled={working}
            />
            {errorMsg && <ErrorLine message={errorMsg} />}
          </div>

          <OriginNotice domain={domain} method="eth_signTypedData_v4" />
        </ScrollSection>
        <ApprovalFooter
          primaryLabel={t("approval.sign")}
          onPrimary={approve}
          onReject={reject}
          working={working}
          primaryDisabled={!canSign}
        />
      </Shell>
    );
  }

  // ── transaction ──

  if (kind === "transaction") {
    const tx = data.transaction;
    const permission = data.tokenPermission ?? null;
    const nftTransfer = permission ? null : readNftTransfer(tx?.data);
    const canConfirm =
      Boolean(password.trim()) && !finished && (!permission?.needsConsent || riskAccepted);
    const symbol = tx?.nativeCurrencySymbol ?? "ETH";
    const hasData = !permission && tx?.data && tx.data !== "0x" && tx.data.length > 2;

    const title = permission ? t("approval.approveTokenSpending") : t("approval.confirmTransaction");

    return (
      <Shell>
        <ApprovalHeader title={title} onClose={reject} disabled={working} />
        <ScrollSection>
          <RequestIntro
            icon={permission ? KeyRound : ArrowUpRight}
            text={permission ? t("approval.spendPermissionDesc", { domain }) : t("approval.transactionDesc", { domain }) }
          />

          <ApprovalCard>
            {permission ? <TokenPermissionRows permission={permission} /> : null}
            {nftTransfer ? (
              <ChangeRows
                rows={[
                  {
                    label: t("nft.youSend"),
                    value: `NFT #${nftTransfer.tokenId}${nftTransfer.quantity === "1" ? "" : ` × ${nftTransfer.quantity}`}`,
                  },
                  { label: t("send.recipientAddress"), value: nftTransfer.recipient },
                ]}
              />
            ) : null}
            <AccountRow address={data.address!} />

            {permission ? (
              tx && !isZeroHex(tx.value) ? (
                <ChangeRows rows={[{ label: t("common.value"), value: formatHexEth(tx.value, symbol) }]} />
              ) : null
            ) : (
              <PreviewBox title={t("approval.transactionDetails")}>
                <div style={{ display: "grid", gap: 8 }}>
                  {tx && (
                    <>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8, fontSize: 13 }}>
                        <span style={{ color: C.fgMuted, flexShrink: 0 }}>{t(nftTransfer ? "nft.contract" : "common.to")}</span>
                        <span style={{ fontWeight: 600, fontFamily: C.monoFont, fontSize: 12, textAlign: "right", wordBreak: "break-all" }}>
                          {tx.to}
                        </span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                        <span style={{ color: C.fgMuted }}>{t("common.network")}</span>
                        <span style={{ fontWeight: 600 }}>{tx.networkName}</span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                        <span style={{ color: C.fgMuted }}>{t("common.value")}</span>
                        <span style={{ fontWeight: 600 }}>{formatHexEth(tx.value, symbol)}</span>
                      </div>
                    </>
                  )}
                </div>
              </PreviewBox>
            )}

            {hasData && tx?.data && (
              <PreviewBox title={t("approval.contractData")}>
                <div style={{ display: "grid", gap: 6 }}>
                  <div style={{ fontSize: 12, color: C.fgMuted }}>
                    {t("approval.function")} <span style={{ fontFamily: C.monoFont, color: C.fg }}>{tx.data.slice(0, 10)}</span>
                  </div>
                  <MonoPre text={tx.data.length > 200 ? `${tx.data.slice(0, 200)}…` : tx.data} />
                </div>
              </PreviewBox>
            )}
          </ApprovalCard>

          {permission ? <TokenPermissionRisks permission={permission} /> : null}
          {permission?.needsConsent || permission?.kind === "revoke" ? null : <TransactionWarning />}

          <div className="appr-form">
            {permission?.needsConsent ? (
              <RiskConsent checked={riskAccepted} disabled={working} onChange={setRiskAccepted} />
            ) : null}
            <PasswordInput
              value={password}
              onChange={setPassword}
              onEnter={canConfirm ? approve : undefined}
              disabled={working}
            />
            {errorMsg && <ErrorLine message={errorMsg} />}
          </div>

          <OriginNotice domain={domain} method="eth_sendTransaction" />
        </ScrollSection>
        <ApprovalFooter
          primaryLabel={permission ? t("approval.approve") : t("approval.confirm")}
          onPrimary={approve}
          onReject={reject}
          working={working}
          primaryDisabled={!canConfirm}
        />
      </Shell>
    );
  }

  // ── switch_chain ──

  if (kind === "switch_chain") {
    const sc = data.switchChain;
    return (
      <Shell>
        <ApprovalHeader title={t("approval.switchNetwork")} onClose={reject} disabled={working} />
        <ScrollSection>
          <RequestIntro
            icon={Network}
            text={t("approval.switchNetworkDesc", { domain })}
          />

          <ApprovalCard>
            {sc ? (
              <ChangeRows
                rows={[
                  { label: t("approval.currentNetwork"), value: sc.currentChainName },
                  { label: t("approval.requestedNetwork"), value: sc.requestedChainName },
                ]}
              />
            ) : null}

            <div style={{
              borderRadius: "var(--radius-card)",
              border: "1px solid var(--warn)",
              color: C.fg,
              padding: "10px 12px",
              fontSize: 12, lineHeight: "17px", fontWeight: 500,
            }}>
              {t("approval.switchNetworkWarning")}
            </div>
          </ApprovalCard>

          <OriginNotice domain={domain} method="wallet_switchEthereumChain" />

          {errorMsg && <ErrorLine message={errorMsg} />}
        </ScrollSection>
        <ApprovalFooter
          primaryLabel={t("approval.switch")}
          onPrimary={approve}
          onReject={reject}
          working={working}
          primaryDisabled={finished}
        />
      </Shell>
    );
  }

  // ── switch_account ──

  if (kind === "switch_account") {
    const sa = data.switchAccount;
    return (
      <Shell>
        <ApprovalHeader title={t("approval.switchAccount")} onClose={reject} disabled={working} />
        <ScrollSection>
          <RequestIntro
            icon={UserRound}
            text={t("approval.switchAccountDesc", { domain })}
          />

          <ApprovalCard>
            {sa ? (
              <ChangeRows
                rows={[
                  {
                    label: t("approval.currentAccount"),
                    value: sa.currentAccountLabel,
                    address: sa.currentAccountAddress,
                  },
                  {
                    label: t("approval.requestedAccount"),
                    value: sa.requestedAccountLabel,
                    address: sa.requestedAccountAddress,
                  },
                ]}
              />
            ) : null}

            <div style={{
              borderRadius: "var(--radius-card)",
              border: "1px solid var(--warn)",
              color: C.fg,
              padding: "10px 12px",
              fontSize: 12, lineHeight: "17px", fontWeight: 500,
            }}>
              {t("approval.switchAccountWarning")}
            </div>
          </ApprovalCard>

          <OriginNotice domain={domain} method="simpl_switchAccount" />

          {errorMsg && <ErrorLine message={errorMsg} />}
        </ScrollSection>
        <ApprovalFooter
          primaryLabel={t("approval.switch")}
          onPrimary={approve}
          onReject={reject}
          working={working}
          primaryDisabled={finished}
        />
      </Shell>
    );
  }

  // ── tron_connect ──

  if (kind === "tron_connect") {
    return (
      <Shell>
        <ApprovalHeader title={t("approval.connectWallet")} onClose={reject} disabled={working} />
        <ScrollSection>
          <RequestIntro
            icon={Globe}
            title={domain}
            text={t("approval.tronConnectDesc")}
          />

          <ApprovalCard>
            <AccountRow address={data.address!} />

            <div style={{
              border: `1px solid ${C.previewBorder}`,
              borderRadius: "var(--radius-card)", background: C.previewBg, padding: 14,
              display: "grid", gap: 10,
            }}>
              <div style={{ fontSize: 13, fontWeight: 600, letterSpacing: "-0.01em" }}>
                {t("common.network")}
              </div>
              <div style={{ fontSize: 13, color: C.fgMuted }}>
                {data.network ?? "TRON Mainnet"}
              </div>
            </div>

            <div style={{
              border: `1px solid ${C.previewBorder}`,
              borderRadius: "var(--radius-card)", background: C.previewBg, padding: 14,
              display: "grid", gap: 10,
            }}>
              <div style={{ fontSize: 13, fontWeight: 600, letterSpacing: "-0.01em" }}>
                {t("approval.permissions")}
              </div>
              <div style={{ display: "grid", gap: 6 }}>
                {(["approval.viewTronAddress", "approval.viewBalance"] as const).map((p) => (
                  <div key={p} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                    <span style={{ color: "var(--secure)", fontSize: 14, fontWeight: 600 }}>✓</span>
                    <span style={{ color: C.fgMuted }}>{t(p)}</span>
                  </div>
                ))}
              </div>
            </div>
          </ApprovalCard>

          <OriginNotice domain={domain} method="tron_requestAccounts" />

          {errorMsg && <ErrorLine message={errorMsg} />}
        </ScrollSection>
        <ApprovalFooter
          primaryLabel={t("approval.connect")}
          onPrimary={approve}
          onReject={reject}
          working={working}
          primaryDisabled={finished}
        />
      </Shell>
    );
  }

  // ── tron_sign ──

  if (kind === "tron_sign") {
    const ttx = data.tronTransaction ?? {};
    return (
      <Shell>
        <ApprovalHeader title={t("approval.signTronTx")} onClose={reject} disabled={working} />
        <ScrollSection>
          <RequestIntro
            icon={FileSignature}
            text={t("approval.tronTxDesc", { domain })}
          />

          <ApprovalCard>
            <AccountRow address={data.address!} />

            <PreviewBox title={t("approval.transaction")}>
              <div style={{ display: "grid", gap: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                  <span style={{ color: C.fgMuted }}>{t("common.network")}</span>
                  <span style={{ fontWeight: 600 }}>{data.network ?? "TRON Mainnet"}</span>
                </div>
                {ttx.contractType && (
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                    <span style={{ color: C.fgMuted }}>{t("common.type")}</span>
                    <span style={{ fontWeight: 600 }}>{ttx.contractType}</span>
                  </div>
                )}
              </div>
            </PreviewBox>

            {ttx.json && (
              <PreviewBox title={t("approval.rawTransaction")}>
                <MonoPre text={ttx.json} />
              </PreviewBox>
            )}
          </ApprovalCard>

          <TransactionWarning />

          <div className="appr-form">
            <PasswordInput
              value={password}
              onChange={setPassword}
              onEnter={password.trim() ? approve : undefined}
              disabled={working}
            />
            {errorMsg && <ErrorLine message={errorMsg} />}
          </div>

          <OriginNotice domain={domain} method="tron_signTransaction" />
        </ScrollSection>
        <ApprovalFooter
          primaryLabel={t("approval.sign")}
          onPrimary={approve}
          onReject={reject}
          working={working}
          primaryDisabled={finished || !password.trim()}
        />
      </Shell>
    );
  }

  // ── solana_connect ──

  if (kind === "solana_connect") {
    const needsPassword = !data.address;
    return (
      <Shell>
        <ApprovalHeader title={t("approval.connectWallet")} onClose={reject} disabled={working} />
        <ScrollSection>
          <RequestIntro icon={Globe} title={domain} text={t("approval.solanaConnectDesc")} />

          <ApprovalCard>
            {data.address ? <AccountRow address={data.address} /> : null}
            <ChangeRows rows={[{ label: t("common.network"), value: data.network ?? "Solana" }]} />
            <PreviewBox title={t("approval.permissions")}>
              <div style={{ display: "grid", gap: 6 }}>
                {(["approval.viewSolanaAddress", "approval.solanaAskSign"] as const).map((p) => (
                  <div key={p} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                    <span style={{ color: "var(--secure)", fontSize: 14, fontWeight: 600 }}>✓</span>
                    <span style={{ color: C.fgMuted }}>{t(p)}</span>
                  </div>
                ))}
              </div>
            </PreviewBox>
          </ApprovalCard>

          <div className="appr-form">
            {needsPassword ? (
              <>
                <p className="appr-hint">{t("approval.solanaFirstUse")}</p>
                <PasswordInput
                  value={password}
                  onChange={setPassword}
                  onEnter={password.trim() ? approve : undefined}
                  disabled={working}
                />
              </>
            ) : null}
            {errorMsg && <ErrorLine message={errorMsg} />}
          </div>

          <OriginNotice domain={domain} method="solana_requestAccounts" />
        </ScrollSection>
        <ApprovalFooter
          primaryLabel={t("approval.connect")}
          onPrimary={approve}
          onReject={reject}
          working={working}
          primaryDisabled={needsPassword && !password.trim()}
        />
      </Shell>
    );
  }

  // ── solana_sign ──

  if (kind === "solana_sign") {
    const risks = solanaPreview?.risks ?? [];
    // Unknown amounts and handed-over control need one more deliberate step.
    const needsConsent =
      solanaPreview !== null && (solanaPreview.status !== "ok" || risks.length > 0);
    const canSign =
      solanaPreview !== null && (!needsConsent || riskAccepted) && Boolean(password.trim()) && !finished;
    return (
      <Shell>
        <ApprovalHeader title={t("approval.signSolanaTx")} onClose={reject} disabled={working} />
        <ScrollSection>
          <RequestIntro icon={FileSignature} text={t("approval.solanaTxDesc", { domain })} />

          <ApprovalCard>
            <SolanaChanges preview={solanaPreview} />
            <AccountRow address={data.address!} />
            <ChangeRows
              rows={[
                { label: t("common.network"), value: data.network ?? "Solana" },
                ...(solanaPreview?.programs.length
                  ? [{ label: t("approval.solanaPrograms"), value: solanaPreview.programs.join(", ") }]
                  : []),
              ]}
            />
          </ApprovalCard>

          {risks.map((risk) => (
            <p key={risk} className="appr-risk" role="alert">
              {t(SOLANA_RISK_TEXT[risk])}
            </p>
          ))}

          {solanaPreview?.status === "ok" ? (
            <p className="appr-hint">{t("approval.solanaEstimate")}</p>
          ) : null}

          <div className="appr-form">
            {needsConsent ? (
              <RiskConsent checked={riskAccepted} disabled={working} onChange={setRiskAccepted} />
            ) : null}
            <PasswordInput
              value={password}
              onChange={setPassword}
              onEnter={canSign ? approve : undefined}
              disabled={working}
            />
            {errorMsg && <ErrorLine message={errorMsg} />}
          </div>

          <OriginNotice domain={domain} method="solana_signTransaction" />
        </ScrollSection>
        <ApprovalFooter
          primaryLabel={t("approval.sign")}
          onPrimary={approve}
          onReject={reject}
          working={working}
          primaryDisabled={!canSign}
        />
      </Shell>
    );
  }

  // ── ton_connect ──

  if (kind === "ton_connect") {
    return (
      <Shell>
        <ApprovalHeader title={t("approval.connectWallet")} onClose={reject} disabled={working} />
        <ScrollSection>
          <RequestIntro icon={Globe} title={domain} text={t("approval.tonConnectDesc")} />

          <ApprovalCard>
            {data.address ? <AccountRow address={data.address} /> : null}
            <ChangeRows rows={[{ label: t("common.network"), value: data.network ?? "TON" }]} />
            <PreviewBox title={t("approval.permissions")}>
              <div style={{ display: "grid", gap: 6 }}>
                {[
                  t("approval.viewTonAddress"),
                  t("approval.tonAskSend"),
                  ...(data.tonProofDomain
                    ? [t("approval.tonProof", { domain: data.tonProofDomain })]
                    : []),
                ].map((text) => (
                  <div key={text} style={{ display: "flex", alignItems: "baseline", gap: 8, fontSize: 13 }}>
                    <span style={{ color: "var(--secure)", fontSize: 14, fontWeight: 600 }}>✓</span>
                    <span style={{ color: C.fgMuted }}>{text}</span>
                  </div>
                ))}
              </div>
            </PreviewBox>
          </ApprovalCard>

          <div className="appr-form">
            <p className="appr-hint">{t("approval.tonConnectPassword")}</p>
            <PasswordInput
              value={password}
              onChange={setPassword}
              onEnter={password.trim() ? approve : undefined}
              disabled={working}
            />
            {errorMsg && <ErrorLine message={errorMsg} />}
          </div>

          <OriginNotice domain={domain} method="TON Connect" />
        </ScrollSection>
        <ApprovalFooter
          primaryLabel={t("approval.connect")}
          onPrimary={approve}
          onReject={reject}
          working={working}
          primaryDisabled={finished || !password.trim()}
        />
      </Shell>
    );
  }

  // ── ton_send ──

  if (kind === "ton_send" && data.tonTransaction) {
    const { outgoing, actions, risks } = data.tonTransaction;
    const checkingPurchase = Boolean(data.tonMayBePurchase) && tonPurchase === undefined;
    const purchase = tonPurchase?.status === "open" ? tonPurchase : null;
    // The contract would return this payment, so there is nothing to confirm.
    const purchaseProblem =
      tonPurchase?.status === "closed"
        ? t("approval.tonBuyClosed")
        : tonPurchase?.status === "priceChanged"
          ? t("approval.tonBuyPriceChanged", { price: tonPurchase.price })
          : null;
    const canSend =
      (risks.length === 0 || riskAccepted) &&
      Boolean(password.trim()) &&
      !finished &&
      !checkingPurchase &&
      !purchaseProblem;
    return (
      <Shell>
        <ApprovalHeader
          title={t(purchase ? "approval.tonBuyTitle" : "approval.sendTonTx")}
          onClose={reject}
          disabled={working}
        />
        <ScrollSection>
          <RequestIntro
            icon={ArrowUpRight}
            text={t(purchase ? "approval.tonBuyDesc" : "approval.tonTxDesc", { domain })}
          />

          <ApprovalCard>
            <dl className="appr-rows appr-rows--amounts">
              {outgoing.map((item) => (
                <div key={item.symbol}>
                  <dt>{t("approval.solanaOut")}</dt>
                  <dd>
                    −{item.amount} {item.symbol}
                  </dd>
                </div>
              ))}
            </dl>
            {purchase ? (
              <TonPurchaseRows purchase={purchase} contract={actions[0]!.recipient} />
            ) : (
              actions.map((action, index) => <TonActionRows key={index} action={action} />)
            )}
            <AccountRow address={data.address!} />
            <ChangeRows rows={[{ label: t("common.network"), value: data.network ?? "TON" }]} />
          </ApprovalCard>

          {checkingPurchase ? (
            <p className="appr-hint" role="status">{t("approval.tonBuyChecking")}</p>
          ) : null}
          {purchaseProblem ? (
            <p className="appr-risk" role="alert">{purchaseProblem}</p>
          ) : null}

          {risks.map((risk) => (
            <p key={risk} className="appr-risk" role="alert">
              {t(TON_RISK_TEXT[risk])}
            </p>
          ))}

          {actions.some((action) => action.kind !== "transfer") ? (
            <p className="appr-hint">{t("approval.tonCallHint")}</p>
          ) : null}
          <p className="appr-hint">{t(purchase ? "approval.tonBuyHint" : "approval.tonFeeHint")}</p>

          <div className="appr-form">
            {risks.length > 0 ? (
              <RiskConsent checked={riskAccepted} disabled={working} onChange={setRiskAccepted} />
            ) : null}
            <PasswordInput
              value={password}
              onChange={setPassword}
              onEnter={canSend ? approve : undefined}
              disabled={working || finished}
            />
            {working ? (
              <p className="appr-hint" role="status">{t("approval.tonSending")}</p>
            ) : null}
            {errorMsg && <ErrorLine message={errorMsg} />}
          </div>

          <OriginNotice domain={domain} method="TON Connect" />
        </ScrollSection>
        <ApprovalFooter
          primaryLabel={t("approval.confirm")}
          onPrimary={approve}
          onReject={reject}
          working={working}
          primaryDisabled={!canSend}
        />
      </Shell>
    );
  }

  // ── connect (default) ──

  return (
    <Shell>
      <ApprovalHeader title={t("approval.connectWallet")} onClose={reject} disabled={working} />
      <ScrollSection>
        <RequestIntro
          icon={Globe}
          title={domain}
          text={t("approval.connectDesc")}
        />

        <ApprovalCard>
          <AccountRow address={data.address!} />

          <div style={{
            border: `1px solid ${C.previewBorder}`,
            borderRadius: "var(--radius-card)",
            background: C.previewBg,
            padding: 14,
            display: "grid", gap: 10,
          }}>
            <div style={{ fontSize: 13, fontWeight: 600, letterSpacing: "-0.01em" }}>
              {t("common.network")}
            </div>
            <div style={{ fontSize: 13, color: C.fgMuted }}>
              {chainLabel(data.chainId)}
            </div>
          </div>

          <div style={{
            border: `1px solid ${C.previewBorder}`,
            borderRadius: "var(--radius-card)",
            background: C.previewBg,
            padding: 14,
            display: "grid", gap: 10,
          }}>
            <div style={{ fontSize: 13, fontWeight: 600, letterSpacing: "-0.01em" }}>
              {t("approval.permissions")}
            </div>
            <div style={{ display: "grid", gap: 6 }}>
              {(["approval.viewAddress", "approval.viewBalance"] as const).map((p) => (
                <div key={p} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                  <span style={{ color: "var(--secure)", fontSize: 14, fontWeight: 600 }}>✓</span>
                  <span style={{ color: C.fgMuted }}>{t(p)}</span>
                </div>
              ))}
            </div>
          </div>
        </ApprovalCard>

        <OriginNotice domain={domain} method="eth_requestAccounts" />

        {errorMsg && <ErrorLine message={errorMsg} />}
      </ScrollSection>
      <ApprovalFooter
        primaryLabel={t("approval.connect")}
        onPrimary={approve}
        onReject={reject}
        working={working}
        primaryDisabled={finished}
      />
    </Shell>
  );
}
