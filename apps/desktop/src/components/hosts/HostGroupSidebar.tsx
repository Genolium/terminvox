import { Button } from "glisse";
import type { HostGroup, WorkspacePreset } from "@terminvox/core";

export interface GroupTreeNode {
  group: HostGroup;
  depth: number;
  descendantIds: Set<string>;
}

export interface MobileGroupStripProps {
  totalHostsCount: number;
  groupTree: GroupTreeNode[];
  groupsMap: Map<string, HostGroup>;
  activeWorkspaces: WorkspacePreset[];
  selectedGroupId: string;
  getRecursiveGroupCount: (descendantIds: Set<string>) => number;
  onSelectGroup: (groupId: string) => void;
  onEditGroup: (group: HostGroup) => void;
  onLaunchWorkspace: (ws: WorkspacePreset) => void;
}

export function MobileGroupStrip({
  totalHostsCount,
  groupTree,
  groupsMap,
  activeWorkspaces,
  selectedGroupId,
  getRecursiveGroupCount,
  onSelectGroup,
  onEditGroup,
  onLaunchWorkspace,
}: MobileGroupStripProps) {
  return (
    <div
      className="tvx-no-scrollbar"
      style={{ display: "flex", gap: 6, overflowX: "auto", flexShrink: 0, paddingBottom: 2 }}
    >
      <Button
        size="sm"
        variant={selectedGroupId === "all" ? "filled" : "glass"}
        onClick={() => onSelectGroup("all")}
      >
        Все ({totalHostsCount})
      </Button>
      {groupTree.map(({ group: g, depth, descendantIds }) => (
        <Button
          key={g.id}
          size="sm"
          variant={selectedGroupId === g.id ? "filled" : "glass"}
          onClick={() => onSelectGroup(g.id)}
        >
          {depth > 0 ? `${"·".repeat(depth)} ` : ""}
          {g.name} ({getRecursiveGroupCount(descendantIds)})
        </Button>
      ))}
      {selectedGroupId !== "all" && selectedGroupId !== "ungrouped" && groupsMap.get(selectedGroupId) && (
        <Button size="sm" onClick={() => onEditGroup(groupsMap.get(selectedGroupId)!)}>
          Изм. группу
        </Button>
      )}
      {activeWorkspaces.map((ws) => (
        <Button key={ws.id} size="sm" onClick={() => onLaunchWorkspace(ws)}>
          ⊞ {ws.name}
        </Button>
      ))}
    </div>
  );
}

export interface HostGroupSidebarProps {
  totalHostsCount: number;
  ungroupedCount: number;
  groupTree: GroupTreeNode[];
  activeWorkspaces: WorkspacePreset[];
  selectedGroupId: string;
  getRecursiveGroupCount: (descendantIds: Set<string>) => number;
  onSelectGroup: (groupId: string) => void;
  onEditGroup: (group: HostGroup) => void;
  onLaunchWorkspace: (ws: WorkspacePreset) => void;
  onDeleteWorkspace: (presetId: string) => void;
}

export function HostGroupSidebar({
  totalHostsCount,
  ungroupedCount,
  groupTree,
  activeWorkspaces,
  selectedGroupId,
  getRecursiveGroupCount,
  onSelectGroup,
  onEditGroup,
  onLaunchWorkspace,
  onDeleteWorkspace,
}: HostGroupSidebarProps) {
  return (
    <aside
      style={{
        width: 240,
        display: "flex",
        flexDirection: "column",
        gap: 12,
        overflowY: "auto",
        paddingRight: 4,
      }}
    >
      <div
        style={{
          borderRadius: 14,
          border: "1px solid var(--tvx-border)",
          background: "var(--tvx-surface)",
          padding: 10,
          display: "flex",
          flexDirection: "column",
          gap: 4,
        }}
      >
        <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--tvx-muted)", padding: "4px 8px" }}>
          ГРУППЫ И НАСЛЕДОВАНИЕ
        </div>
        <button
          type="button"
          onClick={() => onSelectGroup("all")}
          style={{
            textAlign: "left",
            padding: "7px 10px",
            borderRadius: 8,
            border: "none",
            background: selectedGroupId === "all" ? "var(--tvx-accent-soft)" : "transparent",
            color: "var(--tvx-text)",
            fontSize: 13,
            cursor: "pointer",
          }}
        >
          Все хосты ({totalHostsCount})
        </button>
        {ungroupedCount > 0 && (
          <button
            type="button"
            onClick={() => onSelectGroup("ungrouped")}
            style={{
              textAlign: "left",
              padding: "7px 10px",
              borderRadius: 8,
              border: "none",
              background: selectedGroupId === "ungrouped" ? "var(--tvx-accent-soft)" : "transparent",
              color: "var(--tvx-text)",
              fontSize: 13,
              cursor: "pointer",
            }}
          >
            Без группы ({ungroupedCount})
          </button>
        )}
        {groupTree.map(({ group: g, depth, descendantIds }) => (
          <div key={g.id} style={{ display: "flex", alignItems: "center", gap: 4, paddingLeft: depth * 14 }}>
            <button
              type="button"
              onClick={() => onSelectGroup(g.id)}
              style={{
                flex: 1,
                minWidth: 0,
                textAlign: "left",
                padding: "7px 10px",
                borderRadius: 8,
                border: "none",
                background: selectedGroupId === g.id ? "var(--tvx-accent-soft)" : "transparent",
                color: "var(--tvx-text)",
                fontSize: 13,
                cursor: "pointer",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {depth > 0 ? "└ " : ""}
              {g.name} ({getRecursiveGroupCount(descendantIds)})
            </button>
            <Button size="sm" onClick={() => onEditGroup(g)}>
              Изм.
            </Button>
          </div>
        ))}
      </div>

      {activeWorkspaces.length > 0 && (
        <div
          style={{
            borderRadius: 14,
            border: "1px solid var(--tvx-border)",
            background: "var(--tvx-surface)",
            padding: 10,
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          <div style={{ fontSize: 11.5, fontWeight: 600, color: "var(--tvx-muted)", padding: "4px 8px" }}>
            WORKSPACES (СПЛИТЫ)
          </div>
          {activeWorkspaces.map((ws) => (
            <div key={ws.id} style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <Button
                size="sm"
                style={{ flex: 1, justifyContent: "flex-start" }}
                onClick={() => onLaunchWorkspace(ws)}
              >
                {ws.name}
              </Button>
              <Button size="sm" destructive onClick={() => onDeleteWorkspace(ws.id)}>
                ×
              </Button>
            </div>
          ))}
        </div>
      )}
    </aside>
  );
}
