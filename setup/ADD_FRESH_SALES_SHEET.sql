-- Read-only reporting snapshot of the fresh-sales sheet. No changes to bookings or leads.
create table public.fresh_sales_agent_aliases (
  alias text primary key check (alias = lower(btrim(alias)) and alias <> ''),
  sales_agent_id uuid not null references public.profiles(id) on delete cascade
);
create table public.fresh_sales_sheet_bookings (
  booking_id text primary key check (booking_id = upper(btrim(booking_id)) and booking_id ~ '^EMO[0-9]+[A-Z0-9]*$'),
  booking_date date,
  sheet_agent text not null default '',
  sales_agent_id uuid references public.profiles(id) on delete set null,
  sales_amount numeric,
  profit numeric,
  vo_status text not null default '',
  lead_id uuid references public.leads(id) on delete set null,
  match_method text check (match_method in ('booking_id','unique_contact')),
  synced_at timestamptz not null default now()
);
create index fresh_sales_sheet_agent_date_idx on public.fresh_sales_sheet_bookings(sales_agent_id,booking_date);
create table public.fresh_sales_sheet_sync_state (
  singleton boolean primary key default true check(singleton),
  last_synced_at timestamptz
);
insert into public.fresh_sales_sheet_sync_state(singleton) values(true);
alter table public.fresh_sales_agent_aliases enable row level security;
alter table public.fresh_sales_sheet_bookings enable row level security;
alter table public.fresh_sales_sheet_sync_state enable row level security;
revoke all on public.fresh_sales_agent_aliases,public.fresh_sales_sheet_bookings,public.fresh_sales_sheet_sync_state from anon,authenticated;
grant select on public.fresh_sales_sheet_bookings,public.fresh_sales_sheet_sync_state to authenticated;
grant select,insert,update,delete on public.fresh_sales_agent_aliases,public.fresh_sales_sheet_bookings,public.fresh_sales_sheet_sync_state to service_role;
create policy fresh_sales_sheet_own_or_admin on public.fresh_sales_sheet_bookings for select to authenticated
using (public.is_admin((select auth.uid())) or (sales_agent_id=(select auth.uid()) and public.has_role((select auth.uid()),'sales'::public.app_role)));
create policy fresh_sales_sync_state_read on public.fresh_sales_sheet_sync_state for select to authenticated
using (public.is_admin((select auth.uid())) or public.has_role((select auth.uid()),'sales'::public.app_role));

-- Used only by the service-side importer; never accepts a client-supplied agent UUID.
create function public.fresh_sales_normalize_phone(v text) returns text
language sql immutable security invoker set search_path='' as $$
  select case when d ~ '^[0-9]{10}$' then d
    when d ~ '^91[0-9]{10}$' or d ~ '^0[0-9]{10}$' then right(d,10)
    else null end
  from (select regexp_replace(coalesce(v,''),'[^0-9]','','g') d) s
$$;
revoke all on function public.fresh_sales_normalize_phone(text) from public,anon,authenticated;
grant execute on function public.fresh_sales_normalize_phone(text) to service_role;

create function public.sync_fresh_sales_sheet(p_rows jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  n integer;
  old_n integer;
  stamp timestamptz := clock_timestamp();
begin
  if jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'Expected array'; end if;
  n := jsonb_array_length(p_rows);
  if n < 1 or n > 10000 then raise exception 'Unexpected snapshot size'; end if;
  lock table public.fresh_sales_sheet_bookings in share row exclusive mode;
  select count(*) into old_n from public.fresh_sales_sheet_bookings;
  if old_n > 20 and n < old_n * 0.8 then raise exception 'Large snapshot shrink: review before importing'; end if;
  if exists(select 1 from jsonb_to_recordset(p_rows) as r(booking_id text) where r.booking_id is null or upper(btrim(r.booking_id)) !~ '^EMO[0-9]+[A-Z0-9]*$') then raise exception 'Invalid booking ID'; end if;
  if (select count(distinct upper(btrim(r.booking_id))) from jsonb_to_recordset(p_rows) as r(booking_id text)) <> n then raise exception 'Duplicate booking IDs in source'; end if;
  with incoming as (
    select upper(btrim(r.booking_id)) booking_id, r.booking_date, coalesce(btrim(r.sheet_agent),'') sheet_agent,
      r.sales_amount,r.profit,coalesce(btrim(r.vo_status),'') vo_status,
      a.sales_agent_id, public.fresh_sales_normalize_phone(r.phone) phone,
      nullif(lower(btrim(r.email)),'') email
    from jsonb_to_recordset(p_rows) as r(booking_id text,booking_date date,sheet_agent text,sales_amount numeric,profit numeric,vo_status text,phone text,email text)
    left join public.fresh_sales_agent_aliases a on a.alias=lower(btrim(r.sheet_agent))
  ), linked as (
    select i.*,
      case when direct.n=1 then direct.lead_id when direct.n=0 and contact.n=1 then contact.lead_id end lead_id,
      case when direct.n=1 then 'booking_id' when direct.n=0 and contact.n=1 then 'unique_contact' end match_method
    from incoming i
    left join lateral (
      select count(distinct b.lead_id) n, (array_agg(distinct b.lead_id) filter(where b.lead_id is not null))[1] lead_id
      from public.bookings b join public.leads l on l.id=b.lead_id
      where i.sales_agent_id is not null and upper(btrim(b.external_booking_id))=i.booking_id
        and b.sales_agent_id=i.sales_agent_id
        and (l.assigned_to=i.sales_agent_id or (l.assigned_to is null and l.created_by=i.sales_agent_id))
    ) direct on true
    left join lateral (
      select count(*) n, (array_agg(l.id))[1] lead_id from public.leads l
      where i.sales_agent_id is not null and i.booking_date is not null
        and (l.assigned_to=i.sales_agent_id or (l.assigned_to is null and l.created_by=i.sales_agent_id))
        and (l.created_at at time zone 'Asia/Kolkata')::date <= i.booking_date
        and ((i.phone is not null and (public.fresh_sales_normalize_phone(l.mobile)=i.phone or public.fresh_sales_normalize_phone(l.alt_mobile)=i.phone))
          or (i.email is not null and position('@' in i.email)>1 and lower(btrim(l.email))=i.email))
    ) contact on direct.n=0
  )
  insert into public.fresh_sales_sheet_bookings(booking_id,booking_date,sheet_agent,sales_agent_id,sales_amount,profit,vo_status,lead_id,match_method,synced_at)
  select booking_id,booking_date,sheet_agent,sales_agent_id,sales_amount,profit,vo_status,lead_id,match_method,stamp from linked
  on conflict(booking_id) do update set booking_date=excluded.booking_date,sheet_agent=excluded.sheet_agent,
    sales_agent_id=excluded.sales_agent_id,sales_amount=excluded.sales_amount,profit=excluded.profit,
    vo_status=excluded.vo_status,lead_id=excluded.lead_id,match_method=excluded.match_method,synced_at=excluded.synced_at;
  delete from public.fresh_sales_sheet_bookings where synced_at <> stamp;
  update public.fresh_sales_sheet_sync_state set last_synced_at=stamp where singleton;
  return jsonb_build_object('rows',n,'unmapped',(select count(*) from public.fresh_sales_sheet_bookings where sales_agent_id is null),
    'missing_date',(select count(*) from public.fresh_sales_sheet_bookings where booking_date is null),
    'missing_amounts',(select count(*) from public.fresh_sales_sheet_bookings where sales_amount is null or profit is null),
    'linked',(select count(*) from public.fresh_sales_sheet_bookings where lead_id is not null));
end
$$;
revoke all on function public.sync_fresh_sales_sheet(jsonb) from public,anon,authenticated;
grant execute on function public.sync_fresh_sales_sheet(jsonb) to service_role;
