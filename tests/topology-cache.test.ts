import { beforeEach, describe, expect, it, vi } from "vitest";

// TIN-2058: a check-in gets the Bridge's topology without the database sending it again, unless it
// changed. lib/db.ts against a stand-in that answers getBridge's one query.

type Stored = { version: string; snapshot: unknown; label: string | null };

const world = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  sent: [] as boolean[],
  text: "",
}));

vi.mock("@/lib/sql", () => ({
  sql: () => async (text: TemplateStringsArray, ...values: unknown[]) => {
    world.text = text.join("?");
    const [known, , userId, bridgeid] = values;
    const row = world.rows.get(`${userId}/${bridgeid}`) as Stored | undefined;
    if (!row) return [];
    const unchanged = row.version === known;
    world.sent.push(!unchanged);
    return [
      {
        id: "b1",
        user_id: userId,
        bridgeid,
        bridge_ip: null,
        label: row.label,
        updated_at: "2026-12-24T00:00:00Z",
        version: row.version,
        unchanged,
        snapshot: unchanged ? null : structuredClone(row.snapshot),
      },
    ];
  },
}));

import { getBridge } from "@/lib/db";
import { MAX_HELD_CHARS } from "@/lib/topology-cache";

const topology = (light: string) => ({
  receivedAt: "2026-12-24T00:00:00Z",
  bridgeid: "B1",
  lights: [{ id: "l1", name: light }],
  rooms: [],
  scenes: [],
});

let test = 0;
let user = "";

function store(owner: string, version: string, snapshot: unknown, label: string | null = null, bridgeid = "B1") {
  world.rows.set(`${owner}/${bridgeid}`, { version, snapshot, label } satisfies Stored);
}

const lightOf = async (owner: string, bridgeid = "B1") => (await getBridge(owner, bridgeid))?.snapshot.lights[0]?.name;

beforeEach(() => {
  world.rows.clear();
  world.sent = [];
  user = `u${++test}`; // the module keeps what earlier tests read
});

describe("getBridge", () => {
  it("asks for an unchanged topology once", async () => {
    store(user, "v1", topology("Lamp"));
    expect(await lightOf(user)).toBe("Lamp");
    expect(await lightOf(user)).toBe("Lamp");
    expect(await lightOf(user)).toBe("Lamp");
    expect(world.sent).toEqual([true, false, false]);
  });

  it("uses a new topology at the next read", async () => {
    store(user, "v1", topology("Lamp"));
    await getBridge(user, "B1");
    store(user, "v2", topology("Desk"));
    expect(await lightOf(user)).toBe("Desk");
    expect(await lightOf(user)).toBe("Desk");
    expect(world.sent).toEqual([true, true, false]);
  });

  it("takes everything else from the database every time", async () => {
    store(user, "v1", topology("Lamp"), "Home");
    await getBridge(user, "B1");
    store(user, "v1", topology("Lamp"), "Beach");
    expect((await getBridge(user, "B1"))?.label).toBe("Beach");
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
      const bridge = await getBridge(user, "B1");
      expect(bridge?.snapshot.lights[0].name).toBe("Lamp");
      bridge!.snapshot.lights[0].name = "Changed";
    }
  });

  it("forgets a Bridge that is gone", async () => {
    store(user, "v1", topology("Lamp"));
    await getBridge(user, "B1");
    world.rows.clear();
    expect(await getBridge(user, "B1")).toBeNull();
    store(user, "v1", topology("Desk"));
    expect(await lightOf(user)).toBe("Desk");
  });

  it("gives an empty topology for a row without one, held or not", async () => {
    store(user, "v1", null);
    expect((await getBridge(user, "B1"))?.snapshot.lights).toEqual([]);
    expect((await getBridge(user, "B1"))?.snapshot.lights).toEqual([]);
  });

  it("makes the version from the row itself, so that any write to it counts as a change", async () => {
    store(user, "v1", topology("Lamp"));
    await getBridge(user, "B1");
    // id: deleted and added again. xmin: any update. updated_at: a restored database.
    expect(world.text).toContain("concat_ws(' ', id, xmin, extract(epoch from updated_at)) as version");
  });

  it("keeps many homes at once", async () => {
    for (let i = 0; i < 100; i++) store(user, "v1", topology(`Lamp ${i}`), null, `B${i}`);
    for (let i = 0; i < 100; i++) await getBridge(user, `B${i}`);
    world.sent = [];
    for (let i = 0; i < 100; i++) expect(await lightOf(user, `B${i}`)).toBe(`Lamp ${i}`);
    expect(world.sent.every((sent) => !sent)).toBe(true);
  });

  it("holds a limited size, and lets the least recently read go", async () => {
    const third = "x".repeat(Math.floor(MAX_HELD_CHARS * 0.3));
    for (const id of ["B1", "B2", "B3", "B4"]) store(user, "v1", topology(id + third), null, id);
    await getBridge(user, "B1");
    await getBridge(user, "B2");
    await getBridge(user, "B3");
    await getBridge(user, "B1"); // B2 is now the oldest
    await getBridge(user, "B4");
    world.sent = [];
    await getBridge(user, "B1");
    await getBridge(user, "B4");
    await getBridge(user, "B2");
    expect(world.sent).toEqual([false, false, true]);
  });

  it("answers with a topology too large to hold, every time", async () => {
    store(user, "v1", topology("x".repeat(MAX_HELD_CHARS)));
    await getBridge(user, "B1");
    expect((await lightOf(user))?.length).toBe(MAX_HELD_CHARS);
    expect(world.sent).toEqual([true, true]);
    store(user, "v1", topology("Lamp"), null, "B2");
    await getBridge(user, "B2");
    await getBridge(user, "B2");
    expect(world.sent).toEqual([true, true, true, false]);
  });
});
