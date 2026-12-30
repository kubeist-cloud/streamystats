import "server-only";

import {
  type AiScheduledTask,
  type AiTaskRun,
  type AiTaskUserPreference,
  aiScheduledTasks,
  aiTaskRuns,
  aiTaskUserPreferences,
  db,
  userExternalGroups,
  users,
} from "@streamystats/database";
import { and, desc, eq, gt, lt, ne } from "drizzle-orm";
import { getExclusionSettings } from "./exclusions";

export type AiTaskTargetType =
  | "all_users"
  | "authentik_group"
  | "specific_users";

export interface AiTaskInput {
  name: string;
  description?: string | null;
  prompt: string;
  cronExpression: string;
  timezone?: string | null;
  enabled?: boolean;
  targetType?: AiTaskTargetType;
  targetGroupName?: string | null;
  targetUserIds?: string[];
  optInByDefault?: boolean;
  allowedToolGroups?: string[];
  aiProviderOverrideId?: number | null;
  maxSteps?: number;
  maxSeerrRequests?: number;
  createdByUserId?: string | null;
}

export interface AiTaskWithStats extends AiScheduledTask {
  latestRun: AiTaskRun | null;
}

export interface VisibleAiTask {
  task: AiScheduledTask;
  optedIn: boolean;
  customPromptNote: string | null;
  latestRun: AiTaskRun | null;
}

/**
 * All scheduled AI tasks for a server (admin view), each with its most
 * recent run.
 */
export const getAiTasksForServer = async ({
  serverId,
}: {
  serverId: number;
}): Promise<AiTaskWithStats[]> => {
  const tasks = await db
    .select()
    .from(aiScheduledTasks)
    .where(eq(aiScheduledTasks.serverId, serverId))
    .orderBy(aiScheduledTasks.id);

  const runs = await Promise.all(
    tasks.map((task) =>
      db
        .select()
        .from(aiTaskRuns)
        .where(eq(aiTaskRuns.taskId, task.id))
        .orderBy(desc(aiTaskRuns.createdAt))
        .limit(1)
        .then((rows) => rows[0] ?? null),
    ),
  );

  return tasks.map((task, i) => ({ ...task, latestRun: runs[i] }));
};

export const getAiTaskById = async ({
  taskId,
  serverId,
}: {
  taskId: number;
  serverId: number;
}): Promise<AiScheduledTask | null> => {
  const task = await db.query.aiScheduledTasks.findFirst({
    where: and(
      eq(aiScheduledTasks.id, taskId),
      eq(aiScheduledTasks.serverId, serverId),
    ),
  });
  return task ?? null;
};

export const createAiTask = async ({
  serverId,
  input,
}: {
  serverId: number;
  input: AiTaskInput;
}): Promise<AiScheduledTask> => {
  const [task] = await db
    .insert(aiScheduledTasks)
    .values({
      serverId,
      name: input.name,
      description: input.description ?? null,
      prompt: input.prompt,
      cronExpression: input.cronExpression,
      timezone: input.timezone ?? null,
      enabled: input.enabled ?? true,
      targetType: input.targetType ?? "all_users",
      targetGroupName: input.targetGroupName ?? null,
      targetUserIds: input.targetUserIds ?? [],
      optInByDefault: input.optInByDefault ?? true,
      allowedToolGroups: input.allowedToolGroups ?? [
        "library",
        "recommendations",
        "watchlists",
      ],
      aiProviderOverrideId: input.aiProviderOverrideId ?? null,
      maxSteps: input.maxSteps ?? 8,
      maxSeerrRequests: input.maxSeerrRequests ?? 3,
      createdByUserId: input.createdByUserId ?? null,
    })
    .returning();

  return task;
};

export const updateAiTask = async ({
  taskId,
  serverId,
  input,
}: {
  taskId: number;
  serverId: number;
  input: Partial<AiTaskInput>;
}): Promise<AiScheduledTask | null> => {
  // Field by field: `input` can come straight from a client, and must not
  // reach columns such as serverId. Drizzle skips undefined values.
  const [task] = await db
    .update(aiScheduledTasks)
    .set({
      name: input.name,
      description: input.description,
      prompt: input.prompt,
      cronExpression: input.cronExpression,
      timezone: input.timezone,
      enabled: input.enabled,
      targetType: input.targetType,
      targetGroupName: input.targetGroupName,
      targetUserIds: input.targetUserIds,
      optInByDefault: input.optInByDefault,
      allowedToolGroups: input.allowedToolGroups,
      aiProviderOverrideId: input.aiProviderOverrideId,
      maxSteps: input.maxSteps,
      maxSeerrRequests: input.maxSeerrRequests,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(aiScheduledTasks.id, taskId),
        eq(aiScheduledTasks.serverId, serverId),
      ),
    )
    .returning();

  return task ?? null;
};

export const deleteAiTask = async ({
  taskId,
  serverId,
}: {
  taskId: number;
  serverId: number;
}): Promise<boolean> => {
  const deleted = await db
    .delete(aiScheduledTasks)
    .where(
      and(
        eq(aiScheduledTasks.id, taskId),
        eq(aiScheduledTasks.serverId, serverId),
      ),
    )
    .returning({ id: aiScheduledTasks.id });

  return deleted.length > 0;
};

/**
 * The user's preference rows for tasks on this server. Joined against the
 * task table so a stale preference for a task on another server can never
 * leak in.
 */
export const getUserTaskPreferences = async ({
  serverId,
  userId,
}: {
  serverId: number;
  userId: string;
}): Promise<AiTaskUserPreference[]> => {
  const rows = await db
    .select({ preference: aiTaskUserPreferences })
    .from(aiTaskUserPreferences)
    .innerJoin(
      aiScheduledTasks,
      eq(aiTaskUserPreferences.taskId, aiScheduledTasks.id),
    )
    .where(
      and(
        eq(aiTaskUserPreferences.userId, userId),
        eq(aiScheduledTasks.serverId, serverId),
      ),
    );

  return rows.map((r) => r.preference);
};

export const upsertUserTaskPreference = async ({
  taskId,
  userId,
  optedIn,
  customPromptNote,
}: {
  taskId: number;
  userId: string;
  optedIn: boolean;
  customPromptNote?: string | null;
}): Promise<AiTaskUserPreference> => {
  const [preference] = await db
    .insert(aiTaskUserPreferences)
    .values({
      taskId,
      userId,
      optedIn,
      customPromptNote: customPromptNote ?? null,
    })
    .onConflictDoUpdate({
      target: [aiTaskUserPreferences.taskId, aiTaskUserPreferences.userId],
      set: {
        optedIn,
        customPromptNote: customPromptNote ?? null,
        updatedAt: new Date(),
      },
    })
    .returning();

  return preference;
};

export const getTaskRuns = async ({
  taskId,
  serverId,
  userId,
  limit = 50,
}: {
  taskId: number;
  serverId: number;
  userId?: string;
  limit?: number;
}): Promise<AiTaskRun[]> => {
  const conditions = [
    eq(aiTaskRuns.taskId, taskId),
    eq(aiTaskRuns.serverId, serverId),
  ];
  if (userId) {
    conditions.push(eq(aiTaskRuns.userId, userId));
  }

  return db
    .select()
    .from(aiTaskRuns)
    .where(and(...conditions))
    .orderBy(desc(aiTaskRuns.createdAt))
    .limit(limit);
};

/**
 * The user's most recent runs across all tasks, joined with the task name
 * for display.
 */
export const getMyRecentTaskRuns = async ({
  serverId,
  userId,
  limit = 20,
}: {
  serverId: number;
  userId: string;
  limit?: number;
}): Promise<Array<AiTaskRun & { taskName: string }>> => {
  const rows = await db
    .select({ run: aiTaskRuns, taskName: aiScheduledTasks.name })
    .from(aiTaskRuns)
    .innerJoin(aiScheduledTasks, eq(aiTaskRuns.taskId, aiScheduledTasks.id))
    .where(
      and(eq(aiTaskRuns.serverId, serverId), eq(aiTaskRuns.userId, userId)),
    )
    .orderBy(desc(aiTaskRuns.createdAt))
    .limit(limit);

  return rows.map((r) => ({ ...r.run, taskName: r.taskName }));
};

/**
 * Timestamp of the user's most recent manually-triggered run for a task.
 * Used to rate-limit user-initiated "run now" requests. Skipped runs did
 * nothing, so they do not count.
 */
export const getLastManualUserRunAt = async ({
  taskId,
  userId,
}: {
  taskId: number;
  userId: string;
}): Promise<Date | null> => {
  const run = await db.query.aiTaskRuns.findFirst({
    where: and(
      eq(aiTaskRuns.taskId, taskId),
      eq(aiTaskRuns.userId, userId),
      eq(aiTaskRuns.trigger, "manual_user"),
      ne(aiTaskRuns.status, "skipped"),
    ),
    orderBy: desc(aiTaskRuns.createdAt),
    columns: { createdAt: true },
  });

  return run?.createdAt ?? null;
};

export const MANUAL_USER_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour

/**
 * Whether an earlier self-started run of this user is less than an hour old.
 * Looks at runs before `runId` only, so of two that start together the first
 * one goes ahead.
 */
export const hasEarlierManualUserRun = async ({
  taskId,
  userId,
  runId,
}: {
  taskId: number;
  userId: string;
  runId: number;
}): Promise<boolean> => {
  const run = await db.query.aiTaskRuns.findFirst({
    where: and(
      eq(aiTaskRuns.taskId, taskId),
      eq(aiTaskRuns.userId, userId),
      eq(aiTaskRuns.trigger, "manual_user"),
      ne(aiTaskRuns.status, "skipped"),
      lt(aiTaskRuns.id, runId),
      gt(aiTaskRuns.createdAt, new Date(Date.now() - MANUAL_USER_COOLDOWN_MS)),
    ),
    columns: { id: true },
  });
  return run !== undefined;
};

/**
 * Pure eligibility check: is this user targeted by the task, and have they
 * opted in (explicitly or by the task's default)?
 *
 * - Server-excluded users are never targeted.
 * - `all_users` targets everyone not excluded.
 * - `authentik_group` targets users whose synced groups contain
 *   `targetGroupName` (case-insensitive).
 * - `specific_users` targets users listed in `targetUserIds`.
 */
export function isUserEligibleForTask({
  task,
  userId,
  userGroups,
  excludedUserIds,
  preference,
}: {
  task: Pick<
    AiScheduledTask,
    "targetType" | "targetGroupName" | "targetUserIds" | "optInByDefault"
  >;
  userId: string;
  userGroups: string[];
  excludedUserIds: string[];
  preference?: Pick<AiTaskUserPreference, "optedIn"> | null;
}): { targeted: boolean; optedIn: boolean } {
  const excluded = new Set(excludedUserIds);

  let targeted: boolean;
  if (excluded.has(userId)) {
    targeted = false;
  } else if (task.targetType === "authentik_group") {
    const wanted = task.targetGroupName?.toLowerCase();
    targeted =
      wanted != null && userGroups.some((g) => g.toLowerCase() === wanted);
  } else if (task.targetType === "specific_users") {
    targeted = (task.targetUserIds ?? []).includes(userId);
  } else {
    // "all_users" (and any unknown target type defaults to all)
    targeted = true;
  }

  const optedIn = preference?.optedIn ?? task.optInByDefault;
  return { targeted, optedIn: targeted && optedIn };
}

/**
 * Whether a task still applies to a user right now: groups, exclusions and
 * consent can change between queueing a run and starting it.
 */
export const getUserTaskEligibility = async ({
  task,
  userId,
  preference,
}: {
  task: AiScheduledTask;
  userId: string;
  preference: Pick<AiTaskUserPreference, "optedIn"> | null;
}): Promise<{ targeted: boolean; optedIn: boolean }> => {
  const [groupRows, { excludedUserIds }] = await Promise.all([
    db
      .selectDistinct({ groupName: userExternalGroups.groupName })
      .from(userExternalGroups)
      .where(
        and(
          eq(userExternalGroups.serverId, task.serverId),
          eq(userExternalGroups.userId, userId),
        ),
      ),
    getExclusionSettings(task.serverId),
  ]);
  return isUserEligibleForTask({
    task,
    userId,
    userGroups: groupRows.map((r) => r.groupName),
    excludedUserIds,
    preference,
  });
};

/**
 * Enabled tasks that target the user, each with their effective opt-in
 * state, custom prompt note, and most recent run. Non-targeted tasks are
 * invisible to the user.
 */
export const getTasksVisibleToUser = async ({
  serverId,
  userId,
}: {
  serverId: number;
  userId: string;
}): Promise<VisibleAiTask[]> => {
  const [tasks, groupRows, preferences, { excludedUserIds }] =
    await Promise.all([
      db
        .select()
        .from(aiScheduledTasks)
        .where(
          and(
            eq(aiScheduledTasks.serverId, serverId),
            eq(aiScheduledTasks.enabled, true),
          ),
        ),
      db
        .selectDistinct({ groupName: userExternalGroups.groupName })
        .from(userExternalGroups)
        .where(
          and(
            eq(userExternalGroups.serverId, serverId),
            eq(userExternalGroups.userId, userId),
          ),
        ),
      getUserTaskPreferences({ serverId, userId }),
      getExclusionSettings(serverId),
    ]);

  const userGroups = groupRows.map((r) => r.groupName);
  const prefByTask = new Map(preferences.map((p) => [p.taskId, p]));

  const visible = tasks
    .map((task) => {
      const preference = prefByTask.get(task.id) ?? null;
      const { targeted, optedIn } = isUserEligibleForTask({
        task,
        userId,
        userGroups,
        excludedUserIds,
        preference,
      });
      return { task, preference, targeted, optedIn };
    })
    .filter((entry) => entry.targeted);

  const latestRuns = await Promise.all(
    visible.map(({ task }) =>
      db
        .select()
        .from(aiTaskRuns)
        .where(
          and(eq(aiTaskRuns.taskId, task.id), eq(aiTaskRuns.userId, userId)),
        )
        .orderBy(desc(aiTaskRuns.createdAt))
        .limit(1)
        .then((rows) => rows[0] ?? null),
    ),
  );

  return visible.map((entry, i) => ({
    task: entry.task,
    optedIn: entry.optedIn,
    customPromptNote: entry.preference?.customPromptNote ?? null,
    latestRun: latestRuns[i],
  }));
};

/**
 * All users eligible for a task right now. Returns user IDs only; the caller
 * resolves names/secrets as needed. The job-server has its own copy of this
 * logic for dispatch.
 */
export const getEligibleUsersForTask = async ({
  task,
  serverId,
}: {
  task: AiScheduledTask;
  serverId: number;
}): Promise<string[]> => {
  const [{ excludedUserIds }, allUserIds, groupRows, preferences] =
    await Promise.all([
      getExclusionSettings(serverId),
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

  const groupsByUser = new Map<string, string[]>();
  for (const row of groupRows) {
    const list = groupsByUser.get(row.userId) ?? [];
    list.push(row.groupName);
    groupsByUser.set(row.userId, list);
  }
  const prefByUser = new Map(preferences.map((p) => [p.userId, p]));

  return allUserIds
    .map((u) => u.id)
    .filter((userId) => {
      const { optedIn } = isUserEligibleForTask({
        task,
        userId,
        userGroups: groupsByUser.get(userId) ?? [],
        excludedUserIds,
        preference: prefByUser.get(userId) ?? null,
      });
      return optedIn;
    });
};
