/** Промпты генерации и разбор ответов агента. Агент только отвечает JSON — файлы пишет сервер. */
import { z } from "zod";
import { type CodeLanguage, Question, SCHEMA_VERSION, Slide, Step } from "../../schema/index.ts";
import { hasCode } from "../../schema/study.ts";
import { runCode } from "./run-code.ts";
import type { Part, StudyCourse } from "./store.ts";

/** Первый JSON-объект ответа (в ```-блоке или без). */
export function parseJson<T extends z.ZodType>(text: string, schema: T): z.infer<T> {
  const fenced = text.match(/```(?:json)?\s*\n(\{[\s\S]*\})\s*\n```/)?.[1];
  const body = fenced ?? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    throw new Error("агент вернул не JSON — запусти ещё раз");
  }
  const res = schema.safeParse(raw);
  if (!res.success) {
    const why = res.error.issues.slice(0, 4).map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new Error(`ответ агента не прошёл схему (${why.join("; ")}) — запусти ещё раз`);
  }
  return res.data;
}

export const JSON_ONLY =
  "Ничего не меняй на диске. Ответь ОДНИМ объектом JSON в блоке ```json без другого текста; обратные слэши в строках (LaTeX) экранируй.";

export function quizRules(course: StudyCourse): string {
  const { kind, language } = course.study;
  const base = [
    "Правила квиза:",
    "- вопросы на понимание, трудные, формальные; без пересказа формулировок материала;",
    '- типы: {"id":"q1","type":"mcq","prompt","options":[…],"answer":<индекс>,"explain","hint"} и {"id","type":"open","prompt","reference","rubric":[1–5 критериев],"hint"};',
    "- hint — наводящая мысль, не ответ;",
  ];
  if (kind === "math" || kind === "math-programming") {
    base.push(
      "- курс математический: определения, формулировки, идеи доказательств, контрпримеры; формулы в LaTeX ($…$);",
    );
  }
  if (hasCode(course.study)) {
    base.push(
      `- 2 вопроса и 1 задача на код, вперемешку. Задача: {"id","type":"code","language":"${language ?? "cpp"}","prompt","starter","harness","cases":[{"stdin","stdout"}],"reference","hint"};`,
      "- задача короткая, но сложная: проверяет формальное понимание темы (не на смекалку). Программа = код ученика + harness (дописывается в конец того же файла, в нём main); тесты сравнивают stdout; минимум 3 теста; reference обязан проходить все тесты — сервер это проверит запуском; только стандартная библиотека.",
      "- prompt задачи полностью описывает, что написать (сигнатуры, поведение).",
    );
  } else base.push("- 3–4 вопроса, минимум один open и один mcq; задач на код не давай.");
  return base.join("\n");
}

/** Политика состава квиза и проверка эталонов задач запуском. */
export async function checkQuiz(course: StudyCourse, quiz: Question[]): Promise<Question[]> {
  const ids = new Set(quiz.map((q) => q.id));
  if (ids.size !== quiz.length) throw new Error("в квизе повторяются id — запусти ещё раз");
  for (const q of quiz) {
    if (q.type === "mcq" && q.answer >= q.options.length) throw new Error(`${q.id}: нет верного варианта`);
  }
  const code = quiz.filter((q) => q.type === "code");
  if (!hasCode(course.study)) {
    if (code.length) throw new Error("в курсе без программирования пришла задача на код — запусти ещё раз");
    return quiz;
  }
  const language: CodeLanguage = course.study.language ?? "cpp";
  if (!code.length || code.length === quiz.length) {
    throw new Error("в квизе должны быть и вопросы, и задача на код — запусти ещё раз");
  }
  for (const q of code) {
    if (q.language !== language) throw new Error(`задача не на языке курса (${language})`);
    const res = await runCode(q, q.reference);
    if (!res.passed) {
      const why = res.error ?? res.cases.find((c) => !c.ok)?.error ?? "вывод не совпал";
      throw new Error(`эталон задачи «${q.id}» не проходит свои тесты (${why.slice(0, 300)}) — запусти ещё раз`);
    }
  }
  return quiz;
}

export function materialBlock(part: Part, mediaPath?: string): string {
  const out: string[] = [];
  if (part.pages.length) {
    out.push("Страницы презентации лектора:");
    for (const p of part.pages) {
      out.push(`--- ${mediaPath ? `${mediaPath}/${p.image}` : p.image}`, p.text || "(без текста — открой картинку)");
    }
  }
  if (part.notes) out.push("Конспект лекции:", part.notes);
  if (part.transcript) out.push("Расшифровка записи (может содержать ошибки распознавания):", part.transcript);
  return out.join("\n");
}

const Meta = {
  title: z.string().min(1).max(120),
  goal: z.string().min(1),
  estMinutes: z.number().int().min(5).max(90),
};
const WithSlides = z.object({ ...Meta, slides: z.array(Slide).min(1), quiz: z.array(Question).min(1).max(8) });
const QuizOnly = z.object({ ...Meta, quiz: z.array(Question).min(1).max(8) });

/** Слайды делает модель только из конспекта без записи; презентацию лектора она не переписывает. */
export const writesSlides = (course: StudyCourse) => course.study.materials === "notes";

export function partPrompt(course: StudyCourse, label: string, part: Part, mediaPath?: string): string {
  const slides = writesSlides(course);
  return [
    `Курс «${course.title}», часть лекции ${label}. Обзор курса (только контекст, не учебный материал): ${course.description}`,
    "Занятие по части рассчитано на 25–35 минут.",
    slides
      ? 'Сделай по конспекту слайды (6–8) и квиз. Формат: {"title","goal","estMinutes","slides":[…],"quiz":[…]}. Слайды: {"id":"s1","kind":"text","title","body","callout"?} | {"id","kind":"code","title","lang","code","annotations":[{"lines":[1,2],"title","body"}]} | {"id","kind":"formula","title","tex","terms":[{"name","body"}]} | {"id","kind":"diagram","title","mermaid"}. Всё — только из конспекта.'
      : 'Слайды НЕ пиши: ученик смотрит материал лектора как есть. Составь только квиз. Формат: {"title","goal","estMinutes","quiz":[…]}.',
    "",
    quizRules(course),
    "",
    materialBlock(part, mediaPath),
    "",
    JSON_ONLY,
  ].join("\n");
}

/** Слайды, которые сервер собирает из материала лектора сам. */
export function lectorSlides(part: Part): Slide[] {
  const out: unknown[] = [];
  if (part.video) {
    out.push({
      id: "video",
      kind: "video",
      title: "Запись лекции",
      video: part.video.file,
      from: part.video.from,
      to: part.video.to,
    });
  }
  // В режиме «конспект + видео» конспект в семестре не показывается слайдами.
  for (const [i, p] of part.pages.entries()) {
    out.push({ id: `p${i + 1}`, kind: "page", title: `Слайд ${i + 1}`, image: p.image, text: p.text });
  }
  return out.map((s) => Slide.parse(s));
}

export async function parsePart(course: StudyCourse, lecture: string, part: Part, result: string): Promise<Step> {
  const slides = writesSlides(course);
  const data = parseJson(result, slides ? WithSlides : QuizOnly);
  const quiz = await checkQuiz(course, data.quiz);
  return Step.parse({
    schemaVersion: SCHEMA_VERSION,
    subtopic: lecture,
    id: part.step,
    title: data.title,
    goal: data.goal,
    estMinutes: data.estMinutes,
    slides:
      "slides" in data
        ? data.slides
        : lectorSlides(course.study.materials === "notes-video" ? { ...part, pages: [] } : part),
    quiz,
  });
}

export const ExamSlides = z.object({ slides: z.array(Slide).min(1) });
export function examSlidesPrompt(course: StudyCourse, label: string, part: Part, mediaPath?: string): string {
  return [
    `Курс «${course.title}», часть ${label}. Подготовка к экзамену: сделай по конспекту 6–8 слайдов (без квиза).`,
    'Формат: {"slides":[{"id":"e1","kind":"text","title","body"} | {"id","kind":"formula","title","tex","terms":[]} | {"id","kind":"code","title","lang","code","annotations":[]} | {"id","kind":"diagram","title","mermaid"}]}.',
    materialBlock(part, mediaPath),
    JSON_ONLY,
  ].join("\n");
}
