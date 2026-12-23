import type { NextRequest } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getMyRecentTaskRuns } from "@/lib/db/ai-tasks";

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
 * GET /api/servers/[serverId]/ai-tasks/my-runs?limit=20
 * The authenticated user's recent task runs across all tasks (web UI
 * and Jellyfin plugin).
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

  const limitParam = request.nextUrl.searchParams.get("limit");
  const parsedLimit = limitParam ? Number(limitParam) : 20;
  const limit =
    Number.isInteger(parsedLimit) && parsedLimit > 0
      ? Math.min(parsedLimit, 100)
      : 20;

  const runs = await getMyRecentTaskRuns({
    serverId,
    userId: session.id,
    limit,
  });

  return jsonResponse({ data: runs });
}
