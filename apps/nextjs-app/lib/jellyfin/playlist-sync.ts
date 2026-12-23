import "server-only";

import type { Server, Watchlist } from "@streamystats/database";
import { db, watchlistItems, watchlists } from "@streamystats/database";
import { and, asc, eq } from "drizzle-orm";
import { getServerWithSecrets } from "@/lib/db/server";
import { jellyfinHeaders } from "@/lib/jellyfin-auth";
import { getInternalUrl } from "@/lib/server-url";

const JELLYFIN_TIMEOUT_MS = 10_000;
const PLAYLIST_ITEM_CHUNK = 50;

const jellyfinFetch = async (
  server: Server,
  path: string,
  init?: RequestInit,
): Promise<Response> =>
  fetch(`${getInternalUrl(server).replace(/\/+$/, "")}${path}`, {
    ...init,
    headers: { ...jellyfinHeaders(server.apiKey), ...init?.headers },
    signal: AbortSignal.timeout(JELLYFIN_TIMEOUT_MS),
  });

const chunks = <T>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, i * size + size),
  );

const arraysEqual = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((value, i) => value === b[i]);

const orderedWatchlistItemIds = async (
  watchlistId: number,
): Promise<string[]> => {
  const rows = await db
    .select({ itemId: watchlistItems.itemId })
    .from(watchlistItems)
    .where(eq(watchlistItems.watchlistId, watchlistId))
    .orderBy(asc(watchlistItems.position), asc(watchlistItems.id));
  return rows.map((row) => row.itemId);
};

/**
 * Creates a native Jellyfin playlist for the watchlist and stores the
 * returned playlist id on the watchlist row. Returns the new playlist id.
 */
const createJellyfinPlaylist = async (
  server: Server,
  watchlist: Watchlist,
  itemIds: string[],
): Promise<string | null> => {
  const res = await jellyfinFetch(server, "/Playlists", {
    method: "POST",
    body: JSON.stringify({
      Name: watchlist.name,
      Ids: itemIds,
      UserId: watchlist.userId,
      MediaType: "Video",
      IsPublic: watchlist.isPublic,
    }),
  });

  if (!res.ok) {
    console.error(
      `[playlist-sync] Jellyfin returned ${res.status} creating playlist for watchlist ${watchlist.id}`,
    );
    return null;
  }

  const body = (await res.json()) as { Id?: string };
  if (!body.Id) {
    console.error(
      `[playlist-sync] Jellyfin did not return a playlist id for watchlist ${watchlist.id}`,
    );
    return null;
  }

  await db
    .update(watchlists)
    .set({ jellyfinPlaylistId: body.Id })
    .where(
      and(
        eq(watchlists.id, watchlist.id),
        eq(watchlists.serverId, watchlist.serverId),
      ),
    );

  return body.Id;
};

/**
 * Reconciles an existing Jellyfin playlist with the watchlist: clears all
 * current entries and re-adds the desired items in order when they differ,
 * then best-effort syncs name/visibility metadata.
 */
const updateJellyfinPlaylist = async (
  server: Server,
  watchlist: Watchlist & { jellyfinPlaylistId: string },
  itemIds: string[],
): Promise<boolean> => {
  const playlistId = watchlist.jellyfinPlaylistId;
  const userId = encodeURIComponent(watchlist.userId);

  const itemsRes = await jellyfinFetch(
    server,
    `/Playlists/${encodeURIComponent(playlistId)}/Items?UserId=${userId}`,
  );

  if (itemsRes.status === 404) {
    // Playlist was deleted on the Jellyfin side — recreate it.
    return (await createJellyfinPlaylist(server, watchlist, itemIds)) != null;
  }
  if (!itemsRes.ok) {
    console.error(
      `[playlist-sync] Jellyfin returned ${itemsRes.status} listing playlist ${playlistId}`,
    );
    return false;
  }

  const body = (await itemsRes.json()) as {
    Items?: Array<{ Id?: string; PlaylistItemId?: string }>;
  };
  const playlistItems = body.Items ?? [];
  const currentItemIds = playlistItems
    .map((item) => item.Id)
    .filter((id): id is string => typeof id === "string");
  const entryIds = playlistItems
    .map((item) => item.PlaylistItemId)
    .filter((id): id is string => typeof id === "string");

  if (!arraysEqual(currentItemIds, itemIds)) {
    for (const chunk of chunks(entryIds, PLAYLIST_ITEM_CHUNK)) {
      const res = await jellyfinFetch(
        server,
        `/Playlists/${encodeURIComponent(playlistId)}/Items?EntryIds=${chunk
          .map(encodeURIComponent)
          .join(",")}`,
        { method: "DELETE" },
      );
      if (!res.ok) {
        console.error(
          `[playlist-sync] Jellyfin returned ${res.status} removing entries from playlist ${playlistId}`,
        );
      }
    }
    for (const chunk of chunks(itemIds, PLAYLIST_ITEM_CHUNK)) {
      const res = await jellyfinFetch(
        server,
        `/Playlists/${encodeURIComponent(playlistId)}/Items?Ids=${chunk
          .map(encodeURIComponent)
          .join(",")}&UserId=${userId}`,
        { method: "POST" },
      );
      if (!res.ok) {
        console.error(
          `[playlist-sync] Jellyfin returned ${res.status} adding items to playlist ${playlistId}`,
        );
      }
    }
  }

  const metaRes = await jellyfinFetch(
    server,
    `/Playlists/${encodeURIComponent(playlistId)}`,
    {
      method: "POST",
      body: JSON.stringify({
        Name: watchlist.name,
        IsPublic: watchlist.isPublic,
      }),
    },
  );
  if (!metaRes.ok) {
    console.error(
      `[playlist-sync] Jellyfin returned ${metaRes.status} updating metadata of playlist ${playlistId}`,
    );
  }

  return true;
};

const syncWatchlistToJellyfinInternal = async (
  serverId: number,
  watchlistId: number,
): Promise<boolean> => {
  try {
    const [server, watchlist] = await Promise.all([
      getServerWithSecrets({ serverId }),
      db.query.watchlists.findFirst({
        where: and(
          eq(watchlists.id, watchlistId),
          eq(watchlists.serverId, serverId),
        ),
      }),
    ]);

    if (!server?.apiKey || !watchlist) {
      return false;
    }

    const itemIds = await orderedWatchlistItemIds(watchlistId);

    if (!watchlist.jellyfinPlaylistId) {
      return (await createJellyfinPlaylist(server, watchlist, itemIds)) != null;
    }

    return await updateJellyfinPlaylist(
      server,
      { ...watchlist, jellyfinPlaylistId: watchlist.jellyfinPlaylistId },
      itemIds,
    );
  } catch (error) {
    console.error(
      `[playlist-sync] Failed to sync watchlist ${watchlistId} to Jellyfin:`,
      error,
    );
    return false;
  }
};

/**
 * Mirrors a Streamystats watchlist into a native Jellyfin playlist so it
 * shows up in every Jellyfin client. Best-effort: any Jellyfin outage is
 * logged and swallowed so Streamystats writes never fail on it.
 */
export const syncWatchlistToJellyfin = async (
  serverId: number,
  watchlistId: number,
): Promise<void> => {
  await syncWatchlistToJellyfinInternal(serverId, watchlistId);
};

/**
 * Deletes the Jellyfin playlist mirroring a watchlist. Best-effort: 404 is
 * treated as already-gone and every other failure is only logged.
 */
export const deleteJellyfinPlaylist = async (
  serverId: number,
  jellyfinPlaylistId: string,
): Promise<void> => {
  try {
    const server = await getServerWithSecrets({ serverId });
    if (!server?.apiKey) {
      return;
    }

    const res = await jellyfinFetch(
      server,
      `/Items/${encodeURIComponent(jellyfinPlaylistId)}`,
      { method: "DELETE" },
    );
    if (!res.ok && res.status !== 404) {
      console.error(
        `[playlist-sync] Jellyfin returned ${res.status} deleting playlist ${jellyfinPlaylistId}`,
      );
    }
  } catch (error) {
    console.error(
      `[playlist-sync] Failed to delete Jellyfin playlist ${jellyfinPlaylistId}:`,
      error,
    );
  }
};

/**
 * Syncs every watchlist on a server (optionally only one user's) to
 * Jellyfin. Used by the manual "sync to Jellyfin" endpoint to recover
 * after an outage or for watchlists created before sync existed.
 */
export const syncUserWatchlistsToJellyfin = async (
  serverId: number,
  userId?: string,
): Promise<{ synced: number; failed: number }> => {
  const rows = await db
    .select({ id: watchlists.id })
    .from(watchlists)
    .where(
      and(
        eq(watchlists.serverId, serverId),
        ...(userId ? [eq(watchlists.userId, userId)] : []),
      ),
    );

  let synced = 0;
  let failed = 0;
  for (const row of rows) {
    if (await syncWatchlistToJellyfinInternal(serverId, row.id)) {
      synced += 1;
    } else {
      failed += 1;
    }
  }
  return { synced, failed };
};
