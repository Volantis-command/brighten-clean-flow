-- Lock out a staff member: the invite-staff edge function bans the auth user,
-- but a ban alone leaves their existing sessions alive until the refresh
-- token is next used. This signs them out everywhere, immediately.
-- Service role only. Nothing else can call it.
create or replace function public.admin_revoke_user_sessions(_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from auth.refresh_tokens where user_id = _user_id::text;
  delete from auth.sessions where user_id = _user_id;
end;
$$;

revoke all on function public.admin_revoke_user_sessions(uuid) from public, anon, authenticated;
grant execute on function public.admin_revoke_user_sessions(uuid) to service_role;
