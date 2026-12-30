import type { NextRequest } from "next/server";
import type { ChatProvider } from "@/lib/ai/providers";
import { requireAdmin } from "@/lib/api-auth";
import {
  createAiProvider,
  getAiProvidersForServer,
} from "@/lib/db/ai-providers";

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

/**
 * GET /api/servers/[serverId]/ai-providers
 * List configured AI providers (admin only, secrets masked).
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ serverId: string }> },
) {
  const { serverId: raw } = await params;
  const auth = await requireAdmin(raw);
  if (auth.error) return auth.error;

  const serverId = parseId(raw);
  if (serverId === null)
    return jsonResponse({ error: "Invalid server ID" }, 400);

  const providers = await getAiProvidersForServer({ serverId });
  return jsonResponse({ data: providers });
}

/**
 * POST /api/servers/[serverId]/ai-providers
 * Create a named AI provider (admin only).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ serverId: string }> },
) {
  const { serverId: raw } = await params;
  const auth = await requireAdmin(raw);
  if (auth.error) return auth.error;

  const serverId = parseId(raw);
  if (serverId === null)
    return jsonResponse({ error: "Invalid server ID" }, 400);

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
    slug,
    provider,
    baseUrl,
    apiKey,
    model,
    isDefault,
    enabled,
    maxTokens,
  } = body as Record<string, unknown>;

  if (typeof name !== "string" || name.trim() === "") {
    return jsonResponse({ error: "Name is required" }, 400);
  }
  if (
    typeof provider !== "string" ||
    !CHAT_PROVIDERS.includes(provider as ChatProvider)
  ) {
    return jsonResponse({ error: "Invalid provider" }, 400);
  }
  if (typeof model !== "string" || model.trim() === "") {
    return jsonResponse({ error: "Model is required" }, 400);
  }

  const created = await createAiProvider({
    serverId,
    name: name.trim(),
    slug:
      typeof slug === "string" && slug.trim() !== "" ? slug.trim() : undefined,
    provider: provider as ChatProvider,
    baseUrl:
      typeof baseUrl === "string" && baseUrl.trim() !== ""
        ? baseUrl.trim()
        : null,
    apiKey: typeof apiKey === "string" && apiKey.trim() !== "" ? apiKey : null,
    model: model.trim(),
    isDefault: isDefault === true,
    enabled: typeof enabled === "boolean" ? enabled : true,
    maxTokens:
      typeof maxTokens === "number" &&
      Number.isInteger(maxTokens) &&
      maxTokens > 0
        ? maxTokens
        : null,
  });

  return jsonResponse({ data: created }, 201);
}
