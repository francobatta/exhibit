import { act, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { activeKey, screens, select, settle } from "../../test/app";
import { awardsService, scoresService } from "../../test/fixtures";
import { tauri } from "../../test/setup";
import { focusItem, installBridge } from "@/focus/bridge";
import type { LibraryStatus, ToolStatus } from "@/lib/api";
import { openAsk, useAskOverlay, useNav } from "@/nav/stack";

let uninstall: () => void = () => {};

const found = (tool: ToolStatus["tool"]): ToolStatus => ({ tool, path: `C:\\tools\\${tool}.exe`, version: `${tool} 1.0`, source: "detected", release: null, downloaded: false });
const missing = (tool: ToolStatus["tool"]): ToolStatus => ({ tool, path: null, version: null, source: null, release: null, downloaded: false });

const STATUS: LibraryStatus = { movies: 0, shows: 0, other: 0, needs_review: 0, unprobed: 0, sources: [], tmdb_key: false, tmdb_own_key: false, tmdb_builtin: false, agent_key: false, intro: true, language: "en-US", date_format: "auto" };

beforeEach(() => {
  uninstall = installBridge();
  // Home's own reads, for once first run is done.
  tauri.handle("shelf", () => []);
  tauri.handle("search", () => []);
  tauri.handle("history", () => []);
  tauri.handle("job_status", () => ({ phase: null, done: 0, message: null, last_error: null }));
});
afterEach(() => {
  cleanup();
  uninstall();
  document.body.innerHTML = "";
});

const heading = () => document.querySelector("h1")?.textContent;

/** The last step, the AI agent, skipped: first run ends at Home. */
async function skipAgent() {
  expect(heading()).toBe("Connect Claude or ChatGPT");
  expect(activeKey()).toBe("first:agent:claude");
  await choose("first:agent:skip");
}

async function choose(key: string) {
  await act(async () => {
    focusItem(key);
  });
  await select();
  await settle();
}

test("with every tool found, the tools step is left out, and skipping every step ends at Home", async () => {
  const all = [found("mpv"), found("ffmpeg")];
  tauri.handle("status", () => STATUS);
  tauri.handle("detect_tools", () => all);
  screens({ screen: "firstRun" });
  await settle(120);
  expect(heading()).toBe("Welcome to Exhibit");
  expect(document.body.textContent).toContain("Step 1 of 3");
  expect(activeKey()).toBe("first:folder:main");
  // Ask stays out of first run.
  openAsk();
  expect(useAskOverlay.getState().open).toBe(false);

  await choose("first:folder:skip");
  expect(heading()).toBe("TMDB key");
  expect(activeKey()).toBe("first:tmdb:field");

  await choose("first:tmdb:skip");
  await skipAgent();
  expect(useNav.getState().entries.map((e) => e.route)).toEqual([{ screen: "home" }]);
  expect(tauri.calls().some((c) => c.cmd === "set_secret" || c.cmd === "add_source")).toBe(false);
});

test("a missing tool gets its own step, which can be skipped too", async () => {
  tauri.handle("status", () => STATUS);
  tauri.handle("detect_tools", () => [missing("mpv"), found("ffmpeg")]);
  tauri.handle("tools_download_status", () => ({ running: false, step: null, outcome: null }));
  screens({ screen: "firstRun" });
  await settle(120);

  expect(document.body.textContent).toContain("Step 1 of 4");
  await choose("first:folder:skip");
  expect(heading()).toBe("Media tools");
  expect(document.body.textContent).toContain("Step 2 of 4");
  expect(document.body.textContent).toContain("Plays your films and shows, and reads their details. Nothing can play until it is here.");
  await choose("first:tools:skip");
  expect(heading()).toBe("TMDB key");
  await choose("first:tmdb:skip");
  await skipAgent();
  expect(useNav.getState().current).toEqual({ screen: "home" });
});

test("the tools step leads with the download, shows its progress, and goes on once it is done", async () => {
  let tools = [missing("mpv"), missing("ffmpeg")];
  tauri.handle("status", () => STATUS);
  tauri.handle("detect_tools", () => tools);
  tauri.handle("tools_download_status", () => ({ running: false, step: null, outcome: null }));
  tauri.handle("download_tools", () => true);
  screens({ screen: "firstRun" });
  await settle(120);
  await choose("first:folder:skip");

  const main = () => document.querySelector('[data-focus-key="first:tools:main"]')!;
  expect(activeKey()).toBe("first:tools:main");
  expect(main().textContent).toContain("Download mpv and ffmpeg");
  expect(document.body.textContent).toContain("not by the mpv or FFmpeg projects");

  await select();
  // The press shows at once, before the download says anything.
  expect(main().textContent).toContain("Looking for the latest build");
  expect(tauri.calls().filter((c) => c.cmd === "download_tools")).toHaveLength(1);
  await act(() => tauri.emit("tools-download", { running: true, step: { step: "downloading", done: 34_000_000, total: 63_000_000 }, outcome: null }));
  await settle();
  expect(main().textContent).toContain("Downloading, 34 of 63 MB");
  expect(activeKey()).toBe("first:tools:main");
  // Meanwhile the owner may go on; the download carries on behind.
  expect(document.querySelector('[data-focus-key="first:tools:skip"]')!.textContent).toBe("Continue");

  tools = [
    { ...found("mpv"), source: "downloaded", release: "20261111", downloaded: true },
    { ...found("ffmpeg"), source: "downloaded", release: "20261111", downloaded: true },
  ];
  await act(() => tauri.emit("tools-download", { running: false, step: null, outcome: { kind: "done", release: "20261111", already_latest: false } }));
  await settle();
  await settle(60);
  expect(main().textContent).toBe("Continue");
  expect(activeKey()).toBe("first:tools:main");
  expect(document.body.textContent).toContain("Downloaded the build of November 11, 2026.");
  expect(document.querySelector('[aria-label="mpv"]')!.textContent).toContain("Downloaded by Exhibit");
  await choose("first:tools:main");
  expect(heading()).toBe("TMDB key");
});

const BUILT_IN: LibraryStatus = { ...STATUS, tmdb_key: true, tmdb_builtin: true };

test("with exhibits own tmdb key there is no key step, and signing in for scores ends at Home", async () => {
  let approved = false;
  tauri.handle("status", () => BUILT_IN);
  tauri.handle("detect_tools", () => [found("mpv"), found("ffmpeg")]);
  tauri.handle("services", () => [scoresService({ username: approved ? "someone" : null })]);
  tauri.handle("start_sign_in", () => ({
    userCode: "7EFVV31O",
    verifyUrl: "https://example.test/device/",
    qrSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><path d="M0 0h1v1H0z"/></svg>',
    interval: 0.05,
    expiresIn: 1800,
  }));
  tauri.handle("poll_sign_in", () => (approved ? "done" : "pending"));
  screens({ screen: "firstRun" });
  await settle(120);
  expect(document.body.textContent).toContain("Step 1 of 3");

  await choose("first:folder:skip");
  expect(heading()).toBe("What critics and audiences think");
  expect(activeKey()).toBe("first:scores:sign-in");
  expect(document.body.textContent).toContain("Sign in to Scores to see scores from IMDb, Tomatometer, Metacritic, and Letterboxd");

  await choose("first:scores:sign-in");
  await settle(60);
  const panel = document.querySelector("[data-sign-in]")!;
  expect(panel.querySelector("[data-user-code]")?.textContent).toBe("7EFVV31O");
  expect(panel.querySelector("svg")).not.toBeNull();
  // The button gave way to the code; focus is on Cancel, never lost.
  expect(activeKey()).toBe("first:scores:sign-in:cancel");
  approved = true;
  await settle(300);
  await skipAgent();
  expect(useNav.getState().current).toEqual({ screen: "home" });
});

test("a service already signed in, or none to sign in to, adds no step", async () => {
  tauri.handle("status", () => BUILT_IN);
  tauri.handle("detect_tools", () => [found("mpv"), found("ffmpeg")]);
  tauri.handle("services", () => [scoresService(), awardsService()]);
  screens({ screen: "firstRun" });
  await settle(120);
  expect(document.body.textContent).toContain("Step 1 of 2");
  await choose("first:folder:skip");
  await skipAgent();
  expect(useNav.getState().current).toEqual({ screen: "home" });
});

test("the scores step can be skipped", async () => {
  tauri.handle("status", () => STATUS);
  tauri.handle("detect_tools", () => [found("mpv"), found("ffmpeg")]);
  tauri.handle("services", () => [scoresService({ username: null })]);
  screens({ screen: "firstRun" });
  await settle(120);
  expect(document.body.textContent).toContain("Step 1 of 4");
  await choose("first:folder:skip");
  expect(heading()).toBe("TMDB key");
  await choose("first:tmdb:skip");
  expect(heading()).toBe("What critics and audiences think");
  await choose("first:scores:skip");
  await skipAgent();
  expect(useNav.getState().current).toEqual({ screen: "home" });
  expect(tauri.calls().some((c) => c.cmd === "start_sign_in")).toBe(false);
});

test("the agent step adds Exhibit to Claude with one press, says what to do there, then goes on", async () => {
  tauri.handle("status", () => BUILT_IN);
  tauri.handle("detect_tools", () => [found("mpv"), found("ffmpeg")]);
  tauri.handle("services", () => []);
  tauri.handle("add_to_claude", () => ({ how: "opened" }));
  screens({ screen: "firstRun" });
  await settle(120);
  await choose("first:folder:skip");
  expect(heading()).toBe("Connect Claude or ChatGPT");

  expect(activeKey()).toBe("first:agent:claude");
  expect(document.querySelector('[data-focus-key="first:agent:claude"]')!.textContent).toContain("Add Exhibit");
  await select();
  await settle();
  expect(tauri.calls().some((c) => c.cmd === "add_to_claude")).toBe(true);
  expect(document.body.textContent).toContain("Press Install there");
  expect(activeKey()).toBe("first:agent:claude");
  expect(document.querySelector('[data-focus-key="first:agent:main"]')!.textContent).toBe("Continue");
  await choose("first:agent:main");
  expect(useNav.getState().current).toEqual({ screen: "home" });
});

test("without Claude, the agent step says where to get it and stays", async () => {
  tauri.handle("status", () => BUILT_IN);
  tauri.handle("detect_tools", () => [found("mpv"), found("ffmpeg")]);
  tauri.handle("services", () => []);
  tauri.handle("add_to_claude", () => ({ how: "missing" }));
  screens({ screen: "firstRun" });
  await settle(120);
  await choose("first:folder:skip");
  await select();
  await settle();
  expect(document.body.textContent).toContain("claude.ai/download");
  expect(document.querySelector('[data-focus-key="first:agent:main"]')).toBeNull();
  expect(document.querySelector('[data-focus-key="first:agent:skip"]')).not.toBeNull();
});

test("the agent step adds Exhibit to ChatGPT with one press, says to restart it, then goes on", async () => {
  tauri.handle("status", () => BUILT_IN);
  tauri.handle("detect_tools", () => [found("mpv"), found("ffmpeg")]);
  tauri.handle("services", () => []);
  tauri.handle("add_to_chatgpt", () => ({ how: "added" }));
  screens({ screen: "firstRun" });
  await settle(120);
  await choose("first:folder:skip");
  await choose("first:agent:chatgpt");
  await settle();
  expect(tauri.calls().some((c) => c.cmd === "add_to_chatgpt")).toBe(true);
  expect(document.body.textContent).toContain("Quit ChatGPT and open it again");
  // Focus stays on the button pressed; the main button now goes on.
  expect(activeKey()).toBe("first:agent:chatgpt");
  expect(document.querySelector('[data-focus-key="first:agent:chatgpt"]')!.textContent).toContain("Add again");
  expect(document.querySelector('[data-focus-key="first:agent:main"]')!.textContent).toBe("Continue");
  await choose("first:agent:main");
  expect(useNav.getState().current).toEqual({ screen: "home" });
});

test("another agent takes the setup prompt from the same step", async () => {
  const prompt = 'Read and follow the instructions in "C:exhibitagent-setup.md" to set me up for Exhibit.';
  tauri.handle("status", () => BUILT_IN);
  tauri.handle("detect_tools", () => [found("mpv"), found("ffmpeg")]);
  tauri.handle("services", () => []);
  tauri.handle("agent_prompt", () => prompt);
  tauri.handle("plugin:clipboard-manager|write_text", () => null);
  screens({ screen: "firstRun" });
  await settle(120);
  await choose("first:folder:skip");
  await choose("first:agent:copy");
  await settle();
  // The instructions are written as the prompt is asked for, in the window's language (English: none).
  expect(tauri.calls().find((c) => c.cmd === "agent_prompt")?.args).toEqual({ replyIn: null });
  const copied = tauri.calls().find((c) => c.cmd === "plugin:clipboard-manager|write_text");
  expect(JSON.stringify(copied?.args)).toContain("agent-setup.md");
  expect(document.body.textContent).toContain("Setup prompt copied. Paste it to your agent.");
  expect(document.querySelector('[data-focus-key="first:agent:main"]')!.textContent).toBe("Continue");
});
