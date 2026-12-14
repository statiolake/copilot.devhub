/**
 * The extension's glue against a fake Copilot server (`fakeServer.mjs`),
 * driven as DevHub drives the manifest's server (`devhub.ts`), and its
 * pieces alone.
 */
import { pathToFileURL } from "node:url";
import type {
  ActiveEditor,
  Disposable,
  Json,
  ListNode,
  Page,
  PageNode,
  ServerStatus,
} from "@devhub/api";
import { afterEach, describe, expect, it } from "vitest";
import { Copilot, readSignIn, type Deps } from "../src/ui/copilot.js";
import { activate } from "../src/ui/index.js";
import {
  ACTION,
  CopilotPage,
  ROW,
  regions,
  stateLine,
  switchRows,
} from "../src/ui/page.js";
import { planName, quotaLines, readQuota, type Usage } from "../src/ui/quota.js";
import {
  CLICK,
  itemStatus,
  readStatus,
  scopesText,
  statusOfCheck,
  type CopilotStatus,
  type Scopes,
} from "../src/ui/status.js";
import { HEARD, IGNORED, SERVER_MESSAGES } from "../src/ui/serverMessages.js";
import { fileUri } from "../src/ui/uri.js";
import { DevHubStandIn, FakeSettings, MANIFEST } from "./devhub.js";

const FAKE = new URL("fakeServer.mjs", import.meta.url).pathname;

interface Seen {
  notified: [string, string][];
  asked: string[];
  copied: string[];
  logged: string[];
  active?: (active: ActiveEditor | undefined) => void;
  settings: FakeSettings;
}

function deps(
  languages: Deps["languages"],
  answer: "open" | "cancel" = "open",
  settings: FakeSettings = new FakeSettings(),
): { deps: Deps; seen: Seen } {
  const seen: Seen = {
    notified: [],
    asked: [],
    copied: [],
    logged: [],
    settings,
  };
  const none: Disposable = { dispose: () => undefined };
  return {
    seen,
    deps: {
      languages,
      notify: (kind, text) => seen.notified.push([kind, text]),
      ask: <T extends string>(question: string): Promise<T | undefined> => {
        seen.asked.push(question);
        return Promise.resolve(answer as T);
      },
      onDidChangeActive: (fn) => {
        seen.active = fn;
        return none;
      },
      copy: (text) => {
        seen.copied.push(text);
        return Promise.resolve();
      },
      setting: <T extends Json>(
        name: string,
        at?: { readonly languageId: string },
      ) => settings.get<T>(name, at),
      setSetting: (name, value, at) => settings.set(name, value, at),
      onDidChangeSettings: (fn) => settings.onDidChange(fn),
      log: {
        info: (text) => seen.logged.push(text),
        error: (text) => seen.logged.push(`error: ${text}`),
      },
    },
  };
}

const active = (
  file: string,
  languageId = "python",
  settings: ActiveEditor["settings"] = {},
): ActiveEditor => ({
  workspace: {
    id: "w",
    label: "w",
    folder: "/w",
    machine: { kind: "local" },
  } as never,
  file,
  languageId,
  version: 1,
  selections: [],
  mode: "insert",
  settings,
});

let devhub: DevHubStandIn | undefined;
afterEach(async () => {
  await devhub?.stop();
  devhub = undefined;
});

describe("Copilot against a fake of its server", () => {
  it("names DevHub at initialize, signs in by the device flow, and follows the status", async () => {
    devhub = new DevHubStandIn(FAKE);
    const { deps: d, seen } = deps(devhub.languages);
    const copilot = new Copilot(d);
    await devhub.start("9.9.9");

    let received = await devhub.received();
    expect(received[0]).toEqual({
      method: "initialize",
      params: expect.objectContaining({
        initializationOptions: {
          editorInfo: { name: "DevHub", version: "9.9.9" },
          editorPluginInfo: {
            name: "copilot.devhub",
            version: MANIFEST.version,
          },
        },
      }),
    });
    // The settings, through the part's hook.
    expect(
      received.find((one) => one.method === "workspace/didChangeConfiguration")
        ?.params,
    ).toEqual({ settings: { http: { proxyStrictSSL: true } } });

    // Not signed in: a word in the language item, the sentence in its
    // tooltip, and the server withheld.
    await expect.poll(() => devhub!.statuses.at(-1)).toEqual({
      text: "signed out",
      tone: "error",
      detail: [
        "You are not signed into GitHub.",
        "Sign in with :Copilot signin",
        "Usage: sign in to see it",
        CLICK,
      ].join("\n"),
      serving: false,
    });
    expect(copilot.state.running).toBe(true);
    await expect(
      devhub.request("textDocument/inlineCompletion", {
        textDocument: { uri: "file:///w/a.py", version: 1 },
        position: { line: 0, character: 0 },
        context: { triggerKind: 2 },
        formattingOptions: { tabSize: 4, insertSpaces: true },
      }),
    ).rejects.toThrow("Not authenticated: NotSignedIn");

    await copilot.signIn();
    expect(seen.copied).toEqual(["ABCD-EFGH"]);
    expect(seen.asked).toEqual([
      "Copilot: enter ABCD-EFGH on GitHub's sign-in page (it is on the clipboard)",
    ]);
    // GitHub's page, through window/showDocument (DevHub's browser).
    await expect
      .poll(() => devhub!.shown)
      .toEqual([
        {
          uri: "https://github.com/login/device",
          external: true,
          takeFocus: true,
        },
      ]);
    // Signed in: ready, and the usage asked for and in the tooltip.
    await expect
      .poll(() => devhub!.statuses.at(-1), { timeout: 5000 })
      .toEqual({
        text: "ready",
        tone: "info",
        detail: [
          "Signed in and ready",
          "Plan: Copilot Free",
          "Code completions: 25% used",
          "Chat messages: 10% used",
          "Premium requests: 100% used",
          "Resets: 2027-01-01",
          CLICK,
        ].join("\n"),
      });
    await expect.poll(() => copilot.state.signIn).toBeUndefined();
    expect(copilot.state.status?.kind).toBe("Normal");
    // The account, as checkStatus names it.
    await expect.poll(() => copilot.state.account).toBe("octocat");
    received = await devhub.received();
    expect(
      received.filter((one) => one.method === "workspace/executeCommand"),
    ).toEqual([
      {
        method: "workspace/executeCommand",
        params: { command: "github.copilot.finishDeviceFlow", arguments: [] },
      },
    ]);

    // Signed in already: the server's own word.
    await copilot.signIn();
    expect(seen.notified.at(-1)).toEqual([
      "info",
      "Copilot: AlreadySignedIn (octocat)",
    ]);

    await copilot.signOut();
    expect(seen.notified.at(-1)).toEqual(["info", "Copilot: NotSignedIn"]);
    await expect
      .poll(() => devhub!.statuses.at(-1))
      .toEqual(expect.objectContaining({ serving: false }));
    expect(copilot.state.account).toBeUndefined();
    expect(seen.logged).toEqual([]);
    copilot.dispose();
  });

  it("hears each status change once (didChangeStatus), declares the server's other notifications it has no use for, and leaves no anomaly", async () => {
    devhub = new DevHubStandIn(FAKE);
    const { deps: d, seen } = deps(devhub.languages);
    const heard: string[] = [];
    const languages: Deps["languages"] = {
      ...devhub.languages,
      onNotification: (server, method, fn) =>
        devhub!.languages.onNotification(server, method, (params) => {
          heard.push(method);
          fn(params);
        }),
    };
    const copilot = new Copilot({ ...d, languages });
    // Declared at once, each with why.
    expect(Object.keys(devhub.ignored).sort()).toEqual(
      Object.keys(IGNORED).sort(),
    );
    expect(devhub.ignored["statusNotification"]).toMatch(/legacy form of didChangeStatus/u);
    expect(devhub.ignored["didChangeStatus/v2"]).toMatch(/same change again/u);
    const statuses: CopilotStatus[] = [];
    copilot.onDidChange(() => {
      const one = copilot.state.status;
      if (one !== undefined && one !== statuses.at(-1)) statuses.push(one);
    });
    await devhub.start("9.9.9");
    await expect.poll(() => statuses.length).toBe(1);
    await copilot.signIn();
    await expect.poll(() => copilot.state.status?.kind).toBe("Normal");
    const quotas = async () =>
      (await devhub!.received()).filter((one) => one.method === "checkQuota")
        .length;
    await expect.poll(() => copilot.state.usage.kind).toBe("known");
    const before = await quotas();
    expect(await devhub.typed("file:///w/a.py")).toBeDefined();
    // busy and not busy: two changes, each taken once.
    await expect.poll(() => statuses.length).toBe(4);
    expect(statuses.map((one) => `${one.kind}${one.busy ? " busy" : ""}`)).toEqual([
      "Error",
      "Normal",
      "Normal busy",
      "Normal",
    ]);
    // `copilot/quotaChange` after the completion: the usage asked again.
    await expect.poll(quotas).toBe(before + 1);
    // `copilot/quotaWarning`: a notice in the server's words.
    await devhub.request("fake/quotaWarning", {
      message: "You have used 90% of your code completions.",
    });
    await expect
      .poll(() => seen.notified.at(-1))
      .toEqual(["warning", "Copilot: You have used 90% of your code completions."]);
    await copilot.signOut();
    await expect.poll(() => statuses.length).toBe(5);
    // The server said each change three times; one form was heard.
    expect(heard.filter((one) => one === "didChangeStatus")).toHaveLength(5);
    expect(devhub.anomalies).toEqual([]);
    expect(seen.logged).toEqual([]);
    copilot.dispose();
  });

  it("names a fate and a reason for every message of the server's, and hears exactly the ones it names its own", () => {
    for (const one of SERVER_MESSAGES) expect(one.why.trim(), one.method).not.toBe("");
    const methods = SERVER_MESSAGES.map((one) => one.method);
    expect(new Set(methods).size).toBe(methods.length);
    expect(HEARD).toEqual(["didChangeStatus", "copilot/quotaChange", "copilot/quotaWarning"]);
    for (const method of ["statusNotification", "didChangeStatus/v2", "featureFlagsNotification"])
      expect(IGNORED[method], method).toBeDefined();
    // What a part hears, it registers; nothing else.
    const registered: string[] = [];
    const none: Disposable = { dispose: () => undefined };
    const { deps: d } = deps({
      sendRequest: () => Promise.reject(new Error("not running")),
      sendNotification: () => undefined,
      onNotification: (_server, method) => {
        registered.push(method);
        return none;
      },
      middleware: () => none,
      setStatus: () => undefined,
      ignoreNotifications: () => undefined,
    });
    new Copilot(d).dispose();
    expect(
      registered.filter((one) => !one.startsWith("devhub/")).sort(),
    ).toEqual([...HEARD].sort());
  });

  it("tells the server what DevHub did with ghost text, as Copilot's own notifications, and the focus", async () => {
    devhub = new DevHubStandIn(FAKE);
    const { deps: d, seen } = deps(devhub.languages);
    const copilot = new Copilot(d);
    // Before the server speaks, the focus is kept, not sent.
    seen.active?.(active("/w/a b#1.py"));
    await devhub.start("9.9.9");
    await expect.poll(() => copilot.state.running).toBe(true);
    const item = {
      insertText: "return a + b",
      command: {
        command: "github.copilot.didAcceptCompletionItem",
        arguments: ["item-1"],
      },
    };
    devhub.tellPart("devhub/inlineCompletion/didShow", { item });
    devhub.tellPart("devhub/inlineCompletion/didPartiallyAccept", {
      item,
      acceptedLength: 6,
    });
    seen.active?.(undefined);
    seen.settings.file.global["proxy"] = "http://proxy:8080";
    seen.settings.file.global["enterprise_uri"] = "https://example.ghe.com";
    seen.settings.changed();
    const told = async () =>
      (await devhub!.received()).filter((one) =>
        [
          "textDocument/didFocus",
          "textDocument/didShowCompletion",
          "textDocument/didPartiallyAcceptCompletion",
          "workspace/didChangeConfiguration",
        ].includes(one.method),
      );
    await expect.poll(told).toEqual([
      {
        method: "workspace/didChangeConfiguration",
        params: { settings: { http: { proxyStrictSSL: true } } },
      },
      {
        method: "textDocument/didFocus",
        params: { textDocument: { uri: "file:///w/a%20b%231.py" } },
      },
      { method: "textDocument/didShowCompletion", params: { item } },
      {
        method: "textDocument/didPartiallyAcceptCompletion",
        params: { item, acceptedLength: 6 },
      },
      { method: "textDocument/didFocus", params: {} },
      {
        method: "workspace/didChangeConfiguration",
        params: {
          settings: {
            http: { proxy: "http://proxy:8080", proxyStrictSSL: true },
            "github-enterprise": { uri: "https://example.ghe.com" },
          },
        },
      },
    ]);
    copilot.dispose();
  });

  it("is off and on per file by the setting enabled, as the VS Code-era settings said: off everywhere, on for TypeScript; the part holds no switch of its own", async () => {
    const settings = new FakeSettings();
    // `[copilot] enabled = false`, `[language.typescript.copilot] enabled = true`.
    settings.file.global["enabled"] = false;
    settings.file.languages["typescript"] = { enabled: true };
    devhub = new DevHubStandIn(FAKE, { settings });
    const { deps: d, seen } = deps(devhub.languages, "open", settings);
    const copilot = new Copilot(d);
    // Nothing said before the server speaks: off is DevHub's word, per file.
    expect(devhub.statuses).toEqual([]);
    await devhub.start("9.9.9");
    await copilot.signIn();
    await expect.poll(() => copilot.state.status?.kind).toBe("Normal");
    // The server is not withheld as a whole: it serves the files it is on for.
    expect(devhub.statuses.at(-1)?.serving).toBeUndefined();
    const asked = async () =>
      (await devhub!.received()).filter(
        (one) => one.method === "textDocument/inlineCompletion",
      ).length;
    expect(await devhub.typed("file:///w/a.py", "python")).toBeUndefined();
    expect(await devhub.typed("file:///w/a.ts", "typescript")).toEqual({
      items: [expect.objectContaining({ insertText: "return a + b" })],
    });
    expect(await asked()).toBe(1);
    await expect
      .poll(() => devhub!.statuses.map((one) => one?.text))
      .toEqual(expect.arrayContaining(["working"]));
    await expect.poll(() => devhub!.statuses.at(-1)?.text).toBe("ready");

    // The scopes: DevHub's value for the file, with its source.
    seen.active?.(
      active("/w/a.ts", "typescript", {
        enabled: { value: true, from: "typescript, editor-settings.toml" },
      }),
    );
    expect(copilot.scopes).toEqual({
      everywhere: false,
      language: { id: "typescript", on: true, own: true },
      buffer: {
        file: "/w/a.ts",
        on: true,
        own: false,
        from: "typescript, editor-settings.toml",
      },
    });
    expect(scopesText(copilot.scopes)).toBe(
      "on for this typescript buffer (typescript, editor-settings.toml); off everywhere",
    );

    // :Copilot enable: everywhere, for this run (`:setglobal`).
    await copilot.setEnabled(true, "everywhere");
    expect(settings.run.global).toEqual({ enabled: true });
    expect(seen.notified.at(-1)).toEqual([
      "info",
      "Copilot: on everywhere, for this run",
    ]);
    expect(await devhub.typed("file:///w/a.py", "python")).toBeDefined();

    // :Copilot disable --language in a Markdown file: that language only.
    seen.active?.(
      active("/w/README.md", "markdown", {
        enabled: { value: true, from: "set for this run" },
      }),
    );
    await copilot.setEnabled(false, "language");
    expect(settings.run.languages).toEqual({ markdown: { enabled: false } });
    expect(seen.notified.at(-1)).toEqual([
      "info",
      "Copilot: off for markdown, for this run",
    ]);
    expect(await devhub.typed("file:///w/README.md", "markdown")).toBeUndefined();
    expect(await devhub.typed("file:///w/a.py", "python")).toBeDefined();

    // :Copilot enable --buffer: this buffer's own value, before its language's
    // (`:setbuffer`), for that file alone.
    await copilot.setEnabled(true, "buffer");
    expect(settings.buffers).toEqual({ "/w/README.md": { enabled: true } });
    expect(seen.notified.at(-1)).toEqual([
      "info",
      "Copilot: on for this buffer (README.md)",
    ]);
    expect(await devhub.typed("file:///w/README.md", "markdown")).toBeDefined();
    expect(await devhub.typed("file:///w/NOTES.md", "markdown")).toBeUndefined();
    // The dashboard (a window with no file) keeps the file it is about,
    // with the buffer's own value as just set.
    seen.active?.(undefined);
    expect(copilot.scopes.buffer).toEqual({
      file: "/w/README.md",
      on: true,
      own: true,
      from: "this buffer",
    });
    expect(copilot.scopes.language).toEqual({
      id: "markdown",
      on: false,
      own: undefined,
    });
    // Dropped: its language's shows through.
    await copilot.dropEnabled("buffer");
    expect(settings.buffers).toEqual({ "/w/README.md": {} });
    expect(copilot.scopes.buffer).toEqual({
      file: "/w/README.md",
      on: false,
      own: false,
    });
    expect(await devhub.typed("file:///w/README.md", "markdown")).toBeUndefined();
    await copilot.dropEnabled("language");
    expect(settings.run.languages).toEqual({ markdown: {} });
    expect(await devhub.typed("file:///w/README.md", "markdown")).toBeDefined();

    // Off everywhere leaves a language's own value standing, and says so.
    seen.active?.(active("/w/a.ts", "typescript"));
    await copilot.setEnabled("toggle", "everywhere");
    expect(settings.run.global).toEqual({ enabled: false });
    expect(seen.notified.at(-1)).toEqual([
      "info",
      "Copilot: off everywhere, for this run (typescript has its own value: on; :Copilot disable --language)",
    ]);
    expect(await devhub.typed("file:///w/a.ts", "typescript")).toBeDefined();
    expect(await devhub.typed("file:///w/a.py", "python")).toBeUndefined();
    await copilot.setEnabled("toggle", "language");
    expect(settings.run.languages["typescript"]).toEqual({ enabled: false });
    expect(await devhub.typed("file:///w/a.ts", "typescript")).toBeUndefined();
    expect(seen.logged).toEqual([]);
    copilot.dispose();

    // --language and --buffer need a file an Editor has shown.
    const fresh = new Copilot(deps(devhub.languages, "open", settings).deps);
    await expect(fresh.setEnabled(false, "language")).rejects.toThrow(
      "no Editor has shown a file yet",
    );
    await expect(fresh.dropEnabled("buffer")).rejects.toThrow(
      "no Editor has shown a file yet",
    );
    fresh.dispose();
  });

  it("asks for the usage when signed in, when the server says it changed and when asked, and says why there is none", async () => {
    devhub = new DevHubStandIn(FAKE);
    const { deps: d, seen } = deps(devhub.languages);
    const copilot = new Copilot(d);
    expect(await copilot.refreshUsage()).toEqual({ kind: "none" });
    await devhub.start("9.9.9");
    await expect.poll(() => copilot.state.usage).toEqual({ kind: "signedOut" });
    expect(
      (await devhub.received()).some((one) => one.method === "checkQuota"),
    ).toBe(false);

    await copilot.signIn();
    await expect.poll(() => copilot.state.usage.kind).toBe("known");
    const asked = async () =>
      (await devhub!.received()).filter((one) => one.method === "checkQuota")
        .length;
    const before = await asked();
    // A completion makes the server say copilot/quotaChange: asked again.
    expect(await devhub.typed("file:///w/a.py")).toBeDefined();
    await expect.poll(asked).toBeGreaterThan(before);

    // An answer that cannot be read is logged, shown, and kept as the last
    // error, never guessed at.
    await devhub.request("fake/quota", { copilotPlan: "free" });
    expect(await copilot.refreshUsage()).toEqual({
      kind: "failed",
      message: "checkQuota gave no completions",
    });
    expect(seen.logged).toEqual([
      "error: Copilot's usage could not be had: checkQuota gave no completions",
    ]);
    expect(devhub.statuses.at(-1)?.detail).toContain(
      "Usage: not known: checkQuota gave no completions",
    );
    expect(JSON.stringify(regions(copilot.state))).toContain(
      "Usage not known: checkQuota gave no completions",
    );
    expect(copilot.state.lastError?.text).toBe(
      "the usage could not be had: checkQuota gave no completions",
    );

    // Signed out while an answer is on its way: the late answer is not taken.
    await devhub.request("fake/quota", null);
    const late = copilot.refreshUsage();
    await copilot.signOut();
    await expect.poll(() => copilot.state.usage).toEqual({ kind: "signedOut" });
    await late;
    expect(copilot.state.usage).toEqual({ kind: "signedOut" });
    copilot.dispose();
  });

  it("has :Copilot dashboard, which the status bar's word runs, and enable, disable, toggle (everywhere, --language or --buffer) as commands", async () => {
    // A server not running yet (DevHub refuses requests): only the switch speaks.
    const statuses: (ServerStatus | undefined)[] = [];
    const languages = {
      sendRequest: () =>
        Promise.reject(new Error("copilot is not running: it starts with a document of its languages")),
      sendNotification: () => undefined,
      onNotification: () => ({ dispose: () => undefined }),
      middleware: () => ({ dispose: () => undefined }),
      setStatus: (_server: string, status: ServerStatus | undefined) =>
        statuses.push(status),
      ignoreNotifications: () => undefined,
    };
    type Run = (args: readonly string[]) => unknown;
    const commands = new Map<string, Run>();
    const completions = new Map<string, (before: readonly string[]) => unknown>();
    const titles = new Map<string, string>();
    const notified: string[] = [];
    const shown: string[] = [];
    const none: Disposable = { dispose: () => undefined };
    const settings = new FakeSettings();
    let tellActive: ((active: ActiveEditor | undefined) => void) | undefined;
    await activate({
      languages,
      ui: {
        notify: (_kind: string, text: string) => notified.push(text),
        ask: () => Promise.resolve(undefined),
        active: () => Promise.resolve(undefined),
        onDidChangeActive: (fn: (active: ActiveEditor | undefined) => void) => {
          tellActive = fn;
          return none;
        },
      },
      clipboard: { write: () => Promise.resolve() },
      settings: {
        get: (name: string, at?: { languageId: string }) => settings.get(name, at),
        set: (
          name: string,
          value: boolean | undefined,
          at?: { languageId: string } | { file: string },
        ) => settings.set(name, value, at),
        onDidChange: (fn: () => void) => settings.onDidChange(fn),
      },
      commands: {
        register: (
          id: string,
          run: Run,
          options?: {
            title?: string;
            complete?: (before: readonly string[]) => unknown;
          },
        ) => {
          commands.set(id, run);
          if (options?.title !== undefined) titles.set(id, options.title);
          if (options?.complete !== undefined)
            completions.set(id, options.complete);
          return none;
        },
      },
      pages: {
        onOpen: () => none,
        show: (workspace: string) => {
          shown.push(workspace);
          return Promise.resolve();
        },
      },
      log: { info: () => undefined, error: () => undefined },
    } as never);
    expect([...commands.keys()].sort()).toEqual(
      ["dashboard", "disable", "enable", "signin", "signout", "toggle"],
    );
    const manifest = MANIFEST as unknown as {
      command: { palette: { id: string }[] };
      parts: { ui: { servers: { statusCommand?: string }[] } };
    };
    expect(manifest.command.palette.map((one) => one.id).sort()).toEqual(
      [...commands.keys()].sort(),
    );
    // Each says itself in one line (the command line's completion, --help).
    expect([...titles.keys()].sort()).toEqual([...commands.keys()].sort());
    for (const title of titles.values()) expect(title).toMatch(/^\S.*\S$/u);
    // A click on the server's word in the status bar runs the dashboard.
    expect(manifest.parts.ui.servers[0]!.statusCommand).toBe("dashboard");

    // No Editor has shown a file: nowhere to open it, said.
    await expect(commands.get("dashboard")!([])).rejects.toThrow(
      "no Editor has shown a file yet",
    );
    await commands.get("toggle")!([]);
    await commands.get("toggle")!([]);
    await commands.get("disable")!([]);
    expect(settings.run.global).toEqual({ enabled: false });
    await expect(commands.get("disable")!(["--language"])).rejects.toThrow(
      "no Editor has shown a file yet",
    );
    tellActive?.(active("/w/notes.md", "markdown"));
    // Opened in the Workspace of the file an Editor showed.
    await commands.get("dashboard")!([]);
    expect(shown).toEqual(["w"]);
    await commands.get("enable")!([]);
    await commands.get("disable")!(["--language"]);
    await commands.get("toggle")!(["--language"]);
    await commands.get("disable")!(["--buffer"]);
    expect(settings.run).toEqual({
      global: { enabled: true },
      languages: { markdown: { enabled: true } },
    });
    expect(settings.buffers).toEqual({ "/w/notes.md": { enabled: false } });
    expect(notified).toEqual([
      "Copilot: off everywhere, for this run",
      "Copilot: on everywhere, for this run",
      "Copilot: off everywhere, for this run",
      "Copilot: on everywhere, for this run",
      "Copilot: off for markdown, for this run",
      "Copilot: on for markdown, for this run",
      "Copilot: off for this buffer (notes.md)",
    ]);
    expect(() => commands.get("disable")!(["buffer"])).toThrow(
      ":Copilot disable takes only --language or --buffer, not buffer",
    );
    expect(completions.get("toggle")!([])).toEqual(["--language", "--buffer"]);
    expect(() => commands.get("dashboard")!(["x"])).toThrow(
      ":Copilot dashboard takes no words, not x",
    );
    // Not running: nothing to say, DevHub's default; on and off are DevHub's to say.
    expect(statuses).toEqual([]);
  });

  it("draws the dashboard and runs its switches on the setting enabled at the row's scope, its usage asked again when it opens", async () => {
    devhub = new DevHubStandIn(FAKE);
    const settings = new FakeSettings();
    settings.file.global["enabled"] = false;
    settings.file.languages["typescript"] = { enabled: true };
    const { deps: d, seen } = deps(devhub.languages, "open", settings);
    const copilot = new Copilot(d);
    await devhub.start("9.9.9");
    await copilot.signIn();
    await expect.poll(() => copilot.state.account).toBe("octocat");
    seen.active?.(
      active("/w/a.ts", "typescript", {
        enabled: { value: true, from: "typescript, editor-settings.toml" },
      }),
    );
    // A page as DevHub hands it: what it renders, and its actions.
    const rendered: PageNode[][] = [];
    let act: ((name: string, item: { row?: string }) => void) | undefined;
    const none: Disposable = { dispose: () => undefined };
    const page = {
      render: (nodes: readonly PageNode[]) => rendered.push([...nodes]),
      onAction: (fn: typeof act) => {
        act = fn;
        return none;
      },
      onDidShow: () => none,
      onDidHide: () => none,
      onDidClose: () => none,
    } as unknown as Page;
    const quotaAsked = async () =>
      (await devhub!.received()).filter((one) => one.method === "checkQuota")
        .length;
    const before = await quotaAsked();
    const said: string[] = [];
    const shown = new CopilotPage(page, copilot, (text) => said.push(text));
    await expect.poll(quotaAsked).toBeGreaterThan(before);
    const last = () => rendered.at(-1)!;
    const switches = () =>
      (last().find((node) => node.id === "switches") as ListNode).sections![0]!
        .rows;
    await expect.poll(() => JSON.stringify(last())).toContain("Signed in as octocat · Copilot Free");
    expect(switches().map((row) => [row.id, row.badge, row.description])).toEqual([
      ["everywhere", "off", "every file with no value of its own"],
      ["language", "on", "its own value: goes before everywhere's"],
      [
        "buffer",
        "on",
        "as typescript (typescript, editor-settings.toml)",
      ],
    ]);
    // Each row's switch sets its own scope.
    act!(ACTION.toggle, { row: ROW.everywhere });
    await expect.poll(() => settings.run.global).toEqual({ enabled: true });
    act!(ACTION.activate, { row: ROW.language });
    await expect
      .poll(() => settings.run.languages)
      .toEqual({ typescript: { enabled: false } });
    act!(ACTION.toggle, { row: ROW.buffer });
    await expect
      .poll(() => settings.buffers)
      .toEqual({ "/w/a.ts": { enabled: true } });
    await expect
      .poll(() => switches().map((row) => row.badge))
      .toEqual(["on", "off", "on"]);
    act!(ACTION.drop, { row: ROW.buffer });
    await expect.poll(() => settings.buffers).toEqual({ "/w/a.ts": {} });
    act!(ACTION.drop, { row: ROW.language });
    await expect.poll(() => settings.run.languages).toEqual({ typescript: {} });
    // Everywhere has nothing under it: said, and kept as the last error.
    act!(ACTION.drop, { row: ROW.everywhere });
    await expect
      .poll(() => said)
      .toEqual([
        "Copilot: everywhere's value has none under it: turn it on or off",
      ]);
    await expect
      .poll(() => JSON.stringify(last()))
      .toContain("everywhere's value has none under it");
    // The usage, a bar per limited kind.
    expect(last()).toContainEqual({
      type: "progress",
      id: "usage-completions",
      value: 0.25,
      label: "Code completions: 25% used",
    });
    // The server's messages: where they are.
    expect(last()).toContainEqual({
      type: "kbd",
      id: "trace-keys",
      keys: ":lsp trace copilot<CR>",
    });
    shown.dispose();
    copilot.dispose();
  });

  it("forgets a sign-in the person does not go on with", async () => {
    devhub = new DevHubStandIn(FAKE);
    const { deps: d } = deps(devhub.languages, "cancel");
    const copilot = new Copilot(d);
    await devhub.start("9.9.9");
    await copilot.signIn();
    expect(copilot.state.signIn).toBeUndefined();
    expect(devhub.shown).toEqual([]);
    copilot.dispose();
  });

  it("asks the server how it stands when started after it said so (a part DevHub starts when first used)", async () => {
    devhub = new DevHubStandIn(FAKE);
    await devhub.start("9.9.9");
    // The server's own didChangeStatus went before the part was there.
    await expect.poll(() => devhub!.received()).toContainEqual(
      expect.objectContaining({ method: "initialized" }),
    );
    const { deps: d, seen } = deps(devhub.languages);
    const copilot = new Copilot(d);
    expect(copilot.state.running).toBe(false);
    await copilot.probe();
    expect(copilot.state.running).toBe(true);
    expect(stateLine(copilot.state)).toEqual({
      text: "Signed out: You are not signed into GitHub.",
      tone: "error",
    });
    expect(devhub.statuses.at(-1)).toEqual(
      expect.objectContaining({
        text: "signed out",
        tone: "error",
        serving: false,
      }),
    );
    expect(seen.logged).toEqual([]);
    copilot.dispose();
  });

  it("takes a server not running yet as no news", async () => {
    const refusing = {
      sendRequest: () =>
        Promise.reject(new Error("copilot is not running: it starts with a document of its languages")),
      sendNotification: () => undefined,
      onNotification: () => ({ dispose: () => undefined }),
      onRequest: () => ({ dispose: () => undefined }),
      middleware: () => ({ dispose: () => undefined }),
      setStatus: () => undefined,
      ignoreNotifications: () => undefined,
    } as unknown as Deps["languages"];
    const { deps: d, seen } = deps(refusing);
    const copilot = new Copilot(d);
    await copilot.probe();
    expect(copilot.state.running).toBe(false);
    expect(seen.logged).toEqual([]);
    copilot.dispose();
  });
});

describe("the pieces", () => {
  it("read a status", () => {
    expect(readStatus({ kind: "Warning", message: "Rate limited", busy: false }))
      .toEqual({ kind: "Warning", message: "Rate limited", busy: false });
    expect(readStatus({ kind: "Normal", busy: true }).busy).toBe(true);
    expect(
      readStatus({
        kind: "Error",
        message: "x",
        command: { title: "Sign in", command: "c" },
      }).command,
    ).toEqual({ title: "Sign in", command: "c", arguments: [] });
    expect(() => readStatus({ kind: "Odd" })).toThrow(
      'didChangeStatus has the kind "Odd"',
    );
  });

  it("say exactly one state in the language item, by one rule: a word or two and a tone, the sentence in the tooltip", () => {
    const none: Usage = { kind: "none" };
    const status = (
      kind: CopilotStatus["kind"],
      busy = false,
      message = "",
    ): CopilotStatus => ({ kind, busy, message });
    const word = (one: CopilotStatus | undefined, usage: Usage = none) => {
      const said = itemStatus(one, usage);
      return said === undefined
        ? undefined
        : { text: said.text, tone: said.tone, serving: said.serving };
    };
    const used = (percentRemaining: number, overagePermitted = false): Usage => ({
      kind: "known",
      quota: readQuota({
        chat: { percentRemaining: 100, unlimited: true, overagePermitted: false },
        completions: { percentRemaining, unlimited: false, overagePermitted },
        premiumInteractions: { percentRemaining: 100, unlimited: true, overagePermitted: false },
        resetDate: "2027-01-01",
      }),
    });
    // Not running: nothing to say.
    expect(word(undefined)).toBeUndefined();
    // Signed out (the whole server withheld), the server's warning, the
    // quota reached, working, inactive, ready.
    expect(word(status("Error", false, "You are not signed into GitHub."))).toEqual({
      text: "signed out",
      tone: "error",
      serving: false,
    });
    expect(word(status("Warning", true, "Rate limited"))).toEqual({
      text: "warning",
      tone: "warning",
      serving: undefined,
    });
    expect(word(status("Normal", true), used(0))).toEqual({
      text: "quota reached",
      tone: "warning",
      serving: undefined,
    });
    // Used up with overage permitted is no stop.
    expect(word(status("Normal"), used(0, true))?.text).toBe("ready");
    expect(word(status("Normal", true), used(40))).toEqual({
      text: "working",
      tone: "info",
      serving: undefined,
    });
    expect(word(status("Inactive", false, "Excluded"))).toEqual({
      text: "inactive",
      tone: "info",
      serving: undefined,
    });
    expect(word(status("Normal"))).toEqual({
      text: "ready",
      tone: "info",
      serving: undefined,
    });
    // The tooltip: the state, the usage, the click.
    expect(
      itemStatus(status("Warning", false, "Rate limited"), {
        kind: "failed",
        message: "Failed to fetch quota info",
      })?.detail,
    ).toBe(
      ["Rate limited", "Usage: not known: Failed to fetch quota info", CLICK].join("\n"),
    );
    expect(
      itemStatus(status("Inactive", false, "Excluded"), none)?.detail,
    ).toBe(["Excluded", CLICK].join("\n"));
  });

  it("say the scopes in one line: the buffer's, with where its value comes from, and everywhere", () => {
    expect(scopesText({ everywhere: true })).toBe("on everywhere");
    expect(
      scopesText({
        everywhere: true,
        language: { id: "markdown", on: true, own: undefined },
        buffer: { file: "/w/a.md", on: false, own: true, from: "this buffer" },
      }),
    ).toBe("off for this markdown buffer (this buffer); on everywhere");
  });

  it("read checkQuota's answer as the server gives it, and say it", () => {
    const quota = readQuota({
      chat: { percentRemaining: 100, unlimited: true, overagePermitted: false },
      completions: { percentRemaining: 100, unlimited: true, overagePermitted: false },
      premiumInteractions: {
        percentRemaining: 12.5,
        unlimited: false,
        overagePermitted: true,
        entitlement: 300,
        quotaRemaining: 37.5,
      },
      resetDate: "2027-01-01",
      copilotPlan: "individual",
      tokenBasedBillingEnabled: false,
      canUpgradePlan: false,
    });
    expect(quotaLines(quota)).toEqual([
      "Plan: Copilot Pro",
      "Code completions: unlimited",
      "Chat messages: unlimited",
      "Premium requests: 88% used (37.5 of 300 left), overage permitted",
      "Resets: 2027-01-01",
    ]);
    expect(planName("free")).toBe("Copilot Free");
    expect(planName("pro_trial")).toBe("Copilot pro_trial");
    expect(planName(undefined)).toBeUndefined();
    // What the server leaves out is said as not given.
    const bare = readQuota({
      chat: { percentRemaining: 50, unlimited: false, overagePermitted: false },
      completions: { percentRemaining: 50, unlimited: false, overagePermitted: false },
      premiumInteractions: { percentRemaining: 0, unlimited: false, overagePermitted: false },
      resetDate: "",
    });
    expect(quotaLines(bare)).toEqual([
      "Plan: not given by the server",
      "Code completions: 50% used",
      "Chat messages: 50% used",
      "Premium requests: 100% used",
      "Resets: not given by the server",
    ]);
    // Anything else is refused, never guessed at.
    expect(() => readQuota(null)).toThrow("checkQuota answered no object");
    expect(() => readQuota({ chat: {} })).toThrow(
      "checkQuota gave no completions",
    );
    expect(() =>
      readQuota({
        completions: { percentRemaining: "75", unlimited: false, overagePermitted: false },
      }),
    ).toThrow("checkQuota's completions has no percentRemaining");
    expect(() =>
      readQuota({
        completions: { percentRemaining: 75, overagePermitted: false },
      }),
    ).toThrow("checkQuota's completions does not say whether it is unlimited");
    expect(() =>
      readQuota({ ...bare, copilotPlan: 3 } as never),
    ).toThrow("checkQuota's copilotPlan is not text");
  });

  it("read checkStatus's answer as the status it would have said", () => {
    expect(statusOfCheck({ status: "OK", user: "octocat" }).kind).toBe("Normal");
    expect(statusOfCheck({ status: "NotSignedIn" })).toEqual({
      kind: "Error",
      message: "You are not signed into GitHub.",
      busy: false,
    });
    expect(statusOfCheck({ status: "NotAuthorized" }).kind).toBe("Error");
    expect(statusOfCheck({ status: "Odd" })).toEqual({
      kind: "Warning",
      message: "Copilot: Odd",
      busy: false,
    });
    expect(() => statusOfCheck({})).toThrow("no status");
  });

  it("refuse a signIn answer that is neither a code nor a status", () => {
    expect(() => readSignIn({ userCode: "X" })).toThrow(
      "Copilot's signIn answered a code with no command",
    );
    expect(() => readSignIn([])).toThrow("answered no object");
    expect(() => readSignIn({})).toThrow("neither a code nor a status");
  });

  it("name a file as DevHub's client does (Node's pathToFileURL)", () => {
    for (const path of [
      "/w/a.py",
      "/w/a b/c#d?.py",
      "/w/100%/x.ts",
      "/w/日本語.md",
      "/w/back\\slash",
      "/w/semi;colon@x+y=z",
    ])
      expect(fileUri(path), path).toBe(pathToFileURL(path).href);
    expect(() => fileUri("relative")).toThrow("not an absolute path");
  });

  it("draw the dashboard for each state, every action on a key", () => {
    const scopes: Scopes = { everywhere: true };
    const none: Usage = { kind: "none" };
    const base = {
      running: true,
      status: undefined,
      signIn: undefined,
      account: undefined,
      scopes,
      usage: none,
      lastError: undefined,
    } as const;
    const status = (
      kind: CopilotStatus["kind"],
      busy = false,
      message = "",
    ): CopilotStatus => ({ kind, busy, message });
    const quota = readQuota({
      chat: { percentRemaining: 100, unlimited: true, overagePermitted: false },
      completions: { percentRemaining: 75, unlimited: false, overagePermitted: false },
      premiumInteractions: {
        percentRemaining: 0,
        unlimited: false,
        overagePermitted: false,
        entitlement: 50,
        quotaRemaining: 0,
      },
      resetDate: "2027-01-01",
      copilotPlan: "free",
    });
    const reached = readQuota({
      ...JSON.parse(JSON.stringify(quota)),
      completions: { percentRemaining: 0, unlimited: false, overagePermitted: false },
      premiumInteractions: { percentRemaining: 0, unlimited: false, overagePermitted: false },
      chat: { percentRemaining: 100, unlimited: true, overagePermitted: false },
    });
    // The state line, for each status.
    expect(stateLine({ ...base, running: false }).text).toMatch(/^Not running/u);
    expect(stateLine(base)).toEqual({ text: "Running, no status yet" });
    expect(
      stateLine({ ...base, status: status("Error", false, "You are not signed into GitHub.") }),
    ).toEqual({ text: "Signed out: You are not signed into GitHub.", tone: "error" });
    expect(stateLine({ ...base, status: status("Warning", false, "Rate limited") })).toEqual({
      text: "Warning: Rate limited",
      tone: "warning",
    });
    expect(
      stateLine({ ...base, status: status("Normal"), usage: { kind: "known", quota: reached } }),
    ).toEqual({
      text: "Quota reached: the code completions quota is used up",
      tone: "warning",
    });
    expect(stateLine({ ...base, status: status("Normal", true) })).toEqual({
      text: "Working: making a suggestion",
      tone: "info",
    });
    expect(stateLine({ ...base, status: status("Inactive", false, "Excluded") })).toEqual({
      text: "Inactive: Excluded",
      tone: "info",
    });
    expect(stateLine({ ...base, status: status("Normal") })).toEqual({
      text: "Ready",
      tone: "added",
    });

    // Not running: sign in is there, said why it cannot be taken yet.
    expect(regions({ ...base, running: false })).toContainEqual({
      type: "toolbar",
      id: "account",
      items: [
        { kind: "text", text: "Not signed in" },
        {
          kind: "button",
          action: ACTION.signIn,
          label: "Sign in to GitHub",
          key: "s",
          disabled: "Its server starts with the first file an Editor opens",
        },
      ],
    });
    // A sign-in under way: its code, and its keys.
    const flow = regions({
      ...base,
      signIn: {
        userCode: "ABCD-EFGH",
        command: { title: "Sign in", command: "x", arguments: [] },
        waiting: false,
      },
    });
    expect(flow).toContainEqual({
      type: "badge",
      id: "code",
      text: "ABCD-EFGH",
      tone: "accent",
    });
    // Signed in: the account and plan, sign out, the status's command.
    const drawn = regions({
      ...base,
      status: {
        ...status("Normal"),
        command: { title: "Manage Copilot", command: "m", arguments: [] },
      },
      account: "octocat",
      scopes: {
        everywhere: true,
        language: { id: "markdown", on: false, own: true },
        buffer: { file: "/w/README.md", on: false, own: false, from: "markdown, set for this run" },
      },
      usage: { kind: "known", quota },
      lastError: { text: "Rate limited", at: new Date(2026, 11, 13, 9, 30) },
    });
    expect(drawn).toContainEqual({
      type: "toolbar",
      id: "account",
      items: [
        { kind: "text", text: "Signed in as octocat · Copilot Free" },
        { kind: "button", action: ACTION.signOut, label: "Sign out", key: "S" },
        { kind: "button", action: ACTION.statusCommand, label: "Manage Copilot", key: "r" },
      ],
    });
    // The three scopes, each with its value and where it comes from.
    expect(
      switchRows({
        everywhere: true,
        language: { id: "markdown", on: false, own: true },
        buffer: { file: "/w/README.md", on: false, own: false, from: "markdown, set for this run" },
      }),
    ).toEqual([
      {
        id: "everywhere",
        label: "Everywhere",
        icon: "pass",
        badge: "on",
        description: "every file with no value of its own",
      },
      {
        id: "language",
        label: "For markdown",
        icon: "circle-slash",
        badge: "off",
        tone: "warning",
        description: "its own value: goes before everywhere's",
      },
      {
        id: "buffer",
        label: "For this buffer (README.md)",
        icon: "circle-slash",
        badge: "off",
        tone: "warning",
        description: "as markdown (markdown, set for this run)",
      },
    ]);
    const list = drawn.find((node) => node.id === "switches") as ListNode;
    expect(list.actions).toEqual([
      { name: ACTION.toggle, label: "Turn on or off", key: "<Space>" },
      {
        name: ACTION.drop,
        label: "Drop its own value (the one under it shows through)",
        key: "x",
      },
    ]);
    // With no file, everywhere's alone.
    expect(switchRows({ everywhere: false }).map((row) => row.id)).toEqual([
      "everywhere",
    ]);
    // The usage: the plan and reset date, a bar per limited kind with its
    // used share, how many are left where the server says, the unlimited
    // said.
    expect(drawn).toContainEqual({
      type: "text",
      id: "usage",
      text: "Usage: Copilot Free · resets 2027-01-01",
    });
    expect(drawn).toContainEqual({
      type: "progress",
      id: "usage-completions",
      value: 0.25,
      label: "Code completions: 25% used",
    });
    expect(drawn).toContainEqual({
      type: "progress",
      id: "usage-premiumInteractions",
      value: 1,
      label: "Premium requests: 100% used (0 of 50 left)",
    });
    expect(drawn).toContainEqual({
      type: "text",
      id: "usage-chat",
      text: "Chat messages: unlimited",
    });
    expect(
      regions({
        ...base,
        status: status("Normal"),
        usage: { kind: "failed", message: "Failed to fetch quota info" },
      }),
    ).toContainEqual({
      type: "text",
      id: "usage",
      text: "Usage not known: Failed to fetch quota info",
      tone: "error",
    });
    // The last error, and where the server's messages are.
    expect(drawn).toContainEqual({
      type: "text",
      id: "last-error",
      text: `Last error (${new Date(2026, 11, 13, 9, 30).toLocaleTimeString()}): Rate limited`,
      tone: "error",
    });
    expect(regions(base)).toContainEqual({
      type: "text",
      id: "last-error",
      text: "No error since DevHub started.",
    });
    for (const state of [flow, drawn]) {
      const buttons = state.flatMap((node) =>
        node.type === "toolbar" ? node.items : [],
      );
      for (const button of buttons.filter((one) => one.kind === "button"))
        expect(button.key, JSON.stringify(button)).toBeTruthy();
    }
  });
});
