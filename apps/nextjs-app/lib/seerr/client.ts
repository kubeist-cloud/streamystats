import "server-only";

export interface SeerrClientConfig {
  /** Reachable-from-the-app base URL (internal URL preferred). */
  baseUrl: string;
  /** Public URL used to build user-facing links. */
  publicUrl?: string | null;
  apiKey: string;
}

export type SeerrMediaType = "movie" | "tv";

export type SeerrAvailabilityStatus =
  | "available"
  | "partial"
  | "processing"
  | "pending"
  | "not_available";

export interface SeerrSearchResult {
  tmdbId: number;
  mediaType: SeerrMediaType;
  title: string;
  year: number | null;
  overview: string | null;
  posterUrl: string | null;
  rating: number | null;
  availabilityStatus: SeerrAvailabilityStatus;
}

export interface SeerrMediaDetails extends SeerrSearchResult {
  seasons?: {
    seasonNumber: number;
    name: string | null;
    episodeCount: number;
    availabilityStatus: SeerrAvailabilityStatus;
    /** False when Seerr would drop it from a (non-4K) request. */
    requestable: boolean;
  }[];
  requests: { id: number; status: number }[];
}

export interface SeerrUser {
  id: number;
  displayName: string | null;
  permissions: number | null;
  movieQuotaLimit: number | null;
  tvQuotaLimit: number | null;
}

export type SeerrRequestStatus =
  | "pending"
  | "approved"
  | "declined"
  | "unknown";

export interface SeerrMediaRequest {
  id: number;
  status: SeerrRequestStatus;
  mediaType: SeerrMediaType;
  mediaId: number;
  is4k: boolean;
}

export type SeerrApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: string };

/** Raw Seerr search result item (Seerr/Overseerr REST shape). */
interface RawSearchResult {
  id?: number;
  mediaType?: string;
  title?: string;
  name?: string;
  releaseDate?: string;
  firstAirDate?: string;
  overview?: string;
  posterPath?: string;
  voteAverage?: number;
  mediaInfo?: { status?: number } | null;
}

/** Raw Seerr user object. */
export interface RawSeerrUser {
  id: number;
  jellyfinId?: string | null;
  jellyfinUserId?: string | null;
  jellyfinUsername?: string | null;
  username?: string | null;
  displayName?: string | null;
  email?: string | null;
  permissions?: number | null;
  movieQuotaLimit?: number | null;
  tvQuotaLimit?: number | null;
}

export const normalizeSeerrBaseUrl = (url: string): string =>
  url.replace(/\/+$/, "");

/**
 * Seerr media availability codes: 5 = available, 4 = partially available,
 * 3 = processing, 2 = pending request, anything else = not available.
 */
export const mapAvailabilityStatus = (
  status: number | null | undefined,
): SeerrAvailabilityStatus => {
  switch (status) {
    case 5:
      return "available";
    case 4:
      return "partial";
    case 3:
      return "processing";
    case 2:
      return "pending";
    default:
      return "not_available";
  }
};

/**
 * Media request status codes: 1 = pending, 2 = approved, 3 = declined,
 * 4 = available (fulfilled). Others map to "unknown".
 */
export const mapRequestStatus = (
  status: number | null | undefined,
): SeerrRequestStatus => {
  switch (status) {
    case 1:
      return "pending";
    case 2:
    case 4:
      return "approved";
    case 3:
      return "declined";
    default:
      return "unknown";
  }
};

const extractYear = (dateStr: string | undefined): number | null => {
  if (!dateStr || dateStr.length < 4) return null;
  const year = Number.parseInt(dateStr.slice(0, 4), 10);
  return Number.isNaN(year) ? null : year;
};

export const mapSearchResult = (
  raw: RawSearchResult,
): SeerrSearchResult | null => {
  if (
    !raw.id ||
    (raw.mediaType !== "movie" && raw.mediaType !== "tv") ||
    (!raw.title && !raw.name)
  ) {
    return null;
  }

  return {
    tmdbId: raw.id,
    mediaType: raw.mediaType,
    title: raw.title ?? raw.name ?? "",
    year: extractYear(raw.releaseDate ?? raw.firstAirDate),
    overview: raw.overview ?? null,
    posterUrl: raw.posterPath
      ? `https://image.tmdb.org/t/p/w300${raw.posterPath}`
      : null,
    rating: typeof raw.voteAverage === "number" ? raw.voteAverage : null,
    availabilityStatus: mapAvailabilityStatus(raw.mediaInfo?.status),
  };
};

const toSeerrUser = (user: RawSeerrUser): SeerrUser => ({
  id: user.id,
  displayName:
    user.displayName ?? user.username ?? user.jellyfinUsername ?? null,
  permissions: user.permissions ?? null,
  movieQuotaLimit: user.movieQuotaLimit ?? null,
  tvQuotaLimit: user.tvQuotaLimit ?? null,
});

const normalizeJellyfinId = (id: string | null | undefined) =>
  (id ?? "").replaceAll("-", "").toLowerCase();

/**
 * The Seerr user linked to a Jellyfin user, by Jellyfin ID only: names can be
 * changed and reused, and would let someone act as another person.
 */
export const matchSeerrUser = (
  users: RawSeerrUser[],
  { jellyfinUserId }: { jellyfinUserId?: string | null },
): SeerrUser | null => {
  const wanted = normalizeJellyfinId(jellyfinUserId);
  if (!wanted) return null;
  const linked = users.find(
    (u) =>
      normalizeJellyfinId(u.jellyfinId) === wanted ||
      normalizeJellyfinId(u.jellyfinUserId) === wanted,
  );
  return linked ? toSeerrUser(linked) : null;
};

const USER_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_USER_PAGES = 50;

const userListCache = new Map<
  string,
  { expiresAt: number; users: RawSeerrUser[] }
>();

export interface SeerrClient {
  testConnection: () => Promise<{
    ok: boolean;
    version?: string;
    error?: string;
  }>;
  searchMedia: (opts: {
    query: string;
    page?: number;
  }) => Promise<
    | { ok: true; results: SeerrSearchResult[]; totalResults: number }
    | { ok: false; error: string }
  >;
  getMediaDetails: (opts: {
    mediaType: SeerrMediaType;
    tmdbId: number;
  }) => Promise<SeerrApiResult<SeerrMediaDetails>>;
  resolveSeerrUser: (opts: {
    jellyfinUserId?: string | null;
  }) => Promise<SeerrUser | null>;
  requestMediaAsUser: (opts: {
    seerrUserId: number;
    mediaType: SeerrMediaType;
    mediaId: number;
    seasons?: number[] | "all";
    is4k?: boolean;
  }) => Promise<SeerrApiResult<{ request: SeerrMediaRequest }>>;
  getUserRequests: (opts: {
    seerrUserId: number;
    take?: number;
    filter?: string;
  }) => Promise<
    | { ok: true; results: SeerrMediaRequest[]; totalResults: number }
    | { ok: false; status: number; error: string }
  >;
}

/**
 * Typed client for a Seerr (Jellyseerr/Overseerr-compatible) v1 API. The API
 * key is sent via `X-Api-Key` and never logged.
 */
export const createSeerrClient = (config: SeerrClientConfig): SeerrClient => {
  const baseUrl = normalizeSeerrBaseUrl(config.baseUrl);

  const request = async <T>(
    path: string,
    init?: RequestInit,
  ): Promise<SeerrApiResult<T>> => {
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          "X-Api-Key": config.apiKey,
          ...(init?.headers ?? {}),
        },
        signal: AbortSignal.timeout(15000),
      });
    } catch (error) {
      return {
        ok: false,
        status: 0,
        error: error instanceof Error ? error.message : "Seerr request failed",
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: `Seerr API request failed (status ${response.status})`,
      };
    }

    try {
      return { ok: true, data: (await response.json()) as T };
    } catch {
      return {
        ok: false,
        status: response.status,
        error: "Seerr returned an invalid JSON response",
      };
    }
  };

  const fetchAllUsers = async (): Promise<RawSeerrUser[]> => {
    const cached = userListCache.get(baseUrl);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.users;
    }

    const users: RawSeerrUser[] = [];
    for (let page = 0; page < MAX_USER_PAGES; page++) {
      const skip = page * 100;
      const result = await request<{
        results?: RawSeerrUser[];
      }>(`/api/v1/user?take=100&skip=${skip}`);

      if (!result.ok) {
        // Only a cached list may be stale; a failed refresh returns what we have.
        return users;
      }

      const batch = result.data.results ?? [];
      users.push(...batch);
      if (batch.length < 100) break;
    }

    userListCache.set(baseUrl, {
      expiresAt: Date.now() + USER_CACHE_TTL_MS,
      users,
    });
    return users;
  };

  return {
    testConnection: async () => {
      const result = await request<{ version?: string }>("/api/v1/status");
      if (!result.ok) {
        return { ok: false, error: result.error };
      }
      return { ok: true, version: result.data.version };
    },

    searchMedia: async ({ query, page = 1 }) => {
      const result = await request<{
        totalResults?: number;
        results?: RawSearchResult[];
      }>(`/api/v1/search?query=${encodeURIComponent(query)}&page=${page}`);
      if (!result.ok) {
        return { ok: false, error: result.error };
      }
      const results = (result.data.results ?? [])
        .map(mapSearchResult)
        .filter((r): r is SeerrSearchResult => r !== null);
      return {
        ok: true,
        results,
        totalResults: result.data.totalResults ?? results.length,
      };
    },

    getMediaDetails: async ({ mediaType, tmdbId }) => {
      const result = await request<
        RawSearchResult & {
          seasons?: {
            seasonNumber?: number;
            name?: string;
            episodeCount?: number;
          }[];
          mediaInfo?: {
            status?: number;
            seasons?: { seasonNumber?: number; status?: number }[];
            requests?: {
              id: number;
              status: number;
              is4k?: boolean;
              seasons?: { seasonNumber?: number }[];
            }[];
          } | null;
        }
      >(`/api/v1/${mediaType}/${tmdbId}`);

      if (!result.ok) return result;

      const mapped = mapSearchResult({
        ...result.data,
        id: result.data.id ?? tmdbId,
        mediaType,
      });
      if (!mapped) {
        return {
          ok: false,
          status: 200,
          error: "Seerr returned an unrecognised media payload",
        };
      }

      const { mediaInfo } = result.data;
      const requestStatuses = (seasonNumber: number): number[] =>
        (mediaInfo?.requests ?? [])
          .filter(
            (r) =>
              !r.is4k &&
              r.seasons?.some((s) => s.seasonNumber === seasonNumber),
          )
          .map((r) => r.status);
      const seasonStatus = (seasonNumber: number): SeerrAvailabilityStatus => {
        const status = mapAvailabilityStatus(
          mediaInfo?.seasons?.find((s) => s.seasonNumber === seasonNumber)
            ?.status,
        );
        // Seasons of a request that still waits for approval (1) or was just
        // approved (2) can be missing from mediaInfo.seasons.
        const requested = requestStatuses(seasonNumber).some(
          (s) => s === 1 || s === 2,
        );
        return status === "not_available" && requested ? "pending" : status;
      };
      // Seerr skips seasons with an earlier request, unless that was declined
      // (3) or completed (5), and skips specials unless an admin enabled them.
      const isRequestable = (seasonNumber: number): boolean =>
        seasonNumber > 0 &&
        seasonStatus(seasonNumber) === "not_available" &&
        requestStatuses(seasonNumber).every((s) => s === 3 || s === 5);

      return {
        ok: true,
        data: {
          ...mapped,
          seasons: (result.data.seasons ?? [])
            .filter(
              (
                s,
              ): s is {
                seasonNumber: number;
                name?: string;
                episodeCount?: number;
              } => typeof s.seasonNumber === "number",
            )
            .map((s) => ({
              seasonNumber: s.seasonNumber,
              name: s.name ?? null,
              episodeCount: s.episodeCount ?? 0,
              availabilityStatus: seasonStatus(s.seasonNumber),
              requestable: isRequestable(s.seasonNumber),
            })),
          requests: (mediaInfo?.requests ?? []).map(({ id, status }) => ({
            id,
            status,
          })),
        },
      };
    },

    resolveSeerrUser: async ({ jellyfinUserId }) => {
      const users = await fetchAllUsers();
      return matchSeerrUser(users, { jellyfinUserId });
    },

    requestMediaAsUser: async ({
      seerrUserId,
      mediaType,
      mediaId,
      seasons,
      is4k,
    }) => {
      const body = JSON.stringify({
        mediaType,
        mediaId,
        ...(mediaType === "tv" ? { seasons: seasons ?? "all" } : {}),
        is4k: is4k ?? false,
      });

      const result = await request<{
        id?: number;
        status?: number;
        is4k?: boolean;
      }>(`/api/v1/user/${seerrUserId}/request`, {
        method: "POST",
        body,
      });

      if (!result.ok) {
        if (result.status === 403) {
          return {
            ok: false,
            status: 403,
            error: "You do not have permission to request this media in Seerr",
          };
        }
        if (result.status === 409) {
          return { ok: false, status: 409, error: "Already requested" };
        }
        return result;
      }

      return {
        ok: true,
        data: {
          request: {
            id: result.data.id ?? 0,
            status: mapRequestStatus(result.data.status),
            mediaType,
            mediaId,
            is4k: result.data.is4k ?? is4k ?? false,
          },
        },
      };
    },

    getUserRequests: async ({ seerrUserId, take = 20, filter = "all" }) => {
      const result = await request<{
        pageInfo?: { results?: number };
        results?: {
          id?: number;
          status?: number;
          is4k?: boolean;
          media?: { mediaType?: string; tmdbId?: number };
        }[];
      }>(
        `/api/v1/user/${seerrUserId}/requests?take=${take}&filter=${encodeURIComponent(
          filter,
        )}`,
      );

      if (!result.ok) return result;

      const results: SeerrMediaRequest[] = (result.data.results ?? []).flatMap(
        (r) => {
          if (typeof r.id !== "number" || !r.media) {
            return [];
          }
          const mediaType = r.media.mediaType;
          if (
            (mediaType !== "movie" && mediaType !== "tv") ||
            typeof r.media?.tmdbId !== "number"
          ) {
            return [];
          }
          return [
            {
              id: r.id,
              status: mapRequestStatus(r.status),
              mediaType,
              mediaId: r.media.tmdbId,
              is4k: r.is4k ?? false,
            },
          ];
        },
      );

      return {
        ok: true,
        results,
        totalResults: result.data.pageInfo?.results ?? results.length,
      };
    },
  };
};
