// A work's room and its Details are one place. A mark on a work Exhibit holds no row for makes
// one, and the room turns into Details; taking off the last mark that held a work turns Details
// back into its room. The entry keeps its place in the stack, and focus stays on the cue it was on.

import { focusItem } from "@/focus/bridge";
import type { Id, WorkRef } from "@/lib/api";
import { useNav, type Route } from "./stack";

/** How many frames the new screen has to show the cue before focus gives up on it. */
const FRAMES = 30;

function turn(at: (route: Route) => boolean, to: Route): void {
  const nav = useNav.getState();
  const active = document.activeElement;
  const key = active instanceof HTMLElement ? active.dataset.focusKey : undefined;
  for (const e of nav.entries) if (at(e.route)) nav.setRoute(e.id, to);
  if (key === undefined) return;
  let left = FRAMES;
  const again = () => {
    if (!focusItem(key) && --left > 0) requestAnimationFrame(again);
  };
  requestAnimationFrame(again);
}

/** The room of `work` becomes the Details of its row `id`. */
export function turnIntoDetails(work: WorkRef, id: Id): void {
  turn(
    (r) => r.screen === "work" && r.kind === work.kind && r.tmdb_id === work.tmdb_id,
    { screen: "details", id },
  );
}

/** The Details of row `id`, which went, becomes the room of `work`. */
export function turnIntoRoom(id: Id, work: WorkRef): void {
  turn((r) => r.screen === "details" && r.id === id, { screen: "work", ...work });
}
