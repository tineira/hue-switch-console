// SQL for the time on each Wi-Fi access point (lib/wifi-ap.ts; contract #124) and the transmit
// power per hour (contract #123). Reads and names
// are scoped by user_id. The poll's read-modify-write is a compare-and-set on
// switches.wifi_ap_version, in one statement with the hours it adds.

import { jsonRows } from "@/lib/json-rows";
import { sql } from "@/lib/sql";
import {
  AP_RETENTION_MS,
  HOUR_MS,
  applyApReport,
  hourStart,
  type ApReport,
  type ApState,
  type ApTotals,
} from "@/lib/wifi-ap";
import { withRetry } from "@/lib/wifi-db";
import { HISTORY_HOURS, type ApHistory, type ApHourRow, type TxHourRow } from "@/lib/wifi-history";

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
      select row_to_json(r) as row from (
        select wifi_ap_boot, wifi_ap_totals, wifi_ap_counted_at, wifi_ap_seen_at, wifi_ap_version,
               coalesce(
                 (select json_agg(h.ap) from wifi_ap_hours h where h.switch_id = s.id and h.hour = ${hour}::timestamptz),
                 '[]'::json
               ) as hour_aps
        from switches s
        where id = ${switchId}
      ) r
    `;
    const row = jsonRows(rows)[0] as Row | undefined;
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
 * Keeps the hour's highest transmit power and lowest battery limit. greatest and least skip nulls,
 * so a poll without a limit leaves the one seen earlier in the hour.
 */
export async function recordTxPower(switchId: string, power: number, limit: number | null, nowMs: number): Promise<void> {
  const rows = await sql()`
    insert into wifi_tx_hours (switch_id, hour, tx_power, tx_limit)
    select id, ${iso(hourStart(nowMs))}::timestamptz, ${power}::numeric, ${limit}::numeric
    from switches where id = ${switchId}
    on conflict (switch_id, hour) do update set
      tx_power = greatest(wifi_tx_hours.tx_power, excluded.tx_power),
      tx_limit = least(wifi_tx_hours.tx_limit, excluded.tx_limit)
    where wifi_tx_hours.tx_power is distinct from greatest(wifi_tx_hours.tx_power, excluded.tx_power)
       or wifi_tx_hours.tx_limit is distinct from least(wifi_tx_hours.tx_limit, excluded.tx_limit)
    returning (xmax = 0) as first
  `;
  // A poll that changes neither value writes nothing and returns no row.
  // Once an hour per switch, as for access points, but also for switches that report none.
  if (rows[0]?.first === true) await deleteOldTx(nowMs);
}

async function deleteOldTx(nowMs: number): Promise<void> {
  await sql()`
    delete from wifi_tx_hours
    where (switch_id, hour) in (
      select switch_id, hour from wifi_tx_hours
      where hour < ${iso(nowMs - AP_RETENTION_MS)}::timestamptz
      order by hour
      limit ${PURGE_BATCH}
      for update skip locked
    )
  `;
}

/**
 * Deletes hours past the 30 days (access points and transmit power), then the names given more than 30 days ago to access points that
 * are neither in the history nor the current one of any switch of their home.
 */
export async function deleteOldAps(nowMs: number): Promise<void> {
  const cutoff = iso(nowMs - AP_RETENTION_MS);
  await deleteOldTx(nowMs);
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

async function loadApNames(userId: string, bridgeid: string): Promise<Record<string, string>> {
  const rows = await sql()`select ap, name from wifi_ap_names where user_id = ${userId} and bridgeid = ${bridgeid}`;
  return Object.fromEntries(rows.map((row) => [String(row.ap), String(row.name)]));
}

/**
 * The home's 30 days, the running hour included. The rows are put together as JSON arrays in the
 * database: a home has tens of thousands of them. Both reads use the tables' primary keys.
 */
export async function loadApHistory(userId: string, bridgeid: string, nowMs: number): Promise<ApHistory> {
  const end = hourStart(nowMs) + HOUR_MS;
  const start = end - HISTORY_HOURS * HOUR_MS;
  const [rows, names] = await Promise.all([
    sql()`
      select s.mac,
             coalesce(
               (select json_agg(json_build_array(
                         (extract(epoch from h.hour - ${iso(start)}::timestamptz) / 3600)::integer, h.ap, h.seconds, h.signal_sum
                       ) order by h.hour, h.ap)
                from wifi_ap_hours h
                where h.switch_id = s.id and h.hour >= ${iso(start)}::timestamptz and h.hour < ${iso(end)}::timestamptz),
               '[]'::json
             ) as ap_hours,
             coalesce(
               (select json_agg(json_build_array(
                         (extract(epoch from t.hour - ${iso(start)}::timestamptz) / 3600)::integer, t.tx_power, t.tx_limit
                       ) order by t.hour)
                from wifi_tx_hours t
                where t.switch_id = s.id and t.hour >= ${iso(start)}::timestamptz and t.hour < ${iso(end)}::timestamptz),
               '[]'::json
             ) as tx_hours
      from switches s
      where s.user_id = ${userId} and s.bridgeid = ${bridgeid}
      order by s.created_at
    `,
    loadApNames(userId, bridgeid),
  ]);
  return {
    bridgeid,
    start: new Date(start).toISOString(),
    hours: HISTORY_HOURS,
    now: new Date(nowMs).toISOString(),
    names,
    switches: rows.map((row) => ({
      mac: String(row.mac),
      ap_hours: row.ap_hours as ApHourRow[],
      tx_hours: row.tx_hours as TxHourRow[],
    })),
  };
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
