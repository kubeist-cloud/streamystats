"use server";

import { redirect } from "next/navigation";
import { Container } from "@/components/Container";
import { getAiProvidersForServer } from "@/lib/db/ai-providers";
import { getAiTasksForServer } from "@/lib/db/ai-tasks";
import { getServer } from "@/lib/db/server";
import { getUsers, isUserAdmin } from "@/lib/db/users";
import { AiTasksManager } from "./AiTasksManager";

export default async function AiTasksSettings(props: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await props.params;
  const server = await getServer({ serverId: id });

  if (!server) {
    redirect("/setup");
  }

  const isAdmin = await isUserAdmin();
  if (!isAdmin) {
    redirect(`/servers/${id}/dashboard`);
  }

  const [tasks, providers, users] = await Promise.all([
    getAiTasksForServer({ serverId: server.id }),
    getAiProvidersForServer({ serverId: server.id }),
    getUsers({ serverId: server.id }),
  ]);

  return (
    <Container className="flex flex-col">
      <h1 className="text-3xl font-bold mb-8">Scheduled AI Tasks</h1>

      <AiTasksManager
        serverId={server.id}
        tasks={tasks}
        providers={providers}
        users={users.map((u) => ({ id: u.id, name: u.name }))}
        seerrUrl={server.seerrUrl}
      />
    </Container>
  );
}
