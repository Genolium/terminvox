import { Button, Modal } from "glisse";
import { useTerminvoxStore } from "../store/useTerminvoxStore";

const SHORTCUT_GROUPS: Array<{
  title: string;
  items: Array<{ keys: string; description: string }>;
}> = [
  {
    title: "Глобальные и навигация",
    items: [
      { keys: "Ctrl/Cmd + K", description: "Командная палитра (хосты, сниппеты, темы, действия)" },
      { keys: "?  или  Ctrl + /", description: "Справочник горячих клавиш" },
      { keys: "Alt + 1 .. Alt + 6", description: "Переключение между Хосты / Терминал / SFTP / Туннели / Ключи / Сниппеты" },
      { keys: "Esc", description: "Закрыть открытую панель или модальное окно" },
    ],
  },
  {
    title: "Терминал и сплиты",
    items: [
      { keys: "Ctrl + F", description: "Поиск по буферу вывода (RegEx / Aa / счётчик совпадений)" },
      { keys: "Ctrl + I", description: "Вызвать VoxAI помощник с контекстом вывода" },
      { keys: "Ctrl + Shift + D / E", description: "Вертикальный / горизонтальный сплит панели" },
      { keys: "Alt + [ / ]", description: "Переключение фокуса между сплит-панелями" },
      { keys: "Ctrl + Shift + S", description: "Быстрая вставка сниппета с параметрами" },
      { keys: "Ctrl + Shift + Enter", description: "Развернуть активную панель (режим фокуса) / вернуть" },
      { keys: "Ctrl + Shift + C / V", description: "Копировать выделение / вставить из буфера (с защитой)" },
      { keys: "Ctrl + Shift + R / W", description: "Переподключить / закрыть активную панель" },
      { keys: "Ctrl + + / - / 0", description: "Изменить или сбросить размер шрифта терминала" },
      { keys: "Ctrl + Tab", description: "Переключение вкладок терминала" },
    ],
  },
  {
    title: "Файловый менеджер SFTP",
    items: [
      { keys: "Backspace", description: "Перейти в родительский каталог активной панели" },
      { keys: "F2 / F7", description: "Переименовать элемент / создать новую папку" },
      { keys: "Delete", description: "Удалить выбранный файл или группу отмеченных файлов" },
      { keys: "Ctrl/Cmd + S", description: "Сохранить изменения в редакторе удалённого файла" },
    ],
  },
];

export function KeyboardShortcutsModal() {
  const open = useTerminvoxStore((s) => s.shortcutsOpen);
  const setShortcutsOpen = useTerminvoxStore((s) => s.setShortcutsOpen);

  return (
    <Modal
      open={open}
      onOpenChange={setShortcutsOpen}
      title="Горячие клавиши Terminvox"
      size="md"
      footer={
        <Button variant="filled" onClick={() => setShortcutsOpen(false)}>
          Закрыть
        </Button>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group.title} aria-label={group.title}>
            <h4
              style={{
                fontSize: 12,
                fontWeight: 700,
                textTransform: "uppercase",
                letterSpacing: "0.05em",
                color: "var(--tvx-muted)",
                marginBottom: 8,
              }}
            >
              {group.title}
            </h4>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {group.items.map((item) => (
                <div
                  key={item.keys}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "6px 10px",
                    borderRadius: 10,
                    background: "var(--tvx-subtle)",
                    fontSize: 12.5,
                  }}
                >
                  <span style={{ color: "var(--tvx-text-secondary)" }}>{item.description}</span>
                  <kbd
                    style={{
                      fontFamily: "var(--tvx-mono)",
                      fontSize: 11.5,
                      padding: "2px 8px",
                      borderRadius: 6,
                      background: "var(--tvx-elevated)",
                      border: "1px solid var(--tvx-border)",
                      color: "var(--tvx-text)",
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                    }}
                  >
                    {item.keys}
                  </kbd>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Modal>
  );
}
