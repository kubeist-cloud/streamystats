import "server-only";

import {
  aiProviderGroupRules,
  aiProviders,
  db,
  servers,
  userExternalGroups,
} from "@streamystats/database";
import { and, asc, eq } from "drizzle-orm";
import type { ChatConfig, ChatProvider } from "./providers";

export interface ResolvedChatProvider {
  providerId: number | null;
  name: string;
  model: string;
  config: ChatConfig;
  matchedGroup: string | null;
  source: "rule" | "default" | "legacy";
}

export interface ProviderRuleLike {
  id: number;
  groupName: string;
  aiProviderId: number;
  priority: number;
  enabled: boolean;
}

export interface ProviderLike {
  id: number;
  name: string;
  provider: string;
  baseUrl: string | null;
  apiKey: string | null;
  model: string;
  isDefault: boolean;
  enabled: boolean;
  maxTokens: number | null;
}

/**
 * Pure resolution: pick the provider a user with these groups should get.
 * Rules are evaluated lowest-priority-number first; the first rule whose
 * group the user belongs to (case-insensitive) wins. When no rule matches,
 * the enabled provider flagged isDefault is the fallback. Disabled rules and
 * providers never match.
 */
export function selectProviderForGroups({
  userGroups,
  rules,
  providers,
}: {
  userGroups: string[];
  rules: ProviderRuleLike[];
  providers: ProviderLike[];
}): { provider: ProviderLike; matchedGroup: string | null } | null {
  const enabledProviders = new Map(
    providers.filter((p) => p.enabled).map((p) => [p.id, p]),
  );

  const userGroupSet = new Set(userGroups.map((g) => g.toLowerCase()));

  const orderedRules = rules
    .filter((r) => r.enabled)
    .slice()
    .sort((a, b) => a.priority - b.priority || a.id - b.id);

  for (const rule of orderedRules) {
    if (!userGroupSet.has(rule.groupName.toLowerCase())) continue;
    const provider = enabledProviders.get(rule.aiProviderId);
    if (provider) {
      return { provider, matchedGroup: rule.groupName };
    }
  }

  const defaultProvider = providers.find((p) => p.enabled && p.isDefault);
  if (defaultProvider) {
    return { provider: defaultProvider, matchedGroup: null };
  }

  return null;
}

function toResolved(
  provider: ProviderLike,
  matchedGroup: string | null,
  source: ResolvedChatProvider["source"],
): ResolvedChatProvider {
  return {
    providerId: provider.id,
    name: provider.name,
    model: provider.model,
    config: {
      provider: provider.provider as ChatProvider,
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      model: provider.model,
    },
    matchedGroup,
    source,
  };
}

/**
 * Resolves which AI provider a user on this server should get:
 * 1. First enabled group rule (priority ASC) matching the user's synced
 *    external groups wins.
 * 2. Otherwise the enabled provider flagged as default.
 * 3. When the server has no ai_providers rows at all, fall back to the
 *    legacy servers.chat_* columns so existing installs keep working.
 * 4. Otherwise null - chat is unavailable for this user.
 */
export async function resolveChatProviderForUser({
  serverId,
  userId,
}: {
  serverId: number;
  userId: string;
}): Promise<ResolvedChatProvider | null> {
  const providers = await db
    .select()
    .from(aiProviders)
    .where(eq(aiProviders.serverId, serverId));

  // Legacy safety net: only when no provider rows exist at all
  if (providers.length === 0) {
    const server = await db.query.servers.findFirst({
      where: eq(servers.id, serverId),
    });

    if (server?.chatProvider && server.chatModel) {
      return {
        providerId: null,
        name: `${server.chatProvider} (legacy)`,
        model: server.chatModel,
        config: {
          provider: server.chatProvider as ChatProvider,
          baseUrl: server.chatBaseUrl,
          apiKey: server.chatApiKey,
          model: server.chatModel,
        },
        matchedGroup: null,
        source: "legacy",
      };
    }

    return null;
  }

  const [rules, groupRows] = await Promise.all([
    db
      .select()
      .from(aiProviderGroupRules)
      .where(eq(aiProviderGroupRules.serverId, serverId))
      .orderBy(
        asc(aiProviderGroupRules.priority),
        asc(aiProviderGroupRules.id),
      ),
    db
      .selectDistinct({ groupName: userExternalGroups.groupName })
      .from(userExternalGroups)
      .where(
        and(
          eq(userExternalGroups.serverId, serverId),
          eq(userExternalGroups.userId, userId),
        ),
      ),
  ]);

  const selected = selectProviderForGroups({
    userGroups: groupRows.map((r) => r.groupName),
    rules,
    providers,
  });

  if (!selected) {
    return null;
  }

  return toResolved(
    selected.provider,
    selected.matchedGroup,
    selected.matchedGroup === null ? "default" : "rule",
  );
}
