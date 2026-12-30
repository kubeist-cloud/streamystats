import { db, items, sessions } from "@streamystats/database";
import { and, count, eq, gte, type SQL, sum } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getStatisticsExclusions } from "@/lib/db/exclusions";
import { getMostWatchedItems } from "@/lib/db/statistics";
import { getUserWatchStats } from "@/lib/db/users";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function parseId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * GET /api/servers/[serverId]/users/me/stats
 * Personal watch summary for the authenticated user — usable by the Jellyfin
 * plugin and external API clients (session cookie or MediaBrowser token).
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ serverId: string }> },
) {
  const { serverId: raw } = await params;
  const auth = await requireAuth(request, raw);
  if (auth.error) return auth.error;
  const { session } = auth;

  const serverId = parseId(raw);
  if (serverId === null)
    return jsonResponse({ error: "Invalid server ID" }, 400);

  const { userExclusion, itemLibraryExclusion } = await getStatisticsExclusions(
    serverId,
    session.id,
  );

  const sessionConditions: SQL[] = [
    eq(sessions.serverId, serverId),
    eq(sessions.userId, session.id),
  ];
  if (userExclusion) sessionConditions.push(userExclusion);
  if (itemLibraryExclusion) sessionConditions.push(itemLibraryExclusion);

  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const [stats, mostWatched, typeCounts, recentRows] = await Promise.all([
    getUserWatchStats({ serverId, userId: session.id }),
    getMostWatchedItems({
      serverId,
      userId: session.id,
      viewerUserId: session.id,
    }),
    db
      .select({
        type: items.type,
        playCount: count(sessions.id),
        watchTime: sum(sessions.playDuration),
      })
      .from(sessions)
      .innerJoin(
        items,
        and(
          eq(sessions.itemId, items.id),
          eq(sessions.serverId, items.serverId),
        ),
      )
      .where(and(...sessionConditions))
      .groupBy(items.type),
    db
      .select({ playCount: count(sessions.id) })
      .from(sessions)
      .innerJoin(
        items,
        and(
          eq(sessions.itemId, items.id),
          eq(sessions.serverId, items.serverId),
        ),
      )
      .where(and(...sessionConditions, gte(sessions.startTime, thirtyDaysAgo))),
  ]);

  const countFor = (type: string) => {
    const row = typeCounts.find((r) => r.type === type);
    return {
      playCount: row?.playCount ?? 0,
      watchTime: Number(row?.watchTime ?? 0),
    };
  };

  const mapTop = (
    list: typeof mostWatched.Movie,
  ): {
    id: string;
    name: string;
    year: number | null;
    rating: number | null;
    playCount: number;
    watchTime: number;
  }[] =>
    list.slice(0, 10).map((item) => ({
      id: item.id,
      name: item.name,
      year: item.productionYear,
      rating: item.communityRating,
      playCount: item.totalPlayCount,
      watchTime: item.totalPlayDuration,
    }));

  return jsonResponse({
    data: {
      userId: session.id,
      userName: session.name,
      totalWatchTimeSeconds: stats.total_watch_time,
      totalPlays: stats.total_plays,
      longestStreakDays: stats.longest_streak,
      movies: countFor("Movie"),
      episodes: countFor("Episode"),
      recentActivityCount30d: recentRows[0]?.playCount ?? 0,
      topMovies: mapTop(mostWatched.Movie),
      topSeries: mapTop(mostWatched.Series),
    },
  });
}
