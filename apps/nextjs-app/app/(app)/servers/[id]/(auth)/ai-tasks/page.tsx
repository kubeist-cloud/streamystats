"use server";

import { redirect } from "next/navigation";
import { Container } from "@/components/Container";
import { getMyRecentTaskRuns, getTasksVisibleToUser } from "@/lib/db/ai-tasks";
import { getServer } from "@/lib/db/server";
import { getMe } from "@/lib/db/users";
import { UserAiTasksView } from "./UserAiTasksView";

export default async function AiTasksPage(props: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await props.params;
  const server = await getServer({ serverId: id });

  if (!server) {
    redirect("/setup");
  }

  const me = await getMe();
  if (!me) {
    redirect(`/servers/${id}/login`);
  }

  const [tasks, runs] = await Promise.all([
    getTasksVisibleToUser({ serverId: server.id, userId: me.id }),
    getMyRecentTaskRuns({ serverId: server.id, userId: me.id, limit: 20 }),
  ]);

  return (
    <Container className="flex flex-col">
      <h1 className="text-3xl font-bold mb-2">AI Automations</h1>
      <p className="text-muted-foreground mb-8">
        Scheduled AI tasks your administrator set up. Opt in to have them run
        for you on schedule — or trigger a run yourself.
      </p>

      <UserAiTasksView
        serverId={server.id}
        seerrUrl={server.seerrUrl}
        tasks={tasks}
        initialRuns={runs}
      />
    </Container>
  );
}
