// The link to the iPhone app (ios/), which runs these same screens in a native
// shell. In the browser extension there is no such shell: isNativeApp() is false
// and nothing else here is called.

type NativeShell = { postMessage(message: Record<string, unknown>): Promise<unknown> };

function shell(): NativeShell | undefined {
  return (globalThis as { webkit?: { messageHandlers?: { simpl?: NativeShell } } }).webkit
    ?.messageHandlers?.simpl;
}

export function isNativeApp(): boolean {
  return shell() !== undefined;
}

/** One request to the shell. Rejects with a short error code (see NativeBridge.swift). */
export async function callNative<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
  const target = shell();
  if (!target) throw new Error("unavailable");
  return (await target.postMessage({ ...params, op })) as T;
}

/** Opens the camera. null when the user closed it without a code. */
export async function scanQrAddress(): Promise<string | null> {
  const text = await callNative<string | null>("qr.scan");
  return text === null ? null : addressFromQr(text);
}

/**
 * The address inside a payment QR code: "bitcoin:bc1…?amount=1", "ethereum:0x…@1",
 * "ton://transfer/UQ…", "solana:…", or the bare address. The amount and network in
 * the code are ignored on purpose, the user sets them on the screen. For a token
 * request ("ethereum:<contract>/transfer?address=<recipient>") the first address is the
 * token's contract, so the recipient is taken instead.
 */
export function addressFromQr(text: string): string {
  const value = text.trim();
  const uri = /^(?:bitcoin|ethereum|solana|tron|ton):(?:\/\/)?(?:transfer\/)?(?:pay-)?([^?]*)(?:\?(.*))?$/iu.exec(value);
  if (!uri) return value;
  const [target = "", call] = (uri[1] ?? "").split("/");
  if (call) return new URLSearchParams(uri[2] ?? "").get("address") ?? "";
  return target.split("@")[0] ?? "";
}
