import type { NextRequest } from "next/server";
import { resolveChatProviderForUser } from "@/lib/ai/resolve-provider";
import { requireAuth } from "@/lib/api-auth";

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
 * GET /api/servers/[serverId]/ai-providers/me
 * The AI provider the current user resolves to (secrets never exposed).
 * Supports session cookie and MediaBrowser token auth.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ serverId: string }> },
) {
  const { serverId: raw } = await params;
  const auth = await requireAuth(request, raw);
  if (auth.error) return auth.error;

  const serverId = parseId(raw);
  if (serverId === null)
    return jsonResponse({ error: "Invalid server ID" }, 400);

  const resolved = await resolveChatProviderForUser({
    serverId,
    userId: auth.session.id,
  });

  if (!resolved) {
    return jsonResponse({ data: { configured: false, provider: null } });
  }

  return jsonResponse({
    data: {
      configured: true,
      provider: {
        name: resolved.name,
        model: resolved.model,
        provider: resolved.config.provider,
        matchedGroup: resolved.matchedGroup,
        source: resolved.source,
      },
    },
  });
}
