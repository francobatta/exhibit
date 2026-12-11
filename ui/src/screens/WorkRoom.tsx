// The room of a work Exhibit holds no row for: one found on TMDB from Ask, or one whose last hold
// was just taken off. It is Details' first movement, unlit in the same way: the backdrop, the
// placard in full, who made it and who is in it, a line saying it is not in the library, and the
// heart, the eye and the ribbon. Nothing to play. A mark makes a row, and the room turns into
// Details under the same cue (nav/turn); a work that has a row already opens there at once.

import { useEffect, useState } from "react";
import { useScreenBackdrop } from "@/components/Backdrop";
import { WorkCues } from "@/components/Cues";
import { Placard } from "@/components/Placard";
import { ErrorState, Loading } from "@/components/states";
import { notify } from "@/lib/notices";
import { useT } from "@/i18n";
import { plain, type Item, type Mark, type WorkRef, type WorkView } from "@/lib/api";
import { facts } from "@/lib/format";
import { useMarkWork, useWorkView } from "@/lib/queries";
import { useNav } from "@/nav/stack";
import { turnIntoDetails } from "@/nav/turn";
import { castLine, crewLine } from "./Details";

export function WorkRoom({ work }: { work: WorkRef }) {
  const t = useT();
  const query = useWorkView(work.kind, work.tmdb_id);
  // Only a fresh answer counts: a remembered one may name a row that has just gone.
  const row = query.isFetching ? null : (query.data?.id ?? null);
  useEffect(() => {
    if (row !== null) turnIntoDetails(work, row);
  }, [row, work.kind, work.tmdb_id]);
  if (query.isPending || row !== null || (query.isFetching && query.data?.id !== null)) return <Loading />;
  if (query.isError) {
    return (
      <ErrorState
        message={plain(query.error)}
        hint={t("work.lookupFailed")}
        action={{ label: t("common.goBack"), onAction: () => useNav.getState().back() }}
      />
    );
  }
  return <Room work={work} view={query.data} />;
}

/** The view as a record's item, for the placard. */
function asItem(v: WorkView): Item {
  return {
    id: -1,
    kind: v.kind,
    parent_id: null,
    title: v.title,
    year: v.year,
    season: null,
    episode: null,
    overview: v.overview,
    runtime_min: v.runtime_min,
    genres: v.genres,
    people: v.people,
    poster: v.poster,
    backdrop: v.backdrop,
    tmdb_id: v.tmdb_id,
    match_state: "matched",
    match_source: null,
    confidence: null,
    candidates: [],
    loved: false,
    added_at: 0,
  };
}

function Room({ work, view }: { work: WorkRef; view: WorkView }) {
  useScreenBackdrop(view.backdrop, view.poster);
  const mark = useMarkWork();
  // A mark shows at once; the room turns into Details once its row is read.
  const [pending, setPending] = useState<Partial<Record<Mark, boolean>>>({});
  const marks = { loved: pending.love ?? false, watched: pending.watched ?? view.watched, listed: pending.want ?? view.on_watchlist };
  const onMark = (which: Mark, on: boolean) => {
    setPending({ ...pending, [which]: on });
    mark(work, which, on).then(
      (id) => {
        if (id !== null) turnIntoDetails(work, id);
      },
      (e: unknown) => {
        setPending({});
        notify.problem(plain(e));
      },
    );
  };
  return (
    <div className="details absolute inset-0 overflow-clip">
      <div aria-hidden className="details-shade pointer-events-none absolute inset-0" />
      {/* Details' first movement, to the line: a mark turns it into Details without a shift. */}
      <div className="details-scroller absolute inset-0 overflow-y-hidden">
        <section aria-label={view.title} className="flex h-[calc(100%-var(--details-peek))] flex-col justify-end px-edge pt-bar pb-(--details-foot)">
          <div className="flex max-w-measure-hero flex-col gap-5">
            <Placard
              item={asItem(view)}
              absent
              size="hero"
              full
              more={[facts(view.genres), crewLine(view.people), castLine(view.people)]}
            />
            <WorkCues id="details-cues" prefix="action" marks={marks} onMark={onMark} />
          </div>
        </section>
        {/* Where Details' second movement stands: the shade follows the scroll, and a scroller
            with nothing below would leave it dark. */}
        <div aria-hidden className="min-h-full" />
      </div>
    </div>
  );
}
