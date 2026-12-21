import { useMemo, useRef, useState } from "react";
import { Button, Input, SearchField, Switch } from "glisse";
import { parseItermColorsXml, TERMINVOX_THEMES, type TerminalTheme } from "@terminvox/core";
import { useTerminvoxStore } from "../../store/useTerminvoxStore";

export function SettingsThemesTab({
  setFeedback,
}: {
  setFeedback: (msg: string | null, isError?: boolean) => void;
}) {
  const customThemes = useTerminvoxStore((s) => s.snapshot.customThemes);
  const defaultThemeId = useTerminvoxStore((s) => s.snapshot.defaultThemeId);
  const setDefaultTheme = useTerminvoxStore((s) => s.setDefaultTheme);
  const addCustomTheme = useTerminvoxStore((s) => s.addCustomTheme);
  const terminalFontSize = useTerminvoxStore((s) => s.terminalFontSize);
  const setTerminalFontSize = useTerminvoxStore((s) => s.setTerminalFontSize);
  const cursorBlink = useTerminvoxStore((s) => s.cursorBlink);
  const setCursorBlink = useTerminvoxStore((s) => s.setCursorBlink);
  const terminalSyntaxHighlight = useTerminvoxStore((s) => s.terminalSyntaxHighlight);
  const setTerminalSyntaxHighlight = useTerminvoxStore((s) => s.setTerminalSyntaxHighlight);
  const copyOnSelect = useTerminvoxStore((s) => s.copyOnSelect);
  const setCopyOnSelect = useTerminvoxStore((s) => s.setCopyOnSelect);
  const rightClickPaste = useTerminvoxStore((s) => s.rightClickPaste);
  const setRightClickPaste = useTerminvoxStore((s) => s.setRightClickPaste);

  const [themeQuery, setThemeQuery] = useState("");
  const [themeFilter, setThemeFilter] = useState<
    "all" | "dark" | "light" | "custom" | "core" | "dev" | "modern" | "retro" | "specialty"
  >("all");
  const [itermName, setItermName] = useState("");
  const [itermXml, setItermXml] = useState("");
  const itermInputRef = useRef<HTMLInputElement | null>(null);

  const allThemes: TerminalTheme[] = useMemo(
    () => [...customThemes, ...TERMINVOX_THEMES],
    [customThemes]
  );

  const filteredThemes = useMemo(() => {
    const q = themeQuery.trim().toLowerCase();
    return allThemes.filter((t) => {
      if (themeFilter === "dark" && !t.isDark) return false;
      if (themeFilter === "light" && t.isDark) return false;
      if (
        themeFilter !== "all" &&
        themeFilter !== "dark" &&
        themeFilter !== "light" &&
        t.category !== themeFilter
      ) {
        return false;
      }
      if (!q) return true;
      return t.name.toLowerCase().includes(q) || t.category.includes(q) || t.id.toLowerCase().includes(q);
    });
  }, [allThemes, themeFilter, themeQuery]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Шрифт терминала: {terminalFontSize}px</span>
            <Button size="sm" onClick={() => setTerminalFontSize(terminalFontSize - 1)}>
              A-
            </Button>
            <Button size="sm" onClick={() => setTerminalFontSize(terminalFontSize + 1)}>
              A+
            </Button>
          </div>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap" }}>
            <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Мигающий курсор</span>
            <Switch aria-label="Мигающий курсор" checked={cursorBlink} onCheckedChange={setCursorBlink} />
          </div>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap" }}>
            <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Подсветка синтаксиса</span>
            <Switch
              aria-label="Подсветка синтаксиса"
              checked={terminalSyntaxHighlight}
              onCheckedChange={setTerminalSyntaxHighlight}
            />
          </div>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap" }}>
            <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>Копировать выделение</span>
            <Switch
              aria-label="Копировать при выделении текста"
              checked={copyOnSelect}
              onCheckedChange={setCopyOnSelect}
            />
          </div>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8, whiteSpace: "nowrap" }}>
            <span style={{ fontSize: 12.5, color: "var(--tvx-muted)" }}>ПКМ — вставка</span>
            <Switch
              aria-label="Вставка правой кнопкой мыши"
              checked={rightClickPaste}
              onCheckedChange={setRightClickPaste}
            />
          </div>
        </div>
        <div style={{ width: "100%" }}>
          <SearchField aria-label="Поиск темы" size="sm" value={themeQuery} onValueChange={setThemeQuery} placeholder="Dracula, Nord..." />
        </div>
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {(
          [
            ["all", "Все"],
            ["dark", "Тёмные"],
            ["light", "Светлые"],
            ["core", "Core"],
            ["dev", "Dev"],
            ["modern", "Modern"],
            ["retro", "Retro"],
            ["specialty", "Specialty"],
            ["custom", "Custom"],
          ] as const
        ).map(([cat, label]) => (
          <Button
            key={cat}
            size="sm"
            variant={themeFilter === cat ? "filled" : "glass"}
            onClick={() => setThemeFilter(cat)}
          >
            {label}
          </Button>
        ))}
      </div>

      <div
        style={{
          maxHeight: 280,
          overflowY: "auto",
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(195px, 1fr))",
          gap: 8,
        }}
      >
        {filteredThemes.map((th) => {
          const isCurrent = defaultThemeId === th.id;
          return (
            <button
              key={th.id}
              type="button"
              onClick={() => void setDefaultTheme(th.id)}
              style={{
                textAlign: "left",
                padding: 10,
                borderRadius: 10,
                border: isCurrent ? "1.5px solid var(--tvx-accent)" : "1px solid var(--tvx-border)",
                background: th.background,
                color: th.foreground,
                cursor: "pointer",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, fontWeight: 600 }}>
                <span>{th.name}</span>
                {isCurrent && <span style={{ color: "var(--tvx-accent)" }}>●</span>}
              </div>
              <div
                style={{
                  fontFamily: "var(--tvx-mono)",
                  fontSize: 10.5,
                  lineHeight: 1.35,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                <span style={{ color: th.brightRed, fontWeight: 700 }}>root</span>
                <span style={{ color: th.brightBlack }}>@</span>
                <span style={{ color: th.brightMagenta, fontWeight: 700 }}>vps</span>
                <span style={{ color: th.brightBlack }}>:</span>
                <span style={{ color: th.brightCyan, fontWeight: 700 }}>/etc</span>
                <span style={{ color: th.brightRed, fontWeight: 700 }}># </span>
                <span style={{ color: th.brightGreen, fontWeight: 700 }}>ls</span>{" "}
                <span style={{ color: th.brightYellow, fontWeight: 700 }}>-la</span>
              </div>
              <div style={{ display: "flex", gap: 3 }}>
                {[th.red, th.green, th.yellow, th.blue, th.magenta, th.cyan].map((hex, i) => (
                  <span key={i} style={{ flex: 1, height: 4, background: hex }} />
                ))}
              </div>
            </button>
          );
        })}
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 130px", minWidth: 0 }}>
          <Input aria-label="Имя .itermcolors темы" size="sm" value={itermName} onValueChange={setItermName} placeholder="Имя темы" />
        </div>
        <div style={{ flex: "2 1 170px", minWidth: 0 }}>
          <Input aria-label="XML .itermcolors" size="sm" value={itermXml} onValueChange={setItermXml} placeholder="XML из .itermcolors..." />
        </div>
        <input
          ref={itermInputRef}
          type="file"
          aria-label="Выбрать файл .itermcolors"
          accept=".itermcolors,application/xml,text/xml"
          className="tvx-sr-only"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            try {
              const xmlText = await file.text();
              const inferredName = itermName.trim() || file.name.replace(/\.itermcolors$/i, "");
              const theme = parseItermColorsXml(xmlText, inferredName || "Custom iTerm2");
              await addCustomTheme(theme);
              await setDefaultTheme(theme.id);
              setFeedback(`Тема "${theme.name}" импортирована из файла.`);
            } catch (err) {
              setFeedback(err instanceof Error ? err.message : "Не удалось разобрать .itermcolors файл.", true);
            } finally {
              e.target.value = "";
            }
          }}
        />
        <Button size="sm" onClick={() => itermInputRef.current?.click()}>
          Файл .itermcolors
        </Button>
        <Button
          size="sm"
          onClick={async () => {
            if (!itermXml.trim()) return;
            try {
              const theme = parseItermColorsXml(itermXml, itermName.trim() || "Custom iTerm2");
              await addCustomTheme(theme);
              await setDefaultTheme(theme.id);
              setItermXml("");
              setFeedback(`Тема "${theme.name}" добавлена.`);
            } catch (err) {
              setFeedback(err instanceof Error ? err.message : "Не удалось разобрать XML .itermcolors.", true);
            }
          }}
        >
          Импорт XML
        </Button>
      </div>
    </div>
  );
}
