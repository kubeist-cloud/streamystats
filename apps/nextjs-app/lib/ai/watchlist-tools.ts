import "server-only";

import {
  db,
  items,
  type Watchlist,
  watchlistItems,
  watchlists,
} from "@streamystats/database";
import { tool } from "ai";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  createWatchlist as createWatchlistDb,
  dedupePreserveOrder,
  deleteWatchlist as deleteWatchlistDb,
  getWatchlistsForUser,
  getWatchlistWithItems,
  partitionWatchlistItemIds,
  replaceWatchlistItems as replaceWatchlistItemsDb,
  updateWatchlist as updateWatchlistDb,
} from "@/lib/db/watchlists";
import { syncWatchlistToJellyfin } from "@/lib/jellyfin/playlist-sync";

const ALLOWED_ITEM_TYPES = ["Movie", "Series", "Episode", "Season"] as const;
const SORT_ORDERS = ["custom", "name", "dateAdded", "releaseDate"] as const;

const watchlistRefSchema = z.object({
  watchlistId: z
    .number()
    .int()
    .optional()
    .describe("ID of the watchlist (preferred when known)"),
  name: z
    .string()
    .optional()
    .describe("Watchlist name to look up when no ID is known"),
});

const NOT_THIS_TASK =
  "This watchlist was not created by this automation, so it must stay as it is. Create a separate watchlist with createWatchlist instead.";

/**
 * Resolve a watchlist ref (id or name) to a watchlist row the user can see.
 * Names are not unique: the user's own list wins over a public one, and the
 * running task's list over the user's other lists.
 */
export const resolveWatchlistRef = async ({
  serverId,
  userId,
  watchlistId,
  name,
  aiTaskId,
}: {
  serverId: number;
  userId: string;
  watchlistId?: number;
  name?: string;
  aiTaskId?: number | null;
}): Promise<Watchlist | null> => {
  if (watchlistId !== undefined) {
    const watchlist = await db.query.watchlists.findFirst({
      where: and(
        eq(watchlists.id, watchlistId),
        eq(watchlists.serverId, serverId),
      ),
    });
    // Visible if owned or public — mutations re-check ownership.
    if (!watchlist || (watchlist.userId !== userId && !watchlist.isPublic)) {
      return null;
    }
    return watchlist;
  }

  if (name && name.trim() !== "") {
    const candidate = await db.query.watchlists.findFirst({
      where: and(
        eq(watchlists.serverId, serverId),
        eq(watchlists.name, name.trim()),
        or(eq(watchlists.userId, userId), eq(watchlists.isPublic, true)),
      ),
      orderBy: [
        desc(eq(watchlists.userId, userId)),
        ...(aiTaskId != null
          ? [desc(sql`${watchlists.aiTaskId} IS NOT DISTINCT FROM ${aiTaskId}`)]
          : []),
        desc(watchlists.updatedAt),
      ],
    });
    if (candidate && (candidate.userId === userId || candidate.isPublic)) {
      return candidate;
    }
  }

  return null;
};

export const summarizeWatchlist = (
  watchlist: Watchlist & { itemCount?: number },
  userId: string,
  aiTaskId?: number | null,
) => ({
  id: watchlist.id,
  name: watchlist.name,
  description: watchlist.description,
  itemCount: watchlist.itemCount,
  isPublic: watchlist.isPublic,
  allowedItemType: watchlist.allowedItemType,
  source: watchlist.source,
  aiGeneratedAt: watchlist.aiGeneratedAt,
  isOwner: watchlist.userId === userId,
  ...(aiTaskId != null
    ? {
        managedByThisTask:
          watchlist.userId === userId && watchlist.aiTaskId === aiTaskId,
      }
    : {}),
  updatedAt: watchlist.updatedAt,
});

const getOwnedWatchlist = async ({
  serverId,
  userId,
  watchlistId,
}: {
  serverId: number;
  userId: string;
  watchlistId: number;
}): Promise<Watchlist | null> => {
  const watchlist = await db.query.watchlists.findFirst({
    where: and(
      eq(watchlists.id, watchlistId),
      eq(watchlists.serverId, serverId),
      eq(watchlists.userId, userId),
    ),
  });
  return watchlist ?? null;
};

/**
 * Fetch which of the candidate item IDs exist on the watchlist's server and
 * satisfy the watchlist's `allowedItemType` lock.
 */
export const validateItemIdsForWatchlist = async ({
  watchlist,
  itemIds,
}: {
  watchlist: Watchlist;
  itemIds: string[];
}): Promise<{ valid: string[]; skipped: string[] }> => {
  const deduped = dedupePreserveOrder(itemIds);
  if (deduped.length === 0) return { valid: [], skipped: [] };

  const fetched = await db
    .select({ id: items.id, type: items.type })
    .from(items)
    .where(
      and(eq(items.serverId, watchlist.serverId), inArray(items.id, deduped)),
    );

  const { valid, invalid } = partitionWatchlistItemIds({
    candidateIds: deduped,
    fetchedItems: fetched,
    allowedItemType: watchlist.allowedItemType,
  });
  return { valid, skipped: invalid };
};

export function createWatchlistTools({
  serverId,
  userId,
  aiTaskId,
}: {
  serverId: number;
  userId: string;
  aiTaskId?: number | null;
}) {
  const aiProvenance = {
    source: "ai",
    aiTaskId: aiTaskId ?? null,
    aiGeneratedAt: new Date(),
  };

  // A scheduled task runs unattended for many users: it may only change lists
  // it created, never a user's list that happens to have the same name.
  const isOffLimits = (watchlist: Watchlist) =>
    aiTaskId != null && watchlist.aiTaskId !== aiTaskId;

  return {
    listUserWatchlists: tool({
      description:
        "List the current user's watchlists plus public watchlists shared by others. Returns id, name, itemCount, isPublic, source ('ai' = AI curated) and ownership. In a scheduled task, managedByThisTask marks the lists this task created; only those can be changed.",
      inputSchema: z.object({}),
      execute: async () => {
        const lists = await getWatchlistsForUser({ serverId, userId });
        return {
          watchlists: lists.map((w) => summarizeWatchlist(w, userId, aiTaskId)),
          message: `Found ${lists.length} watchlist${
            lists.length === 1 ? "" : "s"
          }`,
        };
      },
    }),

    getWatchlistItems: tool({
      description:
        "Get the items in a watchlist (by watchlistId or name). Returns ordered items with their item IDs (use item:// links to reference them).",
      inputSchema: watchlistRefSchema,
      execute: async ({ watchlistId, name }) => {
        if (watchlistId === undefined && !name) {
          return {
            items: [],
            message: "Provide either watchlistId or name",
          };
        }
        const watchlist = await resolveWatchlistRef({
          serverId,
          userId,
          watchlistId,
          name,
          aiTaskId,
        });
        if (!watchlist) {
          return {
            items: [],
            message: `Watchlist ${watchlistId ?? `"${name}"`} not found or not visible`,
          };
        }
        const withItems = await getWatchlistWithItems({
          watchlistId: watchlist.id,
          userId,
        });
        const list = withItems?.items ?? [];
        return {
          watchlist: summarizeWatchlist(watchlist, userId),
          items: list.map((wi) => ({
            id: wi.item.id,
            name: wi.item.name,
            type: wi.item.type,
            year: wi.item.productionYear,
            rating: wi.item.communityRating,
            position: wi.position,
          })),
          message: `Watchlist "${watchlist.name}" has ${list.length} item${
            list.length === 1 ? "" : "s"
          }`,
        };
      },
    }),

    createWatchlist: tool({
      description:
        "Create a new watchlist for the user (marked as AI curated). Optionally seed it with itemIds from library search results.",
      inputSchema: z.object({
        name: z.string().min(1).describe("Watchlist name"),
        description: z.string().optional().describe("Short description"),
        isPublic: z
          .boolean()
          .optional()
          .default(false)
          .describe("Share the watchlist with other users"),
        allowedItemType: z
          .enum(ALLOWED_ITEM_TYPES)
          .optional()
          .describe("Restrict the list to one item type"),
        itemIds: z
          .array(z.string())
          .optional()
          .describe("Initial library item IDs to add"),
      }),
      execute: async ({
        name,
        description,
        isPublic,
        allowedItemType,
        itemIds,
      }) => {
        const watchlist = await createWatchlistDb({
          serverId,
          userId,
          name: name.trim(),
          description: description ?? null,
          isPublic: isPublic ?? false,
          allowedItemType: allowedItemType ?? null,
          ...aiProvenance,
        });

        let added = 0;
        let skipped: string[] = [];
        if (itemIds && itemIds.length > 0) {
          const { valid, skipped: bad } = await validateItemIdsForWatchlist({
            watchlist,
            itemIds,
          });
          skipped = bad;
          if (valid.length > 0) {
            await db.insert(watchlistItems).values(
              valid.map((itemId, index) => ({
                watchlistId: watchlist.id,
                itemId,
                serverId: watchlist.serverId,
                position: index,
              })),
            );
            added = valid.length;
            await syncWatchlistToJellyfin(serverId, watchlist.id);
          }
        }

        return {
          watchlist: summarizeWatchlist(
            { ...watchlist, itemCount: added },
            userId,
          ),
          added,
          skipped,
          message: `Created watchlist "${watchlist.name}" ([${watchlist.name}](watchlist://${watchlist.id}))${
            added > 0 ? ` with ${added} items` : ""
          }${skipped.length > 0 ? ` (${skipped.length} invalid IDs skipped)` : ""}`,
        };
      },
    }),

    updateWatchlist: tool({
      description:
        "Update name, description, visibility or default sort order on a watchlist the user owns.",
      inputSchema: watchlistRefSchema.extend({
        newName: z.string().min(1).optional(),
        description: z.string().nullable().optional(),
        isPublic: z.boolean().optional(),
        defaultSortOrder: z.enum(SORT_ORDERS).optional(),
      }),
      execute: async ({
        watchlistId,
        name,
        newName,
        description,
        isPublic,
        defaultSortOrder,
      }) => {
        const watchlist = await resolveWatchlistRef({
          serverId,
          userId,
          watchlistId,
          name,
          aiTaskId,
        });
        if (!watchlist) {
          return { message: "Watchlist not found" };
        }
        if (isOffLimits(watchlist)) {
          return { message: NOT_THIS_TASK };
        }

        const updates: Parameters<typeof updateWatchlistDb>[0]["data"] = {};
        if (newName !== undefined) updates.name = newName.trim();
        if (description !== undefined) updates.description = description;
        if (isPublic !== undefined) updates.isPublic = isPublic;
        if (defaultSortOrder !== undefined)
          updates.defaultSortOrder = defaultSortOrder;

        if (Object.keys(updates).length === 0) {
          return { message: "No changes provided" };
        }

        const updated = await updateWatchlistDb({
          watchlistId: watchlist.id,
          userId,
          data: updates,
        });
        if (!updated) {
          return { message: "You can only update watchlists you own" };
        }
        return {
          watchlist: summarizeWatchlist(updated, userId),
          message: `Updated watchlist "${updated.name}"`,
        };
      },
    }),

    addItemsToWatchlist: tool({
      description:
        "Add one or more library items to a watchlist the user owns. Validates item IDs against the library; returns which were added and which were skipped.",
      inputSchema: watchlistRefSchema.extend({
        itemIds: z.array(z.string()).min(1).describe("Library item IDs to add"),
      }),
      execute: async ({ watchlistId, name, itemIds }) => {
        const watchlist = await resolveWatchlistRef({
          serverId,
          userId,
          watchlistId,
          name,
          aiTaskId,
        });
        if (!watchlist) {
          return { added: 0, skipped: itemIds, message: "Watchlist not found" };
        }
        if (watchlist.userId !== userId) {
          return {
            added: 0,
            skipped: itemIds,
            message: "You can only modify watchlists you own",
          };
        }
        if (isOffLimits(watchlist)) {
          return { added: 0, skipped: itemIds, message: NOT_THIS_TASK };
        }

        const { valid, skipped } = await validateItemIdsForWatchlist({
          watchlist,
          itemIds,
        });

        const existing = await db
          .select({ itemId: watchlistItems.itemId })
          .from(watchlistItems)
          .where(
            and(
              eq(watchlistItems.watchlistId, watchlist.id),
              inArray(watchlistItems.itemId, valid.length ? valid : [""]),
            ),
          );
        const alreadyIn = new Set(existing.map((e) => e.itemId));
        const toAdd = valid.filter((id) => !alreadyIn.has(id));
        const skippedAll = [
          ...skipped,
          ...valid.filter((id) => alreadyIn.has(id)),
        ];

        if (toAdd.length > 0) {
          const [maxPositionRow] = await db
            .select({
              maxPos: sql<number>`COALESCE(MAX(${watchlistItems.position}), -1)`,
            })
            .from(watchlistItems)
            .where(eq(watchlistItems.watchlistId, watchlist.id));
          const nextPosition = (maxPositionRow?.maxPos ?? -1) + 1;

          await db.insert(watchlistItems).values(
            toAdd.map((itemId, index) => ({
              watchlistId: watchlist.id,
              itemId,
              serverId: watchlist.serverId,
              position: nextPosition + index,
            })),
          );
          await db
            .update(watchlists)
            .set({ updatedAt: new Date() })
            .where(eq(watchlists.id, watchlist.id));
          await syncWatchlistToJellyfin(serverId, watchlist.id);
        }

        return {
          added: toAdd.length,
          skipped: skippedAll,
          message: `Added ${toAdd.length} item${
            toAdd.length === 1 ? "" : "s"
          } to "${watchlist.name}"${
            skippedAll.length > 0
              ? ` (${skippedAll.length} skipped: not found, wrong type, or already in list)`
              : ""
          }`,
        };
      },
    }),

    removeItemsFromWatchlist: tool({
      description: "Remove one or more items from a watchlist the user owns.",
      inputSchema: watchlistRefSchema.extend({
        itemIds: z
          .array(z.string())
          .min(1)
          .describe("Library item IDs to remove"),
      }),
      execute: async ({ watchlistId, name, itemIds }) => {
        const watchlist = await resolveWatchlistRef({
          serverId,
          userId,
          watchlistId,
          name,
          aiTaskId,
        });
        if (!watchlist) {
          return {
            removed: 0,
            message: "Watchlist not found",
          };
        }
        if (watchlist.userId !== userId) {
          return {
            removed: 0,
            message: "You can only modify watchlists you own",
          };
        }
        if (isOffLimits(watchlist)) {
          return { removed: 0, message: NOT_THIS_TASK };
        }

        const deduped = dedupePreserveOrder(itemIds);
        const removed = await db
          .delete(watchlistItems)
          .where(
            and(
              eq(watchlistItems.watchlistId, watchlist.id),
              inArray(watchlistItems.itemId, deduped.length ? deduped : [""]),
            ),
          )
          .returning();

        if (removed.length > 0) {
          await db
            .update(watchlists)
            .set({ updatedAt: new Date() })
            .where(eq(watchlists.id, watchlist.id));
          await syncWatchlistToJellyfin(serverId, watchlist.id);
        }

        return {
          removed: removed.length,
          message: `Removed ${removed.length} item${
            removed.length === 1 ? "" : "s"
          } from "${watchlist.name}"`,
        };
      },
    }),

    replaceWatchlistItems: tool({
      description:
        "Atomically replace ALL items in a watchlist the user owns with a new ordered set of item IDs. Ideal for weekly/rotating AI-curated lists. Invalid IDs are skipped, the rest keep the given order.",
      inputSchema: watchlistRefSchema.extend({
        itemIds: z
          .array(z.string())
          .describe("Full ordered set of library item IDs for the watchlist"),
      }),
      execute: async ({ watchlistId, name, itemIds }) => {
        const watchlist = await resolveWatchlistRef({
          serverId,
          userId,
          watchlistId,
          name,
          aiTaskId,
        });
        if (!watchlist) {
          return { ok: false, message: "Watchlist not found" };
        }
        if (watchlist.userId !== userId) {
          return {
            ok: false,
            message: "You can only modify watchlists you own",
          };
        }
        if (isOffLimits(watchlist)) {
          return { ok: false, message: NOT_THIS_TASK };
        }

        const result = await replaceWatchlistItemsDb({
          watchlistId: watchlist.id,
          userId,
          itemIds,
          aiTaskId: aiTaskId ?? null,
          markAi: true,
        });

        if (!result.ok) {
          return { ok: false, message: result.error };
        }
        return {
          ok: true,
          replaced: result.replaced,
          skipped: result.skippedInvalid,
          message: `Replaced "${watchlist.name}" contents with ${result.replaced} items${
            result.skippedInvalid.length > 0
              ? ` (${result.skippedInvalid.length} invalid IDs skipped)`
              : ""
          }`,
        };
      },
    }),

    deleteWatchlist: tool({
      description:
        "Delete a watchlist the user owns entirely (including all items).",
      inputSchema: z.object({
        watchlistId: z.number().int().describe("ID of the watchlist to delete"),
      }),
      execute: async ({ watchlistId }) => {
        const watchlist = await getOwnedWatchlist({
          serverId,
          userId,
          watchlistId,
        });
        if (!watchlist) {
          return {
            deleted: false,
            message: "Watchlist not found or you do not own it",
          };
        }
        if (isOffLimits(watchlist)) {
          return { deleted: false, message: NOT_THIS_TASK };
        }

        const deleted = await deleteWatchlistDb({ watchlistId, userId });
        return {
          deleted,
          message: deleted
            ? `Deleted watchlist "${watchlist.name}"`
            : "Failed to delete watchlist",
        };
      },
    }),
  };
}
