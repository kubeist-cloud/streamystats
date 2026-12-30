import type { NextRequest } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { getAiTaskById, upsertUserTaskPreference } from "@/lib/db/ai-tasks";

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

const MAX_NOTE_LENGTH = 1000;

type Params = { serverId: string; taskId: string };

/**
 * PUT /api/servers/[serverId]/ai-tasks/[taskId]/preference
 * Update the current user's own opt-in state and preference note.
 */
export async function PUT(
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

  let body: { optedIn?: unknown; customPromptNote?: unknown };
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  if (typeof body.optedIn !== "boolean") {
    return jsonResponse({ error: "optedIn (boolean) is required" }, 400);
  }

  let customPromptNote: string | null = null;
  if (typeof body.customPromptNote === "string") {
    customPromptNote = body.customPromptNote.trim().slice(0, MAX_NOTE_LENGTH);
    if (!customPromptNote) customPromptNote = null;
  }

  const preference = await upsertUserTaskPreference({
    taskId,
    userId: session.id,
    optedIn: body.optedIn,
    customPromptNote,
  });

  return jsonResponse({ data: preference });
}
