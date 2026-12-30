import type { NextRequest } from "next/server";
import { requireAdmin } from "@/lib/api-auth";
import {
  type GroupRuleInput,
  getGroupRulesForServer,
  getKnownGroupsForServer,
  replaceGroupRulesForServer,
  UnknownRuleProviderError,
} from "@/lib/db/ai-providers";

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
 * GET /api/servers/[serverId]/ai-providers/rules
 * List group → provider rules plus every known group name (admin only).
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

  const [rules, knownGroups] = await Promise.all([
    getGroupRulesForServer({ serverId }),
    getKnownGroupsForServer({ serverId }),
  ]);

  return jsonResponse({ data: { rules, knownGroups } });
}

/**
 * PUT /api/servers/[serverId]/ai-providers/rules
 * Replace the full rule set atomically (admin only).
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

  const { rules } = body as Record<string, unknown>;
  if (!Array.isArray(rules)) {
    return jsonResponse({ error: "rules must be an array" }, 400);
  }

  const parsed: GroupRuleInput[] = [];
  for (const item of rules) {
    if (!item || typeof item !== "object") {
      return jsonResponse({ error: "Each rule must be an object" }, 400);
    }
    const rule = item as Record<string, unknown>;
    if (typeof rule.groupName !== "string" || rule.groupName.trim() === "") {
      return jsonResponse({ error: "Each rule needs a groupName" }, 400);
    }
    if (
      typeof rule.aiProviderId !== "number" ||
      !Number.isInteger(rule.aiProviderId) ||
      rule.aiProviderId <= 0
    ) {
      return jsonResponse(
        { error: "Each rule needs a valid aiProviderId" },
        400,
      );
    }
    parsed.push({
      groupName: rule.groupName.trim(),
      aiProviderId: rule.aiProviderId,
      priority:
        typeof rule.priority === "number" && Number.isInteger(rule.priority)
          ? rule.priority
          : 100,
      enabled: typeof rule.enabled === "boolean" ? rule.enabled : true,
    });
  }

  try {
    const replaced = await replaceGroupRulesForServer({
      serverId,
      rules: parsed,
    });
    return jsonResponse({ data: { rules: replaced } });
  } catch (error) {
    if (error instanceof UnknownRuleProviderError) {
      return jsonResponse({ error: error.message }, 400);
    }
    throw error;
  }
}
