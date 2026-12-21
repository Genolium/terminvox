import { describe, expect, it, vi } from "vitest";
import {
  appendTreeNode,
  collectLeafPanes,
  getActiveTabSessionId,
  removeTreePane,
  replaceLeafSession,
  updateSplitNodeRatio,
  type SplitNode,
  type WorkspaceTab,
} from "../store/splitTree";
import {
  MAX_SESSION_BUFFER_CHARS,
  appendSessionBuffer,
  clearSessionScrollback,
  emitBufferedChunkToListeners,
  extractCwdFromTerminalData,
  getSessionBuffer,
  subscribeSessionData,
} from "../store/sessionBuffer";

describe("splitTree pure helpers", () => {
  it("appends, replaces, updates clamped ratio, collects leaves, and removes panes", () => {
    const initial: SplitNode = { kind: "leaf", paneId: "p1", sessionId: "s1" };
    const split = appendTreeNode(initial, "p1", "vertical", { kind: "leaf", paneId: "p2", sessionId: "s2" });
    expect(split.kind).toBe("split");
    if (split.kind !== "split") return;

    const leaves = collectLeafPanes(split);
    expect(leaves).toEqual([
      { paneId: "p1", sessionId: "s1" },
      { paneId: "p2", sessionId: "s2" },
    ]);

    const replaced = replaceLeafSession(split, "p2", "s2-new");
    expect(collectLeafPanes(replaced)[1]).toEqual({ paneId: "p2", sessionId: "s2-new" });

    const clampedHigh = updateSplitNodeRatio(replaced, split.id, 0.99);
    const clampedLow = updateSplitNodeRatio(replaced, split.id, 0.01);
    expect(clampedHigh.kind === "split" && clampedHigh.ratio).toBe(0.8);
    expect(clampedLow.kind === "split" && clampedLow.ratio).toBe(0.2);

    const tabs: WorkspaceTab[] = [{ id: "t1", title: "Tab 1", root: replaced, activePaneId: "p2" }];
    expect(getActiveTabSessionId(tabs, "t1")).toBe("s2-new");
    expect(getActiveTabSessionId(tabs, "missing")).toBe("s2-new");
    expect(getActiveTabSessionId([], null)).toBeNull();

    const remaining = removeTreePane(replaced, "p1");
    expect(remaining).toEqual({ kind: "leaf", paneId: "p2", sessionId: "s2-new" });
    expect(removeTreePane(remaining, "p2")).toBeNull();
  });
});

describe("sessionBuffer ring buffer, listeners, and CWD extraction", () => {
  it("caps scrollback at MAX_SESSION_BUFFER_CHARS, compacts chunks, and clears cleanly", () => {
    const id = "buf-cap-test";
    clearSessionScrollback(id);
    const oversized = "A".repeat(MAX_SESSION_BUFFER_CHARS + 500);
    appendSessionBuffer(id, oversized);
    expect(getSessionBuffer(id).length).toBe(MAX_SESSION_BUFFER_CHARS);

    for (let i = 0; i < 80; i++) {
      appendSessionBuffer(id, `chunk-${i};`);
    }
    const after = getSessionBuffer(id);
    expect(after.length).toBe(MAX_SESSION_BUFFER_CHARS);
    expect(after.endsWith("chunk-79;")).toBe(true);

    clearSessionScrollback(id);
    expect(getSessionBuffer(id)).toBe("");
  });

  it("notifies subscribers and cleans up on unsubscribe", () => {
    const id = "buf-sub-test";
    clearSessionScrollback(id);
    const cb = vi.fn();
    const unsub = subscribeSessionData(id, cb);

    emitBufferedChunkToListeners(id, "hello ");
    unsub();
    emitBufferedChunkToListeners(id, "world");

    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith("hello ");
    expect(getSessionBuffer(id)).toBe("hello world");
    clearSessionScrollback(id);
  });

  it("extracts Unix, Windows, and OSC 2 working directories safely", () => {
    expect(extractCwdFromTerminalData("\x1b]7;file://host/var/log/nginx%20alt\x07")).toBe("/var/log/nginx alt");
    expect(extractCwdFromTerminalData("\x1b]7;file://host/C:/Users/dev\x1b\\")).toBe("C:\\Users\\dev");
    expect(extractCwdFromTerminalData("\x1b]7;file://host/\x07")).toBe("/");
    expect(extractCwdFromTerminalData("\x1b]2;root@prod: ~/apps/terminvox\x07")).toBe("~/apps/terminvox");
    expect(extractCwdFromTerminalData("plain terminal output")).toBeNull();
  });
});
