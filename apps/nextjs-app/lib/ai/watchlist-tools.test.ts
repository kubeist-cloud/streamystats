import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("watchlist tools enforce schema and ownership rules", () => {
  // Isolate the server-only/db mocks from other test files.
  const result = Bun.spawnSync(
    [process.execPath, "lib/ai/__tests__/watchlist-tools-scenarios.ts"],
    { cwd: fileURLToPath(new URL("../../", import.meta.url)) },
  );
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});
