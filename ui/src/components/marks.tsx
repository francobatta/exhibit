// The small marks Settings' boxes share: the check beside a name that is in place, and a drawn mark
// on a hairline plate for things without a brand of their own (another agent, mpv, ffmpeg, the download).

import type { ReactNode } from "react";

/** In place: a check in the label's colour, as tall as the name's lowercase. */
export function Check({ label }: { label: string }) {
  return (
    <svg role="img" aria-label={label} viewBox="0 0 24 24" className="size-[0.6em] shrink-0 text-label-dim" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 12.5l5 5L20 6.5" />
    </svg>
  );
}

/** A drawn mark (24-unit paths) in the label's colour on a hairline plate, the size of an app's mark. */
export function PlateMark({ children }: { children: ReactNode }) {
  return (
    <span className="grid size-full place-items-center rounded-(--app-mark-round) border border-line text-label-dim">
      <svg viewBox="0 0 24 24" className="size-[48%]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {children}
      </svg>
    </span>
  );
}
