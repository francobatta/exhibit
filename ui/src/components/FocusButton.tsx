// A button that is a focus item and carries the lamp when focused: the control of a form-like
// screen (Settings, first run, the folder browser). It must sit in a FocusGroup.

import type { ReactNode } from "react";
import { useFocusItem } from "@/focus/react";
import { cn } from "@/lib/utils";
import { Lamp } from "./Lamp";
import { Button } from "./ui/button";

export interface FocusButtonProps {
  focusKey: string;
  onSelect: () => void;
  /**
   * `solid` for the one action that goes ahead, `line` (a soft filled plate) for the others,
   * `plain` for quiet ones, `box` for a whole row drawn as a box on a hairline (an app, the download).
   */
  variant?: "solid" | "line" | "plain" | "box";
  disabled?: boolean;
  /** Back (B, Escape) while this button has focus. */
  onBack?: () => void;
  className?: string;
  children: ReactNode;
}

const focusStyle = {
  solid: "",
  line: "border-transparent bg-label/7 hover:border-transparent hover:bg-label/12 focus:border-lamp focus:bg-lamp/10",
  plain: "focus-visible:bg-transparent focus:text-label",
  box: "focus:border-lamp",
};

export function FocusButton({ focusKey, onSelect, variant = "line", disabled, onBack, className, children }: FocusButtonProps) {
  const { ref, props, focused } = useFocusItem<HTMLButtonElement>({ key: focusKey, onSelect, onBack, disabled });
  return (
    <Button ref={ref} {...props} variant={variant === "box" ? "line" : variant} className={cn("relative aria-disabled:opacity-40", focusStyle[variant], className)}>
      {children}
      {focused && <Lamp />}
    </Button>
  );
}
