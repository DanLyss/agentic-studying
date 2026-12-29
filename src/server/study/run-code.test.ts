import { describe, expect, it } from "vitest";
import { type CodeTask, runCode } from "./run-code.ts";

const task = (over: Partial<CodeTask>): CodeTask => ({
  id: "q1",
  type: "code",
  prompt: "сумма",
  language: "python",
  starter: "",
  harness: "print(add(*map(int, input().split())))",
  cases: [{ stdin: "2 3\n", stdout: "5\n" }],
  reference: "def add(a, b):\n    return a + b",
  ...over,
});

describe("runCode", () => {
  it("принимает верное решение и отклоняет неверное", async () => {
    expect((await runCode(task({}), task({}).reference)).passed).toBe(true);
    const bad = await runCode(task({}), "def add(a, b):\n    return a - b");
    expect(bad.passed).toBe(false);
    expect(bad.cases[0]?.actual.trim()).toBe("-1");
  });

  it("C++: ошибка сборки и успешный прогон", async () => {
    const t = task({
      language: "cpp",
      harness: "#include <iostream>\nint main(){int a,b;std::cin>>a>>b;std::cout<<add(a,b);}",
    });
    expect((await runCode(t, "int add(int a,int b){return a+b;}")).passed).toBe(true);
    const broken = await runCode(t, "int add(int a,int b){return }");
    expect(broken.passed).toBe(false);
    expect(broken.error).toContain("main.cpp");
  }, 60_000);

  it("обрывает зависшее решение и не отдаёт окружение сервера", async () => {
    const loop = await runCode(task({}), "def add(a, b):\n    while True: pass", { buildMs: 1000, runMs: 500 });
    expect(loop.cases[0]?.error).toBe("превышено время");
    process.env.FAKE_SECRET = "s3cret";
    const leak = await runCode(task({}), "import os\ndef add(a, b):\n    return os.environ.get('FAKE_SECRET')");
    expect(leak.cases[0]?.actual.trim()).toBe("None");
  });
});

describe("Rust", () => {
  it("собирает и проверяет", async () => {
    const t = task({
      language: "rust",
      harness: 'fn main(){println!("{}", add(2,3));}',
      cases: [{ stdin: "", stdout: "5" }],
    });
    expect((await runCode(t, "fn add(a:i32,b:i32)->i32{a+b}")).passed).toBe(true);
  }, 90_000);
});
