-- Append-only lead quality assessments. Existing leads remain unrated.
create table public.lead_quality_assessments (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  quality text not null check (quality in ('excellent','very_good','average','poor','irrelevant')),
  reason text not null default '' check (char_length(reason) <= 1000),
  rated_by uuid not null default auth.uid(),
  rated_at timestamptz not null default clock_timestamp(),
  constraint lead_quality_reason_required check (quality not in ('poor','irrelevant') or length(btrim(reason)) > 0)
);
create index lead_quality_assessments_latest_idx on public.lead_quality_assessments(lead_id,rated_at desc,id desc);
alter table public.lead_quality_assessments enable row level security;
revoke all on public.lead_quality_assessments from public, anon, authenticated;
grant select on public.lead_quality_assessments to authenticated;
grant insert (lead_id,quality,reason) on public.lead_quality_assessments to authenticated;
create policy lead_quality_read on public.lead_quality_assessments for select to authenticated
using (public.is_admin((select auth.uid())) or exists (
  select 1 from public.leads l where l.id=lead_quality_assessments.lead_id
  and (l.assigned_to=(select auth.uid()) or (l.assigned_to is null and l.created_by=(select auth.uid())))
));
create policy lead_quality_rate on public.lead_quality_assessments for insert to authenticated
with check (rated_by=(select auth.uid()) and (
  public.is_admin((select auth.uid())) or (
    public.has_role((select auth.uid()),'sales'::public.app_role) and exists (
      select 1 from public.leads l where l.id=lead_quality_assessments.lead_id
      and (l.assigned_to=(select auth.uid()) or (l.assigned_to is null and l.created_by=(select auth.uid())))
    )
  )
));
-- Admin-only report, using the existing leads RLS and the latest assessment.
-- Cohort is CRM creation date in India, not assessment date.
create function public.lead_quality_report(p_from date,p_to date)
returns table(source text,assigned_to uuid,quality text,total bigint)
language sql stable security invoker set search_path = ''
as $$
  select l.source::text,l.assigned_to,coalesce(a.quality,'unrated'),count(*)
  from public.leads l
  left join lateral (
    select q.quality from public.lead_quality_assessments q
    where q.lead_id=l.id order by q.rated_at desc,q.id desc limit 1
  ) a on true
  where public.is_admin((select auth.uid()))
    and (p_from is null or l.created_at >= (p_from::timestamp at time zone 'Asia/Kolkata'))
    and (p_to is null or l.created_at < ((p_to+1)::timestamp at time zone 'Asia/Kolkata'))
  group by l.source,l.assigned_to,coalesce(a.quality,'unrated');
$$;
revoke all on function public.lead_quality_report(date,date) from public,anon;
grant execute on function public.lead_quality_report(date,date) to authenticated;
