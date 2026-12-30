"use server";

import { revalidatePath } from "next/cache";
import {
  type AiTaskInput,
  createAiTask,
  deleteAiTask,
  getTaskRuns,
  updateAiTask,
} from "@/lib/db/ai-tasks";
import { isUserAdmin } from "@/lib/db/users";
import { postToJobServer } from "@/lib/job-server";

async function requireAdmin(serverId: number) {
  const isAdmin = await isUserAdmin(serverId);
  if (!isAdmin) {
    throw new Error("Admin privileges required");
  }
}

export async function createAiTaskAction(serverId: number, input: AiTaskInput) {
  await requireAdmin(serverId);
  const task = await createAiTask({ serverId, input });
  await postToJobServer("/api/jobs/ai-tasks/sync-schedules", {});
  revalidatePath(`/servers/${serverId}/settings/ai-tasks`);
  return task;
}

export async function updateAiTaskAction(
  serverId: number,
  taskId: number,
  input: Partial<AiTaskInput>,
) {
  await requireAdmin(serverId);
  const task = await updateAiTask({ taskId, serverId, input });
  if (!task) throw new Error("Task not found");
  await postToJobServer("/api/jobs/ai-tasks/sync-schedules", {});
  revalidatePath(`/servers/${serverId}/settings/ai-tasks`);
  return task;
}

export async function deleteAiTaskAction(serverId: number, taskId: number) {
  await requireAdmin(serverId);
  const deleted = await deleteAiTask({ taskId, serverId });
  if (!deleted) throw new Error("Task not found");
  await postToJobServer("/api/jobs/ai-tasks/sync-schedules", {});
  revalidatePath(`/servers/${serverId}/settings/ai-tasks`);
}

export async function triggerAiTaskAction(
  serverId: number,
  taskId: number,
  userId?: string,
): Promise<{ queuedCount: number }> {
  await requireAdmin(serverId);
  const result = await postToJobServer("/api/jobs/ai-tasks/trigger", {
    taskId,
    serverId,
    trigger: "manual_admin",
    ...(userId ? { userId } : {}),
  });
  if (!result.ok) {
    throw new Error("Job server unreachable or refused the trigger");
  }
  const data = result.data as { queuedCount?: number } | null;
  return { queuedCount: data?.queuedCount ?? 0 };
}

export async function getTaskRunsAction(
  serverId: number,
  taskId: number,
  limit = 50,
) {
  await requireAdmin(serverId);
  return getTaskRuns({ taskId, serverId, limit });
}
