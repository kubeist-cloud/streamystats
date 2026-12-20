import {
  db,
  servers,
  userExternalGroups,
  users,
} from "@streamystats/database";
import { and, eq } from "drizzle-orm";
import { nowIsoMicroUtc, publishJobEvent } from "../events/job-events";

export const AUTHENTIK_JOB_NAMES = {
  SYNC_GROUPS: "authentik-sync-groups",
} as const;

const AUTHENTIK_SYNC_SOURCE = "authentik";
const AUTHENTIK_REQUEST_TIMEOUT_MS = 15000;

export interface AuthentikGroup {
  pk: string;
  name: string;
  users?: number[];
}

export interface AuthentikUser {
  pk: number;
  username: string;
}

export interface JellyfinUserRef {
  id: string;
  name: string;
}

interface AuthentikPaginatedResponse<T> {
  pagination?: { next?: number };
  results?: T[];
}

export interface AuthentikSyncResult {
  skipped: boolean;
  groupsSynced: number;
  membershipsSynced: number;
  durationMs?: number;
}

/**
 * Maps authentik group memberships onto Jellyfin users by matching
 * authentik usernames to Jellyfin user names (case-insensitive).
 * Pure - kept separate from the fetch/DB work so it stays unit-testable.
 */
export function mapAuthentikMemberships({
  groups,
  authentikUsers,
  jellyfinUsers,
}: {
  groups: AuthentikGroup[];
  authentikUsers: AuthentikUser[];
  jellyfinUsers: JellyfinUserRef[];
}): Array<{ userId: string; groupName: string }> {
  const authentikByPk = new Map(authentikUsers.map((u) => [u.pk, u]));
  const jellyfinByName = new Map(
    jellyfinUsers.map((u) => [u.name.toLowerCase(), u])
  );

  const seen = new Set<string>();
  const memberships: Array<{ userId: string; groupName: string }> = [];

  for (const group of groups) {
    for (const memberPk of group.users ?? []) {
      const authentikUser = authentikByPk.get(memberPk);
      if (!authentikUser) continue;

      const jellyfinUser = jellyfinByName.get(
        authentikUser.username.toLowerCase()
      );
      if (!jellyfinUser) continue;

      const key = `${jellyfinUser.id}${group.name}`;
      if (seen.has(key)) continue;
      seen.add(key);

      memberships.push({ userId: jellyfinUser.id, groupName: group.name });
    }
  }

  return memberships;
}

async function fetchAuthentikPages<T>({
  baseUrl,
  path,
  token,
}: {
  baseUrl: string;
  path: string;
  token: string;
}): Promise<T[]> {
  const results: T[] = [];
  let page = 1;

  for (;;) {
    const separator = path.includes("?") ? "&" : "?";
    const response = await fetch(
      `${baseUrl}${path}${separator}page=${page}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(AUTHENTIK_REQUEST_TIMEOUT_MS),
      }
    );

    if (!response.ok) {
      // Never log the token or the raw body - it may echo sensitive data.
      throw new Error(
        `Authentik API request failed with status ${response.status}`
      );
    }

    const data = (await response.json()) as AuthentikPaginatedResponse<T>;
    results.push(...(data.results ?? []));

    const next = data.pagination?.next;
    if (typeof next !== "number" || next === 0) {
      return results;
    }
    page = next;
  }
}

/**
 * pg-boss worker: syncs authentik group memberships for one server into
 * user_external_groups. Skips gracefully when sync is not configured.
 */
export async function syncAuthentikGroupsForServer(job: {
  data: { serverId: number };
}): Promise<AuthentikSyncResult> {
  const { serverId } = job.data;
  const startTime = Date.now();
  const jobName = AUTHENTIK_JOB_NAMES.SYNC_GROUPS;

  const server = await db.query.servers.findFirst({
    where: eq(servers.id, serverId),
  });

  if (!server) {
    publishJobEvent({
      type: "failed",
      jobName,
      serverId,
      error: "Server not found",
      timestamp: nowIsoMicroUtc(),
    });
    throw new Error(`Server not found: ${serverId}`);
  }

  if (
    !server.authentikSyncEnabled ||
    !server.authentikUrl ||
    !server.authentikApiToken
  ) {
    return { skipped: true, groupsSynced: 0, membershipsSynced: 0 };
  }

  publishJobEvent({
    type: "started",
    jobName,
    serverId,
    timestamp: nowIsoMicroUtc(),
  });

  try {
    const baseUrl = server.authentikUrl.replace(/\/+$/, "");
    const token = server.authentikApiToken;

    const [groups, authentikUsers] = await Promise.all([
      fetchAuthentikPages<AuthentikGroup>({
        baseUrl,
        path: "/api/v3/core/groups/?page_size=500",
        token,
      }),
      fetchAuthentikPages<AuthentikUser>({
        baseUrl,
        path: "/api/v3/core/users/?is_active=true&page_size=500",
        token,
      }),
    ]);

    const jellyfinUsers = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(eq(users.serverId, serverId));

    const memberships = mapAuthentikMemberships({
      groups,
      authentikUsers,
      jellyfinUsers,
    });

    await db.transaction(async (tx) => {
      await tx
        .delete(userExternalGroups)
        .where(
          and(
            eq(userExternalGroups.serverId, serverId),
            eq(userExternalGroups.source, AUTHENTIK_SYNC_SOURCE)
          )
        );

      if (memberships.length > 0) {
        await tx.insert(userExternalGroups).values(
          memberships.map((m) => ({
            serverId,
            userId: m.userId,
            source: AUTHENTIK_SYNC_SOURCE,
            groupName: m.groupName,
          }))
        );
      }

      await tx
        .update(servers)
        .set({
          authentikLastSyncedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(servers.id, serverId));
    });

    const result: AuthentikSyncResult = {
      skipped: false,
      groupsSynced: groups.length,
      membershipsSynced: memberships.length,
      durationMs: Date.now() - startTime,
    };

    publishJobEvent({
      type: "completed",
      jobName,
      serverId,
      timestamp: nowIsoMicroUtc(),
      data: result,
    });

    return result;
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : "Unknown error";

    publishJobEvent({
      type: "failed",
      jobName,
      serverId,
      timestamp: nowIsoMicroUtc(),
      error: errorMessage,
    });

    console.error(`[authentik-sync] serverId=${serverId} action=error`, error);
    throw error;
  }
}
