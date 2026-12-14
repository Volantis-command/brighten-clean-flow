/**
 * Keep a half-filled Add Job form across the app being closed.
 *
 * BJ starts booking a clean, leaves to check the date in a text, comes back,
 * and the form was empty (14 Dec 2026). The fields are saved as they change
 * and put back when the same form (same calendar slot) opens again. Cleared
 * once the job is saved or Back is pressed.
 */

const KEY = 'brightly:add-job-draft';
const MAX_AGE_MS = 6 * 60 * 60 * 1000;

export interface AddJobDraft {
  propertyId: string;
  date: string | null;
  time: string;
  duration: string;
  cleanType: string;
  cleanTypeTouched: boolean;
  team: string[];
  notes: string;
  sofaBed: string;
  specialInstructions: string;
  propertySearch: string;
  recurring: any;
  priceExGst: number | null;
  priceIncGst: number | null;
}

/** The saved form for this slot (the ?date=&time= it was opened with). */
export function loadAddJobDraft(slot: string): AddJobDraft | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { slot?: string; at?: number; fields?: AddJobDraft };
    if (saved.slot !== slot || !saved.fields) return null;
    if (!saved.at || Date.now() - saved.at > MAX_AGE_MS) return null;
    return saved.fields;
  } catch {
    return null;
  }
}

export function saveAddJobDraft(slot: string, fields: AddJobDraft) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ slot, at: Date.now(), fields }));
  } catch {
    // Storage blocked: the form still works, it just will not survive a close.
  }
}

export function clearAddJobDraft() {
  try { localStorage.removeItem(KEY); } catch { /* storage blocked */ }
}
