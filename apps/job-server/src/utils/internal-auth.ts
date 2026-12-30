import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

/**
 * Shared secret between the web app and the job server. Falls back to
 * SESSION_SECRET, which is all the all-in-one image is given.
 */
export function getInternalApiKey(): string | undefined {
  return process.env.INTERNAL_API_KEY || process.env.SESSION_SECRET;
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Only lets callers through that know the internal key. */
export const requireInternalKey: MiddlewareHandler = async (c, next) => {
  const expected = getInternalApiKey();
  if (!expected) {
    return c.json(
      { error: "INTERNAL_API_KEY or SESSION_SECRET must be configured" },
      503
    );
  }
  const provided = c.req.header("X-Internal-Api-Key") ?? "";
  if (!timingSafeEqual(digest(provided), digest(expected))) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  await next();
};
