// The notices tray: what Exhibit has told the owner that is not done with, at the right edge, as
// wide as the rail and over the column where toasts land, so a toast and its entry are the same
// placard in the same place. What the library holds (lib/notices) stands first, most pressing
// first, each with the one action that fixes it; the problems told this session follow, newest
// first, each with Dismiss. A notice the owner has not seen carries a lit lamp, here and on the top
// bar's button; opening the tray sees them all, and they stay lit while it is open. A library
// notice that arrives or grows is told once as a toast (NoticeSync).

import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { FocusButton } from "@/components/FocusButton";
import { DialogTitle } from "@/components/ui/dialog";
import { sheetPanel, sheetVeil } from "@/components/ui/sheet";
import { NewMark, placard, placardBody, placardTitle } from "@/components/ui/toast";
import { FocusGroup, FocusScope } from "@/focus/react";
import { translated, useT } from "@/i18n";
import type { LibraryNotice } from "@/lib/api";
import { dismiss, seeKept, show, useKept, type Notice } from "@/lib/notices";
import { useLibraryNotices, useMarkNoticesSeen, useServices } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { openSettings } from "@/nav/Screens";
import { useNav } from "@/nav/stack";

const useTray = create<{ open: boolean }>()(() => ({ open: false }));

export const openNotices = () => useTray.setState({ open: true });
const closeNotices = () => useTray.setState({ open: false });

function openReview(): void {
  const nav = useNav.getState();
  if (nav.current.screen !== "review") nav.push({ screen: "review" });
}

/** Every notice waiting: the library's, worded, then the problems kept this session. */
export function useNotices(): { notices: Notice[]; ready: boolean } {
  const t = useT();
  const library = useLibraryNotices();
  const services = useServices().data;
  const kept = useKept((s) => s.problems);
  return useMemo(() => {
    const name = (id: string) => services?.find((s) => s.id === id)?.name ?? id;
    const word = (n: LibraryNotice): Notice => {
      const base = { id: n.id, standing: true, seen: n.seen };
      switch (n.kind) {
        case "no_player":
          return {
            ...base,
            problem: true,
            title: t("notices.noPlayer"),
            body: t("notices.noPlayerBody"),
            action: { label: t("notices.getPlayer"), run: () => openSettings("tools") },
          };
        case "drive_away":
          return {
            ...base,
            title: t("notices.driveAway", { path: n.path }),
            body: t("notices.driveAwayBody"),
            action: { label: t("notices.seeFolders"), run: () => openSettings("folders") },
          };
        case "service_failed":
          return {
            ...base,
            problem: true,
            title: t("notices.serviceFailed", { service: name(n.service) }),
            body: translated(`errors.${n.error}`, {}) ?? t("errors.unknown"),
            action: { label: t("notices.openService", { service: name(n.service) }), run: () => openSettings("services") },
          };
        case "review":
          return {
            ...base,
            title: t("notices.review", { count: n.files }),
            body: t("notices.reviewBody", { count: n.files }),
            action: { label: t("notices.reviewThem"), run: openReview },
          };
      }
    };
    return { notices: [...(library.data ?? []).map(word), ...kept], ready: library.isSuccess };
  }, [t, library.data, library.isSuccess, services, kept]);
}

/**
 * Mount once, beside the toasts: tells a library notice as a toast when it arrives or grows while
 * the window is open. What already stood as the window opened waits, lit, in the tray.
 */
export function NoticeSync(): null {
  const { notices, ready } = useNotices();
  const before = useRef<Map<string, boolean> | null>(null);
  useEffect(() => {
    if (!ready) return;
    const standing = notices.filter((n) => n.standing);
    const was = before.current;
    if (was !== null) for (const n of standing) if (!n.seen && (was.get(n.id) ?? true)) show(n);
    before.current = new Map(standing.map((n) => [n.id, n.seen ?? false]));
  }, [notices, ready]);
  return null;
}

const actKey = (n: Notice) => `notice:${n.id}:act`;
const dismissKey = (n: Notice) => `notice:${n.id}:dismiss`;
const firstKey = (n: Notice | undefined) => (n === undefined ? undefined : n.action ? actKey(n) : dismissKey(n));

/** Mount once near the app's root; `openNotices()` opens it. */
export function NoticeTray() {
  const t = useT();
  const open = useTray((s) => s.open);
  const { notices } = useNotices();
  const mark = useMarkNoticesSeen();
  // What was new as the tray opened stays lit while it is open, though it is seen from then on.
  const [lit, setLit] = useState<ReadonlySet<string>>(new Set());
  // An action that leaves for another screen runs once the tray has closed and given focus back.
  const then = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!open) return;
    const fresh = notices.filter((n) => !n.seen);
    setLit(new Set(fresh.map((n) => n.id)));
    const ids = fresh.filter((n) => n.standing).map((n) => n.id);
    if (ids.length > 0) mark.mutate(ids);
    seeKept();
    // Only as it opens: what arrives while it is open stays new for the next time.
  }, [open]);

  const act = (run: () => void) => {
    then.current = run;
    closeNotices();
  };
  const drop = (n: Notice) => {
    if (notices.length === 1) closeNotices();
    dismiss(n.id);
  };

  return (
    <FocusScope
      id="notices"
      modal
      open={open}
      label={t("notices.title")}
      onBack={closeNotices}
      onClosed={() => {
        const run = then.current;
        then.current = null;
        run?.();
      }}
      restoreKey={firstKey(notices[0])}
      fallbackKey={firstKey(notices[0])}
      initialFocus={notices.length === 0 ? "content" : "none"}
      className={cn(sheetPanel, "w-(--notice-tray) bg-wall")}
      backdropClassName={sheetVeil}
    >
      <header className="px-edge pt-(--space-light) pb-8">
        <DialogTitle className="text-title">{t("notices.title")}</DialogTitle>
      </header>
      {notices.length === 0 ? (
        <div className="flex flex-col gap-3 px-edge">
          <p className={cn(placardTitle, "text-lead")}>{t("notices.empty")}</p>
          <p className={placardBody}>{t("notices.emptyBody")}</p>
        </div>
      ) : (
        <ol className="scroll-fade flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-edge pb-edge">
          {notices.map((n) => (
            <li key={n.id} className={cn(placard, "transition-[border-color]", lit.has(n.id) && "border-label-faint")}>
              <NewMark lit={lit.has(n.id)} />
              <div className="flex min-w-0 flex-1 flex-col gap-1 wrap-anywhere">
                <h3 className={placardTitle}>{n.title}</h3>
                {n.body && <p className={placardBody}>{n.body}</p>}
                <FocusGroup id={`notice-${n.id}`} orientation="horizontal" className="mt-4 flex flex-wrap gap-3">
                  {n.action && (
                    <FocusButton focusKey={actKey(n)} onSelect={() => act(n.action!.run)}>
                      {n.action.label}
                    </FocusButton>
                  )}
                  {!n.standing && (
                    <FocusButton focusKey={dismissKey(n)} variant="plain" onSelect={() => drop(n)}>
                      {t("notices.dismiss")}
                    </FocusButton>
                  )}
                </FocusGroup>
              </div>
            </li>
          ))}
        </ol>
      )}
    </FocusScope>
  );
}
