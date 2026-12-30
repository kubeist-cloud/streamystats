import { Hono } from "hono";
import { getJobQueue } from "../../jobs/queue";
import { AUTHENTIK_JOB_NAMES } from "../../jobs/authentik-sync-job";
import { requireInternalKey } from "../../utils/internal-auth";
import { getServerById } from "./utils";

const app = new Hono();

app.post("/trigger-authentik-sync", requireInternalKey, async (c) => {
  try {
    const { serverId } = await c.req.json();

    if (!serverId) {
      return c.json({ error: "Server ID is required" }, 400);
    }

    const server = await getServerById(serverId);
    if (!server) {
      return c.json({ error: "Server not found" }, 404);
    }

    const boss = await getJobQueue();
    const jobId = await boss.send(
      AUTHENTIK_JOB_NAMES.SYNC_GROUPS,
      { serverId: server.id },
      {
        expireInSeconds: 1800,
        retryLimit: 1,
        retryDelay: 60,
      }
    );

    return c.json({
      success: true,
      jobId,
      message: `Authentik group sync triggered for server: ${server.name}`,
    });
  } catch (error) {
    console.error("Error triggering authentik sync:", error);
    return c.json({ error: "Failed to trigger authentik sync" }, 500);
  }
});

export default app;
