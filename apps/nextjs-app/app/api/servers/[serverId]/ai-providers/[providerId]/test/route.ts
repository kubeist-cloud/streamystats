import type { NextRequest } from "next/server";
import type { ChatProvider } from "@/lib/ai/providers";
import { requireAdmin } from "@/lib/api-auth";
import { getAiProviderWithSecret } from "@/lib/db/ai-providers";
import { testChatConnection } from "@/lib/db/server";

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

/**
 * POST /api/servers/[serverId]/ai-providers/[providerId]/test
 * Test the provider's connectivity using its stored credentials (admin only).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ serverId: string; providerId: string }> },
) {
  const { serverId: rawServer, providerId: rawProvider } = await params;
  const auth = await requireAdmin(rawServer);
  if (auth.error) return auth.error;

  const serverId = parseId(rawServer);
  const providerId = parseId(rawProvider);
  if (serverId === null || providerId === null) {
    return jsonResponse({ error: "Invalid ID" }, 400);
  }

  const provider = await getAiProviderWithSecret({ serverId, providerId });
  if (!provider) {
    return jsonResponse({ error: "Provider not found" }, 404);
  }

  const result = await testChatConnection({
    config: {
      provider: provider.provider as ChatProvider,
      baseUrl: provider.baseUrl ?? "",
      apiKey: provider.apiKey ?? undefined,
      model: provider.model,
    },
  });

  return jsonResponse(result);
}
