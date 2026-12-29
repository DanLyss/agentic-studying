/**
 * Файлы курса по лекциям.
 * - `<курс>/course.json` — план растёт: каждая лекция добавляет один блок (подтему) с 1–3 частями;
 * - `<курс>/_study/lNN.json` — исходный материал частей (страницы, конспект, отрезок записи);
 * - `<курс>/_media/` — картинки страниц и записи.
 * Домашки лежат ОТДЕЛЬНО (homeworkDir), вне папок, доступных агенту на чтение: квизы по теории
 * к домашке не должны её видеть.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { Course, Step } from "../../schema/index.ts";

export class StudyError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 422,
    message: string,
  ) {
    super(message);
  }
}

export const Part = z.object({
  step: z.string(),
  pages: z.array(z.object({ image: z.string(), text: z.string() })).default([]),
  /** Кусок конспекта лекции (текст). */
  notes: z.string().default(""),
  /** Расшифровка отрезка записи. */
  transcript: z.string().default(""),
  video: z.object({ file: z.string(), from: z.number(), to: z.number().optional() }).optional(),
});
export type Part = z.infer<typeof Part>;

export const LectureSource = z.object({
  lecture: z.string(),
  parts: z.array(Part).min(1),
  transcription: z.enum(["none", "running", "done", "error"]).default("none"),
  transcriptionError: z.string().optional(),
});
export type LectureSource = z.infer<typeof LectureSource>;

export async function writeJson(file: string, value: unknown) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

export async function load<T extends z.ZodType>(file: string, schema: T, what: string): Promise<z.infer<T>> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new StudyError(404, `${what}: не найдено`);
    throw e;
  }
  const res = schema.safeParse(JSON.parse(text));
  if (!res.success) throw new StudyError(422, `${what}: файл не прошёл схему`);
  return res.data;
}

/** Последовательные изменения одного файла. */
const queues = new Map<string, Promise<unknown>>();
export function locked<T>(key: string, task: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(task, task);
  queues.set(
    key,
    next.catch(() => {}),
  );
  return next;
}

export const sourceFile = (courseDir: string, lecture: string) => join(courseDir, "_study", `${lecture}.json`);
export const stepFile = (courseDir: string, lecture: string, step: string) => join(courseDir, lecture, `${step}.json`);
export const mediaDir = (courseDir: string) => join(courseDir, "_media");

export async function loadStudyCourse(courseDir: string) {
  const course = await load(join(courseDir, "course.json"), Course, "курс");
  if (!course.study) throw new StudyError(422, "это не курс по лекциям");
  return { ...course, study: course.study };
}
export type StudyCourse = Awaited<ReturnType<typeof loadStudyCourse>>;

export const loadSource = (courseDir: string, lecture: string) =>
  load(sourceFile(courseDir, lecture), LectureSource, `материалы ${lecture}`);

export const loadStepIfAny = (courseDir: string, lecture: string, step: string) =>
  load(stepFile(courseDir, lecture, step), Step, "шаг").catch((e) => {
    if (e instanceof StudyError && e.status === 404) return undefined;
    throw e;
  });
