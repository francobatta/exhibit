import { TabsIndicator as IndicatorPart } from "@ui-sdk/react/tabs";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";

/**
 * The lamp bar beside the selected tab of a vertical list, as tall as a title's line. It glides on
 * transform only, and takes its first place without moving.
 */
export function TabsMarker({ className, ...props }: Omit<ComponentProps<typeof IndicatorPart>, "className"> & { className?: string }) {
  return (
    <IndicatorPart
      className={cn(
        "pointer-events-none absolute top-0 left-0 h-(--size-title) w-(--settings-marker) translate-y-(--active-tab-top) rounded-full bg-lamp",
        "transition-transform duration-(--dur-open) ease-(--curve-out) motion-reduce:transition-none",
        "data-[activation-direction=none]:transition-none not-data-visible:opacity-0",
        className,
      )}
      {...props}
    />
  );
}
