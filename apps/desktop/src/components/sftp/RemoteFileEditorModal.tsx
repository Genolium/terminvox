import { useCallback, useEffect, useRef, useState } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, basicSetup } from "codemirror";
import { keymap } from "@codemirror/view";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { yaml } from "@codemirror/lang-yaml";
import { oneDark } from "@codemirror/theme-one-dark";
import { Button, Modal, Switch } from "glisse";
import { backend } from "../../store/useTerminvoxStore";

function buildDiffSummary(original: string, updated: string): string {
  const a = original.split("\n");
  const b = updated.split("\n");
  const out: string[] = [];
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    if (a[i] !== b[i]) {
      if (a[i] !== undefined) out.push(`- L${i + 1}: ${a[i]}`);
      if (b[i] !== undefined) out.push(`+ L${i + 1}: ${b[i]}`);
    }
  }
  return out.length > 0 ? out.join("\n") : "Изменений нет.";
}

export function RemoteFileEditorModal({
  target,
  isDark,
  onSaved,
  onClose,
  onError,
}: {
  target: { sessionId: string; path: string; content: string } | null;
  isDark: boolean;
  onSaved: (sessionId: string, path: string) => void;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const [useSudoSave, setUseSudoSave] = useState(false);
  const [showDiffPreview, setShowDiffPreview] = useState(false);
  const [diffText, setDiffText] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editorHostNode, setEditorHostNode] = useState<HTMLDivElement | null>(null);

  const editorViewRef = useRef<EditorView | null>(null);
  const themeCompartmentRef = useRef<Compartment>(new Compartment());
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;

  const handleSave = useCallback(async () => {
    if (!target || !editorViewRef.current || saving) return;
    setSaving(true);
    try {
      const nextText = editorViewRef.current.state.doc.toString();
      await backend.sftpWriteFile(target.sessionId, target.path, nextText, useSudoSave);
      setDirty(false);
      onSaved(target.sessionId, target.path);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [onError, onSaved, saving, target, useSudoSave]);

  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;

  // Initialize EditorView once per open file (theme changes use Compartment without destroying unsaved edits)
  useEffect(() => {
    if (!target || !editorHostNode) return;
    const lowerPath = target.path.toLowerCase();
    const ext = lowerPath.endsWith(".json")
      ? [json()]
      : lowerPath.endsWith(".yml") || lowerPath.endsWith(".yaml")
        ? [yaml()]
        : /\.(?:[cm]?[jt]sx?)$/.test(lowerPath)
          ? [javascript({ typescript: /\.tsx?$/.test(lowerPath), jsx: /\.[jt]sx$/.test(lowerPath) })]
          : [];

    const saveKeymap = keymap.of([
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          void handleSaveRef.current();
          return true;
        },
      },
    ]);

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        setDirty(update.state.doc.toString() !== target.content);
      }
    });

    const themeComp = themeCompartmentRef.current;
    const state = EditorState.create({
      doc: target.content,
      extensions: [
        basicSetup,
        saveKeymap,
        updateListener,
        themeComp.of(isDarkRef.current ? oneDark : []),
        ...ext,
      ],
    });
    const view = new EditorView({ state, parent: editorHostNode });
    editorViewRef.current = view;
    setDirty(false);
    setShowDiffPreview(false);

    return () => {
      view.destroy();
      editorViewRef.current = null;
    };
  }, [target, editorHostNode]);

  // Reconfigure dark/light theme seamlessly without resetting buffer
  useEffect(() => {
    const view = editorViewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartmentRef.current.reconfigure(isDark ? oneDark : []),
    });
  }, [isDark]);

  // Window Ctrl/Cmd+S fallback when Diff view or footer has focus
  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSaveRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [target]);

  return (
    <Modal
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={
        target ? (
          <span>
            Редактор: {target.path}
            {dirty && (
              <span style={{ color: "var(--tvx-warning)", fontSize: 12, marginLeft: 8 }}>
                ● Не сохранено
              </span>
            )}
          </span>
        ) : (
          "Редактор"
        )
      }
      size="lg"
      footer={
        <div style={{ display: "flex", justifyContent: "space-between", width: "100%", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ fontSize: 12.5 }}>Сохранить через sudo</span>
              <Switch aria-label="Сохранить через sudo" checked={useSudoSave} onCheckedChange={setUseSudoSave} />
            </div>
            <Button
              size="sm"
              onClick={() => {
                if (!target || !editorViewRef.current) return;
                setDiffText(buildDiffSummary(target.content, editorViewRef.current.state.doc.toString()));
                setShowDiffPreview((v) => !v);
              }}
            >
              {showDiffPreview ? "Скрыть Diff" : "Показать Diff"}
            </Button>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button onClick={onClose}>Отмена</Button>
            <Button variant="filled" loading={saving} onClick={() => void handleSave()}>
              Сохранить на сервер (Ctrl+S)
            </Button>
          </div>
        </div>
      }
    >
      <div
        ref={setEditorHostNode}
        style={{
          display: showDiffPreview ? "none" : "block",
          height: 400,
          borderRadius: 10,
          overflow: "hidden",
          border: "1px solid var(--tvx-border)",
        }}
      />
      {showDiffPreview && (
        <pre
          style={{
            height: 400,
            overflowY: "auto",
            padding: 12,
            borderRadius: 10,
            background: "var(--tvx-bg)",
            border: "1px solid var(--tvx-border)",
            fontFamily: "var(--tvx-mono)",
            fontSize: 12,
            color: "var(--tvx-text-secondary)",
            whiteSpace: "pre-wrap",
          }}
        >
          {diffText}
        </pre>
      )}
    </Modal>
  );
}
