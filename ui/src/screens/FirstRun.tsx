// First run: Settings walked through in order. The rail on the left names the steps, the one open
// lit and those passed dim (a step can be skipped, so none claims to be done); the step beside it says what it is for and shows the same boxes
// Settings does, with one main action and Skip. A folder (added at once, so the library fills in
// behind the next steps); the media tools that were not found (a step only when one is missing);
// the TMDB key, only for a build without one of its own; signing in for the public's scores, while
// a service that brings them waits for it; and the owner's AI agent. Finishing, or skipping the
// last step, goes Home. B goes back a step.

import { useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { BackButton } from "@/components/BackButton";
import { ChatApps } from "@/components/ChatApps";
import { FocusButton } from "@/components/FocusButton";
import { useBrowse } from "@/components/FolderBrowser";
import { Folders } from "@/components/Folders";
import { Tmdb } from "@/components/Services";
import { ServiceMark } from "@/components/ServiceMark";
import { line, SettingBox } from "@/components/SettingParts";
import { SignIn } from "@/components/SignIn";
import { ToolBox } from "@/components/ToolBox";
import { useSetToolPath } from "@/components/ToolLines";
import { DownloadBox } from "@/components/ToolsDownload";
import { notify } from "@/lib/notices";
import { focusItem } from "@/focus/bridge";
import { FocusGroup, FocusScope } from "@/focus/react";
import { useT } from "@/i18n";
import * as api from "@/lib/api";
import { isConnected } from "@/lib/actions";
import { plain, type ServiceView, type Source, type Tool, type ToolStatus } from "@/lib/api";
import { listed } from "@/lib/format";
import { easeOut, focusSpring, length, seconds } from "@/lib/motion";
import { keys, useServices, useStatus, useTools, useToolsDownload } from "@/lib/queries";
import { toolFound } from "@/lib/tools";
import { cn } from "@/lib/utils";
import { useNav } from "@/nav/stack";

type Step = "folder" | "tools" | "tmdb" | "scores" | "agent";

/** Where focus lands as each step opens: its main action, or the key's field. */
const LANDING: Record<Step, string> = {
  folder: "first:folder:main",
  tools: "first:tools:main",
  tmdb: "first:tmdb:field",
  scores: "first:scores:sign-in",
  agent: "first:agent:claude",
};

/** The service that brings the public's scores and waits for the owner to sign in, if any. */
const awaitingSignIn = (services: ServiceView[]): ServiceView | null =>
  services.find((s) => s.needs.includes("sign_in") && s.provides.includes("reception") && !isConnected(s)) ?? null;

/** The tools not found. */
const missingOf = (tools: ToolStatus[]): Tool[] => tools.filter((t) => !toolFound(t)).map((t) => t.tool);

export function FirstRun() {
  // Detected afresh as first run opens.
  const tools = useTools().data;
  const [step, setStep] = useState<Step>("folder");
  // The tools the tools step offers, fixed by the first detection, so the steps (and their count)
  // are known from the start and a tool set there stays in view, now found.
  const [missing, setMissing] = useState<Tool[] | null>(null);
  if (missing === null && tools !== undefined) setMissing(missingOf(tools));
  // Whether the key and sign-in steps are wanted, fixed once known like the tools.
  const status = useStatus();
  const services = useServices();
  const [later, setLater] = useState<{ tmdb: boolean; scores: ServiceView | null } | null>(null);
  const servicesKnown = services.data !== undefined || services.isError;
  if (later === null && status.data !== undefined && servicesKnown) {
    setLater({ tmdb: !status.data.tmdb_key, scores: awaitingSignIn(services.data ?? []) });
  }

  const steps: Step[] = [
    "folder",
    ...((missing?.length ?? 0) > 0 ? (["tools"] as const) : []),
    ...(later?.tmdb ? (["tmdb"] as const) : []),
    ...(later?.scores ? (["scores"] as const) : []),
    "agent",
  ];
  const finish = () => useNav.getState().replaceRoot({ screen: "home" });
  const go = (delta: 1 | -1) => setStep(steps[steps.indexOf(step) + delta] ?? step);
  const next = () => (steps.indexOf(step) + 1 < steps.length ? go(1) : finish());
  const known = missing !== null && later !== null;
  const back = step === "folder" ? undefined : () => go(-1);
  // Going back to a step lands where focus last was in it.
  const left = useRef<Partial<Record<Step, string>>>({});
  const sources = status.data?.sources ?? [];

  return (
    <FocusScope
      key={step}
      id={`first-run-${step}`}
      restoreKey={left.current[step] ?? LANDING[step]}
      onFocusKey={(key) => key !== "first:back" && (left.current[step] = key)}
      onBack={back}
    >
      <div className="scale-large absolute inset-0 grid grid-cols-[var(--settings-rail)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-x-20 px-edge pt-bar">
        {/* Back to the step before, where the bar's Back stands on other screens. */}
        {back && (
          <FocusGroup id="first-back" orientation="horizontal" className="absolute inset-x-0 top-0 flex h-bar items-center px-edge">
            <BackButton focusKey="first:back" onBack={back} className="-ml-4" />
          </FocusGroup>
        )}
        <Rail steps={known ? steps : null} at={step} />
        <Stage key={step}>
          {step === "folder" && <FolderStep sources={sources} onNext={next} />}
          {step === "tools" && tools !== undefined && missing !== null && <ToolsStep missing={missing} tools={tools} onNext={next} />}
          {step === "tmdb" && <TmdbStep onDone={next} />}
          {step === "scores" && later?.scores && <ScoresStep service={later.scores} onNext={next} />}
          {step === "agent" && <AgentStep onNext={next} />}
        </Stage>
      </div>
    </FocusScope>
  );
}

/**
 * The steps down the left, in Settings' rail type: the one open lit, with the lamp's bar beside it
 * gliding there from the step before; those passed dim. It waits for the tools to be
 * detected, so the steps never change under the owner.
 */
function Rail({ steps, at }: { steps: Step[] | null; at: Step }) {
  const t = useT();
  const names: Record<Step, string> = {
    folder: t("settings.folders"),
    tools: t("settings.tools"),
    tmdb: t("settings.tmdb"),
    scores: t("firstRun.railScores"),
    agent: t("settings.agents"),
  };
  const here = steps?.indexOf(at) ?? 0;
  return (
    <nav aria-label={t("firstRun.steps")} className="flex flex-col gap-10 pt-4">
      <p className="h-[1lh] font-display text-body text-label-faint">{steps && t("firstRun.step", { at: here + 1, of: steps.length })}</p>
      <ol className="flex flex-col gap-10 pl-8">
        {steps?.map((s, i) => (
          <li
            key={s}
            aria-current={s === at ? "step" : undefined}
            className={cn(
              "relative flex items-center gap-4 font-display text-title leading-(--lead-title) font-title tracking-title",
              i < here ? "text-label-dim" : i === here ? "text-label" : "text-label-faint",
            )}
          >
            {s === at && (
              <motion.span
                layoutId="first-run-marker"
                transition={focusSpring()}
                aria-hidden
                className="absolute top-0 -left-8 h-full w-(--settings-marker) rounded-full bg-lamp"
              />
            )}
            {names[s]}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** A step's side: it rises into place as it opens, and scrolls on its own when it is long. */
function Stage({ children }: { children: ReactNode }) {
  return (
    <motion.div
      className="scroll-fade min-h-0 overflow-y-auto pt-4 pb-edge"
      initial={{ opacity: 0, y: length("--shift-screen") }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: seconds("--dur-screen"), ease: easeOut() }}
    >
      <div className="flex max-w-(--settings-measure) flex-col gap-10">{children}</div>
    </motion.div>
  );
}

function Heading({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex max-w-measure flex-col gap-5">
      <h1 className="font-display text-display font-title tracking-display text-label">{title}</h1>
      <div className="flex flex-col gap-3 font-reading text-lead leading-reading text-label-dim">{children}</div>
    </div>
  );
}

/** A quiet button standing alone at the start of a row: its words line up with the boxes above. */
const flush = "-ml-(--control-pad)";

/** The step's buttons: the main action first, then the others, and Skip last. */
function Actions({ step, children }: { step: Step; children: ReactNode }) {
  return (
    <FocusGroup id={`first-${step}-actions`} orientation="horizontal" className="flex flex-wrap gap-3">
      {children}
    </FocusGroup>
  );
}

function FolderStep({ sources, onNext }: { sources: Source[]; onNext: () => void }) {
  const t = useT();
  const client = useQueryClient();
  const { browser, browse } = useBrowse();
  const add = () =>
    browse({
      mode: "folder",
      title: t("settings.addAFolder"),
      placeholder: t("settings.typeFolder"),
      onPick: (path) => {
        // Adding queues the folder's first scan: the library fills in behind the next steps.
        api.addSource(path).then(
          () => void client.invalidateQueries({ queryKey: keys.library }),
          (e: unknown) => notify.problem(plain(e)),
        );
      },
    });
  const some = sources.length > 0;
  return (
    <>
      <Heading title={t("firstRun.welcome")}>
        <p>{t("firstRun.welcomeBody")}</p>
      </Heading>
      {some && (
        <div className="flex flex-col gap-4">
          <Folders id="first:folders" sources={sources} />
          <p className={line}>{t("firstRun.reading", { count: sources.length })}</p>
        </div>
      )}
      <Actions step="folder">
        {some ? (
          <>
            <FocusButton focusKey="first:folder:main" variant="solid" onSelect={onNext}>
              {t("common.continue")}
            </FocusButton>
            <FocusButton focusKey="first:folder:more" onSelect={add}>
              {t("firstRun.addAnother")}
            </FocusButton>
          </>
        ) : (
          <>
            <FocusButton focusKey="first:folder:main" variant="solid" onSelect={add}>
              {t("settings.addFolder")}
            </FocusButton>
            <FocusButton focusKey="first:folder:skip" variant="plain" onSelect={onNext}>
              {t("common.skip")}
            </FocusButton>
          </>
        )}
      </Actions>
      {browser}
    </>
  );
}

function ToolsStep({ missing, tools, onNext }: { missing: Tool[]; tools: ToolStatus[]; onNext: () => void }) {
  const t = useT();
  const { browser, choose, set } = useSetToolPath();
  const { status } = useToolsDownload();
  const shown = tools.filter((t) => missing.includes(t.tool));
  const allFound = shown.every(toolFound);
  const running = status?.running ?? false;
  // A finished download is ready at once, before the tools are detected again, so the button
  // never shows its old words on the way to Continue.
  const ready = (allFound || status?.outcome?.kind === "done") && !running;
  // The download done, the press that started it goes on: focus passes from the box to Continue.
  useEffect(() => {
    if (ready && document.activeElement?.closest('[data-focus-group="first-tools-download"]')) focusItem("first:tools:main");
  }, [ready]);
  return (
    <>
      <Heading title={t("firstRun.tools")}>
        <p>{t("firstRun.toolsBody", { count: shown.length })}</p>
      </Heading>
      <div className="flex flex-col gap-4">
        {/* Until the tools are here, the download is the step's main action. */}
        <FocusGroup id="first-tools-download" orientation="vertical">
          <DownloadBox tools={tools} focusKey={ready ? "first:tools:download" : "first:tools:main"} />
        </FocusGroup>
        {shown.map((tool) => (
          <ToolBox key={tool.tool} tool={tool} onChoose={() => choose(tool.tool)} onClear={() => void set(tool.tool, null)} />
        ))}
      </div>
      <Actions step="tools">
        {ready ? (
          <FocusButton focusKey="first:tools:main" variant="solid" onSelect={onNext}>
            {t("common.continue")}
          </FocusButton>
        ) : (
          // The download carries on behind the next step, like the folder's scan.
          <FocusButton focusKey="first:tools:skip" variant="plain" onSelect={onNext} className={flush}>
            {running ? t("common.continue") : t("common.skip")}
          </FocusButton>
        )}
      </Actions>
      {browser}
    </>
  );
}

function TmdbStep({ onDone }: { onDone: () => void }) {
  const t = useT();
  return (
    <>
      <Heading title={t("settings.tmdbKey")}>
        <p>{t("firstRun.tmdbBody")}</p>
        <p>{t("firstRun.tmdbHow")}</p>
      </Heading>
      <Tmdb status={{ tmdb_own_key: false, tmdb_builtin: false }} focusPrefix="first:tmdb" onSaved={onDone} />
      <Actions step="tmdb">
        <FocusButton focusKey="first:tmdb:skip" variant="plain" onSelect={onDone} className={flush}>
          {t("common.skip")}
        </FocusButton>
      </Actions>
    </>
  );
}

/**
 * What critics and audiences think, on every film: the service that brings it, in its box as
 * Settings shows it, signed in to by scanning a code with a phone. Approving it, or skipping, goes on.
 */
function ScoresStep({ service, onNext }: { service: ServiceView; onNext: () => void }) {
  const t = useT();
  const origins = listed(service.origins.map((o) => o.name));
  return (
    <>
      <Heading title={t("firstRun.scoresTitle")}>
        <p>{t("firstRun.scoresBody", { origins, service: service.name })}</p>
        <p>{t("firstRun.scoresHow", { service: service.name })}</p>
      </Heading>
      <SettingBox
        label={service.name}
        mark={
          <span className="grid size-full place-items-center rounded-(--app-mark-round) border border-line text-label">
            <ServiceMark service={service.id} size="plate" />
          </span>
        }
        head={<h2 className="font-display text-title font-title tracking-title text-label">{service.name}</h2>}
      >
        <SignIn id={service.id} name={service.name} focusKey="first:scores:sign-in" onDone={onNext} />
      </SettingBox>
      <Actions step="scores">
        <FocusButton focusKey="first:scores:skip" variant="plain" onSelect={onNext} className={flush}>
          {t("common.skip")}
        </FocusButton>
      </Actions>
    </>
  );
}

/**
 * The owner's AI agent, in the rows AI agents shows in Settings: Claude or ChatGPT in one press,
 * the setup prompt for any other. Once one is done, Continue stands where Skip was, and the row
 * says what to do in the app.
 */
function AgentStep({ onNext }: { onNext: () => void }) {
  const t = useT();
  const [done, setDone] = useState(false);
  const finished = useCallback(() => setDone(true), []);
  return (
    <>
      <Heading title={t("agentSetup.title")}>
        <p>{t("agentSetup.body")}</p>
      </Heading>
      <ChatApps id="first:agent" onDone={finished} />
      <Actions step="agent">
        {done ? (
          <FocusButton focusKey="first:agent:main" variant="solid" onSelect={onNext}>
            {t("common.continue")}
          </FocusButton>
        ) : (
          <FocusButton focusKey="first:agent:skip" variant="plain" onSelect={onNext} className={flush}>
            {t("common.skip")}
          </FocusButton>
        )}
      </Actions>
    </>
  );
}
