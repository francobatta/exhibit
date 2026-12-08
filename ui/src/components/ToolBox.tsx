// A media tool in Settings, framed as an app is in AI agents: its mark and name, with a check once
// it is found or "Not found" until then; what it does (and what goes without it); its facts, each
// under its own label: version, build, source and file. Its actions stand at the box's right edge:
// choose its file by hand, and hand a file chosen by hand back to Exhibit.

import { Fragment } from "react";
import { FocusGroup } from "@/focus/react";
import { useT } from "@/i18n";
import type { ToolStatus } from "@/lib/api";
import { clearLabel, toolFacts, toolFound, toolRole, toolWithout } from "@/lib/tools";
import { cn } from "@/lib/utils";
import { FocusButton } from "./FocusButton";
import { Check, PlateMark } from "./marks";

const GLYPH = {
  mpv: <path d="M8.5 5.5v13l10-6.5z" />,
  ffmpeg: (
    <>
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <path d="M8.5 5v14M15.5 5v14" />
    </>
  ),
} as const;

export function ToolBox({ tool, onChoose, onClear }: { tool: ToolStatus; onChoose: () => void; onClear: () => void }) {
  const t = useT();
  const found = toolFound(tool);
  const facts = toolFacts(tool);
  const key = (part: string) => `tool:${tool.tool}:${part}`;
  return (
    // The whole box is the focus group, so an arrow from above or below meets the box where it is
    // drawn, not only its buttons at the right edge.
    <FocusGroup
      id={`tool-${tool.tool}`}
      orientation="vertical"
      entry={key("set")}
      role="group"
      aria-label={tool.tool}
      data-found={found || undefined}
      className={cn(
        "flex items-start gap-8 rounded-control border px-8 py-6 transition-[border-color] focus-within:border-label-dim",
        found ? "border-line" : "border-label-faint",
      )}
    >
      <span aria-hidden className="size-(--app-mark) shrink-0">
        <PlateMark>{GLYPH[tool.tool]}</PlateMark>
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-5">
        <div className="flex flex-col gap-2">
          <h3 className="flex items-center gap-4 font-display text-title font-title tracking-title text-label">
            {tool.tool}
            {found ? <Check label={t("tools.found")} /> : <span className="text-lead font-ui tracking-normal">{t("tools.notFound")}</span>}
          </h3>
          <p className={cn("max-w-measure font-reading text-lead leading-reading", found ? "text-label-dim" : "text-label")}>
            {found ? toolRole(tool.tool) : `${toolRole(tool.tool)} ${toolWithout(tool.tool)}`}
          </p>
        </div>
        {facts.length > 0 && (
          <dl className="grid grid-cols-[minmax(8rem,max-content)_minmax(0,1fr)] items-baseline gap-x-8 gap-y-2">
            {facts.map((f) => (
              <Fragment key={f.label}>
                <dt className="font-display text-(length:--fact-text) text-label-faint">{f.label}</dt>
                <dd
                  className={cn(
                    "font-display text-label-dim",
                    f.path ? "text-caption [overflow-wrap:anywhere]" : "text-(length:--fact-text) tabular-nums",
                  )}
                >
                  {f.value}
                </dd>
              </Fragment>
            ))}
          </dl>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-stretch gap-3">
        <FocusButton focusKey={key("set")} onSelect={onChoose}>
          {t("tools.choose")}
        </FocusButton>
        {tool.source === "manual" && (
          <FocusButton focusKey={key("clear")} variant="plain" onSelect={onClear}>
            {clearLabel(tool)}
          </FocusButton>
        )}
      </div>
    </FocusGroup>
  );
}
