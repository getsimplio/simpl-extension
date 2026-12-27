// What a site's request lets someone else do with the user's tokens: who, which
// tokens, how much, where and until when. Shared by the site approval window and
// the WalletConnect one.

import { getChainById } from "../../core/networks/chain-registry";
import type { TokenGrant, TokenPermission } from "../../core/security/token-permission";
import { getActiveLocale, t } from "../../i18n";

const GRANT_LABEL = {
  allowance: "approval.permissionLimit",
  increase: "approval.permissionIncrease",
  transfer: "approval.permissionTransfer",
  collection: "approval.permissionCollection",
  revoke: "approval.permissionRevoke",
} as const;

function grantValue(kind: TokenPermission["kind"], grant: TokenGrant): string {
  if (kind === "collection") return t("approval.permissionAllNfts");
  if (kind === "revoke") return grant.symbol ?? "NFT";
  const amount = grant.unlimited ? t("approval.unlimited") : grant.amount;
  return grant.symbol ? `${amount} ${grant.symbol}` : amount;
}

export function TokenPermissionRows({ permission }: { permission: TokenPermission }) {
  const { kind, grants, spender, chainId, expiry } = permission;
  return (
    <>
      <dl className="appr-rows appr-rows--amounts">
        {grants.map((grant, index) => (
          <div key={`${grant.token}-${index}`}>
            <dt>{t(GRANT_LABEL[kind])}</dt>
            <dd>
              {grantValue(kind, grant)}
              <span>
                {grant.symbol || kind === "collection" || kind === "revoke"
                  ? null
                  : `${t("approval.solanaUnknownToken")} `}
                {grant.token}
              </span>
            </dd>
          </div>
        ))}
      </dl>
      <dl className="appr-rows">
        <div>
          <dt>{t("approval.permissionWho")}</dt>
          <dd>
            <span>{spender}</span>
          </dd>
        </div>
        <div>
          <dt>{t("common.network")}</dt>
          <dd>
            {chainId === null
              ? t("approval.permissionNoNetwork")
              : (getChainById(chainId)?.name ?? `Chain ${chainId}`)}
          </dd>
        </div>
        {expiry ? (
          <div>
            <dt>
              {t(expiry.of === "permission" ? "approval.permissionEnds" : "approval.signatureEnds")}
            </dt>
            <dd>
              {expiry.at === null
                ? t("approval.permissionNever")
                : new Date(expiry.at * 1000).toLocaleString(getActiveLocale(), {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
            </dd>
          </div>
        ) : null}
      </dl>
    </>
  );
}

export function TokenPermissionRisks({ permission }: { permission: TokenPermission }) {
  const { kind, grants, signed } = permission;
  if (kind === "revoke") {
    return <p className="appr-hint">{t("approval.revokeHint")}</p>;
  }
  const risks = [
    ...(signed
      ? [t(kind === "transfer" ? "approval.riskSignedTransfer" : "approval.riskSignedAllowance")]
      : []),
    ...(kind !== "transfer" && grants.some((grant) => grant.unlimited)
      ? [t("approval.unlimitedWarning")]
      : []),
    ...(kind === "collection" ? [t("approval.riskCollection")] : []),
    ...(kind !== "collection" && grants.some((grant) => !grant.symbol && !grant.unlimited)
      ? [t("approval.riskUnknownToken")]
      : []),
  ];
  return (
    <>
      {risks.map((risk) => (
        <p key={risk} className="appr-risk" role="alert">
          {risk}
        </p>
      ))}
    </>
  );
}

export function RiskConsent({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="appr-consent">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{t("approval.solanaConsent")}</span>
    </label>
  );
}
