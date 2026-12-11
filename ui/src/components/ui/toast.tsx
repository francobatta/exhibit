import { useEffect, useState, type CSSProperties } from "react";
import { Toast, ToastAction, ToastDescription, ToastRegion, ToastTitle } from "@ui-sdk/react/toast";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { buttonVariants } from "./button";

/** A notice as a wall label: the toast and the tray's entries are the same placard. */
export const placard = "flex items-start gap-5 rounded-control border border-line bg-wall-raised px-6 py-5";
export const placardTitle = "font-display text-body font-ui text-label";
export const placardBody = "font-reading text-body leading-reading text-label-dim";

/** The small lamp beside a notice the owner has not seen; a seen one keeps its place, unlit. */
export function NewMark({ lit }: { lit: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "mt-[0.55em] size-(--notice-mark) shrink-0 rounded-full transition-opacity duration-(--dur-screen)",
        lit ? "bg-lamp shadow-(--notice-glow)" : "opacity-0",
      )}
    />
  );
}

/**
 * Where notices appear as they arrive (lib/notices): the foot of the right-hand rail, standing on
 * the hint line, clear of the hero's artwork and placard, at the foot of the column the tray opens
 * over. The newest is in front at the bottom; older ones are an edge above it until the stack is
 * hovered or focused. Place once at the app root.
 */
export function Toaster() {
  const t = useT();
  const away = useAway();
  return (
    <ToastRegion
      side="bottom"
      align="end"
      maxVisible={3}
      shortcut={null}
      aria-label={t("notices.title")}
      data-away={away || undefined}
      className={cn(
        "fixed right-edge bottom-(--toast-floor) z-50 h-(--toast-front-height) w-(--rail)",
        "data-expanded:h-[calc(var(--toast-stack-height)+(var(--toast-count)-1)*0.75rem)]",
      )}
    >
      {(item) => (
        <Toast
          className={cn(
            placard,
            "absolute inset-x-0 bottom-0 z-[calc(10-var(--toast-index))] h-(--toast-height) origin-top overflow-hidden select-none",
            "-translate-y-[calc(var(--toast-index)*0.75rem)] scale-[calc(1-var(--toast-index)*0.04)]",
            "transition-[translate,scale,opacity] duration-(--dur-screen) *:transition-opacity *:duration-(--dur-screen)",
            "not-data-front:not-data-expanded:h-(--toast-front-height) not-data-front:not-data-expanded:opacity-60 not-data-front:not-data-expanded:*:opacity-0",
            "data-expanded:-translate-y-[calc(var(--toast-offset)+var(--toast-index)*0.75rem)] data-expanded:scale-100",
            "data-starting-style:translate-y-4 data-starting-style:opacity-0 data-ending-style:opacity-0",
            "motion-reduce:transition-opacity",
          )}
        >
          <NewMark lit />
          {/* A long path (a drive's folder) wraps anywhere rather than running past the edge. */}
          <div className="flex min-w-0 flex-1 flex-col gap-1 wrap-anywhere">
            <ToastTitle className={placardTitle} />
            <ToastDescription className={placardBody} />
          </div>
          <ToastAction className={buttonVariants({ variant: "line", size: "sm" })} />
          {Number.isFinite(item.duration) && (
            <span
              key={item.version}
              aria-hidden
              className="toast-timer"
              style={{ "--toast-ms": `${item.duration}ms` } as CSSProperties}
            />
          )}
        </Toast>
      )}
    </ToastRegion>
  );
}

// The SDK holds toast timers while the window is inactive or hidden; the timer line holds with them.
function useAway(): boolean {
  const [away, setAway] = useState(() => !document.hasFocus() || document.hidden);
  useEffect(() => {
    const check = () => setAway(!document.hasFocus() || document.hidden);
    window.addEventListener("focus", check);
    window.addEventListener("blur", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("focus", check);
      window.removeEventListener("blur", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  return away;
}
