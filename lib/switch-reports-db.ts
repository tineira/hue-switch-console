// SQL for the history of a switch's check-ins (lib/switch-reports.ts): one row per accepted config
// poll with every reading it carried, kept in full for 30 days.

import { sql } from "@/lib/sql";
import { MAX_POINTS, type SwitchReports } from "@/lib/switch-reports";
import { AP_RETENTION_MS, type ApReport } from "@/lib/wifi-ap";
import type { WifiReport } from "@/lib/wifi-signal";

/** A poll this soon after the last one stored adds nothing: the fastest pace is 30 s, so only a loop gets here. */
const MIN_APART_SEC = 5;
/** Old rows each poll deletes, of any switch: more than the one it adds, so a backlog shrinks. */
const PURGE_PER_POLL = 20;
/** Old rows deleted when the history is opened. */
const PURGE_BATCH = 2000;

const iso = (ms: number) => new Date(ms).toISOString();

/** Adds one poll. A reading that is not in it is stored as null, never as the one before. */
export async function recordReport(input: {
  switchId: string;
  pollSec: number;
  firmware: string | null;
  boot: string | null;
  wifiReport: WifiReport | null;
  apReport: ApReport | null;
  battery: number | null;
}): Promise<void> {
  const { wifiReport: wifi, apReport } = input;
  const totals = apReport && (apReport.aps || apReport.noWifi !== null) ? { ...apReport.aps, noWifi: apReport.noWifi } : null;
  await sql()`
    with old as (
      delete from switch_reports
      where (switch_id, at) in (
        select switch_id, at from switch_reports
        where at < now() - make_interval(secs => ${AP_RETENTION_MS / 1000})
        order by at
        limit ${PURGE_PER_POLL}
        for update skip locked
      )
    )
    insert into switch_reports
      (switch_id, poll_sec, firmware, boot, uptime_min, rssi, drops, reason, tx_power, tx_limit, ap, ap_totals, battery_pct)
    select id, ${input.pollSec}::integer, ${input.firmware}::text, ${input.boot}::text,
           ${wifi?.uptimeMin ?? null}::integer, ${wifi?.rssi ?? null}::smallint, ${wifi?.drops ?? null}::integer,
           ${wifi?.reason ?? null}::smallint, ${wifi?.txPower ?? null}::numeric, ${wifi?.txLimit ?? null}::numeric,
           ${apReport?.ap ?? null}::text, ${totals ? JSON.stringify(totals) : null}::jsonb, ${input.battery}::smallint
    from switches
    where id = ${input.switchId}
      and not exists (
        select 1 from switch_reports r
        where r.switch_id = ${input.switchId} and r.at > now() - make_interval(secs => ${MIN_APART_SEC})
      )
    on conflict (switch_id, at) do nothing
  `;
}

/** For when no switch reports anymore: opening the history deletes what is past the 30 days too. */
export async function deleteOldReports(nowMs: number): Promise<void> {
  await sql()`
    delete from switch_reports
    where (switch_id, at) in (
      select switch_id, at from switch_reports
      where at < ${iso(nowMs - AP_RETENTION_MS)}::timestamptz
      order by at
      limit ${PURGE_BATCH}
      for update skip locked
    )
  `;
}

/**
 * One switch's check-ins in a time range, at most MAX_POINTS points. `switchId` must be a switch the
 * caller owns.
 *
 * A reading holds until the next one, or for one check-in when the next is more than two late (the
 * switch was silent). Check-ins closer together than a point is long are put in one: the average
 * signal, the access point of most of them, the highest transmit power, the lowest limit and the
 * last battery level. Drops and restarts are found between every two check-ins, before that.
 */
export async function loadReports(switchId: string, mac: string, fromMs: number, toMs: number, nowMs: number): Promise<SwitchReports> {
  const from = iso(fromMs);
  const to = iso(toMs);
  // Older rows may wait for their purge: they are not part of the history anymore.
  const kept = iso(nowMs - AP_RETENTION_MS);
  const step = Math.max(1, Math.ceil((toMs - fromMs) / 1000 / MAX_POINTS));
  const rows = await sql()`
    with raw as (
      (select at, poll_sec, firmware, boot, uptime_min, rssi, drops, reason, tx_power, tx_limit, ap, battery_pct
       from switch_reports where switch_id = ${switchId} and at < ${from}::timestamptz order by at desc limit 1)
      union all
      (select at, poll_sec, firmware, boot, uptime_min, rssi, drops, reason, tx_power, tx_limit, ap, battery_pct
       from switch_reports where switch_id = ${switchId} and at >= ${from}::timestamptz and at < ${to}::timestamptz)
      union all
      (select at, poll_sec, firmware, boot, uptime_min, rssi, drops, reason, tx_power, tx_limit, ap, battery_pct
       from switch_reports where switch_id = ${switchId} and at >= ${to}::timestamptz order by at limit 1)
    ), timed as (
      select *, lead(at) over (order by at) as next_at from raw
    ), held as (
      select *, case
        when coalesce(next_at, now()) <= at + make_interval(secs => poll_sec * 3 + 60) then coalesce(next_at, now())
        else at + make_interval(secs => poll_sec)
      end as until
      from timed
    ), spans as (
      select *,
             round(extract(epoch from greatest(at, ${from}::timestamptz) - ${from}::timestamptz))::integer as s,
             round(extract(epoch from least(until, ${to}::timestamptz) - ${from}::timestamptz))::integer as e
      from held
      where until > ${from}::timestamptz and at < ${to}::timestamptz
    ), points as (
      select min(s) as s, max(e) as e,
             round(sum(rssi * greatest(e - s, 1)) / nullif(sum(greatest(e - s, 1)) filter (where rssi is not null), 0))::integer as rssi,
             mode() within group (order by ap) as ap,
             max(tx_power) as power, min(tx_limit) as power_limit,
             (array_agg(battery_pct order by at desc) filter (where battery_pct is not null))[1] as battery
      from spans
      group by s / ${step}::integer
    ), reported as (
      select at, firmware, boot, uptime_min, drops, reason from raw where at >= ${from}::timestamptz and uptime_min is not null
      union all
      (select at, firmware, boot, uptime_min, drops, reason
       from switch_reports where switch_id = ${switchId} and at < ${from}::timestamptz and uptime_min is not null
       order by at desc limit 1)
    ), told as (
      select at, firmware, boot, uptime_min, drops, reason,
             lag(at) over w as prev_at, lag(firmware) over w as prev_firmware, lag(boot) over w as prev_boot,
             lag(uptime_min) over w as prev_uptime, lag(drops) over w as prev_drops
      from reported
      window w as (order by at)
    ), starts as (
      select *, case when boot is not null and prev_boot is not null then boot <> prev_boot
                     else uptime_min < prev_uptime end as restarted
      from told
      where prev_at is not null and at >= ${from}::timestamptz and at < ${to}::timestamptz
    ), events as (
      select round(extract(epoch from at - ${from}::timestamptz))::integer as t, restarted, reason,
             case when firmware <> prev_firmware then firmware end as firmware,
             case when restarted then coalesce(drops, 0) else greatest(drops - prev_drops, 0) end as lost
      from starts
    )
    select
      (select json_agg(json_build_array(s, e, rssi, ap, power, power_limit, battery) order by s) from points) as points,
      (select json_agg(json_build_array(t, lost, reason) order by t) from (
         select min(t) as t, least(sum(lost), 2147483647)::integer as lost, (array_agg(reason order by t desc))[1] as reason
         from events where lost > 0 group by t / ${step}::integer
       ) d) as drops,
      (select json_agg(json_build_array(t, n, firmware) order by t) from (
         select min(t) as t, count(*)::integer as n, (array_agg(firmware order by t desc) filter (where firmware is not null))[1] as firmware
         from events where restarted group by t / ${step}::integer
       ) r) as restarts,
      (select min(at) from switch_reports where switch_id = ${switchId} and at >= ${kept}::timestamptz) as since,
      exists (select 1 from switch_reports where switch_id = ${switchId} and at >= ${kept}::timestamptz and battery_pct is not null) as has_battery,
      (select max(at) from switch_reports where switch_id = ${switchId} and at >= ${kept}::timestamptz and battery_pct = 100) as full_at
  `;
  const row = (rows[0] ?? {}) as Record<string, unknown>;
  const time = (value: unknown) => (value ? new Date(value as string | Date).toISOString() : null);
  return {
    mac,
    from,
    to,
    now: iso(nowMs),
    since: time(row.since),
    points: (row.points as SwitchReports["points"] | null) ?? [],
    drops: (row.drops as SwitchReports["drops"] | null) ?? [],
    restarts: (row.restarts as SwitchReports["restarts"] | null) ?? [],
    has_battery: row.has_battery === true,
    battery_full_at: time(row.full_at),
  };
}
