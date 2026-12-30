import "server-only";

import {
  type AiProvider,
  type AiProviderGroupRule,
  aiProviderGroupRules,
  aiProviders,
  db,
  servers,
  userExternalGroups,
} from "@streamystats/database";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { effectiveBaseUrl } from "@/lib/ai/endpoint";
import type { ChatProvider } from "@/lib/ai/providers";

export type AiProviderPublic = Omit<AiProvider, "apiKey"> & {
  hasApiKey: boolean;
};

export interface AiProviderGroupRuleWithProvider extends AiProviderGroupRule {
  providerName: string | null;
}

export interface GroupRuleInput {
  groupName: string;
  aiProviderId: number;
  priority: number;
  enabled: boolean;
}

function toPublic(provider: AiProvider): AiProviderPublic {
  const { apiKey, ...rest } = provider;
  return { ...rest, hasApiKey: Boolean(apiKey) };
}

function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "provider";
}

/** Whether an update points a provider at another service or address. */
export function movesToOtherEndpoint(
  current: Pick<AiProvider, "provider" | "baseUrl">,
  next: { provider?: string; baseUrl?: string | null },
): boolean {
  const provider = next.provider ?? current.provider;
  const baseUrl = next.baseUrl === undefined ? current.baseUrl : next.baseUrl;
  return (
    provider !== current.provider ||
    effectiveBaseUrl(provider, baseUrl) !==
      effectiveBaseUrl(current.provider, current.baseUrl)
  );
}

export const getAiProvidersForServer = async ({
  serverId,
}: {
  serverId: number;
}): Promise<AiProviderPublic[]> => {
  const rows = await db
    .select()
    .from(aiProviders)
    .where(eq(aiProviders.serverId, serverId))
    .orderBy(asc(aiProviders.id));
  return rows.map(toPublic);
};

/**
 * Full provider row including the API key. Server-side use only —
 * never return this to route handlers or client components.
 */
export const getAiProviderWithSecret = async ({
  serverId,
  providerId,
}: {
  serverId: number;
  providerId: number;
}): Promise<AiProvider | undefined> => {
  const rows = await db
    .select()
    .from(aiProviders)
    .where(
      and(eq(aiProviders.serverId, serverId), eq(aiProviders.id, providerId)),
    )
    .limit(1);
  return rows[0];
};

export const hasAnyEnabledProvider = async ({
  serverId,
}: {
  serverId: number;
}): Promise<boolean> => {
  const rows = await db
    .select({ id: aiProviders.id })
    .from(aiProviders)
    .where(
      and(eq(aiProviders.serverId, serverId), eq(aiProviders.enabled, true)),
    )
    .limit(1);
  return rows.length > 0;
};

export const createAiProvider = async ({
  serverId,
  name,
  slug,
  provider,
  baseUrl,
  apiKey,
  model,
  isDefault,
  enabled,
  maxTokens,
}: {
  serverId: number;
  name: string;
  slug?: string;
  provider: ChatProvider;
  baseUrl?: string | null;
  apiKey?: string | null;
  model: string;
  isDefault?: boolean;
  enabled?: boolean;
  maxTokens?: number | null;
}): Promise<AiProviderPublic> => {
  const baseSlug = slugify(slug ?? name);

  return await db.transaction(async (tx) => {
    // Resolve slug collisions deterministically: base, base-2, base-3, ...
    const existingSlugs = new Set(
      (
        await tx
          .select({ slug: aiProviders.slug })
          .from(aiProviders)
          .where(eq(aiProviders.serverId, serverId))
      ).map((r) => r.slug),
    );
    let finalSlug = baseSlug;
    let counter = 2;
    while (existingSlugs.has(finalSlug)) {
      finalSlug = `${baseSlug}-${counter}`;
      counter += 1;
    }

    if (isDefault) {
      await tx
        .update(aiProviders)
        .set({ isDefault: false })
        .where(
          and(
            eq(aiProviders.serverId, serverId),
            eq(aiProviders.isDefault, true),
          ),
        );
    }

    const [created] = await tx
      .insert(aiProviders)
      .values({
        serverId,
        name,
        slug: finalSlug,
        provider,
        baseUrl: baseUrl ?? null,
        apiKey: apiKey ?? null,
        model,
        isDefault: isDefault ?? false,
        enabled: enabled ?? true,
        maxTokens: maxTokens ?? null,
      })
      .returning();

    return toPublic(created);
  });
};

export const updateAiProvider = async ({
  serverId,
  providerId,
  name,
  provider,
  baseUrl,
  apiKey,
  model,
  isDefault,
  enabled,
  maxTokens,
}: {
  serverId: number;
  providerId: number;
  name?: string;
  provider?: ChatProvider;
  baseUrl?: string | null;
  // undefined keeps the stored key (unless provider or endpoint change), null
  // clears it
  apiKey?: string | null;
  model?: string;
  isDefault?: boolean;
  enabled?: boolean;
  maxTokens?: number | null;
}): Promise<AiProviderPublic | undefined> => {
  return await db.transaction(async (tx) => {
    const existing = await tx
      .select()
      .from(aiProviders)
      .where(
        and(eq(aiProviders.serverId, serverId), eq(aiProviders.id, providerId)),
      )
      .limit(1);

    if (!existing[0]) {
      return undefined;
    }

    if (isDefault === true) {
      await tx
        .update(aiProviders)
        .set({ isDefault: false })
        .where(
          and(
            eq(aiProviders.serverId, serverId),
            eq(aiProviders.isDefault, true),
            ne(aiProviders.id, providerId),
          ),
        );
    }

    const updateData: Partial<typeof aiProviders.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (name !== undefined) updateData.name = name;
    if (provider !== undefined) updateData.provider = provider;
    if (baseUrl !== undefined) updateData.baseUrl = baseUrl;
    if (apiKey !== undefined) {
      updateData.apiKey = apiKey;
    } else if (movesToOtherEndpoint(existing[0], { provider, baseUrl })) {
      // The stored key belongs to the old endpoint; never send it elsewhere.
      updateData.apiKey = null;
    }
    if (model !== undefined) updateData.model = model;
    if (isDefault !== undefined) updateData.isDefault = isDefault;
    if (enabled !== undefined) updateData.enabled = enabled;
    if (maxTokens !== undefined) updateData.maxTokens = maxTokens;

    const [updated] = await tx
      .update(aiProviders)
      .set(updateData)
      .where(eq(aiProviders.id, providerId))
      .returning();

    return updated ? toPublic(updated) : undefined;
  });
};

export const deleteAiProvider = async ({
  serverId,
  providerId,
}: {
  serverId: number;
  providerId: number;
}): Promise<boolean> => {
  const deleted = await db
    .delete(aiProviders)
    .where(
      and(eq(aiProviders.serverId, serverId), eq(aiProviders.id, providerId)),
    )
    .returning({ id: aiProviders.id });
  return deleted.length > 0;
};

export const getGroupRulesForServer = async ({
  serverId,
}: {
  serverId: number;
}): Promise<AiProviderGroupRuleWithProvider[]> => {
  const rows = await db
    .select({
      rule: aiProviderGroupRules,
      providerName: aiProviders.name,
    })
    .from(aiProviderGroupRules)
    .leftJoin(
      aiProviders,
      and(
        eq(aiProviderGroupRules.aiProviderId, aiProviders.id),
        eq(aiProviders.serverId, aiProviderGroupRules.serverId),
      ),
    )
    .where(eq(aiProviderGroupRules.serverId, serverId))
    .orderBy(asc(aiProviderGroupRules.priority), asc(aiProviderGroupRules.id));

  return rows.map(({ rule, providerName }) => ({
    ...rule,
    providerName: providerName ?? null,
  }));
};

/** A rule names a provider that this server does not have. */
export class UnknownRuleProviderError extends Error {
  constructor() {
    super("A rule refers to a provider that does not exist on this server");
    this.name = "UnknownRuleProviderError";
  }
}

/**
 * Replaces all group rules for a server atomically. Rejects the whole set
 * when a rule refers to a provider of another server.
 */
export const replaceGroupRulesForServer = async ({
  serverId,
  rules,
}: {
  serverId: number;
  rules: GroupRuleInput[];
}): Promise<AiProviderGroupRuleWithProvider[]> => {
  await db.transaction(async (tx) => {
    const providerIds = [...new Set(rules.map((rule) => rule.aiProviderId))];
    if (providerIds.length > 0) {
      const own = await tx
        .select({ id: aiProviders.id })
        .from(aiProviders)
        .where(
          and(
            eq(aiProviders.serverId, serverId),
            inArray(aiProviders.id, providerIds),
          ),
        );
      if (own.length !== providerIds.length) {
        throw new UnknownRuleProviderError();
      }
    }

    await tx
      .delete(aiProviderGroupRules)
      .where(eq(aiProviderGroupRules.serverId, serverId));

    if (rules.length > 0) {
      await tx.insert(aiProviderGroupRules).values(
        rules.map((rule) => ({
          serverId,
          groupName: rule.groupName,
          aiProviderId: rule.aiProviderId,
          priority: rule.priority,
          enabled: rule.enabled,
        })),
      );
    }
  });

  return await getGroupRulesForServer({ serverId });
};

/**
 * Distinct group names known for this server - groups synced from authentik
 * plus any names already used in rules.
 */
export const getKnownGroupsForServer = async ({
  serverId,
}: {
  serverId: number;
}): Promise<string[]> => {
  const rows = await db
    .selectDistinct({ groupName: userExternalGroups.groupName })
    .from(userExternalGroups)
    .where(eq(userExternalGroups.serverId, serverId));

  const ruleRows = await db
    .selectDistinct({ groupName: aiProviderGroupRules.groupName })
    .from(aiProviderGroupRules)
    .where(eq(aiProviderGroupRules.serverId, serverId));

  const names = new Set([
    ...rows.map((r) => r.groupName),
    ...ruleRows.map((r) => r.groupName),
  ]);
  return [...names].sort((a, b) => a.localeCompare(b));
};

/**
 * External group names a single user belongs to on this server.
 */
export const getUserGroupsForServer = async ({
  serverId,
  userId,
}: {
  serverId: number;
  userId: string;
}): Promise<string[]> => {
  const rows = await db
    .selectDistinct({ groupName: userExternalGroups.groupName })
    .from(userExternalGroups)
    .where(
      and(
        eq(userExternalGroups.serverId, serverId),
        eq(userExternalGroups.userId, userId),
      ),
    );
  return rows.map((r) => r.groupName);
};

/**
 * Updates the authentik connection settings on the server.
 * apiToken === undefined keeps the stored token; null clears it.
 */
export const saveAuthentikConfig = async ({
  serverId,
  authentikUrl,
  apiToken,
  syncEnabled,
}: {
  serverId: number;
  authentikUrl: string | null;
  apiToken?: string | null;
  syncEnabled: boolean;
}): Promise<void> => {
  const updateData: Partial<typeof servers.$inferInsert> = {
    authentikUrl: authentikUrl ? authentikUrl.replace(/\/+$/, "") : null,
    authentikSyncEnabled: syncEnabled,
    updatedAt: new Date(),
  };
  if (apiToken !== undefined) {
    updateData.authentikApiToken = apiToken;
  }

  await db.update(servers).set(updateData).where(eq(servers.id, serverId));
};
