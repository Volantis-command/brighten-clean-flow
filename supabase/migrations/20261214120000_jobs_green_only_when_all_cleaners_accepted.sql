-- APPLIED TO PROD 14 Dec 2026 via MCP (not db push).
-- A job is green (confirmed) only when EVERY assigned cleaner has accepted.
-- Recurring top-up and "book the next clean" wrote 'confirmed' straight onto
-- new jobs with no acceptance at all (277 future jobs on 14 Dec 2026). This
-- guard sits in the database so no code path can do that again.
-- Data fix (separate, run once): 273 jobs listed in
-- public.backup_unaccepted_green_jobs_20261214 moved confirmed -> awaiting.

create or replace function public.jobs_require_acceptance()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  team uuid[];
  all_accepted boolean;
begin
  team := array_remove(array[NEW.cleaner_1_id, NEW.cleaner_2_id, NEW.cleaner_3_id, NEW.cleaner_4_id], null);

  if NEW.status not in ('confirmed', 'awaiting_cleaner_acceptance') then
    return NEW;
  end if;

  if cardinality(team) = 0 then
    NEW.status := 'pending_cleaner';
    return NEW;
  end if;

  select not exists (
    select 1 from unnest(team) t(cid)
    where not exists (
      select 1 from job_acceptances a
      where a.job_id = NEW.id and a.cleaner_id = t.cid and a.acceptance_status = 'accepted'))
  into all_accepted;

  if NEW.status = 'confirmed' and not all_accepted then
    NEW.status := 'awaiting_cleaner_acceptance';
  elsif NEW.status = 'awaiting_cleaner_acceptance' and all_accepted then
    NEW.status := 'confirmed';
  end if;
  return NEW;
end $$;

drop trigger if exists trg_jobs_require_acceptance on public.jobs;
create trigger trg_jobs_require_acceptance
  before insert or update of status, cleaner_1_id, cleaner_2_id, cleaner_3_id, cleaner_4_id on public.jobs
  for each row execute function public.jobs_require_acceptance();

-- Roster link and My Jobs only show an offer when a 'pending' row exists.
-- sms_sent_at stays null: this never texts anyone.
create or replace function public.jobs_create_pending_offers()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if NEW.status <> 'awaiting_cleaner_acceptance' then return NEW; end if;
  insert into job_acceptances (job_id, cleaner_id, acceptance_status, sms_sent_at)
  select NEW.id, t.cid, 'pending', null
  from unnest(array_remove(array[NEW.cleaner_1_id, NEW.cleaner_2_id, NEW.cleaner_3_id, NEW.cleaner_4_id], null)) t(cid)
  where not exists (select 1 from job_acceptances a where a.job_id = NEW.id and a.cleaner_id = t.cid);
  return NEW;
end $$;

drop trigger if exists trg_jobs_create_pending_offers on public.jobs;
create trigger trg_jobs_create_pending_offers
  after insert or update of status, cleaner_1_id, cleaner_2_id, cleaner_3_id, cleaner_4_id on public.jobs
  for each row execute function public.jobs_create_pending_offers();
