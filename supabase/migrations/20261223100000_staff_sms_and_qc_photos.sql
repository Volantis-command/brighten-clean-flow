-- Applied to prod via MCP on 23 Dec 2026.
-- 1. Staff texts back on: the SMS guard (_shared/smsGate.ts) asks this.
create or replace function public.is_staff_phone(p_phone text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.profiles p
    join public.user_roles r on r.user_id = p.id and r.role::text in ('admin','head_cleaner','cleaner')
    left join auth.users u on u.id = p.id
    where length(regexp_replace(coalesce(p_phone,''), '\D', '', 'g')) >= 9
      and right(regexp_replace(coalesce(p.phone,''), '\D', '', 'g'), 9) = right(regexp_replace(p_phone, '\D', '', 'g'), 9)
      and (u.banned_until is null or u.banned_until < now())
  );
$$;
revoke all on function public.is_staff_phone(text) from public, anon, authenticated;
grant execute on function public.is_staff_phone(text) to service_role;

-- 2. QC photos per room.
alter table public.qc_audit_rooms add column if not exists photo_urls text[] not null default '{}';
