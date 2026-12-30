"use server";

import { revalidatePath } from "next/cache";
import { getServerWithSecrets, saveSeerrConfig } from "@/lib/db/server";
import { isUserAdmin } from "@/lib/db/users";
import { createSeerrClient } from "@/lib/seerr/client";

export interface SeerrConfigActionInput {
  seerrUrl: string | null;
  seerrInternalUrl: string | null;
  apiKey?: string | null;
  enabled: boolean;
}

export async function saveSeerrConfigAction(
  serverId: number,
  config: SeerrConfigActionInput,
) {
  const isAdmin = await isUserAdmin(serverId);
  if (!isAdmin) {
    throw new Error("Admin privileges required");
  }
  await saveSeerrConfig({
    serverId,
    seerrUrl: config.seerrUrl,
    seerrInternalUrl: config.seerrInternalUrl,
    seerrApiKey: config.apiKey,
    seerrEnabled: config.enabled,
  });
  revalidatePath(`/servers/${serverId}/settings/integrations`);
}

export async function testSeerrConnectionAction(
  serverId: number,
): Promise<{ success: boolean; message: string }> {
  const isAdmin = await isUserAdmin(serverId);
  if (!isAdmin) {
    throw new Error("Admin privileges required");
  }

  const server = await getServerWithSecrets({ serverId });
  const baseUrl = server?.seerrInternalUrl ?? server?.seerrUrl;
  if (!server || !baseUrl || !server.seerrApiKey) {
    return {
      success: false,
      message: "Seerr is not configured — save a URL and API key first.",
    };
  }

  const client = createSeerrClient({
    baseUrl,
    publicUrl: server.seerrUrl,
    apiKey: server.seerrApiKey,
  });
  const result = await client.testConnection();
  return result.ok
    ? {
        success: true,
        message: `Connected to Seerr${result.version ? ` v${result.version}` : ""}`,
      }
    : { success: false, message: result.error ?? "Connection failed" };
}
