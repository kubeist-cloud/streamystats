import { mock } from "bun:test";
import assert from "node:assert/strict";

mock.module("server-only", () => ({}));

const { renderTaskPrompt, sanitizeToolCallsLog } = await import(
  "../task-runner"
);
const { isUserEligibleForTask } = await import("../../db/ai-tasks");

// --- renderTaskPrompt ---
{
  const out = renderTaskPrompt({
    template: "Hello {{userName}}, today is {{date}} (week {{weekNumber}}).",
    userName: "Karsten",
    dateStr: "2026-01-05, Monday",
    weekNumber: 2,
  });
  assert.equal(out, "Hello Karsten, today is 2026-01-05, Monday (week 2).");
}

{
  // All occurrences are replaced
  const out = renderTaskPrompt({
    template: "{{userName}} vs {{userName}}",
    userName: "A",
    dateStr: "d",
    weekNumber: 1,
  });
  assert.equal(out, "A vs A");
}

{
  // Preference note appended when present
  const out = renderTaskPrompt({
    template: "Base prompt.",
    userName: "A",
    dateStr: "d",
    weekNumber: 1,
    customPromptNote: "I only like horror",
  });
  assert.equal(
    out,
    "Base prompt.\n\nUser personal preference note: I only like horror",
  );
}

{
  // Empty/whitespace note is ignored
  const out = renderTaskPrompt({
    template: "Base.",
    userName: "A",
    dateStr: "d",
    weekNumber: 1,
    customPromptNote: "   ",
  });
  assert.equal(out, "Base.");
}

// --- isUserEligibleForTask ---
const baseTask = {
  targetType: "all_users",
  targetGroupName: null,
  targetUserIds: [] as string[],
  optInByDefault: true,
};

{
  // all_users: targeted + opted in by default
  const r = isUserEligibleForTask({
    task: baseTask,
    userId: "u1",
    userGroups: [],
    excludedUserIds: [],
    preference: null,
  });
  assert.deepEqual(r, { targeted: true, optedIn: true });
}

{
  // excluded users are never targeted
  const r = isUserEligibleForTask({
    task: baseTask,
    userId: "u1",
    userGroups: [],
    excludedUserIds: ["u1"],
    preference: null,
  });
  assert.deepEqual(r, { targeted: false, optedIn: false });
}

{
  // explicit opt-out wins over optInByDefault
  const r = isUserEligibleForTask({
    task: baseTask,
    userId: "u1",
    userGroups: [],
    excludedUserIds: [],
    preference: { optedIn: false },
  });
  assert.deepEqual(r, { targeted: true, optedIn: false });
}

{
  // explicit opt-in wins when optInByDefault is false
  const r = isUserEligibleForTask({
    task: { ...baseTask, optInByDefault: false },
    userId: "u1",
    userGroups: [],
    excludedUserIds: [],
    preference: { optedIn: true },
  });
  assert.deepEqual(r, { targeted: true, optedIn: true });
}

{
  // optInByDefault false without a preference row -> not opted in
  const r = isUserEligibleForTask({
    task: { ...baseTask, optInByDefault: false },
    userId: "u1",
    userGroups: [],
    excludedUserIds: [],
    preference: null,
  });
  assert.deepEqual(r, { targeted: true, optedIn: false });
}

{
  // authentik_group: case-insensitive group match
  const r = isUserEligibleForTask({
    task: {
      ...baseTask,
      targetType: "authentik_group",
      targetGroupName: "Media-Buffs",
    },
    userId: "u1",
    userGroups: ["media-buffs", "other"],
    excludedUserIds: [],
    preference: null,
  });
  assert.deepEqual(r, { targeted: true, optedIn: true });
}

{
  // authentik_group: no membership -> not targeted
  const r = isUserEligibleForTask({
    task: {
      ...baseTask,
      targetType: "authentik_group",
      targetGroupName: "Media-Buffs",
    },
    userId: "u1",
    userGroups: ["other"],
    excludedUserIds: [],
    preference: null,
  });
  assert.deepEqual(r, { targeted: false, optedIn: false });
}

{
  // authentik_group: missing targetGroupName -> not targeted
  const r = isUserEligibleForTask({
    task: {
      ...baseTask,
      targetType: "authentik_group",
      targetGroupName: null,
    },
    userId: "u1",
    userGroups: ["media-buffs"],
    excludedUserIds: [],
    preference: null,
  });
  assert.deepEqual(r, { targeted: false, optedIn: false });
}

{
  // specific_users: membership in targetUserIds
  const r = isUserEligibleForTask({
    task: {
      ...baseTask,
      targetType: "specific_users",
      targetUserIds: ["u1", "u2"],
    },
    userId: "u2",
    userGroups: [],
    excludedUserIds: [],
    preference: null,
  });
  assert.deepEqual(r, { targeted: true, optedIn: true });
}

{
  // specific_users: not in list -> not targeted
  const r = isUserEligibleForTask({
    task: {
      ...baseTask,
      targetType: "specific_users",
      targetUserIds: ["u1"],
    },
    userId: "u2",
    userGroups: [],
    excludedUserIds: [],
    preference: null,
  });
  assert.deepEqual(r, { targeted: false, optedIn: false });
}

{
  // excluded overrides specific_users membership
  const r = isUserEligibleForTask({
    task: {
      ...baseTask,
      targetType: "specific_users",
      targetUserIds: ["u1"],
    },
    userId: "u1",
    userGroups: [],
    excludedUserIds: ["u1"],
    preference: null,
  });
  assert.deepEqual(r, { targeted: false, optedIn: false });
}

// --- sanitizeToolCallsLog ---
{
  const steps = [
    {
      toolCalls: [
        {
          toolCallId: "c1",
          toolName: "searchMediaLibrary",
          input: { query: "dune", apiKey: "supersecret" },
        },
        {
          toolCallId: "c2",
          toolName: "replaceWatchlistItems",
          input: {
            watchlistId: 7,
            itemIds: ["a", "b"],
            bigString: "x".repeat(600),
          },
          error: undefined,
        },
      ],
      toolResults: [{ toolCallId: "c1" }, { toolCallId: "c2" }],
      content: [],
    },
    {
      toolCalls: [
        {
          toolCallId: "c3",
          toolName: "getSeerrMediaDetails",
          input: { tmdbId: 1 },
        },
      ],
      toolResults: [],
      content: [
        { type: "tool-error", toolCallId: "c3" },
        { type: "tool-result", toolCallId: "c4" },
      ],
    },
  ];

  const log = sanitizeToolCallsLog(steps);
  assert.equal(log.length, 3);
  assert.equal(log[0].tool, "searchMediaLibrary");
  assert.equal(log[0].ok, true);
  // secret key redacted
  assert.deepEqual(log[0].args, { query: "dune", apiKey: "[redacted]" });
  assert.equal(log[1].tool, "replaceWatchlistItems");
  assert.equal(log[1].ok, true);
  const args1 = log[1].args as { bigString: string };
  assert.ok(args1.bigString.length <= 501, "long strings truncated");
  assert.equal(log[2].tool, "getSeerrMediaDetails");
  assert.equal(log[2].ok, false);
}

// empty steps produce empty log
assert.deepEqual(sanitizeToolCallsLog([]), []);
assert.deepEqual(
  sanitizeToolCallsLog([{ toolCalls: [], toolResults: [], content: [] }]),
  [],
);

console.log("task-runner scenarios: all assertions passed");
