import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: process.env.VITE_BASE_PATH || "/",
  plugins: [react()],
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
          if (normalized.includes("@xterm")) return "xterm";
          if (normalized.includes("@lezer/")) return "lezer";
          if (normalized.includes("@codemirror/") || normalized.includes("/codemirror/")) return "codemirror";
          if (normalized.includes("/node_modules/glisse/")) return "glisse";
          if (
            normalized.includes("/packages/core/") ||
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
