// The library's folders as a gallery of tiles, in Settings and on first run. Each tile carries the
// folder's drive as its mark, the folder's own name large, where it sits beneath, and what Exhibit
// found in it; a drive that is not connected greys its tile and says so. A tile is one control: A
// (Enter, a click) opens what can be done to it (scan it again, remove it). Many folders never
// make a long list: the first few show, and one more control shows the rest.

import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { ChoiceMenu } from "@/components/ChoiceMenu";
import { confirm } from "@/components/Dialog";
import { Lamp } from "@/components/Lamp";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/ui/collapsible";
import { notify } from "@/lib/notices";
import { FocusGroup, useFocusItem } from "@/focus/react";
import { useT } from "@/i18n";
import * as api from "@/lib/api";
import { plain, type Source } from "@/lib/api";
import { listed } from "@/lib/format";
import { keys } from "@/lib/queries";
import { cn } from "@/lib/utils";

/** How many tiles show before the rest wait behind "Show all". */
export const FOLDERS_SHOWN = 6;

/** A folder's path in three parts: its drive ("D:", or a network share), its own name, and the folders between. */
export function folderParts(path: string): { drive: string; name: string; within: string } {
  const parts = path.split(/[\\/]+/).filter((p) => p !== "");
  const share = path.startsWith("\\\\") || path.startsWith("//");
  const drive = share ? `\\\\${parts[0] ?? ""}` : (parts[0] ?? path);
  const name = parts.length > 1 ? (parts[parts.length - 1] ?? drive) : drive;
  const between = parts.slice(1, -1);
  // A deep folder keeps its drive and the two folders nearest it.
  const shown = between.length > 3 ? ["…", ...between.slice(-2)] : between;
  return { drive, name, within: shown.length === 0 ? `${drive}\\` : [drive, ...shown].join("\\") };
}

export function Folders({ id, sources }: { id: string; sources: Source[] }) {
  const t = useT();
  const client = useQueryClient();
  // The menu stays mounted once opened, so a choice runs after it has closed and focus is back on the tile.
  const [menu, setMenu] = useState<{ source: Source; anchor: HTMLElement | null } | null>(null);
  const changed = () => void client.invalidateQueries({ queryKey: keys.library });

  const remove = async (source: Source) => {
    const go = await confirm({ title: t("settings.removeTitle"), body: t("settings.removeBody"), confirm: t("common.remove") });
    if (go) await api.removeSource(source.id).then(changed, (e: unknown) => notify.problem(plain(e)));
  };
  const choices = (source: Source) => [
    { id: "scan", label: t("folders.scan"), run: () => void api.refresh(source.id).catch((e: unknown) => notify.problem(plain(e))) },
    { id: "remove", label: t("folders.remove"), run: () => void remove(source) },
  ];

  const tile = (s: Source) => <Tile key={s.id} source={s} focusKey={`${id}:${s.id}`} onOpen={(anchor) => setMenu({ source: s, anchor })} />;
  const first = sources.slice(0, FOLDERS_SHOWN);
  const rest = sources.slice(FOLDERS_SHOWN);
  const grid = "grid grid-cols-1 gap-4 @[48rem]:grid-cols-2";

  return (
    <FocusGroup id={id} orientation="spatial" aria-label={t("settings.folders")} className="@container flex flex-col gap-4">
      <div className={grid}>{first.map(tile)}</div>
      {rest.length > 0 && (
        <Collapsible>
          <CollapsiblePanel className={grid}>{rest.map(tile)}</CollapsiblePanel>
          <MoreTrigger focusKey={`${id}:more`} count={sources.length} />
        </Collapsible>
      )}
      {menu && (
        <ChoiceMenu
          title={folderParts(menu.source.path).name}
          choices={choices(menu.source)}
          anchor={menu.anchor}
          onClose={() => setMenu({ source: menu.source, anchor: null })}
        />
      )}
    </FocusGroup>
  );
}

/** What a folder holds, in a sentence: "12 films, 1 show and 3 other videos." */
function holdsLine(s: Source, t: ReturnType<typeof useT>): string {
  const h = s.holds ?? { films: 0, shows: 0, other: 0, review: 0 };
  const parts = [
    h.films > 0 ? t("folders.films", { count: h.films }) : null,
    h.shows > 0 ? t("folders.shows", { count: h.shows }) : null,
    h.other > 0 ? t("folders.other", { count: h.other }) : null,
  ].filter((p): p is string => p !== null);
  return parts.length === 0 ? t("folders.empty") : listed(parts);
}

function Tile({ source, focusKey, onOpen }: { source: Source; focusKey: string; onOpen: (anchor: HTMLElement) => void }) {
  const t = useT();
  const { drive, name, within } = folderParts(source.path);
  const el = useRef<HTMLButtonElement | null>(null);
  const { ref, props, focused } = useFocusItem<HTMLButtonElement>({
    key: focusKey,
    onSelect: () => el.current && onOpen(el.current),
    onMenu: onOpen,
  });
  const review = source.holds?.review ?? 0;
  return (
    <button
      ref={(node) => {
        el.current = node;
        return ref(node);
      }}
      {...props}
      type="button"
      data-online={source.online || undefined}
      aria-haspopup="menu"
      aria-label={`${name}, ${within}`}
      className={cn(
        "group flex min-w-0 items-center gap-6 rounded-control border border-line px-6 py-5 text-left outline-none",
        "transition-[border-color,background-color] hover:border-label-dim focus:border-lamp focus:bg-lamp/5",
      )}
    >
      <DriveMark drive={drive} online={source.online} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className={cn("relative self-start truncate pb-1 font-display text-heading font-title tracking-title", source.online ? "text-label" : "text-label-dim")}>
          {name}
          {focused && <Lamp />}
        </span>
        <span className="truncate font-display text-caption text-label-faint">{within}</span>
        <span className={cn("font-reading text-(length:--fact-text) leading-reading", source.online ? "text-label-dim" : "text-label")}>
          {source.online ? holdsLine(source, t) : t("folders.offline")}
          {source.online && review > 0 && <Aside>{t("folders.review", { count: review })}</Aside>}
        </span>
      </span>
    </button>
  );
}

function Aside({ children }: { children: ReactNode }) {
  return <span className="block text-label">{children}</span>;
}

/** The drive, as a folder's mark: its letter set large on a plate, dark when the drive is away. */
function DriveMark({ drive, online }: { drive: string; online: boolean }) {
  const letter = /^[a-z]:$/i.test(drive) ? drive.toUpperCase() : "\\\\";
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-(--app-mark) shrink-0 place-items-center rounded-(--app-mark-round) border font-display text-title font-title tracking-title",
        online ? "border-label-faint text-label" : "border-line text-label-faint",
      )}
    >
      {letter}
    </span>
  );
}

/** Shows the folders past the first few, or hides them again. */
function MoreTrigger({ focusKey, count }: { focusKey: string; count: number }) {
  const t = useT();
  const { ref, props, focused } = useFocusItem<HTMLButtonElement>({ key: focusKey });
  return (
    <CollapsibleTrigger
      ref={ref}
      {...props}
      className="group relative mt-4 self-start font-display text-lead font-ui text-label-dim outline-none hover:text-label focus:text-label"
    >
      <span className="group-aria-expanded:hidden">{t("folders.showAll", { count })}</span>
      <span className="hidden group-aria-expanded:inline">{t("folders.showFewer")}</span>
      {focused && <Lamp />}
    </CollapsibleTrigger>
  );
}
