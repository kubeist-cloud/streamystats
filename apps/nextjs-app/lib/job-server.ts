import "server-only";

import { getInternalApiKey } from "./internal-api-key";

const JOB_SERVER_URL =
  process.env.JOB_SERVER_URL && process.env.JOB_SERVER_URL !== "undefined"
    ? process.env.JOB_SERVER_URL
    : "http://localhost:3005";

export interface JobServerResult {
  ok: boolean;
  status: number;
  data: unknown;
}

/**
 * Proxies a POST to the job-server. Returns the upstream status + body;
 * callers translate failures into JSON responses.
 */
export async function postToJobServer(
  path: string,
  body: unknown,
): Promise<JobServerResult> {
  try {
    const response = await fetch(`${JOB_SERVER_URL}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Internal-Api-Key": getInternalApiKey() ?? "",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });

    const data: unknown = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  } catch {
    return { ok: false, status: 502, data: null };
  }
}
