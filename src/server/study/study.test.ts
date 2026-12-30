import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Exam, Homework } from "../../schema/index.ts";
import { JobManager, type RunSpec } from "../agent/jobs.ts";
import { createApp } from "../app.ts";

const dir = mkdtempSync(join(tmpdir(), "study-test-"));
const learningDir = join(dir, "learning");
const homeworkDir = join(dir, "homework");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let clock = new Date("2026-12-30T10:00:00Z");
const later = (min: number) => {
  clock = new Date(clock.getTime() + min * 60_000);
};

const prompts: string[] = [];
let reply: unknown = {};
const jobs = new JobManager({
  runner: async (spec: RunSpec) => {
    prompts.push(spec.prompt);
    return { result: typeof reply === "string" ? reply : `\`\`\`json\n${JSON.stringify(reply)}\n\`\`\`` };
  },
});
const app = createApp({
  learningDir,
  homeworkDir,
  now: () => clock,
  agent: { jobs, status: { configured: true, model: "fake" } },
});

async function call<T = Record<string, unknown>>(path: string, method = "GET", body?: unknown) {
  const res = await app.request(`/api/study${path}`, {
    method,
    headers: body instanceof FormData ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as T & { error?: string } };
}

/** Запустить задачу агента с заданным ответом и дождаться конца. */
async function agent(path: string, answer: unknown, body: unknown = {}) {
  reply = answer;
  const res = await call<{ id: string }>(path, "POST", body);
  expect(res.body.error).toBeUndefined();
  expect(res.status).toBe(202);
  for (;;) {
    const job = jobs.get(res.body.id);
    if (job && job.status !== "running") return job;
    await new Promise((r) => setTimeout(r, 20));
  }
}

const mcq = { id: "q1", type: "mcq", prompt: "2+2?", options: ["4", "5"], answer: 0, explain: "e", hint: "h" };
const open = { id: "q2", type: "open", prompt: "Почему?", reference: "r", rubric: ["a"] };
const code = {
  id: "q3",
  type: "code",
  language: "python",
  prompt: "Напиши add",
  starter: "def add(a, b):\n    pass",
  harness: "print(add(2, 3))",
  cases: [{ stdin: "", stdout: "5" }],
  reference: "def add(a, b):\n    return a + b",
};
const part = (quiz: unknown[]) => ({
  title: "Часть",
  goal: "понять",
  estMinutes: 30,
  slides: [{ id: "s1", kind: "text", title: "T", body: "b" }],
  quiz,
});

const lecture = () => {
  const form = new FormData();
  const text = Array.from({ length: 12 }, (_, i) => `## Раздел ${i}\n${"текст ".repeat(30)}`).join("\n\n");
  form.append("files", new File([text], "notes.md"));
  return form;
};

async function course(kind: string, exam = "none") {
  const res = await call<{ id: string }>("/courses", "POST", {
    title: `Курс ${kind}`,
    overview: "Оглавление",
    study: { materials: "notes", kind, language: "python", homework: true, exam },
  });
  expect(res.status).toBe(201);
  expect((await call(`/courses/${res.body.id}/lectures`, "POST", lecture())).status).toBe(201);
  return res.body.id;
}

describe("курс по лекциям: программирование", () => {
  let id = "";
  beforeAll(async () => {
    id = await course("programming");
  });

  it("каждая лекция добавляет блок, прежние не меняются", async () => {
    const before = JSON.parse(readFileSync(join(learningDir, id, "course.json"), "utf8"));
    await call(`/courses/${id}/lectures`, "POST", lecture());
    const after = JSON.parse(readFileSync(join(learningDir, id, "course.json"), "utf8"));
    expect(after.subtopics).toHaveLength(2);
    expect(after.subtopics[0]).toEqual(before.subtopics[0]);
    const view = await call<{ lectures: { parts: { label: string }[] }[] }>(`/courses/${id}`);
    expect(view.body.lectures[1]?.parts.map((p) => p.label)).toEqual(["2A", "2B"]);
  });

  it("квиз без задачи на код или с неверным эталоном не сохраняется", async () => {
    const file = join(learningDir, id, "l01", "01.json");
    expect((await agent(`/courses/${id}/parts/l01/01/generate`, part([mcq, open]))).status).toBe("error");
    const broken = { ...code, reference: "def add(a, b):\n    return 0" };
    expect((await agent(`/courses/${id}/parts/l01/01/generate`, part([mcq, broken]))).error).toContain("эталон");
    expect(existsSync(file)).toBe(false);
    expect((await agent(`/courses/${id}/parts/l01/01/generate`, part([mcq, open, code]))).status).toBe("done");
    expect(existsSync(file)).toBe(true);
  });

  it("задача на код в квизе проверяется запуском", async () => {
    const res = await app.request(`/api/courses/${id}/progress/steps/l01/01/quiz`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        answers: [
          { question: "q1", answer: 0, confidence: "sure" },
          { question: "q2", answer: "так", confidence: "unsure" },
          { question: "q3", answer: "def add(a, b):\n    return a - b", confidence: "sure" },
        ],
      }),
    });
    const p = (await res.json()) as { attempts: { question: string; result: string }[] };
    expect(p.attempts.find((a) => a.question === "l01/01/q3")?.result).toBe("wrong");
  });

  it("домашка: квиз вслепую, старт только после повторения, без кода в подсказках", async () => {
    const secret = "СЕКРЕТНАЯ_ДОМАШКА_42";
    const made = await call<Homework>(`/courses/${id}/homework`, "POST", {
      title: "HW1",
      files: [{ name: "README.md", content: secret }],
    });
    const hw = `/courses/${id}/homework/${made.body.id}`;
    await agent(`${hw}/select`, { topics: ["1A"], estimateMin: 120 });
    expect(prompts.at(-1)).toContain(secret);
    expect((await call(`${hw}/start`, "POST", {})).status).toBe(409);

    await agent(`${hw}/topics/l01/01/generate`, { summary: "теория", quiz: [mcq, code] });
    expect(prompts.at(-1)).not.toContain(secret);
    const q = await call<{ results: { correct: boolean }[] }>(`${hw}/topics/l01/01/quiz`, "POST", {
      answers: [
        { question: "q1", answer: 0, hinted: true },
        { question: "q3", answer: code.reference },
      ],
    });
    expect(q.body.results.map((r) => r.correct)).toEqual([true, true]);
    const progress = JSON.parse(readFileSync(join(learningDir, id, "progress.json"), "utf8"));
    expect(progress.reviewQueue.some((r: { reason: string }) => r.reason === "homework")).toBe(true);
    // Домашка не лежит в папке курсов.
    expect(existsSync(join(learningDir, id, `${made.body.id}.json`))).toBe(false);

    await call(`${hw}/start`, "POST", {});
    await call(hw, "PATCH", { overrideMin: 180 });
    later(90);
    expect((await call(`${hw}/stuck`, "POST", { text: "?" })).status).toBe(409);
    await agent(`${hw}/checkin`, { percent: 10, advice: "сделай X" }, { code: "int main(){}" });
    let h = (await call<Homework>(hw)).body;
    expect(h.checkins.at(-1)).toMatchObject({ percent: 10, behind: true });
    expect(JSON.stringify(h)).not.toContain("сделай X");
    expect((await agent(`${hw}/stuck`, { hint: "```\nfor(;;){}\n```" }, { text: "цикл" })).status).toBe("error");
    expect((await agent(`${hw}/stuck`, { hint: "Подумай о времени жизни объекта." }, { text: "цикл" })).status).toBe(
      "done",
    );
    h = (await call<Homework>(hw)).body;
    expect(h.stuck).toHaveLength(1);

    // Отладка: статус не чаще раза в 20 минут, подсказка только при отставании.
    await call(`${hw}/debug`, "POST", { budgetMin: 40 });
    const dump = { code: "int main(){}", problem: "падает" };
    later(19);
    expect((await call(`${hw}/debug/checkin`, "POST", dump)).status).toBe(409);
    later(1);
    await agent(`${hw}/debug/checkin`, { percent: 80, hint: "Лишняя подсказка." }, dump);
    later(20);
    await agent(`${hw}/debug/checkin`, { percent: 20, hint: "Проверь границы цикла." }, dump);
    h = (await call<Homework>(hw)).body;
    expect(h.debug?.checkins.map((x) => x.hint)).toEqual([undefined, "Проверь границы цикла."]);
    expect((await call(`${hw}/debug`, "POST", { done: true })).status).toBe(200);
  });
});

describe("курс по лекциям: математика и экзамен", () => {
  let id = "";
  beforeAll(async () => {
    id = await course("math", "real");
    await agent(`/courses/${id}/parts/l01/01/generate`, part([mcq, open]));
  });

  it("идеи через 20 минут, решение ещё через 20, задачи по порядку", async () => {
    const made = await call<Homework>(`/courses/${id}/homework`, "POST", {
      title: "HW",
      files: [{ name: "a.txt", content: "1. A\n2. B" }],
    });
    const hw = `/courses/${id}/homework/${made.body.id}`;
    await agent(`${hw}/select`, { topics: ["1A"], problems: ["A", "B"] });
    await agent(`${hw}/topics/l01/01/generate`, { summary: "s", quiz: [mcq] });
    await call(`${hw}/topics/l01/01/quiz`, "POST", { answers: [{ question: "q1", answer: 0 }] });
    expect((await call(`${hw}/problems/p2/start`, "POST", {})).status).toBe(409);
    await call(`${hw}/problems/p1/start`, "POST", {});
    later(19);
    expect((await call(`${hw}/problems/p1/ideas`, "POST", { text: "" })).status).toBe(409);
    later(1);
    await agent(`${hw}/problems/p1/ideas`, { substantive: false, reply: "Посмотри на чётность." }, { text: "" });
    later(19);
    expect((await call(`${hw}/problems/p1/solution`, "POST", {})).status).toBe(409);
    later(1);
    await agent(`${hw}/problems/p1/solution`, { solution: "Решение" });
    await call(`${hw}/problems/p1/done`, "POST", {});
    expect((await call(`${hw}/problems/p2/start`, "POST", {})).status).toBe(200);
  });

  it("экзамен: два прохода", async () => {
    const exam = `/courses/${id}/exam`;
    await agent(`${exam}/questions`, { blocks: [1, 1] }, { text: "1. Первый\n2. Второй" });
    expect((await call(`${exam}/questions/e1`, "PATCH", { pass1: true })).status).toBe(409);
    await agent(`${exam}/blocks/l01/generate`, { summary: "s", quiz: [mcq] });
    await call(`${exam}/blocks/l01/quiz`, "POST", { answers: [{ question: "q1", answer: 0 }] });
    expect((await agent(`${exam}/ask`, "Ответ агента", { question: "e1", text: "?", history: [] })).result).toBe(
      "Ответ агента",
    );
    await call(`${exam}/questions/e1`, "PATCH", { pass1: true });
    expect((await call(`${exam}/questions/e1`, "PATCH", { pass2: true })).status).toBe(409);
    await call(`${exam}/questions/e2`, "PATCH", { pass1: true });
    const done = await call<Exam>(`${exam}/questions/e1`, "PATCH", { pass2: true });
    expect(done.body.questions[0]?.pass2).toBe(true);
    expect((await call(`${exam}/ask`, "POST", { question: "e2", text: "?", history: [] })).status).toBe(409);
  });
});
