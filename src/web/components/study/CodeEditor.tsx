import { type KeyboardEvent, useState } from "react";
import type { RunCodeResponse } from "../../../lib/api.ts";
import type { Question } from "../../../schema/index.ts";
import { api } from "../../lib/api.ts";

type CodeTask = Extract<Question, { type: "code" }>;

/** Tab — отступ, Enter — сохраняет отступ строки. */
function onKey(e: KeyboardEvent<HTMLTextAreaElement>, set: (v: string) => void) {
  if (e.key !== "Tab" && e.key !== "Enter") return;
  if (e.metaKey || e.ctrlKey || e.altKey || (e.key === "Tab" && e.shiftKey)) return;
  e.preventDefault();
  const el = e.currentTarget;
  const { value, selectionStart: from, selectionEnd: to } = el;
  const line = value.slice(value.lastIndexOf("\n", from - 1) + 1, from);
  const insert = e.key === "Tab" ? "    " : `\n${line.match(/^\s*/)?.[0] ?? ""}`;
  set(value.slice(0, from) + insert + value.slice(to));
  requestAnimationFrame(() => el.setSelectionRange(from + insert.length, from + insert.length));
}

/** Редактор задачи на код: решение запускается на этой машине, видно вывод по каждому тесту. */
export function CodeEditor({
  task,
  value,
  onChange,
}: {
  task: CodeTask;
  value: string;
  onChange: (v: string) => void;
}) {
  const [result, setResult] = useState<RunCodeResponse>();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();

  const run = async () => {
    setRunning(true);
    setError(undefined);
    try {
      setResult(await api.runCode({ task, code: value }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="grid gap-2">
      <textarea
        value={value}
        spellCheck={false}
        autoCapitalize="off"
        aria-label={`Код решения, ${task.language}`}
        rows={Math.max(10, value.split("\n").length + 2)}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => onKey(e, onChange)}
        className="block w-full resize-y rounded-lg border-[1.5px] border-line bg-surface-2 px-3.5 py-2.5 font-mono text-[13.5px] leading-relaxed whitespace-pre focus:border-accent focus:outline-none"
      />
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <button
          type="button"
          onClick={run}
          disabled={running}
          className="rounded-lg border border-line bg-surface px-4 py-1.5 font-medium hover:bg-surface-2 disabled:opacity-50"
        >
          {running ? "Запускаем…" : "▶ Запустить тесты"}
        </button>
        <span className="text-muted">{task.language}</span>
        {result && (
          <span className={result.passed ? "font-semibold text-ok" : "font-semibold text-bad"}>
            {result.passed
              ? "Все тесты пройдены"
              : result.error
                ? "Не запустилось"
                : `Пройдено ${result.cases.filter((c) => c.ok).length} из ${task.cases.length}`}
          </span>
        )}
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
      {result?.error && <pre className="max-h-60 overflow-auto rounded-lg bg-bad-soft p-3 text-xs">{result.error}</pre>}
      {result?.cases
        .filter((c) => !c.ok)
        .slice(0, 3)
        .map((c) => (
          <pre key={`${c.stdin}|${c.expected}`} className="max-h-48 overflow-auto rounded-lg bg-bad-soft p-3 text-xs">
            {c.stdin && `ввод:\n${c.stdin}\n`}
            {`ожидалось:\n${c.expected}\nполучено:\n${c.actual}`}
            {c.error && `\n${c.error}`}
          </pre>
        ))}
    </div>
  );
}
