import type { NextRequest } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { isValidCronExpression } from "@/lib/cron";
import {
  type AiTaskInput,
  type AiTaskTargetType,
  deleteAiTask,
  getAiTaskById,
  getTasksVisibleToUser,
  updateAiTask,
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

const TARGET_TYPES = new Set<AiTaskTargetType>([
  "all_users",
  "authentik_group",
  "specific_users",
]);

const TOOL_GROUPS = new Set([
  "library",
  "recommendations",
  "watchlists",
  "seerr_search",
  "seerr_request",
]);

function parsePatchInput(body: Record<string, unknown>): {
  input?: Partial<AiTaskInput>;
  error?: string;
} {
  const input: Partial<AiTaskInput> = {};

  if (body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim()) {
      return { error: "name must be a non-empty string" };
    }
    input.name = body.name.trim();
  }
  if (body.description !== undefined) {
    input.description =
      typeof body.description === "string" ? body.description : null;
  }
  if (body.prompt !== undefined) {
    if (typeof body.prompt !== "string" || !body.prompt.trim()) {
      return { error: "prompt must be a non-empty string" };
    }
    input.prompt = body.prompt.trim();
  }
  if (body.cronExpression !== undefined) {
    if (
      typeof body.cronExpression !== "string" ||
      !isValidCronExpression(body.cronExpression)
    ) {
      return { error: "cronExpression must be a valid 5-field cron" };
    }
    input.cronExpression = body.cronExpression.trim();
  }
  if (body.timezone !== undefined) {
    input.timezone =
      typeof body.timezone === "string" && body.timezone.length > 0
        ? body.timezone
        : null;
  }
  if (body.enabled !== undefined) {
    input.enabled = Boolean(body.enabled);
  }
  if (body.targetType !== undefined) {
    if (!TARGET_TYPES.has(body.targetType as AiTaskTargetType)) {
      return { error: "Invalid targetType" };
    }
    input.targetType = body.targetType as AiTaskTargetType;
  }
  if (body.targetGroupName !== undefined) {
    input.targetGroupName =
      typeof body.targetGroupName === "string" ? body.targetGroupName : null;
  }
  if (body.targetUserIds !== undefined) {
    input.targetUserIds = Array.isArray(body.targetUserIds)
      ? body.targetUserIds.filter((id): id is string => typeof id === "string")
      : [];
  }
  if (body.optInByDefault !== undefined) {
    input.optInByDefault = Boolean(body.optInByDefault);
  }
  if (body.allowedToolGroups !== undefined) {
    if (!Array.isArray(body.allowedToolGroups)) {
      return { error: "allowedToolGroups must be an array" };
    }
    input.allowedToolGroups = body.allowedToolGroups.filter(
      (g): g is string => typeof g === "string" && TOOL_GROUPS.has(g),
    );
  }
  if (body.aiProviderOverrideId !== undefined) {
    input.aiProviderOverrideId =
      typeof body.aiProviderOverrideId === "number"
        ? body.aiProviderOverrideId
        : null;
  }
  if (body.maxSteps !== undefined) {
    const n = Number(body.maxSteps);
    if (!Number.isInteger(n) || n < 1 || n > 30) {
      return { error: "maxSteps must be an integer between 1 and 30" };
    }
    input.maxSteps = n;
  }
  if (body.maxSeerrRequests !== undefined) {
    const n = Number(body.maxSeerrRequests);
    if (!Number.isInteger(n) || n < 0 || n > 20) {
      return {
        error: "maxSeerrRequests must be an integer between 0 and 20",
      };
    }
    input.maxSeerrRequests = n;
  }

  return { input };
}

type Params = { serverId: string; taskId: string };

/**
 * GET /api/servers/[serverId]/ai-tasks/[taskId]
 * Admins can read every task, other users only the ones that target them.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<Params> },
) {
  const { serverId: rawServer, taskId: rawTask } = await params;
  const auth = await requireAuth(request, rawServer);
  if (auth.error) return auth.error;

  const serverId = parseId(rawServer);
  const taskId = parseId(rawTask);
  if (serverId === null || taskId === null) {
    return jsonResponse({ error: "Invalid ID" }, 400);
  }

  const task = auth.session.isAdmin
    ? await getAiTaskById({ taskId, serverId })
    : (await getTasksVisibleToUser({ serverId, userId: auth.session.id })).find(
        (visible) => visible.task.id === taskId,
      )?.task;
  if (!task) return jsonResponse({ error: "Task not found" }, 404);

  return jsonResponse({ data: task });
}

/**
 * PATCH /api/servers/[serverId]/ai-tasks/[taskId]
 * Update a scheduled AI task (admin only).
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<Params> },
) {
  const { serverId: rawServer, taskId: rawTask } = await params;
  const auth = await requireAuth(request, rawServer);
  if (auth.error) return auth.error;
  const { session } = auth;

  if (!session.isAdmin) {
    return jsonResponse({ error: "Forbidden" }, 403);
  }

  const serverId = parseId(rawServer);
  const taskId = parseId(rawTask);
  if (serverId === null || taskId === null) {
    return jsonResponse({ error: "Invalid ID" }, 400);
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const { input, error } = parsePatchInput(body);
  if (!input) return jsonResponse({ error }, 400);

  const task = await updateAiTask({ taskId, serverId, input });
  if (!task) return jsonResponse({ error: "Task not found" }, 404);

  // Schedule/targeting may have changed - re-sync pg-boss schedules.
  await postToJobServer("/api/jobs/ai-tasks/sync-schedules", {});

  return jsonResponse({ data: task });
}

/**
 * DELETE /api/servers/[serverId]/ai-tasks/[taskId]
 * Delete a scheduled AI task (admin only).
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<Params> },
) {
  const { serverId: rawServer, taskId: rawTask } = await params;
  const auth = await requireAuth(request, rawServer);
  if (auth.error) return auth.error;
  const { session } = auth;

  if (!session.isAdmin) {
    return jsonResponse({ error: "Forbidden" }, 403);
  }

  const serverId = parseId(rawServer);
  const taskId = parseId(rawTask);
  if (serverId === null || taskId === null) {
    return jsonResponse({ error: "Invalid ID" }, 400);
  }

  const deleted = await deleteAiTask({ taskId, serverId });
  if (!deleted) return jsonResponse({ error: "Task not found" }, 404);

  await postToJobServer("/api/jobs/ai-tasks/sync-schedules", {});

  return jsonResponse({ data: { success: true } });
}
