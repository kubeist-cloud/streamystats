import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  aiTaskRuns,
  closeConnection,
  db,
  items,
  libraries,
  type Server,
  servers,
  users,
  watchlistItems,
  watchlists,
} from "@streamystats/database";
import { eq, inArray, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";

mock.module("server-only", () => ({}));
mock.module("next/cache", () => ({
  cacheLife: () => {},
  cacheTag: () => {},
  revalidateTag: () => {},
  revalidatePath: () => {},
  updateTag: () => {},
}));
mock.module("@/lib/jellyfin/playlist-sync", () => ({
  syncWatchlistToJellyfin: async () => {},
  deleteJellyfinPlaylist: async () => {},
}));
const providers = await import("../ai-providers");
const tasks = await import("../ai-tasks");
const { executeAiTaskForUser } = await import("../../ai/task-runner");
const { replaceWatchlistItems } = await import("../watchlists");

const testUrl = process.env.STREAMYSTATS_TEST_DATABASE_URL;
const originalUrl = process.env.DATABASE_URL;

describe.skipIf(!testUrl)("AI providers, automations and watchlists", () => {
  const suffix = crypto.randomUUID();
  const userId = `user-${suffix}`;
  let mine: Server;
  let other: Server;

  beforeAll(async () => {
    if (!testUrl || !new URL(testUrl).pathname.endsWith("_test"))
      throw new Error("Use a dedicated database ending in _test");
    await closeConnection();
    process.env.DATABASE_URL = testUrl;
    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
    await migrate(db, {
      migrationsFolder: fileURLToPath(
        new URL("../../../../../packages/database/drizzle", import.meta.url),
      ),
    });
    [mine, other] = await db
      .insert(servers)
      .values(
        ["mine", "other"].map((name) => ({
          name,
          url: `http://${name}-${suffix}`,
          apiKey: "k",
        })),
      )
      .returning();
    await db
      .insert(users)
      .values({ id: userId, name: "User", serverId: mine.id });
  });

  afterAll(async () => {
    await db.delete(servers).where(inArray(servers.id, [mine.id, other.id]));
    await closeConnection();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });

  const newProvider = (serverId: number) =>
    providers.createAiProvider({
      serverId,
      name: "P",
      provider: "openai-compatible",
      baseUrl: "https://one.example/v1",
      apiKey: "secret",
      model: "m",
    });
  const storedKey = async (providerId: number) =>
    (await providers.getAiProviderWithSecret({ serverId: mine.id, providerId }))
      ?.apiKey;

  test("a stored key stays with its endpoint", async () => {
    const { id: providerId } = await newProvider(mine.id);
    const update = (
      patch: Partial<Parameters<typeof providers.updateAiProvider>[0]>,
    ) =>
      providers.updateAiProvider({ ...patch, serverId: mine.id, providerId });
    await update({ name: "New", baseUrl: "https://one.example/v1/" });
    expect(await storedKey(providerId)).toBe("secret");
    await update({ baseUrl: "https://two.example/v1" });
    expect(await storedKey(providerId)).toBeNull();
    await update({ baseUrl: "https://one.example/v1", apiKey: "again" });
    expect(await storedKey(providerId)).toBe("again");
    await update({ provider: "gemini" });
    expect(await storedKey(providerId)).toBeNull();
    // Two spellings of one Anthropic address.
    const anthropic = "https://api.anthropic.com";
    await update({ provider: "anthropic", baseUrl: anthropic, apiKey: "a" });
    await update({ baseUrl: `${anthropic}/v1` });
    expect(await storedKey(providerId)).toBe("a");
    await update({ baseUrl: null });
    expect(await storedKey(providerId)).toBe("a");
    await update({ baseUrl: "https://proxy.example" });
    expect(await storedKey(providerId)).toBeNull();
  });

  test("group rules only accept providers of their own server", async () => {
    const own = await newProvider(mine.id);
    const foreign = await newProvider(other.id);
    const rule = (aiProviderId: number) => ({
      groupName: "g",
      aiProviderId,
      priority: 1,
      enabled: true,
    });
    const save = (ids: number[]) =>
      providers.replaceGroupRulesForServer({
        serverId: mine.id,
        rules: ids.map(rule),
      });
    expect(await save([own.id])).toHaveLength(1);
    expect(save([own.id, foreign.id])).rejects.toThrow(
      providers.UnknownRuleProviderError,
    );
    const kept = await providers.getGroupRulesForServer({ serverId: mine.id });
    expect(kept.map((r) => r.aiProviderId)).toEqual([own.id]);
  });

  const newTask = (over = {}) =>
    tasks.createAiTask({
      serverId: mine.id,
      input: { name: "T", prompt: "p", cronExpression: "0 6 * * 1", ...over },
    });

  test("editing a task cannot move it to another server", async () => {
    const task = await newTask();
    const updated = await tasks.updateAiTask({
      taskId: task.id,
      serverId: mine.id,
      input: { name: "Renamed", serverId: other.id } as { name: string },
    });
    expect(updated).toMatchObject({
      name: "Renamed",
      serverId: mine.id,
      prompt: "p",
    });
  });

  test("a queued run respects an opt-out", async () => {
    const task = await newTask();
    await tasks.upsertUserTaskPreference({
      taskId: task.id,
      userId,
      optedIn: false,
    });
    const run = await executeAiTaskForUser({
      taskId: task.id,
      userId,
      trigger: "scheduled",
    });
    expect(run.status).toBe("skipped");
    expect(run.errorMessage).toContain("no longer takes part");
  });

  test("only the first self-started run of the hour goes ahead", async () => {
    const task = await newTask();
    const [first, second] = await db
      .insert(aiTaskRuns)
      .values(
        [1, 2].map(() => ({
          taskId: task.id,
          serverId: mine.id,
          userId,
          trigger: "manual_user",
          status: "running",
        })),
      )
      .returning();
    const blocked = (runId: number) =>
      tasks.hasEarlierManualUserRun({ taskId: task.id, userId, runId });
    expect(await blocked(first.id)).toBe(false);
    expect(await blocked(second.id)).toBe(true);
    const third = await executeAiTaskForUser({
      taskId: task.id,
      userId,
      trigger: "manual_user",
    });
    expect(third.errorMessage).toContain("within the last hour");
  });

  test("a replacement without valid items leaves the watchlist alone", async () => {
    const libraryId = `library-${suffix}`;
    const itemId = `item-${suffix}`;
    await db
      .insert(libraries)
      .values({ id: libraryId, name: "L", type: "movies", serverId: mine.id });
    await db.insert(items).values({
      id: itemId,
      name: "Film",
      type: "Movie",
      isFolder: false,
      serverId: mine.id,
      libraryId,
      rawData: {} as never,
    });
    const [list] = await db
      .insert(watchlists)
      .values({ serverId: mine.id, userId, name: "W" })
      .returning();
    const replace = (itemIds: string[]) =>
      replaceWatchlistItems({ watchlistId: list.id, userId, itemIds });
    const count = async () =>
      (
        await db
          .select()
          .from(watchlistItems)
          .where(eq(watchlistItems.watchlistId, list.id))
      ).length;
    expect(await replace([itemId, "made-up"])).toMatchObject({ replaced: 1 });
    expect((await replace(["made-up"])).ok).toBe(false);
    expect(await count()).toBe(1);
    expect((await replace([])).ok).toBe(true);
    expect(await count()).toBe(0);
  });
});
