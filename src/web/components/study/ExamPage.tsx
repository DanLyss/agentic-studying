import { useCallback, useEffect, useState } from "react";
import type { StudyCourseResponse, StudyLecture } from "../../../lib/api.ts";
import type { Exam } from "../../../schema/index.ts";
import { study } from "../../lib/api.ts";
import { courseHref, stepHref } from "../../lib/use-hash-route.ts";
import { Markdown } from "../content/Markdown.tsx";
import { type Graded, StudyQuiz } from "./StudyQuiz.tsx";
import { Button, card, field, useAction, useStudyJob } from "./ui.tsx";

type Question = Exam["questions"][number];

export function ExamPage({ courseId }: { courseId: string }) {
  const [exam, setExam] = useState<Exam>();
  const [course, setCourse] = useState<StudyCourseResponse>();
  const [list, setList] = useState("");
  const action = useAction();
  const base = `/courses/${courseId}/exam`;
  const reload = useCallback(async () => {
    setExam(await study<Exam>(base));
    setCourse(await study<StudyCourseResponse>(`/courses/${courseId}`));
  }, [base, courseId]);
  useEffect(() => {
    action.run(reload);
  }, [reload, action.run]);
  const job = useStudyJob(courseId, () => {
    action.run(reload);
  });
  if (!exam || !course) return <p className="text-muted">{action.error ?? "Загрузка…"}</p>;

  const real = course.study.exam === "real";
  const firstDone = exam.questions.length > 0 && exam.questions.every((q) => q.pass1);
  const mark = (q: Question, body: { pass1?: boolean; pass2?: boolean }) =>
    action.run(async () => setExam(await study<Exam>(`${base}/questions/${q.id}`, "PATCH", body)));

  return (
    <div className="grid max-w-[900px] gap-5">
      <a href={courseHref(courseId)} className="text-sm text-accent">
        ← К курсу
      </a>
      <h1 className="text-[1.9rem] leading-tight font-[650]">{real ? "Подготовка к экзамену" : "Свой экзамен"}</h1>
      {job.view}
      {action.error && <p className="text-sm text-bad">{action.error}</p>}

      {!exam.questions.length &&
        (real ? (
          <div className={`${card} grid gap-2`}>
            <p className="text-sm">Вставь список экзаменационных вопросов: по одному в строке или с номерами.</p>
            <textarea className={field} rows={10} value={list} onChange={(e) => setList(e.target.value)} />
            <div>
              <Button
                primary
                disabled={job.running || !list.trim()}
                onClick={() => job.start("/exam/questions", { text: list })}
              >
                Разложить по блокам
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Button primary disabled={job.running} onClick={() => job.start("/exam/questions")}>
              Составить вопросы
            </Button>
          </div>
        ))}

      {course.lectures.map((l, i) => {
        const questions = exam.questions.filter((q) => q.block === l.id);
        if (!questions.length) return null;
        return (
          <Block
            key={l.id}
            courseId={courseId}
            lecture={l}
            n={i + 1}
            exam={exam}
            course={course}
            questions={questions}
            busy={job.running}
            start={job.start}
            setExam={setExam}
            mark={mark}
          />
        );
      })}

      {real && firstDone && (
        <section className={`${card} grid gap-2`}>
          <h2 className="font-semibold">Второй проход: все вопросы, без агента, на бумаге</h2>
          {exam.questions.map((q) => (
            <label key={q.id} className="flex gap-2">
              <input type="checkbox" checked={q.pass2} onChange={(e) => mark(q, { pass2: e.target.checked })} />
              <Markdown className="[&_p]:m-0">{q.text}</Markdown>
            </label>
          ))}
        </section>
      )}
    </div>
  );
}

function Block({
  courseId,
  lecture,
  n,
  exam,
  course,
  questions,
  busy,
  start,
  setExam,
  mark,
}: {
  courseId: string;
  lecture: StudyLecture;
  n: number;
  exam: Exam;
  course: StudyCourseResponse;
  questions: Question[];
  busy: boolean;
  start: (path: string, body?: unknown) => void;
  setExam: (e: Exam) => void;
  mark: (q: Question, body: { pass1: boolean }) => void;
}) {
  const topic = exam.quizzes[lecture.id];
  const passed = topic?.quiz.every((q) => topic.solved.includes(q.id));
  const done = questions.every((q) => q.pass1);
  return (
    <details className={card}>
      <summary className="cursor-pointer font-semibold">
        {done ? "✓ " : ""}Блок {n}. {lecture.title}
      </summary>
      <div className="mt-3 grid gap-4">
        <p className="flex flex-wrap gap-3 text-sm">
          1. Повтори слайды:
          {lecture.parts.map((p) =>
            p.generated ? (
              <a key={p.step} href={stepHref(courseId, lecture.id, p.step)} className="text-accent">
                {p.label}
              </a>
            ) : (
              <span key={p.step} className="text-muted">
                {p.label} (ещё не сделана — в курсе)
              </span>
            ),
          )}
        </p>
        <p className="text-sm">2. Квиз по блоку</p>
        {topic ? (
          <StudyQuiz
            topic={topic}
            storageKey={`exam:${courseId}:${lecture.id}`}
            timers={course.study.timers}
            submit={async (answers) => {
              const r = await study<{ results: Graded; exam: Exam }>(
                `/courses/${courseId}/exam/blocks/${lecture.id}/quiz`,
                "POST",
                { answers },
              );
              setExam(r.exam);
              return r.results;
            }}
          />
        ) : (
          <div>
            <Button disabled={busy} onClick={() => start(`/exam/blocks/${lecture.id}/generate`)}>
              Сделать квиз
            </Button>
          </div>
        )}
        <p className="text-sm">3. Разбери каждый вопрос с агентом, затем напиши ответ на бумаге сам.</p>
        {questions.map((q) => (
          <ExamQuestion key={q.id} courseId={courseId} q={q} canMark={!!passed} mark={mark} />
        ))}
      </div>
    </details>
  );
}

function ExamQuestion({
  courseId,
  q,
  canMark,
  mark,
}: {
  courseId: string;
  q: Question;
  canMark: boolean;
  mark: (q: Question, body: { pass1: boolean }) => void;
}) {
  const [history, setHistory] = useState<{ q: string; a: string }[]>([]);
  const [text, setText] = useState("");
  const [asked, setAsked] = useState<string>();
  const job = useStudyJob(courseId, (j) => {
    // Задача одна на курс: берём ответ только на свой вопрос.
    if (asked && j.status === "done" && j.result) {
      setHistory((h) => [...h, { q: asked, a: j.result as string }]);
      setAsked(undefined);
    }
  });
  return (
    <div className="grid gap-2 border-t border-line pt-3">
      <Markdown className="font-medium [&_p]:m-0">{q.text}</Markdown>
      {!q.pass1 && (
        <>
          {history.map((h) => (
            <div key={h.q} className="rounded-lg bg-surface-2 px-3.5 py-2 text-sm">
              <b>{h.q}</b>
              <Markdown>{h.a}</Markdown>
            </div>
          ))}
          {job.view}
          <div className="flex gap-2">
            <input
              className={field}
              placeholder="Спросить агента по этому вопросу"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <Button
              disabled={job.running || !text.trim()}
              onClick={() => {
                setAsked(text);
                job.start("/exam/ask", { question: q.id, text, history: history.slice(-8) });
                setText("");
              }}
            >
              Спросить
            </Button>
          </div>
        </>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={q.pass1}
          disabled={!canMark}
          onChange={(e) => mark(q, { pass1: e.target.checked })}
        />
        Написал ответ на бумаге {!canMark && <span className="text-muted">(после квиза блока)</span>}
      </label>
    </div>
  );
}
