import "server-only";

/**
 * Shared secret between the web app and the job server. Falls back to
 * SESSION_SECRET, which is all the all-in-one image is given.
 */
export function getInternalApiKey(): string | undefined {
  return process.env.INTERNAL_API_KEY || process.env.SESSION_SECRET;
}
