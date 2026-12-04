import { useCallback, useEffect, useRef, useState } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, basicSetup } from "codemirror";
import { keymap } from "@codemirror/view";
import { oneDark } from "@codemirror/theme-one-dark";
import { Button, Dialog, Modal, Switch } from "glisse";
import { backend } from "../../store/useTerminvoxStore";

function buildDiffSummary(original: string, updated: string): string {
  if (original === updated) return "Изменений нет.";
  const a = original.split("\n");
  const b = updated.split("\n");
  const m = a.length;
  const n = b.length;

  // Compute exact LCS DP for files up to 800 lines per side; fall back to bounded scan above
  if (m <= 800 && n <= 800) {
    const dp = new Int32Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (a[i] === b[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * stride + j];
          const right = dp[i * stride + (j + 1)];
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }
    const ops: Array<{ kind: " " | "-" | "+"; line: string }> = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        ops.push({ kind: " ", line: a[i] });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        ops.push({ kind: "-", line: a[i] });
        i += 1;
      } else {
        ops.push({ kind: "+", line: b[j] });
        j += 1;
      }
    }
    while (i < m) ops.push({ kind: "-", line: a[i++] });
    while (j < n) ops.push({ kind: "+", line: b[j++] });

    const out: string[] = [];
    for (let k = 0; k < ops.length; k++) {
      const nearChange =
        ops[k].kind !== " " ||
        (k > 0 && ops[k - 1].kind !== " ") ||
        (k + 1 < ops.length && ops[k + 1].kind !== " ");
      if (nearChange) {
        out.push(`${ops[k].kind} ${ops[k].line}`);
      } else if (out.length > 0 && out[out.length - 1] !== "...") {
        out.push("...");
      }
    }
    return out.length > 0 ? out.join("\n") : "Изменений нет.";
  }

  let prefix = 0;
  while (prefix < m && prefix < n && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (m - 1 - suffix > prefix && n - 1 - suffix > prefix && a[m - 1 - suffix] === b[n - 1 - suffix]) {
    suffix += 1;
  }
  const out: string[] = [];
  for (let i = prefix; i < m - suffix; i++) out.push(`- ${a[i]}`);
  for (let j = prefix; j < n - suffix; j++) out.push(`+ ${b[j]}`);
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
  const [wordWrap, setWordWrap] = useState(false);
  const [showDiffPreview, setShowDiffPreview] = useState(false);
  const [diffText, setDiffText] = useState("");
  const [dirty, setDirty] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editorHostNode, setEditorHostNode] = useState<HTMLDivElement | null>(null);

  const editorViewRef = useRef<EditorView | null>(null);
  const themeCompartmentRef = useRef<Compartment>(new Compartment());
  const langCompartmentRef = useRef<Compartment>(new Compartment());
  const wrapCompartmentRef = useRef<Compartment>(new Compartment());
  const wordWrapRef = useRef(wordWrap);
  wordWrapRef.current = wordWrap;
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

  // Initialize EditorView once per open file (theme & lazy language use Compartments)
  useEffect(() => {
    if (!target || !editorHostNode) return;
    let cancelled = false;
    const lowerPath = target.path.toLowerCase();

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
    const langComp = langCompartmentRef.current;
    const wrapComp = wrapCompartmentRef.current;
    const state = EditorState.create({
      doc: target.content,
      extensions: [
        basicSetup,
        saveKeymap,
        updateListener,
        themeComp.of(isDarkRef.current ? oneDark : []),
        langComp.of([]),
        wrapComp.of(wordWrapRef.current ? EditorView.lineWrapping : []),
      ],
    });
    const view = new EditorView({ state, parent: editorHostNode });
    editorViewRef.current = view;
    setDirty(false);
    setUseSudoSave(false);
    setConfirmDiscardOpen(false);
    setShowDiffPreview(false);

    void (async () => {
      try {
        let ext: unknown = null;
        if (lowerPath.endsWith(".json")) {
          const mod = await import("@codemirror/lang-json");
          ext = mod.json();
        } else if (lowerPath.endsWith(".yml") || lowerPath.endsWith(".yaml")) {
          const mod = await import("@codemirror/lang-yaml");
          ext = mod.yaml();
        } else if (/\.(?:[cm]?[jt]sx?)$/.test(lowerPath)) {
          const mod = await import("@codemirror/lang-javascript");
          ext = mod.javascript({ typescript: /\.tsx?$/.test(lowerPath), jsx: /\.[jt]sx$/.test(lowerPath) });
        }
        if (!cancelled && ext && editorViewRef.current === view) {
          view.dispatch({
            effects: langComp.reconfigure(ext as never),
          });
        }
      } catch {
        // Fallback cleanly to plain-text mode if lazy language chunk fails to load
      }
    })();

    return () => {
      cancelled = true;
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

  // Reconfigure line wrapping seamlessly
  useEffect(() => {
    const view = editorViewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapCompartmentRef.current.reconfigure(wordWrap ? EditorView.lineWrapping : []),
    });
  }, [wordWrap]);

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

  const attemptClose = useCallback(() => {
    if (dirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  }, [dirty, onClose]);

  return (
    <>
    <Modal
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open) attemptClose();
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
              variant={wordWrap ? "filled" : "glass"}
              aria-pressed={wordWrap}
              onClick={() => setWordWrap((v) => !v)}
            >
              Перенос строк
            </Button>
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
            <Button onClick={attemptClose}>Отмена</Button>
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
    <Dialog
      open={confirmDiscardOpen}
      onOpenChange={setConfirmDiscardOpen}
      title="Закрыть без сохранения?"
      description="В файле есть несохранённые изменения. Закрыть редактор и отменить правки?"
      actions={
        <>
          <Button onClick={() => setConfirmDiscardOpen(false)}>Вернуться</Button>
          <Button
            variant="filled"
            destructive
            onClick={() => {
              setConfirmDiscardOpen(false);
              setDirty(false);
              onClose();
            }}
          >
            Закрыть без сохранения
          </Button>
        </>
      }
    />
    </>
  );
}
