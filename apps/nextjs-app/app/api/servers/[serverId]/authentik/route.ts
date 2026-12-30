import type { NextRequest } from "next/server";
import { requireAdmin } from "@/lib/api-auth";
import { saveAuthentikConfig } from "@/lib/db/ai-providers";
import { getServer } from "@/lib/db/server";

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
 * GET /api/servers/[serverId]/authentik
 * Authentik connection settings for this server (admin only, token masked).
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

  const server = await getServer({ serverId });
  if (!server) return jsonResponse({ error: "Server not found" }, 404);

  return jsonResponse({
    data: {
      authentikUrl: server.authentikUrl,
      authentikSyncEnabled: server.authentikSyncEnabled,
      authentikLastSyncedAt: server.authentikLastSyncedAt,
      hasAuthentikApiToken: server.hasAuthentikApiToken,
    },
  });
}

/**
 * PUT /api/servers/[serverId]/authentik
 * Save authentik connection settings (admin only). Omit apiToken or send ""
 * to keep the stored token; send null to clear it.
 */
export async function PUT(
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

  const { authentikUrl, apiToken, syncEnabled } = body as Record<
    string,
    unknown
  >;

  if (authentikUrl !== null && typeof authentikUrl !== "string") {
    return jsonResponse(
      { error: "authentikUrl must be a string or null" },
      400,
    );
  }
  if (typeof syncEnabled !== "boolean") {
    return jsonResponse({ error: "syncEnabled must be a boolean" }, 400);
  }

  const trimmedUrl =
    typeof authentikUrl === "string" && authentikUrl.trim() !== ""
      ? authentikUrl.trim()
      : null;

  if (
    trimmedUrl !== null &&
    !trimmedUrl.startsWith("http://") &&
    !trimmedUrl.startsWith("https://")
  ) {
    return jsonResponse(
      { error: "authentikUrl must start with http:// or https://" },
      400,
    );
  }

  await saveAuthentikConfig({
    serverId,
    authentikUrl: trimmedUrl,
    apiToken:
      apiToken === null
        ? null
        : typeof apiToken === "string" && apiToken.trim() !== ""
          ? apiToken
          : undefined,
    syncEnabled,
  });

  return jsonResponse({ data: { saved: true } });
}
