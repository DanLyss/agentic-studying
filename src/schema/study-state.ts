/** Состояние домашек и экзамена. Домашки хранятся вне папки курсов. */
import { z } from "zod";
import { IsoDateTime, Markdown, Slug } from "./common.ts";
import { StepKey } from "./progress.ts";
import { Question } from "./step.ts";

/** Теория и квиз по одному блоку; solved — id вопросов, на которые уже ответили верно. */
export const TopicQuiz = z.object({
  summary: Markdown.default(""),
  quiz: z.array(Question).default([]),
  solved: z.array(z.string()).default([]),
});
export type TopicQuiz = z.infer<typeof TopicQuiz>;

/** Задача домашки по математике. */
export const Problem = z.object({
  id: z.string(),
  text: Markdown,
  startedAt: IsoDateTime.optional(),
  /** Когда в последний раз спрашивали идеи. */
  ideasAt: IsoDateTime.optional(),
  hints: z.array(z.object({ at: IsoDateTime, idea: z.string(), reply: Markdown })).default([]),
  solution: Markdown.optional(),
  questions: z.array(z.object({ text: z.string(), answer: Markdown })).default([]),
  doneAt: IsoDateTime.optional(),
});
export type Problem = z.infer<typeof Problem>;

/** Отладка уже написанного кода: свой запас времени и проверки с редкой подсказкой. */
export const Debugging = z.object({
  startedAt: IsoDateTime,
  endedAt: IsoDateTime.optional(),
  budgetMin: z.number().int().positive(),
  checkins: z
    .array(
      z.object({ at: IsoDateTime, percent: z.number(), behind: z.boolean(), hint: Markdown.optional() }),
    )
    .default([]),
});
export type Debugging = z.infer<typeof Debugging>;

export const Homework = z.object({
  debug: Debugging.optional(),
  id: z.string().regex(/^hw-[0-9a-f]{8}$/),
  course: Slug,
  title: z.string().min(1),
  createdAt: IsoDateTime,
  /** То, что загрузил ученик (README, заготовки, условия). Квизы по теории этого не видят. */
  files: z.array(z.object({ name: z.string(), content: z.string() })).min(1),
  topics: z.array(StepKey).default([]),
  quizzes: z.record(StepKey, TopicQuiz).default({}),
  problems: z.array(Problem).default([]),
  /** Оценка времени агентом и поправка ученика, минуты. */
  estimateMin: z.number().int().positive().optional(),
  overrideMin: z.number().int().positive().optional(),
  startedAt: IsoDateTime.optional(),
  doneAt: IsoDateTime.optional(),
  checkins: z.array(z.object({ at: IsoDateTime, percent: z.number(), behind: z.boolean() })).default([]),
  stuck: z.array(z.object({ at: IsoDateTime, text: z.string(), hint: Markdown })).default([]),
  asked: z.array(z.object({ at: IsoDateTime, text: z.string(), answer: Markdown, section: z.string() })).default([]),
});
export type Homework = z.infer<typeof Homework>;

export const ExamQuestion = z.object({
  id: z.string(),
  block: Slug,
  text: Markdown,
  pass1: z.boolean().default(false),
  pass2: z.boolean().default(false),
});

export const Exam = z.object({
  questions: z.array(ExamQuestion).default([]),
  quizzes: z.record(Slug, TopicQuiz).default({}),
});
export type Exam = z.infer<typeof Exam>;
