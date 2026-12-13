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
  ServerStatus,
} from "@devhub/api";
import { afterEach, describe, expect, it } from "vitest";
import { Copilot, readSignIn, type Deps } from "../src/ui/copilot.js";
import { activate } from "../src/ui/index.js";
import { ACTION, regions } from "../src/ui/page.js";
import { quotaLine, quotaLines, readQuota, type Usage } from "../src/ui/quota.js";
import {
  itemStatus,
  readStatus,
  statusOfCheck,
  switchText,
  type CopilotStatus,
  type Switch,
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

    // Not signed in: said in the language item, and the server withheld.
    await expect.poll(() => devhub!.statuses.at(-1)).toEqual({
      text: "You are not signed into GitHub.",
      tone: "error",
      detail: [
        "Sign in with :Copilot signin",
        "Usage: sign in to see it",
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
          "Plan: free",
          "Code completions: 25% used",
          "Chat messages: 10% used",
          "Premium requests: 100% used",
          "Resets: 2027-01-01",
        ].join("\n"),
      });
    await expect.poll(() => copilot.state.signIn).toBeUndefined();
    expect(copilot.state.status?.kind).toBe("Normal");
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

    // The switch is DevHub's value for the current file, with its source.
    seen.active?.(
      active("/w/a.ts", "typescript", {
        enabled: { value: true, from: "typescript, editor-settings.toml" },
      }),
    );
    expect(copilot.on).toEqual({
      on: true,
      everywhere: false,
      language: "typescript",
      from: "typescript, editor-settings.toml",
    });
    expect(copilot.describe()).toBe(
      "Copilot: Normal. On for this typescript file (typescript, editor-settings.toml); off everywhere",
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
    seen.active?.(active("/w/README.md", "markdown"));
    await copilot.setEnabled(false, "language");
    expect(settings.run.languages).toEqual({ markdown: { enabled: false } });
    expect(seen.notified.at(-1)).toEqual([
      "info",
      "Copilot: off for markdown, for this run",
    ]);
    expect(await devhub.typed("file:///w/README.md", "markdown")).toBeUndefined();
    expect(await devhub.typed("file:///w/a.py", "python")).toBeDefined();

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

    // --language needs a current file.
    seen.active?.(undefined);
    await expect(copilot.setEnabled(false, "language")).rejects.toThrow(
      "no file is current in an Editor",
    );
    expect(seen.logged).toEqual([]);
    copilot.dispose();
  });

  it("asks for the usage when signed in and when asked, and says why there is none", async () => {
    devhub = new DevHubStandIn(FAKE);
    const { deps: d, seen } = deps(devhub.languages);
    const copilot = new Copilot(d);
    await expect(copilot.usage()).rejects.toThrow(
      "Copilot's server is not running",
    );
    await devhub.start("9.9.9");
    await expect.poll(() => copilot.state.usage).toEqual({ kind: "signedOut" });
    await expect(copilot.usage()).rejects.toThrow(
      "Copilot has no usage while signed out (:Copilot signin)",
    );
    expect(
      (await devhub.received()).some((one) => one.method === "checkQuota"),
    ).toBe(false);

    await copilot.signIn();
    await expect.poll(() => copilot.state.usage.kind).toBe("known");
    await copilot.usage();
    expect(seen.notified.at(-1)).toEqual([
      "info",
      "Copilot: free; code completions 25% used; chat messages 10% used; premium requests 100% used; resets 2027-01-01",
    ]);

    // An answer that cannot be read is said, logged, and shown, never guessed at.
    await devhub.request("fake/quota", { copilotPlan: "free" });
    await expect(copilot.usage()).rejects.toThrow(
      "Copilot's usage could not be had: checkQuota gave no completions",
    );
    expect(seen.logged).toEqual([
      "error: Copilot's usage could not be had: checkQuota gave no completions",
    ]);
    expect(devhub.statuses.at(-1)?.detail).toContain(
      "Usage: not known: checkQuota gave no completions",
    );
    expect(JSON.stringify(regions(copilot.state))).toContain(
      "Usage not known: checkQuota gave no completions",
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

  it("has :Copilot enable, disable, toggle (everywhere, or --language) and usage as commands", async () => {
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
    const commands = new Map<string, (args: readonly string[]) => unknown>();
    const notified: string[] = [];
    const none: Disposable = { dispose: () => undefined };
    const settings = new FakeSettings();
    let tellActive: ((active: ActiveEditor | undefined) => void) | undefined;
    await activate({
      languages,
      ui: {
        notify: (_kind: string, text: string) => notified.push(text),
        ask: () => Promise.resolve(undefined),
        onDidChangeActive: (fn: (active: ActiveEditor | undefined) => void) => {
          tellActive = fn;
          return none;
        },
      },
      clipboard: { write: () => Promise.resolve() },
      settings: {
        get: (name: string, at?: { languageId: string }) => settings.get(name, at),
        set: (name: string, value: boolean, at?: { languageId: string }) =>
          settings.set(name, value, at),
        onDidChange: (fn: () => void) => settings.onDidChange(fn),
      },
      commands: {
        register: (id: string, run: (args: readonly string[]) => unknown) => {
          commands.set(id, run);
          return none;
        },
      },
      pages: { onOpen: () => none },
      log: { info: () => undefined, error: () => undefined },
    } as never);
    expect([...commands.keys()].sort()).toEqual(
      ["disable", "enable", "signin", "signout", "status", "toggle", "usage"],
    );
    const manifest = MANIFEST as unknown as {
      command: { palette: { id: string }[] };
    };
    expect(manifest.command.palette.map((one) => one.id).sort()).toEqual(
      [...commands.keys()].sort(),
    );
    await commands.get("toggle")!([]);
    await commands.get("toggle")!([]);
    await commands.get("disable")!([]);
    expect(settings.run.global).toEqual({ enabled: false });
    await expect(commands.get("disable")!(["--language"])).rejects.toThrow(
      "no file is current in an Editor",
    );
    tellActive?.(active("/w/notes.md", "markdown"));
    await commands.get("enable")!([]);
    await commands.get("disable")!(["--language"]);
    await commands.get("toggle")!(["--language"]);
    expect(settings.run).toEqual({
      global: { enabled: true },
      languages: { markdown: { enabled: true } },
    });
    expect(notified).toEqual([
      "Copilot: off everywhere, for this run",
      "Copilot: on everywhere, for this run",
      "Copilot: off everywhere, for this run",
      "Copilot: on everywhere, for this run",
      "Copilot: off for markdown, for this run",
      "Copilot: on for markdown, for this run",
    ]);
    expect(() => commands.get("disable")!(["buffer"])).toThrow(
      ":Copilot disable takes only --language, not buffer",
    );
    expect(() => commands.get("status")!(["x"])).toThrow(
      ":Copilot status takes no words, not x",
    );
    // Not running: nothing to say, DevHub's default; on and off are DevHub's to say.
    expect(statuses).toEqual([]);
    await expect(commands.get("usage")!([])).rejects.toThrow(
      "Copilot's server is not running",
    );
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
    expect(copilot.describe()).toBe(
      "Copilot: You are not signed into GitHub. On everywhere",
    );
    expect(devhub.statuses.at(-1)).toEqual(
      expect.objectContaining({
        text: "You are not signed into GitHub.",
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

  it("say exactly one state in the language item, by one rule", () => {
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
    // Not running: nothing to say.
    expect(word(undefined)).toBeUndefined();
    // Signed out (the whole server withheld), the server's warning, working, inactive, ready.
    expect(word(status("Error", false, "You are not signed into GitHub."))).toEqual({
      text: "You are not signed into GitHub.",
      tone: "error",
      serving: false,
    });
    expect(word(status("Warning", true, "Rate limited"))).toEqual({
      text: "Rate limited",
      tone: "warning",
      serving: undefined,
    });
    expect(word(status("Normal", true))).toEqual({
      text: "working",
      tone: "info",
      serving: undefined,
    });
    expect(word(status("Inactive", false, "Excluded"))).toEqual({
      text: "Excluded",
      tone: "info",
      serving: undefined,
    });
    expect(word(status("Normal"))).toEqual({
      text: "ready",
      tone: "info",
      serving: undefined,
    });
    // The tooltip: the state, then the usage.
    expect(
      itemStatus(status("Normal"), {
        kind: "failed",
        message: "Failed to fetch quota info",
      })?.detail,
    ).toBe("Usage: not known: Failed to fetch quota info");
    expect(
      itemStatus(status("Error", false, "You are not signed into GitHub."), {
        kind: "signedOut",
      })?.detail,
    ).toBe(["Sign in with :Copilot signin", "Usage: sign in to see it"].join("\n"));
  });

  it("say the switch: for the current file, with where its value comes from, and everywhere", () => {
    expect(switchText({ on: true, everywhere: true })).toBe("On everywhere");
    expect(switchText({ on: false, everywhere: false })).toBe("Off everywhere");
    expect(
      switchText({
        on: false,
        everywhere: true,
        language: "markdown",
        from: "this buffer",
      }),
    ).toBe("Off for this markdown file (this buffer); on everywhere");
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
      "Plan: individual",
      "Code completions: unlimited",
      "Chat messages: unlimited",
      "Premium requests: 88% used (37.5 of 300 left), overage permitted",
      "Resets: 2027-01-01",
    ]);
    expect(quotaLine(quota)).toBe(
      "individual; code completions unlimited; chat messages unlimited; premium requests 88% used (37.5 of 300 left), overage permitted; resets 2027-01-01",
    );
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

  it("draw the page by its state, every action on a key", () => {
    const on: Switch = { on: true, everywhere: true };
    const none: Usage = { kind: "none" };
    const keys = (state: Parameters<typeof regions>[0]) =>
      JSON.stringify(regions(state));
    expect(
      keys({ running: false, status: undefined, signIn: undefined, on, usage: none }),
    ).toContain("starts with the first file an Editor opens");
    const flow = regions({
      running: true,
      status: undefined,
      signIn: {
        userCode: "ABCD-EFGH",
        command: { title: "Sign in", command: "x", arguments: [] },
        waiting: false,
      },
      on,
      usage: none,
    });
    expect(flow).toContainEqual({
      type: "badge",
      id: "code",
      text: "ABCD-EFGH",
      tone: "accent",
    });
    const quota = readQuota({
      chat: { percentRemaining: 100, unlimited: true, overagePermitted: false },
      completions: { percentRemaining: 75, unlimited: false, overagePermitted: false },
      premiumInteractions: { percentRemaining: 0, unlimited: false, overagePermitted: false },
      resetDate: "2027-01-01",
      copilotPlan: "free",
    });
    const drawn = regions({
      running: true,
      status: { kind: "Normal", message: "", busy: false },
      signIn: undefined,
      on: {
        on: false,
        everywhere: true,
        language: "markdown",
        from: "markdown, set for this run",
      },
      usage: { kind: "known", quota },
    });
    // The switch, with its source and its key.
    expect(drawn).toContainEqual({
      type: "toolbar",
      id: "switch",
      items: [
        {
          kind: "text",
          text: "Off for this markdown file (markdown, set for this run); on everywhere",
        },
        {
          kind: "button",
          action: ACTION.toggle,
          label: "Turn off everywhere",
          key: "e",
        },
        {
          kind: "button",
          action: ACTION.toggleLanguage,
          label: "Turn on for markdown",
          key: "l",
        },
      ],
    });
    // The usage: a bar per limited kind, the unlimited one said.
    expect(drawn).toContainEqual({
      type: "progress",
      id: "usage-completions",
      value: 0.25,
      label: "Code completions: 25% used",
    });
    expect(drawn).toContainEqual({
      type: "text",
      id: "usage-chat",
      text: "Chat messages: unlimited",
    });
    expect(
      regions({
        running: true,
        status: { kind: "Normal", message: "", busy: false },
        signIn: undefined,
        on,
        usage: { kind: "failed", message: "Failed to fetch quota info" },
      }),
    ).toContainEqual({
      type: "text",
      id: "usage",
      text: "Usage not known: Failed to fetch quota info",
      tone: "error",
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
