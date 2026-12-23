// SQL for the time on each Wi-Fi access point (lib/wifi-ap.ts; contract #124). Reads and names
// are scoped by user_id. The poll's read-modify-write is a compare-and-set on
// switches.wifi_ap_version, in one statement with the hours it adds.

import { sql } from "@/lib/sql";
import {
  AP_PERIODS,
  AP_RETENTION_MS,
  apDetails,
  applyApReport,
  hourStart,
  type ApDetails,
  type ApPeriodId,
  type ApReport,
  type ApState,
  type ApTotals,
} from "@/lib/wifi-ap";
import { withRetry } from "@/lib/wifi-db";
import { wifiSignalOfRow } from "@/lib/wifi-signal";

type Row = Record<string, unknown>;

/** Old hours deleted at a time; the rest wait for the next hour's first report. */
const PURGE_BATCH = 2000;

function ms(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isNaN(n) ? null : n;
}

const iso = (value: number | null) => (value === null ? null : new Date(value).toISOString());

/**
 * Counts one poll's report. Two polls at once, or the same one twice: the second finds another
 * version, reads the totals the first one stored, and adds only what they lack.
 */
export async function recordApReport(switchId: string, report: ApReport, nowMs: number): Promise<void> {
  const hour = iso(hourStart(nowMs));
  const seenBefore = await withRetry<{ at: number | null } | null>(async () => {
    const rows = await sql()`
      select wifi_ap_boot, wifi_ap_totals, wifi_ap_counted_at, wifi_ap_seen_at, wifi_ap_version,
             coalesce(
               (select json_agg(h.ap) from wifi_ap_hours h where h.switch_id = s.id and h.hour = ${hour}::timestamptz),
               '[]'::json
             ) as hour_aps
      from switches s
      where id = ${switchId}
    `;
    const row = rows[0] as Row | undefined;
    if (!row) return null;
    const stored: ApState = {
      boot: row.wifi_ap_boot ? String(row.wifi_ap_boot) : null,
      totals: (row.wifi_ap_totals as ApTotals | null) ?? null,
      countedAt: ms(row.wifi_ap_counted_at),
      seenAt: ms(row.wifi_ap_seen_at),
    };
    const applied = applyApReport(stored, report, nowMs, row.hour_aps as string[]);
    if (!applied) return null;
    const { state, amounts } = applied;
    const added = JSON.stringify(amounts.map((a) => ({ ap: a.ap, seconds: a.seconds, signal_sum: a.signalSum })));
    const written = await sql()`
      with u as (
        update switches set
          wifi_ap = ${report.ap},
          wifi_ap_seen_at = ${iso(state.seenAt)}::timestamptz,
          wifi_ap_boot = ${state.boot},
          wifi_ap_totals = ${state.totals ? JSON.stringify(state.totals) : null}::jsonb,
          wifi_ap_counted_at = ${iso(state.countedAt)}::timestamptz,
          wifi_ap_version = wifi_ap_version + 1
        where id = ${switchId} and wifi_ap_version = ${Number(row.wifi_ap_version)}
        returning id
      ), added as (
        insert into wifi_ap_hours (switch_id, hour, ap, seconds, signal_sum)
        select u.id, ${hour}::timestamptz, r.ap, r.seconds, r.signal_sum
        from u cross join jsonb_to_recordset(${added}::jsonb) as r(ap text, seconds integer, signal_sum bigint)
        on conflict (switch_id, hour, ap) do update set
          seconds = wifi_ap_hours.seconds + excluded.seconds,
          signal_sum = wifi_ap_hours.signal_sum + excluded.signal_sum
      )
      select count(*)::int as n from u
    `;
    return Number((written[0] as Row).n) === 1 ? { at: stored.seenAt } : false;
  });

  // Once an hour per reporting switch, while the database is awake for its poll anyway: every
  // switch's old hours go, those of switches that stopped reporting included.
  if (seenBefore && (seenBefore.at === null || hourStart(seenBefore.at) !== hourStart(nowMs))) {
    await deleteOldAps(nowMs);
  }
}

/**
 * Deletes hours past the 30 days, then the names given more than 30 days ago to access points that
 * are neither in the history nor the current one of any switch of their home.
 */
export async function deleteOldAps(nowMs: number): Promise<void> {
  const cutoff = iso(nowMs - AP_RETENTION_MS);
  await sql()`
    delete from wifi_ap_hours
    where (switch_id, hour, ap) in (
      select switch_id, hour, ap from wifi_ap_hours
      where hour < ${cutoff}::timestamptz
      order by hour
      limit ${PURGE_BATCH}
      for update skip locked
    )
  `;
  await sql()`
    delete from wifi_ap_names n
    where n.named_at < ${cutoff}::timestamptz
      and not exists (
        select 1 from switches s
        where s.user_id = n.user_id and s.bridgeid = n.bridgeid
          and (s.wifi_ap = n.ap
               or exists (select 1 from wifi_ap_hours h where h.switch_id = s.id and h.ap = n.ap))
      )
  `;
}

/** A switch's access points now and per period, for its owner; null when it is not theirs. */
export async function loadApDetails(userId: string, mac: string, nowMs: number): Promise<ApDetails | null> {
  const found = await sql()`
    select id, bridgeid, wifi_ap, wifi_ap_seen_at, wifi_rssi, wifi_drops, wifi_reason, uptime_min,
           wifi_tx_power, wifi_tx_limit, wifi_seen_at
    from switches
    where user_id = ${userId} and mac = ${mac}
    limit 1
  `;
  const sw = found[0] as Row | undefined;
  if (!sw) return null;
  const bridgeid = String(sw.bridgeid);
  const periods = JSON.stringify(AP_PERIODS.map((p) => ({ id: p.id, start: iso(nowMs - p.ms) })));
  const [rows, names] = await Promise.all([
    sql()`
      select p.id as period, h.ap, sum(h.seconds)::float8 as seconds, sum(h.signal_sum)::float8 as signal_sum,
             min(h.hour) as first
      from jsonb_to_recordset(${periods}::jsonb) as p(id text, start timestamptz)
      join wifi_ap_hours h on h.switch_id = ${String(sw.id)} and h.hour > p.start
      group by p.id, h.ap
    `,
    sql()`select ap, name from wifi_ap_names where user_id = ${userId} and bridgeid = ${bridgeid}`,
  ]);
  return apDetails({
    mac,
    bridgeid,
    ap: sw.wifi_ap ? String(sw.wifi_ap) : null,
    seenAt: iso(ms(sw.wifi_ap_seen_at)),
    wifiSignal: wifiSignalOfRow(sw),
    names: Object.fromEntries(names.map((row) => [String(row.ap), String(row.name)])),
    rows: rows.map((row) => ({
      period: row.period as ApPeriodId,
      ap: String(row.ap),
      seconds: Number(row.seconds),
      signalSum: Number(row.signal_sum),
      first: iso(ms(row.first)) as string,
    })),
    nowMs,
  });
}

/**
 * Names an access point of a home, or clears its name with null. false: no switch of this account
 * on this Bridge has reported it (so names can't pile up for access points that don't exist).
 */
export async function setApName(userId: string, bridgeid: string, ap: string, name: string | null): Promise<boolean> {
  if (name === null) {
    await sql()`delete from wifi_ap_names where user_id = ${userId} and bridgeid = ${bridgeid} and ap = ${ap}`;
    return true;
  }
  const rows = await sql()`
    insert into wifi_ap_names (user_id, bridgeid, ap, name)
    select b.user_id, b.bridgeid, ${ap}::text, ${name}::text
    from bridges b
    where b.user_id = ${userId} and b.bridgeid = ${bridgeid}
      and exists (
        select 1 from switches s
        where s.user_id = b.user_id and s.bridgeid = b.bridgeid
          and (s.wifi_ap = ${ap}::text
               or exists (select 1 from wifi_ap_hours h where h.switch_id = s.id and h.ap = ${ap}::text))
      )
    on conflict (user_id, bridgeid, ap) do update set name = excluded.name, named_at = now()
    returning ap
  `;
  return rows.length > 0;
}
