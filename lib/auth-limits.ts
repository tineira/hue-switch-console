import { sql } from "@/lib/sql";

// Sign-in rate limits kept in auth_events and code_requests (docs/archive/specs/multi-user-accounts.md §2.5).

type Kind = "code_failed" | "invite_requested";

async function count(kind: Kind, where: { email?: string; ip?: string }, minutes: number) {
  const since = new Date(Date.now() - minutes * 60_000).toISOString();
  const rows = where.email
    ? await sql()`select count(*)::int as n from auth_events
        where kind = ${kind} and email = ${where.email} and created_at > ${since}`
    : where.ip
      ? await sql()`select count(*)::int as n from auth_events
          where kind = ${kind} and ip = ${where.ip} and created_at > ${since}`
      : await sql()`select count(*)::int as n from auth_events
          where kind = ${kind} and created_at > ${since}`;
  return (rows[0] as { n: number }).n;
}

/** Code requests allowed per window. Each count includes the request being decided. */
export const CODE_REQUEST_LIMITS = { email15m: 3, ipHour: 10, accountDay: 5 };

export type CodeRequestCounts = { email15m: number; ipHour: number; accountDay: number };

export function codeRequestWithinLimits(c: CodeRequestCounts): boolean {
  const l = CODE_REQUEST_LIMITS;
  return c.email15m <= l.email15m && c.ipHour <= l.ipHour && c.accountDay <= l.accountDay;
}

/** "limited": a limit refused the request. "failed": the database failed, so it was refused too. */
export type CodeRequestOutcome = "allowed" | "limited" | "failed";

/**
 * Records a code request (sign-in, or a new address from /account) in code_requests, then
 * counts the requests including this one. The row is written before the decision and whether or
 * not a code goes out, so the answer never depends on whether the address has an account, and
 * parallel requests count each other. A refused request's row is deleted again, so refusals
 * don't extend a lockout; allowed rows stay. `account` (a user id) adds the per-account daily
 * limit. Fails closed: any database error refuses with "failed".
 */
export async function recordCodeRequest(
  email: string,
  ip: string | null,
  account?: string,
): Promise<CodeRequestOutcome> {
  let outcome: CodeRequestOutcome = "failed";
  let id: unknown = null;
  try {
    const db = sql();
    const inserted = await db`
      insert into code_requests (email, ip, account_id) values (${email}, ${ip}, ${account ?? null})
      returning id
    `;
    id = (inserted[0] as { id: unknown }).id;
    const rows = await db`
      select
        count(*) filter (where email = ${email} and at > now() - interval '15 minutes')::int as email15m,
        count(*) filter (where ip = ${ip} and at > now() - interval '1 hour')::int as ip_hour,
        count(*) filter (where account_id = ${account ?? null})::int as account_day
      from code_requests
      where at > now() - interval '24 hours'
    `;
    const r = rows[0] as { email15m: number; ip_hour: number; account_day: number };
    const within = codeRequestWithinLimits({ email15m: r.email15m, ipHour: r.ip_hour, accountDay: r.account_day });
    if (within) return "allowed";
    outcome = "limited";
  } catch (err) {
    console.error("recordCodeRequest failed", err);
  }
  if (id != null) {
    try {
      await sql()`delete from code_requests where id = ${id}`;
    } catch (err) {
      console.error("recordCodeRequest: deleting a refused request failed", err);
      outcome = "failed";
    }
  }
  return outcome;
}

export async function codeCheckAllowed(ip: string | null): Promise<boolean> {
  if (!ip) return true;
  return (await count("code_failed", { ip }, 60)) < 30;
}

export async function recordCodeFailed(email: string, ip: string | null) {
  await sql()`insert into auth_events (kind, email, ip) values ('code_failed', ${email}, ${ip})`;
}

export async function inviteRequestAllowed(ip: string | null): Promise<boolean> {
  if (ip && (await count("invite_requested", { ip }, 60)) >= 3) return false;
  return (await count("invite_requested", {}, 24 * 60)) < 50;
}

export function clientIp(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim() || null;
  return headers.get("x-real-ip");
}
