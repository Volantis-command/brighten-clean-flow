-- Cleaner flow streamline + clean report email (BJ, 9 Dec 2026).
--
-- 1. jobs.next_checkin_date: when the next guests walk in, written by the
--    Resly and Guesty syncs. Drives the outdoor cushions question (inside if
--    the next guests are more than 2 days away).
-- 2. profiles.email_clean_reports / report_email: per client opt-in for an
--    email with the report link the moment a clean is completed. Off for
--    everyone until BJ switches a client on.
-- 3. clean_report_emails: what was sent, to whom, and what failed. Also what
--    stops a job being emailed twice.
-- 4. A trigger on jobs: status -> completed calls the email-clean-report edge
--    function. One hook catches every completion path (guided flow, residential
--    finish, old forms, admin), instead of five separate client-side calls.
--
-- Additive only. Nothing is dropped and no existing value changes.

alter table public.jobs add column if not exists next_checkin_date date;
comment on column public.jobs.next_checkin_date is
  'Next guest arrival at this property on or after the clean, from the Resly/Guesty sync. Null = none found in the sync window, or not a synced job.';

alter table public.profiles
  add column if not exists email_clean_reports boolean not null default false,
  add column if not exists report_email text;
comment on column public.profiles.email_clean_reports is 'Client opt-in: email the clean report link as soon as a clean is completed.';
comment on column public.profiles.report_email is 'Where clean reports go. Null = the profile email.';

create table if not exists public.clean_report_emails (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs(id) on delete cascade,
  client_id uuid,
  to_email text not null,
  status text not null check (status in ('sent', 'failed')),
  provider_id text,
  error text,
  created_at timestamptz not null default now()
);
-- At most one successful send per job and address. Failures can repeat.
create unique index if not exists clean_report_emails_sent_once
  on public.clean_report_emails (job_id, lower(to_email)) where status = 'sent';
create index if not exists clean_report_emails_job on public.clean_report_emails (job_id);

alter table public.clean_report_emails enable row level security;
drop policy if exists "Admins read clean report emails" on public.clean_report_emails;
create policy "Admins read clean report emails" on public.clean_report_emails for select to authenticated
  using (has_role(auth.uid(), 'admin'::app_role));
-- Writes come only from the edge function (service role bypasses RLS).

create or replace function public.email_clean_report_on_complete()
returns trigger language plpgsql security definer set search_path to 'public', 'extensions' as $$
begin
  if NEW.status = 'completed' and OLD.status is distinct from 'completed' then
    begin
      perform net.http_post(
        url := 'https://ueomxjsqvmbjfufjauhe.supabase.co/functions/v1/email-clean-report',
        headers := '{"Content-Type": "application/json"}'::jsonb,
        body := jsonb_build_object('job_id', NEW.id)
      );
    exception when others then
      -- An email must never stop a clean from completing.
      raise warning 'email_clean_report_on_complete: %', sqlerrm;
    end;
  end if;
  return NEW;
end;
$$;

drop trigger if exists trg_email_clean_report_on_complete on public.jobs;
create trigger trg_email_clean_report_on_complete
  after update of status on public.jobs
  for each row execute function public.email_clean_report_on_complete();
