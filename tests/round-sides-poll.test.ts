import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeRoundDb } from "./fake-round-db";

// Two lights on one Round page (contract: hue-switch-console#120): what the poll sends each
// firmware, and when `rev` goes up. The real routes and lib/db.ts run against an in-memory
// stand-in for the SQL client (tests/fake-round-db.ts).

const world = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/lib/sql", () => ({ sql: () => (world.db as FakeRoundDb).client() }));
vi.mock("@/lib/env", () => ({ isDbConfigured: () => true }));
vi.mock("@/lib/auth", () => ({ getSessionUser: async () => ({ id: "u1" }) }));
vi.mock("@/lib/ensure-schema", () => ({ ensureSchema: async () => {} }));
vi.mock("@/lib/device-auth", () => ({
  authenticateDevice: async () => ({ userId: "u1", keyId: "k1", suspended: false }),
}));
vi.mock("@/lib/firmware", () => ({ currentAppImage: async () => null, currentVersion: async () => null }));
vi.mock("@/lib/limits", () => ({
  accountLimits: async () => ({ snapshotKb: 512 }),
  registerLimitHit: async () => null,
  recordRegisterRefused: async () => {},
  accountLimitLockKey: () => "",
}));
vi.mock("@/lib/wifi-db", () => ({
  getWifiSwitch: async () => null,
  logWifiError: () => {},
  wifiDatabaseError: (err: unknown) => {
    throw err;
  },
}));
vi.mock("@/lib/wifi-flow", () => ({
  wifiOnPoll: async () => null,
  applyDeviceKeyEvent: async () => null,
  mergeRegisterWifiList: async () => {},
  recordWifiListError: async () => {},
}));

import { GET as pollRoute } from "@/app/api/device/config/route";
import { POST as registerRoute } from "@/app/api/device/register/route";
import { GET as pagesGet, PUT as pagesPut } from "@/app/api/switches/[mac]/pages/route";

const MAC = "aabbccddeeff";
const db = new FakeRoundDb();
world.db = db;

const snapshot = {
  receivedAt: "2026-12-20T00:00:00.000Z",
  bridgeid: "B1",
  lights: [
    { id: "light-a", name: "Left lamp", caps: ["dim"] },
    { id: "light-b", name: "Right lamp", caps: ["dim"] },
    { id: "plug", name: "Plug", caps: ["on_off"] },
    { id: "far", name: "Far lamp", caps: ["dim"] },
  ],
  rooms: [
    {
      id: "room-1",
      name: "Bedroom",
      grouped_light_id: "group-1",
      light_ids: ["light-a", "light-b", "plug"],
      rtype: "room",
    },
    { id: "room-2", name: "Attic", grouped_light_id: "group-2", light_ids: ["far"], rtype: "room" },
  ],
  scenes: [
    { id: "scene-1", name: "Relax", group_rtype: "room", group_rid: "room-1" },
    { id: "scene-2", name: "Bright", group_rtype: "room", group_rid: "room-1" },
  ],
};

type Json = Record<string, unknown>;
const lights = (...rids: string[]) => ({ mode: "lights", rids });
const group = { mode: "group", rid: "group-1" };
const scenes = [
  { rtype: "scene", rid: "scene-1", name: "Relax" },
  { rtype: "scene", rid: "scene-2", name: "Bright" },
];
const both = [
  { rtype: "light", rid: "light-a" },
  { rtype: "light", rid: "light-b" },
];

function storedRow(event: string, action: string, rid: string, targets: unknown[] = [], rtype = "light", page = "p1") {
  return { switch_id: "s1", page_id: page, event, action, target_rtype: rtype, target_rid: rid, targets };
}

function storedPage(id: string, name: string, dim: Json | null, face = "fill", sort = 0) {
  return {
    switch_id: "s1", id, name, sort_order: sort, theme: "ember", face,
    group_rtype: "room", group_rid: "room-1", grouped_light_rid: "group-1", dim,
  };
}

function seed(input: { firmware?: string | null; rev?: number; shape?: string; pages?: Json[]; recipes: Json[] }) {
  db.reset();
  db.switches = [
    {
      id: "s1", user_id: "u1", mac: MAC, label: null, firmware: input.firmware ?? null, bridgeid: "B1",
      bridge_ip: null, channels: [], api_key_id: "k1", rev: input.rev ?? 12, last_seen_at: null,
      created_at: "2026-12-01T00:00:00.000Z", product: "round", page_swipe_axis: "horizontal", page_seq: 2,
      screen_timeout_sec: 30, applied_rev: null, served_rev: null, apply_failed: false,
      // A page open on Switches: every poll gets pollSec 30, whatever the clock.
      editing_until: "2099-01-01T00:00:00.000Z",
      recipe_shape: input.shape ?? "old",
    },
  ];
  db.bridges = [{ id: "b1", user_id: "u1", bridgeid: "B1", bridge_ip: null, label: null, snapshot }];
  db.pages = input.pages ?? [storedPage("p1", "Bedside", lights("light-a", "light-b"))];
  db.recipes = input.recipes;
}

const poll = (rev: number | null, firmware: string | null) =>
  pollRoute(
    new Request(
      `http://x/api/device/config?mac=${MAC}` +
        (rev === null ? "" : `&rev=${rev}`) +
        (firmware === null ? "" : `&firmware=${firmware}`),
    ),
  );

const stored = () => db.switches[0];
const oldPair = () => [storedRow("short", "toggle", "light-a"), storedRow("double_click", "toggle", "light-b")];
const oldOnOff = () => [storedRow("short", "on", "light-a"), storedRow("double_click", "off", "light-b")];

// What the console sent for these stored rows before left and right existed, to the byte.
const HEAD =
  '"product":"round","pageSwipeAxis":"horizontal","screenTimeoutSec":30,"pages":[{"id":"p1","name":"Bedside",' +
  '"theme":"ember","face":"fill","group":{"rtype":"room","rid":"room-1","groupedLightRid":"group-1"},';
const TWO_LIGHTS = `{"rev":12,${HEAD}"dim":{"mode":"lights","rids":["light-a","light-b"]}}],"recipes":[`;
const PIN_TOGGLE =
  TWO_LIGHTS +
  '{"pageId":"p1","event":"short","action":"toggle","target":{"rtype":"light","rid":"light-a"}},' +
  '{"pageId":"p1","event":"double_click","action":"toggle","target":{"rtype":"light","rid":"light-b"}}],"pollSec":30}';
const PIN_ON_OFF =
  TWO_LIGHTS +
  '{"pageId":"p1","event":"short","action":"on","target":{"rtype":"light","rid":"light-a"}},' +
  '{"pageId":"p1","event":"double_click","action":"off","target":{"rtype":"light","rid":"light-b"}}],"pollSec":30}';
const PIN_ONE_TARGET =
  `{"rev":12,${HEAD}"dim":{"mode":"group","rid":"group-1"}}],"recipes":[` +
  '{"pageId":"p1","event":"short","action":"recall_scene","targets":[{"rtype":"scene","rid":"scene-1","name":"Relax"},' +
  '{"rtype":"scene","rid":"scene-2","name":"Bright"}]},' +
  '{"pageId":"p1","event":"double_click","action":"off","target":{"rtype":"grouped_light","rid":"group-1"}}],"pollSec":30}';
const PIN_SIMPLE =
  '{"rev":12,"product":"simple","channels":[{"id":"boot","kind":"momentary","group":{"rtype":"room","rid":"room-1",' +
  '"groupedLightRid":"group-1"}}],"recipes":[{"channelId":"boot","event":"short","action":"toggle",' +
  '"target":{"rtype":"light","rid":"light-a"}},{"channelId":"boot","event":"double_click","action":"recall_scene",' +
  '"targets":[{"rtype":"scene","rid":"scene-1","name":"Relax"}]}],"pollSec":30}';
const oneTarget = () => [
  storedRow("short", "recall_scene", "scene-1", scenes, "scene"),
  storedRow("double_click", "off", "group-1", [], "grouped_light"),
];

beforeEach(() => db.reset());

describe("the old shape is what the console sent before", () => {
  for (const firmware of ["0.15.0", "0.16.0", null]) {
    it(`two lights, to ${firmware ?? "a switch with no version"}`, async () => {
      seed({ recipes: oldPair() });
      expect(await (await poll(11, firmware)).text()).toBe(PIN_TOGGLE);
      seed({ recipes: oldOnOff() });
      expect(await (await poll(11, firmware)).text()).toBe(PIN_ON_OFF);
    });

    it(`one target, to ${firmware ?? "a switch with no version"}`, async () => {
      seed({ recipes: oneTarget(), pages: [storedPage("p1", "Bedside", group)] });
      expect(await (await poll(11, firmware)).text()).toBe(PIN_ONE_TARGET);
    });
  }
});

describe("a Simple switch", () => {
  it("gets the same payload as before, with no shape step, whatever version it reports", async () => {
    for (const firmware of ["0.9.0", "0.17.0", "1.0.0"]) {
      seed({ recipes: [], pages: [], firmware });
      Object.assign(stored(), { product: "simple", channels: [{ id: "boot", gpio: 9, label: "BOOT" }] });
      db.simpleChannels = [
        {
          switch_id: "s1", channel_id: "boot", kind: "momentary", flip: "set", label: null,
          group_rtype: "room", group_rid: "room-1", grouped_light_rid: "group-1",
          target_rtype: "light", target_rid: "light-a", scenes: [],
          double_click: { action: "recall_scene", targets: [scenes[0]] }, hold: null,
        },
      ];
      expect((await poll(12, firmware)).status).toBe(204);
      expect(await (await poll(11, firmware)).text()).toBe(PIN_SIMPLE);
      expect(stored()).toMatchObject({ rev: 12, recipe_shape: "old" });
    }
  });
});

// ---------------------------------------------------------------- the shape each firmware gets

const side = (event: string, rid: string, pageId = "p1") => ({
  pageId,
  event,
  action: "toggle",
  target: { rtype: "light", rid },
});
const doubleOff = { pageId: "p1", event: "double_click", action: "off", targets: both };
const doubleScenes = { pageId: "p1", event: "double_click", action: "recall_scene", targets: scenes };

/** Stored as sides, with the double tap a save would store. */
const sides = (double: "none" | "off" | "scenes") => [
  storedRow("left", "toggle", "light-a"),
  storedRow("right", "toggle", "light-b"),
  ...(double === "off" ? [storedRow("double_click", "off", "light-a", both)] : []),
  ...(double === "scenes" ? [storedRow("double_click", "recall_scene", "scene-1", scenes, "scene")] : []),
];

type Body = { rev: number; pages: { id: string; dim: unknown }[]; recipes: { pageId: string; event: string }[] };
const body = async (res: Response) => (await res.json()) as Body;

describe("two lights to Round 0.17.0", () => {
  it("a page stored as the old pair goes as left and right, both toggle", async () => {
    for (const recipes of [oldPair(), oldOnOff()]) {
      seed({ recipes });
      const got = await body(await poll(12, "0.17.0"));
      expect(got.recipes).toEqual([side("left", "light-a"), side("right", "light-b")]);
      expect(got.pages[0].dim).toEqual(lights("light-a", "light-b"));
      // Read as sides, never rewritten.
      expect(db.recipes).toEqual(recipes);
    }
  });

  it("the double tap for both lights goes to 0.17.0 only, with two targets and no target", async () => {
    seed({ recipes: sides("off") });
    expect((await body(await poll(12, "0.17.0"))).recipes).toEqual([
      side("left", "light-a"),
      side("right", "light-b"),
      doubleOff,
    ]);
    seed({ recipes: sides("off") });
    expect(await (await poll(11, "0.16.0")).text()).toBe(PIN_TOGGLE);
  });

  it("scenes on the double tap: dim is still the two lights, for both shapes", async () => {
    seed({ recipes: sides("scenes") });
    const now = await body(await poll(12, "0.17.0"));
    expect(now.recipes).toEqual([side("left", "light-a"), side("right", "light-b"), doubleScenes]);
    expect(now.pages[0].dim).toEqual(lights("light-a", "light-b"));
    seed({ recipes: sides("scenes") });
    expect(await (await poll(11, "0.16.0")).text()).toBe(PIN_TOGGLE);
  });

  it("dim leaves out a light that cannot dim, and is null when neither can", async () => {
    seed({
      recipes: [storedRow("left", "toggle", "plug"), storedRow("right", "toggle", "light-b"), sides("scenes")[2]],
      pages: [storedPage("p1", "Bedside", lights("light-b"))],
    });
    expect((await body(await poll(12, "0.17.0"))).pages[0].dim).toEqual(lights("light-b"));
  });

  it("one-target pages are the same in both shapes", async () => {
    for (const [rev, firmware] of [[11, "0.16.0"], [12, "0.17.0"]] as const) {
      seed({ recipes: oneTarget(), pages: [storedPage("p1", "Bedside", group)] });
      const text = await (await poll(rev, firmware)).text();
      expect(text.replace(/^\{"rev":\d+/, "")).toBe(PIN_ONE_TARGET.replace(/^\{"rev":\d+/, ""));
    }
  });
});

// ---------------------------------------------------------------- rev and the stored shape

describe("rev after an update or a downgrade", () => {
  const fourPolls = async () => {
    const second = await poll(12, "0.17.0");
    expect(second.status).toBe(200);
    const updated = await body(second);
    expect([updated.rev, updated.recipes.map((r) => r.event)]).toEqual([13, ["left", "right"]]);
    expect((await poll(13, "0.17.0")).status).toBe(204);
    const fourth = await poll(13, "0.16.0");
    expect(fourth.status).toBe(200);
    const back = await body(fourth);
    expect([back.rev, back.recipes.map((r) => r.event)]).toEqual([14, ["short", "double_click"]]);
    expect((await poll(14, "0.16.0")).status).toBe(204);
  };

  it("the four polls of the contract", async () => {
    seed({ recipes: oldPair(), firmware: "0.16.0" });
    expect((await poll(12, "0.16.0")).status).toBe(204);
    await fourPolls();
  });

  const register = (firmware: string, bridgeid = "B1") =>
    registerRoute(
      new Request("http://x/api/device/register", {
        method: "POST",
        body: JSON.stringify({ ...snapshot, bridgeid, mac: MAC, product: "round", firmware, channels: [] }),
      }),
    );

  it("the same when a register with the new version comes before the poll", async () => {
    seed({ recipes: oldPair(), firmware: "0.16.0" });
    expect((await poll(12, "0.16.0")).status).toBe(204);
    expect((await (await register("0.17.0")).json()).rev).toBe(12);
    expect(stored()).toMatchObject({ firmware: "0.17.0", rev: 12, recipe_shape: "old" });
    await fourPolls();
  });

  it("a register never lowers a rev that went up while it ran", async () => {
    seed({ recipes: oldPair(), firmware: "0.16.0" });
    // A poll raises rev between the register's read of the switch and its write.
    db.before = async (text) => {
      if (!text.startsWith("insert into switches")) return;
      db.before = null;
      expect((await body(await poll(12, "0.17.0"))).rev).toBe(13);
    };
    expect((await (await register("0.17.0")).json()).rev).toBe(13);
    expect(stored()).toMatchObject({ rev: 13, recipe_shape: "new" });
    expect((await poll(13, "0.17.0")).status).toBe(204);
  });

  it("two polls at once raise rev once, and both answer with it", async () => {
    seed({ recipes: oldPair(), firmware: "0.16.0" });
    // Both read the switch (rev 12, old shape) before either goes on.
    let waiting = 0;
    let release = () => {};
    const bothRead = new Promise<void>((resolve) => (release = resolve));
    db.before = async (text) => {
      if (!text.startsWith("update switches set recipe_shape")) return;
      if (++waiting === 2) release();
      await bothRead;
    };
    const answers = await Promise.all([poll(12, "0.17.0"), poll(12, "0.17.0")]);
    expect(waiting).toBe(2);
    for (const res of answers) {
      expect(res.status).toBe(200);
      const got = await body(res);
      expect([got.rev, got.recipes.map((r) => r.event)]).toEqual([13, ["left", "right"]]);
    }
    expect(stored().rev).toBe(13);
  });

  it("raises rev before it reads the pages and the recipes", async () => {
    seed({ recipes: oldPair() });
    await poll(12, "0.17.0");
    const at = (start: RegExp) => db.log.findIndex((text) => start.test(text));
    expect(at(/^update switches set recipe_shape/)).toBeGreaterThan(-1);
    expect(at(/^update switches set recipe_shape/)).toBeLessThan(at(/from pages/));
    expect(at(/^update switches set recipe_shape/)).toBeLessThan(at(/from recipes/));
  });

  it("a poll with a missing or malformed firmware uses the stored version", async () => {
    for (const firmware of [null, "", "0.17", "v0.17.0", "0.17.0-rc1", "banana"]) {
      seed({ recipes: oldPair(), firmware: "0.17.0" });
      const got = await body(await poll(12, firmware));
      expect([got.rev, got.recipes.map((r) => r.event)]).toEqual([13, ["left", "right"]]);
      expect((await poll(13, firmware)).status).toBe(204);
      expect(stored().firmware).toBe("0.17.0");
      seed({ recipes: oldPair(), firmware: "0.16.0" });
      expect((await poll(12, firmware)).status).toBe(204);
    }
  });

  it("with no usable version at all it sends the old shape", async () => {
    for (const firmware of [null, "garbage", "0.17.0-rc1"]) {
      seed({ recipes: oldPair(), firmware });
      expect((await poll(12, "nonsense")).status).toBe(204);
      expect(await (await poll(11, null)).text()).toBe(PIN_TOGGLE);
    }
  });

  it("a switch with a higher rev: the shape step first, then past its rev, once", async () => {
    seed({ recipes: oldPair(), firmware: "0.16.0" });
    const got = await body(await poll(20, "0.17.0"));
    expect([got.rev, got.recipes.map((r) => r.event)]).toEqual([21, ["left", "right"]]);
    expect(stored()).toMatchObject({ rev: 21, recipe_shape: "new" });
    expect((await poll(21, "0.17.0")).status).toBe(204);
    // Without a shape change it keeps the shape.
    expect((await body(await poll(30, "0.17.0"))).rev).toBe(31);
    expect(stored().recipe_shape).toBe("new");
  });

  it("repeated polls answer 204 and leave rev alone, for every two-light page and both shapes", async () => {
    const kinds = {
      "old pair": oldPair(),
      "old pair with on and off": oldOnOff(),
      "sides": sides("none"),
      "sides, double tap for both": sides("off"),
      "sides, scenes": sides("scenes"),
    };
    for (const [kind, recipes] of Object.entries(kinds)) {
      for (const [shape, firmware] of [["old", "0.16.0"], ["new", "0.17.0"]]) {
        seed({ recipes, firmware, shape });
        for (let i = 0; i < 3; i++) {
          expect([kind, shape, (await poll(12, firmware)).status]).toEqual([kind, shape, 204]);
        }
        expect([kind, shape, stored().rev]).toEqual([kind, shape, 12]);
        // Not even written: the stored dim is already the one the poll computes.
        expect(db.log.filter((text) => text.startsWith("update pages"))).toEqual([]);
      }
    }
  });
});

// ---------------------------------------------------------------- GET and PUT pages

const params = { params: Promise.resolve({ mac: MAC }) };
const getPages = async () =>
  (await (await pagesGet(new Request("http://x"), params)).json()) as { rev: number; recipes: unknown[] };
const putPages = (recipes: unknown[], ids = ["p1"]) =>
  pagesPut(
    new Request("http://x", {
      method: "PUT",
      body: JSON.stringify({
        pageSwipeAxis: "horizontal",
        screenTimeoutSec: 30,
        pages: ids.map((id) => ({
          id,
          name: id,
          theme: "ember",
          face: "fill",
          group: { rtype: "room", rid: "room-1", groupedLightRid: "group-1" },
        })),
        recipes,
      }),
    }),
    params,
  );
const refusal = async (recipes: unknown[]) => {
  seed({ recipes: oldPair() });
  const res = await putPages(recipes);
  expect(res.status).toBe(400);
  // Refused before anything is written.
  expect(db.recipes).toEqual(oldPair());
  expect(stored().rev).toBe(12);
  const error = (await res.json()) as { error: string; details?: string };
  return error.details ?? error.error;
};

describe("GET and PUT /api/switches/{mac}/pages", () => {
  it("GET reads the old pair as sides without storing them or raising rev", async () => {
    seed({ recipes: oldOnOff() });
    const got = await getPages();
    expect(got.recipes).toEqual([side("left", "light-a"), side("right", "light-b")]);
    expect(got.rev).toBe(12);
    expect(db.recipes).toEqual(oldOnOff());
    expect(stored().rev).toBe(12);
  });

  it("PUT stores the old pair of an open editor tab as sides, both toggle", async () => {
    seed({ recipes: oldOnOff() });
    const res = await putPages([
      { ...side("short", "light-a"), action: "on" },
      { ...side("double_click", "light-b"), action: "off" },
    ]);
    expect(res.status).toBe(200);
    const saved = (await res.json()) as { rev: number; recipes: unknown[] };
    expect(saved.rev).toBe(13);
    expect(saved.recipes).toEqual([side("left", "light-a"), side("right", "light-b")]);
    expect(db.recipes).toEqual(sides("none"));
    // The shape stays the poll's to change.
    expect(stored().recipe_shape).toBe("old");
  });

  it("PUT stores a two-light double tap with the left light as target and both in targets", async () => {
    seed({ recipes: oldPair() });
    const res = await putPages([
      side("left", "light-a"),
      side("right", "light-b"),
      { ...doubleOff, targets: [both[1], both[0]] },
    ]);
    expect(res.status).toBe(200);
    expect(db.recipes).toEqual(sides("off"));
    expect(db.pages[0].dim).toEqual(lights("light-a", "light-b"));
    expect((await getPages()).recipes).toEqual([side("left", "light-a"), side("right", "light-b"), doubleOff]);
  });

  it("PUT with scenes on the double tap stores dim for the two lights", async () => {
    seed({ recipes: oldPair() });
    expect((await putPages([side("left", "light-a"), side("right", "light-b"), doubleScenes])).status).toBe(200);
    expect(db.recipes).toEqual(sides("scenes"));
    expect(db.pages[0].dim).toEqual(lights("light-a", "light-b"));
    expect((await poll(13, "0.16.0")).status).toBe(204);
  });

  it("PUT refuses a page that is not one light on each side", async () => {
    const left = side("left", "light-a");
    const right = side("right", "light-b");
    expect(await refusal([left])).toBe("page p1 needs both left and right");
    expect(await refusal([right])).toBe("page p1 needs both left and right");
    expect(await refusal([left, right, side("short", "light-a")])).toBe(
      "page p1 cannot have short with left and right",
    );
    expect(await refusal([left, side("right", "light-a")])).toBe(
      "left and right must be two different lights on page p1",
    );
    expect(await refusal([left, { ...right, action: "on" }])).toBe("right must toggle one light");
    expect(await refusal([{ ...left, target: { rtype: "grouped_light", rid: "group-1" } }, right])).toBe(
      "left must toggle one light",
    );
    expect(await refusal([{ ...doubleScenes, event: "left" }, right])).toBe("left must toggle one light");
    expect(await refusal([left, side("right", "far")])).toBe("Recipes must belong to the page's room or zone.");
    expect(await refusal([left, right, right])).toBe("duplicate recipe for p1:right");
  });

  it("PUT refuses a two-light double tap that is not for the page's two lights", async () => {
    const page = [side("left", "light-a"), side("right", "light-b")];
    const wrong = "double_click targets must be the page's two lights";
    const withTargets = (targets: unknown[]) => [...page, { ...doubleOff, targets }];
    expect(await refusal(withTargets([both[0]]))).toBe(wrong);
    expect(await refusal(withTargets([]))).toBe(wrong);
    expect(await refusal(withTargets([both[0], both[0]]))).toBe(wrong);
    expect(await refusal(withTargets([both[0], { rtype: "light", rid: "plug" }]))).toBe(wrong);
    expect(await refusal(withTargets([...both, { rtype: "light", rid: "plug" }]))).toBe(wrong);
    const target = { rtype: "light", rid: "light-a" };
    const noTarget = "double_click on a page with left and right takes targets, not target";
    expect(await refusal([...page, { ...doubleOff, target }])).toBe(noTarget);
    expect(await refusal([...page, { ...doubleOff, targets: undefined, target }])).toBe(noTarget);
    // Lights of another kind, or two lights without sides, are not a double tap at all.
    await refusal(withTargets([both[0], { rtype: "grouped_light", rid: "group-1" }]));
    expect(await refusal([side("short", "light-a"), doubleOff])).toBe("off requires a target");
  });

  it("6 pages with 18 recipes: 0.16.0 gets 12, 0.17.0 gets 18; a 19th is refused", async () => {
    const ids = ["p1", "p2", "p3", "p4", "p5", "p6"];
    const all = ids.flatMap((id) => [
      side("left", "light-a", id),
      side("right", "light-b", id),
      { ...doubleOff, pageId: id },
    ]);
    seed({
      recipes: oldPair(),
      pages: ids.map((id, i) => storedPage(id, id, lights("light-a", "light-b"), "fill", i)),
    });
    expect((await putPages(all, ids)).status).toBe(200);
    expect(db.recipes).toHaveLength(18);
    const old = await body(await poll(12, "0.16.0"));
    expect(old.rev).toBe(13);
    expect(old.recipes.map((r) => `${r.pageId} ${r.event}`)).toEqual(
      ids.flatMap((id) => [`${id} short`, `${id} double_click`]),
    );
    const now = await body(await poll(13, "0.17.0"));
    expect(now.rev).toBe(14);
    expect(now.recipes).toEqual(all);
    const res = await putPages([...all, side("short", "light-a")], ids);
    expect(((await res.json()) as { details: string }).details).toBe("at most 18 recipes on a round display");
  });
});
