// Downloading mpv and ffmpeg in one press: a button on first run, a box in Settings. Either keeps its
// place and its focus while the download runs: its words become the progress, and a line of light
// along its foot (a UI SDK Progress) fills as the bytes arrive. Beside it, where the builds come
// from, and how the last download ended.

import type { DownloadStatus, ToolStatus } from "@/lib/api";
import { useToolsDownload } from "@/lib/queries";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { downloadLabel, downloadNote, downloadOutcome, downloadProgress, downloadShare } from "@/lib/tools";
import { FocusButton } from "./FocusButton";
import { PlateMark } from "./marks";
import { ProgressLine } from "./ui/progress";

/** How far the download has come, 0 to 100, or null while it looks for the build. */
const percent = (s: DownloadStatus): number | null => (s.step?.step === "checking" || s.step === null ? null : downloadShare(s) * 100);

function Fill({ status }: { status: DownloadStatus }) {
  const t = useT();
  return (
    <ProgressLine
      value={percent(status)}
      label={downloadProgress(status) ?? t("tools.checking")}
      className="absolute inset-x-0 bottom-0 overflow-hidden rounded-b-control"
    />
  );
}

/** The button. A press while a download runs does nothing; the words say it is under way. */
export function DownloadButton({
  tools,
  focusKey,
  variant = "line",
}: {
  tools: ToolStatus[];
  focusKey: string;
  variant?: "solid" | "line";
}) {
  useT();
  const { status, start } = useToolsDownload();
  const progress = status && downloadProgress(status);
  return (
    <span className="relative inline-flex">
      <FocusButton focusKey={focusKey} variant={variant} onSelect={start} className="min-w-(--download-control) tabular-nums">
        <span aria-live="polite">{progress ?? downloadLabel(tools)}</span>
      </FocusButton>
      {status?.running && <Fill status={status} />}
    </span>
  );
}

/**
 * Settings' box, as an app's row is in AI agents: the download's mark and name, a line saying where
 * the builds come from (or how far it has come, or how the last one ended), and the action.
 */
export function DownloadBox({ tools, focusKey }: { tools: ToolStatus[]; focusKey: string }) {
  const t = useT();
  const { status, start } = useToolsDownload();
  const progress = status && downloadProgress(status);
  const outcome = status && downloadOutcome(status);
  return (
    <div className="relative">
      <FocusButton focusKey={focusKey} onSelect={start} className="h-auto w-full justify-start gap-8 px-8 py-6 text-left whitespace-normal">
        <span aria-hidden className="size-(--app-mark) shrink-0">
          <PlateMark>
            <path d="M12 4v11" />
            <path d="M7 10.5l5 5 5-5" />
            <path d="M5 20h14" />
          </PlateMark>
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-2">
          <span className="font-display text-title font-title tracking-title text-label">{t("tools.buildsName")}</span>
          <span
            aria-live="polite"
            role={outcome?.failed ? "alert" : undefined}
            className={cn(
              "font-reading text-lead leading-reading font-text tabular-nums",
              outcome?.failed ? "text-label" : "text-label-dim",
            )}
          >
            {progress ?? outcome?.text ?? downloadNote()}
          </span>
        </span>
        <span className={cn("shrink-0 font-display text-lead font-ui", status?.running ? "text-label-faint" : "text-label")}>
          {downloadLabel(tools)}
        </span>
      </FocusButton>
      {status?.running && <Fill status={status} />}
    </div>
  );
}

/** Where the builds come from, then how the last download ended. */
export function DownloadNote() {
  useT();
  const { status } = useToolsDownload();
  const outcome = status && downloadOutcome(status);
  return (
    <div className="flex max-w-measure flex-col gap-2">
      {outcome && (
        <p role={outcome.failed ? "alert" : "status"} className="font-display text-(length:--fact-text) text-label">
          {outcome.text}
        </p>
      )}
      <p className="font-reading text-(length:--fact-text) leading-reading text-label-faint">{downloadNote()}</p>
    </div>
  );
}
