-- Up to four cleaners on any job (BJ, 8 Dec 2026).
--
-- Adds cleaner_3_id and cleaner_4_id beside the existing two slots, plus a
-- generated cleaner_ids array (the non-empty slots, in order) so anything that
-- asks "is this person on the job?" can ask it once. Every database rule that
-- named cleaner_1_id / cleaner_2_id now covers all four slots.
--
-- Additive only: no column is dropped and no existing value changes.
-- BEFORE triggers name the four columns explicitly: a stored generated column
-- is not computed yet when a BEFORE trigger runs.

alter table public.jobs
  add column if not exists cleaner_3_id uuid references auth.users(id),
  add column if not exists cleaner_4_id uuid references auth.users(id);

alter table public.jobs
  add column if not exists cleaner_ids uuid[]
  generated always as (array_remove(array[cleaner_1_id, cleaner_2_id, cleaner_3_id, cleaner_4_id], null)) stored;

create index if not exists jobs_cleaner_ids_gin on public.jobs using gin (cleaner_ids);
create index if not exists jobs_cleaner_3_id_idx on public.jobs (cleaner_3_id) where cleaner_3_id is not null;
create index if not exists jobs_cleaner_4_id_idx on public.jobs (cleaner_4_id) where cleaner_4_id is not null;

-- ── Who can work a job (client feedback panel) ─────────────────────────────
create or replace function public.cff_can_work_job(p_job_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select auth.uid() is not null and (
       has_role(auth.uid(), 'admin'::app_role)
    or has_role(auth.uid(), 'head_cleaner'::app_role)
    or exists (select 1 from jobs j where j.id = p_job_id and auth.uid() = any(j.cleaner_ids))
    or exists (select 1 from job_acceptances a where a.job_id = p_job_id and a.cleaner_id = auth.uid())
  )
$$;

-- ── A job turns green once EVERY assigned cleaner has accepted ─────────────
create or replace function public.confirm_job_when_all_accepted()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  j record;
begin
  if NEW.acceptance_status is distinct from 'accepted' then
    return NEW;
  end if;

  select id, status, cleaner_ids into j from jobs where id = NEW.job_id;

  if not found
     or j.status <> 'awaiting_cleaner_acceptance'
     or coalesce(cardinality(j.cleaner_ids), 0) = 0 then
    return NEW;
  end if;

  if exists (
    select 1 from unnest(j.cleaner_ids) as team(cid)
    where not exists (
      select 1 from job_acceptances a
      where a.job_id = j.id and a.cleaner_id = team.cid and a.acceptance_status = 'accepted'
    )
  ) then
    return NEW;
  end if;

  update jobs set status = 'confirmed' where id = j.id and status = 'awaiting_cleaner_acceptance';
  return NEW;
end;
$$;

-- ── New jobs: assigned to anyone -> awaiting acceptance, else needs a cleaner
create or replace function public.enforce_initial_job_status()
returns trigger language plpgsql as $$
begin
  if NEW.status is null or NEW.status = 'scheduled' then
    if NEW.cleaner_1_id is not null or NEW.cleaner_2_id is not null
       or NEW.cleaner_3_id is not null or NEW.cleaner_4_id is not null then
      NEW.status := 'awaiting_cleaner_acceptance';
    else
      NEW.status := 'pending_cleaner';
    end if;
  end if;
  return NEW;
end;
$$;

-- ── Every assigned cleaner must be available that day (or admin override) ──
create or replace function public.enforce_job_cleaner_availability()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  anyone_unavailable boolean := false;
  cid uuid;
begin
  foreach cid in array array_remove(array[NEW.cleaner_1_id, NEW.cleaner_2_id, NEW.cleaner_3_id, NEW.cleaner_4_id], null) loop
    if not public.cleaner_is_available_on_date(cid, NEW.scheduled_date) then
      anyone_unavailable := true;
    end if;
  end loop;

  if anyone_unavailable then
    if not coalesce(NEW.availability_override, false) then
      raise exception 'Cleaner is unavailable on the scheduled date. An admin override is required.';
    end if;
    if not public.has_role(auth.uid(), 'admin'::public.app_role) then
      raise exception 'Only an admin can override cleaner availability.';
    end if;
    NEW.availability_override := true;
    NEW.availability_override_reason := coalesce(
      nullif(trim(NEW.availability_override_reason), ''),
      'Admin manually overrode cleaner availability during scheduling.'
    );
    NEW.availability_override_by := auth.uid();
    NEW.availability_override_at := now();
  else
    NEW.availability_override := false;
    NEW.availability_override_reason := null;
    NEW.availability_override_by := null;
    NEW.availability_override_at := null;
  end if;
  return NEW;
end;
$$;

-- ── Guest-ready state: "no cleaner" means none in any of the four slots ────
create or replace function public.refresh_guest_ready_state()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  if NEW.status = 'cancelled' then
    NEW.guest_ready_state := 'cancelled';
    NEW.guest_ready_confidence := 0;
    NEW.guest_ready_blocker := null;
  elsif NEW.status = 'completed' and lower(coalesce(NEW.audit_outcome, '')) in ('pass','passed','approved') then
    NEW.guest_ready_state := 'verified';
    NEW.guest_ready_confidence := 100;
    NEW.guest_ready_verified_at := coalesce(NEW.guest_ready_verified_at, now());
    NEW.guest_ready_blocker := null;
  elsif NEW.status = 'completed' then
    NEW.guest_ready_state := 'verification_pending';
    NEW.guest_ready_confidence := 85;
    NEW.guest_ready_blocker := 'Completion is waiting for QC verification.';
  elsif NEW.status = 'in_progress' then
    NEW.guest_ready_state := 'clean_underway';
    NEW.guest_ready_confidence := 65;
    NEW.guest_ready_blocker := null;
  elsif NEW.status in ('pending_cleaner','awaiting_cleaner','awaiting_cleaner_acceptance')
     or (NEW.cleaner_1_id is null and NEW.cleaner_2_id is null and NEW.cleaner_3_id is null and NEW.cleaner_4_id is null) then
    NEW.guest_ready_state := 'needs_action';
    NEW.guest_ready_confidence := 20;
    NEW.guest_ready_blocker := 'A cleaner must be assigned and confirmed.';
  else
    NEW.guest_ready_state := 'scheduled';
    NEW.guest_ready_confidence := 45;
    NEW.guest_ready_blocker := null;
  end if;
  return NEW;
end;
$$;

-- Triggers fire on the new slots too.
drop trigger if exists trg_enforce_job_cleaner_availability on public.jobs;
create trigger trg_enforce_job_cleaner_availability
  before insert or update of scheduled_date, cleaner_1_id, cleaner_2_id, cleaner_3_id, cleaner_4_id, availability_override
  on public.jobs for each row execute function public.enforce_job_cleaner_availability();

drop trigger if exists trg_refresh_guest_ready_state on public.jobs;
create trigger trg_refresh_guest_ready_state
  before insert or update of status, cleaner_1_id, cleaner_2_id, cleaner_3_id, cleaner_4_id, audit_outcome
  on public.jobs for each row execute function public.refresh_guest_ready_state();

-- ── Booking slots: a cleaner in ANY slot is busy ───────────────────────────
create or replace function public.get_available_slots(p_date date, p_duration_minutes integer default 120)
returns table(slot time without time zone, cleaners_free integer)
language plpgsql security definer set search_path to 'public' as $function$
declare
  v_travel   int;
  v_notice   int;
  v_step     int;
  v_weekday  int := extract(dow from p_date)::int;
  v_now      timestamp := timezone('Australia/Brisbane', now());
  v_earliest time := '00:00';
begin
  if p_duration_minutes is null or p_duration_minutes <= 0 then
    p_duration_minutes := 120;
  end if;

  select coalesce((select value::int from app_settings where key = 'booking_travel_minutes'), 30),
         coalesce((select value::int from app_settings where key = 'booking_min_notice_minutes'), 180),
         coalesce((select value::int from app_settings where key = 'booking_slot_step_minutes'), 30)
    into v_travel, v_notice, v_step;

  if p_date < v_now::date then
    return;
  elsif p_date = v_now::date then
    v_earliest := (v_now + make_interval(mins => v_notice))::time;
  end if;

  return query
  with cleaners as (
    select distinct user_id from cleaner_weekly_availability
  ),
  windows as (
    select c.user_id,
           coalesce(ca.start_time, w.start_time) as start_time,
           coalesce(ca.end_time,   w.end_time)   as end_time
      from cleaners c
      left join cleaner_availability ca on ca.user_id = c.user_id and ca.date = p_date
      left join cleaner_weekly_availability w on w.user_id = c.user_id and w.weekday = v_weekday
     where (ca.id is null and w.id is not null)
        or (ca.id is not null and ca.available = true and coalesce(ca.start_time, w.start_time) is not null)
  ),
  busy as (
    select team.cid as user_id,
           (j.scheduled_time - make_interval(mins => v_travel))::time as busy_from,
           (j.scheduled_time + make_interval(mins => coalesce(j.estimated_duration, 120) + v_travel))::time as busy_to
      from jobs j
      cross join lateral unnest(j.cleaner_ids) as team(cid)
     where j.scheduled_date = p_date and j.status <> 'cancelled' and j.scheduled_time is not null
  ),
  candidates as (
    select distinct gs::time as slot
      from windows w,
           lateral generate_series(
             (p_date + w.start_time)::timestamp,
             (p_date + w.end_time)::timestamp - make_interval(mins => p_duration_minutes),
             make_interval(mins => v_step)
           ) gs
     where gs::time >= v_earliest
  )
  select c.slot, count(distinct w.user_id)::int as cleaners_free
    from candidates c
    join windows w
      on c.slot >= w.start_time
     and (c.slot + make_interval(mins => p_duration_minutes))::time <= w.end_time
   where not exists (
     select 1 from busy b
      where b.user_id = w.user_id
        and c.slot < b.busy_to
        and (c.slot + make_interval(mins => p_duration_minutes))::time > b.busy_from
   )
   group by c.slot
   order by c.slot;
end $function$;

-- ── Security rules: a cleaner in any slot sees and works the job ───────────
drop policy if exists "Users can view assigned jobs" on public.jobs;
create policy "Users can view assigned jobs" on public.jobs for select to authenticated
  using (has_role(auth.uid(), 'admin'::app_role) or has_role(auth.uid(), 'head_cleaner'::app_role)
         or auth.uid() = any(cleaner_ids));

drop policy if exists "Cleaners can update assigned job status" on public.jobs;
create policy "Cleaners can update assigned job status" on public.jobs for update to authenticated
  using (auth.uid() = any(cleaner_ids))
  with check (auth.uid() = any(cleaner_ids));

drop policy if exists "Cleaners can view assigned properties" on public.properties;
create policy "Cleaners can view assigned properties" on public.properties for select to authenticated
  using (exists (select 1 from jobs where jobs.property_id = properties.id and auth.uid() = any(jobs.cleaner_ids)));

drop policy if exists "Cleaners can update own checklist_completions" on public.job_checklist_completions;
create policy "Cleaners can update own checklist_completions" on public.job_checklist_completions for all to authenticated
  using (exists (select 1 from jobs where jobs.id = job_checklist_completions.job_id and auth.uid() = any(jobs.cleaner_ids)))
  with check (exists (select 1 from jobs where jobs.id = job_checklist_completions.job_id and auth.uid() = any(jobs.cleaner_ids)));

drop policy if exists "Cleaners can update own restocking_completions" on public.job_restocking_completions;
create policy "Cleaners can update own restocking_completions" on public.job_restocking_completions for all to authenticated
  using (exists (select 1 from jobs where jobs.id = job_restocking_completions.job_id and auth.uid() = any(jobs.cleaner_ids)))
  with check (exists (select 1 from jobs where jobs.id = job_restocking_completions.job_id and auth.uid() = any(jobs.cleaner_ids)));
