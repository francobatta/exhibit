// Everything Exhibit tells the owner goes through here, and shows the same way: as a placard at the
// foot of the rail for a few seconds (a toast), and, when it must not be missed, in the notices
// tray until it is dealt with. Three kinds, one shape:
// - a note (`notify`) passes: "Copied".
// - a problem (`notify.problem`) passes too, and stays in the tray until dismissed, so one missed
//   across the room is not lost.
// - what the library holds (no player, a drive away, a failed sync, files to review) stands in the
//   tray until its cause is fixed, and is told once as it arrives (components/Notices).

import { toast } from "@ui-sdk/react/toast";
import { create } from "zustand";

export interface NoticeAction {
  label: string;
  run: () => void;
}

export interface Notice {
  /** The same id updates a notice in place rather than telling it twice. */
  id: string;
  title: string;
  body?: string;
  action?: NoticeAction;
  /** A problem goes wrong for the owner; a note only tells them something. */
  problem?: boolean;
  /** The library holds it until its cause is fixed; otherwise the owner dismisses it. */
  standing?: boolean;
  /** The owner has opened the tray since it arrived or grew. */
  seen?: boolean;
}

const SHOWN_MS = 4000;
/** A problem stays up longer: it asks for something. */
const PROBLEM_MS = 8000;

type Told = string | Omit<Notice, "id"> & { id?: string };

const shape = (told: Told): Notice => {
  const n = typeof told === "string" ? { title: told } : told;
  // A message already showing is updated in place, so pressing an unavailable Play three times says it once.
  return { ...n, id: n.id ?? n.title };
};

/** Shows a notice as a toast, lit while it lasts. */
export function show(n: Notice): void {
  toast({
    id: n.id,
    title: n.title,
    description: n.body,
    type: n.problem ? "error" : undefined,
    duration: n.problem ? PROBLEM_MS : SHOWN_MS,
    action: n.action && { label: n.action.label, onAction: () => n.action!.run() },
  });
}

interface Kept {
  problems: Notice[];
}

/** The problems told this session, newest first, until the owner dismisses them. */
export const useKept = create<Kept>()(() => ({ problems: [] }));

/** Tells the owner something in passing. */
export function notify(told: Told): void {
  show(shape(told));
}

/** Tells the owner something went wrong, and keeps it in the tray until dismissed. */
notify.problem = (told: Told): void => {
  const n = { ...shape(told), problem: true, seen: false };
  useKept.setState((s) => ({ problems: [n, ...s.problems.filter((p) => p.id !== n.id)] }));
  show(n);
};

/** The owner is done with a kept problem. */
export function dismiss(id: string): void {
  toast.dismiss(id);
  useKept.setState((s) => ({ problems: s.problems.filter((p) => p.id !== id) }));
}

/** The owner has opened the tray: the kept problems are no longer new. */
export function seeKept(): void {
  useKept.setState((s) => ({ problems: s.problems.map((p) => (p.seen ? p : { ...p, seen: true })) }));
}
