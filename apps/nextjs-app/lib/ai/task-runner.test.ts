import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("task runner prompt rendering, eligibility and tool-call logging", () => {
  // Isolate the server-only mock from other test files.
  const result = Bun.spawnSync(
    [process.execPath, "lib/ai/__tests__/task-runner-scenarios.ts"],
    { cwd: fileURLToPath(new URL("../../", import.meta.url)) },
  );
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});
