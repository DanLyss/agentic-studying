import { useCallback, useEffect, useState } from "react";
import type { StudyCourseResponse } from "../../../lib/api.ts";
import type { Homework, Problem, StudySettings } from "../../../schema/index.ts";
import { study } from "../../lib/api.ts";
import { courseHref, stepHref } from "../../lib/use-hash-route.ts";
import { Markdown } from "../content/Markdown.tsx";
import { type Graded, StudyQuiz } from "./StudyQuiz.tsx";
import { Button, card, Fold, field, useAction, useStudyJob } from "./ui.tsx";

/** Минуты с момента, тикает раз в 15 секунд. */
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  return (iso: string) => Math.max(0, (now - Date.parse(iso)) / 60_000);
}

export function HomeworkPage({ courseId, id }: { courseId: string; id: string }) {
  const [hw, setHw] = useState<Homework>();
  const [course, setCourse] = useState<StudyCourseResponse>();
  const action = useAction();
  const base = `/courses/${courseId}/homework/${id}`;
  const reload = useCallback(async () => {
    setHw(await study<Homework>(base));
    setCourse(await study<StudyCourseResponse>(`/courses/${courseId}`));
  }, [base, courseId]);
  useEffect(() => {
    action.run(reload);
  }, [reload, action.run]);
  const job = useStudyJob(courseId, () => {
    action.run(reload);
  });

  if (!hw || !course) return <p className="text-muted">{action.error ?? "Загрузка…"}</p>;
  const settings = course.study;
  const labels = new Map<string, StudyCourseResponse["lectures"][number]["parts"][number] & { lecture: string }>(
    course.lectures.flatMap((l) => l.parts.map((p) => [`${l.id}/${p.step}`, { ...p, lecture: l.id }] as const)),
  );
  const ready =
    hw.topics.length > 0 &&
    hw.topics.every((k) => {
      const t = hw.quizzes[k];
      return t?.quiz.every((q) => t.solved.includes(q.id));
    });
  const post = (path: string, body?: unknown) =>
    action.run(async () => {
      await study(`${base}${path}`, "POST", body);
      await reload();
    });
  const jobPost = (path: string, body?: unknown) => job.start(`/homework/${id}${path}`, body);

  return (
    <div className="grid max-w-[900px] gap-5">
      <a href={courseHref(courseId)} className="text-sm text-accent">
        ← К курсу
      </a>
      <h1 className="text-[1.9rem] leading-tight font-[650]">{hw.title}</h1>
      {job.view}
      {action.error && <p className="text-sm text-bad">{action.error}</p>}

      {!hw.topics.length && (
        <div>
          <Button primary disabled={job.running} onClick={() => jobPost("/select")}>
            Выбрать, что повторить
          </Button>
        </div>
      )}

      {hw.topics.map((key) => {
        const part = labels.get(key);
        const topic = hw.quizzes[key];
        const passed = topic?.quiz.every((q) => topic.solved.includes(q.id));
        return (
          <Fold key={key} initial={!passed && !hw.startedAt} title={`${passed ? "✓ " : ""}${part?.title ?? key}`}>
            <div className="mt-3 grid gap-3">
              {part?.generated && (
                <a href={stepHref(courseId, part.lecture, part.step)} className="text-sm text-accent">
                  Слайды этой части →
                </a>
              )}
              {topic ? (
                <StudyQuiz
                  topic={topic}
                  storageKey={`hw:${hw.id}:${key}`}
                  timers={settings.timers}
                  submit={async (answers) => {
                    const r = await study<{ results: Graded; homework: Homework }>(
                      `${base}/topics/${key}/quiz`,
                      "POST",
                      { answers },
                    );
                    setHw(r.homework);
                    return r.results;
                  }}
                />
              ) : (
                <div>
                  <Button disabled={job.running} onClick={() => jobPost(`/topics/${key}/generate`)}>
                    Теория и квиз
                  </Button>
                </div>
              )}
            </div>
          </Fold>
        );
      })}

      {ready && (settings.kind === "math-programming" || (settings.kind === "programming" && hw.startedAt)) && (
        <Debug hw={hw} settings={settings} job={jobPost} busy={job.running} post={post} />
      )}
      {ready && settings.kind === "programming" && !(hw.debug && !hw.debug.endedAt) && (
        <Programming
          hw={hw}
          settings={settings}
          job={jobPost}
          busy={job.running}
          post={post}
          base={base}
          reload={reload}
        />
      )}
      {ready && settings.kind !== "programming" && (
        <Problems hw={hw} settings={settings} job={jobPost} busy={job.running} post={post} />
      )}
      {hw.topics.length > 0 && !ready && (
        <p className="text-sm text-muted">Решение откроется, когда на все вопросы будет верный ответ.</p>
      )}
    </div>
  );
}

type Solve = {
  hw: Homework;
  settings: StudySettings;
  busy: boolean;
  job: (path: string, body?: unknown) => void;
  post: (path: string, body?: unknown) => void;
};

function Programming({
  hw,
  settings,
  busy,
  job,
  post,
  base,
  reload,
}: Solve & { base: string; reload: () => Promise<void> }) {
  const since = useNow();
  const action = useAction();
  const [code, setCode] = useState("");
  const [stuck, setStuck] = useState("");
  const total = hw.overrideMin ?? hw.estimateMin ?? 120;
  const patch = (body: unknown) =>
    action.run(async () => {
      await study(base, "PATCH", body);
      await reload();
    });

  const estimate = (
    <form
      className="flex items-center gap-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        patch({ overrideMin: Number(new FormData(e.currentTarget).get("min")) });
      }}
    >
      Оценка времени, мин:
      <input key={total} name="min" type="number" min={10} defaultValue={total} className={`${field} w-28`} />
      <Button type="submit">Изменить</Button>
    </form>
  );
  if (!hw.startedAt) {
    return (
      <section className={`${card} grid gap-3`}>
        {estimate}
        <div>
          <Button primary onClick={() => post("/start")}>
            Начать решать
          </Button>
        </div>
      </section>
    );
  }
  const last = hw.checkins.at(-1);
  const sinceCheck = since(last?.at ?? hw.startedAt);
  const due = sinceCheck >= settings.timers.checkIn;
  const hintUsed = last && hw.stuck.some((s) => s.at > last.at);

  return (
    <section className={`${card} grid gap-4`}>
      {estimate}
      <p className="text-sm text-muted">
        Прошло {Math.floor(since(hw.startedAt))} мин. {last && `Готово примерно ${Math.round(last.percent)}%.`}
      </p>
      <div className="grid gap-2">
        <p className={due ? "font-semibold text-warn" : "text-sm text-muted"}>
          {due
            ? "Пора показать код: вставь всё, что написано сейчас."
            : `Следующая проверка через ${Math.ceil(settings.timers.checkIn - sinceCheck)} мин (можно и раньше).`}
        </p>
        <textarea
          className={`${field} font-mono text-xs`}
          rows={6}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <div>
          <Button
            primary={due}
            disabled={busy || !code.trim()}
            onClick={() => {
              job("/checkin", { code });
              setCode("");
            }}
          >
            Оценить прогресс
          </Button>
        </div>
      </div>
      {last?.behind && !hintUsed && (
        <div className="grid gap-2 rounded-lg bg-warn-soft p-3">
          <p className="text-sm font-semibold">Ты заметно отстаёшь от оценки. Где застрял? Сформулируй.</p>
          <textarea className={field} rows={3} value={stuck} onChange={(e) => setStuck(e.target.value)} />
          <div>
            <Button disabled={busy || !stuck.trim()} onClick={() => job("/stuck", { text: stuck })}>
              Получить маленькую подсказку
            </Button>
          </div>
        </div>
      )}
      {hw.stuck.map((s) => (
        <p key={s.at} className="rounded-lg bg-surface-2 px-3.5 py-2 text-sm">
          <b>{s.text}</b> — {s.hint}
        </p>
      ))}
      <GeneralQuestion hw={hw} busy={busy} job={job} />
      {action.error && <p className="text-sm text-bad">{action.error}</p>}
      {hw.doneAt ? (
        <p className="text-ok">Домашка завершена.</p>
      ) : (
        <div>
          <Button onClick={() => patch({ done: true })}>Я закончил</Button>
        </div>
      )}
    </section>
  );
}

function GeneralQuestion({ hw, busy, job }: Pick<Solve, "hw" | "busy" | "job">) {
  const [question, setQuestion] = useState("");
  return (
    <div className="grid gap-2 border-t border-line pt-3">
      <p className="text-sm font-semibold">Общий вопрос по языку или отладке (не про твой код)</p>
      <textarea className={field} rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} />
      <div>
        <Button disabled={busy || !question.trim()} onClick={() => job("/ask", { text: question })}>
          Спросить
        </Button>
      </div>
      {hw.asked.map((a) => (
        <div key={a.at} className="rounded-lg bg-surface-2 px-3.5 py-2 text-sm">
          <b>{a.text}</b>
          <Markdown>{a.answer}</Markdown>
          {a.section && <p className="text-accent">Разбирается в части {a.section} — повтори её.</p>}
        </div>
      ))}
    </div>
  );
}

/** Код написан, но не работает: свой запас времени, статус раз в debugCheckIn минут. */
function Debug({ hw, settings, busy, job, post }: Solve) {
  const since = useNow();
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState("");
  const debug = hw.debug && !hw.debug.endedAt ? hw.debug : undefined;
  if (!debug) {
    return (
      <div>
        <Button onClick={() => post("/debug", {})}>Код написан, но не работает — начать отладку</Button>
      </div>
    );
  }
  const last = debug.checkins.at(-1);
  const wait = settings.timers.debugCheckIn - since(last?.at ?? debug.startedAt);
  return (
    <section className={`${card} grid gap-3`}>
      <h2 className="font-semibold">Отладка</h2>
      <form
        className="flex items-center gap-2 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          post("/debug", { budgetMin: Number(new FormData(e.currentTarget).get("min")) });
        }}
      >
        Время на отладку, мин:
        <input
          key={debug.budgetMin}
          name="min"
          type="number"
          min={10}
          defaultValue={debug.budgetMin}
          className={`${field} w-28`}
        />
        <Button type="submit">Изменить</Button>
      </form>
      <p className="text-sm text-muted">
        Прошло {Math.floor(since(debug.startedAt))} из {debug.budgetMin} мин.{" "}
        {last && `Статус: примерно ${Math.round(last.percent)}% до рабочего решения.`}
      </p>
      {debug.checkins.map(
        (c) =>
          c.hint && (
            <p key={c.at} className="rounded-lg bg-warn-soft px-3.5 py-2 text-sm">
              {c.hint}
            </p>
          ),
      )}
      {wait > 0 ? (
        <p className="text-sm text-muted">Посмотрю статус через {Math.ceil(wait)} мин.</p>
      ) : (
        <div className="grid gap-2">
          <p className="font-semibold text-warn">Время проверки: вставь текущий код и что именно не работает.</p>
          <textarea
            className={`${field} font-mono text-xs`}
            rows={6}
            placeholder="Весь код"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          <textarea
            className={field}
            rows={3}
            placeholder="Ошибка или неверный вывод, что уже проверил"
            value={problem}
            onChange={(e) => setProblem(e.target.value)}
          />
          <div>
            <Button
              primary
              disabled={busy || !code.trim() || !problem.trim()}
              onClick={() => job("/debug/checkin", { code, problem })}
            >
              Отправить статус
            </Button>
          </div>
        </div>
      )}
      <GeneralQuestion hw={hw} busy={busy} job={job} />
      <div>
        <Button onClick={() => post("/debug", { done: true })}>Заработало — закончить отладку</Button>
      </div>
    </section>
  );
}

function Problems(props: Solve) {
  const current = props.hw.problems.find((p) => !p.doneAt);
  return (
    <>
      {props.hw.problems.map((p, i) => (
        <section key={p.id} className={card}>
          <h2 className="mb-2 font-semibold">
            {p.doneAt ? "✓ " : ""}Задача {i + 1}
          </h2>
          {p.doneAt || p === current ? <Markdown>{p.text}</Markdown> : <p className="text-muted">После предыдущей.</p>}
          {p === current && <ProblemSolving {...props} problem={p} />}
        </section>
      ))}
    </>
  );
}

function ProblemSolving({ problem, settings, busy, job, post }: Solve & { problem: Problem }) {
  const since = useNow();
  const [idea, setIdea] = useState("");
  const [question, setQuestion] = useState("");
  const path = `/problems/${problem.id}`;
  if (!problem.startedAt) {
    return (
      <Button primary onClick={() => post(`${path}/start`)}>
        Начать
      </Button>
    );
  }
  const sinceLast = since(problem.hints.at(-1)?.at ?? problem.startedAt);
  const ideasDue = sinceLast >= settings.timers.solveHint;
  const solutionOpen = problem.ideasAt && since(problem.ideasAt) >= settings.timers.solveSolution;

  return (
    <div className="mt-3 grid gap-3">
      <p className="text-sm text-muted">Прошло {Math.floor(since(problem.startedAt))} мин.</p>
      {problem.hints.map((h) => (
        <div key={h.at} className="rounded-lg bg-surface-2 px-3.5 py-2 text-sm">
          <p className="text-muted">Твои идеи: {h.idea || "—"}</p>
          <Markdown>{h.reply}</Markdown>
        </div>
      ))}
      {!problem.solution && ideasDue && (
        <div className="grid gap-2">
          <p className="font-semibold text-warn">Какие у тебя идеи?</p>
          <textarea className={field} rows={4} value={idea} onChange={(e) => setIdea(e.target.value)} />
          <div>
            <Button disabled={busy} onClick={() => job(`${path}/ideas`, { text: idea })}>
              Отправить идеи
            </Button>
          </div>
        </div>
      )}
      {!problem.solution && !ideasDue && (
        <p className="text-sm text-muted">Спрошу идеи через {Math.ceil(settings.timers.solveHint - sinceLast)} мин.</p>
      )}
      {!problem.solution && solutionOpen && (
        <div>
          <Button disabled={busy} onClick={() => job(`${path}/solution`)}>
            Не получается — показать решение
          </Button>
        </div>
      )}
      {problem.solution && (
        <>
          <Markdown className="rounded-lg bg-accent-soft p-3">{problem.solution}</Markdown>
          {problem.questions.map((q) => (
            <div key={q.text} className="text-sm">
              <b>{q.text}</b>
              <Markdown>{q.answer}</Markdown>
            </div>
          ))}
          <textarea
            className={field}
            rows={2}
            placeholder="Вопрос по решению"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <div>
            <Button disabled={busy || !question.trim()} onClick={() => job(`${path}/ask`, { text: question })}>
              Спросить
            </Button>
          </div>
        </>
      )}
      <div>
        <Button onClick={() => post(`${path}/done`)}>Дальше (задача закончена)</Button>
      </div>
    </div>
  );
}
