// src/popup/routes/ImportWalletPage.tsx

import { Notice } from "../components/Notice";
import { useState } from "react";
import { walletService } from "../../core/wallet/wallet.service";
import { useTranslation } from "../../i18n";

type ImportWalletPageProps = {
  onImported: () => void | Promise<void>;
  onBack: () => void;
};

type ImportStep = "seed" | "password";

function BackIcon() {
  return <span style={{ fontSize: 22, lineHeight: 1 }}>‹</span>;
}

function EyeIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3.5 12s3.2-5.5 8.5-5.5S20.5 12 20.5 12 17.3 17.5 12 17.5 3.5 12 3.5 12z" />
      <circle cx="12" cy="12" r="2.6" />
    </svg>
  );
}

function EyeOffIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 4l16 16" />
      <path d="M9.5 6.9A8 8 0 0 1 12 6.5c5.3 0 8.5 5.5 8.5 5.5a14 14 0 0 1-2.6 3.1" />
      <path d="M14.1 14.1a2.7 2.7 0 0 1-3.8-3.8" />
      <path d="M6.3 8.3C4.5 9.8 3.5 12 3.5 12s3.2 5.5 8.5 5.5c1.2 0 2.3-.3 3.3-.7" />
    </svg>
  );
}

function normalizeSeedPhrase(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function getSeedWords(value: string): string[] {
  const normalized = normalizeSeedPhrase(value);

  if (!normalized) return [];

  return normalized.split(" ").filter(Boolean);
}

function RuleRow({
  valid,
  label,
}: {
  valid: boolean;
  label: string;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        color: valid ? "var(--secure)" : "var(--ink-3)",
        fontSize: 12,
      }}
    >
      <span
        style={{
          width: 18,
          height: 18,
          borderRadius: "var(--radius-small)",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          background: valid ? "var(--secure-soft)" : "var(--bg-sunken)",
          color: valid ? "var(--secure)" : "var(--ink-4)",
          flex: "0 0 18px",
        }}
      >
        {valid ? "✓" : "·"}
      </span>

      <span>{label}</span>
    </div>
  );
}

export function ImportWalletPage({
  onImported,
  onBack,
}: ImportWalletPageProps) {
  const { t } = useTranslation();
  const [step, setStep] = useState<ImportStep>("seed");
  const [seedPhrase, setSeedPhrase] = useState("");
  const [password, setPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const seedWords = getSeedWords(seedPhrase);
  const wordCount = seedWords.length;
  const seedLooksValid = wordCount === 12 || wordCount === 24;

  const passwordLongEnough = password.length >= 8;
  const passwordHasLetter = /[a-zA-Z]/.test(password);
  const passwordHasNumber = /\d/.test(password);
  const passwordLooksValid =
    passwordLongEnough && passwordHasLetter && passwordHasNumber;

  function handleBack() {
    if (step === "password") {
      setStep("seed");
      setError(null);
      return;
    }

    onBack();
  }

  function continueFromSeed() {
    setError(null);

    if (!seedPhrase.trim()) {
      setError(t("import.seedEmpty"));
      return;
    }

    if (!seedLooksValid) {
      setError(t("import.seedInvalidCount"));
      return;
    }

    setSeedPhrase(normalizeSeedPhrase(seedPhrase));
    setStep("password");
  }

  async function importWallet() {
    setError(null);

    if (!seedLooksValid) {
      setStep("seed");
      setError(t("import.seedInvalidCount"));
      return;
    }

    if (!passwordLooksValid) {
      setError(t("import.passwordError"));
      return;
    }

    setImporting(true);

    try {
      await walletService.importWallet({
        mnemonic: normalizeSeedPhrase(seedPhrase),
        password,
      });

      await onImported();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="ext-popup" data-screen-label="03 Import Wallet">
      <div className="bar-top">
        <button className="icbtn" type="button" onClick={handleBack}>
          <BackIcon />
        </button>

        <div
          style={{
            fontSize: 13,
            fontWeight: 600,
            color: "var(--ink-1)",
          }}
        >
          {t("import.title")}
        </div>

        <span style={{ flex: 1 }} />

        <span className="pill">{step === "seed" ? t("import.stepSeed") : t("import.stepPassword")}</span>
      </div>

      <div
        className="screen-body"
        style={{
          display: "grid",
          gap: 16,
        }}
      >
        {step === "seed" ? (
          <>
            <section style={{ paddingTop: 6 }}>
              <div
                className="lbl"
                style={{
                  fontSize: 11,
                  letterSpacing: "0.12em",
                  textTransform: "uppercase",
                  marginBottom: 14,
                }}
              >
                {t("import.restoreLabel")}
              </div>

              <div className="t-h2">
                {t("import.headerImport")}{" "}
                {t("import.headerWallet")}
              </div>

              <p
                style={{
                  margin: "10px 0 0",
                  color: "var(--ink-3)",
                  fontSize: 13,
                  lineHeight: 1.45,
                }}
              >
                {t("import.seedDesc")}
              </p>
            </section>

            {error ? (
              <Notice title={t("import.errorTitle")} tone="danger">
                {error}
              </Notice>
            ) : null}

            <form
              style={{ display: "grid", gap: 12 }}
              onSubmit={(event) => {
                event.preventDefault();
                continueFromSeed();
              }}
            >
              <label style={{ display: "grid", gap: 8 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <span
                    className="lbl"
                    style={{
                      fontSize: 11,
                      letterSpacing: "0.12em",
                      textTransform: "uppercase",
                    }}
                  >
                    {t("import.seedLabel")}
                  </span>

                  <span
                    style={{
                      color: seedLooksValid ? "var(--secure)" : "var(--ink-3)",
                      fontSize: 12,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {t("accounts.wordCount", { count: wordCount })}
                  </span>
                </div>

                <textarea
                  className="input lg"
                  value={seedPhrase}
                  placeholder={t("import.seedPlaceholder")}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => {
                    setSeedPhrase(event.target.value);
                    setError(null);
                  }}
                  style={{
                    minHeight: 128,
                    resize: "none",
                    lineHeight: 1.5,
                    paddingTop: 14,
                  }}
                />
              </label>

              <section
                style={{
                  border: "1px solid var(--line)",
                  borderRadius: "var(--radius-card)",
                  padding: 12,
                  display: "grid",
                  gap: 8,
                }}
              >
                <RuleRow valid={wordCount > 0} label={t("import.phraseEntered")} />
                <RuleRow valid={seedLooksValid} label={t("import.wordCountRule")} />
              </section>

              <Notice title={t("import.passwordNext")} tone="warning">
                {t("import.passwordNextBody")}
              </Notice>

              <button
                className="btn primary lg full"
                type="submit"
                disabled={!seedLooksValid}
              >
                {t("common.continue")}
              </button>
            </form>
          </>
        ) : null}

        {step === "password" ? (
          <>
            <section style={{ paddingTop: 6 }}>
              <div className="t-h2">
                {t("import.headerSet")}{" "}
                {t("import.headerPassword")}
              </div>

              <p
                style={{
                  margin: "10px 0 0",
                  color: "var(--ink-3)",
                  fontSize: 13,
                  lineHeight: 1.45,
                }}
              >
                {t("import.passwordDesc")}
              </p>
            </section>

            {error ? (
              <Notice title={t("import.errorTitle")} tone="danger">
                {error}
              </Notice>
            ) : null}

            <form
              style={{ display: "grid", gap: 12 }}
              onSubmit={(event) => {
                event.preventDefault();
                void importWallet();
              }}
            >
              <label style={{ display: "grid", gap: 8 }}>
                <span
                  className="lbl"
                  style={{
                    fontSize: 11,
                    letterSpacing: "0.12em",
                    textTransform: "uppercase",
                  }}
                >
                  {t("common.walletPassword")}
                </span>

                <div style={{ position: "relative" }}>
                  <input
                    className="input lg"
                    type={passwordVisible ? "text" : "password"}
                    value={password}
                    placeholder={t("import.passwordPlaceholder")}
                    autoComplete="new-password"
                    onChange={(event) => {
                      setPassword(event.target.value);
                      setError(null);
                    }}
                    style={{ paddingRight: 52 }}
                  />

                  <button
                    type="button"
                    onClick={() => setPasswordVisible((value) => !value)}
                    style={{
                      position: "absolute",
                      right: 10,
                      top: "50%",
                      transform: "translateY(-50%)",
                      width: 32,
                      height: 32,
                      border: 0,
                      borderRadius: "var(--radius-control)",
                      background: "transparent",
                      color: "var(--ink-3)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      cursor: "pointer",
                    }}
                    aria-label={passwordVisible ? t("common.hidePassword") : t("common.showPassword")}
                  >
                    {passwordVisible ? <EyeOffIcon /> : <EyeIcon />}
                  </button>
                </div>
              </label>

              <section
                style={{
                  border: "1px solid var(--line)",
                  borderRadius: "var(--radius-card)",
                  padding: 12,
                  display: "grid",
                  gap: 8,
                }}
              >
                <RuleRow valid={passwordLongEnough} label={t("create.rule8")} />
                <RuleRow valid={passwordHasLetter} label={t("create.ruleLetter")} />
                <RuleRow valid={passwordHasNumber} label={t("create.ruleNumber")} />
                <RuleRow valid={seedLooksValid} label={t("import.seedReady")} />
              </section>

              <Notice title={t("import.localEncryption")} tone="success">
                {t("import.localEncryptionBody")}
              </Notice>

              <button
                className="btn primary lg full"
                type="submit"
                disabled={!passwordLooksValid || importing}
              >
                {importing ? t("common.importing") : t("import.importButton")}
              </button>

              <button
                className="btn secondary lg full"
                type="button"
                onClick={() => {
                  setStep("seed");
                  setError(null);
                }}
                disabled={importing}
              >
                {t("import.editSeed")}
              </button>
            </form>
          </>
        ) : null}
      </div>
    </div>
  );
}

export default ImportWalletPage;
