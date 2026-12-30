import "server-only";
import {
  db,
  type Item,
  items,
  type NewWatchlist,
  type Watchlist,
  type WatchlistItem,
  watchlistItems,
  watchlists,
} from "@streamystats/database";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import {
  deleteJellyfinPlaylist,
  syncWatchlistToJellyfin,
} from "@/lib/jellyfin/playlist-sync";
import { type ItemSummary, itemSummaryColumns } from "./row-columns";

export type SortOrder = "custom" | "name" | "dateAdded" | "releaseDate";

export interface WatchlistWithItemCount extends Watchlist {
  itemCount: number;
}

export interface WatchlistWithItems extends Omit<Watchlist, "searchVector"> {
  items: WatchlistItemWithDetails[];
}

export interface WatchlistItemWithDetails extends WatchlistItem {
  item: ItemSummary;
}

export type WatchlistListItem = Pick<
  Item,
  | "id"
  | "name"
  | "type"
  | "productionYear"
  | "runtimeTicks"
  | "genres"
  | "primaryImageTag"
  | "primaryImageThumbTag"
  | "primaryImageLogoTag"
  | "backdropImageTags"
  | "seriesId"
  | "seriesPrimaryImageTag"
  | "parentBackdropItemId"
  | "parentBackdropImageTags"
  | "parentThumbItemId"
  | "parentThumbImageTag"
  | "imageBlurHashes"
  | "seriesName"
  | "seasonName"
  | "indexNumber"
  | "parentIndexNumber"
  | "premiereDate"
  | "communityRating"
>;

export interface WatchlistItemWithListItem extends WatchlistItem {
  item: WatchlistListItem;
}

export interface WatchlistWithItemsLite
  extends Omit<Watchlist, "searchVector"> {
  items: WatchlistItemWithListItem[];
}

/**
 * Get all watchlists for a user (includes their own + public ones from others)
 */
export const getWatchlistsForUser = async ({
  serverId,
  userId,
}: {
  serverId: number;
  userId: string;
}): Promise<WatchlistWithItemCount[]> => {
  const result = await db
    .select({
      watchlist: watchlists,
      itemCount: count(watchlistItems.id),
    })
    .from(watchlists)
    .leftJoin(watchlistItems, eq(watchlists.id, watchlistItems.watchlistId))
    .where(
      and(
        eq(watchlists.serverId, serverId),
        or(eq(watchlists.userId, userId), eq(watchlists.isPublic, true)),
      ),
    )
    .groupBy(watchlists.id)
    .orderBy(desc(watchlists.createdAt));

  return result.map((r) => ({
    ...r.watchlist,
    itemCount: Number(r.itemCount),
  }));
};

/**
 * Sanitize watchlist response by removing internal fields like searchVector
 */
const sanitizeWatchlist = <T extends Watchlist>(
  watchlist: T,
): Omit<T, "searchVector"> => {
  const { searchVector: _, ...rest } = watchlist;
  return rest;
};

/**
 * Get a single watchlist by ID
 */
export const getWatchlistById = async ({
  watchlistId,
  userId,
}: {
  watchlistId: number;
  userId: string;
}): Promise<Omit<Watchlist, "searchVector"> | null> => {
  const result = await db.query.watchlists.findFirst({
    where: and(
      eq(watchlists.id, watchlistId),
      or(eq(watchlists.userId, userId), eq(watchlists.isPublic, true)),
    ),
  });

  return result ? sanitizeWatchlist(result) : null;
};

/**
 * Get a public/promoted watchlist by ID with all items (no userId requirement)
 */
export const getPublicWatchlistWithItems = async ({
  watchlistId,
  serverId,
}: {
  watchlistId: number;
  serverId: number;
}): Promise<
  | (Omit<Watchlist, "searchVector"> & { items: WatchlistItemWithListItem[] })
  | null
> => {
  const result = await db.query.watchlists.findFirst({
    where: and(
      eq(watchlists.id, watchlistId),
      eq(watchlists.serverId, serverId),
      or(eq(watchlists.isPublic, true), eq(watchlists.isPromoted, true)),
    ),
  });

  if (!result) {
    return null;
  }

  const itemsResult = await db
    .select({
      watchlistItem: watchlistItems,
      item: {
        id: items.id,
        name: items.name,
        type: items.type,
        productionYear: items.productionYear,
        runtimeTicks: items.runtimeTicks,
        genres: items.genres,
        primaryImageTag: items.primaryImageTag,
        primaryImageThumbTag: items.primaryImageThumbTag,
        primaryImageLogoTag: items.primaryImageLogoTag,
        backdropImageTags: items.backdropImageTags,
        seriesId: items.seriesId,
        seriesPrimaryImageTag: items.seriesPrimaryImageTag,
        parentBackdropItemId: items.parentBackdropItemId,
        parentBackdropImageTags: items.parentBackdropImageTags,
        parentThumbItemId: items.parentThumbItemId,
        parentThumbImageTag: items.parentThumbImageTag,
        imageBlurHashes: items.imageBlurHashes,
        seriesName: items.seriesName,
        seasonName: items.seasonName,
        indexNumber: items.indexNumber,
        parentIndexNumber: items.parentIndexNumber,
        premiereDate: items.premiereDate,
        communityRating: items.communityRating,
      },
    })
    .from(watchlistItems)
    .innerJoin(
      items,
      and(
        eq(watchlistItems.itemId, items.id),
        eq(watchlistItems.serverId, items.serverId),
      ),
    )
    .where(eq(watchlistItems.watchlistId, watchlistId))
    .orderBy(asc(watchlistItems.position));

  return {
    ...sanitizeWatchlist(result),
    items: itemsResult.map((r) => ({
      ...r.watchlistItem,
      item: r.item,
    })),
  };
};

/**
 * Get a watchlist by name for a specific user
 */
export const getWatchlistByName = async ({
  serverId,
  userId,
  name,
  requestingUserId,
}: {
  serverId: number;
  userId: string;
  name: string;
  requestingUserId: string;
}): Promise<Watchlist | null> => {
  const result = await db.query.watchlists.findFirst({
    where: and(
      eq(watchlists.serverId, serverId),
      eq(watchlists.userId, userId),
      eq(watchlists.name, name),
      or(
        eq(watchlists.userId, requestingUserId),
        eq(watchlists.isPublic, true),
      ),
    ),
  });

  return result ?? null;
};

/**
 * Get watchlist with all its items
 */
export const getWatchlistWithItems = async ({
  watchlistId,
  userId,
  typeFilter,
  sortOrder,
}: {
  watchlistId: number;
  userId: string;
  typeFilter?: string;
  sortOrder?: SortOrder;
}): Promise<WatchlistWithItems | null> => {
  const watchlist = await getWatchlistById({ watchlistId, userId });

  if (!watchlist) {
    return null;
  }

  const effectiveSortOrder =
    sortOrder ?? (watchlist.defaultSortOrder as SortOrder);

  let orderByClause: SQL;
  switch (effectiveSortOrder) {
    case "name":
      orderByClause = asc(items.name);
      break;
    case "dateAdded":
      orderByClause = desc(watchlistItems.addedAt);
      break;
    case "releaseDate":
      orderByClause = desc(items.premiereDate);
      break;
    default:
      orderByClause = asc(watchlistItems.position);
      break;
  }

  const whereConditions = [eq(watchlistItems.watchlistId, watchlistId)];
  if (typeFilter) {
    whereConditions.push(eq(items.type, typeFilter));
  }

  const itemsResult = await db
    .select({
      watchlistItem: watchlistItems,
      item: itemSummaryColumns,
    })
    .from(watchlistItems)
    .innerJoin(
      items,
      and(
        eq(watchlistItems.itemId, items.id),
        eq(watchlistItems.serverId, items.serverId),
      ),
    )
    .where(and(...whereConditions))
    .orderBy(orderByClause);

  return {
    ...watchlist,
    items: itemsResult.map((r) => ({
      ...r.watchlistItem,
      item: r.item,
    })),
  };
};

/**
 * Get watchlist with all its items (lightweight item payload safe for Client Components)
 */
export const getWatchlistWithItemsLite = async ({
  watchlistId,
  userId,
}: {
  watchlistId: number;
  userId: string;
}): Promise<WatchlistWithItemsLite | null> => {
  const watchlist = await getWatchlistById({ watchlistId, userId });

  if (!watchlist) {
    return null;
  }

  const itemsResult = await db
    .select({
      watchlistItem: watchlistItems,
      item: {
        id: items.id,
        name: items.name,
        type: items.type,
        productionYear: items.productionYear,
        runtimeTicks: items.runtimeTicks,
        genres: items.genres,
        primaryImageTag: items.primaryImageTag,
        primaryImageThumbTag: items.primaryImageThumbTag,
        primaryImageLogoTag: items.primaryImageLogoTag,
        backdropImageTags: items.backdropImageTags,
        seriesId: items.seriesId,
        seriesPrimaryImageTag: items.seriesPrimaryImageTag,
        parentBackdropItemId: items.parentBackdropItemId,
        parentBackdropImageTags: items.parentBackdropImageTags,
        parentThumbItemId: items.parentThumbItemId,
        parentThumbImageTag: items.parentThumbImageTag,
        imageBlurHashes: items.imageBlurHashes,
        seriesName: items.seriesName,
        seasonName: items.seasonName,
        indexNumber: items.indexNumber,
        parentIndexNumber: items.parentIndexNumber,
        premiereDate: items.premiereDate,
        communityRating: items.communityRating,
      },
    })
    .from(watchlistItems)
    .innerJoin(
      items,
      and(
        eq(watchlistItems.itemId, items.id),
        eq(watchlistItems.serverId, items.serverId),
      ),
    )
    .where(eq(watchlistItems.watchlistId, watchlistId))
    .orderBy(asc(watchlistItems.position));

  return {
    ...watchlist,
    items: itemsResult.map((r) => ({
      ...r.watchlistItem,
      item: r.item,
    })),
  };
};

/**
 * Get preview items for watchlist poster (first 4 items)
 */
export const getWatchlistPreviewItems = async ({
  watchlistId,
}: {
  watchlistId: number;
}): Promise<ItemSummary[]> => {
  const result = await db
    .select({ item: itemSummaryColumns })
    .from(watchlistItems)
    .innerJoin(
      items,
      and(
        eq(watchlistItems.itemId, items.id),
        eq(watchlistItems.serverId, items.serverId),
      ),
    )
    .where(eq(watchlistItems.watchlistId, watchlistId))
    .orderBy(asc(watchlistItems.position))
    .limit(4);

  return result.map((r) => r.item);
};

/**
 * Create a new watchlist
 */
export const createWatchlist = async (
  data: Omit<NewWatchlist, "createdAt" | "updatedAt">,
): Promise<Watchlist> => {
  const [result] = await db.insert(watchlists).values(data).returning();
  await syncWatchlistToJellyfin(result.serverId, result.id);
  return result;
};

/**
 * Update a watchlist
 */
export const updateWatchlist = async ({
  watchlistId,
  userId,
  data,
}: {
  watchlistId: number;
  userId: string;
  data: Partial<
    Pick<
      Watchlist,
      | "name"
      | "description"
      | "isPublic"
      | "isPromoted"
      | "allowedItemType"
      | "defaultSortOrder"
    >
  >;
}): Promise<Watchlist | null> => {
  const [result] = await db
    .update(watchlists)
    .set({ ...data, updatedAt: new Date() })
    .where(and(eq(watchlists.id, watchlistId), eq(watchlists.userId, userId)))
    .returning();

  if (result) {
    await syncWatchlistToJellyfin(result.serverId, result.id);
  }
  return result ?? null;
};

/**
 * Update a watchlist as admin (bypasses ownership check)
 */
export const updateWatchlistAsAdmin = async ({
  watchlistId,
  serverId,
  data,
}: {
  watchlistId: number;
  serverId: number;
  data: Partial<Pick<Watchlist, "isPromoted">>;
}): Promise<Watchlist | null> => {
  const [result] = await db
    .update(watchlists)
    .set({ ...data, updatedAt: new Date() })
    .where(
      and(eq(watchlists.id, watchlistId), eq(watchlists.serverId, serverId)),
    )
    .returning();

  return result ?? null;
};

/**
 * Get promoted watchlists for a server
 */
export type WatchlistWithItemCountSanitized = Omit<
  WatchlistWithItemCount,
  "searchVector"
>;

export const getPromotedWatchlists = async ({
  serverId,
}: {
  serverId: number;
}): Promise<WatchlistWithItemCountSanitized[]> => {
  const result = await db
    .select({
      watchlist: watchlists,
      itemCount: count(watchlistItems.id),
    })
    .from(watchlists)
    .leftJoin(watchlistItems, eq(watchlists.id, watchlistItems.watchlistId))
    .where(
      and(eq(watchlists.serverId, serverId), eq(watchlists.isPromoted, true)),
    )
    .groupBy(watchlists.id)
    .orderBy(desc(watchlists.createdAt));

  return result.map((r) => {
    const { searchVector: _, ...rest } = r.watchlist;
    return {
      ...rest,
      itemCount: Number(r.itemCount),
    };
  });
};

/**
 * Delete a watchlist
 */
export const deleteWatchlist = async ({
  watchlistId,
  userId,
}: {
  watchlistId: number;
  userId: string;
}): Promise<boolean> => {
  const result = await db
    .delete(watchlists)
    .where(and(eq(watchlists.id, watchlistId), eq(watchlists.userId, userId)))
    .returning();

  const deleted = result[0];
  if (deleted?.jellyfinPlaylistId) {
    await deleteJellyfinPlaylist(deleted.serverId, deleted.jellyfinPlaylistId);
  }

  return result.length > 0;
};

/**
 * Add an item to a watchlist
 */
export const addItemToWatchlist = async ({
  watchlistId,
  itemId,
  userId,
}: {
  watchlistId: number;
  itemId: string;
  userId: string;
}): Promise<WatchlistItem | null> => {
  // Verify user owns the watchlist
  const watchlist = await db.query.watchlists.findFirst({
    where: and(eq(watchlists.id, watchlistId), eq(watchlists.userId, userId)),
  });

  if (!watchlist) {
    return null;
  }

  // Check if item type is allowed (if type lock is set)
  if (watchlist.allowedItemType) {
    const item = await db.query.items.findFirst({
      where: and(eq(items.id, itemId), eq(items.serverId, watchlist.serverId)),
    });

    if (!item || item.type !== watchlist.allowedItemType) {
      return null;
    }
  }

  // Get max position
  const maxPositionResult = await db
    .select({
      maxPos: sql<number>`COALESCE(MAX(${watchlistItems.position}), -1)`,
    })
    .from(watchlistItems)
    .where(eq(watchlistItems.watchlistId, watchlistId));

  const nextPosition = (maxPositionResult[0]?.maxPos ?? -1) + 1;

  try {
    const [result] = await db
      .insert(watchlistItems)
      .values({
        watchlistId,
        itemId,
        serverId: watchlist.serverId,
        position: nextPosition,
      })
      .returning();

    await syncWatchlistToJellyfin(watchlist.serverId, watchlistId);
    return result;
  } catch {
    // Item already exists in watchlist (unique constraint)
    return null;
  }
};

/**
 * Remove an item from a watchlist
 */
export const removeItemFromWatchlist = async ({
  watchlistId,
  itemId,
  userId,
}: {
  watchlistId: number;
  itemId: string;
  userId: string;
}): Promise<boolean> => {
  // Verify user owns the watchlist
  const watchlist = await db.query.watchlists.findFirst({
    where: and(eq(watchlists.id, watchlistId), eq(watchlists.userId, userId)),
  });

  if (!watchlist) {
    return false;
  }

  const result = await db
    .delete(watchlistItems)
    .where(
      and(
        eq(watchlistItems.watchlistId, watchlistId),
        eq(watchlistItems.itemId, itemId),
      ),
    )
    .returning();

  if (result.length > 0) {
    await syncWatchlistToJellyfin(watchlist.serverId, watchlistId);
  }
  return result.length > 0;
};

/**
 * Reorder items in a watchlist
 */
export const reorderWatchlistItems = async ({
  watchlistId,
  userId,
  itemIds,
}: {
  watchlistId: number;
  userId: string;
  itemIds: string[];
}): Promise<boolean> => {
  // Verify user owns the watchlist
  const watchlist = await db.query.watchlists.findFirst({
    where: and(eq(watchlists.id, watchlistId), eq(watchlists.userId, userId)),
  });

  if (!watchlist) {
    return false;
  }

  // Update positions for all items
  for (let i = 0; i < itemIds.length; i++) {
    await db
      .update(watchlistItems)
      .set({ position: i })
      .where(
        and(
          eq(watchlistItems.watchlistId, watchlistId),
          eq(watchlistItems.itemId, itemIds[i]),
        ),
      );
  }

  await syncWatchlistToJellyfin(watchlist.serverId, watchlistId);
  return true;
};

/**
 * Deduplicate IDs preserving first-seen order; trims and drops empty values.
 */
export const dedupePreserveOrder = (ids: string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
};

/**
 * Partition candidate item IDs into ones valid for a watchlist (they exist in
 * `items` for the watchlist's server and satisfy `allowedItemType` when set)
 * and invalid ones. Pure — callers run the items query themselves.
 */
export const partitionWatchlistItemIds = <
  T extends { id: string; type: string | null },
>({
  candidateIds,
  fetchedItems,
  allowedItemType,
}: {
  candidateIds: string[];
  fetchedItems: T[];
  allowedItemType?: string | null;
}): { valid: string[]; invalid: string[] } => {
  const fetchedById = new Map(fetchedItems.map((item) => [item.id, item]));
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const id of candidateIds) {
    const item = fetchedById.get(id);
    if (!item || (allowedItemType && item.type !== allowedItemType)) {
      invalid.push(id);
    } else {
      valid.push(id);
    }
  }
  return { valid, invalid };
};

export type ReplaceWatchlistItemsResult =
  | { ok: true; replaced: number; skippedInvalid: string[] }
  | { ok: false; error: string };

/**
 * Atomically replace all items in a watchlist the user owns. An empty list
 * clears it; a list without a single valid ID is rejected. Existing rows are
 * deleted and re-inserted with sequential positions inside one transaction.
 * Pass `aiTaskId`/`markAi` when an AI task curated the list to stamp
 * provenance (`source: "ai"`, `aiGeneratedAt`, `aiTaskId`). Without an
 * `aiTaskId` the list stays with the task that created it.
 */
export const replaceWatchlistItems = async ({
  watchlistId,
  userId,
  itemIds,
  aiTaskId,
  markAi,
}: {
  watchlistId: number;
  userId: string;
  itemIds: string[];
  aiTaskId?: number | null;
  markAi?: boolean;
}): Promise<ReplaceWatchlistItemsResult> => {
  const watchlist = await db.query.watchlists.findFirst({
    where: and(eq(watchlists.id, watchlistId), eq(watchlists.userId, userId)),
  });

  if (!watchlist) {
    return { ok: false, error: "Watchlist not found or not owned by user" };
  }

  const deduped = dedupePreserveOrder(itemIds);

  const fetched =
    deduped.length > 0
      ? await db
          .select({ id: items.id, type: items.type })
          .from(items)
          .where(
            and(
              eq(items.serverId, watchlist.serverId),
              inArray(items.id, deduped),
            ),
          )
      : [];

  const { valid, invalid } = partitionWatchlistItemIds({
    candidateIds: deduped,
    fetchedItems: fetched,
    allowedItemType: watchlist.allowedItemType,
  });

  // Only an explicitly empty list clears the watchlist.
  if (itemIds.length > 0 && valid.length === 0) {
    return {
      ok: false,
      error:
        "None of the given item IDs can be used in this watchlist; it was left unchanged",
    };
  }

  const markAiGenerated = markAi === true || (aiTaskId ?? null) !== null;

  await db.transaction(async (tx) => {
    await tx
      .delete(watchlistItems)
      .where(eq(watchlistItems.watchlistId, watchlistId));

    if (valid.length > 0) {
      await tx.insert(watchlistItems).values(
        valid.map((itemId, index) => ({
          watchlistId,
          itemId,
          serverId: watchlist.serverId,
          position: index,
        })),
      );
    }

    await tx
      .update(watchlists)
      .set({
        updatedAt: new Date(),
        ...(markAiGenerated
          ? {
              source: "ai",
              aiGeneratedAt: new Date(),
              ...(aiTaskId != null ? { aiTaskId } : {}),
            }
          : {}),
      })
      .where(eq(watchlists.id, watchlistId));
  });

  await syncWatchlistToJellyfin(watchlist.serverId, watchlistId);
  return { ok: true, replaced: valid.length, skippedInvalid: invalid };
};

/**
 * Check if an item is in any of the user's watchlists
 */
export const getWatchlistsContainingItem = async ({
  serverId,
  userId,
  itemId,
}: {
  serverId: number;
  userId: string;
  itemId: string;
}): Promise<Watchlist[]> => {
  const result = await db
    .select({ watchlist: watchlists })
    .from(watchlists)
    .innerJoin(watchlistItems, eq(watchlists.id, watchlistItems.watchlistId))
    .where(
      and(
        eq(watchlists.serverId, serverId),
        eq(watchlists.userId, userId),
        eq(watchlistItems.itemId, itemId),
      ),
    );

  return result.map((r) => r.watchlist);
};

/**
 * Get user's own watchlists only (for adding items)
 */
export const getUserOwnWatchlists = async ({
  serverId,
  userId,
}: {
  serverId: number;
  userId: string;
}): Promise<WatchlistWithItemCount[]> => {
  const result = await db
    .select({
      watchlist: watchlists,
      itemCount: count(watchlistItems.id),
    })
    .from(watchlists)
    .leftJoin(watchlistItems, eq(watchlists.id, watchlistItems.watchlistId))
    .where(
      and(eq(watchlists.serverId, serverId), eq(watchlists.userId, userId)),
    )
    .groupBy(watchlists.id)
    .orderBy(desc(watchlists.createdAt));

  return result.map((r) => ({
    ...r.watchlist,
    itemCount: Number(r.itemCount),
  }));
};
