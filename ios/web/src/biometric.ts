// Face ID / Touch ID unlock. Same scheme as in the extension (the wallet password is
// encrypted with a key that only biometrics release), but the key is kept in the
// iPhone's Keychain instead of a WebAuthn credential.
import {
  BiometricError,
  BiometricUnlockService,
  type BiometricEnrollInput,
  type BiometricErrorCode,
} from "../../../src/core/security/biometric-unlock.service";
import { callNative } from "../../../src/core/platform/native-app";
import { t } from "../../../src/i18n";

export * from "../../../src/core/security/biometric-unlock.service";

const CODES: Record<string, BiometricErrorCode> = {
  cancelled: "cancelled",
  unavailable: "unavailable",
};

class NativeBiometricUnlockService extends BiometricUnlockService {
  override async isAvailable(): Promise<boolean> {
    try {
      return (await callNative<string>("biometry.kind")) !== "none";
    } catch {
      return false;
    }
  }

  protected override async createCredential(_input: BiometricEnrollInput) {
    const credentialId = crypto.randomUUID();
    return { credentialId, prfOutput: await this.key("biometry.create", credentialId) };
  }

  protected override async evaluatePrf(
    credentialId: string,
    _salt: BufferSource,
    signal?: AbortSignal,
  ): Promise<BufferSource> {
    const key = await this.key("biometry.read", credentialId);
    if (signal?.aborted) throw new BiometricError("cancelled");
    return key;
  }

  private async key(op: string, id: string): Promise<BufferSource> {
    try {
      const base64 = await callNative<string>(op, { id, reason: t("unlock.title") });
      return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      throw new BiometricError(CODES[code] ?? "failed");
    }
  }
}

export const biometricUnlockService = new NativeBiometricUnlockService();
