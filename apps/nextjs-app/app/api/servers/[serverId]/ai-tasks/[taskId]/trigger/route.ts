import type { NextRequest } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import {
  getAiTaskById,
  getLastManualUserRunAt,
  getTasksVisibleToUser,
  MANUAL_USER_COOLDOWN_MS,
} from "@/lib/db/ai-tasks";
import { postToJobServer } from "@/lib/job-server";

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
 * POST /api/servers/[serverId]/ai-tasks/[taskId]/trigger
 * Admins may trigger for all targeted users, a specific `userId`, or only
 * themselves with `self: true`.
 * Regular users may trigger for themselves only when the task targets
 * them and they're opted in, rate-limited to once per hour.
 */
export async function POST(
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
  if (!task.enabled) {
    return jsonResponse({ error: "Task is disabled" }, 400);
  }

  let body: Record<string, unknown> = {};
  try {
    body = await request.json();
  } catch {
    // Empty body is fine - defaults apply.
  }

  if (session.isAdmin) {
    const onlyUserId =
      body.self === true
        ? session.id
        : typeof body.userId === "string" && body.userId.length > 0
          ? body.userId
          : undefined;

    const result = await postToJobServer("/api/jobs/ai-tasks/trigger", {
      taskId,
      serverId,
      trigger: "manual_admin",
      ...(onlyUserId ? { userId: onlyUserId } : {}),
    });

    if (!result.ok) {
      return jsonResponse(
        { error: "Job server unreachable or refused the trigger" },
        result.status === 502 ? 502 : 500,
      );
    }
    return jsonResponse({ data: result.data });
  }

  // Non-admin: must be a targeted, opted-in user triggering for self.
  const visible = await getTasksVisibleToUser({
    serverId,
    userId: session.id,
  });
  const mine = visible.find((v) => v.task.id === taskId);
  if (!mine) {
    return jsonResponse(
      { error: "Task not found or not available for you" },
      404,
    );
  }
  if (!mine.optedIn) {
    return jsonResponse(
      { error: "You must be opted in to run this task" },
      403,
    );
  }

  const lastRun = await getLastManualUserRunAt({
    taskId,
    userId: session.id,
  });
  if (lastRun && Date.now() - lastRun.getTime() < MANUAL_USER_COOLDOWN_MS) {
    const retryAfterSeconds = Math.ceil(
      (MANUAL_USER_COOLDOWN_MS - (Date.now() - lastRun.getTime())) / 1000,
    );
    return jsonResponse(
      { error: "You can only run this task once per hour", retryAfterSeconds },
      429,
    );
  }

  const result = await postToJobServer("/api/jobs/ai-tasks/trigger", {
    taskId,
    serverId,
    trigger: "manual_user",
    userId: session.id,
  });

  if (!result.ok) {
    return jsonResponse(
      { error: "Job server unreachable or refused the trigger" },
      result.status === 502 ? 502 : 500,
    );
  }
  // Eligible, so nothing queued means a run of this hour is still waiting.
  const queued = (result.data as { queuedCount?: number } | null)?.queuedCount;
  if (queued === 0) {
    return jsonResponse(
      { error: "You can only run this task once per hour" },
      429,
    );
  }
  return jsonResponse({ data: result.data });
}
