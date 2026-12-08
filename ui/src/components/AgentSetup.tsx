// Onboarding the owner's AI agent. Claude Desktop takes one press: "Add to Claude" writes Exhibit's
// extension for this exe and this library and hands it to Claude, which asks to install it
// (`add_to_claude`). Any other agent takes the setup line, as a hosted service's setup link: one
// line to paste, which sends the agent to instructions the core writes (`agent_prompt`).

import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useState } from "react";
import { toast } from "@/components/ui/toast";
import { language, useT, type Language } from "@/i18n";
import * as api from "@/lib/api";
import { plain, type ClaudeAdd } from "@/lib/api";

/** The language the agent answers in, named in English for it; none for English. */
const REPLY_IN: Record<Language, string | null> = {
  "en-US": null,
  "es-ES": "Spanish (Spain)",
  "es-MX": "Spanish (Mexico)",
};

/** `copy` writes the instructions afresh and puts the setup prompt on the clipboard; `copied` once it has. */
export function useAgentSetup() {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    api
      .agentPrompt(REPLY_IN[language()])
      .then(writeText)
      .then(
        () => {
          setCopied(true);
          toast(t("agentSetup.copied"));
        },
        (e: unknown) => toast(t("agentSetup.copyFailed", { reason: plain(e) })),
      );
  };
  return { copied, copy };
}

/** `add` hands Exhibit's extension to Claude Desktop; `added` is what happened, for the next step's words. */
export function useAddToClaude() {
  const t = useT();
  const [added, setAdded] = useState<ClaudeAdd | null>(null);
  const add = () => {
    api.addToClaude().then(setAdded, (e: unknown) => toast.error({ title: t("agentSetup.addFailed", { reason: plain(e) }) }));
  };
  return { added, add };
}

/** What to do next after "Add to Claude", in one plain sentence. */
export function useClaudeNext(added: ClaudeAdd | null): string | null {
  const t = useT();
  if (added === null) return null;
  switch (added.how) {
    case "opened":
      return t("agentSetup.addOpened");
    case "shown":
      return t("agentSetup.addShown");
    case "missing":
      return t("agentSetup.addMissing");
  }
}
