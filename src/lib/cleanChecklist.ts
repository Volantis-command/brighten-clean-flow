// ============================================================================
// SELF-LEARNING CLEAN CHECKLIST — resolver
//
// One ordered, room-by-room checklist, resolved from three layers:
//   1. Base template for the clean type (below)
//   2. Property data already stored on `properties` (bedrooms, has_oven, …)
//   3. Per-property overrides cleaners set on site (property_checklist_overrides)
//
// Two kinds of item:
//   photo — visual proof. The camera stays open and shows `label` as the prompt.
//   check — binary "done / not done" tick. Used where a photo adds nothing
//           (bin liners, lights off, doors locked).
//
// `core: true` items exist in every property and CANNOT be removed by a
// cleaner, so the checklist can never be gutted. Everything else is removable
// ("not in this property") and is remembered per property from then on.
// ============================================================================

export type ChecklistKind = 'photo' | 'check';

export interface ChecklistItem {
  key: string;
  label: string;
  kind: ChecklistKind;
  required: boolean;
  /** Core items can't be excluded by a cleaner — every property has them. */
  core?: boolean;
  /** Allows a third answer: N/A (e.g. no lockbox at this property). */
  na?: boolean;
}

/**
 * A full-screen pause before an area's items. Used for the pack-up gate: the
 * cleaner puts the equipment away and mops their way out, THEN comes back to
 * finish the form. Floors are deliberately not asked per-room, because you
 * physically do them last on the way out.
 */
export interface ChecklistGate {
  headline: string;
  body: string;
  cta: string;
}

export interface ChecklistArea {
  id: string;
  title: string;
  /** Shown on the "go to next room" hand-off screen. */
  blurb?: string;
  gate?: ChecklistGate;
  items: ChecklistItem[];
}

export interface ChecklistOverride {
  area_id: string;
  item_key: string;
  kind: ChecklistKind;
  action: 'exclude' | 'include';
  label?: string | null;
}

const photo = (key: string, label: string, required = true, core = false): ChecklistItem =>
  ({ key, label, kind: 'photo', required, core });

const check = (key: string, label: string, required = true, core = false, na = false): ChecklistItem =>
  ({ key, label, kind: 'check', required, core, na });

/**
 * What the booking system knows about the next guest. Resly and Guesty syncs
 * write jobs.next_checkin_date (null = no arrival found in the 60 day window).
 * Jobs that did not come from a sync have nothing to go on.
 */
export interface ChecklistContext {
  /** The clean's own date, YYYY-MM-DD. */
  cleanDate?: string | null;
  /** The next guest's arrival, YYYY-MM-DD, from the booking sync. */
  nextCheckinDate?: string | null;
  /** True when the job came from a booking sync, so a null date means "none booked". */
  bookingsSynced?: boolean;
}

/** Outdoor cushions come inside when the next guests are more than this many days away. */
export const CUSHIONS_IN_AFTER_DAYS = 2;

const dayDiff = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

const shortDate = (d: string) =>
  new Date(`${d}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });

/** The cushions question, worded from the next booking when we know it. */
export function cushionsLabel(ctx: ChecklistContext = {}): string {
  const { cleanDate, nextCheckinDate, bookingsSynced } = ctx;
  if (cleanDate && nextCheckinDate) {
    const gap = dayDiff(cleanDate, nextCheckinDate);
    const when = gap <= 0 ? 'today' : gap === 1 ? 'tomorrow' : `in ${gap} days`;
    return gap > CUSHIONS_IN_AFTER_DAYS
      ? `Next guests arrive ${shortDate(nextCheckinDate)} (${when}). Bring the outdoor cushions inside.`
      : `Next guests arrive ${shortDate(nextCheckinDate)} (${when}). Leave the outdoor cushions out.`;
  }
  if (bookingsSynced) return 'No next booking yet. Bring the outdoor cushions inside.';
  return `Next guests more than ${CUSHIONS_IN_AFTER_DAYS} days away? Bring the outdoor cushions inside. Sooner: leave them out.`;
}

/**
 * Wording of questions that have been retired (9 Dec 2026, BJ: "too many
 * screens"). Old reports only stored the key, so the report still needs the
 * words to describe what was answered back then.
 */
export const RETIRED_LABELS: Record<string, string> = {
  'kitchen.bin_liner': 'Bin emptied and a fresh liner in',
  'kitchen.cupboards': 'Cupboards and drawers wiped, no crumbs',
  'kitchen.consumables': 'Tea, coffee and dishwashing restocked',
  'living.surfaces': 'All surfaces dusted, including shelves and sills',
  'living.under_cushions': 'Under and behind cushions checked for rubbish',
  'living.remotes': 'Remotes present, TV works, batteries in',
  'bathroom.mirror': 'Mirror: streak-free',
  'bathroom.bin_liner': 'Bin emptied and a fresh liner in',
  'bathroom.drains': 'Hair removed from drains and plugholes',
  'bathroom.toiletries': 'Soap and amenities restocked',
  'bedroom.linen_fresh': 'Fresh linen on, no hairs or marks',
  'bedroom.under_bed': 'Under the bed checked, nothing left behind',
  'bedroom.wardrobe': 'Wardrobe and drawers empty and wiped',
  'bedroom.surfaces': 'Bedsides and surfaces dusted',
  'laundry.dryer': 'Dryer: clean exterior',
  'laundry.empty': 'No laundry left in either machine',
  'outdoor.swept': 'Balcony swept, no sand or cobwebs',
  'outdoor.railings': 'Railings and glass wiped down',
  'final.windows_locked': 'All windows and doors locked?',
  'final.lights_aircon': 'All lights and aircon units off?',
  'final.floors_done': 'Floors vacuumed and mopped?',
};

/**
 * Build the ordered checklist for a job.
 *
 * Order follows the way a turnover is actually walked: TVs on first (proof
 * they worked before we touched anything) → kitchen → living → bathrooms →
 * bedrooms → laundry → outdoor → final lock-up.
 *
 * Photos are the proof. Tick questions are kept to the few a photo cannot
 * show (locked up, nothing left behind, the cushions call).
 */
export function buildChecklist(
  property: any,
  cleanType?: string | null,
  overrides: ChecklistOverride[] = [],
  ctx: ChecklistContext = {},
): ChecklistArea[] {
  const bedrooms = Math.max(1, Number(property?.bedrooms) || 1);
  const bathrooms = Math.max(1, Number(property?.bathrooms) || 1);
  const type = (cleanType || '').toLowerCase();

  // Standard cleans are quick turnovers. Deep-clean extras stay visible so a
  // cleaner can still upload them, but they don't block submission.
  const isStandard = type.includes('standard');
  const deep = !isStandard; // required only on deep/turnover/bond/reno

  const hasOutdoor = !!(property?.has_outdoor_area || Number(property?.balconies) > 0);
  const hasPool = !!property?.has_pool;
  const hasOven = property?.has_oven !== false;
  const hasGlass = !!property?.has_glass_screens;
  const linen = property?.linen_required !== false;

  const areas: ChecklistArea[] = [];

  // ── TVs & remotes, before anything else ────────────────────────────────────
  // Hosts ask for proof the TVs work. Shot first, so a TV that was already
  // dead is on record as dead before we arrived. Removable per property.
  areas.push({
    id: 'tv',
    title: 'TVs & Remotes',
    blurb: 'Before you start: switch every TV on.',
    items: [
      photo('tv_on', 'TV switched on and working', true),
      photo('tv_2', 'Second TV switched on (if there is one)', false),
      photo('remotes', 'Remotes: all of them together', true),
    ],
  });

  // ── Kitchen ───────────────────────────────────────────────────────────────
  areas.push({
    id: 'kitchen',
    title: 'Kitchen',
    blurb: 'Benches, appliances, sink and bin.',
    items: [
      photo('wide_shot', 'Kitchen: wide shot of the whole room', true, true),
      photo('benchtops', 'Benchtops: wiped and clear', true, true),
      photo('sink', 'Sink: clean and dry', true, true),
      photo('stovetop', 'Stovetop / cooktop: clean', true, true),
      ...(hasOven ? [photo('oven', 'Oven: door open, interior clean', deep)] : []),
      photo('microwave', 'Microwave: door open, interior clean', deep),
      photo('fridge', 'Fridge: door open, interior clean and empty', deep),
      photo('dishwasher', 'Dishwasher: empty and clean', deep),
      photo('coffee_machine', 'Coffee machine: clean and descaled', deep),
      photo('toaster', 'Toaster: emptied and clean', deep),
      photo('bin_liner', 'Kitchen bin: emptied, fresh liner in', true, true),
    ],
  });

  // ── Living / dining ───────────────────────────────────────────────────────
  areas.push({
    id: 'living',
    title: 'Lounge & Dining',
    blurb: 'Soft furnishings, surfaces, glass.',
    items: [
      photo('wide_shot', 'Lounge: wide shot of the whole room', true, true),
      photo('couch', 'Couch and cushions: plumped and arranged', true, true),
      photo('dining_table', 'Dining table: clean and set', deep),
      ...(hasGlass ? [photo('glass', 'Glass doors / windows: streak-free', deep)] : []),
    ],
  });

  // ── Bathrooms ─────────────────────────────────────────────────────────────
  for (let i = 1; i <= bathrooms; i++) {
    // The main bathroom gets the vanity too. Second and third bathrooms get
    // the three that matter (wide, shower, toilet).
    const isMain = i === 1;
    areas.push({
      id: `bathroom_${i}`,
      title: bathrooms > 1 ? `Bathroom ${i}` : 'Bathroom',
      blurb: 'Shower, toilet, vanity.',
      items: [
        photo('wide_shot', 'Bathroom: wide shot', true, true),
        photo('shower', 'Shower: tiles and screen clean', true, true),
        photo('toilet', 'Inside the toilet bowl: clean', true, true),
        ...(isMain ? [photo('vanity', 'Vanity / bench: clean and clear', true, true)] : []),
        // Bath towels go on the beds. The bathroom gets the small ones.
        ...(linen ? [photo('towels', 'Hand towels and face washers: fresh and placed', deep)] : []),
      ],
    });
  }

  // ── Bedrooms ──────────────────────────────────────────────────────────────
  for (let i = 1; i <= bedrooms; i++) {
    areas.push({
      id: `bedroom_${i}`,
      title: bedrooms > 1 ? `Bedroom ${i}` : 'Bedroom',
      blurb: 'Bed, linen, surfaces.',
      items: [
        photo('bed_made', 'Bed made: full shot of bed and linen', true, true),
        photo('wide_shot', 'Bedroom: wide shot', true, true),
      ],
    });
  }

  // ── Laundry ───────────────────────────────────────────────────────────────
  areas.push({
    id: 'laundry',
    title: 'Laundry',
    blurb: 'Machine and filters.',
    items: [
      photo('washing_machine', 'Washing machine: clean, door left ajar', deep),
      // BJ: filters are done on EVERY clean. Required, no exceptions.
      photo('washing_filter', 'Washing machine filter: removed and clean', true),
      photo('dryer_filter', 'Dryer lint filter: pull it out and vacuum it', true),
    ],
  });

  // ── Outdoor ───────────────────────────────────────────────────────────────
  if (hasOutdoor || hasPool) {
    areas.push({
      id: 'outdoor',
      title: 'Balcony & Outdoor',
      blurb: 'Furniture, floors, BBQ.',
      items: [
        photo('wide_shot', 'Outdoor area: wide shot', true, true),
        photo('furniture', 'Outdoor furniture: wiped and arranged', deep),
        photo('bbq', 'BBQ: plates and drip tray clean', deep),
        ...(hasPool ? [photo('pool_area', 'Pool surrounds: swept and tidy', deep)] : []),
        // Same key the old hand-written Reflections rule used, so that rule
        // stands down in favour of this one (applyOverrides skips a key that
        // is already present). Removable: not every outdoor area has cushions.
        check('cushions_long_gap', cushionsLabel(ctx), true),
      ],
    });
  }

  // ── Pack up, floors, lock-up ───────────────────────────────────────────────
  //
  // Floors are NOT asked room by room, because that isn't how it's done: you
  // pack the gear, then vacuum and mop your way out. So the form pauses here
  // (~90%), sends them off to do it, and only asks the lock-up questions once
  // they're back. Tapping the gate button is the "floors done" answer.
  areas.push({
    id: 'final',
    title: 'Pack Up & Lock-Up',
    blurb: 'On your way out the door.',
    gate: {
      headline: "You're at 90%. Just the floors to go",
      body: 'Remove all your cleaning equipment from the property, then vacuum and mop your way out. Come back and finish the form once the floors are done.',
      cta: 'Floors done, finish the form',
    },
    items: [
      photo('entry', 'Entry / hallway: wide shot, guest-ready', true, true),
      // Removable: not every property has a key box (host present, smart lock).
      photo('keys', 'Keys in the key box: photo showing them inside before you close it', true),
      check('locked_off', 'Windows and doors locked, lights and aircon off?', true, true),
      check('left_behind', 'Under beds, wardrobes and drawers checked: nothing left behind?', true, true),
      check('rubbish_out', 'All rubbish removed from the property?', true, true),
    ],
  });

  return applyOverrides(areas, overrides);
}

/** Layer 3 — remove what isn't in this property, add what only lives here. */
function applyOverrides(areas: ChecklistArea[], overrides: ChecklistOverride[]): ChecklistArea[] {
  if (!overrides.length) return areas;

  const excluded = new Set(
    overrides.filter(o => o.action === 'exclude').map(o => `${o.area_id}::${o.item_key}`)
  );

  const withExclusions = areas.map(area => ({
    ...area,
    // Core items are never removable, even if an exclude row somehow exists.
    items: area.items.filter(it => it.core || !excluded.has(`${area.id}::${it.key}`)),
  }));

  // Custom additions unique to this property.
  for (const o of overrides.filter(x => x.action === 'include')) {
    const area = withExclusions.find(a => a.id === o.area_id);
    if (!area || !o.label) continue;
    if (area.items.some(it => it.key === o.item_key)) continue;
    area.items.push({
      key: o.item_key,
      label: o.label,
      kind: o.kind || 'photo',
      required: false, // property-specific extras never block submission
    });
  }

  // Drop any area left with nothing to do (e.g. a studio with no laundry).
  return withExclusions.filter(a => a.items.length > 0);
}

/** Flat progress helpers used by the guided flow. */
export function countItems(areas: ChecklistArea[]) {
  const photos = areas.reduce((n, a) => n + a.items.filter(i => i.kind === 'photo').length, 0);
  const checks = areas.reduce((n, a) => n + a.items.filter(i => i.kind === 'check').length, 0);
  return { photos, checks, total: photos + checks, areas: areas.length };
}
