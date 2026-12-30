import type { NextRequest } from "next/server";
import type { ChatProvider } from "@/lib/ai/providers";
import { requireAdmin } from "@/lib/api-auth";
import { deleteAiProvider, updateAiProvider } from "@/lib/db/ai-providers";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const CHAT_PROVIDERS: ChatProvider[] = [
  "openai-compatible",
  "ollama",
  "anthropic",
  "gemini",
];

function parseId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

interface RouteParams {
  params: Promise<{ serverId: string; providerId: string }>;
}

/**
 * PATCH /api/servers/[serverId]/ai-providers/[providerId]
 * Partially update an AI provider (admin only). apiKey is only replaced
 * when a non-empty string is provided; pass null to clear it.
 */
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  const { serverId: rawServer, providerId: rawProvider } = await params;
  const auth = await requireAdmin(rawServer);
  if (auth.error) return auth.error;

  const serverId = parseId(rawServer);
  const providerId = parseId(rawProvider);
  if (serverId === null || providerId === null) {
    return jsonResponse({ error: "Invalid ID" }, 400);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }
  if (!body || typeof body !== "object") {
    return jsonResponse({ error: "Request body must be an object" }, 400);
  }

  const {
    name,
    provider,
    baseUrl,
    apiKey,
    model,
    isDefault,
    enabled,
    maxTokens,
  } = body as Record<string, unknown>;

  if (
    provider !== undefined &&
    (typeof provider !== "string" ||
      !CHAT_PROVIDERS.includes(provider as ChatProvider))
  ) {
    return jsonResponse({ error: "Invalid provider" }, 400);
  }

  const updated = await updateAiProvider({
    serverId,
    providerId,
    name: typeof name === "string" ? name.trim() : undefined,
    provider: provider as ChatProvider | undefined,
    baseUrl:
      baseUrl === null
        ? null
        : typeof baseUrl === "string"
          ? baseUrl.trim()
          : undefined,
    apiKey:
      apiKey === null
        ? null
        : typeof apiKey === "string" && apiKey.trim() !== ""
          ? apiKey
          : undefined,
    model: typeof model === "string" ? model.trim() : undefined,
    isDefault: typeof isDefault === "boolean" ? isDefault : undefined,
    enabled: typeof enabled === "boolean" ? enabled : undefined,
    maxTokens:
      maxTokens === null
        ? null
        : typeof maxTokens === "number" &&
            Number.isInteger(maxTokens) &&
            maxTokens > 0
          ? maxTokens
          : undefined,
  });

  if (!updated) {
    return jsonResponse({ error: "Provider not found" }, 404);
  }

  return jsonResponse({ data: updated });
}

/**
 * DELETE /api/servers/[serverId]/ai-providers/[providerId]
 */
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  const { serverId: rawServer, providerId: rawProvider } = await params;
  const auth = await requireAdmin(rawServer);
  if (auth.error) return auth.error;

  const serverId = parseId(rawServer);
  const providerId = parseId(rawProvider);
  if (serverId === null || providerId === null) {
    return jsonResponse({ error: "Invalid ID" }, 400);
  }

  const deleted = await deleteAiProvider({ serverId, providerId });
  if (!deleted) {
    return jsonResponse({ error: "Provider not found" }, 404);
  }

  return jsonResponse({ data: { deleted: true } });
}
