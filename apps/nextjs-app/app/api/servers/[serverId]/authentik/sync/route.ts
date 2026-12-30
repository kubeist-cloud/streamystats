import type { NextRequest } from "next/server";
import { requireAdmin } from "@/lib/api-auth";
import { postToJobServer } from "@/lib/job-server";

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
 * POST /api/servers/[serverId]/authentik/sync
 * Queue an authentik group sync on the job server (admin only).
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

  const result = await postToJobServer("/api/jobs/trigger-authentik-sync", {
    serverId,
  });
  if (!result.ok) {
    return jsonResponse(
      { error: "Failed to trigger authentik sync" },
      result.status,
    );
  }
  return jsonResponse({ data: result.data });
}
