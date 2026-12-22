// src/popup/routes/TransactionHistoryPage.tsx

import { useState } from "react";
import type { WalletAccount } from "../../core/accounts/account.types";
import type { WalletState } from "../../core/storage/storage.types";
import "./TransactionHistoryPage.css";
import {
  transactionHistoryService,
  type TransactionHistoryItem,
} from "../../core/transactions/transaction-history.service";
import { ActivityList, useActivity } from "../components/ActivityList";
import { useTranslation } from "../../i18n";

type TransactionHistoryPageProps = {
  selectedAccount: WalletAccount | null;
  walletState: WalletState;
  onBack: () => void;
  onViewTransaction: (item: TransactionHistoryItem) => void;
};

// ── Icons ──────────────────────────────────────────────────────────

function BackIcon() {
  return <span style={{ fontSize: 22, lineHeight: 1 }}>‹</span>;
}

function RefreshIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="17"
      height="17"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 12a8 8 0 1 0 2.3-5.7" />
      <path d="M4 5v5h5" />
    </svg>
  );
}

function ClockEmptyIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
    >
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v5l3 2" />
    </svg>
  );
}

// ── Main page ──────────────────────────────────────────────────────

export function TransactionHistoryPage({
  selectedAccount,
  walletState,
  onBack,
  onViewTransaction,
}: TransactionHistoryPageProps) {
  const { t } = useTranslation();
  const { items, refresh } = useActivity(selectedAccount, walletState);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  function executeClearHistory() {
    if (!selectedAccount) {
      setConfirmClearOpen(false);
      return;
    }
    const bitcoinAddresses =
      "bitcoinAddresses" in selectedAccount && selectedAccount.bitcoinAddresses
        ? Object.values(selectedAccount.bitcoinAddresses).flatMap((pair) => [
            pair.receive,
            pair.change,
          ])
        : [];

    transactionHistoryService.clearByAddresses([
      selectedAccount.address,
      "tronAddress" in selectedAccount ? selectedAccount.tronAddress : null,
      "solanaAddress" in selectedAccount ? selectedAccount.solanaAddress : null,
      ...bitcoinAddresses,
    ]);
    setConfirmClearOpen(false);
    void refresh();
  }

  return (
    <div className="ext-popup" data-screen-label="09 Activity">
      {/* Header */}
      <div className="bar-top">
        <button
          className="icbtn"
          type="button"
          onClick={onBack}
          aria-label={t("common.back")}
        >
          <BackIcon />
        </button>
        <div style={{ fontSize: 13, fontWeight: 650, color: "var(--ink-1)" }}>
          {t("activity.title")}
        </div>
        <span style={{ flex: 1 }} />
        <button
          className="icbtn"
          type="button"
          onClick={() => void refresh()}
          aria-label={t("common.refresh")}
        >
          <RefreshIcon />
        </button>
      </div>

      {/* Body */}
      <div className="screen-body">
        <div className="activity-intro">
          <div className="activity-intro-title">
            {t("activity.transactionHistory")}
          </div>
          <div className="activity-intro-subtitle">
            {t("activity.subtitle")}
          </div>
        </div>

        {items.length === 0 ? (
          <div className="activity-empty">
            <div className="activity-empty-icon">
              <ClockEmptyIcon />
            </div>
            <div className="activity-empty-title">{t("activity.emptyTitle")}</div>
            <div className="activity-empty-text">
              {t("activity.emptyBody")}
            </div>
            <button
              type="button"
              className="btn secondary lg"
              onClick={onBack}
            >
              {t("common.backToWallet")}
            </button>
          </div>
        ) : (
          <>
            <ActivityList items={items} onViewTransaction={onViewTransaction} />

            <button
              type="button"
              className="btn secondary lg full"
              onClick={() => setConfirmClearOpen(true)}
              style={{ marginTop: 16 }}
            >
              {t("activity.clearHistory")}
            </button>
          </>
        )}
      </div>

      {/* Confirm clear */}
      {confirmClearOpen ? (
        <div
          role="presentation"
          onClick={() => setConfirmClearOpen(false)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 80,
            display: "grid",
            alignItems: "end",
            background: "rgba(0, 0, 0, 0.24)",
            padding: "0 12px 16px",
            boxSizing: "border-box",
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-label={t("activity.clearConfirmLabel")}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                border: "1px solid var(--line)",
                borderRadius: 24,
                background: "var(--bg-surface)",
                boxShadow: "0 24px 80px rgba(0, 0, 0, 0.18)",
                padding: 18,
              }}
            >
              <div
                style={{
                  fontSize: 18,
                  fontWeight: 850,
                  letterSpacing: "-0.02em",
                  color: "var(--ink-1)",
                }}
              >
                {t("activity.clearConfirmTitle")}
              </div>
              <p
                style={{
                  margin: "8px 0 0",
                  color: "var(--ink-3)",
                  fontSize: 13,
                  lineHeight: 1.5,
                }}
              >
                This removes local transaction history for the selected account.
                On-chain transactions will still be visible in explorers.
              </p>
              <div style={{ display: "grid", gap: 10, marginTop: 18 }}>
                <button
                  type="button"
                  className="btn primary lg full"
                  onClick={executeClearHistory}
                  style={{ background: "var(--danger)", borderColor: "var(--danger)" }}
                >
                  {t("activity.clearConfirm")}
                </button>
                <button
                  type="button"
                  className="btn secondary lg full"
                  onClick={() => setConfirmClearOpen(false)}
                >
                  {t("common.cancel")}
                </button>
              </div>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}

export default TransactionHistoryPage;
