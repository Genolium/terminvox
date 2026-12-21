import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const desktopPkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "package.json");
const desktopPkg = JSON.parse(fs.readFileSync(desktopPkgPath, "utf8")) as { version?: string };
const appVersion = typeof desktopPkg.version === "string" && desktopPkg.version.trim() ? desktopPkg.version.trim() : "2.11.0";

export default defineConfig({
  base: process.env.VITE_BASE_PATH || "/",
  plugins: [react()],
  define: {
    __TERMINVOX_APP_VERSION__: JSON.stringify(appVersion),
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          if (normalized.endsWith(".css")) return undefined;
          if (
            normalized.includes("/node_modules/react/") ||
            normalized.includes("/node_modules/react-dom/") ||
            normalized.includes("/node_modules/scheduler/")
          ) {
            return "react_vendor";
          }
          if (normalized.includes("@xterm")) return "xterm";
          if (normalized.includes("@lezer/")) return "lezer";
          if (normalized.includes("@codemirror/") || normalized.includes("/codemirror/")) return "codemirror";
          if (normalized.includes("/node_modules/glisse/")) return "glisse";
          if (
            (normalized.includes("/packages/core/") && !normalized.includes("syntaxHighlighter")) ||
            normalized.includes("@noble/") ||
            normalized.includes("/node_modules/zod/")
          ) {
            return "crypto_core";
          }
          return undefined;
        },
      },
    },
  },
});
