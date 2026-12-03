import { isTauriRuntime, normalizeGatewayUrl, WsBridgeTransport } from "./wsTransport.js";

/**
 * Checks whether the UI is running inside a Tauri v2 Desktop/Mobile webview.
 */
export function isTauriEnvironment(): boolean {
  return isTauriRuntime();
}

function resolveDefaultGatewayUrl(): string {
  if (typeof window !== "undefined" && !isTauriEnvironment()) {
    const { protocol, hostname, port, origin } = window.location;
    if (
      (protocol === "http:" || protocol === "https:") &&
      hostname !== "genolium.github.io" &&
      port !== "5173" &&
      port !== "4173"
    ) {
      return origin;
    }
  }
  return "http://127.0.0.1:47821";
}

/**
 * Creates the active transport backend.
 * In Tauri v2, the Rust shell starts or attaches to the embedded local bridge or native IPC.
 */
export function createTransportBackend(defaultUrl?: string): WsBridgeTransport {
  let savedUrl: string | null = null;
  if (typeof localStorage !== "undefined") {
    try {
      const candidate = localStorage.getItem("terminvox_gateway_url");
      if (candidate) {
        savedUrl = normalizeGatewayUrl(candidate);
      }
    } catch {
      savedUrl = null;
    }
  }
  return new WsBridgeTransport(defaultUrl || savedUrl || resolveDefaultGatewayUrl());
}
