import { describe, expect, test } from "bun:test";
import { mapAuthentikMemberships } from "./authentik-sync-job";

describe("mapAuthentikMemberships", () => {
  const authentikUsers = [
    { pk: 1, username: "Alice" },
    { pk: 2, username: "bob" },
    { pk: 3, username: "carol" },
  ];

  const jellyfinUsers = [
    { id: "jf-alice", name: "alice" },
    { id: "jf-bob", name: "Bob" },
  ];

  test("maps group members to jellyfin users by case-insensitive name", () => {
    const result = mapAuthentikMemberships({
      groups: [{ pk: "g1", name: "admins", users: [1, 2] }],
      authentikUsers,
      jellyfinUsers,
    });

    expect(result).toEqual([
      { userId: "jf-alice", groupName: "admins" },
      { userId: "jf-bob", groupName: "admins" },
    ]);
  });

  test("skips authentik users with no matching jellyfin user", () => {
    const result = mapAuthentikMemberships({
      groups: [{ pk: "g1", name: "staff", users: [1, 3] }],
      authentikUsers,
      jellyfinUsers,
    });

    expect(result).toEqual([{ userId: "jf-alice", groupName: "staff" }]);
  });

  test("skips member pks unknown to authentik", () => {
    const result = mapAuthentikMemberships({
      groups: [{ pk: "g1", name: "staff", users: [1, 999] }],
      authentikUsers,
      jellyfinUsers,
    });

    expect(result).toEqual([{ userId: "jf-alice", groupName: "staff" }]);
  });

  test("handles groups without a users array", () => {
    const result = mapAuthentikMemberships({
      groups: [{ pk: "g1", name: "empty-group" }],
      authentikUsers,
      jellyfinUsers,
    });

    expect(result).toEqual([]);
  });

  test("deduplicates repeated memberships", () => {
    const result = mapAuthentikMemberships({
      groups: [
        { pk: "g1", name: "admins", users: [1, 1, 1] },
        { pk: "g2", name: "admins", users: [1] },
      ],
      authentikUsers,
      jellyfinUsers,
    });

    expect(result).toEqual([{ userId: "jf-alice", groupName: "admins" }]);
  });

  test("a user can belong to multiple groups", () => {
    const result = mapAuthentikMemberships({
      groups: [
        { pk: "g1", name: "admins", users: [1] },
        { pk: "g2", name: "premium", users: [1, 2] },
      ],
      authentikUsers,
      jellyfinUsers,
    });

    expect(result).toEqual([
      { userId: "jf-alice", groupName: "admins" },
      { userId: "jf-alice", groupName: "premium" },
      { userId: "jf-bob", groupName: "premium" },
    ]);
  });

  test("returns empty when nothing matches", () => {
    const result = mapAuthentikMemberships({
      groups: [{ pk: "g1", name: "admins", users: [1] }],
      authentikUsers,
      jellyfinUsers: [{ id: "jf-other", name: "zoe" }],
    });

    expect(result).toEqual([]);
  });
});
