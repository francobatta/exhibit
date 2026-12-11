// Home: what is under way, what a curator put forward, and the plain shelves. Exhibit chooses
// nothing itself; an agent arranges Home through the MCP server. The hero opens on the work in
// the spotlight, with focus on its Play: the curator's headline and line of why stand above the
// placard and go once the owner looks elsewhere. With nothing in the spotlight it opens on what is
// under way, else on what came in last, and no line stands there. Exhibitions hang after Continue
// watching; on one, the same line is the work's wall label: the exhibition's title and the
// curator's note on it, and its wall text opens its shelf. Beside Play, when the work would end.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ErrorState, Loading } from "@/components/states";
import { useT } from "@/i18n";
import { hasActivity, hasReception } from "@/lib/actions";
import { plain, type Exhibition, type ItemSummary, type Shelf } from "@/lib/api";
import { remPx, rems } from "@/lib/motion";
import { useExhibitions, useJobStatus, useRows, useServices, useSpotlight, useStatus } from "@/lib/queries";
import { NothingToShow, Stage, type Row } from "./Spotlight";

/** Home's own shelves, in order, each shown only when it holds a film or show. The watchlist only while a service brings the owner's activity in. */
const SHELVES = [
  { key: "continue", shelf: "continue_watching", limit: 20, title: "home.continueWatching" },
  { key: "watchlist", shelf: "watchlist", limit: 30, title: "activity.shelf", activity: true },
  { key: "recent", shelf: "recently_added", limit: 30, title: "home.recentlyAdded" },
  { key: "loved", shelf: "loved", limit: 30, title: "home.loved" },
] as const satisfies Array<{ key: string; shelf: Shelf; limit: number; title: string; activity?: boolean }>;

/** What Home shows: films and shows, and a show's episodes on Continue watching; never Other, and only what the owner has. */
function onHome(item: ItemSummary, key: string): boolean {
  if (key === "continue") return item.kind !== "other";
  return (item.kind === "movie" || item.kind === "show") && item.in_library;
}

export function Home() {
  const t = useT();
  const clock = useClock();
  const services = useServices();
  const activity = hasActivity(services.data);
  const queries = useRows(SHELVES.map((s) => ({ shelf: s.shelf, limit: s.limit })));
  const exhibitions = useExhibitions();
  const spotlight = useSpotlight();
  const job = useJobStatus();
  const status = useStatus().data;

  if (services.isPending || exhibitions.isPending || spotlight.isPending || queries.some((q) => q.isPending)) return <Loading />;
  const failed = queries.find((q) => q.isError);
  if (failed) {
    return (
      <ErrorState
        message={plain(failed.error)}
        hint={t("common.libraryReadFailed")}
        action={{ label: t("common.tryAgain"), onAction: () => queries.forEach((q) => void q.refetch()) }}
      />
    );
  }
  const rows: Row[] = SHELVES.filter((s) => !("activity" in s) || activity)
    .map((s) => ({
      key: s.key,
      title: t(s.title),
      items: (queries[SHELVES.indexOf(s)]!.data ?? []).filter((w) => onHome(w, s.key)),
    }))
    .filter((r) => r.items.length > 0);
  // Exhibitions hang after what is under way: a curator's shows, each with its wall text and a
  // note under every work. One that has lost its works (gone from the library) does not hang.
  const hung = (exhibitions.data ?? []).filter((e) => e.works.length > 0).map(exhibitionRow);
  rows.splice(rows[0]?.key === "continue" ? 1 : 0, 0, ...hung);
  if (rows.length === 0) return <NothingToShow job={job} status={status} />;

  // A spotlight whose time passes while Home is open stops speaking; the hero keeps its work.
  const lit = spotlight.data ?? null;
  const standing = lit !== null && (lit.until === null || lit.until * 1000 > clock);
  const first = lit?.item ?? rows[0]!.items[0]!;

  return (
    <Stage
      rows={rows}
      verdicts={activity || hasReception(services.data)}
      first={first}
      onCues
      clock={clock}
      head={(shown, shelf) => {
        // Until a shelf has had focus the hero shows the spotlight, even when an exhibition in
        // view also holds its work.
        const hung = shelf === null ? undefined : (exhibitions.data ?? []).find((e) => `exhibition-${e.id}` === shelf);
        const note = hung?.works.find((w) => w.item.id === shown.id)?.note;
        if (hung !== undefined && note) return <Label name={hung.title} why={note} shown />;
        if (lit === null) return null;
        return <Label name={lit.headline} why={lit.note} shown={standing && shown.id === lit.item.id} />;
      }}
    />
  );
}

function exhibitionRow(e: Exhibition): Row {
  return {
    key: `exhibition-${e.id}`,
    title: e.title,
    wall: e.wall_text,
    wallBy: e.curator,
    items: e.works.map((w) => w.item),
  };
}

/**
 * A name and a line of why above the placard: the curator's headline and why the work was put
 * forward, or an exhibition and the curator's note on the work. It stands out of the placard's
 * flow; a title that leaves no room under the bar goes without it rather than run into the bar.
 */
function Label({ name, why, shown }: { name: string; why: string; shown: boolean }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    // Where it stands in the layout, untouched by a screen's entering transform; it must clear
    // the bar's tallest control, the search field, which stands in the middle of the bar.
    const check = () => {
      let top = 0;
      for (let e: HTMLElement | null = el; e !== null; e = e.offsetParent as HTMLElement | null) top += e.offsetTop;
      const clear = (rems("--bar-height") + rems("--bar-field-height")) / 2 + rems("--home-greeting-clear");
      setFits(top >= clear * remPx());
    };
    check();
    // The placard grows with its title (a font arriving, a new size of window).
    const observer = new ResizeObserver(check);
    if (el.parentElement?.parentElement) observer.observe(el.parentElement.parentElement);
    return () => observer.disconnect();
  }, []);
  return (
    <p
      ref={ref}
      data-curator-label
      data-shown={shown && fits}
      className="flex items-baseline gap-6 transition-opacity duration-(--dur-greeting) data-[shown=false]:opacity-0"
    >
      <span className="shrink-0 font-display text-title font-title tracking-title text-label">{name}</span>
      {why && <span className="font-reading text-lead text-label-soft">{why}</span>}
    </p>
  );
}

/** Now, in ms, kept to the minute. */
function useClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // Tick on the minute, then every minute.
    let timer = setTimeout(function tick() {
      setNow(Date.now());
      timer = setTimeout(tick, 60_000 - (Date.now() % 60_000));
    }, 60_000 - (Date.now() % 60_000));
    return () => clearTimeout(timer);
  }, []);
  return now;
}
