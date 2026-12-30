import "server-only";

import { db, items } from "@streamystats/database";
import { type ToolSet, tool } from "ai";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  createSeerrClient,
  type SeerrClientConfig,
  type SeerrSearchResult,
  type SeerrUser,
} from "@/lib/seerr/client";

type LibraryMatch = {
  id: string;
  name: string;
  type: string | null;
  year: number | null;
  tmdb: string | null;
};

/**
 * The library item a Seerr hit refers to. TMDB IDs decide when the item has
 * one (they are only unique per media type). Items without an ID match on
 * title and year, allowing a year of difference between metadata sources.
 */
function matchLibraryItem(
  result: SeerrSearchResult,
  candidates: LibraryMatch[],
): string | null {
  const type = result.mediaType === "movie" ? "Movie" : "Series";
  const sameType = candidates.filter((c) => c.type === type);
  const byId = sameType.find((c) => c.tmdb === String(result.tmdbId));
  if (byId) return byId.id;
  const title = result.title.toLowerCase();
  const byTitle = sameType.find(
    (c) =>
      !c.tmdb &&
      c.name.toLowerCase() === title &&
      (c.year === null ||
        result.year === null ||
        Math.abs(c.year - result.year) <= 1),
  );
  return byTitle?.id ?? null;
}

/** Find which Seerr search results already exist in the Jellyfin library. */
async function findLibraryMatches(
  serverId: number,
  results: SeerrSearchResult[],
): Promise<LibraryMatch[]> {
  if (results.length === 0) return [];
  const tmdbIds = results.map((r) => String(r.tmdbId));
  const titles = results.map((r) => r.title.toLowerCase());
  return db
    .select({
      id: items.id,
      name: items.name,
      type: items.type,
      year: items.productionYear,
      tmdb: sql<string | null>`${items.providerIds}->>'Tmdb'`,
    })
    .from(items)
    .where(
      and(
        eq(items.serverId, serverId),
        isNull(items.deletedAt),
        inArray(items.type, ["Movie", "Series"]),
        or(
          inArray(sql`${items.providerIds}->>'Tmdb'`, tmdbIds),
          inArray(sql`lower(${items.name})`, titles),
        ),
      ),
    );
}

const LIBRARY_LINK_HINT =
  "If you mention titles in alreadyInLibrary, say they are already in the library and link them with [Title](item://jellyfinItemId); when jellyfinItemId is null, write the title without a link.";

const seerrMediaTypeSchema = z
  .enum(["movie", "tv"])
  .describe("Seerr media type: 'movie' or 'tv'");

export function createSeerrTools({
  serverId,
  userId,
  seerrConfig,
  allowRequests,
  maxRequests = Infinity,
}: {
  serverId: number;
  userId: string;
  seerrConfig: SeerrClientConfig;
  allowRequests: boolean;
  maxRequests?: number;
}) {
  const client = createSeerrClient(seerrConfig);
  let requestsUsed = 0;

  const resolveUser = async (): Promise<SeerrUser | null> =>
    client.resolveSeerrUser({
      jellyfinUserId: userId,
    });

  const tools: ToolSet = {
    searchSeerrMedia: tool({
      description:
        "Search Seerr (TMDB-backed request service) for movies and TV shows — including titles NOT in the local library. Use this when the user wants something new that may not be downloaded yet. Link results with [Title](seerr://movie/TMDB_ID) or [Title](seerr://tv/TMDB_ID). By default results only contain titles that can actually be requested, including shows with missing seasons (partiallyInLibrary) — titles already in the library or already requested are excluded; the ones in the library are listed in alreadyInLibrary instead.",
      inputSchema: z.object({
        query: z.string().describe("Search query (title, keywords)"),
        page: z
          .number()
          .int()
          .min(1)
          .optional()
          .default(1)
          .describe("Result page"),
        onlyRequestable: z
          .boolean()
          .optional()
          .default(true)
          .describe(
            "When true (default), excludes titles that are already in the Jellyfin library or already requested.",
          ),
      }),
      execute: async ({ query, page, onlyRequestable }) => {
        const result = await client.searchMedia({ query, page });
        if (!result.ok) {
          return {
            results: [],
            alreadyInLibrary: [],
            message: `Seerr search failed: ${result.error}`,
          };
        }

        const matched = await findLibraryMatches(serverId, result.results);
        const jellyfinIdFor = (r: SeerrSearchResult) =>
          matchLibraryItem(r, matched);
        // A show with missing seasons can still be requested.
        const isPartialShow = (r: SeerrSearchResult) =>
          r.mediaType === "tv" && r.availabilityStatus === "partial";
        const isInLibrary = (r: SeerrSearchResult) =>
          !isPartialShow(r) &&
          (r.availabilityStatus === "available" ||
            r.availabilityStatus === "partial" ||
            jellyfinIdFor(r) !== null);
        const describe = (r: SeerrSearchResult) =>
          isPartialShow(r)
            ? {
                ...r,
                partiallyInLibrary: true,
                jellyfinItemId: jellyfinIdFor(r),
              }
            : r;
        const isRequested = (r: SeerrSearchResult) =>
          r.availabilityStatus === "pending" ||
          r.availabilityStatus === "processing";

        if (onlyRequestable === false) {
          return {
            results: result.results.map(describe),
            totalResults: result.totalResults,
            alreadyInLibrary: result.results.filter(isInLibrary).map((r) => ({
              title: r.title,
              jellyfinItemId: jellyfinIdFor(r),
            })),
            message:
              result.results.length > 0
                ? `Found ${result.results.length} results on Seerr for "${query}"`
                : `No Seerr results for "${query}"`,
          };
        }

        const requestable = result.results.filter(
          (r) => !isInLibrary(r) && !isRequested(r),
        );
        const alreadyInLibrary = result.results
          .filter(isInLibrary)
          .map((r) => ({ title: r.title, jellyfinItemId: jellyfinIdFor(r) }));
        const alreadyRequestedCount = result.results.filter(
          (r) => !isInLibrary(r) && isRequested(r),
        ).length;
        return {
          results: requestable.map(describe),
          totalResults: result.totalResults,
          alreadyInLibrary,
          message:
            requestable.length > 0
              ? `Found ${requestable.length} requestable result${requestable.length === 1 ? "" : "s"} for "${query}" (${alreadyInLibrary.length} already in the library${alreadyRequestedCount ? `, ${alreadyRequestedCount} already requested` : ""} — excluded). NEVER present titles listed in alreadyInLibrary as requestable or with seerr:// links. ${LIBRARY_LINK_HINT}${requestable.some(isPartialShow) ? " Results with partiallyInLibrary true miss some seasons: use getSeerrMediaDetails to see which can be requested." : ""}`
              : `No requestable Seerr results for "${query}" — everything found is already in the library or already requested. ${LIBRARY_LINK_HINT}`,
        };
      },
    }),

    getSeerrMediaDetails: tool({
      description:
        "Get full Seerr details for a movie or TV show by TMDB ID: overview, availability in the library, season list (tv) and existing requests. Use before requesting to check availability and to pick seasons.",
      inputSchema: z.object({
        mediaType: seerrMediaTypeSchema,
        tmdbId: z.number().int().describe("TMDB ID of the media"),
      }),
      execute: async ({ mediaType, tmdbId }) => {
        const result = await client.getMediaDetails({ mediaType, tmdbId });
        if (!result.ok) {
          return { message: `Could not load Seerr details: ${result.error}` };
        }
        return {
          details: result.data,
          message: `Seerr details for "${result.data.title}" — status: ${result.data.availabilityStatus}`,
        };
      },
    }),

    getUserSeerrRequests: tool({
      description:
        "List the current user's own media requests on Seerr with their status (pending/approved/declined).",
      inputSchema: z.object({
        take: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .default(20)
          .describe("Max requests to return"),
        filter: z
          .enum(["all", "approved", "available", "pending", "processing"])
          .optional()
          .default("all")
          .describe("Seerr request filter"),
      }),
      execute: async ({ take, filter }) => {
        const seerrUser = await resolveUser();
        if (!seerrUser) {
          return {
            requests: [],
            message:
              "No Seerr account is linked to your Jellyfin user. Request access via Seerr first.",
          };
        }
        const result = await client.getUserRequests({
          seerrUserId: seerrUser.id,
          take,
          filter,
        });
        if (!result.ok) {
          return {
            requests: [],
            message: `Could not load requests: ${result.error}`,
          };
        }
        return {
          requests: result.results,
          message:
            result.results.length > 0
              ? `Found ${result.results.length} request${result.results.length === 1 ? "" : "s"}`
              : "No requests found",
        };
      },
    }),
  };

  if (allowRequests) {
    tools.requestSeerrMedia = tool({
      description:
        "Request a movie or TV show on Seerr as the current user. ALWAYS check details/availability first, confirm ambiguous titles or season selections with the user before requesting, and report whether the request was auto-approved or is pending approval.",
      inputSchema: z.object({
        mediaType: seerrMediaTypeSchema,
        tmdbId: z.number().int().describe("TMDB ID of the media to request"),
        seasons: z
          .array(z.number().int())
          .optional()
          .describe(
            "Season numbers to request (tv only). Omit to request all seasons.",
          ),
        is4k: z.boolean().optional().describe("Request the 4K version"),
      }),
      execute: async ({ mediaType, tmdbId, seasons, is4k }) => {
        if (requestsUsed >= maxRequests) {
          return {
            requested: false,
            message:
              "The media request limit for this conversation has been reached.",
          };
        }
        // Taken before the first await, so that parallel calls count too, and
        // given back when nothing was requested.
        requestsUsed += 1;
        let requested = false;
        try {
          const details = await client.getMediaDetails({ mediaType, tmdbId });
          if (!details.ok) {
            return {
              requested: false,
              message: `Could not check availability: ${details.error}`,
            };
          }

          const status = details.data.availabilityStatus;
          if (status === "available") {
            return {
              requested: false,
              alreadyAvailable: true,
              title: details.data.title,
              message: `"${details.data.title}" is already available in the library.`,
            };
          }
          if (status === "pending" || status === "processing") {
            return {
              requested: false,
              alreadyRequested: true,
              title: details.data.title,
              message: `"${details.data.title}" already has a pending/processing request.`,
            };
          }

          const seerrUser = await resolveUser();
          if (!seerrUser) {
            return {
              requested: false,
              message:
                "No Seerr account is linked to your Jellyfin user, so the request cannot be submitted.",
            };
          }

          const result = await client.requestMediaAsUser({
            seerrUserId: seerrUser.id,
            mediaType,
            mediaId: tmdbId,
            seasons,
            is4k,
          });

          if (!result.ok) {
            return { requested: false, message: result.error };
          }

          requested = true;
          const autoApproved = result.data.request.status === "approved";
          return {
            requested: true,
            autoApproved,
            title: details.data.title,
            status: result.data.request.status,
            requestsRemaining:
              maxRequests === Infinity
                ? undefined
                : Math.max(0, maxRequests - requestsUsed),
            message: autoApproved
              ? `"${details.data.title}" requested and auto-approved.`
              : `"${details.data.title}" requested — pending approval.`,
          };
        } finally {
          if (!requested) requestsUsed -= 1;
        }
      },
    });
  }

  return tools;
}
