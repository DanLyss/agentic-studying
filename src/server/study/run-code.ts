/**
 * Запуск решения ученика локальным тулчейном: сборка и прогон тестов во временной папке.
 * Ограничения: время, объём вывода, урезанное окружение (без ключей агента) и, где есть
 * bwrap (Linux) или sandbox-exec (macOS), — без сети и без записи вне временной папки.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunCodeResponse } from "../../lib/api.ts";
import type { CodeLanguage, Question } from "../../schema/index.ts";

export type CodeTask = Extract<Question, { type: "code" }>;

type Toolchain = { file: string; build?: string[]; run: string[] };

export const TOOLCHAINS: Record<CodeLanguage, Toolchain> = {
  cpp: { file: "main.cpp", build: ["g++", "-std=c++20", "-O1", "-o", "main", "main.cpp"], run: ["./main"] },
  python: { file: "main.py", run: ["python3", "-I", "main.py"] },
  rust: { file: "main.rs", build: ["rustc", "--edition", "2021", "-o", "main", "main.rs"], run: ["./main"] },
  haskell: { file: "Main.hs", build: ["ghc", "-O0", "-o", "main", "Main.hs"], run: ["./main"] },
};

const OUTPUT_LIMIT = 64 * 1024;
export type Limits = { buildMs: number; runMs: number };
const LIMITS: Limits = { buildMs: 60_000, runMs: 5_000 };

type Sandbox = (cmd: string[], dir: string) => string[];
let sandbox: Sandbox | undefined;

function findSandbox(): Sandbox {
  const none: Sandbox = (cmd) => cmd;
  if (process.env.CODE_SANDBOX === "off") return none;
  if (process.platform === "darwin") {
    return (cmd, dir) => [
      "sandbox-exec",
      "-p",
      `(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath ${JSON.stringify(dir)}) (literal "/dev/null"))`,
      ...cmd,
    ];
  }
  const probe = spawnSync("bwrap", ["--ro-bind", "/", "/", "--unshare-net", "true"]);
  if (probe.status !== 0) return none;
  return (cmd, dir) => [
    "bwrap",
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--bind",
    dir,
    dir,
    "--unshare-net",
    "--die-with-parent",
    "--chdir",
    dir,
    ...cmd,
  ];
}

type Exec = { code: number | null; stdout: string; stderr: string; timedOut: boolean; missing: boolean };

function exec(cmd: string[], dir: string, stdin: string, ms: number): Promise<Exec> {
  sandbox ??= findSandbox();
  const [bin = "", ...args] = sandbox(cmd, dir);
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd: dir,
      detached: true,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: dir, LANG: "C.UTF-8" },
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let missing = false;
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // уже завершился
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, ms);
    const take = (cur: string, chunk: Buffer) => {
      const next = cur + chunk.toString("utf8");
      if (next.length > OUTPUT_LIMIT) kill();
      return next.slice(0, OUTPUT_LIMIT);
    };
    child.stdout.on("data", (c: Buffer) => {
      stdout = take(stdout, c);
    });
    child.stderr.on("data", (c: Buffer) => {
      stderr = take(stderr, c);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
    child.on("error", (e: NodeJS.ErrnoException) => {
      missing = e.code === "ENOENT";
      stderr += e.message;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      kill();
      resolve({ code, stdout, stderr, timedOut, missing });
    });
  });
}

const normalize = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .trimEnd();

/** Собрать решение и прогнать все тесты задачи. */
export async function runCode(task: CodeTask, code: string, limits: Limits = LIMITS): Promise<RunCodeResponse> {
  const tool = TOOLCHAINS[task.language];
  const dir = await realpath(await mkdtemp(join(tmpdir(), "study-run-")));
  try {
    await writeFile(join(dir, tool.file), `${code}\n${task.harness}\n`);
    if (tool.build) {
      const b = await exec(tool.build, dir, "", limits.buildMs);
      if (b.missing) return { passed: false, error: `не найден ${tool.build[0]}: установи тулчейн`, cases: [] };
      if (b.code !== 0) {
        const why = b.timedOut ? "сборка не уложилась во время" : `${b.stderr}\n${b.stdout}`.trim();
        return { passed: false, error: why.slice(0, 8000), cases: [] };
      }
    }
    const cases: RunCodeResponse["cases"] = [];
    for (const t of task.cases) {
      const r = await exec(tool.run, dir, t.stdin, limits.runMs);
      if (r.missing) return { passed: false, error: `не найден ${tool.run[0]}: установи тулчейн`, cases: [] };
      const ok = r.code === 0 && !r.timedOut && normalize(r.stdout) === normalize(t.stdout);
      cases.push({
        ok,
        stdin: t.stdin,
        expected: t.stdout,
        actual: r.stdout.slice(0, 4000),
        error: r.timedOut ? "превышено время" : r.code !== 0 ? r.stderr.slice(0, 4000) || `код ${r.code}` : undefined,
      });
      if (r.timedOut) break;
    }
    return { passed: cases.length === task.cases.length && cases.every((c) => c.ok), cases };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Прогнать ответы на задачи квиза (пустые и чужие id игнорируются — их отклонит проверка сдачи). */
export async function runCodeAnswers(quiz: Question[], answers: { question: string; answer: number | string }[]) {
  const results = new Map<string, "correct" | "wrong">();
  for (const a of answers) {
    const q = quiz.find((x) => x.id === a.question);
    if (q?.type !== "code" || typeof a.answer !== "string") continue;
    results.set(q.id, (await runCode(q, a.answer)).passed ? "correct" : "wrong");
  }
  return results;
}
