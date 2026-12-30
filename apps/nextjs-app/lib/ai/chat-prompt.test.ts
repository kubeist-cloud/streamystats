import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildChatSystemPrompt } from "./chat-prompt";

const source = (file: string) =>
  readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");

test("request instructions need the request tools", () => {
  const without = buildChatSystemPrompt({ canRequestMedia: false });
  expect(without).not.toContain("searchSeerrMedia");
  expect(without).not.toContain("seerr://");
  const withRequests = buildChatSystemPrompt({ canRequestMedia: true });
  expect(withRequests).toContain("searchSeerrMedia");
  expect(withRequests).toContain("seerr://movie/TMDB_ID");
});

test("tools named in the prompt and in tool messages exist", () => {
  const sources = [
    "./tools.ts",
    "./seerr-tools.ts",
    "./watchlist-tools.ts",
  ].map(source);
  const defined = new Set(
    sources.flatMap((text) =>
      [...text.matchAll(/(?:^ {4}|tools\.)(\w+)(?:: | = )tool\(/gm)].map(
        (m) => m[1],
      ),
    ),
  );
  const history = sources[0].match(/No unwatched library.*/)?.[0] ?? "";
  const mentioned = (
    buildChatSystemPrompt({ canRequestMedia: true }) + history
  ).matchAll(/\b(?:get|search|create|replace|add|remove)[A-Z]\w+/g);
  const names = [...mentioned].map((m) => m[0]);
  expect(names.length).toBeGreaterThan(5);
  expect(names.filter((name) => !defined.has(name))).toEqual([]);
});
