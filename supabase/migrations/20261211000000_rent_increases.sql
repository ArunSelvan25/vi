-- Yearly rent increases wait for the owner's approval.
--
-- A lease's escalation % used to raise the rent by itself on every anniversary
-- of the lease start. Now each anniversary is decided on its own:
--
--   Approved  the rent becomes new_rent from the anniversary — prefilled from
--             the lease's %, but whatever the owner typed. Rent periods
--             already billed keep the rent they were billed at.
--   Skipped   the rent stays as it is; next year's increase is suggested on
--             the unraised rent.
--
-- Until an anniversary is decided, rent is billed at the rent before it.
-- Anniversaries are decided in order, one row each.
--
-- Leases already running: every anniversary up to today (India time) is
-- recorded as Approved at the rent the old rule gave it, so the rent in force
-- today does not change. Nothing else is changed.

create table rent_increases (
  seq bigint generated always as identity,  -- insertion order
  id           text primary key,
  -- the decision belongs to the lease: deleting a lease takes it with it
  lease_id     text not null references leases (id) on delete cascade,
  anniversary  date not null,
  decision     text not null check (decision in ('Approved', 'Skipped')),
  new_rent     numeric(14,2),
  note         text,
  created_by   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  row_version  integer not null default 1,

  constraint rent_increases_once unique (lease_id, anniversary),
  constraint rent_increases_rent check (
    (decision = 'Approved' and new_rent > 0) or (decision = 'Skipped' and new_rent is null))
);
create index rent_increases_lease on rent_increases (lease_id);

create trigger rent_increases_touch before update on rent_increases
  for each row execute function touch_row();
create trigger rent_increases_version after insert or update or delete or truncate on rent_increases
  for each statement execute function bump_table_version();
insert into table_versions (table_name, version) values ('rent_increases', 0) on conflict do nothing;

-- Same as every other table: nothing through Supabase's public REST API.
alter table rent_increases enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table rent_increases from anon, authenticated;
  end if;
end;
$$;

-- The increases the old rule had already applied, recorded as approved.
-- Anniversary k is the start date k years on; a 29 February start falls on
-- 1 March in other years, as the app's dates do. The rent is the lease rent
-- compounded k times, worked out exactly as the app did it — in floating
-- point, rounded half up to the paisa — so it matches what was billed even
-- where exact arithmetic would round the other way (₹33,333 at 2.5% is
-- ₹34,166.32 in the app, not .33).
with today as (
  select (now() at time zone 'Asia/Kolkata')::date as d
), steps as (
  select l.id as lease_id, k,
         l.rent_amount, l.escalation_pct, l.end_date,
         (l.start_date + make_interval(years => k))::date as plain,
         l.start_date
  from leases l, generate_series(1, 100) as k
  where l.escalation_pct > 0
), anniversaries as (
  select lease_id, k, rent_amount, escalation_pct, end_date,
         case when extract(day from plain) <> extract(day from start_date) then plain + 1 else plain end as anniversary
  from steps
)
insert into rent_increases (id, lease_id, anniversary, decision, new_rent, note, created_by)
select 'RIN-' || lpad((row_number() over (order by a.lease_id, a.k))::text, 5, '0'),
       a.lease_id, a.anniversary, 'Approved',
       floor(a.rent_amount::float8 * power(1 + a.escalation_pct::float8 / 100, a.k::float8) * 100 + 0.5)::numeric / 100,
       'Applied automatically before increases needed approval', 'system'
from anniversaries a, today
where a.anniversary <= today.d
  and (a.end_date is null or a.anniversary <= a.end_date)
  and a.rent_amount > 0;
