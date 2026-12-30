import type { NextRequest } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getAiTaskById, getTaskRuns } from "@/lib/db/ai-tasks";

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

type Params = { serverId: string; taskId: string };

/**
 * GET /api/servers/[serverId]/ai-tasks/[taskId]/runs?limit=50
 * Admins see all runs for the task; regular users see only their own.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<Params> },
) {
  const { serverId: rawServer, taskId: rawTask } = await params;
  const auth = await requireAuth(request, rawServer);
  if (auth.error) return auth.error;
  const { session } = auth;

  const serverId = parseId(rawServer);
  const taskId = parseId(rawTask);
  if (serverId === null || taskId === null) {
    return jsonResponse({ error: "Invalid ID" }, 400);
  }

  const task = await getAiTaskById({ taskId, serverId });
  if (!task) return jsonResponse({ error: "Task not found" }, 404);

  const limitParam = request.nextUrl.searchParams.get("limit");
  const parsedLimit = limitParam ? Number(limitParam) : 50;
  const limit =
    Number.isInteger(parsedLimit) && parsedLimit > 0
      ? Math.min(parsedLimit, 200)
      : 50;

  const runs = await getTaskRuns({
    taskId,
    serverId,
    userId: session.isAdmin ? undefined : session.id,
    limit,
  });

  return jsonResponse({ data: runs });
}
