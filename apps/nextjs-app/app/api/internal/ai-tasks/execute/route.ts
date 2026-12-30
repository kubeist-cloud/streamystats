import { timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { type AiTaskTrigger, executeAiTaskForUser } from "@/lib/ai/task-runner";
import { getInternalApiKey } from "@/lib/internal-api-key";

export const maxDuration = 300;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const VALID_TRIGGERS = new Set<AiTaskTrigger>([
  "scheduled",
  "manual_admin",
  "manual_user",
]);

function checkInternalAuth(request: NextRequest): Response | null {
  const expected = getInternalApiKey();
  if (!expected) {
    return jsonResponse(
      { error: "INTERNAL_API_KEY or SESSION_SECRET must be configured" },
      503,
    );
  }

  const provided = request.headers.get("X-Internal-Api-Key") ?? "";
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");

  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }
  return null;
}

/**
 * POST /api/internal/ai-tasks/execute
 * Called by the job-server to run one scheduled AI task for one user.
 * Authenticated by the shared internal key — never exposed publicly.
 */
export async function POST(request: NextRequest) {
  const authError = checkInternalAuth(request);
  if (authError) return authError;

  let body: { taskId?: unknown; userId?: unknown; trigger?: unknown };
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const taskId =
    typeof body.taskId === "number" && Number.isSafeInteger(body.taskId)
      ? body.taskId
      : null;
  const userId = typeof body.userId === "string" ? body.userId : null;
  const trigger: AiTaskTrigger =
    typeof body.trigger === "string" &&
    VALID_TRIGGERS.has(body.trigger as AiTaskTrigger)
      ? (body.trigger as AiTaskTrigger)
      : "scheduled";

  if (taskId === null || !userId) {
    return jsonResponse(
      { error: "taskId (number) and userId (string) are required" },
      400,
    );
  }

  const result = await executeAiTaskForUser({ taskId, userId, trigger });
  return jsonResponse(result, result.status === "failed" ? 500 : 200);
}
