// A placard's row of cues, the same on Home's hero and on Details: the main action as a pill
// (play, resume; none for a work the owner does not have), Details where it leads somewhere new,
// then Loved and Watched as a heart and an eye that show their state, and on Details the
// watchlist as a ribbon. Commands come first, states
// after. Beside the row, one line in words for the cue the owner is on: why it cannot play, how
// much is left, what the heart or eye means.

import type { KeyboardEvent, ReactNode } from "react";
import { PlayGlyph, type Progress } from "@/components/ActionLine";
import { openItemMenu, workKeys } from "@/components/ItemMenu";
import { buttonVariants } from "@/components/ui/button";
import { LovedIcon, WatchedIcon, WatchlistIcon } from "@/components/ui/state-icon";
import { Toggle } from "@/components/ui/toggle";
import { useFocusState, type Dir } from "@/focus/bridge";
import { useT } from "@/i18n";
import { FocusGroup, useFocusItem, type FocusItemOptions } from "@/focus/react";
import {
  facetsOf,
  mainAction,
  reasonOf,
  runAction,
  runSelected,
  useActionContext,
  type Action,
  type ActionItem,
} from "@/lib/actions";
import type { Mark } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ToggleIcon } from "@ui-sdk/react/toggle";

export interface CuesProps {
  /** The focus group's id; its cues' focus keys are `<prefix>:main`, `:details`, `:love`, `:watched`. */
  id: string;
  prefix: string;
  item: ActionItem;
  /** The drive a play waits for, to name it. */
  drive: string | undefined;
  /** How far a started work has got, shown beside a Resume. */
  progress: Progress | null;
  /** Offer the main action; false for a film with no file, which has nothing to play. Default true. */
  play?: boolean;
  /** Offer Details (Home); on the details screen itself it is where the owner already is. */
  details?: boolean;
  /** A cue took focus, by its key. */
  onFocusCue?: (key: string) => void;
  onEdge?: (dir: Dir) => void;
  /** The screen opens on something else (Home's shelves); see FocusGroup `aside`. */
  aside?: boolean;
  /** When the work would end if the main action ran now ("Ends at 23:41"), said beside it (Home). */
  ends?: string | null;
}

/**
 * Left and Right stop at the row's ends. The nearest-item search would otherwise go on to a shelf
 * or a portrait lying below, within its reach to the side.
 */
function stayInRow(e: KeyboardEvent<HTMLDivElement>): void {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  const cues = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-focus-key]")];
  const end = e.key === "ArrowLeft" ? cues[0] : cues.at(-1);
  if (e.target === end) {
    e.preventDefault();
    e.stopPropagation();
  }
}

/** What the row says beside it, in words. */
function Said({ children }: { children: ReactNode }) {
  return <p className="cues-said min-w-0 font-display text-body text-label-dim">{children}</p>;
}

/** The part of the focused key after `prefix:` when it is one of this row's cues, else `rest`. */
function useCueOn(prefix: string, rest: string): string {
  const key = useFocusState((s) => s.key);
  return key?.startsWith(`${prefix}:`) ? key.slice(prefix.length + 1) : rest;
}

/** Where the owner stands with a work: what its heart, eye and ribbon show. */
interface Marks {
  loved: boolean;
  watched: boolean;
  /** On the watchlist; null where there is none (an episode, a season). */
  listed: boolean | null;
  /** A show or season: the eye marks all of it. */
  container?: boolean;
}

/** What the row says on the state cue `on`; undefined when `on` is not one. */
function markSaid(on: string, m: Marks, t: ReturnType<typeof useT>): string | undefined {
  if (on === "love") return m.loved ? t("cues.loved") : t("cues.love");
  if (on === "watched") return m.watched ? t("cues.watched") : m.container ? t("actions.markAllWatched") : t("actions.markWatched");
  if (on === "watchlist") return m.listed ? t("cues.listed") : t("cues.list");
  return undefined;
}

/** The heart, the eye and (for a film or show) the ribbon, each showing its state. */
/** RT or `i`, `w` and `l` on a cue act on its work, as on the work itself. */
type WorkKeys = Pick<FocusItemOptions, "onDetails" | "onMark">;

function StateCues({
  prefix,
  marks,
  onMark,
  onMenu,
  keys,
}: {
  prefix: string;
  marks: Marks;
  onMark: (mark: Mark, on: boolean) => void;
  onMenu?: (el: HTMLElement) => void;
  keys?: WorkKeys;
}) {
  const t = useT();
  return (
    <>
      <StateCue
        focusKey={`${prefix}:love`}
        label={t("cues.loved")}
        icon={<LovedIcon className="size-(--cue-icon)" />}
        hint={marks.loved ? t("cues.unlove") : t("cues.love")}
        pressed={marks.loved}
        onPressedChange={(p) => onMark("love", p)}
        onMenu={onMenu}
        keys={keys}
      />
      <StateCue
        focusKey={`${prefix}:watched`}
        label={t("cues.watched")}
        icon={<WatchedIcon className="size-(--cue-icon)" />}
        hint={marks.watched ? t("cues.unmark") : t("cues.mark")}
        pressed={marks.watched}
        onPressedChange={(p) => onMark("watched", p)}
        onMenu={onMenu}
        keys={keys}
      />
      {marks.listed !== null && (
        <StateCue
          focusKey={`${prefix}:watchlist`}
          label={t("cues.watchlist")}
          icon={<WatchlistIcon className="size-(--cue-icon)" />}
          hint={marks.listed ? t("cues.unlist") : t("cues.list")}
          pressed={marks.listed}
          onPressedChange={(p) => onMark("want", p)}
          onMenu={onMenu}
          keys={keys}
        />
      )}
    </>
  );
}

/**
 * The row: its cues, then what it says, keyed by `saidKey` so a new line comes in afresh. The
 * group spans the placard so it is what lies below the bar from anywhere over it.
 */
function CueRow({
  id,
  entry,
  said,
  saidKey,
  onFocusCue,
  onEdge,
  aside = false,
  children,
}: Pick<CuesProps, "id" | "onFocusCue" | "onEdge" | "aside"> & { entry: string | undefined; said: ReactNode; saidKey: string; children: ReactNode }) {
  const t = useT();
  return (
    <div data-line="action" className="min-h-(--cue-height)" onKeyDownCapture={stayInRow}>
      <FocusGroup
        id={id}
        orientation="horizontal"
        reveals
        aria-label={t("cues.actions")}
        onFocus={(e) => {
          const key = (e.target as HTMLElement).dataset.focusKey;
          if (key !== undefined) onFocusCue?.(key);
        }}
        entry={entry}
        onEdge={onEdge}
        aside={aside}
        className="flex w-full items-center gap-3"
      >
        {children}
        <div key={saidKey} className="ml-3 min-w-0">
          {said}
        </div>
      </FocusGroup>
    </div>
  );
}

/** Each mark's action, put on and taken off. */
const MARK_ACTIONS: Record<Mark, [on: Action["id"], off: Action["id"]]> = {
  love: ["love", "unlove"],
  watched: ["watched", "unwatched"],
  want: ["want", "unwant"],
};

export function Cues({ id, prefix, item, drive, progress, play = true, details = false, onFocusCue, onEdge, aside = false, ends = null }: CuesProps) {
  const t = useT();
  const ctx = useActionContext();
  const f = facetsOf(item);
  const main = mainAction(item);
  const container = f.kind === "show" || f.kind === "season";
  const marks: Marks = { loved: f.loved, watched: container ? f.seen === "all" : f.watched, listed: f.listed, container };
  const on = useCueOn(prefix, "main");
  const menu = (el: HTMLElement) => openItemMenu(item, el);
  // Details from a cue only where it leads somewhere new, as its pill.
  const keys = workKeys(item, { details });
  const run = (id: Action["id"]) => void runAction({ id, label: "" }, item, ctx);

  const marked = markSaid(on, marks, t);
  let said: ReactNode = null;
  if (marked !== undefined) said = <Said>{marked}</Said>;
  else if (on === "details" || !play) said = null;
  else if (main.disabled) said = <Said>{reasonOf(main, drive)}</Said>;
  else if (progress !== null && main.id === "resume") {
    said = (
      <div className="cues-said flex items-center gap-4 font-display text-body text-label-dim">
        <span aria-hidden className="relative h-(--cue-rule-weight) w-(--cue-rule) overflow-hidden rounded-full bg-(--cue-rule-track)">
          <span
            className="absolute inset-0 origin-left rounded-full bg-label"
            style={{ transform: `scaleX(${Math.min(1, Math.max(0, progress.done))})` }}
          />
        </span>
        <span>{progress.left}</span>
        {ends !== null && <span className="text-label-faint">{ends}</span>}
      </div>
    );
  } else if (ends !== null && (main.id === "play" || main.id === "resume")) said = <Said>{ends}</Said>;

  return (
    <CueRow
      id={id}
      // Arriving from elsewhere always lands on the main action, never on a heart or an eye that
      // the next A would change unseen; the pointer still goes where it points. With nothing to
      // play, the ribbon is what the record is for.
      entry={play ? `${prefix}:main` : f.listed !== null ? `${prefix}:watchlist` : undefined}
      said={said}
      saidKey={on + String(said !== null)}
      onFocusCue={onFocusCue}
      onEdge={onEdge}
      aside={aside}
    >
      {play && (
        <PillCue
          focusKey={`${prefix}:main`}
          label={main.id === "resume" ? t("actions.resume") : main.label}
          glyph={main.id === "play" || main.id === "resume" || main.id === "restart"}
          strong
          disabled={main.disabled !== undefined}
          onRun={() => runSelected(main, item, ctx)}
          onMenu={menu}
          keys={keys}
        />
      )}
      {details && main.id !== "details" && (
        <PillCue focusKey={`${prefix}:details`} label={t("actions.details")} onRun={() => run("details")} onMenu={menu} keys={keys} />
      )}
      <StateCues prefix={prefix} marks={marks} onMark={(mark, p) => run(MARK_ACTIONS[mark][p ? 0 : 1])} onMenu={menu} keys={keys} />
    </CueRow>
  );
}

/**
 * The cues of a work Exhibit holds no row for (its room): the heart, the eye and the ribbon, where
 * and as Details has them, so a mark that makes a row turns the room into Details under the same
 * cue.
 */
export function WorkCues({ id, prefix, marks, onMark }: { id: string; prefix: string; marks: Marks; onMark: (mark: Mark, on: boolean) => void }) {
  const t = useT();
  const on = useCueOn(prefix, "watchlist");
  return (
    <CueRow id={id} entry={`${prefix}:watchlist`} said={<Said>{markSaid(on, marks, t)}</Said>} saidKey={on}>
      <StateCues prefix={prefix} marks={marks} onMark={onMark} />
    </CueRow>
  );
}

function PillCue({
  focusKey,
  label,
  glyph = false,
  strong = false,
  disabled = false,
  onRun,
  onMenu,
  keys,
}: {
  focusKey: string;
  label: string;
  keys: WorkKeys;
  glyph?: boolean;
  /** The main action: label white even at rest. */
  strong?: boolean;
  /** It stays focusable, and A says why it cannot run. */
  disabled?: boolean;
  onRun: () => void;
  onMenu: (el: HTMLElement) => void;
}) {
  const { ref, props } = useFocusItem<HTMLButtonElement>({ key: focusKey, onSelect: onRun, onMenu, hint: label, ...keys });
  return (
    <button
      ref={ref}
      {...props}
      type="button"
      aria-disabled={disabled ? true : undefined}
      className={cn(buttonVariants({ variant: "cue", size: "cue" }), strong && "text-label")}
    >
      {glyph && <PlayGlyph />}
      {label}
    </button>
  );
}

function StateCue({
  focusKey,
  label,
  icon,
  hint,
  pressed,
  onPressedChange,
  onMenu,
  keys,
}: {
  focusKey: string;
  label: string;
  keys?: WorkKeys;
  icon: ReactNode;
  hint: string;
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  /** None in a work's room: a work with no row has no menu. */
  onMenu?: (el: HTMLElement) => void;
}) {
  const { ref, props } = useFocusItem<HTMLButtonElement>({ key: focusKey, onMenu, hint, ...keys });
  // The toggle presses itself on Enter and click; the focus item's click would run nothing.
  const { onClick: _click, ...focus } = props;
  return (
    <Toggle
      ref={ref}
      {...focus}
      aria-label={label}
      pressed={pressed}
      onPressedChange={onPressedChange}
      variant="cue"
      size="cue-icon"
      className="data-pressed:text-label"
    >
      <ToggleIcon>{icon}</ToggleIcon>
    </Toggle>
  );
}
