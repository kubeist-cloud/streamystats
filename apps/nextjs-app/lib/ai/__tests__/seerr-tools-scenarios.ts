import { mock } from "bun:test";
import assert from "node:assert/strict";

mock.module("server-only", () => ({}));

// Load the real module first so table objects stay genuine; only `db` is faked.
const realDbModule = await import("@streamystats/database");

let itemsRows: {
  id: string;
  name: string;
  type: string | null;
  year: number | null;
  tmdb: string | null;
}[] = [];
const mkItem = (over: Partial<(typeof itemsRows)[number]>) => ({
  id: "item",
  name: "Untitled",
  type: "Movie",
  year: 2024,
  tmdb: null,
  ...over,
});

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

const submitted: number[] = [];
let searchResults: ReturnType<typeof mkResult>[] = [];

mock.module("@/lib/seerr/client", () => ({
  createSeerrClient: () => ({
    searchMedia: async () => ({
      ok: true,
      results: searchResults,
      totalResults: searchResults.length,
    }),
    getMediaDetails: async () => ({
      ok: true,
      data: { title: "T", availabilityStatus: "not_available" },
    }),
    resolveSeerrUser: async () => ({ id: 1 }),
    getUserRequests: async () => ({ ok: true, results: [] }),
    requestMediaAsUser: async ({ mediaId }: { mediaId: number }) => {
      submitted.push(mediaId);
      return mediaId === 13
        ? { ok: false, error: "refused" }
        : { ok: true, data: { request: { status: "pending" } } };
    },
  }),
}));

const { createSeerrTools } = await import("../seerr-tools");

const tools = createSeerrTools({
  serverId: 1,
  userId: "u1",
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
  mkItem({ id: "jf-tmdb-1", name: "In Lib TMDB", tmdb: "1" }),
  mkItem({ id: "jf-name-2", name: "In Lib Name" }),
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

// --- same title is not the same work ---
{
  const requestable = async (
    item: Parameters<typeof mkItem>[0],
    hit: Parameters<typeof mkResult>[0],
  ) => {
    itemsRows = [mkItem(item)];
    searchResults = [mkResult(hit)];
    const out = await tools.searchSeerrMedia.execute?.(
      { query: "x", page: 1, onlyRequestable: true },
      ctx,
    );
    return out?.results?.length === 1;
  };
  const dune2021 = { tmdbId: 438631, title: "Dune", year: 2021 };
  assert.equal(
    await requestable({ name: "Dune", year: 1984, tmdb: "841" }, dune2021),
    true,
    "a remake with another TMDB ID stays requestable",
  );
  assert.equal(
    await requestable({ name: "Dune", year: 1984 }, dune2021),
    true,
    "without an ID the year tells remakes apart",
  );
  assert.equal(
    await requestable({ name: "Dune", year: 2021 }, dune2021),
    false,
    "without an ID title and year identify the item",
  );
  assert.equal(
    await requestable(
      { name: "Other", type: "Series", tmdb: "438631" },
      dune2021,
    ),
    true,
    "movie and tv TMDB IDs are separate namespaces",
  );
}

// --- a show with missing seasons stays requestable ---
{
  itemsRows = [mkItem({ id: "jf-show", type: "Series", tmdb: "77" })];
  searchResults = [
    mkResult({ tmdbId: 77, mediaType: "tv", availabilityStatus: "partial" }),
  ];
  const out = await tools.searchSeerrMedia.execute?.(
    { query: "x", page: 1, onlyRequestable: true },
    ctx,
  );
  assert.equal(out?.results?.length, 1);
  assert.equal(out?.results?.[0].partiallyInLibrary, true);
  assert.equal(out?.results?.[0].jellyfinItemId, "jf-show");
  assert.equal(out?.alreadyInLibrary?.length, 0);
}

// --- parallel requests share one allowance; a refused one is given back ---
{
  const limited = createSeerrTools({
    serverId: 1,
    userId: "u1",
    seerrConfig: { baseUrl: "http://s", publicUrl: null, apiKey: "k" },
    allowRequests: true,
    maxRequests: 2,
  });
  const request = (tmdbId: number) =>
    limited.requestSeerrMedia.execute?.({ mediaType: "movie", tmdbId }, ctx);
  assert.equal((await request(13))?.requested, false);
  submitted.length = 0;
  const outs = await Promise.all([1, 2, 3, 4].map(request));
  assert.equal(outs.filter((o) => o?.requested).length, 2);
  assert.equal(submitted.length, 2);
}

console.log("seerr-tools scenarios passed");
