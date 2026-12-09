import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { tauri } from "../../test/setup";
import { summary } from "../../test/fixtures";
import { installBridge } from "@/focus/bridge";
import { FocusScope } from "@/focus/react";
import type { Exhibition, ItemSummary, Shelf, Spotlight } from "@/lib/api";
import { Home } from "./Home";

let uninstall: () => void = () => {};
beforeEach(() => {
  uninstall = installBridge();
  tauri.handle("item", () => {
    throw { kind: "not_found", message: "not_found: no such item" };
  });
  tauri.handle("services", () => []);
  tauri.handle("job_status", () => ({ phase: null, done: 0, message: null, last_error: null }));
  tauri.handle("exhibitions", () => []);
  tauri.handle("spotlight", () => null);
});
afterEach(() => {
  cleanup();
  uninstall();
  document.body.innerHTML = "";
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = (ms = 60) => act(() => sleep(ms));

function shelves(data: Partial<Record<Shelf, ItemSummary[]>>) {
  tauri.handle("shelf", (args) => data[args.shelf as Shelf] ?? []);
}

function home() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <FocusScope id="entry">
        <Home />
      </FocusScope>
    </QueryClientProvider>,
  );
}

const titles = () => [...document.querySelectorAll("section[aria-label]")].map((s) => s.getAttribute("aria-label"));
const placardTitle = () => document.querySelector('[data-placard] [data-line="title"]')?.textContent;
const label = () => document.querySelector<HTMLElement>("[data-curator-label]");

test("with no curator, Home opens on what is under way and says nothing above it", async () => {
  shelves({
    continue_watching: [summary({ id: 3, title: "Stalker", progress: 0.4 })],
    recently_added: [summary({ id: 1, title: "Taxi Driver" })],
    unwatched: [summary({ id: 2, title: "Heat" })],
  });
  home();
  await settle();
  // Home's own shelves are plain lists; Exhibit puts nothing forward of its own.
  expect(titles()).toEqual(["Continue watching", "Recently added"]);
  expect(placardTitle()).toBe("Stalker");
  expect(label()).toBeNull();
});

test("the curator's spotlight opens Home with its headline and why, and exhibitions hang after Continue watching", async () => {
  shelves({
    continue_watching: [summary({ id: 3, title: "Stalker", progress: 0.4 })],
    recently_added: [summary({ id: 1, title: "Taxi Driver" })],
  });
  const lit: Spotlight = {
    item: summary({ id: 9, title: "Thief" }),
    headline: "Tonight",
    note: "Mann's first, and his coldest.",
    curator: "Claude",
    until: null,
    set_at: 0,
  };
  const hung: Exhibition = {
    id: 1,
    title: "Further Down the Road",
    wall_text: "Six films about the road.",
    curator: "Claude",
    created_at: 0,
    updated_at: 0,
    until: null,
    works: [{ item: summary({ id: 5, title: "Two-Lane Blacktop" }), note: "The road as a trance." }],
  };
  tauri.handle("spotlight", () => lit);
  tauri.handle("exhibitions", () => [hung]);
  home();
  await settle();
  expect(titles()).toEqual(["Continue watching", "Further Down the Road", "Recently added"]);
  expect(placardTitle()).toBe("Thief");
  expect(label()?.textContent).toBe("TonightMann's first, and his coldest.");
});
