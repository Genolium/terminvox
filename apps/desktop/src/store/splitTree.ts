import { randomUuid } from "@terminvox/core";

export type SplitNode =
  | { kind: "leaf"; paneId: string; sessionId: string }
  | { kind: "split"; id: string; direction: "vertical" | "horizontal"; ratio: number; first: SplitNode; second: SplitNode };

export interface WorkspaceTab {
  id: string;
  title: string;
  root: SplitNode;
  activePaneId: string;
}

export function appendTreeNode(
  root: SplitNode,
  targetPaneId: string,
  dir: "vertical" | "horizontal",
  newLeaf: SplitNode
): SplitNode {
  if (root.kind === "leaf") {
    if (root.paneId === targetPaneId) {
      return {
        kind: "split",
        id: `split_${randomUuid().slice(0, 8)}`,
        direction: dir,
        ratio: 0.5,
        first: root,
        second: newLeaf,
      };
    }
    return root;
  }
  return {
    ...root,
    first: appendTreeNode(root.first, targetPaneId, dir, newLeaf),
    second: appendTreeNode(root.second, targetPaneId, dir, newLeaf),
  };
}

export function removeTreePane(root: SplitNode | null, paneId: string): SplitNode | null {
  if (!root) return null;
  if (root.kind === "leaf") {
    return root.paneId === paneId ? null : root;
  }
  const first = removeTreePane(root.first, paneId);
  const second = removeTreePane(root.second, paneId);
  if (!first) return second;
  if (!second) return first;
  return { ...root, first, second };
}

export function replaceLeafSession(root: SplitNode, paneId: string, sessionId: string): SplitNode {
  if (root.kind === "leaf") {
    return root.paneId === paneId ? { ...root, sessionId } : root;
  }
  return {
    ...root,
    first: replaceLeafSession(root.first, paneId, sessionId),
    second: replaceLeafSession(root.second, paneId, sessionId),
  };
}

export function updateSplitNodeRatio(root: SplitNode, splitId: string, ratio: number): SplitNode {
  if (root.kind === "leaf") return root;
  const clamped = Math.max(0.2, Math.min(0.8, ratio));
  if (root.id === splitId) {
    return { ...root, ratio: clamped };
  }
  return {
    ...root,
    first: updateSplitNodeRatio(root.first, splitId, clamped),
    second: updateSplitNodeRatio(root.second, splitId, clamped),
  };
}

export function collectLeafPanes(node: SplitNode | null): Array<{ paneId: string; sessionId: string }> {
  if (!node) return [];
  if (node.kind === "leaf") return [{ paneId: node.paneId, sessionId: node.sessionId }];
  return [...collectLeafPanes(node.first), ...collectLeafPanes(node.second)];
}

export function getActiveTabSessionId(tabs: WorkspaceTab[], activeTabId: string | null): string | null {
  const tab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  if (!tab) return null;
  const leaves = collectLeafPanes(tab.root);
  return leaves.find((l) => l.paneId === tab.activePaneId)?.sessionId ?? leaves[0]?.sessionId ?? null;
}
