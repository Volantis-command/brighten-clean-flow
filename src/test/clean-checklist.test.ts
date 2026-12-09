import { describe, it, expect } from 'vitest';
import { buildChecklist, cushionsLabel, RETIRED_LABELS } from '@/lib/cleanChecklist';

const house = { bedrooms: 2, bathrooms: 2, has_outdoor_area: true };

describe('cleanChecklist (9 Dec streamline)', () => {
  it('starts with TVs & Remotes', () => {
    const areas = buildChecklist(house, 'Turnover Clean');
    expect(areas[0].id).toBe('tv');
    expect(areas[0].items.map(i => i.key)).toEqual(['tv_on', 'tv_2', 'remotes']);
  });

  it('keeps only the questions a photo cannot answer', () => {
    const checks = buildChecklist(house, 'Turnover Clean')
      .flatMap(a => a.items.filter(i => i.kind === 'check').map(i => `${a.id}.${i.key}`));
    expect(checks.sort()).toEqual(['final.left_behind', 'final.locked_off', 'final.rubbish_out', 'outdoor.cushions_long_gap']);
  });

  it('applies the label and item changes', () => {
    const areas = buildChecklist(house, 'Turnover Clean');
    const find = (area: string, key: string) => areas.find(a => a.id === area)?.items.find(i => i.key === key);
    expect(find('kitchen', 'bin_liner')?.kind).toBe('photo');
    expect(find('bathroom_1', 'mirror')).toBeUndefined();
    expect(find('bathroom_1', 'towels')?.label).toMatch(/Hand towels and face washers/);
    expect(find('laundry', 'dryer')).toBeUndefined();
    expect(find('laundry', 'dryer_filter')?.label).toMatch(/lint filter.*vacuum/i);
    expect(find('final', 'keys')?.kind).toBe('photo');
  });

  it('never uses an em dash in a label', () => {
    const labels = buildChecklist(house, 'Turnover Clean', [], { bookingsSynced: true })
      .flatMap(a => [a.title, a.blurb ?? '', ...a.items.map(i => i.label)]);
    expect(labels.filter(l => l.includes('—'))).toEqual([]);
    expect(Object.values(RETIRED_LABELS).filter(l => l.includes('—'))).toEqual([]);
  });

  it('drops the cushions question with no outdoor area', () => {
    const areas = buildChecklist({ bedrooms: 1, bathrooms: 1 }, 'Turnover Clean');
    expect(areas.some(a => a.id === 'outdoor')).toBe(false);
  });
});

describe('cushionsLabel', () => {
  it('brings cushions in when the next guests are more than 2 days away', () => {
    expect(cushionsLabel({ cleanDate: '2026-12-13', nextCheckinDate: '2026-12-17' })).toMatch(/in 4 days.*Bring the outdoor cushions inside/);
  });
  it('leaves them out at exactly 2 days', () => {
    expect(cushionsLabel({ cleanDate: '2026-12-10', nextCheckinDate: '2026-12-12' })).toMatch(/in 2 days.*Leave the outdoor cushions out/);
  });
  it('leaves them out for a same-day turnover', () => {
    expect(cushionsLabel({ cleanDate: '2026-12-11', nextCheckinDate: '2026-12-11' })).toMatch(/today.*Leave/);
  });
  it('brings them in when the sync found no next booking', () => {
    expect(cushionsLabel({ cleanDate: '2026-12-11', nextCheckinDate: null, bookingsSynced: true })).toMatch(/No next booking yet/);
  });
  it('asks the cleaner when the booking is unknown', () => {
    expect(cushionsLabel({})).toMatch(/more than 2 days away\?/);
  });
});
