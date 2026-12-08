import { Switch as SwitchPart, SwitchThumb } from "@ui-sdk/react/switch";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

export type SwitchProps = Omit<ComponentProps<typeof SwitchPart>, "className" | "children"> & {
  className?: string;
};

const track = "inline-flex h-(--switch-height) w-(--switch-width) shrink-0 items-center rounded-full border border-line bg-wall/40 p-0.5 transition-[background-color,border-color]";
const thumb = "block size-(--switch-thumb) rounded-full bg-label-dim transition-[translate,background-color] data-checked:translate-x-(--switch-travel) data-checked:bg-lamp";

/** A UI SDK Switch on the wall: a hairline track, the thumb in label paper, lamp white when on. */
export function Switch({ className, ...props }: SwitchProps) {
  return (
    <SwitchPart
      className={cn(
        track,
        "outline-none data-checked:border-label-dim data-checked:bg-label-faint/40 data-disabled:opacity-40",
        className,
      )}
      {...props}
    >
      <SwitchThumb className={thumb} />
    </SwitchPart>
  );
}

/**
 * A setting that is one switch as wide as its row: its words at the start, `aside` (the state in
 * words) and the track at the end. A press anywhere on it turns it, and the d-pad meets it as a row.
 */
export function SwitchRow({ className, children, aside, ...props }: SwitchProps & { children: ReactNode; aside?: ReactNode }) {
  return (
    <SwitchPart
      className={cn("group flex w-full cursor-pointer items-center gap-8 text-left outline-none data-disabled:opacity-40", className)}
      {...props}
    >
      <span className="flex min-w-0 flex-1 flex-col">{children}</span>
      {aside}
      <span aria-hidden className={cn(track, "group-data-checked:border-label-dim group-data-checked:bg-label-faint/40")}>
        <SwitchThumb className={thumb} />
      </span>
    </SwitchPart>
  );
}
