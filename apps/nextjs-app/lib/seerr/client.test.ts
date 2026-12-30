import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("seerr client normalizes responses and handles errors", () => {
  // Isolate the server-only mock from other test files.
  const result = Bun.spawnSync(
    [process.execPath, "lib/seerr/__tests__/client-scenarios.ts"],
    { cwd: fileURLToPath(new URL("../../", import.meta.url)) },
  );
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});
