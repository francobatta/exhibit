// The bar over every screen: the mark (Back, on a screen stacked over another), the top-level
// sections, the ask field, the notices, settings, and a quiet line saying what the library is doing.

import { isTypeaheadKey } from "@ui-sdk/core";
import { motion } from "motion/react";
import type { KeyboardEvent, ReactNode } from "react";
import { liveGroups, type Dir } from "@/focus/bridge";
import { FocusGroup, useFocusItem, useInputMode } from "@/focus/react";
import { t, useT } from "@/i18n";
import type { JobStatus, RefreshPhase } from "@/lib/api";
import { plain } from "@/lib/api";
import { useJobStatus, useStatus } from "@/lib/queries";
import { easeOut, seconds } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { openSettings } from "@/nav/Screens";
import { openAsk, samePlace, useNav, type Route } from "@/nav/stack";
import { BackButton } from "./BackButton";
import { Lamp } from "./Lamp";
import { openNotices, useNotices } from "./Notices";
import { Glyph } from "./Hints";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { viewsOf } from "@/nav/sections";

/**
 * The sections, by a stable id (their focus keys) and the key of their name. A section with views
 * (Movies: its Spotlight and its wall, nav/sections) opens on the first and is lit on any of them.
 */
const SECTIONS = [
  { id: "home", label: "sections.home", route: { screen: "home" } },
  { id: "movies", label: "sections.movies", route: { screen: "spotlight", kind: "movie" } },
  { id: "shows", label: "sections.shows", route: { screen: "wall", kind: "show" } },
  { id: "other", label: "sections.other", route: { screen: "wall", kind: "other" } },
] as const satisfies Array<{ id: string; label: string; route: Route }>;

const PHASE = {
  scanning: "jobs.scanning",
  identifying: "jobs.identifying",
  probing: "jobs.probing",
  rescoring: "jobs.rescoring",
  translating: "jobs.translating",
  thumbnails: "jobs.thumbnails",
  reception: "jobs.reception",
  freshening: "jobs.freshening",
} as const satisfies Record<RefreshPhase, string>;

/** "Scanning, 214 files", "Looking up titles", or the last error; null when there is nothing to say. */
export function jobLine(job: JobStatus | null): string | null {
  if (job === null) return null;
  if (job.phase !== null) {
    return job.phase === "scanning" && job.done > 0 ? t("jobs.scanningFiles", { count: job.done }) : t(PHASE[job.phase]);
  }
  return job.last_error ? plain(job.last_error) : null;
}

function SettingsIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="size-(--bar-icon)" fill="none">
      <path
        d="M4 7h10M18 7h2M4 17h4M12 17h8"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <circle cx="16" cy="7" r="2.2" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="10" cy="17" r="2.2" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

/**
 * The notices as a wall label: blank with nothing waiting, else how many are, and a lit lamp at its
 * corner while any is new. It keeps its size whatever it says, so the bar never moves.
 */
function NoticesIcon({ count, fresh }: { count: number; fresh: boolean }) {
  return (
    <span aria-hidden className="relative size-(--bar-icon)">
      <svg viewBox="0 0 24 24" className="size-full" fill="none">
        <rect x="3.5" y="5.5" width="17" height="13" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
        {count === 0 && <path d="M7.5 10.5h9M7.5 13.5h5.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />}
        {count > 0 && (
          <text x="12" y="12.5" fontSize="9.5" textAnchor="middle" dominantBaseline="central" fill="currentColor" className="font-display font-title tabular-nums">
            {count > 9 ? "9+" : count}
          </text>
        )}
      </svg>
      <span
        className={cn(
          "absolute top-[12%] right-[2%] size-(--notice-mark) rounded-full bg-lamp shadow-(--notice-glow) transition-opacity duration-(--dur-screen)",
          !fresh && "opacity-0",
        )}
      />
    </span>
  );
}

function BarButton({
  focusKey,
  onSelect,
  className,
  children,
  tip,
  ...rest
}: {
  focusKey: string;
  onSelect: () => void;
  className?: string;
  children: ReactNode;
  /** An icon control's name, shown under it on focus or hover; it names the control too. */
  tip?: string;
  "aria-current"?: "page";
  size?: "md" | "icon";
}) {
  const { ref, props, focused } = useFocusItem<HTMLButtonElement>({ key: focusKey, onSelect });
  const button = (
    <Button
      ref={ref}
      {...props}
      {...rest}
      className={cn("relative h-(--bar-control) focus-visible:bg-transparent focus:text-label", className)}
    >
      {children}
      {focused && <Lamp />}
    </Button>
  );
  if (tip === undefined) return button;
  return (
    <Tooltip type="label">
      <TooltipTrigger render={button} />
      <TooltipContent side="bottom">{tip}</TooltipContent>
    </Tooltip>
  );
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="size-(--bar-field-glyph) shrink-0" fill="none">
      <circle cx="10.5" cy="10.5" r="6" stroke="currentColor" strokeWidth="1.6" />
      <path d="M15 15l5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** A real key typing a letter or digit (`/`, `[` and `]` stay shortcuts; the pad's keys are synthetic and stay its buttons). */
const startsSearch = (e: globalThis.KeyboardEvent) => e.isTrusted && isTypeaheadKey(e) && /^[\p{L}\p{N}]$/u.test(e.key);

/**
 * Looks like a field and opens Ask, as Y, `/` and Ctrl+K do; a letter typed on it starts the search.
 * The bar's widest thing, so it reads from the couch as the way in: the glass, a magnifier, its
 * words, and at its end the button that opens it from anywhere on the device in hand.
 */
function AskField({ label }: { label: string }) {
  const mode = useInputMode();
  const { ref, props, focused } = useFocusItem<HTMLButtonElement>({ key: "ask", onSelect: () => openAsk(), hint: t("hints.search") });
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (startsSearch(e.nativeEvent)) {
      e.preventDefault();
      openAsk(e.key);
      return;
    }
    props.onKeyDown(e);
  };
  return (
    <Button
      ref={ref}
      {...props}
      onKeyDown={onKeyDown}
      aria-haspopup="dialog"
      className={cn(
        "h-(--bar-field-height) w-(--bar-field) min-w-(--bar-field-least) shrink justify-start gap-4 px-(--bar-field-pad)",
        "border border-label-faint/45 bg-(--bar-field-fill) text-(length:--size-bar-field) font-normal text-label-dim",
        "transition-[border-color,background-color,color] hover:border-label-dim hover:text-label",
        focused && "border-lamp bg-(--cue-lit) text-label hover:border-lamp",
      )}
    >
      <SearchIcon />
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {mode !== "pointer" && (
        <span aria-hidden className="flex shrink-0 items-center gap-1 opacity-80">
          <Glyph action="ask" mode={mode} />
        </span>
      )}
    </Button>
  );
}

/**
 * Down from the bar with nothing within reach below (a screen set to the left, under the ask field
 * on the right) enters the screen at its first group that takes focus, as if from straight above.
 */
function intoScreen(dir: Dir): void {
  const from = document.activeElement;
  if (dir[1] !== 1 || !(from instanceof HTMLElement)) return;
  const at = from.getBoundingClientRect();
  for (const g of liveGroups()) if (g.id !== "topbar" && g.enter(at, dir)) return;
}

export function TopBar() {
  const t = useT();
  const root = useNav((s) => s.entries[0]!.route);
  const stacked = useNav((s) => s.entries.length > 1);
  const { replaceRoot, toRoot, back } = useNav.getState();
  const fade = { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: seconds("--dur-screen"), ease: easeOut() } };
  const { data: status } = useStatus();
  const job = jobLine(useJobStatus());
  const { notices } = useNotices();
  const fresh = notices.some((n) => !n.seen);

  return (
    <header className="fixed inset-x-0 top-0 z-30 h-(--bar-height) px-edge">
      <FocusGroup id="topbar" orientation="horizontal" onEdge={intoScreen} className="flex h-full items-center gap-12">
        {/* Back takes the mark's place, so the sections never move. */}
        <div className="flex h-full w-(--bar-lead) shrink-0 items-center">
          {stacked ? (
            <motion.div key="back" {...fade} className="-ml-4">
              <BackButton focusKey="back" onBack={back} />
            </motion.div>
          ) : (
            <motion.span
              key="mark"
              {...fade}
              className="font-display text-(length:--size-bar-mark) font-title tracking-title text-label [font-stretch:var(--stretch-mark)]"
            >
              Exhibit
            </motion.span>
          )}
        </div>

        <nav aria-label={t("sections.label")} className="-ml-4 flex items-center gap-1">
          {SECTIONS.map(({ id, label, route }) => {
            const here = samePlace(root, route) || (viewsOf(route)?.some((v) => samePlace(root, v.route)) ?? false);
            return (
              <BarButton
                key={id}
                focusKey={`section:${id}`}
                aria-current={here ? "page" : undefined}
                className={cn("px-5 text-(length:--size-bar)", here && "text-label")}
                // The section already under the stack returns as it was left.
                onSelect={() => (here ? toRoot() : replaceRoot(route))}
              >
                {t(label)}
              </BarButton>
            );
          })}
        </nav>

        <div className="ml-auto flex min-w-0 items-center gap-(--bar-gap)">
          {job !== null && (
            <p role="status" className="max-w-(--bar-job) min-w-0 truncate font-display text-caption text-label-faint">
              {job}
            </p>
          )}
          <AskField label={status?.agent_key ? t("topBar.ask") : t("topBar.search")} />
          <BarButton
            focusKey="notices"
            size="icon"
            className={cn("size-(--bar-control)", notices.length > 0 && "text-label")}
            tip={notices.length > 0 ? t("notices.waiting", { count: notices.length }) : t("notices.title")}
            onSelect={openNotices}
          >
            <NoticesIcon count={notices.length} fresh={fresh} />
          </BarButton>
          <BarButton
            focusKey="settings"
            size="icon"
            className="size-(--bar-control)"
            tip={t("topBar.settings")}
            onSelect={openSettings}
          >
            <SettingsIcon />
          </BarButton>
        </div>
      </FocusGroup>
    </header>
  );
}
