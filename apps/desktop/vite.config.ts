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
        manualChunks: {
          xterm: ["@xterm/xterm", "@xterm/addon-fit", "@xterm/addon-search", "@xterm/addon-web-links", "@xterm/addon-webgl"],
          codemirror_core: ["codemirror", "@codemirror/state", "@codemirror/view", "@codemirror/commands"],
          codemirror_langs: ["@codemirror/language", "@codemirror/theme-one-dark", "@codemirror/lang-javascript", "@codemirror/lang-json", "@codemirror/lang-yaml"],
          glisse: ["glisse"],
          crypto_core: ["@terminvox/core", "@noble/ciphers", "@noble/curves", "@noble/hashes", "zod"],
        },
      },
    },
  },
});
