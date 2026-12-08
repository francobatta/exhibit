import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Our type scale, faces and weights replace Tailwind's, so tailwind-merge must know `text-title` is
// a size, not a colour, and that `font-reading` (a face) and `font-text` (a weight) do not clash.
const merge = extendTailwindMerge({
  extend: {
    theme: {
      text: ["caption", "body", "lead", "heading", "title", "display", "hero"],
      font: ["display", "reading"],
      "font-weight": ["text", "ui", "title", "poster"],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs));
}
