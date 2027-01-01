// Entry point of the iPhone app. The browser features the wallet expects are put in
// place first; the wallet's own code loads after that (app.tsx).
import { callNative } from "../../../src/core/platform/native-app";
import { createFetch } from "./http";
import { followTheme, nameBiometrics, quietInputs, swipeBack, useNativeClipboard } from "./phone";
import { createStorage, keepLocalStorage, nativeFile } from "./storage";

async function start(): Promise<void> {
  const storage = await createStorage(nativeFile("wallet"));
  Object.assign(globalThis, { chrome: { storage } });
  globalThis.fetch = createFetch(globalThis.fetch.bind(globalThis));
  await keepLocalStorage(nativeFile("page"));
  await nameBiometrics();
  useNativeClipboard();
  quietInputs();
  swipeBack();

  const { render } = await import("./app");
  render();
  followTheme();
}

start().catch((error: unknown) => {
  // Shown instead of the wallet, never on top of it. No details: they could hold data.
  console.error("simpl could not start", error instanceof Error ? error.name : "");
  void callNative("appearance", { dark: true }).catch(() => undefined);
  const root = document.getElementById("root")!;
  root.innerHTML = `<div style="padding:120px 32px;font:16px/1.5 -apple-system,sans-serif;color:#f4f4f5;text-align:center">
    <p>simpl could not open your wallet data. Nothing was changed or deleted.</p>
    <button type="button" style="margin-top:16px;padding:12px 24px;font:inherit;border:0;border-radius:6px">Try again</button>
  </div>`;
  root.querySelector("button")!.addEventListener("click", () => location.reload());
});
