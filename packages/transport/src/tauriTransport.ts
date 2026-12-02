import { WsBridgeTransport } from "./wsTransport.js";

/**
 * Checks whether the UI is running inside a Tauri v2 Desktop/Mobile webview.
 */
export function isTauriEnvironment(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Creates the active transport backend.
 * In Tauri v2, the Rust shell starts or attaches to the embedded local bridge or native IPC.
 */
export function createTransportBackend(defaultUrl?: string): WsBridgeTransport {
  const savedUrl =
    typeof localStorage !== "undefined" ? localStorage.getItem("terminvox_gateway_url") : null;
  return new WsBridgeTransport(defaultUrl || savedUrl || "http://127.0.0.1:47821");
}
