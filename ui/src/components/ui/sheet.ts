import { cn } from "@/lib/utils";

/** A sheet standing at the right edge, the full height of the window; give it its width. */
export const sheetPanel = cn(
  "fixed inset-y-0 right-0 z-50 flex max-w-full flex-col border-l border-line text-label outline-none",
  "transition-[opacity,translate] duration-(--dur-screen) ease-out",
  "data-starting-style:translate-x-12 data-starting-style:opacity-0",
  "data-ending-style:translate-x-12 data-ending-style:opacity-0",
  "motion-reduce:transition-opacity",
);

/** Light enough that the screen behind the sheet stays in view. */
export const sheetVeil = cn(
  "fixed inset-0 z-40 bg-wall/45 transition-opacity duration-(--dur-screen)",
  "data-starting-style:opacity-0 data-ending-style:opacity-0",
);
