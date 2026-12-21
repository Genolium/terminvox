declare const __TERMINVOX_APP_VERSION__: string | undefined;

export const DESKTOP_APP_VERSION =
  typeof __TERMINVOX_APP_VERSION__ === "string" && __TERMINVOX_APP_VERSION__.trim()
    ? __TERMINVOX_APP_VERSION__.trim()
    : "2.10.1";
