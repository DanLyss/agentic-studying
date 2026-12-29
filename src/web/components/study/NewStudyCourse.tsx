import { useState } from "react";
import type { Course, StudySettings } from "../../../schema/index.ts";
import { study } from "../../lib/api.ts";
import { notifyCoursesChanged } from "../../lib/courses-events.ts";
import { courseHref } from "../../lib/use-hash-route.ts";
import { Button, card, field, useAction } from "./ui.tsx";

const MATERIALS: [StudySettings["materials"], string][] = [
  ["notes", "Конспект лекций → слайды и квизы"],
  ["slides", "Презентации лектора (без изменений) → квизы"],
  ["video", "Презентация + запись → квизы"],
  ["notes-video", "Конспект + запись (слайды из конспекта — к экзамену)"],
];
const KINDS: [StudySettings["kind"], string][] = [
  ["math", "Математика"],
  ["programming", "Программирование"],
  ["math-programming", "Математика + программирование"],
  ["general", "Другое"],
];
const EXAMS: [StudySettings["exam"], string][] = [
  ["none", "Не нужен"],
  ["real", "Есть настоящий — подготовиться"],
  ["self", "Настоящего нет — сделать свой"],
];

function Select<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <label className="grid gap-1 text-sm font-medium">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value as T)} className={field}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

export function NewStudyCourse() {
  const [title, setTitle] = useState("");
  const [overview, setOverview] = useState("");
  const [materials, setMaterials] = useState<StudySettings["materials"]>("slides");
  const [kind, setKind] = useState<StudySettings["kind"]>("math");
  const [language, setLanguage] = useState<NonNullable<StudySettings["language"]>>("cpp");
  const [homework, setHomework] = useState(true);
  const [exam, setExam] = useState<StudySettings["exam"]>("none");
  const action = useAction();
  const code = kind === "programming" || kind === "math-programming";

  return (
    <details className={`${card} mb-8`}>
      <summary className="cursor-pointer text-lg font-semibold">Курс по лекциям (университет)</summary>
      <form
        className="mt-4 grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          action.run(async () => {
            const made = await study<Course>("/courses", "POST", {
              title,
              overview,
              study: { materials, kind, ...(code ? { language } : {}), homework, exam },
            });
            notifyCoursesChanged();
            window.location.hash = courseHref(made.id);
          });
        }}
      >
        <input
          className={field}
          placeholder="Название курса"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <textarea
          className={field}
          rows={4}
          placeholder="Обзор: описание или оглавление (только контекст, план по нему не строится)"
          value={overview}
          onChange={(e) => setOverview(e.target.value)}
        />
        <Select label="Что даёшь по каждой лекции" value={materials} options={MATERIALS} onChange={setMaterials} />
        <Select label="Тип курса" value={kind} options={KINDS} onChange={setKind} />
        {code && (
          <Select
            label="Язык задач"
            value={language}
            options={[
              ["cpp", "C++"],
              ["python", "Python"],
              ["rust", "Rust"],
              ["haskell", "Haskell"],
            ]}
            onChange={setLanguage}
          />
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={homework} onChange={(e) => setHomework(e.target.checked)} />
          Есть домашки от лектора
        </label>
        <Select label="Экзамен" value={exam} options={EXAMS} onChange={setExam} />
        {action.error && <p className="text-sm text-bad">{action.error}</p>}
        <div>
          <Button type="submit" primary disabled={action.busy || title.trim().length < 2 || !overview.trim()}>
            Создать курс
          </Button>
        </div>
      </form>
    </details>
  );
}
