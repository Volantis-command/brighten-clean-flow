// Up to four cleaners per job (8 Dec 2026). These lock in the assignment
// helpers so slots 3 and 4 behave exactly like slot 2, and one and two cleaner
// jobs behave exactly as they did before.
import { describe, it, expect } from 'vitest';
import {
  initialJobStatusForAssignment,
  declineUpdate,
  everyCleanerAccepted,
  setTeamSlot,
  teamFromJob,
  teamSlotsPayload,
  isTeamSlotVisible,
  emptyTeam,
} from '@/lib/jobAssignment';

const job = (c1: string | null, c2: string | null = null, c3: string | null = null, c4: string | null = null) =>
  ({ cleaner_1_id: c1, cleaner_2_id: c2, cleaner_3_id: c3, cleaner_4_id: c4 });

describe('initialJobStatusForAssignment', () => {
  it('a new job is always born scheduled, the trigger picks the yellow state', () => {
    expect(initialJobStatusForAssignment(['a'])).toBe('scheduled');
    expect(initialJobStatusForAssignment([])).toBe('scheduled');
  });

  it('only slot 3 filled is still a valid team', () => {
    expect(initialJobStatusForAssignment(job(null, null, 'c'))).toBe('scheduled');
  });
});

describe('declineUpdate', () => {
  it('declining from slot 4 clears slot 4 only and leaves the status alone', () => {
    expect(declineUpdate(job('a', 'b', 'c', 'd'), 'd')).toEqual({ cleaner_4_id: null });
  });

  it('declining from slot 3 when slot 1 is still filled keeps the job awaiting', () => {
    expect(declineUpdate(job('a', null, 'c'), 'c')).toEqual({ cleaner_3_id: null });
  });

  it('the last person left in any slot declining sends the job back to needs a cleaner', () => {
    expect(declineUpdate(job(null, null, null, 'd'), 'd')).toEqual({ cleaner_4_id: null, status: 'pending_cleaner' });
  });

  it('one cleaner job: declining empties it, as before', () => {
    expect(declineUpdate(job('a'), 'a')).toEqual({ cleaner_1_id: null, status: 'pending_cleaner' });
  });

  it('two cleaner job: one declining leaves the other on it, as before', () => {
    expect(declineUpdate(job('a', 'b'), 'a')).toEqual({ cleaner_1_id: null });
    expect(declineUpdate(job('a', 'b'), 'b')).toEqual({ cleaner_2_id: null });
  });
});

describe('everyCleanerAccepted', () => {
  const acc = (...yes: string[]) => new Map(yes.map((id) => [id, { acceptance_status: 'accepted' }]));

  it('needs every slot, including 3 and 4', () => {
    expect(everyCleanerAccepted(job('a', 'b', 'c', 'd'), acc('a', 'b', 'c'))).toBe(false);
    expect(everyCleanerAccepted(job('a', 'b', 'c', 'd'), acc('a', 'b', 'c', 'd'))).toBe(true);
  });

  it('a job with nobody on it is not confirmed', () => {
    expect(everyCleanerAccepted(job(null), acc())).toBe(false);
  });
});

describe('team form helpers', () => {
  it('clearing a middle slot moves the later ones up', () => {
    expect(setTeamSlot(['a', 'b', 'c', 'd'], 1, '')).toEqual(['a', 'c', 'd', '']);
  });

  it('a person cannot end up in two slots', () => {
    expect(setTeamSlot(['a', 'b', '', ''], 2, 'a')).toEqual(['a', 'b', '', '']);
  });

  it('a job with a gap loads closed up', () => {
    expect(teamFromJob(job(null, 'b', null, 'd'))).toEqual(['b', 'd', '', '']);
  });

  it('payload always carries all four slots, null when empty', () => {
    expect(teamSlotsPayload(['a', '', '', ''])).toEqual({
      cleaner_1_id: 'a', cleaner_2_id: null, cleaner_3_id: null, cleaner_4_id: null,
    });
    expect(teamSlotsPayload(['a', 'b', 'c', 'd'])).toEqual({
      cleaner_1_id: 'a', cleaner_2_id: 'b', cleaner_3_id: 'c', cleaner_4_id: 'd',
    });
  });

  it('the next slot shows only once the one before it is filled', () => {
    const t = setTeamSlot(emptyTeam(), 0, 'a');
    expect([0, 1, 2, 3].map((i) => isTeamSlotVisible(t, i))).toEqual([true, true, false, false]);
    const full = ['a', 'b', 'c', ''];
    expect([0, 1, 2, 3].map((i) => isTeamSlotVisible(full, i))).toEqual([true, true, true, true]);
  });
});
