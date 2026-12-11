// Settings: one screen on the bare wall, in four rooms named down a rail. Library: the folders (a
// tile each, saying what it holds or that its drive is away, with Add folder and Scan all beside
// the group's name) and the tools (where each came from, or what is missing without it, and one
// download for both). Services: TMDB and each outside service, in a box of its own.
// AI agents: Claude, ChatGPT, any other agent, and the agent key. Display: language, dates, full
// screen and the intro. The rail holds only the rooms' names, and a room says no more than its
// controls need. Moving down the rail opens each room; Right or A goes in, Left comes back. The
// mouse only lights a name as it passes; a click opens the room.
// Opening it detects the tools again. Opened from the mpv error or Fix match, it lands on the
// control that fixes it.

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { useScreenBackdrop } from "@/components/Backdrop";
import { ChatApps } from "@/components/ChatApps";
import { FocusButton } from "@/components/FocusButton";
import { useBrowse } from "@/components/FolderBrowser";
import { Folders } from "@/components/Folders";
import { Lamp } from "@/components/Lamp";
import { PlateMark } from "@/components/marks";
import { SecretForm } from "@/components/SecretForm";
import { ServiceLine, Tmdb } from "@/components/Services";
import { Group, line, SwitchRow } from "@/components/SettingParts";
import { ToolBox } from "@/components/ToolBox";
import { useSetToolPath } from "@/components/ToolLines";
import { DownloadBox } from "@/components/ToolsDownload";
import { ErrorState, Loading } from "@/components/states";
import { Tabs, TabsList, TabsMarker, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { notify } from "@/lib/notices";
import { Toggle } from "@/components/ui/toggle";
import { focusItem, useFocusState } from "@/focus/bridge";
import { FocusGroup, FocusScope, useFocusItem, useInputMode } from "@/focus/react";
import {
  DATE_FORMATS,
  LANGUAGE_NAMES,
  LANGUAGES,
  currentDateFormat,
  language,
  setLocale,
  useT,
  type DateFormat,
  type Language,
} from "@/i18n";
import * as api from "@/lib/api";
import { plain, type LibraryStatus, type Source, type ToolStatus } from "@/lib/api";
import { writeDate } from "@/lib/format";
import { keys, useCacheStatus, useFullscreen, useServices, useSetCache, useStatus, useTools } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useNav, type SettingsPart } from "@/nav/stack";

type Room = "library" | "services" | "agents" | "display";
const ROOMS: readonly Room[] = ["library", "services", "agents", "display"];

/** The room open when Settings last closed, so it opens there again. */
let lastRoom: Room = "library";

function roomOf(part: SettingsPart | undefined): Room {
  if (part === "tools" || part === "folders") return "library";
  if (part === "tmdb" || part === "services") return "services";
  return lastRoom;
}

/**
 * Where focus lands as Settings opens: the open room's name, or the control that fixes what sent
 * the owner here. For mpv, the download when it is missing; its path when one set by hand fails.
 * For a drive that is away, its folder's tile.
 */
function settingsLanding(part: SettingsPart | undefined, tools: ToolStatus[], sources: Source[]): string {
  if (part === "tmdb") return "tmdb:field";
  const away = sources.find((s) => !s.online);
  if (part === "folders" && away !== undefined) return `folders:${away.id}`;
  if (part !== "tools") return `room:${roomOf(part)}`;
  const mpv = tools.find((t) => t.tool === "mpv");
  return mpv?.source === "manual" ? "tool:mpv:set" : "tools:download";
}

export function Settings({ part }: { part?: SettingsPart }) {
  // Settings stands on the bare wall: no work's picture and no tint behind it. Back gives the
  // screen beneath its own backdrop again.
  useScreenBackdrop(null, null);
  const t = useT();
  const status = useStatus();
  // Detected again as Settings opens, before it shows, so it can land on a tool.
  const tools = useTools();
  if (status.isPending || tools.isPending) return <Loading />;
  if (status.isError || tools.isError) {
    const failed = status.isError ? status : tools;
    return (
      <ErrorState
        message={plain(failed.error)}
        hint={t("settings.readFailed")}
        action={{ label: t("common.tryAgain"), onAction: () => void failed.refetch() }}
      />
    );
  }
  return <Rooms status={status.data} tools={tools.data} part={part} />;
}

function Rooms({ status, tools, part }: { status: LibraryStatus; tools: ToolStatus[]; part?: SettingsPart }) {
  const t = useT();
  const mode = useInputMode();
  // Where to land is fixed as Settings opens, so detecting the tools again never moves focus.
  const [landing] = useState(() => settingsLanding(part, tools, status.sources));
  const [room, setRoom] = useState<Room>(() => roomOf(part));
  const open = (next: Room) => {
    lastRoom = next;
    setRoom(next);
  };
  useEffect(() => {
    // Settings takes focus as it opens, wherever it was opened from (the top bar, a dialog).
    if (!focusItem(landing)) focusItem(`room:${roomOf(part)}`);
  }, [landing, part]);
  const names: Record<Room, string> = {
    library: t("settings.library"),
    services: t("services.title"),
    agents: t("settings.agents"),
    display: t("settings.display"),
  };

  return (
    <FocusScope id="settings" restoreKey={landing} fallbackKey={`room:${room}`}>
      <div className="scale-large absolute inset-0 flex flex-col pt-bar">
        <h1 className="px-edge pt-4 pb-10 font-display text-title font-title tracking-title text-label">{t("settings.title")}</h1>
        <Tabs
          value={room}
          activation={mode === "pointer" ? "manual" : "automatic"}
          onValueChange={(next) => next !== null && open(next as Room)}
          orientation="vertical"
          className="grid min-h-0 flex-1 grid-cols-[var(--settings-rail)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-x-20 px-edge"
        >
          <FocusGroup id="rooms" orientation="vertical" className="col-start-1 row-start-1">
            <TabsList aria-label={t("settings.title")} className="relative flex flex-col gap-10 pl-8">
              {ROOMS.map((r) => (
                <RoomTab key={r} room={r} name={names[r]} onOpen={open} />
              ))}
              <TabsMarker />
            </TabsList>
          </FocusGroup>
          {ROOMS.map((r) => (
            <TabsPanel
              key={r}
              value={r}
              data-room={r}
              onKeyDownCapture={(e: KeyboardEvent<HTMLDivElement>) => {
                if (e.key === "ArrowLeft" && backToRail(e.target, r)) e.preventDefault();
              }}
              className="scroll-fade col-start-2 row-start-1 min-h-0 scroll-pt-(--space-light) scroll-pb-[calc(var(--space-light)*2)] overflow-y-auto pb-edge outline-none"
            >
              {/* A room opens on its first group, without the rule that parts it from the one above. */}
              <div className="flex max-w-(--settings-measure) flex-col gap-16 pt-1 pb-(--space-light) [&>:first-child_[data-rule]]:border-t-0 [&>:first-child_[data-rule]]:pt-0">
                {r === "library" && <LibraryRoom status={status} tools={tools} />}
                {r === "services" && <ServicesRoom status={status} />}
                {r === "agents" && <AgentsRoom status={status} />}
                {r === "display" && <DisplayRoom intro={status.intro} />}
              </div>
            </TabsPanel>
          ))}
        </Tabs>
      </div>
    </FocusScope>
  );
}

/**
 * A room's name on the rail. With the pad or the keys, focus opens the room, so the owner sees each
 * one as they pass; Right or A goes into it. The mouse's hover only lights it, and a click opens it.
 */
function RoomTab({ room, name, onOpen }: { room: Room; name: string; onOpen: (room: Room) => void }) {
  const mode = useInputMode();
  const { ref, props, focused } = useFocusItem<HTMLButtonElement>({
    key: `room:${room}`,
    // A click only opens the room; the pad's A and Enter go in.
    onSelect: () => mode !== "pointer" && enterRoom(room),
  });
  // A key or the pad taking over from the mouse on a lit name opens its room, so Right goes into it.
  useEffect(() => {
    if (focused && mode !== "pointer") onOpen(room);
  }, [focused, mode, onOpen, room]);
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowRight" && !e.defaultPrevented && enterRoom(room)) {
      e.preventDefault();
      return;
    }
    props.onKeyDown(e);
  };
  return (
    <TabsTab
      ref={ref}
      {...props}
      value={room}
      onKeyDown={onKeyDown}
      onFocus={(e: FocusEvent<HTMLButtonElement>) => {
        props.onFocus(e);
        // Read live: the hover that moved focus has set the mode before React renders it.
        if (useFocusState.getState().mode !== "pointer") onOpen(room);
      }}
      className="group flex flex-col items-start text-left outline-none"
    >
      <span
        className={cn(
          "relative pb-2 font-display text-title leading-(--lead-title) font-title tracking-title transition-colors",
          "text-label-faint group-hover:text-label-dim group-data-selected:text-label",
        )}
      >
        {name}
        {focused && <Lamp />}
      </span>
    </TabsTab>
  );
}

/** Focus on the open room's first control. */
function enterRoom(room: Room): boolean {
  const first = document.querySelector<HTMLElement>(`[data-room="${room}"] [data-focus-key]`);
  return first?.dataset.focusKey !== undefined && focusItem(first.dataset.focusKey);
}

/**
 * Left from a control with nothing further left in its own row goes back to the room's name on
 * the rail, wherever the control stands in the room. A text field keeps Left for its caret.
 */
function backToRail(target: EventTarget, room: Room): boolean {
  if (!(target instanceof HTMLElement) || target.dataset.focusKey === undefined) return false;
  if (target instanceof HTMLInputElement && target.selectionStart !== 0) return false;
  const group = target.closest("[data-focus-group]");
  const box = target.getBoundingClientRect();
  const beside = [...(group?.querySelectorAll<HTMLElement>("[data-focus-key]") ?? [])].some((el) => {
    if (el === target) return false;
    const r = el.getBoundingClientRect();
    return r.right <= box.left + 1 && r.bottom > box.top && r.top < box.bottom;
  });
  return !beside && focusItem(`room:${room}`);
}

function LibraryRoom({ status, tools }: { status: LibraryStatus; tools: ToolStatus[] }) {
  return (
    <>
      {status.needs_review > 0 && <ReviewBox files={status.needs_review} />}
      <FoldersGroup sources={status.sources} />
      <Tools tools={tools} />
      <Lookups />
    </>
  );
}

/**
 * Files Exhibit could not tell for sure, first in the room while there are any: one box the width
 * of the room, so Up from anything under it lands there, that opens Needs review.
 */
function ReviewBox({ files }: { files: number }) {
  const t = useT();
  return (
    <FocusGroup id="review-open" orientation="vertical">
      <FocusButton
        focusKey="review:open"
        variant="box"
        onSelect={() => useNav.getState().push({ screen: "review" })}
        className="h-auto w-full justify-start gap-8 px-8 py-6 text-left whitespace-normal"
      >
        <span aria-hidden className="size-(--app-mark) shrink-0">
          <PlateMark>
            <rect x="5" y="6" width="9" height="12" rx="1" />
            <path d="M17 9v9M20 11v7" />
          </PlateMark>
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-2">
          <span className="font-display text-title font-title tracking-title text-label">{t("notices.review", { count: files })}</span>
          <span className="font-reading text-lead leading-reading font-text text-label-dim">{t("notices.reviewBody", { count: files })}</span>
        </span>
        <span className="shrink-0 font-display text-lead font-ui text-label">{t("notices.reviewThem")}</span>
      </FocusButton>
    </FocusGroup>
  );
}

function FoldersGroup({ sources }: { sources: Source[] }) {
  const t = useT();
  const client = useQueryClient();
  const { browser, browse } = useBrowse();
  const add = () =>
    browse({
      mode: "folder",
      title: t("settings.addAFolder"),
      placeholder: t("settings.typeFolder"),
      onPick: (path) => {
        api.addSource(path).then(
          () => void client.invalidateQueries({ queryKey: keys.library }),
          (e: unknown) => notify.problem(plain(e)),
        );
      },
    });
  const none = sources.length === 0;

  return (
    <Group
      title={t("settings.folders")}
      actions={
        <FocusGroup id="folders-actions" orientation="horizontal" entry="folders:add" className="flex gap-3">
          <FocusButton focusKey="folders:add" variant={none ? "solid" : "line"} onSelect={add}>
            {t("settings.addFolder")}
          </FocusButton>
          {!none && (
            <FocusButton focusKey="folders:scan" onSelect={() => api.refresh(null).catch((e: unknown) => notify.problem(plain(e)))}>
              {t("folders.scanAll")}
            </FocusButton>
          )}
        </FocusGroup>
      }
    >
      {none ? <p className={line}>{t("settings.noFolders")}</p> : <Folders id="folders" sources={sources} />}
      {browser}
    </Group>
  );
}

/** The sizes the cache of TMDB's answers can be held to, in MB. */
const CACHE_SIZES = [100, 200, 500, 1024];

/** A cache size as the owner reads it: "200 MB", "1 GB". */
function megabytes(mb: number): string {
  const nf = new Intl.NumberFormat(language(), { maximumFractionDigits: 1 });
  return mb >= 1024 ? `${nf.format(mb / 1024)} GB` : `${nf.format(mb)} MB`;
}

/**
 * What Exhibit keeps of TMDB's answers about works the owner does not have (searches, people,
 * artwork), so it does not ask again: how full it is, the size it is held to, and Clear. The
 * library's own works are never counted in it.
 */
function Lookups() {
  const t = useT();
  const status = useCacheStatus().data;
  const set = useSetCache();
  if (status === undefined) return null;
  const sizes = CACHE_SIZES.includes(status.limit_mb) ? CACHE_SIZES : [...CACHE_SIZES, status.limit_mb].sort((a, b) => a - b);
  const run = (mb: number | null) => set.mutateAsync({ mb }).catch((e: unknown) => notify.problem(plain(e)));
  return (
    <Group title={t("settings.lookups")} note={t("settings.lookupsNote")}>
      <Choices
        id="lookups"
        label={t("settings.lookupsSize")}
        options={sizes.map((mb) => ({ value: String(mb), label: megabytes(mb) }))}
        value={String(status.limit_mb)}
        onChoose={(v) => void run(Number(v))}
      />
      <div className="flex items-center gap-8">
        <p className={cn(line, "flex-1")}>
          {t("settings.lookupsUsed", { used: megabytes(Math.ceil(status.bytes / 2 ** 20)), limit: megabytes(status.limit_mb) })}
        </p>
        <FocusGroup id="lookups-clear" orientation="horizontal">
          <FocusButton focusKey="lookups:clear" variant="plain" onSelect={() => void run(null)}>
            {t("settings.lookupsClear")}
          </FocusButton>
        </FocusGroup>
      </div>
    </Group>
  );
}

function Tools({ tools }: { tools: ToolStatus[] }) {
  const t = useT();
  const { browser, choose, set } = useSetToolPath();
  return (
    <Group title={t("settings.tools")}>
      <div className="flex flex-col gap-4">
        {tools.map((tool) => (
          <ToolBox key={tool.tool} tool={tool} onChoose={() => choose(tool.tool)} onClear={() => void set(tool.tool, null)} />
        ))}
        <FocusGroup id="tools-download" orientation="vertical">
          <DownloadBox tools={tools} focusKey="tools:download" />
        </FocusGroup>
      </div>
      {browser}
    </Group>
  );
}

function ServicesRoom({ status }: { status: LibraryStatus }) {
  const t = useT();
  const services = useServices();
  return (
    <div className="flex flex-col gap-4">
      <Tmdb status={status} />
      {services.data && services.data.length > 0 && (
        <section aria-label={t("services.title")} className="flex flex-col gap-4">
          {services.data.map((view) => (
            <ServiceLine key={view.id} view={view} />
          ))}
        </section>
      )}
    </div>
  );
}

/** The owner's AI agents: Claude or ChatGPT in one press, the setup prompt for any other, and the agent key. */
function AgentsRoom({ status }: { status: LibraryStatus }) {
  const t = useT();
  return (
    <>
      <ChatApps id="agent-setup" />
      <Group title={t("settings.agentKey")} note={t("settings.agentNote")}>
        <p className={line}>{status.agent_key ? t("settings.set") : t("settings.notSet")}</p>
        <SecretForm name="agent" label={t("settings.agentKey")} isSet={status.agent_key} />
      </Group>
    </>
  );
}

function DisplayRoom({ intro }: { intro: boolean }) {
  return (
    <>
      <LanguageGroup />
      <DatesGroup />
      <Screen intro={intro} />
    </>
  );
}

/**
 * The language: Exhibit's own words and the library's text from TMDB. A choice speaks at once;
 * the library's text in a language it has not held before follows as the worker fetches it.
 */
function LanguageGroup() {
  const t = useT();
  const client = useQueryClient();
  const choose = (lang: Language) => {
    if (lang === language()) return;
    const before = language();
    setLocale(lang, null);
    api.setLanguage(lang).then(
      () => client.invalidateQueries({ queryKey: keys.library }),
      (e: unknown) => {
        setLocale(before, null);
        notify.problem(plain(e));
      },
    );
  };
  return (
    <Group title={t("settings.language")}>
      <Choices
        id="language"
        label={t("settings.language")}
        options={LANGUAGES.map((l) => ({ value: l, label: LANGUAGE_NAMES[l], lang: l }))}
        value={language()}
        onChoose={choose}
      />
    </Group>
  );
}

/** How dates are written, each choice shown by today's date written that way. */
function DatesGroup() {
  const t = useT();
  const client = useQueryClient();
  const today = new Date();
  const example = (format: DateFormat) => writeDate(today, { format });
  const choose = (format: DateFormat) => {
    if (format === currentDateFormat()) return;
    const before = currentDateFormat();
    setLocale(null, format);
    api.setDateFormat(format).then(
      () => client.invalidateQueries({ queryKey: keys.status }),
      (e: unknown) => {
        setLocale(null, before);
        notify.problem(plain(e));
      },
    );
  };
  return (
    <Group title={t("settings.dates")}>
      <Choices
        id="dates"
        label={t("settings.dates")}
        options={DATE_FORMATS.map((f) => ({
          value: f,
          label: f === "auto" ? t("settings.automaticAs", { example: example(f) }) : example(f),
        }))}
        value={currentDateFormat()}
        onChoose={choose}
      />
    </Group>
  );
}

/**
 * One of a few, as the wall's Sort is: toggles in a row, the chosen one pressed. Moving onto a
 * choice never makes it; A (Enter, a click) does.
 */
function Choices<V extends string>({
  id,
  label,
  options,
  value,
  onChoose,
}: {
  id: string;
  label: string;
  options: Array<{ value: V; label: string; lang?: string }>;
  value: V;
  onChoose: (value: V) => void;
}) {
  return (
    <FocusGroup id={id} orientation="horizontal" aria-label={label} className="flex flex-wrap items-center gap-3">
      {options.map((o) => (
        <Choice key={o.value} focusKey={`${id}:${o.value}`} lang={o.lang} pressed={o.value === value} onPress={() => onChoose(o.value)}>
          {o.label}
        </Choice>
      ))}
    </FocusGroup>
  );
}

function Choice({
  focusKey,
  lang,
  pressed,
  onPress,
  children,
}: {
  focusKey: string;
  lang?: string;
  pressed: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  const { ref, props, focused } = useFocusItem<HTMLButtonElement>({ key: focusKey });
  return (
    <Toggle
      ref={ref}
      {...props}
      lang={lang}
      variant="line"
      pressed={pressed}
      // A pressed choice stays pressed: another one is chosen instead.
      onPressedChange={(on) => on && onPress()}
      className="relative data-pressed:border-label data-pressed:bg-label/10 focus:border-lamp"
    >
      {children}
      {focused && <Lamp />}
    </Toggle>
  );
}

function Screen({ intro }: { intro: boolean }) {
  const t = useT();
  const client = useQueryClient();
  const { on, set } = useFullscreen();
  const setIntro = (next: boolean) =>
    api.setIntro(next).then(
      () => client.invalidateQueries({ queryKey: keys.status }),
      (e: unknown) => notify.problem(plain(e)),
    );
  return (
    <section aria-label={t("settings.display")} className="flex flex-col gap-8 border-t border-line pt-8" data-rule>
      <FocusGroup id="display" orientation="vertical" className="flex flex-col gap-8">
        {/* The switch appears once the window has said whether it is full screen, never showing a guess. */}
        {on !== undefined && (
          <SwitchRow
            focusKey="display:fullscreen"
            name={t("settings.fullScreen")}
            on={on}
            onChange={(next) => set(next).catch((e: unknown) => notify.problem(plain(e)))}
          />
        )}
        <SwitchRow
          focusKey="display:intro"
          name={t("settings.intro")}
          on={intro}
          onChange={(next) => void setIntro(next)}
        />
      </FocusGroup>
    </section>
  );
}
