import { Hono } from "hono";
import {
  AI_TASK_JOB_NAMES,
  dispatchAiTask,
  type AiTaskTrigger,
  syncAiTaskSchedules,
} from "../../jobs/ai-task-scheduler";
import { getJobQueue } from "../../jobs/queue";
import { formatError } from "../../utils/format-error";
import { requireInternalKey } from "../../utils/internal-auth";

const app = new Hono();

app.use("/ai-tasks/*", requireInternalKey);

const VALID_TRIGGERS = new Set<AiTaskTrigger>([
  "scheduled",
  "manual_admin",
  "manual_user",
]);

/**
 * POST /api/jobs/ai-tasks/sync-schedules
 * Re-syncs dynamic pg-boss schedules from the ai_scheduled_tasks table.
 * Called by the nextjs app after a task is created/updated/deleted.
 */
app.post("/ai-tasks/sync-schedules", async (c) => {
  try {
    const boss = await getJobQueue();
    await syncAiTaskSchedules(boss);
    return c.json({ success: true });
  } catch (error) {
    console.error("Error syncing AI task schedules:", error);
    return c.json({ error: "Failed to sync AI task schedules" }, 500);
  }
});

/**
 * POST /api/jobs/ai-tasks/trigger
 * Body: { taskId: number, serverId: number, trigger?: string, userId?: string }
 * Enqueues one ai-task-run-user job per eligible user (or just userId).
 */
app.post("/ai-tasks/trigger", async (c) => {
  try {
    const body = await c.req.json();
    const taskId = Number(body?.taskId);

    if (!Number.isSafeInteger(taskId) || taskId <= 0) {
      return c.json({ error: "taskId is required" }, 400);
    }

    const serverId = Number(body?.serverId);
    if (!Number.isSafeInteger(serverId) || serverId <= 0) {
      return c.json({ error: "serverId is required" }, 400);
    }

    const trigger: AiTaskTrigger = VALID_TRIGGERS.has(body?.trigger)
      ? body.trigger
      : "manual_admin";
    const onlyUserId =
      typeof body?.userId === "string" && body.userId.length > 0
        ? body.userId
        : undefined;

    const boss = await getJobQueue();
    const result = await dispatchAiTask({
      boss,
      taskId,
      serverId,
      trigger,
      onlyUserId,
    });

    return c.json({
      success: true,
      queuedCount: result.queuedCount,
      userIds: result.userIds,
    });
  } catch (error) {
    console.error("Error triggering AI task:", error);
    return c.json(
      { error: formatError(error) || "Failed to trigger AI task" },
      500,
    );
  }
});

export default app;
