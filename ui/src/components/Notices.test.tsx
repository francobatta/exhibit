import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { toast } from "@ui-sdk/react/toast";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { activeKey, select, settle, until } from "../../test/app";
import { tauri } from "../../test/setup";
import { NoticeSync, NoticeTray, openNotices } from "@/components/Notices";
import { Toaster } from "@/components/ui/toast";
import { installBridge } from "@/focus/bridge";
import type { LibraryNotice } from "@/lib/api";
import { notify, useKept } from "@/lib/notices";

let standing: LibraryNotice[] = [];
let uninstall: () => void = () => {};

beforeEach(() => {
  uninstall = installBridge();
  standing = [{ id: "review", kind: "review", files: 2, seen: false }];
  tauri.handle("notices", () => standing);
  tauri.handle("mark_notices_seen", () => null);
  tauri.handle("services", () => []);
});
afterEach(() => {
  cleanup();
  uninstall();
  toast.dismiss();
  useKept.setState({ problems: [] });
  document.body.innerHTML = "";
});

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NoticeSync />
      <NoticeTray />
      <Toaster />
    </QueryClientProvider>,
  );
  return client;
}

const toasts = () => [...document.querySelectorAll('[data-slot="toast-title"]')].map((e) => e.textContent);
const entries = () => [...document.querySelectorAll("li h3")].map((e) => e.textContent);

test("what stood as the window opened waits in the tray; what arrives after is told as a toast", async () => {
  const client = mount();
  await settle(120);
  expect(toasts()).toEqual([]);

  standing = [{ id: "player", kind: "no_player", seen: false }, ...standing];
  await act(() => client.invalidateQueries({ queryKey: ["library", "notices"] }));
  await until(() => toasts().length > 0);
  expect(toasts()).toEqual(["Nothing can play yet"]);

  await act(async () => openNotices());
  await settle(120);
  expect(entries()).toEqual(["Nothing can play yet", "2 files need review"]);
  expect(activeKey()).toBe("notice:player:act");
  expect(tauri.calls().find((c) => c.cmd === "mark_notices_seen")?.args).toEqual({ ids: ["player", "review"] });
});

test("a problem is told as a toast and kept in the tray until dismissed", async () => {
  mount();
  await settle(120);
  await act(async () => notify.problem("The folder could not be read"));
  expect(toasts()).toEqual(["The folder could not be read"]);

  await act(async () => openNotices());
  await settle(120);
  expect(entries()).toEqual(["2 files need review", "The folder could not be read"]);

  await act(async () => {
    (document.querySelector('[data-focus-key="notice:The folder could not be read:dismiss"]') as HTMLElement).focus();
  });
  await select();
  await settle(120);
  expect(entries()).toEqual(["2 files need review"]);
});
