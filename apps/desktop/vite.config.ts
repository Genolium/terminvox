import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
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
          codemirror: ["codemirror", "@codemirror/state", "@codemirror/view", "@codemirror/commands", "@codemirror/language", "@codemirror/theme-one-dark", "@codemirror/lang-javascript", "@codemirror/lang-json", "@codemirror/lang-yaml"],
          glisse: ["glisse"],
        },
      },
    },
  },
});
