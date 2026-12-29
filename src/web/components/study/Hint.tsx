import { useEffect, useState } from "react";
import { Markdown } from "../content/Markdown.tsx";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // без хранилища таймер начнётся заново — не страшно
  }
}

/** Подсказка, открывающаяся через `minutes` после первого показа вопроса. */
export function Hint({
  storageKey,
  minutes,
  text,
  opened,
  onOpen,
}: {
  storageKey: string;
  minutes: number;
  text: string;
  opened: boolean;
  onOpen: () => void;
}) {
  const [start] = useState(() => {
    const saved = Number(read(`hint-start:${storageKey}`));
    if (saved > 0) return saved;
    write(`hint-start:${storageKey}`, String(Date.now()));
    return Date.now();
  });
  const [now, setNow] = useState(Date.now);
  const left = Math.max(0, Math.ceil((start + minutes * 60_000 - now) / 1000));
  useEffect(() => {
    if (left === 0 || opened) return;
    const t = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(t);
  }, [left, opened]);

  if (opened) {
    return (
      <div className="mt-3 rounded-r-lg border-l-[3px] border-warn bg-warn-soft px-3.5 py-2.5 text-[15px]">
        <Markdown>{text}</Markdown>
        <p className="mt-1 text-xs text-muted">Вопрос с подсказкой вернётся в повторение.</p>
      </div>
    );
  }
  return (
    <button type="button" disabled={left > 0} onClick={onOpen} className="mt-3 text-sm text-accent disabled:text-muted">
      {left > 0
        ? `Подсказка через ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`
        : "Открыть подсказку (вопрос уйдёт в повторение)"}
    </button>
  );
}
