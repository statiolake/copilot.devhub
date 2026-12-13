/**
 * GitHub's own server, when it is here (`pnpm server`) and asked for
 * (`COPILOT_REAL_SERVER=1`): started as DevHub starts it, with the
 * manifest's options and a Workspace folder that does not exist on this
 * machine (an SSH Workspace's), signed out, in a scratch home so it reads
 * and writes no real sign-in. It never signs in: that is a person's act.
 * It reaches GitHub's telemetry over the network.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Copilot } from "../src/ui/copilot.js";
import { DevHubStandIn } from "./devhub.js";

const SERVER = new URL("../server/dist/language-server.js", import.meta.url)
  .pathname;
const RUN =
  process.env["COPILOT_REAL_SERVER"] === "1" && existsSync(SERVER);

let devhub: DevHubStandIn | undefined;
let home: string | undefined;
afterEach(async () => {
  await devhub?.stop();
  devhub = undefined;
  if (home !== undefined) rmSync(home, { recursive: true, force: true });
});

describe.runIf(RUN)("GitHub's Copilot language server", () => {
  it("takes DevHub's initialize, says it is signed out, has no usage, and refuses ghost text until signed in", async () => {
    home = mkdtempSync(join(tmpdir(), "copilot-devhub-"));
    devhub = new DevHubStandIn(SERVER, {
      stderr: false,
      env: {
        PATH: process.env["PATH"],
        HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        XDG_STATE_HOME: join(home, ".state"),
        XDG_DATA_HOME: join(home, ".data"),
        ...(process.env["HTTPS_PROXY"] === undefined
          ? {}
          : { HTTPS_PROXY: process.env["HTTPS_PROXY"] }),
        ...(process.env["NODE_EXTRA_CA_CERTS"] === undefined
          ? {}
          : { NODE_EXTRA_CA_CERTS: process.env["NODE_EXTRA_CA_CERTS"] }),
      },
    });
    const logged: string[] = [];
    const none = { dispose: () => undefined };
    const copilot = new Copilot({
      languages: devhub.languages,
      notify: () => undefined,
      ask: () => Promise.resolve(undefined),
      onDidChangeActive: () => none,
      copy: () => Promise.resolve(),
      setting: ((name: string) =>
        name === "proxy_strict_ssl" || name === "enabled" ? true : "") as never,
      setSetting: () => Promise.resolve(),
      onDidChangeSettings: () => none,
      log: { info: () => undefined, error: (text) => logged.push(text) },
    });
    await devhub.start("0.0.0-test", "/nonexistent/workspace");
    await expect
      .poll(() => devhub!.statuses.at(-1), { timeout: 20_000 })
      .toEqual(
        expect.objectContaining({
          text: "You are not signed into GitHub.",
          tone: "error",
          serving: false,
        }),
      );
    // Signed out, the part asks for no usage; asked, the server has none.
    expect(copilot.state.usage).toEqual({ kind: "signedOut" });
    await expect(devhub.request("checkQuota", {})).rejects.toThrow(
      "Not signed in",
    );
    devhub.notify("textDocument/didOpen", {
      textDocument: {
        uri: "file:///nonexistent/workspace/a.py",
        languageId: "python",
        version: 1,
        text: "def add(a, b):\n    ",
      },
    });
    await expect(
      devhub.request("textDocument/inlineCompletion", {
        textDocument: { uri: "file:///nonexistent/workspace/a.py", version: 1 },
        position: { line: 0, character: 0 },
        context: { triggerKind: 2 },
        formattingOptions: { tabSize: 4, insertSpaces: true },
      }),
    ).rejects.toThrow("Not authenticated");
    // Every notification it sent was heard, by DevHub or the part, or
    // declared not heard (its status's other two forms among them).
    expect(devhub.anomalies).toEqual([]);
    expect(logged).toEqual([]);
    copilot.dispose();
  }, 60_000);
});
