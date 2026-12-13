import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { addDays, startOfDay, startOfWeek, endOfWeek, startOfMonth, endOfMonth, isSameDay, isWithinInterval } from 'date-fns';
import type { ScheduleJob } from '@/hooks/useScheduleJobs';
import type { CalendarView } from './CalendarViewToggle';

interface ScheduleStatsBarProps {
  view: CalendarView;
  date: Date;
  jobs: ScheduleJob[];
  /** The phone's week view shows 3 days from `date`; count those, not Mon-Sun. */
  threeDay?: boolean;
}

export function ScheduleStatsBar({ view, date, jobs, threeDay = false }: ScheduleStatsBarProps) {
  const periodJobs = useMemo(() => {
    return jobs.filter(j => {
      const d = new Date(j.scheduled_date + 'T00:00:00');
      if (view === 'agenda') {
        return isWithinInterval(d, { start: startOfDay(date), end: addDays(startOfDay(date), 13) });
      }
      if (view === 'day') return isSameDay(d, date);
      if (view === 'week' && threeDay) {
        return isWithinInterval(d, { start: startOfDay(date), end: addDays(startOfDay(date), 2) });
      }
      if (view === 'week') {
        const ws = startOfWeek(date, { weekStartsOn: 1 });
        const we = endOfWeek(date, { weekStartsOn: 1 });
        return isWithinInterval(d, { start: ws, end: we });
      }
      const ms = startOfMonth(date);
      const me = endOfMonth(date);
      return isWithinInterval(d, { start: ms, end: me });
    });
  }, [jobs, date, view, threeDay]);

  const totalJobs = periodJobs.length;
  const revenue = periodJobs
    .filter(j => j.price_ex_gst && j.price_ex_gst > 0 && ['scheduled', 'confirmed', 'in_progress', 'completed'].includes(j.status))
    .reduce((s, j) => s + Number(j.price_ex_gst), 0);
  const completed = periodJobs.filter(j => j.status === 'completed').length;
  const inProgress = periodJobs.filter(j => j.status === 'in_progress').length;
  // Finished cleans that still owe something, across the whole book and not
  // just this week: it is the number that quietly grows if nobody looks.
  const openToClose = jobs.filter(j => j.status === 'completed' && !(j as any).closed_off_at).length;

  return (
    // One line, never wrapping: on a phone this used to take three rows and
    // push the calendar below the fold (BJ, 5 Nov 2026).
    <p className="flex w-max flex-nowrap items-center gap-x-1 whitespace-nowrap text-[11px] font-medium text-muted-foreground sm:text-xs">
      <span>{totalJobs} job{totalJobs !== 1 ? 's' : ''}</span>
      <span className="mx-1.5 opacity-40">·</span>
      <span>${revenue.toLocaleString()} revenue</span>
      <span className="mx-1.5 opacity-40">·</span>
      <span>{completed} completed</span>
      <span className="mx-1.5 opacity-40">·</span>
      <span>{inProgress} in progress</span>
      {openToClose > 0 && (
        <>
          <span className="mx-1.5 opacity-40">·</span>
          <Link
            to="/close-off"
            className="font-bold text-amber-500 underline-offset-2 hover:underline"
          >
            {openToClose} to close off
          </Link>
        </>
      )}
    </p>
  );
}
