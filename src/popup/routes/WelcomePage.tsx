// src/popup/routes/WelcomePage.tsx

import { useState } from "react";

import { SimplLogo } from "../../ui/components/SimplLogo";
import { useTranslation } from "../../i18n";
import { PreferencesSheet } from "../components/PreferencesSheet";

type WelcomePageProps = {
  onCreateWallet: () => void;
  onImportWallet: () => void;
  onAddWatchWallet: () => void;
};

function GearIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

export function WelcomePage({
  onCreateWallet,
  onImportWallet,
  onAddWatchWallet,
}: WelcomePageProps) {
  const { t } = useTranslation();
  const [prefsOpen, setPrefsOpen] = useState(false);

  return (
    <div className="ext-popup" data-screen-label="01 Welcome">
      <div className="bar-top">
        <SimplLogo />

        <span style={{ flex: 1 }} />

        <button
          type="button"
          className="onboarding-prefs-btn"
          onClick={() => setPrefsOpen(true)}
          aria-haspopup="dialog"
        >
          <GearIcon />
          <span>{t("welcome.preferences")}</span>
        </button>
      </div>

      <div className="screen-body welcome">
        {/* The brand mark, cropped by the window edge. Decorative. */}
        <svg className="welcome__mark" viewBox="0 0 200 224" preserveAspectRatio="xMaxYMin meet" aria-hidden="true">
          <path d="M20 224 124 0M104 224 208 0" />
        </svg>

        <section className="welcome__text">
          <h1>
            {t("welcome.titleLine1")} {t("welcome.titleLine2")} {t("welcome.titleLine3")}
          </h1>
          <p>{t("welcome.localFirstBody")}</p>
        </section>

        <section className="welcome__actions">
          <button
            type="button"
            className="btn primary lg full"
            onClick={onCreateWallet}
          >
            {t("welcome.createWallet")}
          </button>
          <button
            type="button"
            className="btn secondary lg full"
            onClick={onImportWallet}
          >
            {t("welcome.importWallet")}
          </button>
          <button
            type="button"
            className="btn ghost full"
            onClick={onAddWatchWallet}
          >
            {t("welcome.watchAddress")}
          </button>
          <p className="welcome__data">
            {t("welcome.dataNote")}{" "}
            <a href="https://getsimpl.io/privacy" target="_blank" rel="noreferrer">
              {t("welcome.privacyPolicy")}
            </a>
          </p>
        </section>
      </div>

      {prefsOpen ? (
        <PreferencesSheet onClose={() => setPrefsOpen(false)} />
      ) : null}
    </div>
  );
}

export default WelcomePage;
