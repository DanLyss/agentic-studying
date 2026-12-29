import { useState } from "react";
import type { Question, TopicQuiz } from "../../../schema/index.ts";
import { Markdown } from "../content/Markdown.tsx";
import { CodeEditor } from "./CodeEditor.tsx";
import { Hint } from "./Hint.tsx";
import { Button, field, useAction } from "./ui.tsx";

export type Answer = { question: string; answer: number | string; grade?: "correct" | "wrong"; hinted?: boolean };
export type Graded = { question: string; correct: boolean }[];

/** Квиз к домашке и экзамену: вопрос остаётся, пока на него не ответят верно. */
export function StudyQuiz({
  topic,
  storageKey,
  timers,
  submit,
}: {
  topic: TopicQuiz;
  storageKey: string;
  timers: { quizHint: number; codingHint: number };
  submit: (answers: Answer[]) => Promise<Graded>;
}) {
  return (
    <div className="grid gap-5">
      {topic.summary && <Markdown className="leading-relaxed">{topic.summary}</Markdown>}
      {topic.quiz.map((q, i) => (
        <Item
          key={`${q.id}:${q.prompt}`}
          q={q}
          n={i + 1}
          solved={topic.solved.includes(q.id)}
          storageKey={`${storageKey}/${q.id}`}
          minutes={q.type === "code" ? timers.codingHint : timers.quizHint}
          submit={submit}
        />
      ))}
    </div>
  );
}

function Item({
  q,
  n,
  solved,
  storageKey,
  minutes,
  submit,
}: {
  q: Question;
  n: number;
  solved: boolean;
  storageKey: string;
  minutes: number;
  submit: (answers: Answer[]) => Promise<Graded>;
}) {
  const [answer, setAnswer] = useState<number | string>(q.type === "code" ? q.starter : "");
  const [hinted, setHinted] = useState(false);
  const [shown, setShown] = useState(false);
  const [wrong, setWrong] = useState(false);
  const action = useAction();
  const send = (grade?: "correct" | "wrong") =>
    action.run(async () => {
      const [r] = await submit([{ question: q.id, answer, grade, hinted }]);
      setWrong(!r?.correct);
      if (!r?.correct) setShown(false);
    });

  return (
    <div className="border-t border-line pt-4">
      <div className="mb-2 flex gap-1.5 font-semibold">
        <span>
          {solved ? "✓" : ""} {n}.
        </span>
        <Markdown className="min-w-0 flex-1 [&_p]:m-0">{q.prompt}</Markdown>
      </div>
      {solved ? (
        <p className="text-sm text-ok">Отвечено верно.</p>
      ) : (
        <div className="grid gap-2">
          {q.type === "mcq" ? (
            q.options.map((o, i) => (
              <label key={o} className="flex gap-2 rounded-lg border border-line px-3 py-2 text-[15px]">
                <input type="radio" name={storageKey} checked={answer === i} onChange={() => setAnswer(i)} />
                <Markdown className="min-w-0 flex-1 [&_p]:m-0">{o}</Markdown>
              </label>
            ))
          ) : q.type === "code" ? (
            <CodeEditor task={q} value={String(answer)} onChange={setAnswer} />
          ) : (
            <textarea className={field} rows={4} value={String(answer)} onChange={(e) => setAnswer(e.target.value)} />
          )}
          {q.hint && (
            <Hint
              storageKey={storageKey}
              minutes={minutes}
              text={q.hint}
              opened={hinted}
              onOpen={() => setHinted(true)}
            />
          )}
          {q.type === "open" && shown ? (
            <div className="rounded-lg bg-ok-soft px-3.5 py-2.5 text-[15px]">
              <Markdown>{q.reference}</Markdown>
              <ul className="list-disc pl-5 text-sm text-muted">
                {q.rubric.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              <div className="mt-2 flex gap-2">
                <Button onClick={() => send("correct")} disabled={action.busy}>
                  Ответил верно
                </Button>
                <Button onClick={() => send("wrong")} disabled={action.busy}>
                  Нет
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button
                primary
                disabled={action.busy || answer === ""}
                onClick={() => (q.type === "open" ? setShown(true) : send())}
              >
                {q.type === "open" ? "Сверить с эталоном" : "Проверить"}
              </Button>
            </div>
          )}
          {wrong && <p className="text-sm text-bad">Неверно — попробуй ещё раз. Вопрос вернётся в повторение.</p>}
          {action.error && <p className="text-sm text-bad">{action.error}</p>}
        </div>
      )}
    </div>
  );
}
