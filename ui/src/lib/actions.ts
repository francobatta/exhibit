// The one list of what can be done to a work. The item menu, the details screen and the wall's
// panel all show `itemActions(item)` and run the chosen one through `runAction`, so a label or a
// rule changes in one place.

import { useMemo } from "react";
import { t } from "@/i18n";
import { confirm, type ConfirmRequest } from "@/components/Dialog";
import { openMatchPicker } from "@/components/MatchPicker";
import { notify } from "@/lib/notices";
import { leaveAsk, useNav } from "@/nav/stack";
import { plain, type Id, type ItemDetail, type ItemSummary, type ServiceView, type WorkRef } from "./api";
import { clock, episodeLabel, titleOf } from "./format";
import { usePlayback } from "./playback";
import { useMoveToOther, useOfflineDrive, useSetLoved, useSetWanted, useSetWatched } from "./queries";

export type ActionId =
  | "play"
  | "resume"
  | "restart"
  | "watched"
  | "unwatched"
  | "love"
  | "unlove"
  | "want"
  | "unwant"
  | "details"
  | "fix"
  | "other";

export interface Action {
  id: ActionId;
  label: string;
  /** Why it cannot run now; absent when it can. */
  disabled?: string;
  /** It cannot run because its drive is not connected; said naming the drive once that is known. */
  offline?: true;
}

export type ActionItem = ItemSummary | ItemDetail;

/** Why a work cannot play: its drive by the folder it holds, when known. */
export function offlineReason(drive: string | undefined): string {
  return drive === undefined ? t("actions.offline") : t("actions.offlineDrive", { drive });
}

/** Why `action` cannot run, a missing drive named by `drive`; undefined when it can. */
export function reasonOf(action: Pick<Action, "disabled" | "offline">, drive: string | undefined): string | undefined {
  return action.offline ? offlineReason(drive) : action.disabled;
}

const isDetail = (item: ActionItem): item is ItemDetail => "item" in item;

/** The fields every action needs, from either shape. */
export function facetsOf(item: ActionItem) {
  if (isDetail(item)) {
    const play = item.play;
    return {
      id: item.item.id,
      kind: item.item.kind,
      title: titleOf(item.item),
      available: item.available,
      loved: item.activity.loved,
      watched: item.activity.watched,
      inProgress: play !== null && !play.watched && play.position_s > 0,
      resumeAt: play !== null && play.position_s > 0 ? play.position_s : null,
      matchState: item.item.match_state,
      // Kept only because something holds it: the owner does not have it.
      wanted: !item.in_library && (item.item.kind === "movie" || item.item.kind === "show"),
      // On the watchlist by the owner's choice, else a service's, watched or not.
      listed: item.activity.want_choice ?? item.activity.watchlisted_by.length > 0,
      work: workOf(item),
      // A show the owner does not have has no episodes: it is watched or not as a whole.
      seen:
        item.children.length === 0
          ? seenOf(item.activity.watched, item.activity.watched)
          : seenOf(item.children.every((c) => c.watched), item.children.some((c) => c.watched || (c.progress ?? 0) > 0)),
    };
  }
  return {
    id: item.id,
    kind: item.kind,
    title: titleOf(item),
    available: item.available,
    loved: item.loved,
    watched: item.watched,
    inProgress: !item.watched && item.progress !== null && item.progress > 0,
    resumeAt: null,
    matchState: item.match_state,
    wanted: item.in_library === false,
    listed: null,
    work: null,
    seen: seenOf(item.watched, (item.progress ?? 0) > 0),
  };
}

/** The work on TMDB a record is of, when it is a matched film or show. */
export function workOf(d: ItemDetail): WorkRef | null {
  const { kind, tmdb_id } = d.item;
  return (kind === "movie" || kind === "show") && tmdb_id !== null ? { kind, tmdb_id } : null;
}

/** How much of a show or season has been watched: none of it, some, or all. */
function seenOf(all: boolean, any: boolean): "none" | "some" | "all" {
  return all ? "all" : any ? "some" : "none";
}

function playLabel(item: ActionItem): string {
  const { kind } = facetsOf(item);
  if (kind !== "show" && kind !== "season") return t("actions.play");
  const next = isDetail(item) ? item.next_episode : null;
  const label = next ? episodeLabel(next.season, next.episode) : "";
  return label ? t("actions.playEpisode", { episode: label }) : t("actions.playNext");
}

/**
 * What can be done to `item`, the main action first. A film the owner does not have (on their
 * watchlist) has nothing to play or send to Other: its Details come first.
 */
export function itemActions(item: ActionItem): Action[] {
  const f = facetsOf(item);
  const offline = f.available ? {} : { disabled: t("actions.offline"), offline: true as const };
  const list: Action[] = [];
  const container = f.kind === "show" || f.kind === "season";

  if (!f.wanted && !container && f.inProgress) {
    list.push({
      id: "resume",
      label: f.resumeAt !== null ? t("actions.resumeFrom", { time: clock(f.resumeAt) }) : t("actions.resume"),
      ...offline,
    });
    list.push({ id: "restart", label: t("actions.restart"), ...offline });
  } else if (!f.wanted) {
    list.push({ id: "play", label: playLabel(item), ...offline });
  }
  // A season is only ever seen on its show's screen, which is its details.
  if (f.kind !== "season") list.push({ id: "details", label: t("actions.details") });
  if (container) {
    if (f.seen !== "all") list.push({ id: "watched", label: t("actions.markAllWatched") });
    if (f.seen !== "none") list.push({ id: "unwatched", label: t("actions.markAllUnwatched") });
  } else {
    list.push(
      f.watched
        ? { id: "unwatched", label: t("actions.markUnwatched") }
        : { id: "watched", label: t("actions.markWatched") },
    );
  }
  list.push(f.loved ? { id: "unlove", label: t("actions.unlove") } : { id: "love", label: t("actions.love") });
  if (f.listed !== null) {
    list.push(f.listed ? { id: "unwant", label: t("actions.unwant") } : { id: "want", label: t("actions.want") });
  }
  if (f.kind === "movie" || f.kind === "show" || f.kind === "other") {
    list.push({ id: "fix", label: t("actions.fix") });
  }
  if ((f.kind === "movie" || f.kind === "show") && !f.wanted) list.push({ id: "other", label: t("actions.other") });
  return list;
}

/** What A does on a work: a show (or season) opens, as does a film the owner does not have; anything else plays or resumes. */
export function mainAction(item: ActionItem): Action {
  const actions = itemActions(item);
  const { kind } = facetsOf(item);
  const container = kind === "show" || kind === "season";
  return (container ? actions.find((a) => a.id === "details") : undefined) ?? actions[0]!;
}

/** Runs `action` on `item` as A does: one that cannot run says why, a missing drive by name. */
export function runSelected(action: Action, item: ActionItem, ctx: ActionContext): void {
  if (action.offline) ctx.failOffline(facetsOf(item).id);
  else if (action.disabled) ctx.fail(action.disabled);
  else void runAction(action, item, ctx);
}

/** What A does on `item`, for the hints: "Play", "Resume from 1:02:00", "Details". */
export const mainHint = (item: ActionItem): string => mainAction(item).label;

/** Runs A on `item`; one that cannot run says why. */
export function runMain(item: ActionItem, ctx: ActionContext): void {
  runSelected(mainAction(item), item, ctx);
}

/** What `runAction` needs from the app: the library mutations, navigation, two dialogs and a message. */
export interface ActionContext {
  play(v: { id: Id; resume: boolean }): Promise<unknown>;
  setWatched(v: { id: Id; watched: boolean }): Promise<unknown>;
  setLoved(v: { id: Id; loved: boolean }): Promise<unknown>;
  setWanted(v: { id: Id; on: boolean }): Promise<unknown>;
  moveToOther(v: { id: Id }): Promise<unknown>;
  /** Opens the details (or show) screen. */
  open(item: ActionItem): void;
  /** Opens the match picker. */
  fix(item: ActionItem): void;
  /** Asks before something that moves a work; resolves true to go ahead. */
  confirm(request: ConfirmRequest): Promise<boolean>;
  /** Says what went wrong, in plain words. */
  fail(message: string): void;
  /** Says that the work `id` cannot play, naming the drive it waits for. */
  failOffline(id: Id): void;
}

/** Runs `action` on `item`. Never throws: a failure goes to `ctx.fail`. */
export async function runAction(action: Action, item: ActionItem, ctx: ActionContext): Promise<void> {
  if (action.disabled) return;
  const f = facetsOf(item);
  const id = f.id;
  try {
    switch (action.id) {
      case "play":
      case "restart":
        await ctx.play({ id, resume: false });
        return;
      case "resume":
        await ctx.play({ id, resume: true });
        return;
      case "watched":
      case "unwatched":
        await ctx.setWatched({ id, watched: action.id === "watched" });
        return;
      case "love":
      case "unlove":
        await ctx.setLoved({ id, loved: action.id === "love" });
        return;
      case "want":
      case "unwant":
        await ctx.setWanted({ id, on: action.id === "want" });
        return;
      case "details":
        ctx.open(item);
        return;
      case "fix":
        ctx.fix(item);
        return;
      case "other": {
        const go = await ctx.confirm({
          title: t("actions.otherTitle", { title: f.title }),
          body: t("actions.otherBody"),
          confirm: t("actions.other"),
        });
        if (go) await ctx.moveToOther({ id });
        return;
      }
    }
  } catch (e) {
    ctx.fail(plain(e));
  }
}

/**
 * The app's `ActionContext`: the real mutations, the navigation stack (once Ask, if open, has
 * closed), the match picker, the confirm dialog, a toast (naming the drive a work waits for).
 */
export function useActionContext(): ActionContext {
  const start = usePlayback((s) => s.start);
  const watched = useSetWatched();
  const loved = useSetLoved();
  const wanted = useSetWanted();
  const other = useMoveToOther();
  const push = useNav((s) => s.push);
  const driveOf = useOfflineDrive();
  return useMemo(
    () => ({
      play: ({ id, resume }) => start(id, resume),
      setWatched: watched.mutateAsync,
      setLoved: loved.mutateAsync,
      setWanted: wanted.mutateAsync,
      moveToOther: other.mutateAsync,
      open: (item) => {
        const f = facetsOf(item);
        // A show the owner does not have has no seasons to show: its Details are its room.
        leaveAsk(() => push({ screen: f.kind === "show" && !f.wanted ? "show" : "details", id: f.id }));
      },
      fix: (item) => openMatchPicker(facetsOf(item).id),
      confirm,
      fail: (message) => notify.problem(message),
      failOffline: (id) => {
        void driveOf(id).then(
          (drive) => notify(offlineReason(drive)),
          () => notify(offlineReason(undefined)),
        );
      },
    }),
    [start, watched.mutateAsync, loved.mutateAsync, wanted.mutateAsync, other.mutateAsync, push, driveOf],
  );
}

/** Set up: a service that needs a name or a sign-in has one; a service that needs nothing is ready as it is. */
export function isConnected(s: ServiceView): boolean {
  const named = s.state.username !== null && s.state.username !== "";
  return named || !(s.needs.includes("username") || s.needs.includes("sign_in"));
}

const serving = (services: ServiceView[] | undefined, what: ServiceView["provides"][number]) =>
  (services ?? []).some((s) => s.state.enabled && s.provides.includes(what) && isConnected(s));

/** Whether the owner has a service that brings their activity in: switched on, providing it, with a name. */
export const hasActivity = (services: ServiceView[] | undefined) => serving(services, "activity");
/** Whether a service set up and switched on brings the public's scores. */
export const hasReception = (services: ServiceView[] | undefined) => serving(services, "reception");
/** Whether a service set up and switched on brings the awards. */
export const hasAwards = (services: ServiceView[] | undefined) => serving(services, "awards");
