import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("playlist sync mirrors watchlists to Jellyfin and survives outages", () => {
  // Isolate the server-only/db mocks from other test files.
  const result = Bun.spawnSync(
    [process.execPath, "lib/jellyfin/__tests__/playlist-sync-scenarios.ts"],
    { cwd: fileURLToPath(new URL("../../", import.meta.url)) },
  );
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});
