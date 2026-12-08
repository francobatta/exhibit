// The owner's chat apps, one large row each, known at a glance by their own marks: Claude, ChatGPT
// (which carries Codex), and any other agent. Each row says where that app stands with Exhibit, read
// from the app's own files, and pressing it does the one thing that comes next: add Exhibit, add it
// again, or open the page to get the app. Once pressed, the row says what to do in the app.

import type { ReactNode } from "react";
import chatgptMark from "@/assets/brands/chatgpt.png";
import claudeMark from "@/assets/brands/claude.png";
import { useState } from "react";
import { FocusGroup } from "@/focus/react";
import { useT } from "@/i18n";
import * as api from "@/lib/api";
import { plain, type ChatApp } from "@/lib/api";
import { useChatApps } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useAddToChat, useAgentSetup } from "./AgentSetup";
import { FocusButton } from "./FocusButton";
import { toast } from "./ui/toast";

const NAME: Record<ChatApp, string> = { claude: "Claude", chatgpt: "ChatGPT" };

/** The rows, in a vertical focus group `id`; their keys are `<id>:claude`, `<id>:chatgpt`, `<id>:copy`. */
export function ChatApps({ id }: { id: string }) {
  const t = useT();
  const presence = useChatApps().data;
  const { added, add, last, next } = useAddToChat();
  const { copied, copy } = useAgentSetup();
  const [fetching, setFetching] = useState<ChatApp | null>(null);

  const get = (app: ChatApp) =>
    api.getChatApp(app).then(
      () => setFetching(app),
      (e: unknown) => toast.error({ title: t("agentSetup.getFailed", { reason: plain(e) }) }),
    );

  const status = (app: ChatApp): string => {
    const now = presence?.[app];
    // What to do next stays until it is done: Claude's Install pressed, ChatGPT restarted (which
    // Exhibit cannot see, so it stays).
    if (last === app && next && !(app === "claude" && now === "added")) return next;
    if (fetching === app && now === "missing") return t("agentSetup.fetching", { app: NAME[app] });
    switch (now) {
      case "added":
        return t(app === "claude" ? "agentSetup.inClaude" : "agentSetup.inChatGpt");
      case "ready":
        return t("agentSetup.ready");
      case "missing":
        return t("agentSetup.missing");
      default:
        return "";
    }
  };

  const row = (app: ChatApp, mark: ReactNode) => {
    const now = presence?.[app];
    const has = now === "added" || added[app] !== undefined;
    const action =
      now === "missing" ? t("agentSetup.get", { app: NAME[app] }) : has ? t("agentSetup.addAgainShort") : t("agentSetup.addExhibit");
    return (
      <AppRow
        focusKey={`${id}:${app}`}
        mark={mark}
        name={NAME[app]}
        status={status(app)}
        action={action}
        quiet={has && now !== "missing"}
        added={now === "added"}
        onSelect={() => (now === "missing" ? void get(app) : add(app))}
      />
    );
  };

  return (
    <FocusGroup id={id} orientation="vertical" className="flex flex-col gap-4">
      {row("claude", <img src={claudeMark} alt="" className="size-full" />)}
      {row(
        "chatgpt",
        <span className="grid size-full place-items-center rounded-(--app-mark-round) bg-(--brand-black)">
          <img src={chatgptMark} alt="" className="size-[62%]" />
        </span>,
      )}
      <AppRow
        focusKey={`${id}:copy`}
        mark={<AgentMark />}
        name={t("agentSetup.otherName")}
        status={copied ? t("agentSetup.copied") : t("agentSetup.otherBody")}
        action={copied ? t("agentSetup.copyAgain") : t("agentSetup.copy")}
        quiet={copied}
        onSelect={copy}
      />
    </FocusGroup>
  );
}

function AppRow(props: {
  focusKey: string;
  mark: ReactNode;
  name: string;
  status: string;
  action: string;
  /** Done already: the action steps back. */
  quiet: boolean;
  /** The app has Exhibit: a check beside its name. */
  added?: boolean;
  onSelect: () => void;
}) {
  return (
    <FocusButton
      focusKey={props.focusKey}
      onSelect={props.onSelect}
      className="h-auto w-full justify-start gap-8 px-8 py-6 text-left whitespace-normal"
    >
      <span aria-hidden className="size-(--app-mark) shrink-0">
        {props.mark}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="flex items-center gap-4 font-display text-title font-title tracking-title text-label">
          {props.name}
          {props.added && <Check />}
        </span>
        <span aria-live="polite" className="min-h-[1lh] font-reading text-lead leading-reading font-text text-label-dim">
          {props.status}
        </span>
      </span>
      <span className={cn("shrink-0 font-display text-lead font-ui", props.quiet ? "text-label-dim" : "text-label")}>
        {props.action}
      </span>
    </FocusButton>
  );
}

/** Exhibit is in this app: a check in the label's colour, as tall as the name's lowercase. */
function Check() {
  const t = useT();
  return (
    <svg role="img" aria-label={t("agentSetup.addedMark")} viewBox="0 0 24 24" className="size-[0.6em] text-label-dim" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 12.5l5 5L20 6.5" />
    </svg>
  );
}

/** Any other agent: a prompt's mark, drawn in the label's colour on a hairline plate. */
function AgentMark() {
  return (
    <span className="grid size-full place-items-center rounded-(--app-mark-round) border border-line text-label-dim">
      <svg viewBox="0 0 24 24" className="size-[48%]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 7l5 5-5 5" />
        <path d="M13 17h6" />
      </svg>
    </span>
  );
}
