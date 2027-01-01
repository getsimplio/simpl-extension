// Builds the extension's screens for the iPhone app into ios/www, which Xcode puts
// into the app. Settings shared with the extension come from ../../vite.config.ts.
import { fileURLToPath } from "node:url";
import { defineConfig, type UserConfig } from "vite";
import react from "@vitejs/plugin-react";
import extensionConfig from "../../vite.config";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig((env) => {
  const shared = (extensionConfig as (e: typeof env) => UserConfig)(env);
  return {
    root: here("."),
    base: "./",
    publicDir: here("../../public"),
    envDir: here("."),
    resolve: shared.resolve,
    plugins: [
      react(),
      {
        // Every screen gets Face ID instead of WebAuthn, which has no place in an app.
        name: "native-biometrics",
        enforce: "pre",
        async resolveId(source, importer) {
          if (!source.endsWith("/biometric-unlock.service") || importer === here("src/biometric.ts")) return null;
          return here("src/biometric.ts");
        },
      },
    ],
    build: {
      outDir: here("../www"),
      emptyOutDir: true,
      target: "safari17",
      chunkSizeWarningLimit: 4000,
    },
  };
});
