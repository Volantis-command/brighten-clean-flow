// Owner cleans and back-to-back turnovers, drawn the same way on every
// calendar view (BJ, 14 Dec 2026: "it has to show up everywhere").
//
//   Owner clean   diagonal purple stripes across the whole booking. An owner
//                 arriving means the clean gets inspected, so it has to be
//                 the loudest thing on the card.
//   Back to back  red hazard bar down the right edge. Left is taken by the
//                 status border and the team split.
//
// A clean can be both: it gets the stripes and the bar.

import type { CSSProperties } from 'react';

type Flagged = { is_back_to_back?: boolean | null; is_owner_stay?: boolean | null; status?: string | null };

export function turnoverFlags(job: Flagged) {
  const live = job.status !== 'cancelled';
  return {
    ownerStay: live && job.is_owner_stay === true,
    backToBack: live && job.is_back_to_back === true,
  };
}

export const OWNER_LABEL = 'Owner clean - owner arriving, gets inspected';
export const B2B_LABEL = 'Back to back - guest checks in the same day';

/** Diagonal stripes for a coloured calendar block. */
export const OWNER_STRIPES = 'repeating-linear-gradient(135deg, rgba(88,28,135,0.42) 0 4px, transparent 4px 13px)';
/** Fainter version for a white or dark card, where full strength drowns the text. */
export const OWNER_STRIPES_SOFT = 'repeating-linear-gradient(135deg, rgba(147,51,234,0.16) 0 6px, transparent 6px 16px)';
export const B2B_BAR = 'repeating-linear-gradient(135deg, #FF2D55 0 6px, #B3001F 6px 12px)';

/** Stripes across the whole block. Sits under the text, over the colour. */
export function OwnerOverlay({ soft = false }: { soft?: boolean }) {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 z-0"
      style={{ background: soft ? OWNER_STRIPES_SOFT : OWNER_STRIPES }}
    />
  );
}

/** Red bar down the right edge. */
export function BackToBackBar({ width = 7 }: { width?: number }) {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-y-0 right-0 z-20"
      style={{ width, background: B2B_BAR }}
    />
  );
}

/** Both marks for a positioned block. Render first inside the block. */
export function TurnoverMarks({ job, soft = false, barWidth }: { job: Flagged; soft?: boolean; barWidth?: number }) {
  const { ownerStay, backToBack } = turnoverFlags(job);
  return (
    <>
      {ownerStay && <OwnerOverlay soft={soft} />}
      {backToBack && <BackToBackBar width={barWidth} />}
    </>
  );
}

/** Text pills for list views, where a stripe alone is easy to miss. */
export function TurnoverChips({ job, className = '' }: { job: Flagged; className?: string }) {
  const { ownerStay, backToBack } = turnoverFlags(job);
  if (!ownerStay && !backToBack) return null;
  return (
    <span className={`inline-flex flex-wrap items-center gap-1 ${className}`}>
      {ownerStay && (
        <span title={OWNER_LABEL} className="rounded-full bg-purple-700 px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-white">
          Owner clean
        </span>
      )}
      {backToBack && (
        <span title={B2B_LABEL} className="rounded-full bg-[#D1002A] px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-white">
          Back to back
        </span>
      )}
    </span>
  );
}

/** Inline style for a small month-view pill. */
export function turnoverPillStyle(job: Flagged): CSSProperties {
  const { ownerStay, backToBack } = turnoverFlags(job);
  const style: CSSProperties = {};
  if (ownerStay) style.backgroundImage = OWNER_STRIPES_SOFT.replace('0.16', '0.35');
  if (backToBack) style.borderRight = '3px solid #D1002A';
  return style;
}
