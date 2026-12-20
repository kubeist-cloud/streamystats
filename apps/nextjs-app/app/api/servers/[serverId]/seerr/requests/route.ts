import type { NextRequest } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getServerWithSecrets } from "@/lib/db/server";
import { createSeerrClient, type SeerrClient } from "@/lib/seerr/client";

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
 * Load the Seerr client + resolve the authenticated user's Seerr account.
 * Returns `{ client, seerrUser }` or an error Response.
 */
async function getSeerrContext(
  serverId: number,
  session: { id: string; name: string },
): Promise<
  { client: SeerrClient; seerrUser: { id: number } } | { error: Response }
> {
  const server = await getServerWithSecrets({ serverId });
  if (!server)
    return { error: jsonResponse({ error: "Server not found" }, 404) };

  const baseUrl = server.seerrInternalUrl ?? server.seerrUrl;
  if (!server.seerrEnabled || !baseUrl || !server.seerrApiKey) {
    return {
      error: jsonResponse(
        { error: "Seerr integration is not enabled for this server" },
        400,
      ),
    };
  }

  const client = createSeerrClient({
    baseUrl,
    publicUrl: server.seerrUrl,
    apiKey: server.seerrApiKey,
  });

  const seerrUser = await client.resolveSeerrUser({
    jellyfinUserId: session.id,
    jellyfinUsername: session.name,
  });
  if (!seerrUser) {
    return {
      error: jsonResponse(
        { error: "No Seerr account is linked to your Jellyfin user" },
        404,
      ),
    };
  }

  return { client, seerrUser };
}

/**
 * GET /api/servers/[serverId]/seerr/requests?take=...&filter=...
 * The authenticated user's own Seerr requests.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ serverId: string }> },
) {
  const { serverId: raw } = await params;
  const auth = await requireAuth(request, raw);
  if (auth.error) return auth.error;

  const serverId = parseId(raw);
  if (serverId === null)
    return jsonResponse({ error: "Invalid server ID" }, 400);

  const takeParam = request.nextUrl.searchParams.get("take");
  const take = takeParam ? Number.parseInt(takeParam, 10) : 20;
  const filter = request.nextUrl.searchParams.get("filter") ?? "all";
  if (!Number.isInteger(take) || take < 1 || take > 100) {
    return jsonResponse(
      { error: "take must be an integer between 1 and 100" },
      400,
    );
  }

  const ctx = await getSeerrContext(serverId, auth.session);
  if ("error" in ctx) return ctx.error;

  const result = await ctx.client.getUserRequests({
    seerrUserId: ctx.seerrUser.id,
    take,
    filter,
  });
  if (!result.ok) {
    return jsonResponse({ error: result.error }, 502);
  }
  return jsonResponse({
    data: { requests: result.results, totalResults: result.totalResults },
  });
}

/**
 * POST /api/servers/[serverId]/seerr/requests
 * Submit a media request on Seerr as the authenticated user.
 * Body: { mediaType: "movie"|"tv", mediaId: number, seasons?: number[], is4k?: boolean }
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ serverId: string }> },
) {
  const { serverId: raw } = await params;
  const auth = await requireAuth(request, raw);
  if (auth.error) return auth.error;

  const serverId = parseId(raw);
  if (serverId === null)
    return jsonResponse({ error: "Invalid server ID" }, 400);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }
  if (!body || typeof body !== "object") {
    return jsonResponse({ error: "Request body must be an object" }, 400);
  }

  const { mediaType, mediaId, seasons, is4k } = body as Record<string, unknown>;

  if (mediaType !== "movie" && mediaType !== "tv") {
    return jsonResponse({ error: 'mediaType must be "movie" or "tv"' }, 400);
  }
  if (!Number.isInteger(mediaId) || (mediaId as number) <= 0) {
    return jsonResponse({ error: "mediaId must be a positive integer" }, 400);
  }
  if (
    seasons !== undefined &&
    (!Array.isArray(seasons) ||
      !seasons.every((s) => Number.isInteger(s) && s >= 0))
  ) {
    return jsonResponse(
      { error: "seasons must be an array of season numbers" },
      400,
    );
  }

  const ctx = await getSeerrContext(serverId, auth.session);
  if ("error" in ctx) return ctx.error;

  const result = await ctx.client.requestMediaAsUser({
    seerrUserId: ctx.seerrUser.id,
    mediaType,
    mediaId: mediaId as number,
    seasons: seasons as number[] | undefined,
    is4k: is4k === true,
  });

  if (!result.ok) {
    return jsonResponse({ error: result.error }, result.status || 502);
  }
  return jsonResponse({ data: { request: result.data.request } }, 201);
}
