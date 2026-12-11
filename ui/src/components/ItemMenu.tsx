// The item menu: `itemActions` for one work, as UI SDK menu parts inside a modal FocusScope, set
// beside the work it was opened from. Opened by X, `m` or right-click on any work (shelves and
// walls call `openItemMenu`); Back (B, Escape) closes it and focus returns to the work. It opens on
// the marks, watched first, so X then A marks a work; then everything else but what A already does
// on the work, Details first. The chosen action runs once the menu has closed, so a dialog it opens
// returns focus to the work too. `workKeys` gives a work the same Details and marks from anywhere:
// RT or `i`, `w`, `l`.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { create } from "zustand";
import { Glyph, type HintAction } from "@/components/Hints";
import { LovedIcon, WatchedIcon, WatchlistIcon } from "@/components/ui/state-icon";
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  createMenuController,
} from "@/components/ui/menu";
import type { WorkMark } from "@/focus/bridge";
import { FocusScope, useInputMode, type FocusItemOptions } from "@/focus/react";
import {
  facetsOf,
  itemActions,
  mainAction,
  reasonOf,
  runAction,
  runSelected,
  useActionContext,
  type Action,
  type ActionItem,
} from "@/lib/actions";
import { useQueryClient } from "@tanstack/react-query";
import * as api from "@/lib/api";
import { remPx, rems } from "@/lib/motion";
import { keys, useItemSources } from "@/lib/queries";
import { useNav } from "@/nav/stack";
import { useT } from "@/i18n";

/** How long the menu waits for the full record before it opens with the summary, in ms. */
const DETAIL_WAIT = 250;

/** Something the screen the menu was opened from can do, listed after the work's own actions. */
export interface MenuExtra {
  id: string;
  label: string;
  run: () => void;
}

interface ItemMenuState {
  item: ActionItem | null;
  anchor: HTMLElement | null;
  extra: MenuExtra[];
  open: boolean;
}

export const useItemMenu = create<ItemMenuState>()(() => ({ item: null, anchor: null, extra: [], open: false }));

/** Opens the item menu for `item`, beside `anchor` (default: what has focus), with the screen's `extra` choices. */
export function openItemMenu(item: ActionItem, anchor?: HTMLElement | null, extra: MenuExtra[] = []): void {
  if (useItemMenu.getState().open) return;
  const at = anchor ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useItemMenu.setState({ item, anchor: at, extra, open: true });
}

const EXTRA = "extra:";

type MarkRow = "watched" | "loved" | "watchlist";

/** Each mark's row: the action that puts it on, and the one that takes it off. */
const MARK_ROWS: [row: MarkRow, on: Action["id"], off: Action["id"]][] = [
  ["watched", "watched", "unwatched"],
  ["loved", "love", "unlove"],
  ["watchlist", "want", "unwant"],
];
const MARK_IDS = new Set<string>(MARK_ROWS.flatMap(([, on, off]) => [on, off]));
const MARK_LABELS = { watched: "cues.watched", loved: "cues.loved", watchlist: "cues.watchlist" } as const;
const MARK_ICONS: Record<MarkRow, ReactNode> = {
  watched: <WatchedIcon className="size-full" />,
  loved: <LovedIcon className="size-full" />,
  watchlist: <WatchlistIcon className="size-full" />,
};

/**
 * The marks a work's actions can turn over, each as it stands. A show partly seen offers both
 * Mark all as watched and Mark all as not watched: its row is unchecked and marks it all.
 */
function marksOf(actions: Action[]): { mark: MarkRow; run: Action; checked: boolean }[] {
  return MARK_ROWS.flatMap(([mark, on, off]) => {
    const put = actions.find((a) => a.id === on);
    const run = put ?? actions.find((a) => a.id === off);
    return run === undefined ? [] : [{ mark, run, checked: put === undefined }];
  });
}

/** The button or key that runs a row from anywhere, for the device in hand; nothing for the mouse. */
function MenuKey({ action }: { action: HintAction }) {
  const mode = useInputMode();
  if (mode === "pointer") return null;
  return (
    <span aria-hidden className="flex shrink-0 items-center">
      <Glyph action={action} mode={mode} />
    </span>
  );
}

/** Runs an action on a work through the mounted host's context, as the menu would. */
let hostRun: ((action: Action, item: ActionItem) => void) | null = null;

/**
 * A work's Details (RT, `i`) and its watched and loved marks (`w`, `l`) for its focus item: the
 * same actions the menu holds. `details: false` where the work's own screen is already open.
 */
export function workKeys(item: ActionItem, { details = true }: { details?: boolean } = {}): Pick<FocusItemOptions, "onDetails" | "onMark"> {
  const actions = itemActions(item);
  const open = details ? actions.find((a) => a.id === "details") : undefined;
  return {
    onDetails: open && (() => hostRun?.(open, item)),
    onMark: (mark: WorkMark) => {
      const row = marksOf(actions).find((m) => m.mark === mark);
      if (row !== undefined) hostRun?.(row.run, item);
    },
  };
}

/** Whether the menu is open from this element: its work stays lit under the menu. */
export function useMenuOpenOn(el: { current: HTMLElement | null }): boolean {
  return useItemMenu((s) => s.open && s.anchor !== null && s.anchor === el.current);
}

/** Whether the menu is open from the focus item with `key` (keys are unique on a screen). */
export function useMenuOpenOnKey(key: string): boolean {
  return useItemMenu((s) => s.open && s.anchor?.dataset.focusKey === key);
}

export interface ItemMenuProps {
  item: ActionItem;
  actions: Action[];
  /** The screen's own choices, after a hairline. */
  extra?: MenuExtra[];
  anchor: HTMLElement | null;
  open: boolean;
  /** The menu wants to close (Back, a press outside, or a choice). */
  onClose: () => void;
  onChoose: (choice: Action | MenuExtra) => void;
  /** Finished closing, focus returned. */
  onClosed?: () => void;
}

export function ItemMenu({ item, actions, extra = [], anchor, open, onClose, onChoose, onClosed }: ItemMenuProps) {
  const [menu] = useState(() => createMenuController());
  const latest = useRef({ onClose, actions, extra, onChoose });
  useLayoutEffect(() => {
    latest.current = { onClose, actions, extra, onChoose };
  });

  // Opened from code, the menu puts focus on its first item (rendered open, it would not). The
  // dialog around it mounts closed and opens on the next commit; the menu opens a frame later,
  // once the dialog is shown, since before that its items cannot take focus.
  const [dialogOpen, setDialogOpen] = useState(false);
  useEffect(() => {
    setDialogOpen(open);
    if (!open) menu.close();
  }, [open, menu]);
  useEffect(() => {
    if (!open || !dialogOpen) return;
    const frame = requestAnimationFrame(() => {
      void menu.open({ anchor: anchor ?? undefined }).then(() => latest.current.onClose());
    });
    return () => cancelAnimationFrame(frame);
  }, [open, dialogOpen, anchor, menu]);

  const t = useT();
  const title = facetsOf(item).title;
  const marks = marksOf(actions);
  const rest = actions.filter((a) => !MARK_IDS.has(a.id));
  // A checkbox's toggle may also arrive as an action; either way one choice is kept.
  const choose = (value: string) => {
    const { actions, extra, onChoose } = latest.current;
    const choice = value.startsWith(EXTRA) ? extra.find((x) => EXTRA + x.id === value) : actions.find((x) => x.id === value);
    if (choice !== undefined) onChoose(choice);
  };
  return (
    <FocusScope id="item-menu" modal open={dialogOpen} label={t("actions.menu", { title })} onBack={() => menu.close()} onClosed={onClosed} className="fixed inset-0 bg-transparent outline-none">
      <Menu
        controller={menu}
        loop={false}
        onAction={choose}
        onCheckedChange={(_checked, details) => choose(details.value)}
      >
        <MenuContent
          side="right"
          align="start"
          sideOffset={rems("--space-work-gap") * remPx()}
          collisionPadding={rems("--space-work-gap") * remPx()}
          finalFocus="none"
        >
          <MenuGroup>
            <MenuLabel>{title}</MenuLabel>
            {marks.map((m) => (
              <MenuCheckboxItem
                key={m.mark}
                value={m.run.id}
                checked={m.checked}
                closeOnSelect
                icon={MARK_ICONS[m.mark]}
                trail={m.mark === "watchlist" ? undefined : <MenuKey action={m.mark} />}
              >
                {t(MARK_LABELS[m.mark])}
              </MenuCheckboxItem>
            ))}
          </MenuGroup>
          {marks.length > 0 && rest.length > 0 && <MenuSeparator />}
          {rest.length > 0 && (
            <MenuGroup>
              {rest.map((x) => (
                <MenuItem
                  key={x.id}
                  value={x.id}
                  disabled={x.disabled !== undefined}
                  hint={x.disabled}
                  trail={x.id === "details" ? <MenuKey action="details" /> : undefined}
                >
                  {x.label}
                </MenuItem>
              ))}
            </MenuGroup>
          )}
          {extra.length > 0 && <MenuSeparator />}
          {extra.map((x) => (
            <MenuItem key={x.id} value={EXTRA + x.id}>
              {x.label}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
    </FocusScope>
  );
}

/** Mount once near the app's root: the one item menu, for every work. */
export function ItemMenuHost() {
  const { item, anchor, extra, open } = useItemMenu();
  const ctx = useActionContext();
  useLayoutEffect(() => {
    hostRun = (action, work) => runSelected(action, work, ctx);
    return () => {
      hostRun = null;
    };
  }, [ctx]);
  const client = useQueryClient();
  const chosen = useRef<Action | MenuExtra | null>(null);
  // The full record says more ("Resume from 1:04:12", "Play S2 E4"). It is a local read, so the
  // menu waits a moment for it; its actions are then fixed while it is open, never swapped under focus.
  const [subject, setSubject] = useState<ActionItem | null>(null);
  useEffect(() => {
    if (!open || item === null) return;
    if ("item" in item) {
      setSubject(item);
      return;
    }
    let done = false;
    const settle = (s: ActionItem) => {
      if (done) return;
      done = true;
      setSubject(s);
    };
    const timer = setTimeout(() => settle(item), DETAIL_WAIT);
    client
      .fetchQuery({ queryKey: keys.item(item.id), queryFn: () => api.item(item.id) })
      .then((d) => settle(d), () => settle(item));
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, [open, item, client]);

  // A play that cannot run names the drive it waits for, once the full record says.
  const drive = useItemSources(subject !== null && "item" in subject ? subject : undefined).find((s) => !s.online)?.path;
  // Details of the work whose own screen this is would open the same screen again.
  const here = useNav((s) => s.current);
  if (item === null || subject === null) return null;
  const id = facetsOf(subject).id;
  const onItsScreen = (here.screen === "show" || here.screen === "details") && here.id === id;
  // What A does on the work is not repeated here.
  const main = mainAction(subject).id;
  const actions = itemActions(subject)
    .filter((a) => a.id !== main && !(a.id === "details" && onItsScreen))
    .map((a) => ({ ...a, disabled: reasonOf(a, drive) }));
  return (
    <ItemMenu
      key={id}
      item={subject}
      actions={actions}
      extra={extra}
      anchor={anchor}
      open={open}
      onClose={() => useItemMenu.setState({ open: false })}
      onChoose={(choice) => {
        chosen.current = choice;
      }}
      onClosed={() => {
        const choice = chosen.current;
        chosen.current = null;
        useItemMenu.setState({ item: null, anchor: null, extra: [] });
        setSubject(null);
        if (choice === null) return;
        if ("run" in choice) choice.run();
        else void runAction(choice, subject, ctx);
      }}
    />
  );
}
