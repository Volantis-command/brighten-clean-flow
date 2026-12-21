-- Hand-moved cleans stay where they were put.
--
-- 22 Dec 2026: BJ moved Reflections 202 from Sat 26 to Sun 27 Dec. The Resly
-- sync put it straight back on the 26th, because the booking still says the
-- guest leaves on the 26th. Every booking sync (Resly, Guesty, Hostaway sync
-- and webhook, iCal) re-applies the booking's date to the clean it made.
--
-- date_locked marks a clean whose date or time someone changed in the app.
-- From then on a sync can still refresh what it knows (guest, refs, next
-- check-in, flags) but it can no longer move, cancel or revive that clean. If
-- it tried, sync_conflict_reason says what the booking now says, so the office
-- can decide. Unlocking hands the clean back to the booking.
--
-- How the trigger tells a sync from a person: every sync stamps
-- source_synced_at on every update it makes, and nothing in the app does on
-- an update. Done in the database so all five syncs, and any added later, are
-- covered without each one having to remember.

alter table public.jobs add column if not exists date_locked boolean not null default false;
alter table public.jobs add column if not exists date_locked_at timestamptz;

comment on column public.jobs.date_locked is
  'True when someone moved this synced clean by hand. Booking syncs then leave its date, time and status alone.';

create or replace function public.jobs_date_lock()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  is_sync boolean := NEW.source_synced_at is distinct from OLD.source_synced_at;
  is_synced_job boolean := OLD.source_turnover_key is not null
    or coalesce(cardinality(OLD.source_external_refs), 0) > 0;
begin
  if is_sync then
    if OLD.date_locked then
      if NEW.scheduled_date is distinct from OLD.scheduled_date then
        NEW.sync_conflict_reason := format(
          'The booking now says %s. Kept on %s because this clean was moved by hand.',
          to_char(NEW.scheduled_date, 'Dy DD Mon'), to_char(OLD.scheduled_date, 'Dy DD Mon'));
        NEW.scheduled_date := OLD.scheduled_date;
      end if;
      NEW.scheduled_time := OLD.scheduled_time;
      if NEW.status is distinct from OLD.status then
        if NEW.status = 'cancelled' then
          NEW.sync_conflict_reason :=
            'The booking was cancelled, but this clean was moved by hand so it was kept. Cancel it if it is no longer needed.';
        end if;
        NEW.status := OLD.status;
      end if;
    end if;
    return NEW;
  end if;

  -- A person changed something.
  if OLD.date_locked and not NEW.date_locked then
    -- Unlocked: the next sync puts it back on the booking's date.
    NEW.date_locked_at := null;
    NEW.sync_conflict_reason := null;
  elsif is_synced_job and not OLD.date_locked and not NEW.date_locked
        and (NEW.scheduled_date is distinct from OLD.scheduled_date
             or NEW.scheduled_time is distinct from OLD.scheduled_time) then
    NEW.date_locked := true;
    NEW.date_locked_at := now();
  end if;
  return NEW;
end
$$;

-- "trg_a_" so it runs before the other BEFORE UPDATE triggers on jobs (they
-- fire in name order) and they see the date and status it settled on.
drop trigger if exists trg_a_jobs_date_lock on public.jobs;
create trigger trg_a_jobs_date_lock
  before update on public.jobs
  for each row execute function public.jobs_date_lock();
