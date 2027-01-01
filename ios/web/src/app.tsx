import "../../../src/polyfills/buffer";
import ReactDOM from "react-dom/client";
import App from "../../../src/popup/App";

import "../../../src/ui/styles/fonts.css";
import "../../../src/design-system/colors_and_type.css";
import "../../../src/design-system/ui_kits/extension/styles.css";
import "../../../src/ui/claude/styles/runtime-overrides.css";
import "../../../src/ui/styles/terminal.css";
import "./phone.css";

import { refreshRuntimeConfig } from "../../../src/core/config/runtime-config.service";
import { initThemeEarly } from "../../../src/core/theme/theme";
import { initLocaleEarly } from "../../../src/i18n";

export function render(): void {
  initThemeEarly();
  initLocaleEarly();
  void refreshRuntimeConfig();
  ReactDOM.createRoot(document.getElementById("root")!).render(<App />);
}
