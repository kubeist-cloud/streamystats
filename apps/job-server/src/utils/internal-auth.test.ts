import { afterEach, expect, test } from "bun:test";
import { Hono } from "hono";
import { requireInternalKey } from "./internal-auth";

const saved = {
  INTERNAL_API_KEY: process.env.INTERNAL_API_KEY,
  SESSION_SECRET: process.env.SESSION_SECRET,
};
afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const app = new Hono();
app.use("/ai-tasks/*", requireInternalKey);
app.post("/ai-tasks/trigger", (c) => c.json({ ok: true }));

const call = async (key?: string) =>
  (
    await app.request("/ai-tasks/trigger", {
      method: "POST",
      headers: key === undefined ? {} : { "X-Internal-Api-Key": key },
    })
  ).status;

test("only the internal key gets through", async () => {
  process.env.INTERNAL_API_KEY = "internal";
  process.env.SESSION_SECRET = "session";
  expect(await call()).toBe(401);
  expect(await call("session")).toBe(401);
  expect(await call("internal")).toBe(200);
});

test("falls back to SESSION_SECRET (all-in-one image)", async () => {
  delete process.env.INTERNAL_API_KEY;
  process.env.SESSION_SECRET = "session";
  expect(await call("session")).toBe(200);
});

test("refuses everything without a configured key", async () => {
  delete process.env.INTERNAL_API_KEY;
  delete process.env.SESSION_SECRET;
  expect(await call("")).toBe(503);
});
