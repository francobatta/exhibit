import { Tooltip as Root, TooltipContent as ContentPart } from "@ui-sdk/react/tooltip";
import type { ComponentProps } from "react";
import { remPx, rems } from "@/lib/motion";
import { cn } from "@/lib/utils";

export { TooltipTrigger } from "@ui-sdk/react/tooltip";

/** A short pause before the pointer's tooltip; focus from the pad or the keys shows it at once. */
export function Tooltip(props: ComponentProps<typeof Root>) {
  return <Root delay={300} {...props} />;
}

type Styled<T> = Omit<T, "className"> & { className?: string };

/** A small label on the raised wall, growing out of its control and fading as it goes. */
export function TooltipContent({ className, sideOffset, ...props }: Styled<ComponentProps<typeof ContentPart>>) {
  return (
    <ContentPart
      sideOffset={sideOffset ?? rems("--tip-gap") * remPx()}
      className={cn(
        "z-50 origin-(--transform-origin) rounded-control border border-line bg-wall-raised px-4 py-2",
        "font-display text-body font-ui whitespace-nowrap text-label",
        "transition-[opacity,scale] duration-(--dur-screen)",
        "data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0",
        "data-instant:transition-none motion-reduce:transition-opacity",
        className,
      )}
      {...props}
    />
  );
}
