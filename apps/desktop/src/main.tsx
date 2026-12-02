import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { randomUuid } from "@terminvox/core";
import "glisse/styles.css";
import "@xterm/xterm/css/xterm.css";
import "./styles/app.css";
import { App } from "./App";

if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID !== "function") {
  try {
    Object.defineProperty(globalThis.crypto, "randomUUID", {
      value: randomUuid as () => `${string}-${string}-${string}-${string}-${string}`,
      configurable: true,
      writable: true,
    });
  } catch {
    // Non-configurable crypto object on locked runtimes still works via randomUuid() directly
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
