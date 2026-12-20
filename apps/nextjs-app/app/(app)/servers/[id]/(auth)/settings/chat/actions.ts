"use server";

import { revalidatePath } from "next/cache";
import { resolveChatProviderForUser } from "@/lib/ai/resolve-provider";
import {
  createAiProvider,
  deleteAiProvider,
  type GroupRuleInput,
  getAiProviderWithSecret,
  replaceGroupRulesForServer,
  saveAuthentikConfig,
  updateAiProvider,
} from "@/lib/db/ai-providers";
import {
  type ChatAIConfig,
  type ChatProvider,
  clearChatConfig as clearChatConfigDb,
  getChatConfig as getChatConfigDb,
  saveChatConfig as saveChatConfigDb,
  testChatConnection as testChatConnectionDb,
} from "@/lib/db/server";
import { isUserAdmin } from "@/lib/db/users";

export type { ChatAIConfig, ChatProvider };

export async function saveChatConfigAction(
  serverId: number,
  config: ChatAIConfig,
) {
  const isAdmin = await isUserAdmin(serverId);
  if (!isAdmin) {
    throw new Error("Admin privileges required");
  }
  return await saveChatConfigDb({ serverId, config });
}

export async function clearChatConfigAction(serverId: number) {
  const isAdmin = await isUserAdmin(serverId);
  if (!isAdmin) {
    throw new Error("Admin privileges required");
  }
  return await clearChatConfigDb({ serverId });
}

export async function testChatConnectionAction(
  serverId: number,
  config: ChatAIConfig,
): Promise<{ success: boolean; message: string }> {
  const isAdmin = await isUserAdmin(serverId);
  if (!isAdmin) {
    throw new Error("Admin privileges required");
  }
  if (config.provider === "gemini" && !config.apiKey) {
    const saved = await getChatConfigDb({ serverId });
    // Reuse a saved secret only for the provider and endpoint it belongs to.
    if (
      saved?.provider === config.provider &&
      saved.baseUrl.replace(/\/+$/, "") === config.baseUrl.replace(/\/+$/, "")
    ) {
      return await testChatConnectionDb({
        config: { ...config, apiKey: saved.apiKey },
      });
    }
  }
  return await testChatConnectionDb({ config });
}

export interface AiProviderInput {
  name: string;
  slug?: string;
  provider: ChatProvider;
  baseUrl?: string | null;
  apiKey?: string | null;
  model: string;
  isDefault?: boolean;
  enabled?: boolean;
  maxTokens?: number | null;
}

export async function createAiProviderAction(
  serverId: number,
  input: AiProviderInput,
) {
  const isAdmin = await isUserAdmin(serverId);
  if (!isAdmin) {
    throw new Error("Admin privileges required");
  }
  const created = await createAiProvider({ serverId, ...input });
  revalidatePath(`/servers/${serverId}/settings/chat`);
  return created;
}

export async function updateAiProviderAction(
  serverId: number,
  providerId: number,
  input: Partial<AiProviderInput>,
) {
  const isAdmin = await isUserAdmin(serverId);
  if (!isAdmin) {
    throw new Error("Admin privileges required");
  }
  const updated = await updateAiProvider({ serverId, providerId, ...input });
  if (!updated) {
    throw new Error("Provider not found");
  }
  revalidatePath(`/servers/${serverId}/settings/chat`);
  return updated;
}

export async function deleteAiProviderAction(
  serverId: number,
  providerId: number,
) {
  const isAdmin = await isUserAdmin(serverId);
  if (!isAdmin) {
    throw new Error("Admin privileges required");
  }
  const deleted = await deleteAiProvider({ serverId, providerId });
  if (!deleted) {
    throw new Error("Provider not found");
  }
  revalidatePath(`/servers/${serverId}/settings/chat`);
}

export async function testAiProviderAction(
  serverId: number,
  providerId: number,
): Promise<{ success: boolean; message: string }> {
  const isAdmin = await isUserAdmin(serverId);
  if (!isAdmin) {
    throw new Error("Admin privileges required");
  }
  const provider = await getAiProviderWithSecret({ serverId, providerId });
  if (!provider) {
    return { success: false, message: "Provider not found" };
  }
  return await testChatConnectionDb({
    config: {
      provider: provider.provider as ChatProvider,
      baseUrl: provider.baseUrl ?? "",
      apiKey: provider.apiKey ?? undefined,
      model: provider.model,
    },
  });
}

export async function saveGroupRulesAction(
  serverId: number,
  rules: GroupRuleInput[],
) {
  const isAdmin = await isUserAdmin(serverId);
  if (!isAdmin) {
    throw new Error("Admin privileges required");
  }
  const replaced = await replaceGroupRulesForServer({ serverId, rules });
  revalidatePath(`/servers/${serverId}/settings/chat`);
  return replaced;
}

export async function saveAuthentikConfigAction(
  serverId: number,
  config: {
    authentikUrl: string | null;
    apiToken?: string | null;
    syncEnabled: boolean;
  },
) {
  const isAdmin = await isUserAdmin(serverId);
  if (!isAdmin) {
    throw new Error("Admin privileges required");
  }
  await saveAuthentikConfig({ serverId, ...config });
  revalidatePath(`/servers/${serverId}/settings/chat`);
}

export async function triggerAuthentikSyncAction(
  serverId: number,
): Promise<{ success: boolean; message: string }> {
  const isAdmin = await isUserAdmin(serverId);
  if (!isAdmin) {
    throw new Error("Admin privileges required");
  }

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

    if (!response.ok) {
      return { success: false, message: "Failed to trigger authentik sync" };
    }
    return { success: true, message: "Authentik group sync queued" };
  } catch {
    return { success: false, message: "Job server unreachable" };
  }
}

/**
 * Admin preview: which provider would this user resolve to?
 */
export async function previewUserProviderAction(
  serverId: number,
  userId: string,
): Promise<{
  name: string;
  model: string;
  source: string;
  matchedGroup: string | null;
} | null> {
  const isAdmin = await isUserAdmin(serverId);
  if (!isAdmin) {
    throw new Error("Admin privileges required");
  }
  const resolved = await resolveChatProviderForUser({ serverId, userId });
  if (!resolved) {
    return null;
  }
  return {
    name: resolved.name,
    model: resolved.model,
    source: resolved.source,
    matchedGroup: resolved.matchedGroup,
  };
}
