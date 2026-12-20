import type { NextRequest } from "next/server";
import { requireAdmin } from "@/lib/api-auth";
import { getServer, saveSeerrConfig } from "@/lib/db/server";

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

const isHttpUrl = (value: string) =>
  value.startsWith("http://") || value.startsWith("https://");

/**
 * GET /api/servers/[serverId]/seerr
 * Seerr integration settings for this server (admin only, key masked).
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
      seerrUrl: server.seerrUrl,
      seerrInternalUrl: server.seerrInternalUrl,
      seerrEnabled: server.seerrEnabled,
      hasSeerrApiKey: server.hasSeerrApiKey,
    },
  });
}

/**
 * PUT /api/servers/[serverId]/seerr
 * Save Seerr integration settings (admin only). Omit apiKey or send "" to keep
 * the stored key; send null to clear it.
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

  const { seerrUrl, seerrInternalUrl, apiKey, enabled } = body as Record<
    string,
    unknown
  >;

  if (seerrUrl !== null && typeof seerrUrl !== "string") {
    return jsonResponse({ error: "seerrUrl must be a string or null" }, 400);
  }
  if (seerrInternalUrl !== null && typeof seerrInternalUrl !== "string") {
    return jsonResponse(
      { error: "seerrInternalUrl must be a string or null" },
      400,
    );
  }
  if (typeof enabled !== "boolean") {
    return jsonResponse({ error: "enabled must be a boolean" }, 400);
  }
  if (apiKey !== undefined && apiKey !== null && typeof apiKey !== "string") {
    return jsonResponse({ error: "apiKey must be a string or null" }, 400);
  }

  const trimmedUrl =
    typeof seerrUrl === "string" && seerrUrl.trim() !== ""
      ? seerrUrl.trim()
      : null;
  const trimmedInternalUrl =
    typeof seerrInternalUrl === "string" && seerrInternalUrl.trim() !== ""
      ? seerrInternalUrl.trim()
      : null;

  for (const [field, value] of [
    ["seerrUrl", trimmedUrl],
    ["seerrInternalUrl", trimmedInternalUrl],
  ] as const) {
    if (value !== null && !isHttpUrl(value)) {
      return jsonResponse(
        { error: `${field} must start with http:// or https://` },
        400,
      );
    }
  }

  await saveSeerrConfig({
    serverId,
    seerrUrl: trimmedUrl,
    seerrInternalUrl: trimmedInternalUrl,
    seerrApiKey:
      apiKey === null
        ? null
        : typeof apiKey === "string" && apiKey.trim() !== ""
          ? apiKey.trim()
          : undefined,
    seerrEnabled: enabled,
  });

  return jsonResponse({ data: { saved: true } });
}
