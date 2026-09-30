-- Split bills between the tenants on a lease.
--
-- 1. leases.split_bills — the lease's switch. Off (the default) bills the
--    primary tenant for everything, exactly as before.
--
-- 2. lease_splits — who pays what share, and from when. One row per person;
--    the rows of a lease with the same effective_from are one split. A rent
--    period is billed with the split in force on its first day: one invoice
--    per person, each for their share. A change of shares is a new split with
--    a later date, so the months already billed keep the shares they were
--    billed with. Nothing re-spreads a share on its own: when a payer moves
--    out, rent after the move-out waits until someone sets the new shares.
--
-- 3. invoices.split_share — the payer's % on an invoice raised from a split.
--    Blank means the invoice was not split. A late fee on the invoice is that
--    share of the lease's late fee.
--
-- Nothing existing is changed or back-filled.

alter table leases add column split_bills boolean not null default false;

create table lease_splits (
  seq bigint generated always as identity,  -- insertion order
  id              text primary key,
  -- the split belongs to the lease: deleting a lease takes it with it
  lease_id        text not null references leases (id) on delete cascade,
  effective_from  date not null,
  tenant_id       text not null references tenants (id) on delete restrict,
  share           numeric(5,2) not null check (share > 0 and share <= 100),
  reason          text,
  created_by      text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  row_version     integer not null default 1,

  constraint lease_splits_once unique (lease_id, effective_from, tenant_id)
);
create index lease_splits_lease on lease_splits (lease_id);
create index lease_splits_tenant on lease_splits (tenant_id);

create trigger lease_splits_touch before update on lease_splits
  for each row execute function touch_row();
create trigger lease_splits_version after insert or update or delete or truncate on lease_splits
  for each statement execute function bump_table_version();
insert into table_versions (table_name, version) values ('lease_splits', 0) on conflict do nothing;

alter table invoices add column split_share numeric(5,2)
  check (split_share is null or (split_share > 0 and split_share <= 100));

-- Same as every other table: nothing through Supabase's public REST API.
alter table lease_splits enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table lease_splits from anon, authenticated;
  end if;
end;
$$;
