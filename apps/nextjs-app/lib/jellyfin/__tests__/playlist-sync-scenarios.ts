import { mock } from "bun:test";
import assert from "node:assert/strict";

mock.module("server-only", () => ({}));

// Load the real module first so table objects stay genuine; only `db` is faked.
const realDbModule = await import("@streamystats/database");

type WatchlistRow = {
  id: number;
  serverId: number;
  userId: string;
  name: string;
  isPublic: boolean;
  jellyfinPlaylistId: string | null;
} | null;

let watchlistRow: WatchlistRow = null;
let watchlistItemRows: { itemId: string }[] = [];
let watchlistIdRows: { id: number }[] = [];
let watchlistDeleted = false;
const updatedSets: Record<string, unknown>[] = [];

// .where() must be awaitable AND expose .orderBy() — drizzle chains both ways.
const awaitableWithOrderBy = <T>(rows: T[]) =>
  Object.assign(Promise.resolve(rows), { orderBy: async () => rows });

const fakeDb = {
  query: {
    watchlists: {
      findFirst: async () => watchlistRow,
    },
  },
  select: () => ({
    from: (table: unknown) => ({
      where: () =>
        table === realDbModule.watchlistItems
          ? awaitableWithOrderBy(watchlistItemRows)
          : awaitableWithOrderBy(watchlistIdRows),
    }),
  }),
  update: () => ({
    set: (set: Record<string, unknown>) => {
      updatedSets.push(set);
      return {
        where: () => ({
          returning: async () => (watchlistDeleted ? [] : [{ id: 7 }]),
        }),
      };
    },
  }),
};

mock.module("@streamystats/database", () => ({
  ...realDbModule,
  db: fakeDb,
}));

const fakeServer = {
  id: 1,
  url: "http://jellyfin.external:8096",
  internalUrl: "http://jellyfin.internal:8096",
  apiKey: "test-api-key",
};

mock.module("@/lib/db/server", () => ({
  getServerWithSecrets: async () => fakeServer,
}));

const {
  deleteJellyfinPlaylist,
  syncUserWatchlistsToJellyfin,
  syncWatchlistToJellyfin,
} = await import("../playlist-sync");

const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;
console.error = () => {};

type FetchHandler = (
  url: string,
  init?: RequestInit,
) => { status?: number; body?: unknown };

type Call = { url: string; method: string; body: unknown };

const mockFetch = (handler: FetchHandler) => {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({
      url: u,
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const { status = 200, body = {} } = handler(u, init);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return calls;
};

const baseWatchlist = {
  id: 7,
  serverId: 1,
  userId: "u1",
  name: "Weekend Picks",
  isPublic: false,
  jellyfinPlaylistId: null as string | null,
};

// --- create a new playlist when none exists ---
watchlistRow = { ...baseWatchlist };
watchlistItemRows = [{ itemId: "a" }, { itemId: "b" }];
updatedSets.length = 0;

let calls = mockFetch((url, init) => {
  if (init?.method === "POST" && url.endsWith("/Playlists")) {
    return { body: { Id: "pl-1" } };
  }
  return { status: 500 };
});

await syncWatchlistToJellyfin(1, 7);

const createCall = calls.find(
  (c) => c.method === "POST" && c.url.endsWith("/Playlists"),
);
assert.ok(createCall, "expected POST /Playlists");
assert.ok(
  createCall.url.startsWith("http://jellyfin.internal:8096"),
  `expected internal URL, got ${createCall.url}`,
);
assert.deepEqual(createCall.body, {
  Name: "Weekend Picks",
  Ids: ["a", "b"],
  UserId: "u1",
  MediaType: "Video",
  IsPublic: false,
});
assert.deepEqual(updatedSets, [{ jellyfinPlaylistId: "pl-1" }]);

// --- existing playlist: diff replaces items in order ---
watchlistRow = { ...baseWatchlist, jellyfinPlaylistId: "pl-1" };
watchlistItemRows = [{ itemId: "b" }, { itemId: "c" }];
updatedSets.length = 0;

calls = mockFetch((url) => {
  if (url.includes("/Playlists/pl-1/Items")) {
    return {
      body: {
        Items: [
          { Id: "a", PlaylistItemId: "e1" },
          { Id: "b", PlaylistItemId: "e2" },
        ],
      },
    };
  }
  return { body: {} };
});

await syncWatchlistToJellyfin(1, 7);

const deleteCall = calls.find(
  (c) => c.method === "DELETE" && c.url.includes("/Playlists/pl-1/Items"),
);
assert.ok(deleteCall, "expected DELETE of existing entries");
assert.equal(
  deleteCall.url,
  "http://jellyfin.internal:8096/Playlists/pl-1/Items?EntryIds=e1,e2",
);
const addCall = calls.find(
  (c) => c.method === "POST" && c.url.includes("/Playlists/pl-1/Items"),
);
assert.ok(addCall, "expected POST of desired items");
assert.equal(
  addCall.url,
  "http://jellyfin.internal:8096/Playlists/pl-1/Items?Ids=b,c&UserId=u1",
);
const metaCall = calls.find(
  (c) => c.method === "POST" && c.url.endsWith("/Playlists/pl-1"),
);
assert.ok(metaCall, "expected metadata POST");
assert.deepEqual(metaCall.body, { Name: "Weekend Picks", IsPublic: false });

// --- identical items: no delete/re-add, metadata still synced ---
calls = mockFetch((url) => {
  if (url.includes("/Playlists/pl-1/Items")) {
    return {
      body: {
        Items: [
          { Id: "b", PlaylistItemId: "e2" },
          { Id: "c", PlaylistItemId: "e3" },
        ],
      },
    };
  }
  return { body: {} };
});

await syncWatchlistToJellyfin(1, 7);

assert.equal(
  calls.filter((c) => c.method === "DELETE").length,
  0,
  "identical items must not trigger entry removal",
);
assert.equal(
  calls.filter((c) => c.method === "POST" && c.url.includes("/Items?")).length,
  0,
  "identical items must not trigger item re-add",
);
assert.ok(
  calls.some((c) => c.method === "POST" && c.url.endsWith("/Playlists/pl-1")),
  "metadata sync still runs",
);

// --- playlist gone on Jellyfin side: recreate and store new id ---
updatedSets.length = 0;
calls = mockFetch((url, init) => {
  if (init?.method === "POST" && url.endsWith("/Playlists")) {
    return { body: { Id: "pl-2" } };
  }
  if (url.includes("/Playlists/pl-1/Items")) {
    return { status: 404 };
  }
  return { status: 500 };
});

await syncWatchlistToJellyfin(1, 7);

assert.ok(
  calls.some((c) => c.method === "POST" && c.url.endsWith("/Playlists")),
  "expected playlist recreation after 404",
);
assert.deepEqual(updatedSets, [{ jellyfinPlaylistId: "pl-2" }]);

// --- Jellyfin refuses an API key: changes are made by recreating ---
const refusing =
  (current: { name: string; isPublic: boolean; itemIds: string[] }) =>
  (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method === "POST" && url.endsWith("/Playlists")) {
      return { body: { Id: "pl-new" } };
    }
    if (method === "DELETE" && url.includes("/Playlists/pl-1/Items")) {
      return { status: 404 };
    }
    if (method === "DELETE") return { status: 204 };
    if (url.includes("/Playlists/pl-1/Items")) {
      return {
        body: {
          Items: current.itemIds.map((Id) => ({ Id, PlaylistItemId: Id })),
        },
      };
    }
    if (method === "POST") return { status: 404 };
    if (url.includes("/Items/pl-1")) return { body: { Name: current.name } };
    // /Playlists/{id}: an API key only sees public playlists
    return current.isPublic ? { body: { OpenAccess: true } } : { status: 404 };
  };
const sequence = (list: Call[]) =>
  list
    .filter((c) => c.method !== "GET")
    .map((c) => `${c.method} ${new URL(c.url).pathname}`);
const inSync = {
  name: "Weekend Picks",
  isPublic: false,
  itemIds: ["b", "c"],
};
watchlistRow = { ...baseWatchlist, jellyfinPlaylistId: "pl-1" };

calls = mockFetch(refusing(inSync));
await syncWatchlistToJellyfin(1, 7);
assert.deepEqual(
  sequence(calls),
  ["POST /Playlists/pl-1"],
  "nothing differs, so the playlist keeps its ID",
);

for (const stale of [
  { ...inSync, isPublic: true },
  { ...inSync, name: "Old name" },
]) {
  calls = mockFetch(refusing(stale));
  await syncWatchlistToJellyfin(1, 7);
  assert.deepEqual(sequence(calls), [
    "POST /Playlists/pl-1",
    "DELETE /Items/pl-1",
    "POST /Playlists",
  ]);
  assert.partialDeepStrictEqual(calls.at(-1)?.body, { IsPublic: false });
}

calls = mockFetch(refusing({ ...inSync, itemIds: ["a", "b"] }));
await syncWatchlistToJellyfin(1, 7);
assert.deepEqual(sequence(calls), [
  "DELETE /Playlists/pl-1/Items",
  "DELETE /Items/pl-1",
  "POST /Playlists",
]);

// --- a watchlist deleted during the sync leaves no playlist behind ---
watchlistRow = { ...baseWatchlist };
watchlistDeleted = true;
calls = mockFetch((_url, init) =>
  init?.method === "POST" ? { body: { Id: "pl-late" } } : { status: 204 },
);
await syncWatchlistToJellyfin(1, 7);
assert.deepEqual(sequence(calls), ["POST /Playlists", "DELETE /Items/pl-late"]);
watchlistDeleted = false;

// --- overlapping syncs: the newest contents are written last ---
{
  const written: string[][] = [];
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
    const ids = (JSON.parse(String(init?.body)) as { Ids: string[] }).Ids;
    if (first) {
      first = false;
      await gate;
    }
    written.push(ids);
    return new Response(JSON.stringify({ Id: "pl-x" }), { status: 200 });
  }) as typeof fetch;
  watchlistItemRows = [{ itemId: "old" }];
  const slow = syncWatchlistToJellyfin(1, 7);
  await Bun.sleep(5);
  watchlistItemRows = [{ itemId: "new" }];
  const fast = syncWatchlistToJellyfin(1, 7);
  await Bun.sleep(5);
  release();
  await Promise.all([slow, fast]);
  assert.deepEqual(written, [["old"], ["new"]]);
  watchlistItemRows = [{ itemId: "b" }, { itemId: "c" }];
}

// --- deleteJellyfinPlaylist ---
calls = mockFetch(() => ({ status: 204 }));
await deleteJellyfinPlaylist(1, "pl-1");
assert.equal(calls.length, 1);
assert.equal(calls[0].method, "DELETE");
assert.equal(calls[0].url, "http://jellyfin.internal:8096/Items/pl-1");

// 404 on delete is ignored
calls = mockFetch(() => ({ status: 404 }));
await deleteJellyfinPlaylist(1, "pl-gone");
assert.equal(calls.length, 1);

// --- graceful failure: Jellyfin down must not throw ---
globalThis.fetch = (async () => {
  throw new Error("connection refused");
}) as typeof fetch;
await syncWatchlistToJellyfin(1, 7); // must resolve, not reject
await deleteJellyfinPlaylist(1, "pl-1");

// --- syncUserWatchlistsToJellyfin counts ---
watchlistIdRows = [{ id: 7 }, { id: 8 }];
watchlistItemRows = [{ itemId: "a" }];

let next = 0;
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  const u = String(url);
  if (init?.method === "POST" && u.endsWith("/Playlists")) {
    next += 1;
    return new Response(JSON.stringify({ Id: `pl-${next}` }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  return new Response("{}", { status: 200 });
}) as typeof fetch;

watchlistRow = { ...baseWatchlist };
const result = await syncUserWatchlistsToJellyfin(1, "u1");
assert.deepEqual(result, { synced: 2, failed: 0 });

globalThis.fetch = originalFetch;
console.error = originalConsoleError;
console.log("playlist-sync scenarios passed");
