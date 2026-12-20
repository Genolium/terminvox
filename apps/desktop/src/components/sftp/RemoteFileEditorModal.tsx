import { useCallback, useEffect, useRef, useState } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, basicSetup } from "codemirror";
import { keymap } from "@codemirror/view";
import { oneDark } from "@codemirror/theme-one-dark";
import { Button, Dialog, Modal, Switch } from "glisse";
import { backend } from "../../store/useTerminvoxStore";
import { buildDiffSummary } from "../../utils/textHelpers";

export function detectBinaryContent(text: string): boolean {
  if (!text) return false;
  if (text.includes("\0")) return true;
  const sampleLen = Math.min(text.length, 8192);
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    const c = text.charCodeAt(i);
    if ((c >= 1 && c <= 8) || (c >= 14 && c <= 31) || c === 127) {
      suspicious += 1;
    }
  }
  return suspicious / sampleLen > 0.1;
}

export function detectLineEnding(text: string): "CRLF" | "LF" {
  return text.includes("\r\n") ? "CRLF" : "LF";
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
  const [savedNotice, setSavedNotice] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [lineEnding, setLineEnding] = useState<"CRLF" | "LF">(() => detectLineEnding(target?.content ?? ""));
  const [binaryWarning, setBinaryWarning] = useState<boolean>(() => detectBinaryContent(target?.content ?? ""));
  const [allowBinaryEdit, setAllowBinaryEdit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editorHostNode, setEditorHostNode] = useState<HTMLDivElement | null>(null);

  const editorViewRef = useRef<EditorView | null>(null);
  const themeCompartmentRef = useRef<Compartment>(new Compartment());
  const langCompartmentRef = useRef<Compartment>(new Compartment());
  const wrapCompartmentRef = useRef<Compartment>(new Compartment());
  const savingRef = useRef(false);
  const savedContentRef = useRef(target?.content ?? "");
  const savedNoticeTimerRef = useRef<number | null>(null);
  const wordWrapRef = useRef(wordWrap);
  wordWrapRef.current = wordWrap;
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;
  const lineEndingRef = useRef(lineEnding);
  lineEndingRef.current = lineEnding;

  const handleSave = useCallback(async (closeAfter = false) => {
    if (!target || !editorViewRef.current || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const rawText = editorViewRef.current.state.doc.toString();
      const nextText = lineEndingRef.current === "CRLF" ? rawText.replace(/\r?\n/g, "\r\n") : rawText.replace(/\r\n/g, "\n");
      await backend.sftpWriteFile(target.sessionId, target.path, nextText, useSudoSave);
      savedContentRef.current = nextText;
      setDirty(false);
      setSavedNotice(true);
      if (savedNoticeTimerRef.current !== null) window.clearTimeout(savedNoticeTimerRef.current);
      savedNoticeTimerRef.current = window.setTimeout(() => {
        savedNoticeTimerRef.current = null;
        setSavedNotice(false);
      }, 2200);
      onSaved(target.sessionId, target.path);
      if (closeAfter) {
        onClose();
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [onClose, onError, onSaved, target, useSudoSave]);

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
        setDirty(update.state.doc.toString() !== savedContentRef.current);
      }
    });

    const layoutTheme = EditorView.theme({
      "&": { height: "100%" },
      ".cm-scroller": { overflow: "auto" },
    });

    const themeComp = themeCompartmentRef.current;
    const langComp = langCompartmentRef.current;
    const wrapComp = wrapCompartmentRef.current;
    savedContentRef.current = target.content;
    const state = EditorState.create({
      doc: target.content,
      extensions: [
        basicSetup,
        layoutTheme,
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
    setSavedNotice(false);
    setUseSudoSave(false);
    setConfirmDiscardOpen(false);
    setShowDiffPreview(false);
    setLineEnding(detectLineEnding(target.content));
    setBinaryWarning(detectBinaryContent(target.content));
    setAllowBinaryEdit(false);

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
      if (savedNoticeTimerRef.current !== null) {
        window.clearTimeout(savedNoticeTimerRef.current);
        savedNoticeTimerRef.current = null;
      }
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
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && (e.code === "KeyS" || e.key.toLowerCase() === "s")) {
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
            {!dirty && savedNotice && (
              <span role="status" style={{ color: "var(--tvx-emerald)", fontSize: 12, marginLeft: 8 }}>
                ● Сохранено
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
              title="Переключить окончания строк (LF / CRLF)"
              onClick={() => {
                setLineEnding((prev) => (prev === "CRLF" ? "LF" : "CRLF"));
                setDirty(true);
              }}
            >
              {lineEnding}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                if (!target || !editorViewRef.current) return;
                setDiffText(buildDiffSummary(savedContentRef.current, editorViewRef.current.state.doc.toString()));
                setShowDiffPreview((v) => !v);
              }}
            >
              {showDiffPreview ? "Скрыть Diff" : "Показать Diff"}
            </Button>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button onClick={attemptClose}>{dirty ? "Отмена" : "Закрыть"}</Button>
            <Button loading={saving} onClick={() => void handleSave(true)}>
              Сохранить и закрыть
            </Button>
            <Button variant="filled" loading={saving} onClick={() => void handleSave(false)}>
              Сохранить (Ctrl+S)
            </Button>
          </div>
        </div>
      }
    >
      {binaryWarning && !allowBinaryEdit && (
        <div
          role="alert"
          style={{
            height: 400,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 12,
            padding: 24,
            textAlign: "center",
            borderRadius: 10,
            border: "1px solid var(--tvx-warning)",
            background: "var(--tvx-bg)",
          }}
        >
          <strong style={{ color: "var(--tvx-warning)", fontSize: 14 }}>Файл похож на бинарный</strong>
          <span style={{ color: "var(--tvx-muted)", fontSize: 12.5, maxWidth: 420 }}>
            Файл похож на бинарный — редактирование и сохранение может повредить его содержимое.
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <Button onClick={attemptClose}>Закрыть</Button>
            <Button variant="filled" destructive onClick={() => setAllowBinaryEdit(true)}>
              Всё равно редактировать
            </Button>
          </div>
        </div>
      )}
      <div
        ref={setEditorHostNode}
        style={{
          display: showDiffPreview || (binaryWarning && !allowBinaryEdit) ? "none" : "block",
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
