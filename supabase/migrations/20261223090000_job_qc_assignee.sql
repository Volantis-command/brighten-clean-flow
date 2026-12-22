-- QC is opt-in per clean (BJ, 23 Dec 2026).
--
-- The Quality (QC) page used to list the last 40 completed cleans with no
-- audit, so it filled up with every clean and nobody knew which ones to check.
-- Now an admin opens a clean on the calendar and picks who will QC it (Jess).
-- Only cleans with a checker appear on the QC page. Nothing was deleted to clear
-- the old list: those cleans simply have no checker.
alter table public.jobs add column if not exists qc_assignee_id uuid references public.profiles(id) on delete set null;
alter table public.jobs add column if not exists qc_assigned_at timestamptz;
comment on column public.jobs.qc_assignee_id is 'Who has been asked to QC this clean. Null = no QC wanted. Set from the job panel on the calendar.';
create index if not exists jobs_qc_assignee_idx on public.jobs (qc_assignee_id) where qc_assignee_id is not null;
