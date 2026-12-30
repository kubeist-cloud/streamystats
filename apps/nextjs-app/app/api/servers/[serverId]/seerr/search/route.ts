import type { NextRequest } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getServerWithSecrets } from "@/lib/db/server";
import { createSeerrClient } from "@/lib/seerr/client";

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
 * GET /api/servers/[serverId]/seerr/search?query=...&page=...
 * Search Seerr for movies/shows (authenticated users).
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

  const query = request.nextUrl.searchParams.get("query")?.trim();
  if (!query) {
    return jsonResponse({ error: "query parameter is required" }, 400);
  }
  const pageParam = request.nextUrl.searchParams.get("page");
  const page = pageParam ? Number.parseInt(pageParam, 10) : 1;
  if (!Number.isInteger(page) || page < 1) {
    return jsonResponse({ error: "page must be a positive integer" }, 400);
  }

  const server = await getServerWithSecrets({ serverId });
  if (!server) return jsonResponse({ error: "Server not found" }, 404);

  const baseUrl = server.seerrInternalUrl ?? server.seerrUrl;
  if (!server.seerrEnabled || !baseUrl || !server.seerrApiKey) {
    return jsonResponse(
      { error: "Seerr integration is not enabled for this server" },
      400,
    );
  }

  const client = createSeerrClient({
    baseUrl,
    publicUrl: server.seerrUrl,
    apiKey: server.seerrApiKey,
  });
  const result = await client.searchMedia({ query, page });

  if (!result.ok) {
    return jsonResponse({ error: result.error }, 502);
  }
  return jsonResponse({
    data: { results: result.results, totalResults: result.totalResults, page },
  });
}
