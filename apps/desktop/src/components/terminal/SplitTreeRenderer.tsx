import { useEffect, useRef, type ReactNode } from "react";
import { useTerminvoxStore, type SplitNode } from "../../store/useTerminvoxStore";

function subtreeContainsPane(node: SplitNode, paneId: string): boolean {
  if (node.kind === "leaf") return node.paneId === paneId;
  return subtreeContainsPane(node.first, paneId) || subtreeContainsPane(node.second, paneId);
}

function SplitDivider({
  isVertical,
  ratio,
  onRatioChange,
}: {
  isVertical: boolean;
  ratio: number;
  onRatioChange: (nextRatio: number) => void;
}) {
  const dividerRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const moveRafRef = useRef<number | null>(null);
  const pendingPointerRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    return () => {
      if (moveRafRef.current !== null) cancelAnimationFrame(moveRafRef.current);
    };
  }, []);

  const computeRatioFromPointer = (clientX: number, clientY: number) => {
    const parent = dividerRef.current?.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const raw = isVertical
      ? (clientX - rect.left) / Math.max(rect.width, 1)
      : (clientY - rect.top) / Math.max(rect.height, 1);
    onRatioChange(Math.max(0.15, Math.min(0.85, raw)));
  };

  const scheduleRatioUpdate = (clientX: number, clientY: number) => {
    pendingPointerRef.current = { x: clientX, y: clientY };
    if (moveRafRef.current !== null) return;
    moveRafRef.current = requestAnimationFrame(() => {
      moveRafRef.current = null;
      const pt = pendingPointerRef.current;
      if (pt) computeRatioFromPointer(pt.x, pt.y);
    });
  };

  return (
    <div
      ref={dividerRef}
      role="separator"
      tabIndex={0}
      aria-label={isVertical ? "Разделитель панелей по горизонтали" : "Разделитель панелей по вертикали"}
      aria-orientation={isVertical ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuemin={15}
      aria-valuemax={85}
      title="Перетащите для изменения размера · Двойной клик или Home сбрасывает 50/50"
      onPointerDown={(e) => {
        e.preventDefault();
        draggingRef.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!draggingRef.current) return;
        scheduleRatioUpdate(e.clientX, e.clientY);
      }}
      onPointerUp={(e) => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        if (moveRafRef.current !== null) {
          cancelAnimationFrame(moveRafRef.current);
          moveRafRef.current = null;
          computeRatioFromPointer(e.clientX, e.clientY);
        }
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      }}
      onPointerCancel={(e) => {
        draggingRef.current = false;
        if (moveRafRef.current !== null) {
          cancelAnimationFrame(moveRafRef.current);
          moveRafRef.current = null;
        }
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      }}
      onDoubleClick={() => onRatioChange(0.5)}
      onKeyDown={(e) => {
        if (e.key === "Home") {
          e.preventDefault();
          onRatioChange(0.5);
        } else if ((isVertical && e.key === "ArrowLeft") || (!isVertical && e.key === "ArrowUp")) {
          e.preventDefault();
          onRatioChange(Math.max(0.15, ratio - 0.05));
        } else if ((isVertical && e.key === "ArrowRight") || (!isVertical && e.key === "ArrowDown")) {
          e.preventDefault();
          onRatioChange(Math.min(0.85, ratio + 0.05));
        }
      }}
      style={{
        width: isVertical ? 5 : "100%",
        height: isVertical ? "100%" : 5,
        background: "var(--tvx-border)",
        cursor: isVertical ? "col-resize" : "row-resize",
        flexShrink: 0,
        touchAction: "none",
      }}
    />
  );
}

export function SplitTreeRenderer({
  tabId,
  activePaneId,
  node,
  isVisible,
  zoomedPaneId,
  renderPane,
}: {
  tabId: string;
  activePaneId: string;
  node: SplitNode;
  isVisible: boolean;
  zoomedPaneId: string | null;
  renderPane: (opts: {
    tabId: string;
    paneId: string;
    activePaneId: string;
    sessionId: string;
    isVisible: boolean;
    isZoomed: boolean;
  }) => ReactNode;
}) {
  const updateSplitRatio = useTerminvoxStore((s) => s.updateSplitRatio);

  if (node.kind === "leaf") {
    const isLeafZoomed = zoomedPaneId === node.paneId;
    const isLeafVisible = isVisible && (!zoomedPaneId || isLeafZoomed);
    return (
      <>
        {renderPane({
          tabId,
          paneId: node.paneId,
          activePaneId,
          sessionId: node.sessionId,
          isVisible: isLeafVisible,
          isZoomed: isLeafZoomed,
        })}
      </>
    );
  }

  const isVertical = node.direction === "vertical";
  const firstHasZoom = Boolean(zoomedPaneId && subtreeContainsPane(node.first, zoomedPaneId));
  const secondHasZoom = Boolean(zoomedPaneId && subtreeContainsPane(node.second, zoomedPaneId));
  const hideFirst = Boolean(zoomedPaneId && !firstHasZoom);
  const hideSecond = Boolean(zoomedPaneId && !secondHasZoom);
  const hideDivider = hideFirst || hideSecond;

  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: isVertical ? "row" : "column",
        minWidth: 0,
        minHeight: 0,
        height: "100%",
      }}
    >
      <div
        style={{
          flex: firstHasZoom ? 1 : node.ratio,
          display: hideFirst ? "none" : "flex",
          minWidth: 0,
          minHeight: 0,
        }}
      >
        <SplitTreeRenderer
          tabId={tabId}
          activePaneId={activePaneId}
          node={node.first}
          isVisible={isVisible && !hideFirst}
          zoomedPaneId={zoomedPaneId}
          renderPane={renderPane}
        />
      </div>
      {!hideDivider && (
        <SplitDivider
          isVertical={isVertical}
          ratio={node.ratio}
          onRatioChange={(r) => updateSplitRatio(tabId, node.id, r)}
        />
      )}
      <div
        style={{
          flex: secondHasZoom ? 1 : 1 - node.ratio,
          display: hideSecond ? "none" : "flex",
          minWidth: 0,
          minHeight: 0,
        }}
      >
        <SplitTreeRenderer
          tabId={tabId}
          activePaneId={activePaneId}
          node={node.second}
          isVisible={isVisible && !hideSecond}
          zoomedPaneId={zoomedPaneId}
          renderPane={renderPane}
        />
      </div>
    </div>
  );
}
