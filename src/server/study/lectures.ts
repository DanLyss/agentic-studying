/** Создание курса по лекциям и добавление лекции: материал режется на части без участия модели. */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { Course, SCHEMA_VERSION, type StudySettings } from "../../schema/index.ts";
import { partLabel } from "../../schema/study.ts";
import { pdfTools } from "../pdf.ts";
import { appDir } from "../workspace.ts";
import {
  type LectureSource,
  loadSource,
  loadStudyCourse,
  locked,
  mediaDir,
  type Part,
  StudyError,
  sourceFile,
  writeJson,
} from "./store.ts";

const run = promisify(execFile);
const VIDEO = new Set([".mp4", ".webm", ".m4v", ".mov", ".mkv"]);

const TRANSLIT: Record<string, string> = Object.fromEntries(
  "а:a б:b в:v г:g д:d е:e ё:e ж:zh з:z и:i й:i к:k л:l м:m н:n о:o п:p р:r с:s т:t у:u ф:f х:h ц:c ч:ch ш:sh щ:sch ы:y э:e ю:yu я:ya"
    .split(" ")
    .map((p) => p.split(":") as [string, string]),
);

export function slugify(title: string): string {
  return [...title.toLowerCase()]
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join("")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

export async function createStudyCourse(
  learningDir: string,
  input: { title: string; overview: string; lang: string; study: StudySettings },
  now = new Date(),
) {
  let id = slugify(input.title) || `course-${randomBytes(3).toString("hex")}`;
  if (existsSync(join(learningDir, id))) id = `${id}-${randomBytes(2).toString("hex")}`;
  const course = Course.parse({
    schemaVersion: SCHEMA_VERSION,
    id,
    title: input.title,
    description: input.overview,
    lang: input.lang,
    createdAt: now.toISOString(),
    subtopics: [],
    study: input.study,
  });
  await writeJson(join(learningDir, id, "course.json"), course);
  return course;
}

/** Сколько частей в лекции: 2–3, совсем короткая — одна. */
export const partCount = (units: number) => (units <= 1 ? 1 : units <= 24 ? 2 : 3);

export function split<T>(items: T[], n: number): T[][] {
  return Array.from({ length: n }, (_, i) =>
    items.slice(Math.round((i * items.length) / n), Math.round(((i + 1) * items.length) / n)),
  );
}

/** Конспект текстом → 1–3 куска по границам разделов/абзацев, примерно равной длины. */
export function splitText(text: string): string[] {
  const blocks = text.split(/\n(?=#{1,4} )|\n\s*\n/).filter((b) => b.trim());
  if (!blocks.length) return [];
  const n = Math.min(blocks.length, text.length < 800 ? 1 : text.length < 12_000 ? 2 : 3);
  const out: string[] = [];
  let cur: string[] = [];
  let done = 0;
  const total = blocks.reduce((s, b) => s + b.length, 0);
  blocks.forEach((b, i) => {
    cur.push(b);
    done += b.length;
    const left = blocks.length - i - 1;
    if (out.length < n - 1 && (done >= ((out.length + 1) * total) / n || left === n - out.length - 1)) {
      out.push(cur.join("\n\n"));
      cur = [];
    }
  });
  if (cur.length) out.push(cur.join("\n\n"));
  return out;
}

export type Segment = { start: number; text: string };

/** SRT/VTT → отрезки с временем; обычный текст — без времени (пустой список). */
export function parseSubtitles(text: string): Segment[] {
  const out: Segment[] = [];
  for (const block of text.replace(/\r/g, "").split(/\n\n+/)) {
    const lines = block.split("\n");
    const i = lines.findIndex((l) => l.includes("-->"));
    if (i === -1) continue;
    const m = lines[i]?.match(/(?:(\d+):)?(\d{1,2}):(\d{2})[.,]\d+\s*-->/);
    if (!m) continue;
    const start = Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    const body = lines
      .slice(i + 1)
      .join(" ")
      .trim();
    if (body) out.push({ start, text: body });
  }
  return out;
}

/** Разложить расшифровку по частям: по времени, а без временных меток — поровну. */
export function assignTranscript(parts: Part[], transcript: string): Part[] {
  const segments = parseSubtitles(transcript);
  if (segments.length && parts.every((p) => p.video)) {
    return parts.map((p) => ({
      ...p,
      transcript: segments
        .filter((s) => s.start >= (p.video?.from ?? 0) && s.start < (p.video?.to ?? Number.POSITIVE_INFINITY))
        .map((s) => s.text)
        .join(" "),
    }));
  }
  const lines = segments.length ? segments.map((s) => s.text) : transcript.split("\n").filter((l) => l.trim());
  const chunks = split(lines, parts.length);
  return parts.map((p, i) => ({ ...p, transcript: (chunks[i] ?? []).join("\n") }));
}

async function videoSeconds(file: string): Promise<number | undefined> {
  try {
    const { stdout } = await run("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "csv=p=0",
      file,
    ]);
    const n = Number(stdout.trim());
    return n > 0 ? n : undefined;
  } catch {
    return undefined;
  }
}

async function renderPdf(data: Buffer, out: string, prefix: string) {
  const tmp = await mkdtemp(join(tmpdir(), "study-pdf-"));
  try {
    const src = join(tmp, "in.pdf");
    await writeFile(src, data);
    const script = join(appDir, "src/server/study/render_pdf.py");
    const { stdout } = await run(pdfTools().python, ["-I", script, src, out, prefix], {
      maxBuffer: 64 * 1024 * 1024,
      timeout: 300_000,
    });
    return JSON.parse(stdout) as { image: string; text: string }[];
  } catch (e) {
    throw new StudyError(422, `PDF не обработан (нужен npm run setup): ${(e as Error).message.slice(0, 500)}`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export type LectureInput = {
  title?: string;
  files: File[];
  /** Путь к записи на этой машине (копируется в курс). */
  videoPath?: string;
  transcript?: string;
};

export async function addLecture(learningDir: string, courseId: string, input: LectureInput) {
  const dir = join(learningDir, courseId);
  return locked(join(dir, "course.json"), async () => {
    const course = await loadStudyCourse(dir);
    const mode = course.study.materials;
    const needsVideo = mode === "video" || mode === "notes-video";
    const n = course.subtopics.length + 1;
    const id = `l${String(n).padStart(2, "0")}`;

    const pdfs = input.files.filter((f) => f.name.toLowerCase().endsWith(".pdf"));
    const texts = input.files.filter((f) => /\.(md|txt)$/i.test(f.name));
    if (pdfs.length + texts.length !== input.files.length) throw new StudyError(422, "можно PDF, md и txt");
    if ((mode === "slides" || mode === "video") && (!pdfs.length || texts.length)) {
      throw new StudyError(422, "нужна презентация лектора в PDF (pptx сначала экспортируй в PDF)");
    }
    if ((mode === "notes" || mode === "notes-video") && !input.files.length) {
      throw new StudyError(422, "нужен конспект лекции (PDF, md или txt)");
    }
    const video = input.videoPath?.trim();
    if (needsVideo) {
      if (!video || !isAbsolute(video) || !VIDEO.has(extname(video).toLowerCase())) {
        throw new StudyError(422, "укажи полный путь к записи (mp4, webm, m4v, mov, mkv)");
      }
      if (!(await stat(video).catch(() => undefined))?.isFile()) throw new StudyError(422, `файла ${video} нет`);
    } else if (video) throw new StudyError(422, "в этом режиме курса видео не используется");

    await mkdir(mediaDir(dir), { recursive: true });
    const pages: { image: string; text: string }[] = [];
    for (const [i, f] of pdfs.entries()) {
      pages.push(...(await renderPdf(Buffer.from(await f.arrayBuffer()), mediaDir(dir), `${id}-${i + 1}`)));
    }
    const text = (await Promise.all(texts.map((f) => f.text()))).join("\n\n");

    let parts: Omit<Part, "step">[];
    const blank = { pages: [], notes: "", transcript: "" };
    if (pages.length) {
      parts = split(pages, partCount(pages.length)).map((p) => ({ ...blank, pages: p, notes: "" }));
      const extra = split(splitText(text), parts.length);
      parts = parts.map((p, i) => ({ ...p, notes: (extra[i] ?? []).join("\n\n") }));
    } else {
      parts = splitText(text).map((notes) => ({ ...blank, notes }));
    }
    if (!parts.length) throw new StudyError(422, "в файлах не нашлось материала");

    let numbered: Part[] = parts.map((p, i) => ({ ...p, step: String(i + 1).padStart(2, "0") }));
    if (needsVideo && video) {
      const file = `${id}${extname(video).toLowerCase()}`;
      await copyFile(video, join(mediaDir(dir), file));
      const total = await videoSeconds(video);
      // Без ffprobe длительность неизвестна: каждая часть показывает всю запись.
      numbered = numbered.map((p, i) => ({
        ...p,
        video: total
          ? {
              file,
              from: Math.floor((i * total) / numbered.length),
              to: Math.ceil(((i + 1) * total) / numbered.length),
            }
          : { file, from: 0 },
      }));
    }
    if (input.transcript?.trim()) numbered = assignTranscript(numbered, input.transcript);

    const source: LectureSource = {
      lecture: id,
      parts: numbered,
      transcription: input.transcript?.trim() ? "done" : "none",
    };
    await writeJson(sourceFile(dir, id), source);

    const title = input.title?.trim() || `Лекция ${n}`;
    const firstLine = (p: Part) =>
      (p.notes || p.pages[0]?.text || "")
        .split("\n")
        .find((l) => l.trim())
        ?.replace(/^#+\s*/, "")
        .slice(0, 160) ?? "";
    // Дописываем только новый блок; прежние не меняются.
    const raw = JSON.parse(await readFile(join(dir, "course.json"), "utf8")) as { subtopics: unknown[] };
    raw.subtopics.push({
      id,
      title,
      summary: "",
      sources: [],
      steps: numbered.map((p, i) => ({
        id: p.step,
        title: `${partLabel(n - 1, i)} · ${firstLine(p) || "часть лекции"}`,
        summary: firstLine(p),
      })),
    });
    Course.parse(raw);
    await writeJson(join(dir, "course.json"), raw);
    return { lecture: id, needsTranscript: needsVideo && source.transcription === "none" };
  });
}

/** Расшифровать запись в фоне: TRANSCRIBE_CMD <video> или scripts/transcribe.py (faster-whisper). */
export async function transcribe(learningDir: string, courseId: string, lecture: string) {
  const dir = join(learningDir, courseId);
  const source = await loadSource(dir, lecture);
  const video = source.parts.find((p) => p.video)?.video;
  if (!video) throw new StudyError(422, "у лекции нет записи");
  if (source.transcription === "running") throw new StudyError(409, "расшифровка уже идёт");
  const custom = process.env.TRANSCRIBE_CMD;
  const [bin, args] = custom ? [custom, []] : [pdfTools().python, [join(appDir, "scripts/transcribe.py")]];
  await writeJson(sourceFile(dir, lecture), { ...source, transcription: "running", transcriptionError: undefined });
  const done = run(bin, [...args, join(mediaDir(dir), video.file)], {
    maxBuffer: 64 * 1024 * 1024,
    timeout: 6 * 3600_000,
  }).then(async ({ stdout }) => {
    if (!stdout.trim()) throw new Error("пустая расшифровка");
    const parts = assignTranscript(source.parts, stdout);
    await writeJson(sourceFile(dir, lecture), { ...source, parts, transcription: "done" });
  });
  done.catch(async (e: Error) => {
    await writeJson(sourceFile(dir, lecture), {
      ...source,
      transcription: "error",
      transcriptionError: e.message.slice(-800),
    });
  });
  return done;
}
