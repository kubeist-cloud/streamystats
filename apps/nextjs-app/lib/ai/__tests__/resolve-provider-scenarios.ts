import { mock } from "bun:test";
import assert from "node:assert/strict";

mock.module("server-only", () => ({}));

const { selectProviderForGroups } = await import("../resolve-provider");

type Provider = Parameters<
  typeof selectProviderForGroups
>[0]["providers"][number];
type Rule = Parameters<typeof selectProviderForGroups>[0]["rules"][number];

const makeProvider = (overrides: Partial<Provider>): Provider => ({
  id: 0,
  name: "provider",
  provider: "openai-compatible",
  baseUrl: "https://api.example.com/v1",
  apiKey: "key",
  model: "model-x",
  isDefault: false,
  enabled: true,
  maxTokens: null,
  ...overrides,
});

const makeRule = (overrides: Partial<Rule>): Rule => ({
  id: 0,
  groupName: "group",
  aiProviderId: 0,
  priority: 100,
  enabled: true,
  ...overrides,
});

const fast = makeProvider({ id: 1, name: "Fast", model: "fast-model" });
const slow = makeProvider({ id: 2, name: "Slow", model: "slow-model" });
const fallback = makeProvider({
  id: 3,
  name: "Fallback",
  model: "fallback-model",
  isDefault: true,
});
const providers = [fast, slow, fallback];

// First matching rule wins, lowest priority number first
{
  const result = selectProviderForGroups({
    userGroups: ["admins", "premium"],
    rules: [
      makeRule({ id: 1, groupName: "premium", aiProviderId: 2, priority: 50 }),
      makeRule({ id: 2, groupName: "admins", aiProviderId: 1, priority: 10 }),
    ],
    providers,
  });
  assert.equal(result?.provider.id, 1);
  assert.equal(result?.matchedGroup, "admins");
}

// Same priority resolves by rule id
{
  const result = selectProviderForGroups({
    userGroups: ["admins", "premium"],
    rules: [
      makeRule({ id: 9, groupName: "premium", aiProviderId: 2, priority: 10 }),
      makeRule({ id: 3, groupName: "admins", aiProviderId: 1, priority: 10 }),
    ],
    providers,
  });
  assert.equal(result?.provider.id, 1);
  assert.equal(result?.matchedGroup, "admins");
}

// Group matching is case-insensitive on both sides
{
  const result = selectProviderForGroups({
    userGroups: ["ADMINS"],
    rules: [makeRule({ id: 1, groupName: "Admins", aiProviderId: 1 })],
    providers,
  });
  assert.equal(result?.provider.id, 1);
}

// Disabled rules are skipped entirely
{
  const result = selectProviderForGroups({
    userGroups: ["admins"],
    rules: [
      makeRule({ id: 1, groupName: "admins", aiProviderId: 1, enabled: false }),
    ],
    providers,
  });
  assert.equal(result?.provider.id, 3);
  assert.equal(result?.matchedGroup, null);
}

// A matching rule pointing at a disabled provider does not match; the
// default provider still applies
{
  const disabledTarget = makeProvider({ id: 4, enabled: false });
  const result = selectProviderForGroups({
    userGroups: ["admins"],
    rules: [makeRule({ id: 1, groupName: "admins", aiProviderId: 4 })],
    providers: [...providers, disabledTarget],
  });
  assert.equal(result?.provider.id, 3);
  assert.equal(result?.matchedGroup, null);
}

// A disabled rule before an enabled rule must not shadow it
{
  const result = selectProviderForGroups({
    userGroups: ["admins", "premium"],
    rules: [
      makeRule({
        id: 1,
        groupName: "premium",
        aiProviderId: 2,
        priority: 10,
        enabled: false,
      }),
      makeRule({ id: 2, groupName: "admins", aiProviderId: 1, priority: 20 }),
    ],
    providers,
  });
  assert.equal(result?.provider.id, 1);
}

// Default fallback when no rule matches
{
  const result = selectProviderForGroups({
    userGroups: ["unknown-group"],
    rules: [makeRule({ id: 1, groupName: "admins", aiProviderId: 1 })],
    providers,
  });
  assert.equal(result?.provider.id, 3);
  assert.equal(result?.matchedGroup, null);
}

// No default and no match => denied
{
  const result = selectProviderForGroups({
    userGroups: ["unknown-group"],
    rules: [makeRule({ id: 1, groupName: "admins", aiProviderId: 1 })],
    providers: [fast, slow],
  });
  assert.equal(result, null);
}

// Disabled default provider does not count
{
  const disabledDefault = makeProvider({
    id: 5,
    isDefault: true,
    enabled: false,
  });
  const result = selectProviderForGroups({
    userGroups: ["unknown-group"],
    rules: [],
    providers: [fast, disabledDefault],
  });
  assert.equal(result, null);
}

// Users in several groups get the provider of the highest priority match
{
  const result = selectProviderForGroups({
    userGroups: ["staff", "admins"],
    rules: [
      makeRule({ id: 1, groupName: "staff", aiProviderId: 2, priority: 200 }),
      makeRule({ id: 2, groupName: "admins", aiProviderId: 1, priority: 5 }),
    ],
    providers,
  });
  assert.equal(result?.provider.id, 1);
  assert.equal(result?.matchedGroup, "admins");
}

console.log("resolve-provider scenarios passed");
