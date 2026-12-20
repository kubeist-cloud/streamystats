import type { NextRequest } from "next/server";
import { requireAdmin } from "@/lib/api-auth";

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

  const jobServerUrl =
    process.env.JOB_SERVER_URL && process.env.JOB_SERVER_URL !== "undefined"
      ? process.env.JOB_SERVER_URL
      : "http://localhost:3005";

  try {
    const response = await fetch(
      `${jobServerUrl}/api/jobs/trigger-authentik-sync`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverId }),
        signal: AbortSignal.timeout(10000),
      },
    );

    const data: unknown = await response.json().catch(() => null);

    if (!response.ok) {
      return jsonResponse(
        { error: "Failed to trigger authentik sync" },
        response.status,
      );
    }

    return jsonResponse({ data });
  } catch {
    return jsonResponse({ error: "Job server unreachable" }, 502);
  }
}
