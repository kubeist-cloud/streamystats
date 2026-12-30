import type { NextRequest } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { isValidCronExpression } from "@/lib/cron";
import {
  type AiTaskInput,
  type AiTaskTargetType,
  createAiTask,
  getAiTasksForServer,
  getTasksVisibleToUser,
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

function parseTaskInput(body: Record<string, unknown>): {
  input?: AiTaskInput;
  error?: string;
} {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  const cronExpression =
    typeof body.cronExpression === "string" ? body.cronExpression.trim() : "";

  if (!name) return { error: "name is required" };
  if (!prompt) return { error: "prompt is required" };
  if (!isValidCronExpression(cronExpression)) {
    return { error: "cronExpression must be a valid 5-field cron" };
  }

  const targetType =
    typeof body.targetType === "string" &&
    TARGET_TYPES.has(body.targetType as AiTaskTargetType)
      ? (body.targetType as AiTaskTargetType)
      : "all_users";

  const allowedToolGroups = Array.isArray(body.allowedToolGroups)
    ? body.allowedToolGroups.filter(
        (g): g is string => typeof g === "string" && TOOL_GROUPS.has(g),
      )
    : undefined;

  const targetUserIds = Array.isArray(body.targetUserIds)
    ? body.targetUserIds.filter((id): id is string => typeof id === "string")
    : undefined;

  const maxSteps =
    typeof body.maxSteps === "number" && Number.isInteger(body.maxSteps)
      ? Math.min(Math.max(body.maxSteps, 1), 30)
      : undefined;
  const maxSeerrRequests =
    typeof body.maxSeerrRequests === "number" &&
    Number.isInteger(body.maxSeerrRequests)
      ? Math.min(Math.max(body.maxSeerrRequests, 0), 20)
      : undefined;

  return {
    input: {
      name,
      prompt,
      cronExpression,
      description:
        typeof body.description === "string" ? body.description : null,
      timezone:
        typeof body.timezone === "string" && body.timezone.length > 0
          ? body.timezone
          : null,
      enabled: typeof body.enabled === "boolean" ? body.enabled : true,
      targetType,
      targetGroupName:
        typeof body.targetGroupName === "string" ? body.targetGroupName : null,
      targetUserIds,
      optInByDefault:
        typeof body.optInByDefault === "boolean" ? body.optInByDefault : true,
      allowedToolGroups,
      aiProviderOverrideId:
        typeof body.aiProviderOverrideId === "number"
          ? body.aiProviderOverrideId
          : null,
      maxSteps,
      maxSeerrRequests,
    },
  };
}

/**
 * GET /api/servers/[serverId]/ai-tasks
 * Admins get every task with its latest run; regular users get only the
 * tasks targeting them (with their effective opt-in state).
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

  if (session.isAdmin) {
    const tasks = await getAiTasksForServer({ serverId });
    return jsonResponse({ data: tasks });
  }

  const tasks = await getTasksVisibleToUser({
    serverId,
    userId: session.id,
  });
  return jsonResponse({ data: tasks });
}

/**
 * POST /api/servers/[serverId]/ai-tasks
 * Create a scheduled AI task (admin only).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ serverId: string }> },
) {
  const { serverId: raw } = await params;
  const auth = await requireAuth(request, raw);
  if (auth.error) return auth.error;
  const { session } = auth;

  if (!session.isAdmin) {
    return jsonResponse({ error: "Forbidden" }, 403);
  }

  const serverId = parseId(raw);
  if (serverId === null)
    return jsonResponse({ error: "Invalid server ID" }, 400);

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const { input, error } = parseTaskInput(body);
  if (!input) return jsonResponse({ error }, 400);

  const task = await createAiTask({
    serverId,
    input: { ...input, createdByUserId: session.id },
  });

  // Notify job-server to pick up the new schedule (best-effort).
  await postToJobServer("/api/jobs/ai-tasks/sync-schedules", {});

  return jsonResponse({ data: task }, 201);
}
