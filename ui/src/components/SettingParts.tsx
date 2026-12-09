// The parts Settings and first run are built from: a group with its name and, at its right, the
// group's own buttons; a box, as each tool, app and service stands in one (its mark, its head, then
// what it needs beneath, lined up under its name); and a switch that is a whole row.

import type { KeyboardEvent, ReactNode } from "react";
import { Lamp } from "@/components/Lamp";
import { SwitchRow as SwitchRowPart } from "@/components/ui/switch";
import { useFocusItem } from "@/focus/react";
import { cn } from "@/lib/utils";

/** A line of fact, quiet. */
export const line = "font-display text-(length:--fact-text) text-label-dim [overflow-wrap:anywhere]";
/** A line that needs the owner's eye: an error, or a thing found. */
export const alert = "font-display text-(length:--fact-text) text-label [overflow-wrap:anywhere]";
/** A line of reading text under a name: what a thing is for. */
export const note = "max-w-measure font-reading text-(length:--fact-text) leading-reading text-label-dim";

/** A group of a room: its name, a note when the controls alone would mislead, and its own buttons at the right. */
export function Group({ title, note: text, actions, children }: { title: string; note?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-7">
      <header className="flex items-end gap-8 border-t border-line pt-8" data-rule>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <h2 className="font-display text-heading font-title tracking-title text-label">{title}</h2>
          {text && <p className={note}>{text}</p>}
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}

/**
 * A thing in its box: its mark in the left column; its head (name, switch, state) beside it; and
 * what it needs in rows under the head, lined up with its name. A box that is off is `quiet`: its
 * edge steps back. The edge lights while focus is inside.
 */
export function SettingBox({ label, mark, head, quiet, children }: { label: string; mark: ReactNode; head: ReactNode; quiet?: boolean; children?: ReactNode }) {
  return (
    <section
      aria-label={label}
      data-quiet={quiet || undefined}
      className={cn(
        "grid grid-cols-[var(--app-mark)_minmax(0,1fr)] gap-x-8 rounded-control border px-8 py-6",
        "transition-[border-color] focus-within:border-label-dim",
        quiet ? "border-line/60" : "border-line",
      )}
    >
      <span aria-hidden className={cn("size-(--app-mark) transition-opacity", quiet && "opacity-50")}>
        {mark}
      </span>
      <div className="min-w-0 self-center">{head}</div>
      <div className="col-start-2 flex min-w-0 flex-col gap-6 pt-6 empty:hidden">{children}</div>
    </section>
  );
}

/** A setting turned on or off: its name (and a line under it) at the start, the switch at the row's end. */
export function SwitchRow({
  focusKey,
  name,
  note: text,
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
      {text && <span className={note}>{text}</span>}
    </SwitchRowPart>
  );
}
