// A work hung on the wall: its poster (2:3) or its frame (16:9), or, with no artwork, a
// typographic poster. Unlit works sit dimmed; the focused one is at full brightness, slightly
// larger, with a pool of lamp light above and behind it and a lamp-white keyline. A work whose drive
// is away is grey; a film the owner does not have yet (on their watchlist) is only ever unlit, until
// focus lights it like any other. The light is one
// shared Motion element per `light` id, so it glides from work to work. Purely presentational: the
// shelf or grid around it owns focus and tells it `focused`.

import { motion } from "motion/react";
import { memo, useState } from "react";
import { t } from "@/i18n";
import { imageUrl, type ItemSummary } from "@/lib/api";
import { episodeLabel, facts, started, titleOf } from "@/lib/format";
import { focusSpring, numberToken } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { LovedIcon, WatchedIcon } from "./ui/state-icon";

export type WorkShape = "poster" | "wide";

export interface WorkProps {
  item: ItemSummary;
  shape: WorkShape;
  focused: boolean;
  /** Width in rem. Without it the work fills its container's width. */
  size?: number;
  /** The shared light's id; works sharing it pass one light between them. */
  light?: string;
  /** Marked as chosen, for walls that pick several. */
  selected?: boolean;
  /**
   * What a work with no artwork sets in place of its title, when the title already hangs beside
   * it (an episode's number on the show screen).
   */
  mark?: string;
}

/**
 * A work with no record of its own hung as one (a match candidate, a work found on TMDB): its
 * id is its place in its list, the rest as `over` says, else bare.
 */
export function looseWork(index: number, w: Pick<ItemSummary, "kind" | "title" | "year" | "poster"> & Partial<ItemSummary>): ItemSummary {
  return {
    season: null,
    episode: null,
    show_title: null,
    backdrop: null,
    runtime_min: null,
    width: null,
    height: null,
    hdr: null,
    watched: false,
    progress: null,
    loved: false,
    available: true,
    match_state: "matched",
    genres: [],
    path: null,
    in_library: true,
    ...w,
    id: index,
  };
}

/** A film on the owner's watchlist that they do not have: no file, so never offline either. */
const isWanted = (item: ItemSummary) => item.in_library === false;

/** How a work reads aloud and in its tooltip: "Taxi Driver, 1976, Watched, Loved". */
export function workLabel(item: ItemSummary): string {
  const place =
    item.kind === "episode" ? facts([item.show_title, episodeLabel(item.season, item.episode)]) : null;
  return facts([
    titleOf(item),
    place,
    item.year === null ? null : String(item.year),
    item.watched ? t("work.watched") : null,
    item.loved ? t("work.loved") : null,
    isWanted(item) ? t("activity.notInLibrary") : item.available ? null : t("work.offline"),
  ]);
}

/** Height over width: posters are 2:3, wide works 16:9. Shelves and walls size rows from it. */
export const ASPECT: Record<WorkShape, number> = { poster: 3 / 2, wide: 9 / 16 };
const RATIO: Record<WorkShape, string> = { poster: "aspect-[2/3]", wide: "aspect-video" };
/** The intrinsic size given to an <img>, so the browser reserves its box before it decodes. */
const IMAGE_WIDTH = 300;

function artwork(item: ItemSummary, shape: WorkShape): string | null {
  return shape === "poster" ? imageUrl(item.poster, "s") : imageUrl(item.backdrop);
}

function Typographic({ item, shape, mark }: { item: ItemSummary; shape: WorkShape; mark?: string }) {
  return (
    <div
      data-typographic
      className="absolute inset-0 flex items-end rounded-work bg-wall-raised p-[8cqi] ring-1 ring-line ring-inset"
    >
      <p
        className={cn(
          "text-left font-display font-poster text-label [font-stretch:var(--stretch-poster)] tracking-title",
          "[overflow-wrap:anywhere] text-pretty",
          mark !== undefined
            ? "text-[14cqi] leading-none"
            : shape === "poster"
              ? "text-[12cqi] leading-[1.02]"
              : "text-[7cqi] leading-[1.05]",
        )}
      >
        {mark ?? titleOf(item)}
      </p>
    </div>
  );
}

function Check() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden className="size-full">
      <path d="M4 8.4 6.8 11 12 5.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export const Work = memo(function Work({ item, shape, focused, size, light = "work-light", selected, mark }: WorkProps) {
  const src = artwork(item, shape);
  const [failed, setFailed] = useState<string | null>(null);
  const showArt = src !== null && failed !== src;
  const progress = started(item.watched, item.progress);
  const spring = focusSpring();
  const scale = numberToken("--work-focus-scale");
  const wanted = isWanted(item);
  const offline = !item.available && !wanted;

  return (
    <div
      data-work
      data-lit={focused ? "" : undefined}
      data-offline={offline ? "" : undefined}
      data-wanted={wanted ? "" : undefined}
      className="@container relative isolate"
      style={size === undefined ? undefined : { width: `${size}rem` }}
    >
      {focused && (
        <motion.div
          layoutId={`${light}-pool`}
          aria-hidden
          transition={spring}
          className="work-pool pointer-events-none absolute -inset-x-[40%] -top-[22%] bottom-[10%] -z-10"
        />
      )}
      <motion.div
        className={cn(
          "relative overflow-hidden rounded-work bg-wall-raised",
          "transition-[filter] duration-(--dur-screen) ease-out",
          RATIO[shape],
          // A chosen work stays lit, so a selection reads at a glance.
          offline ? (focused ? "grayscale" : "[filter:var(--offline)]") : focused || selected ? "" : "[filter:var(--work-dim)]",
        )}
        initial={false}
        animate={{ scale: focused ? scale : 1 }}
        transition={spring}
      >
        {showArt ? (
          <img
            src={src}
            alt=""
            width={IMAGE_WIDTH}
            height={Math.round(IMAGE_WIDTH * ASPECT[shape])}
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setFailed(src)}
            className="absolute inset-0 size-full object-cover"
          />
        ) : (
          <Typographic item={item} shape={shape} mark={mark} />
        )}
        {progress !== null && (
          <div className="absolute inset-x-[6cqi] bottom-[5cqi] h-[1.6cqi] overflow-hidden rounded-full bg-wall/70">
            <div data-progress className="h-full rounded-full bg-lamp" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        )}
        {(item.watched || item.loved) && (
          <div aria-hidden className="absolute top-[5cqi] right-[5cqi] flex gap-[2cqi]">
            {item.loved && (
              <span data-loved className="grid size-[10cqi] place-items-center rounded-full bg-wall/75 text-label-dim">
                <LovedIcon on className="size-[5.5cqi]" />
              </span>
            )}
            {item.watched && (
              <span data-watched className="grid size-[10cqi] place-items-center rounded-full bg-wall/75 text-label-dim">
                <WatchedIcon on className="size-[6cqi]" />
              </span>
            )}
          </div>
        )}
        {selected && (
          <div
            data-selected
            aria-hidden
            className="absolute top-[5cqi] left-[5cqi] size-[10cqi] rounded-full bg-lamp p-[1.5cqi] text-wall"
          >
            <Check />
          </div>
        )}
      </motion.div>
      {focused && (
        // Outside the poster so its clipping cannot hide the light on its way in; the inset frames the focused scale.
        <motion.div
          data-light
          layoutId={`${light}-key`}
          aria-hidden
          transition={spring}
          className="pointer-events-none absolute inset-(--work-focus-inset) rounded-work shadow-[inset_0_0_0_var(--hairline)_var(--lamp)]"
        />
      )}
    </div>
  );
});
