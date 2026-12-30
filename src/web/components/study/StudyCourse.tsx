import { useCallback, useEffect, useState } from "react";
import type { StudyCourseResponse, StudyLecture } from "../../../lib/api.ts";
import type { Course, Homework, StudySettings } from "../../../schema/index.ts";
import { study } from "../../lib/api.ts";
import { examHref, homeworkHref, stepHref } from "../../lib/use-hash-route.ts";
import { Button, card, field, useAction, useStudyJob } from "./ui.tsx";

const TIMERS: [keyof StudySettings["timers"], string][] = [
  ["quizHint", "Подсказка к вопросу, мин"],
  ["codingHint", "Подсказка к задаче на код, мин"],
  ["solveHint", "Домашка: спросить идеи через, мин"],
  ["solveSolution", "Домашка: открыть решение ещё через, мин"],
  ["checkIn", "Домашка: показывать код каждые, мин"],
  ["debugCheckIn", "Отладка: смотреть статус каждые, мин"],
];

export function StudyCourse({
  courseId,
  course,
  onChange,
}: {
  courseId: string;
  course: Course;
  onChange: () => void;
}) {
  const [data, setData] = useState<StudyCourseResponse>();
  const [version, setVersion] = useState(0);
  const action = useAction();
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const job = useStudyJob(courseId, refresh);

  // biome-ignore lint/correctness/useExhaustiveDependencies: перечитываем по version
  useEffect(() => {
    action.run(async () => setData(await study<StudyCourseResponse>(`/courses/${courseId}`)));
  }, [courseId, version]);
  const transcribing = data?.lectures.some((l) => l.transcription === "running");
  useEffect(() => {
    if (!transcribing) return;
    const t = setInterval(refresh, 10_000);
    return () => clearInterval(t);
  }, [transcribing, refresh]);

  if (!data) return <p className="text-muted">{action.error ?? "Загрузка…"}</p>;
  const { study: settings } = data;

  return (
    <div className="grid max-w-[900px] gap-5">
      <div>
        <h1 className="text-[1.9rem] leading-tight font-[650]">{course.title}</h1>
        <p className="mt-2 whitespace-pre-wrap text-muted">{course.description}</p>
      </div>
      {job.view}
      {action.error && <p className="text-sm text-bad">{action.error}</p>}

      {data.lectures.map((l, i) => (
        <LectureCard
          key={l.id}
          courseId={courseId}
          lecture={l}
          n={i + 1}
          settings={settings}
          job={job}
          onChange={refresh}
        />
      ))}
      <AddLecture
        courseId={courseId}
        settings={settings}
        n={data.lectures.length + 1}
        onAdded={() => {
          refresh();
          onChange();
        }}
      />

      {settings.homework && data.lectures.length > 0 && (
        <HomeworkList courseId={courseId} items={data.homework} onAdded={refresh} />
      )}
      {settings.exam !== "none" && data.lectures.length > 0 && (
        <a href={examHref(courseId)} className={`${card} font-semibold text-accent`}>
          {settings.exam === "real" ? "Подготовка к экзамену →" : "Свой экзамен →"}
        </a>
      )}

      <details className={card}>
        <summary className="cursor-pointer text-sm font-medium">Таймеры курса</summary>
        <form
          className="mt-3 grid grid-cols-2 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const timers = Object.fromEntries(TIMERS.map(([k]) => [k, Number(form.get(k))]));
            action.run(async () => {
              await study(`/courses/${courseId}/settings`, "PATCH", {
                homework: settings.homework,
                exam: settings.exam,
                timers,
              });
              refresh();
              onChange();
            });
          }}
        >
          {TIMERS.map(([k, label]) => (
            <label key={k} className="grid gap-1 text-sm">
              {label}
              <input name={k} type="number" min={0} max={600} defaultValue={settings.timers[k]} className={field} />
            </label>
          ))}
          <div className="col-span-2">
            <Button type="submit" disabled={action.busy}>
              Сохранить
            </Button>
          </div>
        </form>
      </details>
    </div>
  );
}

function LectureCard({
  courseId,
  lecture,
  n,
  settings,
  job,
  onChange,
}: {
  courseId: string;
  lecture: StudyLecture;
  n: number;
  settings: StudySettings;
  job: ReturnType<typeof useStudyJob>;
  onChange: () => void;
}) {
  const action = useAction();
  const waiting = settings.materials === "video" && lecture.transcription === "running";
  return (
    <section className={card}>
      <h2 className="mb-3 font-semibold">
        {n}. {lecture.title}
      </h2>
      {lecture.hasVideo && lecture.transcription !== "done" && (
        <div className="mb-3 rounded-lg bg-warn-soft px-3.5 py-2 text-sm">
          {lecture.transcription === "running" ? (
            "Расшифровываю запись — это может занять долго."
          ) : (
            <>
              Расшифровки записи нет{lecture.transcriptionError ? `: ${lecture.transcriptionError}` : ""}. Квизы будут
              по остальному материалу.
              <label className="mt-2 block">
                Приложить готовые субтитры (srt, vtt, txt):{" "}
                <input
                  type="file"
                  accept=".srt,.vtt,.txt"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    action.run(async () => {
                      await study(`/courses/${courseId}/lectures/${lecture.id}/transcript`, "PUT", {
                        text: await file.text(),
                      });
                      onChange();
                    });
                  }}
                />
              </label>
              <Button
                onClick={() =>
                  action.run(async () => {
                    await study(`/courses/${courseId}/lectures/${lecture.id}/transcribe`, "POST");
                    onChange();
                  })
                }
              >
                Расшифровать ещё раз
              </Button>
            </>
          )}
        </div>
      )}
      <ul className="grid gap-2">
        {lecture.parts.map((p) => (
          <li key={p.step} className="flex flex-wrap items-center gap-3">
            <span className="min-w-0 flex-1 truncate text-[15px]">{p.title}</span>
            {p.generated ? (
              <a href={stepHref(courseId, lecture.id, p.step)} className="text-sm font-semibold text-accent">
                Открыть →
              </a>
            ) : (
              <Button
                disabled={job.running || waiting}
                onClick={() => job.start(`/parts/${lecture.id}/${p.step}/generate`)}
              >
                {settings.materials === "notes" ? "Сделать слайды и квиз" : "Сделать квиз"}
              </Button>
            )}
            {p.generated && settings.materials === "notes-video" && settings.exam !== "none" && (
              <Button disabled={job.running} onClick={() => job.start(`/parts/${lecture.id}/${p.step}/exam-slides`)}>
                Слайды к экзамену
              </Button>
            )}
          </li>
        ))}
      </ul>
      {action.error && <p className="mt-2 text-sm text-bad">{action.error}</p>}
    </section>
  );
}

function AddLecture({
  courseId,
  settings,
  n,
  onAdded,
}: {
  courseId: string;
  settings: StudySettings;
  n: number;
  onAdded: () => void;
}) {
  const action = useAction();
  const mode = settings.materials;
  const video = mode === "video" || mode === "notes-video";
  const slides = mode === "slides" || mode === "video";
  return (
    <form
      className={`${card} grid gap-3`}
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const data = new FormData(form);
        action.run(async () => {
          const sub = data.get("transcriptFile");
          if (sub instanceof File && sub.size) data.set("transcript", await sub.text());
          data.delete("transcriptFile");
          await study(`/courses/${courseId}/lectures`, "POST", data);
          form.reset();
          onAdded();
        });
      }}
    >
      <h2 className="font-semibold">Добавить лекцию {n}</h2>
      <input name="title" className={field} placeholder="Название лекции (необязательно)" />
      <label className="grid gap-1 text-sm">
        {slides ? "Презентация лектора (PDF)" : "Конспект лекции (PDF, md, txt)"}
        <input name="files" type="file" multiple accept={slides ? ".pdf" : ".pdf,.md,.txt"} />
      </label>
      {video && (
        <>
          <input name="videoPath" className={field} placeholder="Полный путь к записи на этом компьютере (…/lec.mp4)" />
          <label className="grid gap-1 text-sm">
            Субтитры, если есть (иначе расшифрую локально)
            <input name="transcriptFile" type="file" accept=".srt,.vtt,.txt" />
          </label>
        </>
      )}
      {action.error && <p className="text-sm text-bad">{action.error}</p>}
      <div>
        <Button type="submit" primary disabled={action.busy}>
          {action.busy ? "Обрабатываю…" : "Добавить"}
        </Button>
      </div>
    </form>
  );
}

function HomeworkList({
  courseId,
  items,
  onAdded,
}: {
  courseId: string;
  items: StudyCourseResponse["homework"];
  onAdded: () => void;
}) {
  const action = useAction();
  return (
    <section className={`${card} grid gap-3`}>
      <h2 className="font-semibold">Домашки</h2>
      {items.map((h) => (
        <a key={h.id} href={homeworkHref(courseId, h.id)} className="text-accent">
          {h.done ? "✓ " : ""}
          {h.title} →
        </a>
      ))}
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const data = new FormData(form);
          action.run(async () => {
            const picked = data.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
            const files = await Promise.all(picked.map(async (f) => ({ name: f.name, content: await f.text() })));
            const text = String(data.get("text") ?? "").trim();
            if (text) files.push({ name: "условие.txt", content: text });
            if (!files.length) throw new Error("приложи файлы или вставь условие");
            const made = await study<Homework>(`/courses/${courseId}/homework`, "POST", {
              title: data.get("title"),
              files,
            });
            form.reset();
            onAdded();
            window.location.hash = homeworkHref(courseId, made.id);
          });
        }}
      >
        <input name="title" required className={field} placeholder="Название новой домашки" />
        <textarea name="text" rows={3} className={field} placeholder="Условие текстом (или приложи файлы ниже)" />
        <input name="files" type="file" multiple />
        <p className="text-xs text-muted">README, заготовки кода, условия — только текстовые файлы.</p>
        {action.error && <p className="text-sm text-bad">{action.error}</p>}
        <div>
          <Button type="submit" disabled={action.busy}>
            Загрузить домашку
          </Button>
        </div>
      </form>
    </section>
  );
}
