import { useMemo, useState } from "react";
import { Button, Input, SearchField } from "glisse";
import { parseItermColorsXml, TERMIUS_THEMES, type TerminalTheme } from "@terminvox/core";
import { useTerminvoxStore } from "../store/useTerminvoxStore";

export function ThemeStudioView() {
  const snapshot = useTerminvoxStore((s) => s.snapshot);
  const setDefaultTheme = useTerminvoxStore((s) => s.setDefaultTheme);
  const addCustomTheme = useTerminvoxStore((s) => s.addCustomTheme);
  const setSessionTheme = useTerminvoxStore((s) => s.setSessionTheme);
  const activePaneId = useTerminvoxStore((s) => s.activePaneId);
  const splitRoot = useTerminvoxStore((s) => s.splitRoot);

  const [query, setQuery] = useState("");
  const [itermXml, setItermXml] = useState("");
  const [itermName, setItermName] = useState("Imported iTerm2");

  const allThemes: TerminalTheme[] = useMemo(
    () => [...snapshot.customThemes, ...TERMIUS_THEMES],
    [snapshot.customThemes]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allThemes;
    return allThemes.filter((t) => t.name.toLowerCase().includes(q) || t.category.includes(q));
  }, [allThemes, query]);

  const activeSessionId = (() => {
    if (!splitRoot || !activePaneId) return null;
    const find = (n: typeof splitRoot): string | null =>
      n.kind === "leaf" ? (n.paneId === activePaneId ? n.sessionId : null) : find(n.first) || find(n.second);
    return find(splitRoot);
  })();

  return (
    <div
      style={{
        height: "100%",
        padding: "70px 24px 24px",
        display: "flex",
        flexDirection: "column",
        gap: 16,
        overflowY: "auto",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16 }}>
        <div>
          <h2 style={{ fontSize: 17, fontWeight: 600 }}>Theme Studio · Полная коллекция ({allThemes.length} тем)</h2>
          <p style={{ fontSize: 13, color: "#9CA3AF" }}>
            Все темы Termius и Terminvox + импорт .itermcolors. Нажмите «Применить», чтобы обновить терминал на лету.
          </p>
        </div>
        <div style={{ width: 280 }}>
          <SearchField aria-label="Поиск темы" value={query} onValueChange={setQuery} placeholder="Dracula, Nord, Matrix..." />
        </div>
      </div>

      {/* Theme Grid */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(270px, 1fr))",
          gap: 12,
        }}
      >
        {filtered.map((th) => {
          const isCurrent = snapshot.defaultThemeId === th.id;
          return (
            <div
              key={th.id}
              style={{
                borderRadius: 12,
                border: isCurrent ? "1.5px solid #38BDF8" : "1px solid var(--tvx-border)",
                background: th.background,
                color: th.foreground,
                padding: 14,
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontWeight: 600, fontSize: 13.5 }}>{th.name}</span>
                <span style={{ fontSize: 11, opacity: 0.75 }}>{th.isDark ? "Dark" : "Light"}</span>
              </div>

              <div style={{ fontFamily: "var(--tvx-mono)", fontSize: 11.5, lineHeight: 1.5 }}>
                <div>
                  <span style={{ color: th.green }}>ops@prod</span>:<span style={{ color: th.blue }}>~/app</span>$ git status
                </div>
                <div style={{ color: th.yellow }}>modified: nginx.conf</div>
              </div>

              <div style={{ display: "flex", gap: 4 }}>
                {[th.red, th.green, th.yellow, th.blue, th.magenta, th.cyan].map((hex, idx) => (
                  <span key={idx} style={{ flex: 1, height: 6, background: hex }} />
                ))}
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", gap: 6, marginTop: 2 }}>
                <Button
                  size="sm"
                  variant={isCurrent ? "filled" : "glass"}
                  onClick={() => {
                    void setDefaultTheme(th.id);
                    if (activeSessionId) setSessionTheme(activeSessionId, th.id);
                  }}
                >
                  {isCurrent ? "Активна" : "Применить"}
                </Button>
                {activeSessionId && (
                  <Button size="sm" onClick={() => setSessionTheme(activeSessionId, th.id)}>
                    Только для вкладки
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* .itermcolors Importer */}
      <div
        style={{
          padding: 14,
          borderRadius: 14,
          border: "1px solid var(--tvx-border)",
          background: "var(--tvx-surface)",
          display: "flex",
          gap: 10,
          alignItems: "center",
        }}
      >
        <Input
          aria-label="Название импортируемой темы"
          size="sm"
          value={itermName}
          onValueChange={setItermName}
          placeholder="Название темы"
        />
        <div style={{ flex: 1 }}>
          <Input
            aria-label="XML содержимое .itermcolors"
            size="sm"
            value={itermXml}
            onValueChange={setItermXml}
            placeholder="Вставьте XML из файла .itermcolors..."
          />
        </div>
        <Button
          size="sm"
          variant="filled"
          onClick={async () => {
            if (!itermXml.trim()) return;
            const theme = parseItermColorsXml(itermXml, itermName);
            await addCustomTheme(theme);
            await setDefaultTheme(theme.id);
            setItermXml("");
          }}
        >
          Импортировать .itermcolors
        </Button>
      </div>
    </div>
  );
}
