import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";

const app = createApp({ learningDir: resolve(import.meta.dirname, "../../examples") });

describe("только локальные запросы", () => {
  it("пускает localhost", async () => {
    expect((await app.request("/api/courses", { headers: { origin: "http://localhost:5173" } })).status).toBe(200);
  });
  it.each([{ origin: "https://evil.example" }, { host: "evil.example:8787" }, { origin: "null" }])(
    "отклоняет %o",
    async (headers) => {
      expect((await app.request("/api/courses", { headers })).status).toBe(403);
    },
  );
});
