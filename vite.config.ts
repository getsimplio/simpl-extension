// vite.config.ts

import { readFileSync, writeFileSync } from "node:fs";
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// getsimpl-core is the shared source of truth. It lives in a sibling repo and
// exports raw TypeScript, so alias the package names straight to that source —
// no build/publish step, mirroring the dashboard's setup.
const corePkg = (name: string) =>
  resolve(__dirname, `../getsimpl-core/packages/${name}/src/index.ts`);

// Chrome Web Store rules: ask only for permissions the package uses. Without a
// WalletConnect project id the feature can't run, so its permission and hosts
// leave the built manifest too. public/manifest.json stays the full version.
function manifestWithoutWalletConnect(): Plugin {
  return {
    name: "manifest-without-walletconnect",
    apply: "build",
    writeBundle(options) {
      const path = resolve(options.dir ?? "dist", "manifest.json");
      const manifest = JSON.parse(readFileSync(path, "utf8")) as {
        permissions: string[];
        host_permissions: string[];
      };
      manifest.permissions = manifest.permissions.filter((name) => name !== "offscreen");
      manifest.host_permissions = manifest.host_permissions.filter(
        (host) => !/\.walletconnect\.(com|org)\//.test(host),
      );
      writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
    },
  };
}

export default defineConfig(({ mode }) => {
  const hasWalletConnect = Boolean(
    loadEnv(mode, __dirname, "VITE_").VITE_WALLETCONNECT_PROJECT_ID,
  );

  return {
    plugins: [react(), ...(hasWalletConnect ? [] : [manifestWithoutWalletConnect()])],
    resolve: {
      alias: {
        "@getsimpl/core": corePkg("core"),
        "@getsimpl/chains": corePkg("chains"),
        // @getsimpl/config depends on @getsimpl/tokens, so both are aliased.
        "@getsimpl/config": corePkg("config"),
        "@getsimpl/tokens": corePkg("tokens"),
        "@getsimpl/formatters": corePkg("formatters"),
        "@getsimpl/accounts": corePkg("accounts"),
        "@getsimpl/assets": corePkg("assets"),
        "@getsimpl/balances": corePkg("balances"),
        "@getsimpl/portfolio": corePkg("portfolio"),
        "@getsimpl/prices": corePkg("prices"),
        "@getsimpl/activity": corePkg("activity"),
        "@getsimpl/errors": corePkg("errors"),
        "@getsimpl/swaps": corePkg("swaps"),
        "@getsimpl/bridges": corePkg("bridges"),
        "@getsimpl/adapters": corePkg("adapters"),
        "@getsimpl/transactions": corePkg("transactions"),
        "@getsimpl/shared-types": corePkg("shared-types"),
      },
    },
    build: {
      outDir: "dist",
      emptyOutDir: true,
      rollupOptions: {
        input: {
          popup: resolve(__dirname, "popup.html"),
          sidepanel: resolve(__dirname, "sidepanel.html"),
          ...(hasWalletConnect
            ? {
                walletconnectApproval: resolve(__dirname, "walletconnect-approval.html"),
                walletconnectOffscreen: resolve(__dirname, "walletconnect-offscreen.html"),
              }
            : {}),
          serviceWorker: resolve(__dirname, "src/background/service-worker.ts"),
          dappApproval: resolve(__dirname, "dapp-approval.html"),
          content: resolve(__dirname, "src/content/content.ts"),
          inpage: resolve(__dirname, "src/inpage/inpage.ts"),
        },
        output: {
          entryFileNames: (chunkInfo) => {
            if (chunkInfo.name === "serviceWorker") {
              return "background/service-worker.js";
            }
            if (chunkInfo.name === "content") {
              return "assets/content.js";
            }
            if (chunkInfo.name === "inpage") {
              return "assets/inpage.js";
            }

            return "assets/[name].js";
          },
          chunkFileNames: "assets/[name].js",
          assetFileNames: "assets/[name].[ext]",
        },
      },
    },
  };
});
