import { readFileSync } from "node:fs";
import { answerJsonRows } from "./fake-json-rows";

// An in-memory stand-in for the SQL client (lib/sql.ts), for the Round poll, register and pages
// PUT. It answers only the statements lib/db.ts sends on those paths, and throws on any other, so
// a changed statement fails the tests instead of passing unread. Each statement runs whole, one
// at a time, as a single-row UPDATE does in Postgres: two requests interleave only between
// statements. `recipes.event` accepts what db/schema.sql accepts.

type Row = Record<string, unknown>;

export type FakeSwitch = Row & {
  id: string;
  mac: string;
  rev: number;
  firmware: string | null;
  recipe_shape: string;
};

const schema = readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");

/** The events the last `recipes.event` check in db/schema.sql allows. */
function allowedEvents(): string[] {
  const checks = [...schema.matchAll(/check \(event in \(([^)]*)\)\)/g)];
  return [...checks[checks.length - 1][1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

const copy = <T>(value: T): T => structuredClone(value);

export class FakeRoundDb {
  switches: FakeSwitch[] = [];
  pages: Row[] = [];
  recipes: Row[] = [];
  simpleChannels: Row[] = [];
  bridges: Row[] = [];
  log: string[] = [];
  /** Runs before each statement: the tests hold a request here to interleave two. */
  before: ((text: string) => Promise<void> | void) | null = null;

  reset() {
    this.switches = [];
    this.pages = [];
    this.recipes = [];
    this.simpleChannels = [];
    this.bridges = [];
    this.log = [];
    this.before = null;
  }

  client() {
    return Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        let text = strings[0] ?? "";
        for (let i = 1; i < strings.length; i++) text += `$${i}${strings[i]}`;
        text = text.replace(/\s+/g, " ").trim();
        await this.before?.(text);
        this.log.push(text);
        return copy(answerJsonRows(text, (query) => this.run(query, values)));
      },
      {
        query: async (text: string) => {
          throw new Error(`fake db: unexpected query ${text}`);
        },
        transaction: async () => {
          throw new Error("fake db: unexpected transaction");
        },
      },
    );
  }

  private run(text: string, values: unknown[]): Row[] {
    const at = (n: string | undefined) => values[Number(n) - 1];
    /** The value of the parameter that `pattern` captures. */
    const param = (pattern: RegExp) => at(pattern.exec(text)?.[1]);
    const byId = (id: unknown) => this.switches.filter((sw) => sw.id === id);

    if (/^select id, user_id, mac, .* from switches where user_id = \$1 and mac = \$2 limit 1$/.test(text)) {
      return this.switches.filter((sw) => sw.mac === values[1] && (sw.user_id === undefined || sw.user_id === values[0]));
    }
    if (text === "select rev from switches where id = $1") return byId(values[0]);
    // getPollTopology: the topology is left out when the caller names the version it still has.
    if (/^with stored as materialized .* from bridges where user_id = \$1 and bridgeid = \$2 \), versioned .* version is distinct from \$3::text then topology end as topology from versioned$/.test(text)) {
      return this.bridges
        .filter((row) => row.bridgeid === values[1])
        .map((row) => {
          const version = JSON.stringify(row.snapshot);
          return { version, topology: version === values[2] ? null : row.snapshot };
        });
    }
    if (/^select .*snapshot.* from bridges where user_id = \$1 and bridgeid = \$2 limit 1$/.test(text)) {
      return this.bridges.filter((row) => row.bridgeid === values[1]);
    }
    if (/^select id, name, sort_order, .* from pages where switch_id = \$1 order by/.test(text)) {
      return this.pages
        .filter((row) => row.switch_id === values[0])
        .sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
    }
    if (/^select page_id, event, .* from recipes where switch_id = \$1 and page_id is not null$/.test(text)) {
      return this.recipes.filter((row) => row.switch_id === values[0] && row.page_id !== null);
    }
    if (/^select channel_id, kind, .* from simple_channels where switch_id = \$1 order by channel_id asc$/.test(text)) {
      return this.simpleChannels.filter((row) => row.switch_id === values[0]);
    }
    if (/^select channel_id, .* from recipes where switch_id = \$1 and channel_id = 'c1'/.test(text)) return [];

    if (
      text ===
      "update switches set recipe_shape = $1, rev = rev + 1, rev_changed_at = now() " +
        "where id = $2 and recipe_shape <> $3 returning rev"
    ) {
      const hit = byId(values[1]).filter((sw) => sw.recipe_shape !== values[2]);
      for (const sw of hit) Object.assign(sw, { recipe_shape: values[0], rev: sw.rev + 1 });
      return hit;
    }
    if (text === "update switches set rev = rev + 1, rev_changed_at = now() where id = $1 returning rev") {
      for (const sw of byId(values[0])) sw.rev += 1;
      return byId(values[0]);
    }
    if (/^update switches set rev = greatest\(rev, \$1::integer \+ 1\), .* where id = \$2 returning rev$/.test(text)) {
      for (const sw of byId(values[1])) sw.rev = Math.max(sw.rev, Number(values[0]) + 1);
      return byId(values[1]);
    }
    if (/^update switches set last_seen_at = now\(\), api_key_id = /.test(text)) {
      const hit = byId(param(/ where id = \$(\d+) returning restart_boot$/));
      const boot = param(/ boot = coalesce\(\$(\d+)::text, boot\)/) as string | null;
      const unsupported = param(/ restart_boot = case when \$(\d+) or restart_boot <> /) === true;
      for (const sw of hit) {
        const other = boot !== null && Boolean(sw.restart_boot) && sw.restart_boot !== boot;
        if (other) sw.restarted_at = new Date().toISOString();
        if (other || unsupported) Object.assign(sw, { restart_requested_at: null, restart_boot: null });
        sw.boot = boot ?? sw.boot ?? null;
        sw.firmware = (param(/ firmware = coalesce\(\$(\d+)::text, firmware\)/) as string | null) ?? sw.firmware;
        sw.applied_rev = param(/applied_rev = coalesce\(\$(\d+)::integer/) ?? sw.applied_rev;
        sw.served_rev = param(/served_rev = \$(\d+)/);
        sw.battery_pct = param(/ battery_pct = \$(\d+)::integer/) ?? null;
      }
      return hit;
    }
    if (/^update switches set editing_until = /.test(text)) return [];
    // The Switches page's list: only the columns it names, so a forgotten one is missing here too.
    const list = /^select (.+) from switches where user_id = \$1 order by last_seen_at desc nulls last$/.exec(text);
    if (list) {
      const columns = list[1].split(", ");
      return this.switches
        .filter((row) => row.user_id === values[0])
        .map((row) => Object.fromEntries(columns.map((column) => [column, row[column]])));
    }
    if (text === "update switches set restart_requested_at = null, restart_boot = null where user_id = $1 and id = $2") {
      for (const sw of byId(values[1])) Object.assign(sw, { restart_requested_at: null, restart_boot: null });
      return [];
    }
    if (
      text ===
      "update switches set restart_requested_at = now(), restart_boot = boot, restarted_at = null " +
        "where user_id = $1 and id = $2 and boot is not null and restart_requested_at is null"
    ) {
      for (const sw of byId(values[1]).filter((item) => item.boot && !item.restart_requested_at)) {
        Object.assign(sw, { restart_requested_at: new Date().toISOString(), restart_boot: sw.boot, restarted_at: null });
      }
      return [];
    }
    if (/^update switches set page_swipe_axis = \$1, .* rev = rev \+ 1, .* where id = \$4 returning rev/.test(text)) {
      for (const sw of byId(values[3])) {
        Object.assign(sw, {
          page_swipe_axis: values[0],
          screen_timeout_sec: values[1],
          page_seq: values[2],
          rev: sw.rev + 1,
        });
      }
      return byId(values[3]);
    }
    if (/^update pages set group_rtype = /.test(text)) {
      const [group_rtype, group_rid, grouped_light_rid, dim, switchId, id] = values;
      for (const row of this.pages.filter((p) => p.switch_id === switchId && p.id === id)) {
        Object.assign(row, { group_rtype, group_rid, grouped_light_rid, dim: dim ? JSON.parse(String(dim)) : null });
      }
      return [];
    }

    if (text === "delete from recipes where switch_id = $1 and page_id is not null") {
      this.recipes = this.recipes.filter((row) => row.switch_id !== values[0]);
      return [];
    }
    if (text === "delete from pages where switch_id = $1") {
      this.pages = this.pages.filter((row) => row.switch_id !== values[0]);
      return [];
    }
    if (/^insert into pages \( switch_id, id, name, sort_order, theme, face,/.test(text)) {
      const [switch_id, id, name, sort_order, theme, face, group_rtype, group_rid, grouped_light_rid, dim] = values;
      this.pages.push({
        switch_id, id, name, sort_order, theme, face, group_rtype, group_rid, grouped_light_rid,
        dim: dim ? JSON.parse(String(dim)) : null,
      });
      return [];
    }
    if (/^insert into recipes \( switch_id, page_id, event, action, target_rtype, target_rid(, targets)? \)/.test(text)) {
      const [switch_id, page_id, event, action, target_rtype, target_rid, targets] = values;
      if (!allowedEvents().includes(String(event))) {
        throw Object.assign(new Error("violates check constraint recipes_event_check"), { code: "23514" });
      }
      this.recipes.push({
        switch_id, page_id, event, action, target_rtype, target_rid,
        targets: targets ? JSON.parse(String(targets)) : [],
      });
      return [];
    }

    if (/^insert into bridges /.test(text)) {
      const row = { user_id: values[0], bridgeid: values[1], bridge_ip: values[2], snapshot: JSON.parse(String(values[3])) };
      this.bridges = [...this.bridges.filter((b) => b.bridgeid !== row.bridgeid), row];
      return [{ ...row, kept: false }];
    }
    if (/^insert into switches \( .* on conflict \(user_id, mac\) do update set /.test(text)) {
      const sw = this.switches.find((item) => item.mac === values[1]);
      if (!sw) throw new Error("fake db: the tests register only stored switches");
      const inserted = Number(values[8]);
      const bump = /rev = case when \$(\d+)::boolean then switches\.rev \+ 1 else switches\.rev end/.exec(text);
      if (bump) {
        if (at(bump[1])) sw.rev += 1;
      } else if (/ rev = excluded\.rev,/.test(text)) {
        sw.rev = inserted;
      } else {
        throw new Error("fake db: unknown rev rule in the register upsert");
      }
      if (/recipe_shape/.test(text.slice(text.indexOf("do update set"), text.indexOf(" returning ")))) {
        throw new Error("fake db: a register must not change recipe_shape");
      }
      sw.firmware = values[3] as string | null;
      sw.bridgeid = values[4];
      return [sw];
    }
    throw new Error(`fake db: unknown statement: ${text}`);
  }
}
