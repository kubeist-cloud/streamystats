import "server-only";

import {
  type AiScheduledTask,
  aiScheduledTasks,
  aiTaskRuns,
  aiTaskUserPreferences,
  db,
  users,
} from "@streamystats/database";
import { generateText, stepCountIs } from "ai";
import { and, eq } from "drizzle-orm";
import { getAiProviderWithSecret } from "@/lib/db/ai-providers";
import {
  getUserTaskEligibility,
  hasEarlierManualUserRun,
} from "@/lib/db/ai-tasks";
import { getServerWithSecrets } from "@/lib/db/server";
import { formatLocalDate } from "@/lib/timezone";
import { type ChatConfig, createChatModel } from "./providers";
import { resolveChatProviderForUser } from "./resolve-provider";
import { createAgentTools, type ToolGroup } from "./tools";

export type AiTaskTrigger = "scheduled" | "manual_admin" | "manual_user";

export interface AiTaskRunResult {
  runId: number;
  status: "completed" | "failed" | "skipped";
  summaryText?: string;
  errorMessage?: string;
}

/**
 * Fills the task prompt template with per-run values. Supported
 * placeholders: {{userName}}, {{date}}, {{weekNumber}}. A non-empty
 * customPromptNote is appended so the AI can honor per-user wishes.
 */
export function renderTaskPrompt({
  template,
  userName,
  dateStr,
  weekNumber,
  customPromptNote,
}: {
  template: string;
  userName: string;
  dateStr: string;
  weekNumber: number;
  customPromptNote?: string | null;
}): string {
  let prompt = template
    .replaceAll("{{userName}}", userName)
    .replaceAll("{{date}}", dateStr)
    .replaceAll("{{weekNumber}}", String(weekNumber));

  const note = customPromptNote?.trim();
  if (note) {
    prompt = `${prompt}\n\nUser personal preference note: ${note}`;
  }
  return prompt;
}

const SECRET_KEY_PATTERN = /key|token|secret|password|credential/i;
const MAX_STRING_LENGTH = 500;
const MAX_ARGS_DEPTH = 4;

/**
 * Deep-copies a value while redacting secret-looking keys and truncating
 * long strings/arrays/objects so the persisted tool-call log stays small
 * and never leaks credentials.
 */
function sanitizeValue(value: unknown, depth = 0): unknown {
  if (value == null || depth > MAX_ARGS_DEPTH) {
    return value == null ? value : "[truncated]";
  }
  if (typeof value === "string") {
    return value.length > MAX_STRING_LENGTH
      ? `${value.slice(0, MAX_STRING_LENGTH)}…`
      : value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((v) => sanitizeValue(v, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_PATTERN.test(k)
        ? "[redacted]"
        : sanitizeValue(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

/**
 * Extracts a compact, secret-free log of the tool calls the model made
 * across all generateText steps.
 */
interface ToolCallStepLike {
  toolCalls?: ReadonlyArray<{
    toolCallId: string;
    toolName: string;
    input: unknown;
    invalid?: boolean;
    error?: unknown;
  }>;
  toolResults?: ReadonlyArray<{ toolCallId: string }>;
  content?: ReadonlyArray<{ type: string; toolCallId?: string }>;
}

export function sanitizeToolCallsLog(
  steps: ReadonlyArray<ToolCallStepLike>,
): Array<{ tool: string; args: unknown; ok: boolean }> {
  const log: Array<{ tool: string; args: unknown; ok: boolean }> = [];

  for (const step of steps) {
    const failedIds = new Set(
      (step.content ?? [])
        .filter((part) => part.type === "tool-error")
        .map((part) => part.toolCallId),
    );

    for (const call of step.toolCalls ?? []) {
      const errored =
        failedIds.has(call.toolCallId) ||
        call.invalid === true ||
        call.error != null;
      log.push({
        tool: call.toolName,
        args: sanitizeValue(call.input),
        ok: !errored,
      });
    }
  }

  return log;
}

const TASK_SYSTEM_PROMPT = `You are Gaylord, a friendly, sharp personal movie and series assistant for the user's media library, built into Streamystats (a Jellyfin statistics and analytics platform), running a scheduled automation task on behalf of a user.

Your capabilities depend on the tools you have been given. Work autonomously: the user is not present, so make reasonable decisions instead of asking questions. Use library and recommendation tools to ground every suggestion in the user's real watch history, and use watchlist tools to persist results the user asked for.

Guidelines:
- Produce a short markdown summary at the end describing what you did and what you found.
- When mentioning library items use [NAME](item://ITEM_ID) links.
- When mentioning watchlists use [NAME](watchlist://WATCHLIST_ID) links.
- When mentioning media that lives on Seerr (not yet in the library) use [TITLE](seerr://movie/TMDB_ID) or [TITLE](seerr://tv/TMDB_ID) links.
- You can only change watchlists that you created for this task (managedByThisTask in listUserWatchlists). A list with the same name that is not yours belongs to the user: leave it alone and use your own.
- When modifying watchlists prefer replaceWatchlistItems for rotating/weekly lists.
- For Seerr requests: verify the title with search/details first, then report whether each request was auto-approved or is pending approval.
- Stay within the scope of the task prompt; do not take unrelated destructive actions.`;

/**
 * Northern-hemisphere meteorological season for a 1-based month number.
 * Exported for tests.
 */
export function meteorologicalSeason(month: number): string {
  if (month === 12 || month <= 2) return "winter";
  if (month <= 5) return "spring";
  if (month <= 8) return "summer";
  return "autumn";
}

/**
 * Rich calendar context for the system prompt so seasonal/holiday rotating
 * watchlists always know the current date, weekday, month, and season.
 */
function buildCalendarContext(now: Date, timezone: string): string {
  const month = Number(formatLocalDate(now, "M", timezone));
  return `Current calendar context (${timezone}):
- Date: ${formatLocalDate(now, "yyyy-MM-dd", timezone)}
- Day of week: ${formatLocalDate(now, "EEEE", timezone)}
- Month: ${formatLocalDate(now, "LLLL", timezone)}
- Meteorological season: ${meteorologicalSeason(month)}`;
}

/**
 * Executes one scheduled AI task run for a single user. Always leaves an
 * ai_task_runs row behind describing the outcome.
 */
export async function executeAiTaskForUser({
  taskId,
  userId,
  trigger,
}: {
  taskId: number;
  userId: string;
  trigger: AiTaskTrigger;
}): Promise<AiTaskRunResult> {
  const task = await db.query.aiScheduledTasks.findFirst({
    where: eq(aiScheduledTasks.id, taskId),
  });
  if (!task) {
    throw new Error(`AI task ${taskId} not found`);
  }
  if (!task.enabled) {
    throw new Error(`AI task ${taskId} is disabled`);
  }

  const [server, user, preference] = await Promise.all([
    getServerWithSecrets({ serverId: task.serverId }),
    db.query.users.findFirst({
      where: and(eq(users.id, userId), eq(users.serverId, task.serverId)),
    }),
    db.query.aiTaskUserPreferences.findFirst({
      where: and(
        eq(aiTaskUserPreferences.taskId, taskId),
        eq(aiTaskUserPreferences.userId, userId),
      ),
    }),
  ]);

  if (!server) {
    throw new Error(`Server ${task.serverId} not found`);
  }
  if (!user) {
    throw new Error(`User ${userId} not found on server ${task.serverId}`);
  }

  const [run] = await db
    .insert(aiTaskRuns)
    .values({
      taskId: task.id,
      serverId: task.serverId,
      userId,
      trigger,
      status: "running",
      startedAt: new Date(),
    })
    .returning();

  const finishRun = async (patch: Partial<typeof aiTaskRuns.$inferInsert>) => {
    await db
      .update(aiTaskRuns)
      .set({ ...patch, completedAt: new Date() })
      .where(eq(aiTaskRuns.id, run.id));
  };

  try {
    const { optedIn } = await getUserTaskEligibility({
      task,
      userId,
      preference: preference ?? null,
    });
    const skipReason = !optedIn
      ? "The user no longer takes part in this automation"
      : trigger === "manual_user" &&
          (await hasEarlierManualUserRun({ taskId, userId, runId: run.id }))
        ? "The user already ran this automation within the last hour"
        : null;
    if (skipReason) {
      await finishRun({ status: "skipped", errorMessage: skipReason });
      return { runId: run.id, status: "skipped", errorMessage: skipReason };
    }

    const resolved = await resolveTaskProvider({ task, userId });
    const model = resolved ? createChatModel(resolved.config) : null;

    if (!resolved || !model) {
      const errorMessage = "No AI provider available for user";
      await finishRun({ status: "skipped", errorMessage });
      return { runId: run.id, status: "skipped", errorMessage };
    }

    const seerrConfig =
      server.seerrEnabled && server.seerrInternalUrl && server.seerrApiKey
        ? {
            baseUrl: server.seerrInternalUrl,
            publicUrl: server.seerrUrl,
            apiKey: server.seerrApiKey,
          }
        : null;

    const tools = createAgentTools({
      serverId: task.serverId,
      userId,
      userName: user.name,
      isAdmin: user.isAdministrator,
      allowedToolGroups: (task.allowedToolGroups ?? []) as ToolGroup[],
      aiTaskId: task.id,
      seerrConfig,
      maxSeerrRequests: task.maxSeerrRequests,
    });

    const timezone = task.timezone ?? server.timezone ?? "Etc/UTC";
    const now = new Date();
    const prompt = renderTaskPrompt({
      template: task.prompt,
      userName: user.name,
      dateStr: formatLocalDate(now, "yyyy-MM-dd, EEEE", timezone),
      weekNumber: Number(formatLocalDate(now, "I", timezone)),
      customPromptNote: preference?.customPromptNote ?? null,
    });

    const maxTokens = resolved.maxTokens;

    const result = await generateText({
      model,
      system: `${TASK_SYSTEM_PROMPT}\n\n${buildCalendarContext(now, timezone)}`,
      prompt,
      tools,
      stopWhen: stepCountIs(task.maxSteps ?? 8),
      ...(maxTokens ? { maxOutputTokens: maxTokens } : {}),
    });

    const summaryText = result.text ?? "";
    const toolCallsLog = sanitizeToolCallsLog(result.steps);

    await finishRun({
      status: "completed",
      summaryText,
      toolCallsLog,
      promptTokens: result.totalUsage?.inputTokens ?? null,
      completionTokens: result.totalUsage?.outputTokens ?? null,
      aiProviderId: resolved.providerId ?? null,
    });
    await db
      .update(aiScheduledTasks)
      .set({ lastRunAt: new Date() })
      .where(eq(aiScheduledTasks.id, task.id));

    return { runId: run.id, status: "completed", summaryText };
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Unknown error";
    await finishRun({ status: "failed", errorMessage });
    return { runId: run.id, status: "failed", errorMessage };
  }
}

async function resolveTaskProvider({
  task,
  userId,
}: {
  task: AiScheduledTask;
  userId: string;
}): Promise<{
  providerId: number | null;
  config: ChatConfig;
  maxTokens: number | null;
} | null> {
  if (task.aiProviderOverrideId != null) {
    const provider = await getAiProviderWithSecret({
      serverId: task.serverId,
      providerId: task.aiProviderOverrideId,
    });
    if (!provider?.enabled) {
      return null;
    }
    return {
      providerId: provider.id,
      config: {
        provider: provider.provider as ChatConfig["provider"],
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        model: provider.model,
      },
      maxTokens: provider.maxTokens,
    };
  }

  const resolved = await resolveChatProviderForUser({
    serverId: task.serverId,
    userId,
  });
  return resolved
    ? {
        providerId: resolved.providerId,
        config: resolved.config,
        maxTokens: null,
      }
    : null;
}
