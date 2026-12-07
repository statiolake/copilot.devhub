/**
 * The extension's glue against a fake Copilot server (`fakeServer.mjs`),
 * driven as DevHub drives the manifest's server (`devhub.ts`), and its
 * pieces alone.
 */
import { pathToFileURL } from "node:url";
import type { ActiveEditor, Disposable, Json } from "@devhub/api";
import { afterEach, describe, expect, it } from "vitest";
import { Copilot, readSignIn, type Deps } from "../src/ui/copilot.js";
import { regions } from "../src/ui/page.js";
import { readStatus, serverStatus, statusOfCheck } from "../src/ui/status.js";
import { fileUri } from "../src/ui/uri.js";
import { DevHubStandIn, MANIFEST } from "./devhub.js";

const FAKE = new URL("fakeServer.mjs", import.meta.url).pathname;

interface Seen {
  notified: [string, string][];
  asked: string[];
  copied: string[];
  logged: string[];
  active?: (active: ActiveEditor | undefined) => void;
  settings: Record<string, Json>;
  settingsChanged?: () => void;
}

function deps(
  languages: Deps["languages"],
  answer: "open" | "cancel" = "open",
): { deps: Deps; seen: Seen } {
  const seen: Seen = {
    notified: [],
    asked: [],
    copied: [],
    logged: [],
    settings: { proxy: "", proxy_strict_ssl: true, enterprise_uri: "" },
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
      setting: <T extends Json>(name: string) => seen.settings[name] as T,
      onDidChangeSettings: (fn) => {
        seen.settingsChanged = fn;
        return none;
      },
      log: {
        info: (text) => seen.logged.push(text),
        error: (text) => seen.logged.push(`error: ${text}`),
      },
    },
  };
}

const active = (file: string): ActiveEditor => ({
  workspace: {
    id: "w",
    label: "w",
    folder: "/w",
    machine: { kind: "local" },
  } as never,
  file,
  languageId: "python",
  version: 1,
  selections: [],
  mode: "insert",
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
    await expect.poll(() => devhub!.statuses.at(-1), { timeout: 5000 }).toBe(
      undefined,
    );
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
    seen.settings["proxy"] = "http://proxy:8080";
    seen.settings["enterprise_uri"] = "https://example.ghe.com";
    seen.settingsChanged?.();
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
    expect(copilot.describe()).toBe("Copilot: You are not signed into GitHub.");
    expect(devhub.statuses.at(-1)).toEqual({
      text: "You are not signed into GitHub.",
      tone: "error",
      serving: false,
    });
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
  it("read a status and say it in the language item", () => {
    expect(
      serverStatus(
        readStatus({ kind: "Warning", message: "Rate limited", busy: false }),
      ),
    ).toEqual({ text: "Rate limited", tone: "warning" });
    expect(serverStatus(readStatus({ kind: "Normal", busy: true }))).toBe(
      undefined,
    );
    expect(serverStatus(readStatus({ kind: "Inactive" }))).toEqual({
      text: "Inactive",
      tone: "info",
    });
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
    const keys = (state: Parameters<typeof regions>[0]) =>
      JSON.stringify(regions(state));
    expect(
      keys({ running: false, status: undefined, signIn: undefined }),
    ).toContain("starts with the first file an Editor opens");
    const flow = regions({
      running: true,
      status: undefined,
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
    const buttons = flow.flatMap((node) =>
      node.type === "toolbar" ? node.items : [],
    );
    for (const button of buttons)
      expect(button.kind === "button" && button.key, JSON.stringify(button))
        .toBeTruthy();
  });
});
