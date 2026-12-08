import { Progress, ProgressIndicator, ProgressTrack } from "@ui-sdk/react/progress";
import { cn } from "@/lib/utils";

/**
 * A UI SDK Progress drawn as a line of light along the foot of what it measures: `value` from 0 to
 * 100, or null while how far is unknown. The SDK sets the indicator's width; the fill is scaled
 * from `--progress-value` instead, so it moves on transform only.
 */
export function ProgressLine({ value, label, className }: { value: number | null; label: string; className?: string }) {
  return (
    <Progress value={value} aria-label={label} className={cn("pointer-events-none", className)}>
      <ProgressTrack className="h-0.5 w-full overflow-hidden">
        <ProgressIndicator
          className={cn(
            "h-full w-full! origin-left bg-label/70 [scale:var(--progress-value,0%)_1]",
            "transition-[scale] duration-(--dur-open) ease-(--curve-out) motion-reduce:transition-none",
            "data-indeterminate:opacity-30 data-indeterminate:[scale:1]",
          )}
        />
      </ProgressTrack>
    </Progress>
  );
}
