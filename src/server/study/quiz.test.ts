import { describe, expect, it } from "vitest";
import { Step } from "../../schema/index.ts";
import { emptyProgress } from "../courses.ts";
import { applyQuizSubmission } from "../progress.ts";

const step = Step.parse({
  schemaVersion: 1,
  subtopic: "l01",
  id: "01",
  title: "t",
  goal: "g",
  estMinutes: 30,
  slides: [{ id: "s1", kind: "page", title: "Стр. 1", image: "l01-p001.png" }],
  quiz: [{ id: "q1", type: "mcq", prompt: "?", options: ["a", "b"], answer: 0, explain: "e", hint: "h" }],
});
const now = new Date("2026-12-30T10:00:00Z");

describe("квиз с подсказкой", () => {
  it("верный ответ с подсказкой всё равно идёт в повторение на завтра", () => {
    const p = applyQuizSubmission(
      emptyProgress("c"),
      step,
      { answers: [{ question: "q1", answer: 0, confidence: "sure", hinted: true }] },
      now,
    );
    expect(p.attempts[0]).toMatchObject({ result: "correct", hinted: true });
    expect(p.reviewQueue).toEqual([expect.objectContaining({ reason: "hint", intervalDays: 1 })]);
  });
  it("без подсказки — не идёт", () => {
    const p = applyQuizSubmission(
      emptyProgress("c"),
      step,
      { answers: [{ question: "q1", answer: 0, confidence: "sure" }] },
      now,
    );
    expect(p.reviewQueue).toEqual([]);
  });
});
