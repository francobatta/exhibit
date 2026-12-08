// Settings: one screen on the bare wall, in four rooms named down a rail. Library: the folders
// (each with whether its drive is connected, and Remove) and the tools (where each came from, or
// what is missing without it, and one download for both). Services: TMDB and the outside services.
// AI agents: Claude, ChatGPT, any other agent, and the agent key. Display: language, dates, full
// screen and the intro. Each room's name says where it stands, so a problem shows from the rail.
// Moving down the rail opens each room; Right or A goes in, Left comes back. Opening it detects
// the tools again. Opened from the mpv error or Fix match, it lands on the control that fixes it.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { useScreenBackdrop } from "@/components/Backdrop";
import { ChatApps } from "@/components/ChatApps";
import { confirm } from "@/components/Dialog";
import { FocusButton } from "@/components/FocusButton";
import { useBrowse } from "@/components/FolderBrowser";
import { Lamp } from "@/components/Lamp";
import { SecretForm } from "@/components/SecretForm";
import { ServiceMark } from "@/components/ServiceMark";
import { SignIn } from "@/components/SignIn";
import { TextField } from "@/components/TextField";
import { TmdbLogo } from "@/components/TmdbLogo";
import { line, ToolLines, useSetToolPath } from "@/components/ToolLines";
import { DownloadButton, DownloadNote } from "@/components/ToolsDownload";
import { ErrorState, Loading } from "@/components/states";
import { SwitchRow as SwitchRowPart } from "@/components/ui/switch";
import { Tabs, TabsList, TabsMarker, TabsPanel, TabsTab } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { Toggle } from "@/components/ui/toggle";
import { focusItem } from "@/focus/bridge";
import { FocusGroup, FocusScope, useFocusItem, useInputMode } from "@/focus/react";
import {
  DATE_FORMATS,
  LANGUAGE_NAMES,
  LANGUAGES,
  currentDateFormat,
  language,
  setLocale,
  translated,
  useT,
  type DateFormat,
  type Language,
} from "@/i18n";
import * as api from "@/lib/api";
import {
  keyRejected,
  plain,
  type ApiError,
  type LibraryStatus,
  type ServiceView,
  type SyncReport,
  type Source,
  type ToolStatus,
} from "@/lib/api";
import { facts, listed, timeOfDay, writeDate } from "@/lib/format";
import {
  keys,
  useChatApps,
  useConnectService,
  useForgetService,
  useFullscreen,
  useImportServiceExport,
  useJobStatus,
  useServices,
  useSetServiceEnabled,
  useStatus,
  useTools,
} from "@/lib/queries";
import { clearLabel, toolFound } from "@/lib/tools";
import { cn } from "@/lib/utils";
import type { SettingsPart } from "@/nav/stack";

type Room = "library" | "services" | "agents" | "display";
const ROOMS: readonly Room[] = ["library", "services", "agents", "display"];

/** The room open when Settings last closed, so it opens there again. */
let lastRoom: Room = "library";

function roomOf(part: SettingsPart | undefined): Room {
  if (part === "tools") return "library";
  if (part === "tmdb") return "services";
  return lastRoom;
}

/**
 * Where focus lands as Settings opens: the open room's name, or the control that fixes what sent
 * the owner here. For mpv, the download when it is missing; its path when one set by hand fails.
 */
function settingsLanding(part: SettingsPart | undefined, tools: ToolStatus[]): string {
  if (part === "tmdb") return "tmdb:field";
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
  // Where to land is fixed as Settings opens, so detecting the tools again never moves focus.
  const [landing] = useState(() => settingsLanding(part, tools));
  const [room, setRoom] = useState<Room>(() => roomOf(part));
  const open = (next: Room) => {
    lastRoom = next;
    setRoom(next);
  };
  useEffect(() => {
    // Settings takes focus as it opens, wherever it was opened from (the top bar, a dialog).
    if (!focusItem(landing)) focusItem(`room:${roomOf(part)}`);
  }, [landing, part]);
  const summary = useSummaries(status, tools);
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
          onValueChange={(next) => next !== null && open(next as Room)}
          orientation="vertical"
          className="grid min-h-0 flex-1 grid-cols-[var(--settings-rail)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-x-20 px-edge"
        >
          <FocusGroup id="rooms" orientation="vertical" className="col-start-1 row-start-1">
            <TabsList aria-label={t("settings.title")} className="relative flex flex-col gap-10 pl-8">
              {ROOMS.map((r) => (
                <RoomTab key={r} room={r} name={names[r]} summary={summary[r]} onOpen={open} />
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
              className="wall-fade col-start-2 row-start-1 min-h-0 scroll-pt-(--space-light) scroll-pb-[calc(var(--space-light)*2)] overflow-y-auto pb-edge outline-none"
            >
              <div className="flex max-w-(--settings-measure) flex-col gap-16 pt-1 pb-(--space-light)">
                {r === "library" && <LibraryRoom sources={status.sources} tools={tools} />}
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

interface Summary {
  text: string;
  /** Something in the room needs the owner: the line reads in label white. */
  attention?: boolean;
}

/** What each room's name says under it: where that room stands, or the one thing to fix in it. */
function useSummaries(status: LibraryStatus, tools: ToolStatus[]): Record<Room, Summary> {
  const t = useT();
  const services = useServices().data ?? [];
  const apps = useChatApps().data;

  const offline = status.sources.filter((s) => !s.online).length;
  const lacking = tools.find((tool) => !toolFound(tool));
  const library: Summary =
    status.sources.length === 0
      ? { text: t("settings.summaryNoFolders"), attention: true }
      : offline > 0
        ? { text: t("settings.summaryOffline", { count: offline }), attention: true }
        : lacking
          ? { text: t("settings.summaryToolMissing", { tool: lacking.tool }), attention: true }
          : { text: t("settings.summaryFolders", { count: status.sources.length }) };

  const failing = services.find((s) => s.state.enabled && s.state.error !== null);
  const on = ["TMDB", ...services.filter((s) => s.state.enabled).map((s) => s.name)];
  const servicesLine: Summary = !status.tmdb_key
    ? { text: t("settings.summaryTmdbKey"), attention: true }
    : failing
      ? { text: t("settings.summaryCheck", { service: failing.name }), attention: true }
      : { text: listed(on) };

  const inApps = [apps?.claude === "added" && "Claude", apps?.chatgpt === "added" && "ChatGPT"].filter(
    (a): a is string => typeof a === "string",
  );
  const agents: Summary = {
    text: apps === undefined ? "" : inApps.length > 0 ? t("settings.summaryAgentsIn", { apps: listed(inApps) }) : t("settings.summaryAgentsNone"),
  };

  return { library, services: servicesLine, agents, display: { text: LANGUAGE_NAMES[language()] } };
}

/**
 * A room's name on the rail, with where it stands under it. Focus opens the room, so the owner
 * sees each one as they pass; Right or A goes into it.
 */
function RoomTab({ room, name, summary, onOpen }: { room: Room; name: string; summary: Summary; onOpen: (room: Room) => void }) {
  const mode = useInputMode();
  const { ref, props, focused } = useFocusItem<HTMLButtonElement>({
    key: `room:${room}`,
    // A click only opens the room; the pad's A and Enter go in.
    onSelect: () => mode !== "pointer" && enterRoom(room),
  });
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
        onOpen(room);
      }}
      className="group flex flex-col items-start gap-2 text-left outline-none"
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
      <span
        aria-live="polite"
        className={cn(
          "min-h-[1lh] font-reading text-lead leading-reading",
          summary.attention ? "text-label" : "text-label-dim",
        )}
      >
        {summary.text}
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

/** What a room is for, in a sentence, at its head. */
function Lede({ children }: { children: ReactNode }) {
  return <p className="max-w-measure font-reading text-lead leading-reading text-label-soft">{children}</p>;
}

/** A group of rows in a room: its name, and what it is for when that is not plain. */
function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-7">
      <header className="flex flex-col gap-2 border-t border-line pt-8">
        <h2 className="font-display text-heading font-title tracking-title text-label">{title}</h2>
        {note && <p className="max-w-measure font-reading text-(length:--fact-text) leading-reading text-label-dim">{note}</p>}
      </header>
      {children}
    </section>
  );
}

/** A thing a group lists: its name, then lines about it, with its buttons on the right. */
function Row({ name, lines, actions }: { name: string; lines: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex items-center gap-8">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <p className="truncate font-display text-heading font-ui text-label">{name}</p>
        {lines}
      </div>
      {actions}
    </div>
  );
}

function LibraryRoom({ sources, tools }: { sources: Source[]; tools: ToolStatus[] }) {
  const t = useT();
  return (
    <>
      <Lede>{t("settings.libraryLede")}</Lede>
      <Folders sources={sources} />
      <Tools tools={tools} />
    </>
  );
}

function Folders({ sources }: { sources: Source[] }) {
  const t = useT();
  const client = useQueryClient();
  const { browser, browse } = useBrowse();
  const changed = () => void client.invalidateQueries({ queryKey: keys.library });

  const add = () =>
    browse({
      mode: "folder",
      title: t("settings.addAFolder"),
      placeholder: t("settings.typeFolder"),
      onPick: (path) => {
        api.addSource(path).then(changed, (e: unknown) => toast(plain(e)));
      },
    });
  const remove = async (source: Source) => {
    const go = await confirm({
      title: t("settings.removeTitle"),
      body: t("settings.removeBody"),
      confirm: t("common.remove"),
    });
    if (go) await api.removeSource(source.id).then(changed, (e: unknown) => toast(plain(e)));
  };

  return (
    <Group title={t("settings.folders")}>
      {sources.length === 0 && <p className={line}>{t("settings.noFolders")}</p>}
      {sources.map((s) => (
        <Row
          key={s.id}
          name={s.path}
          lines={
            <p className={s.online ? line : "font-display text-(length:--fact-text) text-label"}>
              {s.online ? t("settings.connected") : t("settings.notConnected")}
            </p>
          }
          actions={
            <FocusGroup id={`source-${s.id}`} orientation="horizontal">
              <FocusButton focusKey={`source:${s.id}:remove`} variant="plain" onSelect={() => void remove(s)}>
                {t("common.remove")}
              </FocusButton>
            </FocusGroup>
          }
        />
      ))}
      <FocusGroup id="folders-actions" orientation="horizontal" entry="folders:add" className="flex gap-4">
        <FocusButton focusKey="folders:add" variant={sources.length === 0 ? "solid" : "line"} onSelect={add}>
          {t("settings.addFolder")}
        </FocusButton>
        <FocusButton focusKey="folders:scan" onSelect={() => api.refresh(null).catch((e: unknown) => toast(plain(e)))}>
          {t("settings.scanNow")}
        </FocusButton>
      </FocusGroup>
      {browser}
    </Group>
  );
}

function Tools({ tools }: { tools: ToolStatus[] }) {
  const t = useT();
  const { browser, choose, set } = useSetToolPath();
  return (
    <Group title={t("settings.tools")} note={t("settings.toolsNote")}>
      {tools.map((tool) => (
        <Row
          key={tool.tool}
          name={tool.tool}
          lines={<ToolLines tool={tool} />}
          actions={
            <FocusGroup id={`tool-${tool.tool}`} orientation="horizontal" className="flex gap-4">
              {tool.source === "manual" && (
                <FocusButton focusKey={`tool:${tool.tool}:clear`} variant="plain" onSelect={() => void set(tool.tool, null)}>
                  {clearLabel(tool)}
                </FocusButton>
              )}
              <FocusButton focusKey={`tool:${tool.tool}:set`} onSelect={() => choose(tool.tool)}>
                {t("settings.setPath")}
              </FocusButton>
            </FocusGroup>
          }
        />
      ))}
      <FocusGroup id="tools-download" orientation="horizontal" className="flex">
        <DownloadButton tools={tools} focusKey="tools:download" />
      </FocusGroup>
      <DownloadNote />
      {browser}
    </Group>
  );
}

/**
 * How the identification started by saving a key ended: its error, if it had one. Watched on the
 * `job-status` events one by one, as the job's start and end can arrive within one render.
 */
function useKeyCheck() {
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const stage = useRef<"idle" | "queued" | "running">("idle");
  useEffect(() => {
    const off = api.onJobStatus((s) => {
      if (stage.current === "queued" && s.phase === "identifying") stage.current = "running";
      else if (stage.current === "running" && s.phase === null) {
        stage.current = "idle";
        setChecking(false);
        setError(s.last_error);
      }
    });
    return () => {
      void off.then((f) => f());
    };
  }, []);
  const start = () => {
    stage.current = "queued";
    setChecking(true);
    setError(null);
  };
  return { checking, error, start };
}

/** The identification's failure as Settings says it, beside the key: a rejected key says to check it here. */
export function keyError(e: ApiError, t: ReturnType<typeof useT>): string {
  return keyRejected(e) ? t("settings.keyRejected") : plain(e);
}

function ServicesRoom({ status }: { status: LibraryStatus }) {
  const t = useT();
  const services = useServices();
  return (
    <>
      <Lede>{t("services.note")}</Lede>
      <Tmdb status={status} />
      {services.data && services.data.length > 0 && (
        <section aria-label={t("services.title")} className="flex flex-col gap-16">
          {services.data.map((view) => (
            <ServiceLine key={view.id} view={view} />
          ))}
        </section>
      )}
    </>
  );
}

/** A service's head: its mark and name, large, with its switch at the room's right edge. */
function ServiceHead({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-4 border-t border-line pt-8">{children}</div>;
}

/**
 * TMDB, where the library's details come from: its logo and the notice its terms ask for, which
 * key is in use, and the owner's own key. A build with a key of its own needs nothing here; the
 * owner's key, when set, is used instead, and removing it goes back to Exhibit's.
 */
function Tmdb({ status }: { status: LibraryStatus }) {
  const t = useT();
  const check = useKeyCheck();
  const own = status.tmdb_own_key;
  const builtin = status.tmdb_builtin;
  // Exhibit's key is enough: the owner's field waits behind one press.
  const [overriding, setOverriding] = useState(false);
  const saved = () => {
    check.start();
    api.identify("unmatched_and_review").catch((e: unknown) => toast(plain(e)));
  };
  const using = own ? t("settings.tmdbUsingOwn") : builtin ? t("settings.tmdbUsingBuiltin") : t("settings.tmdbNoKey");
  const showForm = own || !builtin || overriding;
  return (
    <section aria-label={t("settings.tmdb")} className="flex flex-col gap-6">
      <ServiceHead>
        <TmdbLogo className="h-(--mark-hero-tall) self-start" />
        <p className="max-w-measure font-reading text-(length:--fact-text) leading-reading text-label-dim">{t("settings.tmdbNote")}</p>
      </ServiceHead>
      <div className="flex flex-col gap-1.5">
        <p data-tmdb-key={own ? "own" : builtin ? "builtin" : "none"} className={builtin || own ? line : "font-display text-(length:--fact-text) text-label"}>
          {using}
        </p>
        {check.checking && <p className={line}>{t("settings.checkingKey")}</p>}
        {check.error !== null && (
          <p role="alert" className="font-display text-(length:--fact-text) text-label">
            {keyError(check.error, t)}
          </p>
        )}
      </div>
      {showForm ? (
        <SecretForm
          name="tmdb"
          label={builtin ? t("settings.tmdbOwnKey") : t("settings.tmdbKey")}
          isSet={own}
          paste
          onSaved={() => {
            setOverriding(false);
            saved();
          }}
        />
      ) : (
        <FocusGroup id="tmdb-own" orientation="horizontal" className="flex">
          <FocusButton
            focusKey="tmdb:own"
            variant="line"
            onSelect={() => {
              setOverriding(true);
              requestAnimationFrame(() => focusItem("tmdb:field"));
            }}
          >
            {t("settings.tmdbUseOwn")}
          </FocusButton>
        </FocusGroup>
      )}
      <p className="font-reading text-body leading-reading text-label-faint">
        {t("settings.tmdbNotice")} <span className="font-display">themoviedb.org</span>
      </p>
    </section>
  );
}

/** A service's failure in words, from its code ("service.unreachable"): what happened and what to do. */
function serviceError(code: string, t: ReturnType<typeof useT>): string {
  return translated(`errors.${code}`, {}) ?? t("errors.unknown");
}

/** What an import brought in, each part only when there is something: "49 films logged, 40 rated." */
function importedSentence(r: SyncReport, t: ReturnType<typeof useT>): string {
  const watchlist =
    r.watchlisted > 0
      ? t("services.importedWatchlist", { count: r.watchlisted }) +
        (r.not_in_library > 0 ? ` (${t("services.importedWanted", { count: r.not_in_library })})` : "")
      : null;
  const sentence = facts([
    r.logged > 0 ? t("services.importedLogged", { count: r.logged }) : null,
    r.rated > 0 ? t("services.importedRated", { count: r.rated }) : null,
    r.reviewed > 0 ? t("services.importedReviewed", { count: r.reviewed }) : null,
    watchlist,
  ]);
  return sentence === "" ? "" : `${sentence}.`;
}

const NEWER_AFTER_S = 30 * 24 * 3600;

/** One service, drawn only from what the adapter declares: its switch, where it stands, and what it needs. */
function ServiceLine({ view }: { view: ServiceView }) {
  const t = useT();
  const { id, name, state } = view;
  const key = (part: string) => `service:${id}:${part}`;
  const { browser, browse } = useBrowse();
  const setEnabled = useSetServiceEnabled();
  const connect = useConnectService();
  const forget = useForgetService();
  const importExport = useImportServiceExport();
  const job = useJobStatus();

  const [username, setUsername] = useState(state.username ?? "");
  const [found, setFound] = useState<{ name: string; count: number } | null>(null);
  const [connectError, setConnectError] = useState<ApiError | null>(null);
  const [step, setStep] = useState(false);
  const [unmatchedShown, setUnmatchedShown] = useState(false);

  const wantsUsername = view.needs.includes("username");
  const wantsSignIn = view.needs.includes("sign_in");
  const signedIn = state.username !== null && state.username !== "";
  // Just signed in: the code gives way to Sign out, which takes the focus.
  const wasSignedIn = useRef(signedIn);
  useEffect(() => {
    if (wantsSignIn && signedIn && !wasSignedIn.current) focusItem(key("forget"));
    wasSignedIn.current = signedIn;
  });
  const canExport = view.needs.includes("export_file") && view.exportPage !== null && state.username !== null;
  const stale = state.export_at !== null && Date.now() / 1000 - state.export_at > NEWER_AFTER_S;

  // Polled while the step is open.
  const file = useQuery({
    queryKey: ["service-export", id],
    queryFn: () => api.findServiceExport(id),
    enabled: canExport && step,
    refetchInterval: step ? 2000 : false,
    staleTime: 0,
    retry: false,
  });
  const waiting = file.data ?? null;

  const unmatched = useQuery({
    queryKey: ["service-unmatched", id, state.unmatched],
    queryFn: () => api.serviceUnmatched(id),
    enabled: unmatchedShown && state.unmatched > 0,
  });

  const closeStep = () => {
    setStep(false);
    focusItem(key("history"));
  };
  const bring = (path: string) => {
    importExport.mutate({ id, path }, { onError: (e) => toast(plain(e)) });
    closeStep();
  };
  const save = () => {
    const typed = username.trim();
    if (typed === "" || connect.isPending) return;
    setConnectError(null);
    setFound(null);
    connect.mutate(
      { id, username: typed },
      { onSuccess: (count) => setFound({ name: typed, count }), onError: (e) => setConnectError(e) },
    );
  };
  const forgetIt = async () => {
    const go = await confirm(
      wantsSignIn
        ? {
            title: t("services.signOut", { service: name }),
            body: t("services.signOutBody", { service: name }),
            confirm: t("services.signOutConfirm"),
          }
        : {
            title: t("services.forgetTitle", { service: name }),
            body: t("services.forgetBody", { service: name }),
            confirm: t("services.forgetConfirm"),
          },
    );
    if (!go) return;
    forget.mutate(
      { id },
      {
        onSuccess: () => {
          setUsername("");
          setFound(null);
          setConnectError(null);
          setStep(false);
        },
        onError: (e) => toast(plain(e)),
      },
    );
  };

  // What matters most, in order: the error, what a connect found, what the last import brought, the watchlist's age.
  const report = canExport ? job?.last_import : null;
  const failed = connectError !== null || state.error !== null;
  const status: string[] = [];
  if (connectError !== null) status.push(plain(connectError));
  else if (state.error !== null) status.push(serviceError(state.error, t));
  else if (found !== null) status.push(t("services.found", { name: found.name, count: found.count }));
  else if (report) {
    const sentence = importedSentence(report, t);
    if (sentence !== "") status.push(sentence);
  }
  if (status.length === 0 && state.export_at !== null) {
    const date = writeDate(new Date(state.export_at * 1000));
    status.push(stale ? t("services.newerExport", { date, service: name }) : t("services.watchlistFrom", { date }));
  }
  // A signed-in service says whose account it reads and what is left of the day's lookups.
  if (wantsSignIn && signedIn && state.error === null) {
    const paused = state.paused_until !== null && state.paused_until * 1000 > Date.now();
    const allowance = paused
      ? t("services.limitUntil", { time: timeOfDay(state.paused_until!) })
      : state.remaining !== null
        ? t("services.lookupsLeft", { count: state.remaining })
        : null;
    status.push([t("services.signedIn", { name: state.username }), allowance].filter(Boolean).join(" "));
  }
  // What a service that brings the public's verdict is for, until it is set up.
  const what =
    wantsSignIn && !signedIn
      ? t("services.signInNote", { origins: listed(view.origins.map((o) => o.name)) })
      : view.needs.length === 0 && view.provides.includes("awards") && status.length === 0
        ? t("services.awardsNote")
        : null;

  return (
    <div className="flex flex-col gap-6">
      <ServiceHead>
        <FocusGroup id={`service-${id}-switch`} orientation="vertical">
          <SwitchRow
            focusKey={key("enabled")}
            size="title"
            name={
              <span className="flex items-center gap-4">
                <ServiceMark service={id} size="hero" />
                {name}
              </span>
            }
            on={state.enabled}
            state={state.enabled ? t("services.on") : t("services.off")}
            onChange={(on) => setEnabled.mutate({ id, on }, { onError: (e) => toast(plain(e)) })}
          />
        </FocusGroup>
      </ServiceHead>

      {what && <p className={line}>{what}</p>}
      {status.map((text, i) => (
        <p key={i} role={failed ? "alert" : undefined} className={failed ? "font-display text-(length:--fact-text) text-label" : line}>
          {text}
        </p>
      ))}
      {wantsSignIn &&
        (signedIn ? (
          <FocusGroup id={`service-${id}-account`} orientation="horizontal" className="flex">
            <FocusButton focusKey={key("forget")} variant="plain" className="-ml-(--control-pad)" onSelect={() => void forgetIt()}>
              {t("services.signOut", { service: name })}
            </FocusButton>
          </FocusGroup>
        ) : (
          <SignIn id={id} name={name} focusKey={key("sign-in")} />
        ))}
      {state.unmatched > 0 && (
        <div className="flex flex-col gap-2">
          <p className={line}>{t("services.unmatched", { count: state.unmatched, service: name })}</p>
          <FocusGroup id={`service-${id}-unmatched`} orientation="horizontal" className="flex">
            <FocusButton focusKey={key("unmatched")} variant="plain" className="-ml-(--control-pad)" onSelect={() => setUnmatchedShown((on) => !on)}>
              {unmatchedShown ? t("services.hideUnmatched") : t("services.showUnmatched")}
            </FocusButton>
          </FocusGroup>
          {unmatchedShown && (
            <ul className="font-reading text-(length:--fact-text) leading-reading text-label-dim">
              {(unmatched.data ?? []).map(([title, year]) => (
                <li key={`${title}:${year}`}>{year === null ? title : `${title} (${year})`}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {wantsUsername && (
        <FocusGroup id={`service-${id}-username`} orientation="horizontal" entry={key("username")} className="flex items-center gap-4">
          <TextField
            focusKey={key("username")}
            value={username}
            onChange={setUsername}
            onSubmit={save}
            placeholder={t("services.username")}
            className="w-(--key-field)"
          />
          <FocusButton focusKey={key("connect")} onSelect={save} disabled={username.trim() === "" || connect.isPending}>
            {connect.isPending ? t("services.checking") : t("services.connect")}
          </FocusButton>
          {state.username !== null && (
            <FocusButton focusKey={key("forget")} variant="plain" onSelect={() => void forgetIt()}>
              {t("services.forget", { service: name })}
            </FocusButton>
          )}
        </FocusGroup>
      )}

      {canExport && (
        <>
          <FocusGroup id={`service-${id}-history`} orientation="horizontal" className="flex">
            <FocusButton focusKey={key("history")} onSelect={() => setStep((on) => !on)}>
              {t("services.bringHistory")}
            </FocusButton>
          </FocusGroup>
          {step && (
            <div className="flex flex-col gap-4">
              <p className="max-w-measure font-reading text-(length:--fact-text) leading-reading text-label-dim">{t("services.bringHistoryBody", { service: name })}</p>
              {file.data ? (
                <p className="font-display text-(length:--fact-text) text-label">{t("services.foundExport", { service: name })}</p>
              ) : (
                <p className={line}>{t("services.waiting")}</p>
              )}
              <FocusGroup id={`service-${id}-step`} orientation="horizontal" entry={key("open")} className="flex flex-wrap gap-4">
                <FocusButton
                  focusKey={key("open")}
                  onBack={closeStep}
                  onSelect={() => void api.openExportPage(id).catch((e: unknown) => toast(plain(e)))}
                >
                  {t("services.openExport", { service: name })}
                </FocusButton>
                {waiting && (
                  <FocusButton focusKey={key("bring")} variant="solid" onBack={closeStep} onSelect={() => bring(waiting.path)}>
                    {t("services.bringIt")}
                  </FocusButton>
                )}
                <FocusButton
                  focusKey={key("choose")}
                  variant="plain"
                  onBack={closeStep}
                  onSelect={() =>
                    browse({ mode: "zip", title: t("services.chooseFileTitle"), placeholder: t("services.typeFile"), onPick: bring })
                  }
                >
                  {t("services.chooseFile")}
                </FocusButton>
              </FocusGroup>
            </div>
          )}
        </>
      )}
      {browser}
    </div>
  );
}

/** The owner's AI agents: Claude or ChatGPT in one press, the setup prompt for any other, and the agent key. */
function AgentsRoom({ status }: { status: LibraryStatus }) {
  const t = useT();
  return (
    <>
      <Lede>{t("agentSetup.settingsNote")}</Lede>
      <ChatApps id="agent-setup" />
      <Group title={t("settings.agentKey")} note={t("settings.agentNote")}>
        <p className={line}>{status.agent_key ? t("settings.set") : t("settings.notSet")}</p>
        <SecretForm name="agent" label={t("settings.agentKey")} isSet={status.agent_key} />
      </Group>
    </>
  );
}

function DisplayRoom({ intro }: { intro: boolean }) {
  const t = useT();
  return (
    <>
      <Lede>{t("settings.displayLede")}</Lede>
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
        toast(plain(e));
      },
    );
  };
  return (
    <Group title={t("settings.language")} note={t("settings.languageNote")}>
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
        toast(plain(e));
      },
    );
  };
  return (
    <Group title={t("settings.dates")} note={t("settings.datesNote")}>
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
      (e: unknown) => toast(plain(e)),
    );
  return (
    <section aria-label={t("settings.display")} className="flex flex-col gap-8 border-t border-line pt-8">
      <FocusGroup id="display" orientation="vertical" className="flex flex-col gap-8">
        {/* The switch appears once the window has said whether it is full screen, never showing a guess. */}
        {on !== undefined && (
          <SwitchRow
            focusKey="display:fullscreen"
            name={t("settings.fullScreen")}
            on={on}
            onChange={(next) => set(next).catch((e: unknown) => toast(plain(e)))}
          />
        )}
        <SwitchRow
          focusKey="display:intro"
          name={t("settings.intro")}
          note={t("settings.displayNote")}
          on={intro}
          onChange={(next) => void setIntro(next)}
        />
      </FocusGroup>
    </section>
  );
}

/** A setting turned on or off: its name (and what it does) on the left, the switch at the room's right edge. */
function SwitchRow({
  focusKey,
  name,
  note,
  size = "heading",
  on,
  state,
  onChange,
}: {
  focusKey: string;
  name: ReactNode;
  note?: string;
  size?: "heading" | "title";
  on: boolean;
  /** The state in words, before the switch. */
  state?: string;
  onChange: (on: boolean) => void;
}) {
  const { ref, props, focused } = useFocusItem<HTMLButtonElement>({ key: focusKey });
  // UI SDK's switch turns with Space and a click (the pad's A); here Enter selects, so it clicks too.
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.currentTarget.click();
      return;
    }
    props.onKeyDown(e);
  };
  return (
    <SwitchRowPart
      ref={ref}
      {...props}
      onKeyDown={onKeyDown}
      checked={on}
      onCheckedChange={onChange}
      aside={state !== undefined && <span className="font-reading text-(length:--fact-text) text-label-dim">{state}</span>}
    >
      <span
        className={cn(
          "relative self-start pb-2 font-display text-label",
          size === "title" ? "text-title font-title tracking-title" : "text-heading font-ui",
        )}
      >
        {name}
        {focused && <Lamp />}
      </span>
      {note && <span className="font-reading text-(length:--fact-text) leading-reading text-label-dim">{note}</span>}
    </SwitchRowPart>
  );
}
