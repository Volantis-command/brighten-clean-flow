import { useMemo, useCallback } from 'react';
import { format, isSameDay, isToday } from 'date-fns';
import { getCleanerColor, getCleanerName } from './cleanerColors';
import { Plus } from 'lucide-react';
import type { ScheduleJob } from '@/hooks/useScheduleJobs';
import { jobLabel } from '@/lib/jobLabel';
import { jobCleaners, teamLabel } from '@/lib/jobCleaners';
import { TeamSplit } from './TeamSplit';
import { jobClosure } from '@/lib/jobClosure';
import { ClosedTick, ActionChip, CLOSED_BG, CLOSED_BORDER, CLOSED_TEXT } from './ClosedTick';
import type { DayOff } from '@/hooks/useTimeOff';
import { TimeOffNote } from './TimeOffChips';
import { TurnoverMarks, TurnoverChips, turnoverFlags, OWNER_LABEL, B2B_LABEL } from './TurnoverMarks';

interface CalendarDayViewProps {
  date: Date;
  jobs: ScheduleJob[];
  nameMap: Record<string, string>;
  acceptancesByJob: Record<string, any[]>;
  onJobClick: (job: ScheduleJob) => void;
  onAddJob?: (date: Date, hour?: number) => void;
  onJobDrop?: (job: ScheduleJob, newDate: string, newTime?: string) => void;
  timeOffByDate?: Record<string, DayOff[]>;
}

const DAY_START = 6;          // 6am, the earliest a turnover realistically starts
const DAY_END_MIN = 18;       // normally draw through to 6pm
const HOUR_HEIGHT = 72;       // taller rows for day view

// The grid used to be a fixed 6am-6pm. Long jobs (a full-day deep clean is 8
// to 12 hours) ran straight off the bottom and were clipped, so a booking you
// had definitely made looked wrong or invisible on the calendar. The grid now
// stretches to fit the latest finish of the day, and only when it needs to, so
// an ordinary day looks exactly as it did.
function buildHours(jobs: { scheduled_time: string | null; estimated_duration: number | null }[]) {
  let end = DAY_END_MIN;
  for (const j of jobs) {
    const finish = parseTime(j.scheduled_time) + getDurationHours(j.estimated_duration);
    if (finish > end) end = Math.ceil(finish);
  }
  end = Math.min(end, 24);
  return Array.from({ length: end - DAY_START + 1 }, (_, i) => i + DAY_START);
}

function parseTime(time: string | null): number {
  if (!time) return 8;
  const parts = time.split(':').map(Number);
  return parts[0] + (parts[1] || 0) / 60;
}

function getDurationHours(minutes: number | null): number {
  if (!minutes || minutes <= 0) return 1.5;
  return Math.max(0.5, minutes / 60);
}

function formatHour(hour: number): string {
  if (hour === 0 || hour === 24) return '12 AM';
  if (hour === 12) return '12 PM';
  if (hour < 12) return `${hour} AM`;
  return `${hour - 12} PM`;
}

export function CalendarDayView({ date, jobs, nameMap, acceptancesByJob, onJobClick, onAddJob, onJobDrop, timeOffByDate }: CalendarDayViewProps) {
  const dayJobs = useMemo(
    () => jobs.filter(j => isSameDay(new Date(j.scheduled_date + 'T00:00:00'), date)),
    [jobs, date]
  );

  const dateStr = format(date, 'yyyy-MM-dd');
  const today = isToday(date);
  const HOURS = useMemo(() => buildHours(dayJobs), [dayJobs]);
  const firstHour = HOURS[0];
  const totalHeight = HOURS.length * HOUR_HEIGHT;

  const handleDragStart = useCallback((e: React.DragEvent, job: ScheduleJob) => {
    e.dataTransfer.setData('application/json', JSON.stringify({ jobId: job.id }));
    e.dataTransfer.effectAllowed = 'move';
  }, []);

  const handleDrop = useCallback((e: React.DragEvent, hour: number) => {
    e.preventDefault();
    try {
      const data = JSON.parse(e.dataTransfer.getData('application/json'));
      const job = jobs.find(j => j.id === data.jobId);
      if (job && onJobDrop) {
        const newTime = `${String(hour).padStart(2, '0')}:00:00`;
        onJobDrop(job, dateStr, newTime);
      }
    } catch {}
  }, [jobs, onJobDrop, dateStr]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }, []);

  return (
    <div className="flex h-full min-h-[400px] flex-col bg-card rounded-2xl shadow-sm border border-border overflow-hidden">
      {/* Header */}
      <div className="px-5 py-3 border-b border-border bg-muted/30">
        <h2 className="text-lg font-extrabold text-foreground">
          {format(date, 'EEEE, d MMMM yyyy')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {dayJobs.length} job{dayJobs.length !== 1 ? 's' : ''} scheduled
        </p>
        <TimeOffNote off={timeOffByDate?.[format(date, 'yyyy-MM-dd')]} />
      </div>

      {/* Time grid */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="grid grid-cols-[72px_1fr] relative" style={{ height: totalHeight }}>
          {/* Hour labels */}
          <div className="relative border-r border-border">
            {HOURS.map((hour, i) => (
              <div
                key={hour}
                className="absolute right-0 w-full flex items-start justify-end pr-3"
                style={{ top: i * HOUR_HEIGHT }}
              >
                <span className="text-[11px] font-semibold text-muted-foreground -translate-y-1/2 tabular-nums">
                  {formatHour(hour)}
                </span>
              </div>
            ))}
          </div>

          {/* Day column */}
          <div
            className="relative"
            onDragOver={handleDragOver}
          >
            {/* Hour gridlines */}
            {HOURS.map((hour, i) => (
              <div
                key={hour}
                className="absolute left-0 right-0 border-t border-border/40"
                style={{ top: i * HOUR_HEIGHT }}
              />
            ))}
            {/* Half-hour gridlines */}
            {HOURS.map((hour, i) => (
              <div
                key={`${hour}-half`}
                className="absolute left-0 right-0 border-t border-border/20"
                style={{ top: i * HOUR_HEIGHT + HOUR_HEIGHT / 2 }}
              />
            ))}

            {/* Click-to-add zones */}
            {HOURS.map((hour, i) => (
              <button
                key={`add-${hour}`}
                className="absolute left-0 right-0 opacity-0 hover:opacity-100 transition-opacity flex items-center justify-center text-muted-foreground/30 hover:text-primary/40 z-0"
                style={{ top: i * HOUR_HEIGHT, height: HOUR_HEIGHT }}
                onClick={() => onAddJob?.(date, hour)}
                onDrop={(e) => handleDrop(e, hour)}
                onDragOver={handleDragOver}
              >
                <Plus className="h-4 w-4 mr-1" />
                <span className="text-xs font-semibold">Add job</span>
              </button>
            ))}

            {/* Event blocks */}
            {dayJobs.map(job => {
              const startTime = parseTime(job.scheduled_time);
              const duration = getDurationHours(job.estimated_duration);
              const top = (startTime - firstHour) * HOUR_HEIGHT;
              const height = Math.max(duration * HOUR_HEIGHT, 36);
              const closure = jobClosure(job);
              const settled = closure.closed && job.status === 'completed';
              const team = jobCleaners(job, nameMap);
              const isTeamJob = team.length > 1;
              const cleanerName = team.length ? teamLabel(team) : getCleanerName(job.cleaner_1_id, nameMap);
              const clientName = jobLabel(job);
              const address = job.properties?.address || '';

              // Status-based colour coding
              // yellow=needs cleaner, green=confirmed, blue=in progress, grey=done/not invoiced, purple=done+invoiced
              const isComplete = job.status === 'completed';
              const isInProgress = job.status === 'in_progress';
              const isCancelled = job.status === 'cancelled' || job.status === 'flagged';
              const isPending = job.status === 'pending_cleaner' || job.status === 'awaiting_cleaner_acceptance' || job.status === 'awaiting_quote';
              const isInvoiced = isComplete && !!job.invoice_status && !['none', 'failed', 'skipped'].includes(job.invoice_status);
              const bgColor = isPending ? 'hsl(45 93% 58%)' : isInvoiced ? 'hsl(270 55% 58%)' : isComplete ? 'hsl(220 9% 70%)' : isInProgress ? 'hsl(217 91% 60%)' : isCancelled ? 'hsl(0 72% 51%)' : 'hsl(160 84% 39%)';
              const borderColor = isPending ? 'hsl(45 93% 45%)' : isInvoiced ? 'hsl(270 55% 42%)' : isComplete ? 'hsl(220 9% 55%)' : isInProgress ? 'hsl(217 91% 48%)' : isCancelled ? 'hsl(0 72% 41%)' : 'hsl(160 84% 30%)';
              const textColor = isPending ? '#422006' : '#fff';
              // Awaiting BJ's approval. Deliberately orange and dashed: yellow already
              // means 'needs a cleaner' on 205 jobs, so amber would vanish into it.
              const awaitingApproval = (job as any).approval_status === 'pending';
              const flags = turnoverFlags(job);

              return (
                <div
                  key={job.id}
                  draggable
                  onDragStart={(e) => handleDragStart(e, job)}
                  onClick={() => onJobClick(job)}
                  title={[flags.ownerStay ? OWNER_LABEL : '', flags.backToBack ? B2B_LABEL : ''].filter(Boolean).join('\n') || undefined}
                  className="absolute left-1 right-4 z-10 cursor-pointer rounded-lg overflow-hidden transition-all hover:shadow-lg hover:scale-[1.01] active:scale-[0.99]"
                  style={{
                    top: Math.max(top, 0),
                    height,
                    backgroundColor: settled ? CLOSED_BG : awaitingApproval ? 'hsl(24 95% 53%)' : bgColor,
                    borderLeft: `4px ${awaitingApproval && !settled ? 'dashed' : 'solid'} ${settled ? CLOSED_BORDER : awaitingApproval ? 'hsl(24 95% 35%)' : borderColor}`,
                    outline: awaitingApproval ? '2px dashed hsl(24 95% 35%)' : undefined,
                    outlineOffset: awaitingApproval ? '-3px' : undefined,
                  }}
                >
                  <TurnoverMarks job={job} barWidth={9} />
                  {isTeamJob && <TeamSplit team={team} height={height} textColor={textColor} />}
                  {settled && <ClosedTick reason={closure.reason} size="lg" />}
                  {closure.chip && <ActionChip label={closure.chip} tone={closure.tone} />}
                  <div className="relative px-3 py-1.5 h-full flex flex-col justify-start overflow-hidden">
                    <div className="flex min-w-0 items-center gap-1.5 pr-3">
                      <p className={`min-w-0 text-sm font-bold leading-tight truncate ${isCancelled ? 'line-through' : ''}`} style={{ color: settled ? CLOSED_TEXT : textColor }}>
                        {clientName}
                      </p>
                      <TurnoverChips job={job} className="shrink-0" />
                    </div>
                    {height >= 52 && address && (
                      <p className="text-xs leading-tight truncate mt-0.5 opacity-85" style={{ color: settled ? CLOSED_TEXT : textColor }}>
                        📍 {address}
                      </p>
                    )}
                    {height >= 68 && (
                      <p className="text-xs leading-tight truncate mt-0.5 opacity-75" style={{ color: settled ? CLOSED_TEXT : textColor }}>
                        {isTeamJob ? '👥' : '👤'} {cleanerName}
                        {job.scheduled_time ? ` · ${job.scheduled_time.slice(0, 5)}` : ''}
                        {job.estimated_duration ? ` · ${job.estimated_duration / 60}hr` : ''}
                      </p>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Current time indicator */}
            {today && <CurrentTimeIndicator firstHour={firstHour} hourHeight={HOUR_HEIGHT} totalHours={HOURS.length} />}
          </div>
        </div>
      </div>
    </div>
  );
}

function CurrentTimeIndicator({ firstHour, hourHeight, totalHours }: { firstHour: number; hourHeight: number; totalHours: number }) {
  const now = new Date();
  const currentHour = now.getHours() + now.getMinutes() / 60;
  const top = (currentHour - firstHour) * hourHeight;

  if (top < 0 || top > totalHours * hourHeight) return null;

  return (
    <div className="absolute left-0 right-0 z-20 pointer-events-none" style={{ top }}>
      <div className="flex items-center">
        <div className="w-3 h-3 rounded-full bg-destructive -ml-1.5 shrink-0" />
        <div className="flex-1 h-[2px] bg-destructive" />
      </div>
    </div>
  );
}
