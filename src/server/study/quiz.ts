/** Квизы к домашке и экзамену: проверка, «до верного ответа», промахи — в общую очередь повторения. */
import { z } from "zod";
import type { Question, TopicQuiz } from "../../schema/index.ts";
import { newCardId } from "../cards.ts";
import { localDate } from "../progress.ts";
import { updateProgressAndCards } from "../progress-store.ts";
import { runCode } from "./run-code.ts";
import { StudyError } from "./store.ts";

export const StudyAnswer = z.strictObject({
  question: z.string(),
  answer: z.union([z.number().int().min(0), z.string().max(100_000)]),
  /** Самооценка открытого ответа после сверки с эталоном. */
  grade: z.enum(["correct", "wrong"]).optional(),
  hinted: z.boolean().optional(),
});
export type StudyAnswer = z.infer<typeof StudyAnswer>;

async function isCorrect(q: Question, a: StudyAnswer): Promise<boolean> {
  if (q.type === "mcq") return a.answer === q.answer;
  if (q.type === "code") return typeof a.answer === "string" && (await runCode(q, a.answer)).passed;
  if (!a.grade) throw new StudyError(422, `${q.id}: для открытого вопроса нужна самооценка`);
  return a.grade === "correct";
}

export async function gradeTopic(topic: TopicQuiz, answers: StudyAnswer[]) {
  const results: { question: string; correct: boolean; hinted: boolean }[] = [];
  for (const a of answers) {
    const q = topic.quiz.find((x) => x.id === a.question);
    if (!q) throw new StudyError(422, `вопроса «${a.question}» нет`);
    results.push({ question: q.id, correct: await isCorrect(q, a), hinted: a.hinted === true });
  }
  const solved = [...new Set([...topic.solved, ...results.filter((r) => r.correct).map((r) => r.question)])];
  return { results, solved };
}

export const topicPassed = (t: TopicQuiz | undefined) =>
  !!t && t.quiz.length > 0 && t.quiz.every((q) => t.solved.includes(q.id));

/** Неверные и отвеченные с подсказкой — своими карточками на завтра. */
export async function queueMissed(courseDir: string, courseId: string, step: string, questions: Question[], now: Date) {
  if (!questions.length) return;
  await updateProgressAndCards(courseDir, courseId, (progress, store) => {
    const cards = [...store.cards];
    let queue = [...progress.reviewQueue];
    for (const q of questions) {
      let card = cards.find((c) => c.step === step && c.question.prompt === q.prompt);
      if (!card) {
        const id = newCardId();
        card = {
          id,
          step,
          from: { kind: "homework", at: now.toISOString() },
          question: { ...q, id },
          createdAt: now.toISOString(),
        };
        cards.push(card);
      }
      const key = `${step}/${card.id}`;
      queue = [
        ...queue.filter((r) => r.question !== key),
        { question: key, reason: "homework", due: localDate(now, 1), intervalDays: 1 },
      ];
    }
    return { progress: { ...progress, reviewQueue: queue }, cards: { ...store, cards } };
  });
}
