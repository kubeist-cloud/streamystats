import { normalizeAnthropicBaseUrl } from "./anthropic-url";

const DEFAULT_BASE_URLS: Record<string, string> = {
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  ollama: "http://localhost:11434/v1",
  "openai-compatible": "https://api.openai.com/v1",
};

/** The address requests of a provider go to, with its default filled in. */
export function effectiveBaseUrl(
  provider: string,
  baseUrl: string | null | undefined,
): string {
  if (provider === "anthropic") return normalizeAnthropicBaseUrl(baseUrl);
  return (
    (baseUrl ?? "").trim().replace(/\/+$/, "") ||
    (DEFAULT_BASE_URLS[provider] ?? "")
  );
}
