import { redirect } from "next/navigation";
import { Container } from "@/components/Container";
import { getServer } from "@/lib/db/server";
import { isUserAdmin } from "@/lib/db/users";
import { SeerrSettingsManager } from "./SeerrSettingsManager";

export default async function IntegrationsSettings(props: {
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

  return (
    <Container className="flex flex-col">
      <h1 className="text-3xl font-bold mb-8">Integrations</h1>

      <div className="space-y-8">
        <SeerrSettingsManager server={server} />
      </div>
    </Container>
  );
}
