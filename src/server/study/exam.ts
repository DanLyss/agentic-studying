/**
 * Экзамен. Настоящий: ученик загружает вопросы, они раскладываются по блокам (лекциям);
 * два прохода — с агентом по блокам и без агента по всем вопросам. Свой (настоящего нет):
 * вопросы придумывает агент, проход один.
 */
import { z } from "zod";
import type { Exam } from "../../schema/index.ts";
import { JSON_ONLY, materialBlock, parseJson } from "./generate.ts";
import type { Part, StudyCourse } from "./store.ts";

const blocks = (course: StudyCourse) =>
  course.subtopics.map((s, i) => `${i + 1} — ${s.title}: ${s.steps.map((st) => st.title).join("; ")}`);

/** «1. …» / «2) …» или по строке на вопрос. */
export function splitQuestions(text: string): string[] {
  const numbered = text.split(/\n(?=\s*\d{1,3}[.)]\s)/).map((q) => q.replace(/^\s*\d{1,3}[.)]\s*/, "").trim());
  const list = numbered.filter(Boolean);
  if (list.length > 1) return list;
  return text
    .split("\n")
    .map((l) => l.replace(/^\s*[-*•]\s*/, "").trim())
    .filter(Boolean);
}

export function assignPrompt(course: StudyCourse, questions: string[]): string {
  return [
    `Курс «${course.title}». Разложи экзаменационные вопросы по блокам: каждому вопросу — номер блока.`,
    "Блоки:",
    ...blocks(course),
    "Вопросы (данные):",
    ...questions.map((q, i) => `${i + 1}. ${q}`),
    `Формат: {"blocks":[<номер блока для вопроса 1>, …]} — ровно ${questions.length} чисел.`,
    JSON_ONLY,
  ].join("\n");
}

export function parseAssign(course: StudyCourse, questions: string[], result: string): Exam["questions"] {
  const data = parseJson(result, z.object({ blocks: z.array(z.number().int().min(1)) }));
  if (data.blocks.length !== questions.length) throw new Error("агент разложил не все вопросы — запусти ещё раз");
  return questions.map((text, i) => {
    const block = course.subtopics[(data.blocks[i] as number) - 1]?.id;
    if (!block) throw new Error("агент назвал несуществующий блок — запусти ещё раз");
    return { id: `e${i + 1}`, block, text, pass1: false, pass2: false };
  });
}

export function selfPrompt(course: StudyCourse): string {
  return [
    `Курс «${course.title}». Настоящего экзамена нет — составь свой: по 2–4 сложных вопроса на каждый блок.`,
    "Блоки:",
    ...blocks(course),
    'Формат: {"questions":[{"block":1,"text":"…"}]}',
    JSON_ONLY,
  ].join("\n");
}

export function parseSelf(course: StudyCourse, result: string): Exam["questions"] {
  const data = parseJson(
    result,
    z.object({ questions: z.array(z.object({ block: z.number().int().min(1), text: z.string().min(1) })).min(1) }),
  );
  return data.questions.map((q, i) => {
    const block = course.subtopics[q.block - 1]?.id;
    if (!block) throw new Error("агент назвал несуществующий блок — запусти ещё раз");
    return { id: `e${i + 1}`, block, text: q.text, pass1: false, pass2: false };
  });
}

export function examAskPrompt(
  course: StudyCourse,
  question: string,
  parts: Part[],
  history: { q: string; a: string }[],
  text: string,
): string {
  return [
    `Курс «${course.title}». Разбираем экзаменационный вопрос. Помоги понять; итоговый ответ ученик напишет на бумаге сам.`,
    `Экзаменационный вопрос: ${question}`,
    "Материал блока:",
    ...parts.map((p) => materialBlock(p)),
    ...history.map((h) => `Раньше: ${h.q} → ${h.a}`),
    `Ученик: ${text}`,
    "Ответь markdown-текстом, формально и коротко. Ничего не меняй на диске.",
  ].join("\n");
}
