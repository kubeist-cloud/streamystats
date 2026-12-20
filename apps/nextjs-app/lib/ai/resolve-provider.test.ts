import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("group rules resolve providers by priority with default fallback", () => {
  // Isolate the server-only mock from other test files.
  const result = Bun.spawnSync(
    [process.execPath, "lib/ai/__tests__/resolve-provider-scenarios.ts"],
    { cwd: fileURLToPath(new URL("../../", import.meta.url)) },
  );
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});
