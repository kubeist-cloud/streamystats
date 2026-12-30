import { mock } from "bun:test";
import assert from "node:assert/strict";

mock.module("server-only", () => ({}));

const {
  createSeerrClient,
  mapAvailabilityStatus,
  mapRequestStatus,
  mapSearchResult,
  matchSeerrUser,
  normalizeSeerrBaseUrl,
} = await import("../client");

const originalFetch = globalThis.fetch;

type FetchHandler = (
  url: string,
  init?: RequestInit,
) => { status?: number; body?: unknown };

const mockFetch = (handler: FetchHandler) => {
  const calls: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, init });
    const { status = 200, body = {} } = handler(u, init);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return calls;
};

const client = (baseUrl = "http://seerr.internal:5055/") =>
  createSeerrClient({
    baseUrl,
    publicUrl: "https://seerr.example.com",
    apiKey: "test-key",
  });

// normalizeSeerrBaseUrl
assert.equal(normalizeSeerrBaseUrl("http://x:5055///"), "http://x:5055");
assert.equal(normalizeSeerrBaseUrl("http://x:5055"), "http://x:5055");

// mapAvailabilityStatus
assert.equal(mapAvailabilityStatus(5), "available");
assert.equal(mapAvailabilityStatus(4), "partial");
assert.equal(mapAvailabilityStatus(3), "processing");
assert.equal(mapAvailabilityStatus(2), "pending");
assert.equal(mapAvailabilityStatus(1), "not_available");
assert.equal(mapAvailabilityStatus(null), "not_available");
assert.equal(mapAvailabilityStatus(undefined), "not_available");

// mapRequestStatus
assert.equal(mapRequestStatus(1), "pending");
assert.equal(mapRequestStatus(2), "approved");
assert.equal(mapRequestStatus(4), "approved");
assert.equal(mapRequestStatus(3), "declined");
assert.equal(mapRequestStatus(99), "unknown");
assert.equal(mapRequestStatus(null), "unknown");

// mapSearchResult - movie
assert.deepEqual(
  mapSearchResult({
    id: 123,
    mediaType: "movie",
    title: "The Matrix",
    releaseDate: "1999-03-31",
    overview: "A hacker learns the truth.",
    posterPath: "/abc.jpg",
    voteAverage: 8.2,
    mediaInfo: { status: 5 },
  }),
  {
    tmdbId: 123,
    mediaType: "movie",
    title: "The Matrix",
    year: 1999,
    overview: "A hacker learns the truth.",
    posterUrl: "https://image.tmdb.org/t/p/w300/abc.jpg",
    rating: 8.2,
    availabilityStatus: "available",
  },
);

// mapSearchResult - tv uses name/firstAirDate
{
  const mapped = mapSearchResult({
    id: 456,
    mediaType: "tv",
    name: "Severance",
    firstAirDate: "2022-02-18",
    mediaInfo: { status: 2 },
  });
  assert.equal(mapped?.mediaType, "tv");
  assert.equal(mapped?.title, "Severance");
  assert.equal(mapped?.year, 2022);
  assert.equal(mapped?.availabilityStatus, "pending");
}

// mapSearchResult drops non-media / incomplete results
assert.equal(mapSearchResult({ id: 1, mediaType: "person", name: "X" }), null);
assert.equal(mapSearchResult({ mediaType: "movie", title: "X" }), null);
assert.equal(mapSearchResult({ id: 1, mediaType: "movie" }), null);

// matchSeerrUser
const seerrUsers = [
  {
    id: 7,
    jellyfinId: "jf-abc",
    jellyfinUsername: "Alice",
    displayName: "Alice A",
  },
  { id: 8, jellyfinUsername: "bob", displayName: "Bob", movieQuotaLimit: 5 },
];

assert.equal(matchSeerrUser(seerrUsers, { jellyfinUserId: "jf-abc" })?.id, 7);
assert.equal(
  matchSeerrUser([{ id: 9, jellyfinUserId: "0AB1-c2" }], {
    jellyfinUserId: "0ab1c2",
  })?.id,
  9,
  "dashes and case do not matter in Jellyfin IDs",
);
assert.equal(
  matchSeerrUser([{ id: 8, jellyfinUserId: "other", username: "bob" }], {
    jellyfinUserId: "bob",
  }),
  null,
  "names never select an account",
);
assert.equal(matchSeerrUser([{ id: 8 }], { jellyfinUserId: null }), null);

// searchMedia sends X-Api-Key, normalizes, drops non-media rows
{
  const calls = mockFetch((url) => {
    assert.equal(
      url,
      "http://seerr.internal:5055/api/v1/search?query=matrix&page=2",
    );
    return {
      body: {
        totalResults: 2,
        results: [
          {
            id: 603,
            mediaType: "movie",
            title: "The Matrix",
            releaseDate: "1999-03-31",
            mediaInfo: { status: 5 },
          },
          { id: 999, mediaType: "person", name: "Someone" },
        ],
      },
    };
  });

  const result = await client().searchMedia({ query: "matrix", page: 2 });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].tmdbId, 603);
    assert.equal(result.results[0].availabilityStatus, "available");
  }
  assert.equal(
    new Headers(calls[0].init?.headers).get("X-Api-Key"),
    "test-key",
  );
}

// requestMediaAsUser posts correct payload
{
  const calls = mockFetch(() => ({ body: { id: 42, status: 2, is4k: false } }));
  const result = await client().requestMediaAsUser({
    seerrUserId: 7,
    mediaType: "tv",
    mediaId: 1408,
    seasons: [1, 2],
    is4k: false,
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.data.request, {
      id: 42,
      status: "approved",
      mediaType: "tv",
      mediaId: 1408,
      is4k: false,
    });
  }
  assert.equal(
    calls[0].url,
    "http://seerr.internal:5055/api/v1/user/7/request",
  );
  assert.equal(calls[0].init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    mediaType: "tv",
    mediaId: 1408,
    seasons: [1, 2],
    is4k: false,
  });
}

// tv defaults seasons to "all"
{
  const calls = mockFetch(() => ({ body: { id: 1, status: 1 } }));
  await client().requestMediaAsUser({
    seerrUserId: 1,
    mediaType: "tv",
    mediaId: 1,
  });
  assert.equal(JSON.parse(String(calls[0].init?.body)).seasons, "all");
}

// details tell which seasons are missing
{
  mockFetch(() => ({
    body: {
      id: 9,
      name: "Show",
      seasons: [0, 1, 2, 3, 4, 5].map((seasonNumber) => ({ seasonNumber })),
      mediaInfo: {
        status: 4,
        seasons: [
          { seasonNumber: 1, status: 5 },
          { seasonNumber: 2, status: 3 },
        ],
        requests: [
          { id: 1, status: 1, seasons: [{ seasonNumber: 3 }] },
          { id: 2, status: 3, seasons: [{ seasonNumber: 4 }] },
          { id: 3, status: 4, seasons: [{ seasonNumber: 5 }] },
        ],
      },
    },
  }));
  const details = await client().getMediaDetails({
    mediaType: "tv",
    tmdbId: 9,
  });
  assert.ok(details.ok);
  assert.deepEqual(
    details.data.seasons?.map((s) => [s.availabilityStatus, s.requestable]),
    [
      ["not_available", false], // specials
      ["available", false],
      ["processing", false],
      ["pending", false],
      ["not_available", true], // declined before
      ["not_available", false], // the earlier request failed
    ],
  );
}

// movies omit seasons
{
  const calls = mockFetch(() => ({ body: { id: 1, status: 1 } }));
  await client().requestMediaAsUser({
    seerrUserId: 1,
    mediaType: "movie",
    mediaId: 1,
  });
  assert.equal("seasons" in JSON.parse(String(calls[0].init?.body)), false);
}

// 403 and 409 handled cleanly
mockFetch(() => ({ status: 403, body: { message: "denied" } }));
assert.deepEqual(
  await client().requestMediaAsUser({
    seerrUserId: 7,
    mediaType: "movie",
    mediaId: 1,
  }),
  {
    ok: false,
    status: 403,
    error: "You do not have permission to request this media in Seerr",
  },
);

mockFetch(() => ({ status: 409, body: {} }));
assert.deepEqual(
  await client().requestMediaAsUser({
    seerrUserId: 7,
    mediaType: "movie",
    mediaId: 1,
  }),
  { ok: false, status: 409, error: "Already requested" },
);

// resolveSeerrUser paginates until a short page
{
  const calls = mockFetch((url) => {
    if (url.includes("skip=0")) {
      return {
        body: {
          results: Array.from({ length: 100 }, (_, i) => ({
            id: i,
            jellyfinUsername: `u${i}`,
          })),
        },
      };
    }
    return {
      body: {
        results: [{ id: 100, jellyfinId: "jf-target", displayName: "Target" }],
      },
    };
  });

  const user = await client().resolveSeerrUser({
    jellyfinUserId: "jf-target",
  });
  assert.equal(user?.id, 100);
  assert.equal(user?.displayName, "Target");
  assert.equal(calls.length, 2);
}

// resolveSeerrUser does not fall back to a name
{
  // Distinct baseUrl to avoid the 5-minute user list cache from the test above.
  mockFetch(() => ({
    body: {
      results: [{ id: 5, jellyfinUsername: "KaRsTeN", displayName: "K" }],
    },
  }));
  const user = await client("http://seerr2.internal:5055").resolveSeerrUser({
    jellyfinUserId: "karsten",
  });
  assert.equal(user, null);
}

// testConnection
{
  mockFetch(() => ({ body: { version: "3.5.2" } }));
  assert.deepEqual(await client().testConnection(), {
    ok: true,
    version: "3.5.2",
  });

  mockFetch(() => ({ status: 500, body: {} }));
  const bad = await client().testConnection();
  assert.equal(bad.ok, false);
  assert.match(bad.error ?? "", /500/);
}

// getUserRequests normalizes results
{
  mockFetch((url) => {
    assert.equal(
      url,
      "http://seerr.internal:5055/api/v1/user/7/requests?take=10&filter=pending",
    );
    return {
      body: {
        pageInfo: { results: 2 },
        results: [
          {
            id: 11,
            status: 1,
            is4k: true,
            media: { mediaType: "movie", tmdbId: 550 },
          },
          { id: 12, status: 2, media: { mediaType: "tv", tmdbId: 1408 } },
          { id: 13, status: 2, media: { mediaType: "person" } },
        ],
      },
    };
  });

  const result = await client().getUserRequests({
    seerrUserId: 7,
    take: 10,
    filter: "pending",
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.results, [
      {
        id: 11,
        status: "pending",
        mediaType: "movie",
        mediaId: 550,
        is4k: true,
      },
      {
        id: 12,
        status: "approved",
        mediaType: "tv",
        mediaId: 1408,
        is4k: false,
      },
    ]);
    assert.equal(result.totalResults, 2);
  }
}

// network failures return errors, never throw
{
  globalThis.fetch = (async () => {
    throw new Error("connection refused");
  }) as typeof fetch;

  const result = await client().testConnection();
  assert.equal(result.ok, false);
  assert.equal(result.error, "connection refused");
}

globalThis.fetch = originalFetch;
