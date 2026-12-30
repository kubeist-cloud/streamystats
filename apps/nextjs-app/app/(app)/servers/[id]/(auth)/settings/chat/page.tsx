"use server";

import { redirect } from "next/navigation";
import { Container } from "@/components/Container";
import {
  getAiProvidersForServer,
  getGroupRulesForServer,
  getKnownGroupsForServer,
} from "@/lib/db/ai-providers";
import { getServer } from "@/lib/db/server";
import { getUsers } from "@/lib/db/users";
import { ChatAIManager } from "./ChatAIManager";

export default async function ChatAISettings(props: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await props.params;
  const server = await getServer({ serverId: id });

  if (!server) {
    redirect("/setup");
  }

  const [providers, rules, knownGroups, users] = await Promise.all([
    getAiProvidersForServer({ serverId: server.id }),
    getGroupRulesForServer({ serverId: server.id }),
    getKnownGroupsForServer({ serverId: server.id }),
    getUsers({ serverId: server.id }),
  ]);

  return (
    <Container className="flex flex-col">
      <h1 className="text-3xl font-bold mb-8">AI Chat Settings</h1>

      <div className="space-y-8">
        <ChatAIManager
          server={server}
          providers={providers}
          rules={rules}
          knownGroups={knownGroups}
          users={users.map((u) => ({ id: u.id, name: u.name }))}
        />
      </div>
    </Container>
  );
}
