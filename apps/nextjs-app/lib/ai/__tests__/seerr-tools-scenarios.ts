import { mock } from "bun:test";
import assert from "node:assert/strict";

mock.module("server-only", () => ({}));

// Load the real module first so table objects stay genuine; only `db` is faked.
const realDbModule = await import("@streamystats/database");

let itemsRows: { id: string; name: string; tmdb: string | null }[] = [];

const fakeDb = {
  select: () => ({
    from: () => ({
      where: async () => itemsRows,
    }),
  }),
};

mock.module("@streamystats/database", () => ({
  ...realDbModule,
  db: fakeDb,
}));

const mkResult = (over: Record<string, unknown>) => ({
  tmdbId: 0,
  mediaType: "movie" as const,
  title: "Untitled",
  year: 2024,
  overview: null,
  posterUrl: null,
  rating: null,
  availabilityStatus: "not_available" as const,
  ...over,
});

let searchResults: ReturnType<typeof mkResult>[] = [];

mock.module("@/lib/seerr/client", () => ({
  createSeerrClient: () => ({
    searchMedia: async () => ({
      ok: true,
      results: searchResults,
      totalResults: searchResults.length,
    }),
    getMediaDetails: async () => ({ ok: false, error: "not needed" }),
    resolveSeerrUser: async () => null,
    getUserRequests: async () => ({ ok: true, results: [] }),
    requestMediaAsUser: async () => ({ ok: false, error: "not needed" }),
  }),
}));

const { createSeerrTools } = await import("../seerr-tools");

const tools = createSeerrTools({
  serverId: 1,
  userId: "u1",
  userName: "user",
  seerrConfig: {
    baseUrl: "http://seerr",
    publicUrl: "http://seerr",
    apiKey: "k",
  },
  allowRequests: false,
});

const ctx = { toolCallId: "t", messages: [] } as never;

// --- in-library + already-requested titles are filtered out of results ---
itemsRows = [
  { id: "jf-tmdb-1", name: "In Lib TMDB", tmdb: "1" },
  { id: "jf-name-2", name: "In Lib Name", tmdb: null },
];
searchResults = [
  mkResult({ tmdbId: 1, title: "In Lib TMDB" }),
  mkResult({ tmdbId: 2, title: "In Lib Name" }),
  mkResult({
    tmdbId: 3,
    title: "Seerr Avail",
    availabilityStatus: "available",
  }),
  mkResult({ tmdbId: 4, title: "Pending One", availabilityStatus: "pending" }),
  mkResult({ tmdbId: 5, title: "Fresh Pick" }),
];

{
  const out = await tools.searchSeerrMedia.execute?.(
    { query: "x", page: 1, onlyRequestable: true },
    ctx,
  );
  assert.deepEqual(
    out?.results?.map((r: { title: string }) => r.title),
    ["Fresh Pick"],
  );
  assert.deepEqual(
    out?.alreadyInLibrary?.map((r: { title: string }) => r.title),
    ["In Lib TMDB", "In Lib Name", "Seerr Avail"],
  );
  assert.deepEqual(out?.alreadyInLibrary?.[0], {
    title: "In Lib TMDB",
    jellyfinItemId: "jf-tmdb-1",
  });
  assert.equal(out?.alreadyInLibrary?.[1].jellyfinItemId, "jf-name-2");
  assert.equal(out?.alreadyInLibrary?.[2].jellyfinItemId, null);
  assert.match(String(out?.message), /already in the library/i);
}

// --- onlyRequestable=false returns everything ---
{
  const out = await tools.searchSeerrMedia.execute?.(
    { query: "x", page: 1, onlyRequestable: false },
    ctx,
  );
  assert.equal(out?.results?.length, 5);
  assert.equal(out?.alreadyInLibrary?.length, 3);
}

console.log("seerr-tools scenarios passed");
