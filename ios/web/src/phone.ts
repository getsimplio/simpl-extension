// Phone manners the extension's screens don't have on their own.
import { callNative } from "../../../src/core/platform/native-app";
import { readStoredThemePreference } from "../../../src/core/theme/theme";
import { en } from "../../../src/i18n/locales/en";
import { es419 } from "../../../src/i18n/locales/es-419";
import { id } from "../../../src/i18n/locales/id";
import { ptBR } from "../../../src/i18n/locales/pt-BR";
import { ru } from "../../../src/i18n/locales/ru";
import { tr } from "../../../src/i18n/locales/tr";
import { uk } from "../../../src/i18n/locales/uk";
import { vi } from "../../../src/i18n/locales/vi";

/** The extension's texts name Touch ID, the Mac's sensor. */
export async function nameBiometrics(): Promise<void> {
  if ((await callNative<string>("biometry.kind")) !== "face") return;
  for (const dictionary of [en, es419, id, ptBR, ru, tr, uk, vi] as Record<string, string>[]) {
    for (const [key, text] of Object.entries(dictionary)) {
      if (text.includes("Touch ID")) dictionary[key] = text.replaceAll("Touch ID", "Face ID");
    }
  }
}

/** A recovery phrase or a private key, as opposed to an address or a hash with 0x. */
export function isSecret(text: string): boolean {
  const value = text.trim();
  const words = value.split(/\s+/u);
  return (
    (words.length >= 12 && words.every((word) => /^\p{L}+$/u.test(word))) ||
    /^(?:0x)?[0-9a-f]{64}$/iu.test(value) ||
    /^[1-9A-HJ-NP-Za-km-z]{51,52}$/u.test(value) ||
    /^[1-9A-HJ-NP-Za-km-z]{86,88}$/u.test(value)
  );
}

/** A clipboard that also works after a network request, when WebKit's would refuse. */
export function useNativeClipboard(): void {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        await callNative("clipboard.write", { text, secret: isSecret(text) });
      },
      readText: () => callNative<string>("clipboard.read"),
    },
  });
}

/** Keep the keyboard from learning, correcting or capitalizing wallet input. */
export function quietInputs(): void {
  const quiet = (root: ParentNode) => {
    for (const field of root.querySelectorAll("input, textarea")) {
      field.setAttribute("autocapitalize", "off");
      field.setAttribute("autocorrect", "off");
      field.setAttribute("spellcheck", "false");
    }
  };
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) if (node instanceof Element && node.parentNode) quiet(node.parentNode);
    }
  }).observe(document.body, { childList: true, subtree: true });

  // The number pad types a comma in most languages, amounts need a point.
  document.addEventListener(
    "beforeinput",
    (event) => {
      const field = event.target;
      if (event.data !== "," || !(field instanceof HTMLInputElement) || field.inputMode !== "decimal") return;
      event.preventDefault();
      document.execCommand("insertText", false, ".");
    },
    true,
  );
}

/** The iPhone's way back: a swipe from the left edge presses the screen's own back button. */
export function swipeBack(): void {
  let start: Touch | null = null;
  document.addEventListener(
    "touchstart",
    (event) => {
      const touch = event.touches[0];
      start = event.touches.length === 1 && touch && touch.clientX < 24 ? touch : null;
    },
    { passive: true },
  );
  document.addEventListener(
    "touchend",
    (event) => {
      const end = event.changedTouches[0];
      if (!start || !end) return;
      const across = end.clientX - start.clientX;
      const down = Math.abs(end.clientY - start.clientY);
      start = null;
      if (across < 70 || down > across / 2) return;
      // A dialog or a sheet covers the page and its back button.
      if (document.querySelector('[aria-modal="true"], [class*="sheet-backdrop"]')) return;
      const back = document.querySelector<HTMLButtonElement>(".ext-popup > .bar-top > button.icbtn:first-child");
      if (back?.offsetParent && !back.disabled) back.click();
    },
    { passive: true },
  );
}

/** Status bar, keyboard and system dialogs follow the wallet's theme, not the phone's. */
export function followTheme(): void {
  const root = document.documentElement;
  const apply = () => void callNative("appearance", {
      dark: root.dataset.theme !== "light",
      system: readStoredThemePreference() === "system",
    });
  apply();
  new MutationObserver(apply).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
}
