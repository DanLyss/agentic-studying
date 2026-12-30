/** API курса по лекциям: лекции, части, домашки, экзамен. Монтируется в /api/study. */
import { randomBytes } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { StudyCourseResponse, StudyLecture } from "../../lib/api.ts";
import { Exam, Homework, MediaName, Slug, StepId, StudySettings, type TopicQuiz } from "../../schema/index.ts";
import { hasCode, partLabel } from "../../schema/study.ts";
import { JobConflict, type JobManager } from "../agent/jobs.ts";
import { assignPrompt, examAskPrompt, parseAssign, parseSelf, selfPrompt, splitQuestions } from "./exam.ts";
import { ExamSlides, examSlidesPrompt, parseJson, parsePart, partPrompt } from "./generate.ts";
import * as hw from "./homework.ts";
import { addLecture, assignTranscript, createStudyCourse, transcribe } from "./lectures.ts";
import { gradeTopic, queueMissed, StudyAnswer, topicPassed } from "./quiz.ts";
import {
  load,
  loadSource,
  loadStepIfAny,
  loadStudyCourse,
  locked,
  mediaDir,
  type Part,
  type StudyCourse,
  StudyError,
  sourceFile,
  stepFile,
  writeJson,
} from "./store.ts";

export type StudyOptions = {
  learningDir: string;
  /** Вне learningDir и папок, открытых агенту на чтение. */
  homeworkDir: string;
  jobs?: JobManager;
  now?: () => Date;
};

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
};

const Text = z.string().trim().min(1).max(20_000);
const HwId = Homework.shape.id;

export function studyRoutes({ learningDir, homeworkDir, jobs, now = () => new Date() }: StudyOptions) {
  const app = new Hono();
  const root = resolve(learningDir);

  app.onError((e, c) => {
    if (e instanceof StudyError) return c.json({ error: e.message }, e.status);
    if (e instanceof JobConflict) return c.json({ error: e.message }, 409);
    if (e instanceof z.ZodError) return c.json({ error: "некорректный запрос" }, 400);
    throw e;
  });

  const param = (c: Context, name: string, schema: z.ZodType<string> = Slug) => schema.parse(c.req.param(name));
  const body = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> =>
    schema.parse(await c.req.json().catch(() => undefined));
  const courseDir = (id: string) => join(root, id);
  const courseOf = (c: Context) => loadStudyCourse(courseDir(param(c, "id")));
  const iso = () => now().toISOString();

  /** Запустить агента (только ответ текстом); save разбирает ответ и пишет файлы. */
  function ask(c: Context, course: string, title: string, prompt: string, save: (result: string) => Promise<unknown>) {
    if (!jobs) throw new StudyError(409, "агент не настроен");
    const job = jobs.start(
      { kind: "study", course, text: title },
      { prompt, after: async ({ result }) => String((await save(result)) ?? "готово") },
    );
    return c.json(job, 202);
  }

  const mediaPath = (course: string) => join(courseDir(course), "_media");

  function findPart(course: StudyCourse, lecture: string, step: string) {
    const i = course.subtopics.findIndex((s) => s.id === lecture);
    const j = course.subtopics[i]?.steps.findIndex((s) => s.id === step) ?? -1;
    if (i < 0 || j < 0) throw new StudyError(404, "такой части нет в плане");
    return { label: partLabel(i, j), key: `${lecture}/${step}` };
  }

  async function partSource(course: string, lecture: string, step: string): Promise<Part> {
    const part = (await loadSource(courseDir(course), lecture)).parts.find((p) => p.step === step);
    if (!part) throw new StudyError(404, "нет материала части");
    return part;
  }

  /* ---------------- Курс и лекции ---------------- */

  app.post("/courses", async (c) => {
    const data = await body(
      c,
      z.strictObject({
        title: z.string().trim().min(2).max(120),
        overview: z.string().trim().min(1).max(20_000),
        lang: z.string().max(10).default("ru"),
        study: StudySettings,
      }),
    );
    return c.json(await createStudyCourse(root, data, now()), 201);
  });

  app.patch("/courses/:id/settings", async (c) => {
    const course = await courseOf(c);
    const data = await body(c, StudySettings.pick({ homework: true, exam: true, timers: true }));
    const next = { ...course, study: { ...course.study, ...data } };
    await locked(join(courseDir(course.id), "course.json"), () =>
      writeJson(join(courseDir(course.id), "course.json"), next),
    );
    return c.json(next.study);
  });

  app.get("/courses/:id", async (c) => {
    const course = await courseOf(c);
    const dir = courseDir(course.id);
    const lectures: StudyLecture[] = [];
    for (const [i, s] of course.subtopics.entries()) {
      const source = await loadSource(dir, s.id);
      lectures.push({
        id: s.id,
        title: s.title,
        transcription: source.transcription,
        transcriptionError: source.transcriptionError,
        hasVideo: source.parts.some((p) => p.video),
        parts: s.steps.map((st, j) => ({
          step: st.id,
          label: partLabel(i, j),
          title: st.title,
          generated: existsSync(stepFile(dir, s.id, st.id)),
        })),
      });
    }
    const homework = (await listHomework(course.id)).map((h) => ({ id: h.id, title: h.title, done: !!h.doneAt }));
    return c.json<StudyCourseResponse>({ study: course.study, lectures, homework });
  });

  app.post("/courses/:id/lectures", async (c) => {
    const id = param(c, "id");
    const form = await c.req.parseBody({ all: true });
    const raw = form.files;
    const files = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((f): f is File => typeof f !== "string");
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
    const added = await addLecture(root, id, {
      files,
      title: str(form.title),
      videoPath: str(form.videoPath),
      transcript: str(form.transcript),
    });
    if (added.needsTranscript) transcribe(root, id, added.lecture).catch(() => {});
    return c.json(added, 201);
  });

  app.put("/courses/:id/lectures/:lecture/transcript", async (c) => {
    const course = await courseOf(c);
    const lecture = param(c, "lecture");
    const { text } = await body(c, z.strictObject({ text: z.string().trim().min(1).max(2_000_000) }));
    const dir = courseDir(course.id);
    const source = await loadSource(dir, lecture);
    await writeJson(sourceFile(dir, lecture), {
      ...source,
      parts: assignTranscript(source.parts, text),
      transcription: "done",
      transcriptionError: undefined,
    });
    return c.json({ ok: true });
  });

  app.post("/courses/:id/lectures/:lecture/transcribe", async (c) => {
    const course = await courseOf(c);
    transcribe(root, course.id, param(c, "lecture")).catch(() => {});
    return c.json({ ok: true }, 202);
  });

  app.post("/courses/:id/parts/:lecture/:step/generate", async (c) => {
    const course = await courseOf(c);
    const lecture = param(c, "lecture");
    const step = param(c, "step", StepId);
    const { label } = findPart(course, lecture, step);
    const part = await partSource(course.id, lecture, step);
    const video = course.study.materials === "video";
    const source = await loadSource(courseDir(course.id), lecture);
    if (video && source.transcription === "running") throw new StudyError(409, "запись ещё расшифровывается");
    return ask(c, course.id, `Часть ${label}`, partPrompt(course, label, part, mediaPath(course.id)), async (r) => {
      const made = await parsePart(course, lecture, part, r);
      await writeJson(stepFile(courseDir(course.id), lecture, step), made);
    });
  });

  /* Конспект + видео: слайды из конспекта делаются только при подготовке к экзамену. */
  app.post("/courses/:id/parts/:lecture/:step/exam-slides", async (c) => {
    const course = await courseOf(c);
    const lecture = param(c, "lecture");
    const step = param(c, "step", StepId);
    const { label } = findPart(course, lecture, step);
    if (course.study.materials !== "notes-video") throw new StudyError(422, "только для режима «конспект + видео»");
    const part = await partSource(course.id, lecture, step);
    const file = stepFile(courseDir(course.id), lecture, step);
    const made = await loadStepIfAny(courseDir(course.id), lecture, step);
    if (!made) throw new StudyError(409, "сначала сгенерируй эту часть");
    const prompt = examSlidesPrompt(course, label, part, mediaPath(course.id));
    return ask(c, course.id, `Слайды к экзамену ${label}`, prompt, async (r) => {
      const { slides } = parseJson(r, ExamSlides);
      await writeJson(file, { ...made, slides: [...made.slides.filter((s) => s.kind === "video"), ...slides] });
    });
  });

  app.get("/courses/:id/media/:name", async (c) => {
    const id = param(c, "id");
    const name = param(c, "name", MediaName);
    const file = join(mediaDir(courseDir(id)), name);
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile()) throw new StudyError(404, "нет такого файла");
    const headers: Record<string, string> = {
      "content-type": MIME[extname(name)] ?? "application/octet-stream",
      "accept-ranges": "bytes",
    };
    const range = c.req.header("range")?.match(/^bytes=(\d+)-(\d*)$/);
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
    if (start > end) return new Response(null, { status: 416 });
    headers["content-length"] = String(end - start + 1);
    if (range) headers["content-range"] = `bytes ${start}-${end}/${info.size}`;
    const stream = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream;
    return new Response(stream, { status: range ? 206 : 200, headers });
  });

  /* ---------------- Домашки ---------------- */

  const hwFile = (course: string, id: string) => join(homeworkDir, course, `${id}.json`);
  const loadHw = (course: string, id: string) => load(hwFile(course, id), Homework, "домашка");
  async function listHomework(course: string) {
    const names = await readdir(join(homeworkDir, course)).catch(() => [] as string[]);
    const all = await Promise.all(
      names.filter((n) => /^hw-[0-9a-f]{8}\.json$/.test(n)).map((n) => loadHw(course, n.slice(0, -5))),
    );
    return all.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  const updateHw = (course: string, id: string, change: (h: Homework) => Homework | Promise<Homework>) =>
    locked(hwFile(course, id), async () => {
      const next = Homework.parse(await change(await loadHw(course, id)));
      await writeJson(hwFile(course, id), next);
      return next;
    });

  async function hwOf(c: Context) {
    const course = await courseOf(c);
    const h = await loadHw(course.id, param(c, "hw", HwId));
    return { course, h, save: (change: (h: Homework) => Homework) => updateHw(course.id, h.id, change) };
  }
  const assertReady = (h: Homework) => {
    if (!h.topics.length || !h.topics.every((k) => topicPassed(h.quizzes[k]))) {
      throw new StudyError(409, "сначала повтори все части и ответь верно на все вопросы");
    }
  };
  const assertSolving = (course: StudyCourse, h: Homework) => {
    if (course.study.kind !== "programming" || !h.startedAt) throw new StudyError(409, "решение не начато");
  };

  app.post("/courses/:id/homework", async (c) => {
    const course = await courseOf(c);
    if (!course.study.homework) throw new StudyError(422, "в этом курсе нет домашек");
    if (!course.subtopics.length) throw new StudyError(409, "сначала добавь хотя бы одну лекцию");
    const data = await body(
      c,
      z.strictObject({
        title: z.string().trim().min(1).max(200),
        files: z
          .array(z.strictObject({ name: z.string().min(1).max(300), content: z.string().max(200_000) }))
          .min(1)
          .max(60),
      }),
    );
    if (data.files.reduce((n, f) => n + f.content.length, 0) > 600_000) {
      throw new StudyError(422, "слишком много текста — оставь только нужные файлы");
    }
    const made = Homework.parse({
      id: `hw-${randomBytes(4).toString("hex")}`,
      course: course.id,
      createdAt: iso(),
      ...data,
    });
    await writeJson(hwFile(course.id, made.id), made);
    return c.json(made, 201);
  });

  app.get("/courses/:id/homework/:hw", async (c) => c.json((await hwOf(c)).h));

  app.post("/courses/:id/homework/:hw/select", async (c) => {
    const { course, h, save } = await hwOf(c);
    if (h.topics.length) throw new StudyError(409, "темы уже выбраны");
    const history = await quizHistory(course);
    return ask(c, course.id, "Выбор тем под домашку", hw.selectPrompt(course, h, history), async (r) => {
      const picked = hw.parseSelection(course, r);
      await save((cur) => ({ ...cur, ...picked }));
    });
  });

  async function quizHistory(course: StudyCourse) {
    const { readProgress } = await import("../progress-store.ts");
    const p = await readProgress(courseDir(course.id), course.id);
    const total = p.attempts.length;
    const ok = p.attempts.filter((a) => a.result === "correct").length;
    return total ? `Уровень ученика по квизам курса: верно ${ok} из ${total}.` : "Квизов ученик ещё не проходил.";
  }

  app.post("/courses/:id/homework/:hw/topics/:lecture/:step/generate", async (c) => {
    const { course, h, save } = await hwOf(c);
    const lecture = param(c, "lecture");
    const step = param(c, "step", StepId);
    const { key, label } = findPart(course, lecture, step);
    if (!h.topics.includes(key)) throw new StudyError(404, "эта часть не выбрана");
    // Только материал курса: ни h.files, ни h.problems сюда не передаются.
    const prompt = hw.topicPrompt(course, label, await partSource(course.id, lecture, step), mediaPath(course.id));
    return ask(c, course.id, `Повторение ${label}`, prompt, async (r) => {
      const topic = await hw.parseTopic(course, r);
      await save((cur) => ({ ...cur, quizzes: { ...cur.quizzes, [key]: topic } }));
    });
  });

  const Answers = z.strictObject({ answers: z.array(StudyAnswer).min(1).max(8) });

  app.post("/courses/:id/homework/:hw/topics/:lecture/:step/quiz", async (c) => {
    const { course, h, save } = await hwOf(c);
    const key = `${param(c, "lecture")}/${param(c, "step", StepId)}`;
    const topic = h.quizzes[key];
    if (!topic) throw new StudyError(404, "квиз ещё не сгенерирован");
    const { answers } = await body(c, Answers);
    const graded = await submitTopic(course.id, key, topic, answers);
    const next = await save((cur) => ({
      ...cur,
      quizzes: { ...cur.quizzes, [key]: { ...topic, solved: graded.solved } },
    }));
    return c.json({ results: graded.results, homework: next });
  });

  async function submitTopic(course: string, step: string, topic: TopicQuiz, answers: StudyAnswer[]) {
    const graded = await gradeTopic(topic, answers);
    const missed = graded.results
      .filter((r) => !r.correct || r.hinted)
      .flatMap((r) => topic.quiz.filter((q) => q.id === r.question));
    await queueMissed(courseDir(course), course, step, missed, now());
    return graded;
  }

  app.post("/courses/:id/homework/:hw/start", async (c) => {
    const { course, h, save } = await hwOf(c);
    if (course.study.kind !== "programming") throw new StudyError(422, "в этом курсе задачи запускаются по одной");
    assertReady(h);
    return c.json(await save((cur) => ({ ...cur, startedAt: cur.startedAt ?? iso() })));
  });

  app.patch("/courses/:id/homework/:hw", async (c) => {
    const { save } = await hwOf(c);
    const data = await body(
      c,
      z.strictObject({ overrideMin: z.number().int().min(10).max(6000).optional(), done: z.boolean().optional() }),
    );
    return c.json(
      await save((cur) => ({
        ...cur,
        ...(data.overrideMin ? { overrideMin: data.overrideMin } : {}),
        ...(data.done ? { doneAt: iso() } : {}),
      })),
    );
  });

  app.post("/courses/:id/homework/:hw/checkin", async (c) => {
    const { course, h, save } = await hwOf(c);
    assertSolving(course, h);
    const { code } = await body(c, z.strictObject({ code: z.string().min(1).max(300_000) }));
    // Из ответа берётся только число; дамп кода не сохраняется.
    return ask(c, course.id, "Проверка прогресса", hw.checkinPrompt(course, h, code), async (r) => {
      const percent = hw.parsePercent(r);
      await save((cur) => ({
        ...cur,
        checkins: [...cur.checkins, { at: iso(), percent, behind: hw.isBehind(cur, percent, now()) }],
      }));
    });
  });

  app.post("/courses/:id/homework/:hw/stuck", async (c) => {
    const { course, h, save } = await hwOf(c);
    assertSolving(course, h);
    const last = h.checkins.at(-1);
    if (!last?.behind) throw new StudyError(409, "подсказка только если ты сильно отстаёшь");
    if (h.stuck.some((s) => s.at > last.at)) throw new StudyError(409, "подсказка уже была — следующая после проверки");
    const { text } = await body(c, z.strictObject({ text: Text }));
    return ask(c, course.id, "Подсказка", hw.stuckPrompt(course, h, text), async (r) => {
      const hint = hw.parseHint(r);
      await save((cur) => ({ ...cur, stuck: [...cur.stuck, { at: iso(), text, hint }] }));
    });
  });

  /* Отладка (программирование и смешанный курс): код не правим, каждые debugCheckIn минут — статус. */
  const debugging = (h: Homework) => !!h.debug && !h.debug.endedAt;

  app.post("/courses/:id/homework/:hw/debug", async (c) => {
    const { course, h, save } = await hwOf(c);
    if (!hasCode(course.study)) throw new StudyError(422, "отладка есть только в курсах с программированием");
    assertReady(h);
    if (course.study.kind === "programming" && !h.startedAt) throw new StudyError(409, "решение не начато");
    const data = await body(
      c,
      z.strictObject({ budgetMin: z.number().int().min(10).max(6000).optional(), done: z.boolean().optional() }),
    );
    return c.json(
      await save((cur) => {
        const open = cur.debug && !cur.debug.endedAt ? cur.debug : undefined;
        if (data.done) return open ? { ...cur, debug: { ...open, endedAt: iso() } } : cur;
        const debug = open ?? { startedAt: iso(), budgetMin: hw.debugBudget(cur), checkins: [] };
        return { ...cur, debug: { ...debug, budgetMin: data.budgetMin ?? debug.budgetMin } };
      }),
    );
  });

  app.post("/courses/:id/homework/:hw/debug/checkin", async (c) => {
    const { course, h, save } = await hwOf(c);
    if (!h.debug || !debugging(h)) throw new StudyError(409, "отладка не начата");
    const since = h.debug.checkins.at(-1)?.at ?? h.debug.startedAt;
    if (hw.minutesSince(since, now()) < course.study.timers.debugCheckIn) {
      throw new StudyError(409, "ещё рано — отлаживай сам");
    }
    const data = await body(c, z.strictObject({ code: z.string().min(1).max(300_000), problem: Text }));
    return ask(c, course.id, "Проверка отладки", hw.debugPrompt(course, h, data.code, data.problem), async (r) => {
      const res = hw.parseDebug(r);
      await save((cur) => {
        if (!cur.debug) return cur;
        const behind = hw.lagging(cur.debug.startedAt, cur.debug.budgetMin, res.percent, now());
        // Подсказка сохраняется только при сильном отставании; дамп кода не сохраняется.
        const hint = behind && res.hint ? hw.noCode(res.hint) : undefined;
        const checkin = { at: iso(), percent: res.percent, behind, ...(hint ? { hint } : {}) };
        return { ...cur, debug: { ...cur.debug, checkins: [...cur.debug.checkins, checkin] } };
      });
    });
  });

  app.post("/courses/:id/homework/:hw/ask", async (c) => {
    const { course, h, save } = await hwOf(c);
    if (!debugging(h)) assertSolving(course, h);
    const { text } = await body(c, z.strictObject({ text: Text }));
    return ask(c, course.id, "Общий вопрос", hw.generalPrompt(course, text), async (r) => {
      const a = hw.parseGeneral(r);
      await save((cur) => ({ ...cur, asked: [...cur.asked, { at: iso(), text, ...a }] }));
    });
  });

  /* Математика: задачи по порядку, идеи через solveHint минут, решение ещё через solveSolution. */
  async function problemOf(c: Context) {
    const ctx = await hwOf(c);
    if (ctx.course.study.kind === "programming") throw new StudyError(422, "в этом курсе нет таймера по задачам");
    const problem = hw.assertCurrent(ctx.h, param(c, "problem", z.string().regex(/^p\d+$/)));
    const patch = (change: (p: typeof problem) => typeof problem) =>
      ctx.save((cur) => ({ ...cur, problems: cur.problems.map((p) => (p.id === problem.id ? change(p) : p)) }));
    return { ...ctx, problem, patch };
  }

  app.post("/courses/:id/homework/:hw/problems/:problem/start", async (c) => {
    const { h, patch } = await problemOf(c);
    assertReady(h);
    return c.json(await patch((p) => ({ ...p, startedAt: p.startedAt ?? iso() })));
  });

  app.post("/courses/:id/homework/:hw/problems/:problem/ideas", async (c) => {
    const { course, problem, patch } = await problemOf(c);
    if (!problem.startedAt) throw new StudyError(409, "сначала начни задачу");
    const since = problem.hints.at(-1)?.at ?? problem.startedAt;
    if (hw.minutesSince(since, now()) < course.study.timers.solveHint) {
      throw new StudyError(409, "ещё рано — думай сам");
    }
    const { text } = await body(c, z.strictObject({ text: z.string().max(20_000) }));
    return ask(c, course.id, "Разбор идей", hw.ideasPrompt(course, problem, text), async (r) => {
      const a = hw.parseIdeas(r);
      await patch((p) => ({
        ...p,
        ideasAt: p.ideasAt ?? iso(),
        hints: [...p.hints, { at: iso(), idea: text, reply: a.reply }],
      }));
    });
  });

  app.post("/courses/:id/homework/:hw/problems/:problem/solution", async (c) => {
    const { course, problem, patch } = await problemOf(c);
    if (!problem.ideasAt || hw.minutesSince(problem.ideasAt, now()) < course.study.timers.solveSolution) {
      throw new StudyError(409, "решение открывается позже");
    }
    return ask(c, course.id, "Решение", hw.solutionPrompt(course, problem), async (r) => {
      const solution = hw.parseSolution(r);
      await patch((p) => ({ ...p, solution }));
    });
  });

  app.post("/courses/:id/homework/:hw/problems/:problem/ask", async (c) => {
    const { course, problem, patch } = await problemOf(c);
    if (!problem.solution) throw new StudyError(409, "вопросы — по готовому решению");
    const { text } = await body(c, z.strictObject({ text: Text }));
    return ask(c, course.id, "Вопрос по решению", hw.solutionAskPrompt(problem, text), async (r) => {
      const answer = hw.parseAnswer(r);
      await patch((p) => ({ ...p, questions: [...p.questions, { text, answer }] }));
    });
  });

  app.post("/courses/:id/homework/:hw/problems/:problem/done", async (c) => {
    const { patch } = await problemOf(c);
    const next = await patch((p) => {
      if (!p.startedAt) throw new StudyError(409, "сначала начни задачу");
      return { ...p, doneAt: iso() };
    });
    return c.json(next);
  });

  /* ---------------- Экзамен ---------------- */

  const examFile = (course: string) => join(courseDir(course), "_study", "exam.json");
  const loadExam = (course: string) =>
    load(examFile(course), Exam, "экзамен").catch((e) => {
      if (e instanceof StudyError && e.status === 404) return Exam.parse({});
      throw e;
    });
  const updateExam = (course: string, change: (e: Exam) => Exam) =>
    locked(examFile(course), async () => {
      const next = Exam.parse(change(await loadExam(course)));
      await writeJson(examFile(course), next);
      return next;
    });
  async function examCourse(c: Context) {
    const course = await courseOf(c);
    if (course.study.exam === "none") throw new StudyError(422, "в этом курсе нет экзамена");
    if (!course.subtopics.length) throw new StudyError(409, "сначала добавь лекции");
    return course;
  }

  app.get("/courses/:id/exam", async (c) => c.json(await loadExam((await examCourse(c)).id)));

  app.post("/courses/:id/exam/questions", async (c) => {
    const course = await examCourse(c);
    if (course.study.exam === "self") {
      return ask(c, course.id, "Свой экзамен", selfPrompt(course), async (r) => {
        const questions = parseSelf(course, r);
        await updateExam(course.id, () => ({ questions, quizzes: {} }));
      });
    }
    const { text } = await body(c, z.strictObject({ text: z.string().trim().min(1).max(100_000) }));
    const list = splitQuestions(text);
    if (list.length > 200) throw new StudyError(422, "больше 200 вопросов");
    return ask(c, course.id, "Вопросы по блокам", assignPrompt(course, list), async (r) => {
      const questions = parseAssign(course, list, r);
      await updateExam(course.id, () => ({ questions, quizzes: {} }));
    });
  });

  /** Квиз по блоку: собирается из всех частей лекции; в программировании — с задачами на код. */
  app.post("/courses/:id/exam/blocks/:lecture/generate", async (c) => {
    const course = await examCourse(c);
    const lecture = param(c, "lecture");
    const i = course.subtopics.findIndex((s) => s.id === lecture);
    if (i < 0) throw new StudyError(404, "нет такого блока");
    const parts = (await loadSource(courseDir(course.id), lecture)).parts;
    const whole: Part = {
      step: "01",
      pages: parts.flatMap((p) => p.pages),
      notes: parts.map((p) => p.notes).join("\n\n"),
      transcript: parts.map((p) => p.transcript).join("\n"),
    };
    const prompt = hw.topicPrompt(course, `блок ${i + 1}`, whole, mediaPath(course.id));
    return ask(c, course.id, `Квиз к экзамену: блок ${i + 1}`, prompt, async (r) => {
      const topic = await hw.parseTopic(course, r);
      await updateExam(course.id, (e) => ({ ...e, quizzes: { ...e.quizzes, [lecture]: topic } }));
    });
  });

  app.post("/courses/:id/exam/blocks/:lecture/quiz", async (c) => {
    const course = await examCourse(c);
    const lecture = param(c, "lecture");
    const topic = (await loadExam(course.id)).quizzes[lecture];
    if (!topic) throw new StudyError(404, "квиз ещё не сгенерирован");
    const { answers } = await body(c, Answers);
    const first = course.subtopics.find((s) => s.id === lecture)?.steps[0]?.id ?? "01";
    const graded = await submitTopic(course.id, `${lecture}/${first}`, topic, answers);
    const exam = await updateExam(course.id, (e) => ({
      ...e,
      quizzes: { ...e.quizzes, [lecture]: { ...topic, solved: graded.solved } },
    }));
    return c.json({ results: graded.results, exam });
  });

  app.post("/courses/:id/exam/ask", async (c) => {
    const course = await examCourse(c);
    const data = await body(
      c,
      z.strictObject({
        question: z.string(),
        text: Text,
        history: z.array(z.strictObject({ q: z.string().max(20_000), a: z.string().max(40_000) })).max(8),
      }),
    );
    const exam = await loadExam(course.id);
    const q = exam.questions.find((x) => x.id === data.question);
    if (!q) throw new StudyError(404, "нет такого вопроса");
    if (q.pass1) throw new StudyError(409, "первый проход по вопросу закончен — дальше без агента");
    const parts = (await loadSource(courseDir(course.id), q.block)).parts;
    const prompt = examAskPrompt(course, q.text, parts, data.history, data.text);
    return ask(c, course.id, "Экзаменационный вопрос", prompt, async (r) => r.trim());
  });

  app.patch("/courses/:id/exam/questions/:q", async (c) => {
    const course = await examCourse(c);
    const id = param(c, "q", z.string().regex(/^e\d+$/));
    const data = await body(c, z.strictObject({ pass1: z.boolean().optional(), pass2: z.boolean().optional() }));
    return c.json(
      await updateExam(course.id, (e) => {
        const q = e.questions.find((x) => x.id === id);
        if (!q) throw new StudyError(404, "нет такого вопроса");
        if (data.pass1 && !topicPassed(e.quizzes[q.block])) throw new StudyError(409, "сначала квиз по блоку");
        if (data.pass2 && (course.study.exam !== "real" || e.questions.some((x) => !x.pass1))) {
          throw new StudyError(409, "второй проход — после первого по всем вопросам");
        }
        return { ...e, questions: e.questions.map((x) => (x.id === id ? { ...x, ...data } : x)) };
      }),
    );
  });

  return app;
}
