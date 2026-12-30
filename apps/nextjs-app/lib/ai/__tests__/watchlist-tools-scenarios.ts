import { mock } from "bun:test";
import assert from "node:assert/strict";

mock.module("server-only", () => ({}));

// Load the real module first so table objects stay genuine; only `db` is faked.
const realDbModule = await import("@streamystats/database");

type WatchlistRow = Record<string, unknown> | null;
let watchlistRow: WatchlistRow = null;
let itemsRows: { id: string; type: string | null }[] = [];
let existingItemRows: { itemId: string }[] = [];
let insertedRows: Record<string, unknown>[] = [];
let deletedWhere = false;
let updatedSets: Record<string, unknown>[] = [];

const fakeDb = {
  query: {
    watchlists: {
      findFirst: async () => watchlistRow,
    },
  },
  select: () => ({
    from: (table: unknown) => ({
      where: async () =>
        table === realDbModule.items ? itemsRows : existingItemRows,
    }),
  }),
  insert: () => ({
    values: async (rows: Record<string, unknown>[]) => {
      insertedRows = rows;
      return rows;
    },
  }),
  update: () => ({
    set: (set: Record<string, unknown>) => {
      updatedSets.push(set);
      return { where: async () => [] };
    },
  }),
  delete: () => ({
    where: async () => {
      deletedWhere = true;
      return [];
    },
  }),
  transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      delete: () => ({
        where: async () => {
          deletedWhere = true;
          return [];
        },
      }),
      insert: () => ({
        values: async (rows: Record<string, unknown>[]) => {
          insertedRows = rows;
          return rows;
        },
      }),
      update: () => ({
        set: (set: Record<string, unknown>) => {
          updatedSets.push(set);
          return { where: async () => [] };
        },
      }),
    }),
};

mock.module("@streamystats/database", () => ({
  ...realDbModule,
  db: fakeDb,
}));

// Playlist mirroring is covered by lib/jellyfin tests; keep it inert here so
// watchlist-tool tests stay focused on schema and ownership rules.
mock.module("@/lib/jellyfin/playlist-sync", () => ({
  syncWatchlistToJellyfin: async () => {},
  deleteJellyfinPlaylist: async () => {},
  syncUserWatchlistsToJellyfin: async () => ({ synced: 0, failed: 0 }),
}));

const { dedupePreserveOrder, partitionWatchlistItemIds } = await import(
  "../../db/watchlists"
);
const { createWatchlistTools, resolveWatchlistRef, summarizeWatchlist } =
  await import("../watchlist-tools");

const ownedWatchlist = {
  id: 5,
  serverId: 1,
  userId: "u1",
  name: "My List",
  description: null,
  isPublic: false,
  allowedItemType: null,
  source: "manual",
  aiTaskId: null,
  aiGeneratedAt: null,
  updatedAt: new Date(),
  defaultSortOrder: "custom",
};

// --- dedupePreserveOrder ---
assert.deepEqual(dedupePreserveOrder(["a", "b", "a", "c", "b"]), [
  "a",
  "b",
  "c",
]);
assert.deepEqual(dedupePreserveOrder([" a ", "", "b", "a"]), ["a", "b"]);

// --- partitionWatchlistItemIds ---
{
  const { valid, invalid } = partitionWatchlistItemIds({
    candidateIds: ["a", "b", "missing"],
    fetchedItems: [
      { id: "a", type: "Movie" },
      { id: "b", type: "Series" },
    ],
    allowedItemType: null,
  });
  assert.deepEqual(valid, ["a", "b"]);
  assert.deepEqual(invalid, ["missing"]);
}

{
  // allowedItemType filters out wrong types
  const { valid, invalid } = partitionWatchlistItemIds({
    candidateIds: ["a", "b"],
    fetchedItems: [
      { id: "a", type: "Movie" },
      { id: "b", type: "Series" },
    ],
    allowedItemType: "Movie",
  });
  assert.deepEqual(valid, ["a"]);
  assert.deepEqual(invalid, ["b"]);
}

// --- tool surface ---
const tools = createWatchlistTools({ serverId: 1, userId: "u1" });
const toolNames = Object.keys(tools).sort();
assert.deepEqual(toolNames, [
  "addItemsToWatchlist",
  "createWatchlist",
  "deleteWatchlist",
  "getWatchlistItems",
  "listUserWatchlists",
  "removeItemsFromWatchlist",
  "replaceWatchlistItems",
  "updateWatchlist",
]);
for (const name of toolNames) {
  const t = tools[name as keyof typeof tools];
  assert.equal(typeof t.execute, "function", `${name} has execute`);
  assert.ok(t.inputSchema, `${name} has inputSchema`);
}

// --- input schema validation ---
{
  const schema = tools.createWatchlist.inputSchema;
  assert.equal(schema.safeParse({}).success, false);
  assert.equal(schema.safeParse({ name: "x" }).success, true);
  assert.equal(
    schema.safeParse({ name: "x", allowedItemType: "Movie" }).success,
    true,
  );
  assert.equal(
    schema.safeParse({ name: "x", allowedItemType: "Book" }).success,
    false,
  );
}

{
  const schema = tools.addItemsToWatchlist.inputSchema;
  assert.equal(
    schema.safeParse({ watchlistId: 1, itemIds: [] }).success,
    false,
  );
  assert.equal(
    schema.safeParse({ watchlistId: 1, itemIds: ["a"] }).success,
    true,
  );
  assert.equal(schema.safeParse({ name: "My", itemIds: ["a"] }).success, true);
}

{
  const schema = tools.updateWatchlist.inputSchema;
  assert.equal(
    schema.safeParse({ watchlistId: 1, defaultSortOrder: "name" }).success,
    true,
  );
  assert.equal(
    schema.safeParse({ watchlistId: 1, defaultSortOrder: "bogus" }).success,
    false,
  );
}

// --- resolveWatchlistRef visibility rules ---
watchlistRow = { ...ownedWatchlist, isPublic: false, userId: "other" };
assert.equal(
  await resolveWatchlistRef({ serverId: 1, userId: "u1", watchlistId: 5 }),
  null,
  "private list owned by someone else is invisible",
);

watchlistRow = { ...ownedWatchlist, isPublic: true, userId: "other" };
assert.equal(
  (await resolveWatchlistRef({ serverId: 1, userId: "u1", watchlistId: 5 }))
    ?.id,
  5,
  "public list is visible to non-owner",
);

watchlistRow = { ...ownedWatchlist };
assert.equal(
  (await resolveWatchlistRef({ serverId: 1, userId: "u1", watchlistId: 5 }))
    ?.id,
  5,
);
assert.equal(
  await resolveWatchlistRef({ serverId: 1, userId: "u1" }),
  null,
  "no ref given resolves to null",
);

// --- getWatchlistItems on an invisible list ---
watchlistRow = { ...ownedWatchlist, isPublic: false, userId: "other" };
{
  const result = await tools.getWatchlistItems.execute?.(
    { watchlistId: 5 },
    { toolCallId: "t", messages: [] },
  );
  assert.equal(result?.items?.length ?? 0, 0);
  assert.match(String(result?.message), /not found|not visible/i);
}

// --- addItemsToWatchlist ownership guard (public list owned by another user) ---
watchlistRow = { ...ownedWatchlist, isPublic: true, userId: "other" };
{
  const result = await tools.addItemsToWatchlist.execute?.(
    { watchlistId: 5, itemIds: ["a"] },
    { toolCallId: "t", messages: [] },
  );
  assert.equal(result?.added, 0);
  assert.match(String(result?.message), /own/i);
}

// --- addItemsToWatchlist: owner path adds valid, skips invalid + dupes ---
watchlistRow = { ...ownedWatchlist };
itemsRows = [
  { id: "a", type: "Movie" },
  { id: "b", type: "Series" },
];
existingItemRows = [{ itemId: "b" }];
insertedRows = [];
{
  const result = await tools.addItemsToWatchlist.execute?.(
    { watchlistId: 5, itemIds: ["a", "b", "missing", "a"] },
    { toolCallId: "t", messages: [] },
  );
  assert.equal(result?.added, 1);
  assert.deepEqual(result?.skipped?.sort(), ["b", "missing"]);
  assert.equal(insertedRows.length, 1);
  assert.equal(insertedRows[0].itemId, "a");
  assert.equal(insertedRows[0].watchlistId, 5);
}

// --- allowedItemType lock is enforced on add ---
watchlistRow = { ...ownedWatchlist, allowedItemType: "Movie" };
existingItemRows = [];
insertedRows = [];
{
  const result = await tools.addItemsToWatchlist.execute?.(
    { watchlistId: 5, itemIds: ["a", "b"] },
    { toolCallId: "t", messages: [] },
  );
  assert.equal(result?.added, 1);
  assert.deepEqual(result?.skipped, ["b"]);
}

// --- replaceWatchlistItems end-to-end through the DB helper ---
watchlistRow = { ...ownedWatchlist };
itemsRows = [
  { id: "a", type: "Movie" },
  { id: "b", type: "Series" },
];
insertedRows = [];
deletedWhere = false;
updatedSets = [];
{
  const result = await tools.replaceWatchlistItems.execute?.(
    { watchlistId: 5, itemIds: ["a", "bad", "b", "a"] },
    { toolCallId: "t", messages: [] },
  );
  assert.equal(result?.ok, true);
  assert.equal(result?.replaced, 2);
  assert.deepEqual(result?.skipped, ["bad"]);
  assert.equal(deletedWhere, true, "existing rows deleted in transaction");
  assert.deepEqual(
    insertedRows.map((r) => [r.itemId, r.position]),
    [
      ["a", 0],
      ["b", 1],
    ],
  );
  assert.equal(updatedSets[0]?.source, "ai");
  assert.ok(updatedSets[0]?.aiGeneratedAt instanceof Date);
}

// --- a scheduled task only changes lists it created itself ---
{
  const ctx = { toolCallId: "t", messages: [] };
  const taskTools = createWatchlistTools({
    serverId: 1,
    userId: "u1",
    aiTaskId: 7,
  });
  const reset = (row: WatchlistRow) => {
    watchlistRow = row;
    insertedRows = [];
    updatedSets = [];
    deletedWhere = false;
  };
  const mutate = [
    () =>
      taskTools.replaceWatchlistItems.execute?.(
        { name: "My List", itemIds: ["a"] },
        ctx,
      ),
    () =>
      taskTools.addItemsToWatchlist.execute?.(
        { watchlistId: 5, itemIds: ["a"] },
        ctx,
      ),
    () =>
      taskTools.removeItemsFromWatchlist.execute?.(
        { watchlistId: 5, itemIds: ["a"] },
        ctx,
      ),
    () =>
      taskTools.updateWatchlist.execute?.(
        { watchlistId: 5, description: "x" },
        ctx,
      ),
    () => taskTools.deleteWatchlist.execute?.({ watchlistId: 5 }, ctx),
  ];
  for (const row of [
    { ...ownedWatchlist },
    { ...ownedWatchlist, source: "ai", aiTaskId: 8 },
  ]) {
    for (const run of mutate) {
      reset(row);
      const result = await run();
      assert.match(String(result?.message), /not created by this automation/i);
      assert.equal(deletedWhere, false);
      assert.deepEqual(insertedRows, []);
      assert.deepEqual(updatedSets, []);
    }
  }

  reset({ ...ownedWatchlist, source: "ai", aiTaskId: 7 });
  const own = await taskTools.replaceWatchlistItems.execute?.(
    { watchlistId: 5, itemIds: ["a"] },
    ctx,
  );
  assert.equal(own?.ok, true);

  // The task runs for every user: another user's public list is not ours.
  for (const [owner, managed] of [
    ["u1", true],
    ["other", false],
  ] as const) {
    reset({
      ...ownedWatchlist,
      userId: owner,
      isPublic: true,
      source: "ai",
      aiTaskId: 7,
    });
    assert.equal(
      summarizeWatchlist(watchlistRow as never, "u1", 7).managedByThisTask,
      managed,
    );
  }

  // Editing the list from chat must not take it away from its task.
  reset({ ...ownedWatchlist, source: "ai", aiTaskId: 7 });
  await tools.replaceWatchlistItems.execute?.(
    { watchlistId: 5, itemIds: ["a"] },
    ctx,
  );
  assert.equal("aiTaskId" in (updatedSets[0] ?? {}), false);
}

// --- replaceWatchlistItems on a non-owned list fails ---
watchlistRow = { ...ownedWatchlist, userId: "other", isPublic: true };
{
  const result = await tools.replaceWatchlistItems.execute?.(
    { watchlistId: 5, itemIds: ["a"] },
    { toolCallId: "t", messages: [] },
  );
  assert.equal(result?.ok, false);
}
