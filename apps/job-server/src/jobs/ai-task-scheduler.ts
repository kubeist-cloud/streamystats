import {
  aiScheduledTasks,
  aiTaskUserPreferences,
  db,
  servers,
  userExternalGroups,
  users,
} from "@streamystats/database";
import { and, eq } from "drizzle-orm";
import type { PgBoss } from "pg-boss";
import { nowIsoMicroUtc, publishJobEvent } from "../events/job-events";
import { formatError } from "../utils/format-error";
import { getInternalApiKey } from "../utils/internal-auth";
import { getJobQueue } from "./queue";

export const AI_TASK_JOB_NAMES = {
  DISPATCH: "ai-task-dispatch",
  RUN_USER: "ai-task-run-user",
} as const;

const AI_TASK_SCHEDULE_KEY_PREFIX = "ai-task-";
const AI_TASK_REQUEST_TIMEOUT_MS = 240_000;
// Never retried: a run that failed or timed out may already have changed
// watchlists or requested media, and a second run would do that again.
const RUN_USER_SEND_OPTIONS = {
  expireInSeconds: 300,
  retryLimit: 0,
};
// Matches the web app's limit of one self-started run per hour.
const MANUAL_USER_COOLDOWN_SECONDS = 60 * 60;

export type AiTaskTrigger = "scheduled" | "manual_admin" | "manual_user";

export interface AiTaskDispatchResult {
  queuedCount: number;
  userIds: string[];
}

interface TaskRow {
  id: number;
  serverId: number;
  enabled: boolean;
  cronExpression: string;
  timezone: string | null;
  targetType: string;
  targetGroupName: string | null;
  targetUserIds: string[] | null;
  optInByDefault: boolean;
}

/**
 * Syncs pg-boss schedules with the ai_scheduled_tasks table: one keyed
 * schedule per enabled task, stale keys unscheduled. Called on scheduler
 * startup and whenever the nextjs app mutates a task.
 */
export async function syncAiTaskSchedules(boss: PgBoss): Promise<void> {
  const taskRows = await db
    .select({
      id: aiScheduledTasks.id,
      serverId: aiScheduledTasks.serverId,
      enabled: aiScheduledTasks.enabled,
      cronExpression: aiScheduledTasks.cronExpression,
      timezone: aiScheduledTasks.timezone,
      serverTimezone: servers.timezone,
    })
    .from(aiScheduledTasks)
    .innerJoin(servers, eq(aiScheduledTasks.serverId, servers.id));

  const enabledKeys = new Set(
    taskRows
      .filter((t) => t.enabled)
      .map((t) => `${AI_TASK_SCHEDULE_KEY_PREFIX}${t.id}`),
  );

  // Unschedule stale ai-task-* keys for deleted or disabled tasks
  const existing = await boss.getSchedules(AI_TASK_JOB_NAMES.DISPATCH);
  for (const schedule of existing) {
    const key = schedule.key;
    if (
      key?.startsWith(AI_TASK_SCHEDULE_KEY_PREFIX) &&
      !enabledKeys.has(key)
    ) {
      try {
        await boss.unschedule(AI_TASK_JOB_NAMES.DISPATCH, key);
        console.log(`[ai-tasks] unscheduled stale schedule key=${key}`);
      } catch (error) {
        console.error(
          `[ai-tasks] failed to unschedule stale schedule key=${key}`,
          formatError(error),
        );
      }
    }
  }

  for (const task of taskRows) {
    if (!task.enabled) continue;

    const key = `${AI_TASK_SCHEDULE_KEY_PREFIX}${task.id}`;
    const tz = task.timezone || task.serverTimezone || "Etc/UTC";

    try {
      await boss.schedule(
        AI_TASK_JOB_NAMES.DISPATCH,
        task.cronExpression,
        { taskId: task.id, serverId: task.serverId },
        { key, tz },
      );
      console.log(
        `[ai-tasks] scheduled task=${task.id} cron="${task.cronExpression}" tz="${tz}"`,
      );
    } catch (error) {
      console.error(
        `[ai-tasks] failed to schedule task=${task.id} cron="${task.cronExpression}"`,
        formatError(error),
      );
    }
  }
}

/**
 * Resolves which users a task should run for right now: targetType
 * membership minus server-excluded users, filtered by opt-in preferences.
 */
export async function resolveTaskTargetUsers({
  task,
  onlyUserId,
}: {
  task: TaskRow;
  onlyUserId?: string;
}): Promise<string[]> {
  const serverId = task.serverId;

  const [server, allUsers, groupRows, preferences] = await Promise.all([
    db.query.servers.findFirst({
      where: eq(servers.id, serverId),
      columns: { excludedUserIds: true },
    }),
    db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.serverId, serverId)),
    db
      .select({
        userId: userExternalGroups.userId,
        groupName: userExternalGroups.groupName,
      })
      .from(userExternalGroups)
      .where(eq(userExternalGroups.serverId, serverId)),
    db
      .select()
      .from(aiTaskUserPreferences)
      .where(eq(aiTaskUserPreferences.taskId, task.id)),
  ]);

  const excludedUserIds = new Set(server?.excludedUserIds ?? []);
  const groupsByUser = new Map<string, string[]>();
  for (const row of groupRows) {
    const list = groupsByUser.get(row.userId) ?? [];
    list.push(row.groupName);
    groupsByUser.set(row.userId, list);
  }
  const prefByUser = new Map(preferences.map((p) => [p.userId, p]));

  const isTargeted = (userId: string): boolean => {
    if (excludedUserIds.has(userId)) return false;
    if (task.targetType === "authentik_group") {
      const wanted = task.targetGroupName?.toLowerCase();
      return (
        wanted != null &&
        (groupsByUser.get(userId) ?? []).some(
          (g) => g.toLowerCase() === wanted,
        )
      );
    }
    if (task.targetType === "specific_users") {
      return (task.targetUserIds ?? []).includes(userId);
    }
    return true; // all_users
  };

  const isOptedIn = (userId: string): boolean =>
    prefByUser.get(userId)?.optedIn ?? task.optInByDefault;

  const candidates = onlyUserId ? [onlyUserId] : allUsers.map((u) => u.id);
  return candidates.filter((id) => isTargeted(id) && isOptedIn(id));
}

/**
 * Enqueues one ai-task-run-user job per eligible user.
 */
export async function dispatchAiTask({
  boss,
  taskId,
  serverId,
  trigger,
  onlyUserId,
}: {
  boss: PgBoss;
  taskId: number;
  /** The server the caller acts for; a task of another server is not found. */
  serverId: number;
  trigger: AiTaskTrigger;
  onlyUserId?: string;
}): Promise<AiTaskDispatchResult> {
  const task = await db.query.aiScheduledTasks.findFirst({
    where: and(
      eq(aiScheduledTasks.id, taskId),
      eq(aiScheduledTasks.serverId, serverId)
    ),
  });

  if (!task) {
    throw new Error(`AI task ${taskId} not found`);
  }
  if (!task.enabled) {
    throw new Error(`AI task ${taskId} is disabled`);
  }

  const eligibleUserIds = await resolveTaskTargetUsers({ task, onlyUserId });

  const userIds: string[] = [];
  for (const userId of eligibleUserIds) {
    const jobId = await boss.send(
      AI_TASK_JOB_NAMES.RUN_USER,
      { taskId: task.id, serverId: task.serverId, userId, trigger },
      {
        ...RUN_USER_SEND_OPTIONS,
        ...(trigger === "manual_user"
          ? {
              singletonKey: `${task.id}:${userId}`,
              singletonSeconds: MANUAL_USER_COOLDOWN_SECONDS,
            }
          : {}),
      },
    );
    // null: the queue already took this user's run within the hour
    if (jobId) userIds.push(userId);
  }

  console.log(
    `[ai-tasks] dispatched task=${task.id} trigger=${trigger} queued=${userIds.length}`,
  );

  return { queuedCount: userIds.length, userIds };
}

/**
 * pg-boss worker for scheduled task dispatches: fans a task out into one
 * ai-task-run-user job per eligible user.
 */
export async function aiTaskDispatchWorker(job: {
  data: { taskId: number; serverId: number };
}): Promise<AiTaskDispatchResult> {
  const boss = await getJobQueue();
  return dispatchAiTask({
    boss,
    taskId: job.data.taskId,
    serverId: job.data.serverId,
    trigger: "scheduled",
  });
}

/**
 * pg-boss worker for a single user's task run: calls the nextjs internal
 * executor endpoint which runs the AI agent loop and writes ai_task_runs.
 */
export async function aiTaskRunUserWorker(job: {
  id?: string;
  data: {
    taskId: number;
    serverId: number;
    userId: string;
    trigger?: AiTaskTrigger;
  };
}): Promise<{ status: string; runId?: number }> {
  const { taskId, serverId, userId, trigger = "scheduled" } = job.data;
  const jobName = AI_TASK_JOB_NAMES.RUN_USER;

  publishJobEvent({
    type: "started",
    jobName,
    serverId,
    jobId: job.id,
    data: { taskId, userId, trigger },
    timestamp: nowIsoMicroUtc(),
  });

  const nextjsUrl =
    Bun.env.NEXTJS_INTERNAL_URL ||
    Bun.env.NEXTJS_URL ||
    "http://localhost:3000";

  try {
    const response = await fetch(
      `${nextjsUrl}/api/internal/ai-tasks/execute`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Internal-Api-Key": getInternalApiKey() ?? "",
        },
        body: JSON.stringify({ taskId, userId, trigger }),
        signal: AbortSignal.timeout(AI_TASK_REQUEST_TIMEOUT_MS),
      },
    );

    const body = (await response.json().catch(() => null)) as {
      status?: string;
      runId?: number;
      errorMessage?: string;
    } | null;

    if (!response.ok) {
      throw new Error(
        body?.errorMessage ??
          `Executor responded with status ${response.status}`,
      );
    }

    publishJobEvent({
      type: "completed",
      jobName,
      serverId,
      jobId: job.id,
      data: { taskId, userId, trigger, status: body?.status },
      timestamp: nowIsoMicroUtc(),
    });

    return { status: body?.status ?? "unknown", runId: body?.runId };
  } catch (error) {
    const message = formatError(error);
    publishJobEvent({
      type: "failed",
      jobName,
      serverId,
      jobId: job.id,
      error: message,
      data: { taskId, userId, trigger },
      timestamp: nowIsoMicroUtc(),
    });
    throw error;
  }
}
