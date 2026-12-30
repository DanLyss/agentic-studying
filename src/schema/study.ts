import { z } from "zod";

/** Что ученик даёт системе по каждой лекции. baseline — курс по теме, как раньше (без study). */
export const MaterialsMode = z.enum(["notes", "slides", "video", "notes-video"]);
export const CourseKind = z.enum(["general", "math", "programming", "math-programming"]);
export const CodeLanguage = z.enum(["cpp", "python", "rust", "haskell"]);
export const ExamMode = z.enum(["none", "real", "self"]);

const Minutes = z.number().int().min(0).max(600);

export const Timers = z.object({
  /** Через сколько минут открывается подсказка к вопросу квиза и к задаче на код. */
  quizHint: Minutes.default(3),
  codingHint: Minutes.default(15),
  /** Домашка по математике: когда спрашивают идеи и когда открывается решение после этого. */
  solveHint: Minutes.default(20),
  solveSolution: Minutes.default(20),
  /** Домашка по программированию: как часто просят показать код. */
  checkIn: Minutes.min(1).default(30),
  /** Стадия отладки: как часто смотрят её статус. */
  debugCheckIn: Minutes.min(1).default(20),
});

export const StudySettings = z.object({
  materials: MaterialsMode,
  kind: CourseKind,
  /** Язык задач на код (для programming и math-programming). */
  language: CodeLanguage.optional(),
  homework: z.boolean().default(false),
  exam: ExamMode.default("none"),
  timers: Timers.prefault({}),
});

export type StudySettings = z.infer<typeof StudySettings>;
export type MaterialsMode = z.infer<typeof MaterialsMode>;
export type CourseKind = z.infer<typeof CourseKind>;
export type CodeLanguage = z.infer<typeof CodeLanguage>;

export const hasCode = (s: StudySettings) => s.kind === "programming" || s.kind === "math-programming";

/** Номер блока (лекции) и буква части: 2A, 2B, 4C. */
export const partLabel = (lecture: number, part: number) => `${lecture + 1}${"ABCDEFGH"[part] ?? part + 1}`;
