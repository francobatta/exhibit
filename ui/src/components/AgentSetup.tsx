// Onboarding the owner's AI agent. Claude Desktop takes one press: "Add to Claude" writes Exhibit's
// extension for this exe and this library and hands it to Claude, which asks to install it
// (`add_to_claude`). So does the ChatGPT desktop app: "Add to ChatGPT" puts Exhibit in its settings,
// which Codex shares (`add_to_chatgpt`). Any other agent takes the setup line, as a hosted service's setup link: one
// line to paste, which sends the agent to instructions the core writes (`agent_prompt`).

import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useState } from "react";
import { toast } from "@/components/ui/toast";
import { language, useT, type Language } from "@/i18n";
import * as api from "@/lib/api";
import { plain, type ChatApp, type ChatGptAdd, type ClaudeAdd } from "@/lib/api";
import { useQueryClient } from "@tanstack/react-query";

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

type Added = { claude?: ClaudeAdd; chatgpt?: ChatGptAdd };

/**
 * `add(app)` puts Exhibit in Claude Desktop (its extension, which Claude asks to install) or in the
 * ChatGPT desktop app (its settings, shared with Codex). `added` is what each press did, `next` the
 * sentence for the last one, and `done` whether either app now has Exhibit or is about to.
 */
export function useAddToChat() {
  const t = useT();
  const [added, setAdded] = useState<Added>({});
  const [last, setLast] = useState<ChatApp | null>(null);
  const client = useQueryClient();
  const add = (app: ChatApp) => {
    const pressed: Promise<Added> =
      app === "claude" ? api.addToClaude().then((claude) => ({ claude })) : api.addToChatGpt().then((chatgpt) => ({ chatgpt }));
    pressed.then(
      (a) => {
        setAdded((was) => ({ ...was, ...a }));
        setLast(app);
        void client.invalidateQueries({ queryKey: ["chatApps"] });
      },
      (e: unknown) =>
        toast.error({ title: t(app === "claude" ? "agentSetup.addFailed" : "agentSetup.chatGptFailed", { reason: plain(e) }) }),
    );
  };
  const done =
    (added.claude !== undefined && added.claude.how !== "missing") || added.chatgpt?.how === "added";
  return { added, add, last, next: useNext(last, added), done };
}

/** What to do next after the last press, in one plain sentence. */
function useNext(last: ChatApp | null, added: Added): string | null {
  const t = useT();
  if (last === "chatgpt" && added.chatgpt) {
    return added.chatgpt.how === "added" ? t("agentSetup.chatGptAdded") : t("agentSetup.chatGptMissing");
  }
  if (last === "claude" && added.claude) {
    switch (added.claude.how) {
      case "opened":
        return t("agentSetup.addOpened");
      case "shown":
        return t("agentSetup.addShown");
      case "missing":
        return t("agentSetup.addMissing");
    }
  }
  return null;
}
