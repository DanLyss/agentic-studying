import { type ReactNode, useCallback, useState } from "react";
import type { AgentJob } from "../../../lib/api.ts";
import { study } from "../../lib/api.ts";
import { useAgentJob } from "../../lib/use-agent-job.ts";
import { cn } from "../../lib/utils.ts";

export const field =
  "block w-full rounded-lg border-[1.5px] border-line bg-surface px-3.5 py-2 text-[15px] focus:border-accent focus:outline-none";
export const card = "rounded-xl bg-surface px-6 py-5 shadow-studio";

export function Button({
  children,
  onClick,
  disabled,
  primary,
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  primary?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "rounded-lg border px-4 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-45",
        primary ? "border-accent bg-accent text-white" : "border-line bg-surface hover:bg-surface-2",
      )}
    >
      {children}
    </button>
  );
}

/** Запрос с сообщением об ошибке. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = useCallback(async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run };
}

/**
 * Задача агента по курсу. Лог намеренно не показывается: в нём могла бы оказаться
 * лишняя подсказка (проверка домашки) или ответы квиза.
 */
export function useStudyJob(courseId: string, onDone: (job: AgentJob) => void) {
  const agent = useAgentJob({ course: courseId, kinds: ["study"], onDone });
  const action = useAction();
  const start = (path: string, body?: unknown) =>
    action.run(async () => agent.attach(await study<AgentJob>(`/courses/${courseId}${path}`, "POST", body)));
  const running = agent.running || action.busy;
  const failed = action.error ?? (agent.job?.status === "error" ? agent.job.error : undefined);
  const view = (
    <>
      {running && (
        <p className="my-3 flex items-center gap-3 text-sm text-muted">
          <span className="animate-pulse">Агент работает: {agent.job?.title}…</span>
          <Button onClick={agent.cancel}>Остановить</Button>
        </p>
      )}
      {failed && <p className="my-3 rounded-lg bg-bad-soft px-3.5 py-2 text-sm text-bad">{failed}</p>}
    </>
  );
  return { start, running, view };
}

/** Раскрывающийся блок: содержимое (и таймеры подсказок в нём) появляется только после открытия. */
export function Fold({
  title,
  initial = false,
  children,
}: {
  title: ReactNode;
  initial?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(initial);
  return (
    <details className={card} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">{title}</summary>
      {open && children}
    </details>
  );
}
