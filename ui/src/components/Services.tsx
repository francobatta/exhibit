// The services in their boxes, in Settings and on first run: TMDB, where the library's details
// come from, and each outside service drawn from what its adapter declares.

import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { confirm } from "@/components/Dialog";
import { FocusButton } from "@/components/FocusButton";
import { useBrowse } from "@/components/FolderBrowser";
import { SecretForm } from "@/components/SecretForm";
import { ServiceMark } from "@/components/ServiceMark";
import { alert, line, note, SettingBox, SwitchRow } from "@/components/SettingParts";
import { SignIn } from "@/components/SignIn";
import { TextField } from "@/components/TextField";
import { TmdbLogo } from "@/components/TmdbLogo";
import { Check, PlateMark } from "@/components/marks";
import { notify } from "@/lib/notices";
import { focusItem } from "@/focus/bridge";
import { FocusGroup } from "@/focus/react";
import { translated, useT } from "@/i18n";
import * as api from "@/lib/api";
import { keyRejected, plain, type ApiError, type LibraryStatus, type ServiceView, type SyncReport } from "@/lib/api";
import { facts, listed, timeOfDay, writeDate } from "@/lib/format";
import { useConnectService, useForgetService, useImportServiceExport, useJobStatus, useSetServiceEnabled } from "@/lib/queries";

/**
 * How the identification started by saving a key ended: its error, if it had one. Watched on the
 * `job-status` events one by one, as the job's start and end can arrive within one render.
 */
function useKeyCheck() {
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const stage = useRef<"idle" | "queued" | "running">("idle");
  useEffect(() => {
    const off = api.onJobStatus((s) => {
      if (stage.current === "queued" && s.phase === "identifying") stage.current = "running";
      else if (stage.current === "running" && s.phase === null) {
        stage.current = "idle";
        setChecking(false);
        setError(s.last_error);
      }
    });
    return () => {
      void off.then((f) => f());
    };
  }, []);
  const start = () => {
    stage.current = "queued";
    setChecking(true);
    setError(null);
  };
  return { checking, error, start };
}

/** The identification's failure as Settings says it, beside the key: a rejected key says to check it here. */
export function keyError(e: ApiError, t: ReturnType<typeof useT>): string {
  return keyRejected(e) ? t("settings.keyRejected") : plain(e);
}


/**
 * TMDB, where the library's details come from: its logo and the notice its terms ask for, which
 * key is in use, and the owner's own key. A build with a key of its own needs nothing here; the
 * owner's key, when set, is used instead, and removing it goes back to Exhibit's.
 */
export function Tmdb({ status, focusPrefix = "tmdb", onSaved }: { status: Pick<LibraryStatus, "tmdb_own_key" | "tmdb_builtin">; focusPrefix?: string; onSaved?: () => void }) {
  const t = useT();
  const check = useKeyCheck();
  const own = status.tmdb_own_key;
  const builtin = status.tmdb_builtin;
  // Exhibit's key is enough: the owner's field waits behind one press.
  const [overriding, setOverriding] = useState(false);
  const saved = () => {
    check.start();
    api.identify("unmatched_and_review").catch((e: unknown) => notify.problem(plain(e)));
    onSaved?.();
  };
  const using = own ? t("settings.tmdbUsingOwn") : builtin ? t("settings.tmdbUsingBuiltin") : t("settings.tmdbNoKey");
  const showForm = own || !builtin || overriding;
  return (
    <SettingBox
      label={t("settings.tmdb")}
      mark={<PlateMark>{KEY_GLYPH}</PlateMark>}
      head={
        <div className="flex flex-col gap-3">
          <TmdbLogo className="h-(--mark-hero-tall) self-start" />
          <p data-tmdb-key={own ? "own" : builtin ? "builtin" : "none"} className={builtin || own ? note : alert}>
            {using}
          </p>
        </div>
      }
    >
      {(check.checking || check.error !== null) && (
        <div className="flex flex-col gap-1.5">
          {check.checking && <p className={line}>{t("settings.checkingKey")}</p>}
          {check.error !== null && (
            <p role="alert" className={alert}>
              {keyError(check.error, t)}
            </p>
          )}
        </div>
      )}
      {showForm ? (
        <SecretForm
          name="tmdb"
          label={builtin ? t("settings.tmdbOwnKey") : t("settings.tmdbKey")}
          isSet={own}
          paste
          focusPrefix={focusPrefix}
          onSaved={() => {
            setOverriding(false);
            saved();
          }}
        />
      ) : (
        <FocusGroup id={`${focusPrefix}-own`} orientation="horizontal" className="flex">
          <FocusButton
            focusKey={`${focusPrefix}:own`}
            onSelect={() => {
              setOverriding(true);
              requestAnimationFrame(() => focusItem(`${focusPrefix}:field`));
            }}
          >
            {t("settings.tmdbUseOwn")}
          </FocusButton>
        </FocusGroup>
      )}
      <p className="font-reading text-body leading-reading text-label-faint">
        {t("settings.tmdbNotice")} <span className="font-display">themoviedb.org</span>
      </p>
    </SettingBox>
  );
}

const KEY_GLYPH = (
  <>
    <circle cx="8" cy="12" r="3.5" />
    <path d="M11.5 12H20M17 12v3M20 12v2.5" />
  </>
);

/** A service's failure in words, from its code ("service.unreachable"): what happened and what to do. */
function serviceError(code: string, t: ReturnType<typeof useT>): string {
  return translated(`errors.${code}`, {}) ?? t("errors.unknown");
}

/** What a service brings, in a line under its name, whether or not it is on. */
function serviceRole(view: ServiceView, t: ReturnType<typeof useT>): string | undefined {
  if (view.provides.includes("activity")) return t("services.roleActivity", { service: view.name });
  if (view.provides.includes("reception")) return t("services.signInNote", { origins: listed(view.origins.map((o) => o.name)) });
  if (view.provides.includes("awards")) return t("services.awardsNote");
  return undefined;
}

/** What an import brought in, each part only when there is something: "49 films logged, 40 rated." */
function importedSentence(r: SyncReport, t: ReturnType<typeof useT>): string {
  const watchlist =
    r.watchlisted > 0
      ? t("services.importedWatchlist", { count: r.watchlisted }) +
        (r.not_in_library > 0 ? ` (${t("services.importedWanted", { count: r.not_in_library })})` : "")
      : null;
  const sentence = facts([
    r.logged > 0 ? t("services.importedLogged", { count: r.logged }) : null,
    r.rated > 0 ? t("services.importedRated", { count: r.rated }) : null,
    r.reviewed > 0 ? t("services.importedReviewed", { count: r.reviewed }) : null,
    watchlist,
  ]);
  return sentence === "" ? "" : `${sentence}.`;
}

const NEWER_AFTER_S = 30 * 24 * 3600;

/**
 * One service in its box, drawn only from what the adapter declares: its mark, name, what it brings
 * and its switch at the top; while it is on, where it stands and what it needs below, with Forget or
 * Sign out at the far end of its last row.
 */
export function ServiceLine({ view }: { view: ServiceView }) {
  const t = useT();
  const { id, name, state } = view;
  const key = (part: string) => `service:${id}:${part}`;
  const { browser, browse } = useBrowse();
  const setEnabled = useSetServiceEnabled();
  const connect = useConnectService();
  const forget = useForgetService();
  const importExport = useImportServiceExport();
  const job = useJobStatus();

  const [username, setUsername] = useState(state.username ?? "");
  const [found, setFound] = useState<{ name: string; count: number } | null>(null);
  const [connectError, setConnectError] = useState<ApiError | null>(null);
  const [step, setStep] = useState(false);
  const [unmatchedShown, setUnmatchedShown] = useState(false);

  const wantsUsername = view.needs.includes("username");
  const wantsSignIn = view.needs.includes("sign_in");
  const signedIn = state.username !== null && state.username !== "";
  // Just signed in: the code gives way to Sign out, which takes the focus.
  const wasSignedIn = useRef(signedIn);
  useEffect(() => {
    if (wantsSignIn && signedIn && !wasSignedIn.current) focusItem(key("forget"));
    wasSignedIn.current = signedIn;
  });
  const canExport = view.needs.includes("export_file") && view.exportPage !== null && state.username !== null;
  const stale = state.export_at !== null && Date.now() / 1000 - state.export_at > NEWER_AFTER_S;

  // Polled while the step is open.
  const file = useQuery({
    queryKey: ["service-export", id],
    queryFn: () => api.findServiceExport(id),
    enabled: canExport && step,
    refetchInterval: step ? 2000 : false,
    staleTime: 0,
    retry: false,
  });
  const waiting = file.data ?? null;

  const unmatched = useQuery({
    queryKey: ["service-unmatched", id, state.unmatched],
    queryFn: () => api.serviceUnmatched(id),
    enabled: unmatchedShown && state.unmatched > 0,
  });

  const closeStep = () => {
    setStep(false);
    focusItem(key("history"));
  };
  const bring = (path: string) => {
    importExport.mutate({ id, path }, { onError: (e) => notify.problem(plain(e)) });
    closeStep();
  };
  const save = () => {
    const typed = username.trim();
    if (typed === "" || connect.isPending) return;
    setConnectError(null);
    setFound(null);
    connect.mutate(
      { id, username: typed },
      { onSuccess: (count) => setFound({ name: typed, count }), onError: (e) => setConnectError(e) },
    );
  };
  const forgetIt = async () => {
    const go = await confirm(
      wantsSignIn
        ? {
            title: t("services.signOut", { service: name }),
            body: t("services.signOutBody", { service: name }),
            confirm: t("services.signOutConfirm"),
          }
        : {
            title: t("services.forgetTitle", { service: name }),
            body: t("services.forgetBody", { service: name }),
            confirm: t("services.forgetConfirm"),
          },
    );
    if (!go) return;
    forget.mutate(
      { id },
      {
        onSuccess: () => {
          setUsername("");
          setFound(null);
          setConnectError(null);
          setStep(false);
        },
        onError: (e) => notify.problem(plain(e)),
      },
    );
  };

  // What matters most, in order: the error, what a connect found, what the last import brought, the watchlist's age.
  const report = canExport ? job?.last_import : null;
  const failed = connectError !== null || state.error !== null;
  const status: string[] = [];
  if (connectError !== null) status.push(plain(connectError));
  else if (state.error !== null) status.push(serviceError(state.error, t));
  else if (found !== null) status.push(t("services.found", { name: found.name, count: found.count }));
  else if (report) {
    const sentence = importedSentence(report, t);
    if (sentence !== "") status.push(sentence);
  }
  if (status.length === 0 && state.export_at !== null) {
    const date = writeDate(new Date(state.export_at * 1000));
    status.push(stale ? t("services.newerExport", { date, service: name }) : t("services.watchlistFrom", { date }));
  }
  // A signed-in service says whose account it reads and what is left of the day's lookups.
  if (wantsSignIn && signedIn && state.error === null) {
    const paused = state.paused_until !== null && state.paused_until * 1000 > Date.now();
    const allowance = paused
      ? t("services.limitUntil", { time: timeOfDay(state.paused_until!) })
      : state.remaining !== null
        ? t("services.lookupsLeft", { count: state.remaining })
        : null;
    status.push([t("services.signedIn", { name: state.username }), allowance].filter(Boolean).join(" "));
  }
  const on = state.enabled;
  const linked = (wantsUsername || wantsSignIn) && signedIn && state.error === null;
  const forgetLabel = wantsSignIn ? t("services.signOut", { service: name }) : t("services.forget", { service: name });
  const canForget = wantsSignIn ? signedIn : wantsUsername && state.username !== null;

  return (
    <SettingBox
      label={name}
      quiet={!on}
      mark={
        <span className="grid size-full place-items-center rounded-(--app-mark-round) border border-line text-label">
          <ServiceMark service={id} size="plate" />
        </span>
      }
      head={
        <FocusGroup id={`service-${id}-switch`} orientation="vertical">
          <SwitchRow
            focusKey={key("enabled")}
            size="title"
            name={
              <span className="flex items-center gap-4">
                {name}
                {on && linked && <Check label={t("services.connectedMark")} />}
              </span>
            }
            note={serviceRole(view, t)}
            on={on}
            state={on ? t("services.on") : t("services.off")}
            onChange={(next) => setEnabled.mutate({ id, on: next }, { onError: (e) => notify.problem(plain(e)) })}
          />
        </FocusGroup>
      }
    >
      {on && (
        <>
          {status.length > 0 && (
            <div className="flex flex-col gap-1.5">
              {status.map((text, i) => (
                <p key={i} role={failed ? "alert" : undefined} className={failed ? alert : line}>
                  {text}
                </p>
              ))}
            </div>
          )}
          {wantsSignIn && !signedIn && <SignIn id={id} name={name} focusKey={key("sign-in")} />}
          {state.unmatched > 0 && (
            <div className="flex flex-col gap-3">
              <p className={line}>{t("services.unmatched", { count: state.unmatched, service: name })}</p>
              {unmatchedShown && (
                <ul className="font-reading text-(length:--fact-text) leading-reading text-label-dim">
                  {(unmatched.data ?? []).map(([title, year]) => (
                    <li key={`${title}:${year}`}>{year === null ? title : `${title} (${year})`}</li>
                  ))}
                </ul>
              )}
              <FocusGroup id={`service-${id}-unmatched`} orientation="horizontal" className="flex">
                <FocusButton focusKey={key("unmatched")} onSelect={() => setUnmatchedShown((shown) => !shown)}>
                  {unmatchedShown ? t("services.hideUnmatched") : t("services.showUnmatched")}
                </FocusButton>
              </FocusGroup>
            </div>
          )}

          {wantsUsername && (
            <FocusGroup id={`service-${id}-username`} orientation="horizontal" entry={key("username")} className="flex items-center gap-3">
              <TextField
                focusKey={key("username")}
                value={username}
                onChange={setUsername}
                onSubmit={save}
                placeholder={t("services.username")}
                className="w-(--key-field)"
              />
              <FocusButton focusKey={key("connect")} onSelect={save} disabled={username.trim() === "" || connect.isPending}>
                {connect.isPending ? t("services.checking") : t("services.connect")}
              </FocusButton>
            </FocusGroup>
          )}

          {canExport && step && (
            <div className="flex flex-col gap-4 rounded-control bg-label/5 px-6 py-5">
              <p className="max-w-measure font-reading text-(length:--fact-text) leading-reading text-label-dim">{t("services.bringHistoryBody", { service: name })}</p>
              {file.data ? <p className={alert}>{t("services.foundExport", { service: name })}</p> : <p className={line}>{t("services.waiting")}</p>}
              <FocusGroup id={`service-${id}-step`} orientation="horizontal" entry={waiting ? key("bring") : key("open")} className="flex flex-wrap gap-3">
                {waiting && (
                  <FocusButton focusKey={key("bring")} variant="solid" onBack={closeStep} onSelect={() => bring(waiting.path)}>
                    {t("services.bringIt")}
                  </FocusButton>
                )}
                <FocusButton focusKey={key("open")} onBack={closeStep} onSelect={() => void api.openExportPage(id).catch((e: unknown) => notify.problem(plain(e)))}>
                  {t("services.openExport", { service: name })}
                </FocusButton>
                <FocusButton
                  focusKey={key("choose")}
                  onBack={closeStep}
                  onSelect={() => browse({ mode: "zip", title: t("services.chooseFileTitle"), placeholder: t("services.typeFile"), onPick: bring })}
                >
                  {t("services.chooseFile")}
                </FocusButton>
              </FocusGroup>
            </div>
          )}

          {(canExport || canForget) && (
            <FocusGroup id={`service-${id}-actions`} orientation="horizontal" className="flex flex-wrap items-center gap-3">
              {canExport && (
                <FocusButton focusKey={key("history")} onSelect={() => setStep((open) => !open)}>
                  {step ? t("services.bringHistoryClose") : t("services.bringHistory")}
                </FocusButton>
              )}
              {canForget && (
                <FocusButton focusKey={key("forget")} className="ml-auto" onSelect={() => void forgetIt()}>
                  {forgetLabel}
                </FocusButton>
              )}
            </FocusGroup>
          )}
        </>
      )}
      {browser}
    </SettingBox>
  );
}
