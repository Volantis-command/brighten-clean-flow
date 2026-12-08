// ============================================================================
// Who is on a job.
//
// One place that answers "which cleaners are on this clean", so the calendar,
// the legend and anything else never has to know how many slots the jobs table
// happens to have. Four slots since 8 Dec 2026 (cleaner_1_id .. cleaner_4_id);
// the database also keeps a generated `cleaner_ids` array of the filled slots.
// ============================================================================

export const MAX_CLEANERS = 4;

export const CLEANER_SLOTS = [
  'cleaner_1_id',
  'cleaner_2_id',
  'cleaner_3_id',
  'cleaner_4_id',
] as const;

export type CleanerSlot = typeof CLEANER_SLOTS[number];

export interface JobCleaner {
  id: string;
  /** Slot number, 1 based. Slot 1 leads the clean. */
  slot: number;
  name: string;
  first: string;
  initial: string;
}

/** Cleaner ids on a job, in slot order, with the empty slots dropped. */
export function jobCleanerIds(job: any): string[] {
  if (!job) return [];
  const ids: string[] = [];
  CLEANER_SLOTS.forEach((slot) => {
    const id = job[slot];
    if (id && !ids.includes(id)) ids.push(id);
  });
  return ids;
}

/** The team on a job, ready to render. */
export function jobCleaners(job: any, nameMap: Record<string, string>): JobCleaner[] {
  return jobCleanerIds(job).map((id, i) => {
    const name = (nameMap[id] || 'Unknown').trim();
    const first = name.split(' ')[0] || name;
    return { id, slot: i + 1, name, first, initial: (first[0] || '?').toUpperCase() };
  });
}

/** "Jess", "Jess and Mia", "Jess, Mia and Rae". */
export function teamLabel(team: JobCleaner[]): string {
  const names = team.map((c) => c.first);
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

/** Comma list of the four slot columns, for a Supabase select. */
export const CLEANER_COLUMNS = CLEANER_SLOTS.join(', ');

/**
 * PostgREST `.or()` filter: jobs where this person is in ANY slot.
 * Use instead of hand-writing `cleaner_1_id.eq.X,cleaner_2_id.eq.X`, which
 * silently misses slots 3 and 4.
 */
export function onJobFilter(cleanerId: string): string {
  return CLEANER_SLOTS.map((slot) => `${slot}.eq.${cleanerId}`).join(',');
}

/** True when nobody is assigned in any slot. */
export function hasNoCleaner(job: any): boolean {
  return jobCleanerIds(job).length === 0;
}

/** True when this person is in any slot on the job. */
export function isOnJob(job: any, cleanerId: string | null | undefined): boolean {
  return !!cleanerId && jobCleanerIds(job).includes(cleanerId);
}

/** The slot a person holds on a job, or null. */
export function slotOf(job: any, cleanerId: string | null | undefined): CleanerSlot | null {
  if (!job || !cleanerId) return null;
  return CLEANER_SLOTS.find((slot) => job[slot] === cleanerId) ?? null;
}
