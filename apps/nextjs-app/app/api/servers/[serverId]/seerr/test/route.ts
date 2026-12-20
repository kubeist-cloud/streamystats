import type { NextRequest } from "next/server";
import { requireAdmin } from "@/lib/api-auth";
import { getServerWithSecrets } from "@/lib/db/server";
import { createSeerrClient } from "@/lib/seerr/client";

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
 * POST /api/servers/[serverId]/seerr/test
 * Test the configured Seerr connection (admin only).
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

  const server = await getServerWithSecrets({ serverId });
  if (!server) return jsonResponse({ error: "Server not found" }, 404);

  const baseUrl = server.seerrInternalUrl ?? server.seerrUrl;
  if (!baseUrl || !server.seerrApiKey) {
    return jsonResponse(
      { error: "Seerr is not configured for this server" },
      400,
    );
  }

  const client = createSeerrClient({
    baseUrl,
    publicUrl: server.seerrUrl,
    apiKey: server.seerrApiKey,
  });
  const result = await client.testConnection();

  return jsonResponse({ data: result }, result.ok ? 200 : 502);
}
