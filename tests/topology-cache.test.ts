import { beforeEach, describe, expect, it, vi } from "vitest";

// TIN-2058: a check-in gets the Bridge's topology without the database sending it again, unless it
// changed. lib/db.ts against a stand-in that answers getPollTopology's one query.

type Stored = { version: string; topology: unknown };

const world = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  sent: [] as boolean[],
  text: "",
}));

vi.mock("@/lib/sql", () => ({
  sql: () => async (text: TemplateStringsArray, ...values: unknown[]) => {
    world.text = text.join("?").replace(/\s+/g, " ");
    const [userId, bridgeid, known] = values;
    const row = world.rows.get(`${userId}/${bridgeid}`) as Stored | undefined;
    if (!row) return [];
    const unchanged = row.version === known;
    world.sent.push(!unchanged);
    return [{ version: row.version, topology: unchanged ? null : structuredClone(row.topology) }];
  },
}));

import { getPollTopology } from "@/lib/db";
import { MAX_HELD_CHARS } from "@/lib/topology-cache";

const topology = (light: string) => ({
  bridgeid: "B1",
  lights: [{ id: "l1", name: light }],
  rooms: [],
  scenes: [],
});

let test = 0;
let user = "";

function store(owner: string, version: string, value: unknown, bridgeid = "B1") {
  world.rows.set(`${owner}/${bridgeid}`, { version, topology: value } satisfies Stored);
}

const lightOf = async (owner: string, bridgeid = "B1") => (await getPollTopology(owner, bridgeid))?.lights[0]?.name;

beforeEach(() => {
  world.rows.clear();
  world.sent = [];
  user = `u${++test}`; // the module keeps what earlier tests read
});

describe("getPollTopology", () => {
  it("asks for an unchanged topology once", async () => {
    store(user, "v1", topology("Lamp"));
    expect(await lightOf(user)).toBe("Lamp");
    expect(await lightOf(user)).toBe("Lamp");
    expect(await lightOf(user)).toBe("Lamp");
    expect(world.sent).toEqual([true, false, false]);
  });

  it("uses a new topology at the next read", async () => {
    store(user, "v1", topology("Lamp"));
    await getPollTopology(user, "B1");
    store(user, "v2", topology("Desk"));
    expect(await lightOf(user)).toBe("Desk");
    expect(await lightOf(user)).toBe("Desk");
    expect(world.sent).toEqual([true, true, false]);
  });

  it("never gives one account another's topology for the same Bridge", async () => {
    store(user, "v1", topology("Mine"));
    store(`${user}-other`, "v1", topology("Theirs"));
    expect(await lightOf(user)).toBe("Mine");
    expect(await lightOf(`${user}-other`)).toBe("Theirs");
    expect(await lightOf(user)).toBe("Mine");
    expect(world.sent).toEqual([true, true, false]);
  });

  it("does not let a caller change what the next one gets", async () => {
    store(user, "v1", topology("Lamp"));
    for (let i = 0; i < 3; i++) {
      const held = await getPollTopology(user, "B1");
      expect(held?.lights[0].name).toBe("Lamp");
      held!.lights[0].name = "Changed";
    }
  });

  it("forgets a Bridge that is gone", async () => {
    store(user, "v1", topology("Lamp"));
    await getPollTopology(user, "B1");
    world.rows.clear();
    expect(await getPollTopology(user, "B1")).toBeNull();
    store(user, "v1", topology("Desk"));
    expect(await lightOf(user)).toBe("Desk");
  });

  it("is null for a row without a usable one, held or not", async () => {
    store(user, "v1", {});
    expect(await getPollTopology(user, "B1")).toBeNull();
    expect(await getPollTopology(user, "B1")).toBeNull();
  });

  it("is null for a stored value that is not a topology, and never fails the check-in", async () => {
    for (const [i, value] of ["offline", "", 5, null, []].entries()) {
      store(user, `v${i}`, value);
      expect(await getPollTopology(user, "B1"), JSON.stringify(value)).toBeNull();
      expect(await getPollTopology(user, "B1"), JSON.stringify(value)).toBeNull();
    }
  });

  it("makes the version from what it sends, which leaves out what every register changes", async () => {
    store(user, "v1", topology("Lamp"));
    await getPollTopology(user, "B1");
    expect(world.text).toContain("select md5(topology::text) as version, topology from stored");
    expect(world.text).toContain("snapshot - 'receivedAt'");
    expect(world.text).toContain("light - 'on'");
  });

  it("keeps many homes at once", async () => {
    for (let i = 0; i < 100; i++) store(user, "v1", topology(`Lamp ${i}`), `B${i}`);
    for (let i = 0; i < 100; i++) await getPollTopology(user, `B${i}`);
    world.sent = [];
    for (let i = 0; i < 100; i++) expect(await lightOf(user, `B${i}`)).toBe(`Lamp ${i}`);
    expect(world.sent.every((sent) => !sent)).toBe(true);
  });

  it("holds a limited size, and lets the least recently read go", async () => {
    const third = "x".repeat(Math.floor(MAX_HELD_CHARS * 0.3));
    for (const id of ["B1", "B2", "B3", "B4"]) store(user, "v1", topology(id + third), id);
    await getPollTopology(user, "B1");
    await getPollTopology(user, "B2");
    await getPollTopology(user, "B3");
    await getPollTopology(user, "B1"); // B2 is now the oldest
    await getPollTopology(user, "B4");
    world.sent = [];
    await getPollTopology(user, "B1");
    await getPollTopology(user, "B4");
    await getPollTopology(user, "B2");
    expect(world.sent).toEqual([false, false, true]);
  });

  it("answers with a topology too large to hold, every time", async () => {
    store(user, "v1", topology("x".repeat(MAX_HELD_CHARS)));
    await getPollTopology(user, "B1");
    expect((await lightOf(user))?.length).toBe(MAX_HELD_CHARS);
    expect(world.sent).toEqual([true, true]);
    store(user, "v1", topology("Lamp"), "B2");
    await getPollTopology(user, "B2");
    await getPollTopology(user, "B2");
    expect(world.sent).toEqual([true, true, true, false]);
  });
});
