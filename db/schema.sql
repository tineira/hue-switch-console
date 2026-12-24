-- Neon Postgres. Users live here; sign-in is Better Auth on the same tables.
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists device_api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  key_prefix text not null,
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_used_at timestamptz
);

create index if not exists device_api_keys_user_id_idx
  on device_api_keys (user_id)
  where revoked_at is null;

create table if not exists bridges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  bridgeid text not null,
  bridge_ip text,
  snapshot jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  unique (user_id, bridgeid)
);

create table if not exists switches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  mac text not null check (mac ~ '^[0-9a-f]{12}$'),
  label text,
  firmware text,
  bridgeid text not null,
  bridge_ip text,
  channels jsonb not null default '[]'::jsonb,
  api_key_id uuid references device_api_keys (id) on delete set null,
  rev integer not null default 0,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  product text not null default 'simple' check (product in ('simple', 'round')),
  page_swipe_axis text not null default 'horizontal' check (page_swipe_axis in ('horizontal', 'vertical')),
  page_seq integer not null default 1,
  screen_timeout_sec integer not null default 30
    check (screen_timeout_sec = 0 or (screen_timeout_sec >= 10 and screen_timeout_sec <= 600)),
  unique (user_id, mac)
);

create index if not exists switches_user_bridge_idx
  on switches (user_id, bridgeid);

-- Forward-compatible ALTERs for databases created before pages.
alter table switches add column if not exists product text not null default 'simple';
alter table switches add column if not exists page_swipe_axis text not null default 'horizontal';
alter table switches add column if not exists page_seq integer not null default 1;
-- A Bridge's display name, set in the console only (TIN-1581). Null shows the Bridge ID.
alter table bridges add column if not exists label text;
alter table switches add column if not exists screen_timeout_sec integer not null default 30;
alter table switches add column if not exists applied_rev integer;
alter table switches add column if not exists served_rev integer;
alter table switches add column if not exists apply_failed boolean not null default false;
alter table switches add column if not exists rev_changed_at timestamptz;
alter table switches add column if not exists editing_until timestamptz;
alter table switches add column if not exists next_poll_at timestamptz;
-- OTA (docs/archive/specs/ota.md §2.5): when the poll last reported a version, and the pending offer.
alter table switches add column if not exists firmware_seen_at timestamptz;
alter table switches add column if not exists ota_offered_at timestamptz;
alter table switches add column if not exists ota_error text;
alter table switches add column if not exists ota_error_at timestamptz;
-- The release the last ota_error was for (TIN-1791): an offer of that release again keeps the failure.
alter table switches add column if not exists ota_error_version text;
-- Restart from the console (contract #125): the start the last poll was on, the open request with
-- the start it is for, and when the last request was done.
alter table switches add column if not exists boot text;
alter table switches add column if not exists restart_requested_at timestamptz;
alter table switches add column if not exists restart_boot text;
alter table switches add column if not exists restarted_at timestamptz;
-- Round: the shape of two-light pages the current rev stands for (docs/device-api.md, "Two lights
-- on one page"): 'new' = left and right (Round 0.17.0 or later), else 'old'. Only the poll changes it.
alter table switches add column if not exists recipe_shape text not null default 'old' check (recipe_shape in ('old', 'new'));
alter table switches drop constraint if exists switches_product_check;
alter table switches add constraint switches_product_check check (product in ('simple', 'round'));
alter table switches drop constraint if exists switches_page_swipe_axis_check;
alter table switches add constraint switches_page_swipe_axis_check check (page_swipe_axis in ('horizontal', 'vertical'));
alter table switches drop constraint if exists switches_screen_timeout_sec_check;
alter table switches add constraint switches_screen_timeout_sec_check check (screen_timeout_sec = 0 or (screen_timeout_sec >= 10 and screen_timeout_sec <= 600));

create table if not exists pages (
  switch_id uuid not null references switches (id) on delete cascade,
  id text not null,
  name text not null check (char_length(name) between 1 and 12),
  sort_order integer not null,
  theme text not null default 'ember',
  face text not null default 'classic' check (face in ('classic', 'fill')),
  group_rtype text,
  group_rid text,
  grouped_light_rid text,
  dim jsonb,
  primary key (switch_id, id)
);

alter table pages add column if not exists group_rtype text;
alter table pages add column if not exists group_rid text;
alter table pages add column if not exists grouped_light_rid text;
alter table pages add column if not exists dim jsonb;
-- Page face (docs/round-pages.md, Page face): classic or fill.
-- The check is created once, with the column (no drop and re-add on each start).
alter table pages add column if not exists face text not null default 'classic' check (face in ('classic', 'fill'));
-- Leftover from the old dimTarget (the ring target lives in dim); never read.
alter table pages drop column if exists dim_target_rtype;
alter table pages drop column if exists dim_target_rid;

create index if not exists pages_switch_sort_idx
  on pages (switch_id, sort_order);

create table if not exists recipes (
  id uuid primary key default gen_random_uuid(),
  switch_id uuid not null references switches (id) on delete cascade,
  channel_id text,
  page_id text,
  event text not null check (event in ('on', 'off', 'double_click', 'short', 'left', 'right')),
  action text not null check (action in ('on', 'off', 'recall_scene', 'toggle')),
  target_rtype text not null check (target_rtype in ('light', 'grouped_light', 'scene')),
  target_rid text not null,
  targets jsonb not null default '[]'::jsonb
);

alter table recipes add column if not exists page_id text;
alter table recipes add column if not exists targets jsonb not null default '[]'::jsonb;
alter table recipes alter column channel_id drop not null;
alter table recipes drop constraint if exists recipes_switch_id_channel_id_event_key;
-- left and right: the two lights of a Round page (docs/round-pages.md §8). One statement, so two
-- instances applying at once can't collide, and the table is never without the check.
alter table recipes drop constraint if exists recipes_event_check,
  add constraint recipes_event_check check (event in ('on', 'off', 'double_click', 'short', 'left', 'right'));

create unique index if not exists recipes_simple_uniq
  on recipes (switch_id, channel_id, event)
  where page_id is null and channel_id is not null;

create unique index if not exists recipes_round_uniq
  on recipes (switch_id, page_id, event)
  where page_id is not null;

create index if not exists recipes_switch_id_idx on recipes (switch_id);

-- Simple channel settings (docs/archive/specs/simple-channel-types.md). The config
-- poll derives the Simple recipes from these rows; `recipes` holds Round only.
create table if not exists simple_channels (
  switch_id uuid not null references switches (id) on delete cascade,
  channel_id text not null,
  kind text not null check (kind in ('maintained', 'momentary')),
  group_rtype text not null check (group_rtype in ('room', 'zone')),
  group_rid text not null,
  grouped_light_rid text not null,
  target_rtype text not null check (target_rtype in ('light', 'grouped_light')),
  target_rid text not null,
  scenes jsonb not null default '[]'::jsonb,
  double_click jsonb,
  hold jsonb,
  primary key (switch_id, channel_id)
);

alter table simple_channels add column if not exists double_click jsonb;

-- Console-only switch name (docs/archive/specs/simple-editor-v2.md §2). Never sent to the board.
alter table simple_channels add column if not exists label text;

-- What a wall switch's lever does (docs/archive/specs/toggle-on-flip.md): 'set' = closed on, open off;
-- 'toggle' = each flip toggles the target. Always 'set' on a push button.
alter table simple_channels add column if not exists flip text not null default 'set' check (flip in ('set', 'toggle'));

-- Firmware releases uploaded by firmware CI (docs/archive/specs/firmware-uploads.md).
create table if not exists firmware_releases (
  id uuid primary key default gen_random_uuid(),
  product text not null check (product in ('round', 'simple')),
  version text not null check (version ~ '^\d+\.\d+\.\d+$'),
  commit_sha text,
  notes text not null default '',
  created_at timestamptz not null default now(),
  unique (product, version)
);

create table if not exists firmware_parts (
  release_id uuid not null references firmware_releases (id) on delete cascade,
  name text not null check (name in ('bootloader.bin', 'partitions.bin', 'boot_app0.bin', 'firmware.bin')),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size integer not null check (size > 0),
  data bytea not null,
  primary key (release_id, name)
);

create table if not exists firmware_current (
  product text primary key check (product in ('round', 'simple')),
  release_id uuid not null references firmware_releases (id)
);

-- Config sync (docs/archive/specs/config-sync.md).
-- Firmware credits (docs/archive/specs/credits.md).
alter table firmware_releases add column if not exists credits jsonb;
-- Set when an admin makes the release current (or it was current before uploads needed
-- approval). Null: uploaded by CI, waiting in /admin, not on /changelog or the manifest.
-- The default fills rows that exist when the column is added; new uploads start null.
alter table firmware_releases add column if not exists approved_at timestamptz default now();
alter table firmware_releases alter column approved_at drop default;

-- Multi-user accounts (docs/archive/specs/multi-user-accounts.md §2.9).
-- users doubles as Better Auth's user table; the rest are its tables.
alter table users add column if not exists name text not null default '';
alter table users add column if not exists email_verified boolean not null default false;
alter table users add column if not exists image text;
alter table users add column if not exists updated_at timestamptz not null default now();

-- ADMIN_EMAILS is the only admin source; the old role copy goes (admin-tools §2.2).
alter table users drop column if exists role;
alter table users add column if not exists banned boolean not null default false;
alter table users add column if not exists ban_reason text;
alter table users add column if not exists ban_expires timestamptz;
alter table users add column if not exists last_login_at timestamptz;
alter table users add column if not exists limits jsonb not null default '{}'::jsonb;
alter table users add column if not exists register_refused_at timestamptz;
alter table users add column if not exists register_refused_reason text;

create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  token text not null unique,
  expires_at timestamptz not null,
  ip_address text,
  user_agent text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists sessions_user_id_idx on sessions (user_id);

-- one row per sign-in method: 'google', 'github', or 'credential' (self-hosted password)
create table if not exists accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id) on delete cascade,
  account_id text not null,
  provider_id text not null,
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  password text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider_id, account_id)
);

create index if not exists accounts_user_id_idx on accounts (user_id);

-- emailed codes (hashed by Better Auth), OAuth state
create table if not exists verifications (
  id uuid primary key default gen_random_uuid(),
  identifier text not null,
  value text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists verifications_identifier_idx on verifications (identifier);

create table if not exists rate_limits (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  count integer not null,
  last_request bigint not null
);

create table if not exists invites (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique,
  code_prefix text not null,
  email text,
  created_by uuid references users (id) on delete set null,
  expires_at timestamptz not null,
  used_by uuid references users (id) on delete set null,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists invite_requests (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  status text not null default 'pending',
  invite_id uuid references invites (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index if not exists invite_requests_pending_email_idx
  on invite_requests (lower(email)) where status = 'pending';

create table if not exists auth_events (
  id bigserial primary key,
  kind text not null check (kind in ('email_sent', 'code_sent', 'code_failed', 'invite_requested')),
  email text,
  ip text,
  created_at timestamptz not null default now()
);

alter table auth_events drop constraint if exists auth_events_kind_check;
alter table auth_events add constraint auth_events_kind_check check (kind in ('email_sent', 'code_sent', 'code_failed', 'invite_requested', 'waitlist_email_sent', 'email_bounced', 'email_complained'));
alter table auth_events add column if not exists detail text;  -- email kind for bounces and complaints

create index if not exists auth_events_email_idx on auth_events (kind, email, created_at);

create index if not exists auth_events_time_idx on auth_events (kind, created_at);

-- Emailed-code requests the limits allowed (sign-in, and a new address from /account), counted
-- by lib/auth-limits.ts. A table of its own, without foreign keys, so an older deployment that
-- re-applies its schema ignores it. account_id: the user changing their email, else null.
create table if not exists code_requests (
  id bigserial primary key,
  email text not null,
  ip text,
  account_id text,
  at timestamptz not null default now()
);

create index if not exists code_requests_email_idx on code_requests (email, at);

-- Waitlist with a user cap (docs/archive/specs/waitlist.md §2.8). invite_requests is the waitlist.
create table if not exists console_settings (
  id boolean primary key default true check (id),                   -- one row
  signup_mode text,                                                 -- null: use SIGNUP_MODE
  user_cap integer check (user_cap >= 0),                           -- null: use USER_CAP
  cap_alert_sent integer,                                           -- last alert sent (80 or 100); reset when the cap changes
  joins_total bigint not null default 0,
  updated_at timestamptz not null default now()
);

-- Every sign-up mode can be saved in /admin (2026-10-01); it used to allow only invite and waitlist.
alter table console_settings drop constraint if exists console_settings_signup_mode_check;
alter table console_settings add constraint console_settings_signup_mode_check
  check (signup_mode in ('closed', 'invite', 'waitlist', 'open'));

-- When the admin last dismissed each kind of Overview notice ("bounces", "refused"): ISO times.
alter table console_settings add column if not exists notices_seen jsonb not null default '{}'::jsonb;

-- joins_total started after the first waitlist entries: never below the entries still stored.
insert into console_settings (id, joins_total)
select true, count(*) from invite_requests
on conflict (id) do update set joins_total = greatest(console_settings.joins_total, excluded.joins_total);

alter table invite_requests drop constraint if exists invite_requests_status_check;

alter table invite_requests add constraint invite_requests_status_check
  check (status in ('pending', 'approved', 'dismissed', 'expired', 'left', 'bounced', 'complained'));

alter table invite_requests add column if not exists confirmation_sent_at timestamptz;
alter table invite_requests add column if not exists leave_token_hash text;
alter table invite_requests drop column if exists note;

create index if not exists invite_requests_email_idx on invite_requests (lower(email), status);

-- Admin tools (docs/archive/specs/admin-tools.md §2.9). target keeps the email or version as text, so an
-- event still reads well after the account is deleted.
create table if not exists admin_events (
  id bigserial primary key,
  admin_email text not null,
  action text not null,
  target_user_id uuid references users(id) on delete set null,
  target text,
  details jsonb,
  created_at timestamptz not null default now()
);

create index if not exists admin_events_created on admin_events (created_at desc);

create index if not exists switches_user_seen_idx on switches (user_id, last_seen_at);

-- Which version of the Safety notice and Terms each account accepted (docs/archive/specs/terms-and-safety.md
-- §2.3). Append-only, so a re-acceptance keeps the history.
create table if not exists terms_acceptances (
  user_id uuid not null references users (id) on delete cascade,
  document text not null check (document in ('safety', 'terms')),
  version text not null,
  accepted_at timestamptz not null default now(),
  primary key (user_id, document, version)
);

-- Pre-Better Auth consoles kept the password on users.password_hash: move it to a credential
-- row if needed, then drop the column.
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = current_schema() and table_name = 'users' and column_name = 'password_hash') then
    insert into accounts (user_id, account_id, provider_id, password)
    select u.id, u.id::text, 'credential', u.password_hash
    from users u
    where u.password_hash is not null
      and not exists (select 1 from accounts a where a.user_id = u.id and a.provider_id = 'credential');

    alter table users drop column password_hash;

  end if;

end $$;

-- Home Wi-Fi networks (docs/device-api.md, § Home Wi-Fi networks). Additive only.
-- The switch's Wi-Fi key: the one key the console holds, its status, the device key it was
-- accepted from, a different key held aside (with the device key that sent it), a conflict
-- (every device key that raised it), Blocked. wifi_state_version guards every read-modify-write.
alter table switches add column if not exists wifi_pk text;
alter table switches add column if not exists wifi_pk_status text not null default 'none'
  check (wifi_pk_status in ('none', 'pending', 'trusted', 'confirmed'));
alter table switches add column if not exists wifi_pk_key_id uuid;
alter table switches add column if not exists wifi_pk_pending text;
alter table switches add column if not exists wifi_pk_pending_key_id uuid;
alter table switches add column if not exists wifi_conflict text check (wifi_conflict in ('key', 'firmware'));
alter table switches add column if not exists wifi_conflict_key_ids uuid[] not null default '{}';
alter table switches add column if not exists wifi_conflict_at timestamptz;
alter table switches add column if not exists wifi_conflict_clean_at timestamptz;
alter table switches add column if not exists wifi_blocked_at timestamptz;
alter table switches add column if not exists wifi_state_version integer not null default 0;
-- The switch's network list: the console's revision, what the switch reported, the network in
-- use, the last wifi_list, the last net_error. net_version guards every read-modify-write.
alter table switches add column if not exists net_rev integer not null default 0;
alter table switches add column if not exists net_applied_rev integer;
alter table switches add column if not exists net_in_use text;
alter table switches add column if not exists net_in_use_since timestamptz;
alter table switches add column if not exists net_wifi_list jsonb;
alter table switches add column if not exists net_error text;
alter table switches add column if not exists net_error_at timestamptz;
alter table switches add column if not exists net_version integer not null default 0;
-- The highest u counter recorded from wifi_list (dropped rows included); a Setup pin of a new key resets it.
alter table switches add column if not exists net_u_high integer not null default 0;

-- The Wi-Fi report of the switch's last poll that carried one (docs/device-api.md, "Wi-Fi report").
alter table switches add column if not exists wifi_rssi integer;
alter table switches add column if not exists wifi_drops integer;
alter table switches add column if not exists wifi_reason integer;
alter table switches add column if not exists uptime_min integer;
-- Transmit power in use and the battery's limit, dBm (contract #123; Round 0.18.0).
alter table switches add column if not exists wifi_tx_power numeric(4, 2);
alter table switches add column if not exists wifi_tx_limit numeric(4, 2);
alter table switches add column if not exists wifi_seen_at timestamptz;
-- Battery level, percent, of the last poll (contract #126; Round 0.21.0). Null when it sent none.
alter table switches add column if not exists battery_pct integer;

-- Time on each Wi-Fi access point (docs/device-api.md, "Access points"; contract #124). The access
-- point the switch was on at its last such report, the running totals it sent ({ aps, other,
-- noWifi }) with the start they count from, and up to when its time has been counted.
-- wifi_ap_version guards every read-modify-write.
alter table switches add column if not exists wifi_ap text;
alter table switches add column if not exists wifi_ap_seen_at timestamptz;
alter table switches add column if not exists wifi_ap_boot text;
alter table switches add column if not exists wifi_ap_totals jsonb;
alter table switches add column if not exists wifi_ap_counted_at timestamptz;
alter table switches add column if not exists wifi_ap_version integer not null default 0;

-- Hourly history, kept 30 days (lib/wifi-ap-db.ts deletes older hours as switches report). `ap` is
-- the end of the access point's BSSID, 'other' (ones the switch no longer keeps apart) or 'none'
-- (no Wi-Fi). signal_sum: the signal's absolute dBm added up over the seconds.
create table if not exists wifi_ap_hours (
  switch_id uuid not null references switches (id) on delete cascade,
  hour timestamptz not null,
  ap text not null check (ap ~ '^[0-9a-f]{6}$' or ap in ('other', 'none')),
  seconds integer not null check (seconds >= 0),
  signal_sum bigint not null check (signal_sum >= 0),
  primary key (switch_id, hour, ap)
);

create index if not exists wifi_ap_hours_hour_idx on wifi_ap_hours (hour);

-- Transmit power per hour, dBm, kept as long: the highest a switch reported in it, and the lowest
-- battery limit (null when it reported none).
create table if not exists wifi_tx_hours (
  switch_id uuid not null references switches (id) on delete cascade,
  hour timestamptz not null,
  tx_power numeric(4, 2) not null,
  tx_limit numeric(4, 2),
  primary key (switch_id, hour)
);

create index if not exists wifi_tx_hours_hour_idx on wifi_tx_hours (hour);

-- Every accepted config poll, with every reading it carried, kept in full for 30 days
-- (lib/switch-reports-db.ts deletes older ones as switches report). A reading the switch did not send
-- is null. poll_sec: when the next poll was due, so a gap can be told from a slow pace. ap_totals: the
-- running totals sent ({ aps, other, noWifi }). A reading added to the poll gets a column here too.
create table if not exists switch_reports (
  switch_id uuid not null references switches (id) on delete cascade,
  at timestamptz not null default now(),
  poll_sec integer not null,
  firmware text,
  boot text,
  uptime_min integer,
  rssi smallint,
  drops integer,
  reason smallint,
  tx_power numeric(4, 2),
  tx_limit numeric(4, 2),
  ap text,
  ap_totals jsonb,
  battery_pct smallint,
  primary key (switch_id, at)
);

create index if not exists switch_reports_at_idx on switch_reports (at);
create index if not exists switch_reports_battery_idx on switch_reports (switch_id, at) where battery_pct is not null;

-- What the owner calls each access point of a home (a Bridge). Console only, never sent to a switch.
create table if not exists wifi_ap_names (
  user_id uuid not null,
  bridgeid text not null,
  ap text not null check (ap ~ '^[0-9a-f]{6}$'),
  name text not null check (char_length(name) between 1 and 40),
  named_at timestamptz not null default now(),
  primary key (user_id, bridgeid, ap),
  foreign key (user_id, bridgeid) references bridges (user_id, bridgeid) on delete cascade
);

-- Trust on first use, only for switches registered before this feature: set once, on the rows
-- that exist when the column is first added, with the device key each row had then. The block
-- runs on every schema apply but changes nothing once the column exists; the lock serialises
-- two instances applying at once. New rows get false.
do $$
begin
  lock table switches in share row exclusive mode;
  if not exists (select 1 from information_schema.columns
                 where table_schema = current_schema() and table_name = 'switches'
                   and column_name = 'wifi_grandfathered') then
    alter table switches add column wifi_grandfathered boolean not null default false;
    alter table switches add column wifi_grandfather_key_id uuid;
    update switches set wifi_grandfathered = true, wifi_grandfather_key_id = api_key_id;
  end if;
end $$;

-- Keys Setup read over USB (HUEPUB), by account and MAC, whether or not the switch row exists.
create table if not exists wifi_key_pins (
  user_id uuid not null references users (id) on delete cascade,
  mac text not null check (mac ~ '^[0-9a-f]{12}$'),
  wifi_pk text not null check (wifi_pk ~ '^[A-Za-z0-9_-]{43}$'),
  pinned_at timestamptz not null default now(),
  primary key (user_id, mac)
);

-- Audit of what a signed-in session did to a switch's Wi-Fi key: pin, block, dismiss.
create table if not exists wifi_key_events (
  id bigserial primary key,
  user_id uuid not null references users (id) on delete cascade,
  mac text not null,
  action text not null check (action in ('pin', 'block', 'dismiss')),
  wifi_pk text,
  details jsonb,
  created_at timestamptz not null default now()
);

create index if not exists wifi_key_events_user_idx on wifi_key_events (user_id, mac, created_at);

-- One switch's credentials as the console knows them: ids starting with u come from the board
-- (register wifi_list), the console's never do. sealed is kept until promotion or cancel; no
-- readable password is ever stored.
create table if not exists switch_networks (
  user_id uuid not null references users (id) on delete cascade,
  switch_id uuid not null references switches (id) on delete cascade,
  id text not null check (id ~ '^[a-z0-9]{1,8}$'),
  role text not null check (role in ('primary', 'secondary', 'backup')),
  next boolean not null default false,
  ssid text not null check (octet_length(ssid) between 1 and 32),
  sealed text check (sealed is null or sealed ~ '^[A-Za-z0-9_-]{168}$'),
  sent_rev integer,
  delivered_at timestamptz,
  moved_at timestamptz,
  reenter boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (switch_id, id)
);

create index if not exists switch_networks_user_idx on switch_networks (user_id, switch_id);

-- Console network ids: "c" + base 36 of this sequence, never reused.
create sequence if not exists wifi_network_seq;

-- The schema version this database last applied (docs/archive/specs/schema-version.md §2.3). ensureSchema()
-- reads it once per process and runs this file only when the code's version differs.
create table if not exists schema_meta (
  id boolean primary key default true check (id),
  version text not null,
  applied_at timestamptz not null default now()
);
