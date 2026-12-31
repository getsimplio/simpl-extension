import { useEffect, useState } from "react";
import type { WalletAccount } from "../../core/accounts/account.types";
import { isMigratedUnknown, parseBackupStatus } from "../../core/security/backup-status";
import { evaluateRiskAction } from "../../core/security/risk-policy";

/** True while a new wallet must save its recovery phrase before sending. */
export function useBackupBlocked(account: WalletAccount): boolean {
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    let current = true;
    void (async () => {
      const stored = await globalThis.chrome?.storage?.local?.get("securitySettings");
      const settings: unknown = stored?.securitySettings;
      const decision = evaluateRiskAction("send", {
        locked: false,
        watchOnly: account.type === "watch",
        secretKind: account.type === "importedMnemonic" ? "mnemonic" : account.type,
        backup: parseBackupStatus(settings),
        backupUnknown: isMigratedUnknown(settings),
      });
      if (current) setBlocked(!decision.allowed && decision.requiredAction === "backup");
    })();
    return () => {
      current = false;
    };
  }, [account.id, account.type]);

  return blocked;
}
