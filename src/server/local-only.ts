/**
 * Сервер только для этой машины: он умеет запускать код ученика, поэтому запросы с чужих
 * сайтов (CSRF) и по чужому имени хоста (DNS rebinding) отклоняются.
 */
import type { MiddlewareHandler } from "hono";

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLocal(url: string): boolean {
  try {
    return LOCAL.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

export const localOnly: MiddlewareHandler = async (c, next) => {
  const origin = c.req.header("origin");
  const host = c.req.header("host");
  if (!isLocal(c.req.url) || (host && !isLocal(`http://${host}`)) || (origin && !isLocal(origin))) {
    return c.json({ error: "запросы принимаются только с этой машины" }, 403);
  }
  await next();
};
