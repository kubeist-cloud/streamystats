import "server-only";

import type { Server, Watchlist } from "@streamystats/database";
import { db, watchlistItems, watchlists } from "@streamystats/database";
import { and, asc, eq } from "drizzle-orm";
import { getServerWithSecrets } from "@/lib/db/server";
import { jellyfinHeaders } from "@/lib/jellyfin-auth";
import { getInternalUrl } from "@/lib/server-url";

type SyncedWatchlist = Watchlist & { jellyfinPlaylistId: string };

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
  viewerIds: string[] = [],
): Promise<string | null> => {
  const res = await jellyfinFetch(server, "/Playlists", {
    method: "POST",
    body: JSON.stringify({
      Name: watchlist.name,
      Ids: itemIds,
      UserId: watchlist.userId,
      MediaType: "Video",
      IsPublic: watchlist.isPublic,
      ...(viewerIds.length > 0 && {
        Users: viewerIds.map((UserId) => ({ UserId, CanEdit: false })),
      }),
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

  const stored = await db
    .update(watchlists)
    .set({
      jellyfinPlaylistId: body.Id,
      jellyfinPlaylistIsPublic: watchlist.isPublic,
    })
    .where(
      and(
        eq(watchlists.id, watchlist.id),
        eq(watchlists.serverId, watchlist.serverId),
      ),
    )
    .returning({ id: watchlists.id });

  if (stored.length === 0) {
    // The watchlist was deleted in the meantime; do not leave a copy behind.
    await deletePlaylistItem(server, body.Id);
    return null;
  }

  return body.Id;
};

/** Deletes a playlist in Jellyfin; true when it is gone afterwards. */
const deletePlaylistItem = async (
  server: Server,
  playlistId: string,
): Promise<boolean> => {
  const res = await jellyfinFetch(
    server,
    `/Items/${encodeURIComponent(playlistId)}`,
    { method: "DELETE" },
  );
  if (!res.ok && res.status !== 404) {
    console.error(
      `[playlist-sync] Jellyfin returned ${res.status} deleting playlist ${playlistId}`,
    );
    return false;
  }
  return true;
};

const viewPlaylistAs = (server: Server, playlistId: string, userId: string) =>
  jellyfinFetch(
    server,
    `/Items/${encodeURIComponent(playlistId)}?userId=${encodeURIComponent(userId)}`,
  );

/**
 * The other users that can see a playlist, found by looking as each of them
 * because an API key cannot read its shares. `isPrivate` is true when somebody
 * cannot see it; if all can, it is either public or shared with everybody.
 * Null when Jellyfin gives no clear answer.
 */
const getPlaylistViewers = async (
  server: Server,
  watchlist: SyncedWatchlist,
): Promise<{ viewerIds: string[]; isPrivate: boolean } | null> => {
  const res = await jellyfinFetch(server, "/Users");
  if (!res.ok) return null;
  const otherIds = ((await res.json()) as { Id: string }[])
    .map((user) => user.Id)
    .filter((id) => id !== watchlist.userId);
  const statuses = await Promise.all(
    otherIds.map(
      async (id) =>
        (await viewPlaylistAs(server, watchlist.jellyfinPlaylistId, id)).status,
    ),
  );
  if (statuses.some((status) => status !== 200 && status !== 404)) return null;
  return {
    viewerIds: otherIds.filter((_, i) => statuses[i] === 200),
    isPrivate: statuses.includes(404),
  };
};

const recordVisibility = async (watchlist: SyncedWatchlist): Promise<void> => {
  if (watchlist.jellyfinPlaylistIsPublic === watchlist.isPublic) return;
  await db
    .update(watchlists)
    .set({ jellyfinPlaylistIsPublic: watchlist.isPublic })
    .where(eq(watchlists.id, watchlist.id));
};

/**
 * Replaces the playlist by a new one owned by the same user, for changes that
 * Jellyfin refuses to an API key. The old one goes first: a playlist that
 * should be private must not stay visible. People it was shared with keep
 * seeing it; whether they could edit it cannot be read, so that is lost.
 */
const recreateJellyfinPlaylist = async (
  server: Server,
  watchlist: SyncedWatchlist,
  itemIds: string[],
): Promise<boolean> => {
  const viewers = await getPlaylistViewers(server, watchlist);
  // Of a public playlist everybody is a viewer; those are not shares.
  const viewerIds =
    viewers?.isPrivate || watchlist.jellyfinPlaylistIsPublic === false
      ? (viewers?.viewerIds ?? [])
      : [];
  if (!(await deletePlaylistItem(server, watchlist.jellyfinPlaylistId))) {
    return false;
  }
  return (
    (await createJellyfinPlaylist(server, watchlist, itemIds, viewerIds)) !=
    null
  );
};

/** Renames through the item editor, which does accept an API key. */
const renamePlaylistItem = async (
  server: Server,
  watchlist: SyncedWatchlist,
): Promise<void> => {
  const res = await viewPlaylistAs(
    server,
    watchlist.jellyfinPlaylistId,
    watchlist.userId,
  );
  // The editor clears every field that is left out, so send all of them back.
  const item = res.ok ? ((await res.json()) as { Name?: string }) : null;
  if (item?.Name === watchlist.name) return;
  const renameRes =
    item &&
    (await jellyfinFetch(
      server,
      `/Items/${encodeURIComponent(watchlist.jellyfinPlaylistId)}`,
      {
        method: "POST",
        body: JSON.stringify({ ...item, Name: watchlist.name }),
      },
    ));
  if (!renameRes?.ok) {
    console.error(
      `[playlist-sync] Jellyfin returned ${(renameRes ?? res).status} renaming playlist ${watchlist.jellyfinPlaylistId}`,
    );
  }
};

/**
 * Reconciles an existing Jellyfin playlist with the watchlist: clears all
 * current entries and re-adds the desired items in order when they differ,
 * then syncs name and visibility. What Jellyfin refuses is done by making the
 * playlist anew.
 */
const updateJellyfinPlaylist = async (
  server: Server,
  watchlist: SyncedWatchlist,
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
        // Jellyfin 10.10 refuses this for API keys.
        return await recreateJellyfinPlaylist(server, watchlist, itemIds);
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
  if (metaRes.ok) {
    await recordVisibility(watchlist);
    return true;
  }

  // Refused, as usual for an API key. A playlist from before visibility was
  // recorded only counts as private when that can be seen; otherwise a private
  // list is made anew, once.
  const isPublic =
    watchlist.jellyfinPlaylistIsPublic ??
    (watchlist.isPublic ||
      !(await getPlaylistViewers(server, watchlist))?.isPrivate);
  if (isPublic !== watchlist.isPublic) {
    return await recreateJellyfinPlaylist(server, watchlist, itemIds);
  }
  await recordVisibility(watchlist);
  await renamePlaylistItem(server, watchlist);
  return true;
};

// On globalThis, because Next.js can load this module once per bundle.
const globalStore = globalThis as {
  __playlistSyncQueues?: Map<string, Promise<boolean>>;
};
const syncQueues =
  globalStore.__playlistSyncQueues ?? new Map<string, Promise<boolean>>();
globalStore.__playlistSyncQueues = syncQueues;

/**
 * One sync per watchlist at a time. Each reads the watchlist when its turn
 * comes, so the last one always leaves the newest contents in Jellyfin.
 */
const syncWatchlistToJellyfinInternal = (
  serverId: number,
  watchlistId: number,
): Promise<boolean> => {
  const key = `${serverId}:${watchlistId}`;
  const previous = syncQueues.get(key) ?? Promise.resolve(true);
  const current = previous.then(() => runWatchlistSync(serverId, watchlistId));
  syncQueues.set(key, current);
  void current.finally(() => {
    if (syncQueues.get(key) === current) syncQueues.delete(key);
  });
  return current;
};

const runWatchlistSync = async (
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

    await deletePlaylistItem(server, jellyfinPlaylistId);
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
