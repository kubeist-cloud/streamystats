import type { NextRequest } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { syncUserWatchlistsToJellyfin } from "@/lib/jellyfin/playlist-sync";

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
 * POST /api/servers/[serverId]/watchlists/sync-jellyfin
 * Mirrors the caller's watchlists (all watchlists for admins) into native
 * Jellyfin playlists — creates missing ones, refreshes items and metadata,
 * and recreates playlists that were deleted on the Jellyfin side.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ serverId: string }> },
) {
  const { serverId: raw } = await params;
  const auth = await requireAuth(request, raw);
  if (auth.error) return auth.error;
  const { session } = auth;

  const serverId = parseId(raw);
  if (serverId === null) {
    return jsonResponse({ error: "Invalid server ID" }, 400);
  }

  const result = await syncUserWatchlistsToJellyfin(
    serverId,
    session.isAdmin ? undefined : session.id,
  );
  return jsonResponse({ data: result });
}
