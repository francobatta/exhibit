import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionConfig } from "motion/react";
import { lazy, Suspense, useLayoutEffect, useState } from "react";
import { Backdrop } from "@/components/Backdrop";
import { ConfirmHost } from "@/components/Dialog";
import { NoticeSync, NoticeTray } from "@/components/Notices";
import { Hints } from "@/components/Hints";
import { Intro } from "@/components/Intro";
import { ItemMenuHost } from "@/components/ItemMenu";
import { MatchPickerHost } from "@/components/MatchPicker";
import { PlaybackHost } from "@/components/Playing";
import { ErrorState, Loading } from "@/components/states";
import { TopBar } from "@/components/TopBar";
import { Toaster } from "@/components/ui/toast";
import { FocusRoot } from "@/focus/react";
import { useT } from "@/i18n";
import { plain } from "@/lib/api";
import { LibrarySync, useBoot } from "@/lib/queries";
import { cycleSection, openSettings, Screens } from "@/nav/Screens";
import { openAsk, useNav } from "@/nav/stack";
import { AskHost } from "@/screens/Ask";

// Development only: every work component on one wall (screens/Gallery.tsx). Not in production builds.
const gallery =
  import.meta.env.DEV &&
  (new URLSearchParams(location.search).has("gallery") || import.meta.env.VITE_EXHIBIT_GALLERY === "1");
const Gallery = gallery ? lazy(() => import("@/screens/Gallery").then((m) => ({ default: m.Gallery }))) : null;

function Shell() {
  const t = useT();
  const boot = useBoot();
  const firstRun = boot.data?.firstRun === true;
  // First run replaces the root before anything paints, so Home never shows under it.
  const [routed, setRouted] = useState(false);
  useLayoutEffect(() => {
    if (!firstRun || routed) return;
    useNav.getState().replaceRoot({ screen: "firstRun" });
    setRouted(true);
  }, [firstRun, routed]);
  // First run is its own flow: no sections to offer until it is done.
  const onFirstRun = useNav((s) => s.entries[0]!.route.screen === "firstRun");

  if (boot.isPending) return <Loading label={t("app.opening")} />;
  if (boot.isError) {
    return (
      <div className="pt-bar">
        <ErrorState
          message={plain(boot.error)}
          hint={t("app.openFailed")}
          action={{ label: t("common.tryAgain"), onAction: () => boot.refetch() }}
        />
      </div>
    );
  }
  if (firstRun && !routed) return null;
  return (
    <>
      {Gallery ? (
        <Suspense fallback={<Loading />}>
          <Gallery />
        </Suspense>
      ) : (
        <Screens />
      )}
      {!onFirstRun && <TopBar />}
      {!onFirstRun && <NoticeSync />}
    </>
  );
}

export default function App() {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 30_000 } } }),
  );
  return (
    <QueryClientProvider client={client}>
      <MotionConfig reducedMotion="user">
        <FocusRoot
          onAsk={() => openAsk()}
          onSection={cycleSection}
          onSettings={openSettings}
        />
        <LibrarySync />
        <Backdrop />
        <Shell />
        <AskHost />
        <ItemMenuHost />
        <MatchPickerHost />
        <ConfirmHost />
        <NoticeTray />
        <PlaybackHost />
        <Hints />
        <Toaster />
        <Intro />
      </MotionConfig>
    </QueryClientProvider>
  );
}
