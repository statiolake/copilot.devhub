/**
 * Copilot in DevHub: the glue between DevHub's Editor and GitHub's Copilot
 * language server (`docs/design.md`). DevHub runs the server (the
 * manifest's `copilot` server, on this Mac), syncs every Editor's
 * documents to it, asks it for ghost text and draws it; this is what is
 * Copilot's own:
 *
 * - **Status.** The server's `didChangeStatus` becomes the language item's
 *   word (`languages.setStatus`, `status.ts`), and the page's. A part that
 *   starts after the server said it asks (`checkStatus`, `probe`).
 * - **Sign-in** (the README's "Authentication"): `signIn` answers a
 *   `userCode` and a `command`. The code is put on the clipboard and shown
 *   (the quick pick, and the page while it lasts); when the person goes
 *   on, the command runs (`workspace/executeCommand`), and the server opens
 *   GitHub's page with `window/showDocument`, which DevHub opens in the
 *   Workspace's own browser. The new state comes as a status. `signOut`.
 *   The token is the server's own business: it never passes through here.
 * - **Ghost text's events.** DevHub tells this part when an item was shown
 *   or partly accepted (`devhub/inlineCompletion/didShow`,
 *   `didPartiallyAccept`); they go to the server as Copilot's own
 *   `textDocument/didShowCompletion` and `didPartiallyAcceptCompletion`.
 *   The accept command DevHub runs itself.
 * - **Focus.** The current file, as `textDocument/didFocus`.
 * - **Configuration.** The proxy and GitHub Enterprise settings, in the
 *   `workspace/didChangeConfiguration` DevHub sends after `initialized`
 *   (a `send` hook) and again on each change of the settings.
 */
import type {
  ActiveEditor,
  Disposable,
  Json,
  Languages,
  Log,
} from "@devhub/api";
import {
  objectOf,
  readCommand,
  readStatus,
  serverStatus,
  statusOfCheck,
  type CopilotStatus,
  type LspCommand,
} from "./status.js";
import { fileUri } from "./uri.js";

/** The server's `id` in the manifest. */
export const SERVER = "copilot";

/** DevHub's news of its ghost text (CP1, `LSP_INLINE_EVENTS`). */
export const INLINE_EVENTS = {
  shown: "devhub/inlineCompletion/didShow",
  partiallyAccepted: "devhub/inlineCompletion/didPartiallyAccept",
} as const;

/** What this needs of DevHub's API. */
export interface Deps {
  readonly languages: Pick<
    Languages,
    | "sendRequest"
    | "sendNotification"
    | "onNotification"
    | "middleware"
    | "setStatus"
  >;
  notify(kind: "info" | "warning" | "error", text: string): void;
  ask<T extends string>(
    question: string,
    answers: readonly { readonly id: T; readonly label: string }[],
  ): Promise<T | undefined>;
  onDidChangeActive(fn: (active: ActiveEditor | undefined) => void): Disposable;
  copy(text: string): Promise<void>;
  setting<T extends Json>(name: string): T;
  onDidChangeSettings(fn: () => void): Disposable;
  readonly log: Log;
}

/** A device flow under way: what the person types on GitHub's page. */
export interface DeviceFlow {
  readonly userCode: string;
  readonly command: LspCommand;
  /** The command is running: GitHub's page is open, the server waits for the person. */
  readonly waiting: boolean;
}

/** What the page draws. */
export interface CopilotState {
  /** The server has spoken since this part started: it is running. */
  readonly running: boolean;
  readonly status: CopilotStatus | undefined;
  readonly signIn: DeviceFlow | undefined;
}

function failureText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

export class Copilot {
  readonly #deps: Deps;
  readonly #subscriptions: Disposable[] = [];
  readonly #listeners = new Set<() => void>();
  #running = false;
  #status: CopilotStatus | undefined;
  #signIn: DeviceFlow | undefined;
  #active: ActiveEditor | undefined;

  constructor(deps: Deps) {
    this.#deps = deps;
    const { languages } = deps;
    this.#subscriptions.push(
      languages.onNotification(SERVER, "didChangeStatus", (params) => {
        this.#heard(params);
      }),
      languages.onNotification(SERVER, INLINE_EVENTS.shown, (params) => {
        this.#tell("textDocument/didShowCompletion", params, ["item"]);
      }),
      languages.onNotification(
        SERVER,
        INLINE_EVENTS.partiallyAccepted,
        (params) => {
          this.#tell("textDocument/didPartiallyAcceptCompletion", params, [
            "item",
            "acceptedLength",
          ]);
        },
      ),
      languages.middleware(SERVER, ["workspace/didChangeConfiguration"], {
        send: () => ({ settings: this.configuration() }),
      }),
      deps.onDidChangeActive((active) => {
        this.#active = active;
        this.#focus();
      }),
      deps.onDidChangeSettings(() => {
        if (!this.#running) return;
        languages.sendNotification(SERVER, "workspace/didChangeConfiguration", {
          settings: this.configuration(),
        });
      }),
    );
  }

  get state(): CopilotState {
    return {
      running: this.#running,
      status: this.#status,
      signIn: this.#signIn,
    };
  }

  /** Called on each change of `state`. */
  onDidChange(fn: () => void): Disposable {
    this.#listeners.add(fn);
    return { dispose: () => this.#listeners.delete(fn) };
  }

  /** The README's configuration: the proxy and GitHub Enterprise, as the settings say. */
  configuration(): { readonly [key: string]: Json } {
    const proxy = this.#deps.setting<string>("proxy");
    const enterprise = this.#deps.setting<string>("enterprise_uri");
    return {
      http: {
        ...(proxy === "" ? {} : { proxy }),
        proxyStrictSSL: this.#deps.setting<boolean>("proxy_strict_ssl"),
      },
      ...(enterprise === "" ? {} : { "github-enterprise": { uri: enterprise } }),
    };
  }

  /** `:Copilot status`: one line. */
  describe(): string {
    if (!this.#running)
      return "Copilot: its server starts with the first file an Editor opens";
    const status = this.#status;
    if (status === undefined) return "Copilot: running, no status yet";
    const text = status.message.trim() === "" ? status.kind : status.message;
    return `Copilot: ${text}${status.busy ? " (working)" : ""}`;
  }

  /**
   * Asks the server how it stands (`checkStatus`), for a part started after
   * the server said so unprompted: DevHub starts the part when it is first
   * used (its page opened, a command run), which is often after the
   * server's first `didChangeStatus`. Taken as that notification would be,
   * unless one came meanwhile. A server not running yet (DevHub refuses the
   * request) is no news: it says its status itself once it starts.
   */
  async probe(): Promise<void> {
    let answer: Json;
    try {
      answer = await this.#deps.languages.sendRequest(SERVER, "checkStatus", {});
    } catch {
      return;
    }
    if (this.#status !== undefined) return;
    let status: CopilotStatus;
    try {
      status = statusOfCheck(answer);
    } catch (failure: unknown) {
      this.#deps.log.error(
        `Copilot's checkStatus cannot be read: ${failureText(failure)}`,
      );
      return;
    }
    this.#take(status);
  }

  /**
   * Sign in with GitHub's device flow. Every failure is said (the server's
   * refusal in its words, DevHub's when the server is not running).
   */
  async signIn(): Promise<void> {
    if (this.#signIn !== undefined) {
      this.#deps.notify(
        "info",
        `Copilot: a sign-in is under way; the code is ${this.#signIn.userCode}`,
      );
      return;
    }
    const answer = await this.#deps.languages.sendRequest(SERVER, "signIn", {});
    const flow = readSignIn(answer);
    if (flow.kind === "status") {
      this.#deps.notify("info", `Copilot: ${flow.text}`);
      return;
    }
    this.#setSignIn({ ...flow.flow, waiting: false });
    await this.#deps.copy(flow.flow.userCode);
    const go = await this.#deps.ask(
      `Copilot: enter ${flow.flow.userCode} on GitHub's sign-in page (it is on the clipboard)`,
      [
        { id: "open", label: "Open GitHub's sign-in page" },
        { id: "cancel", label: "Not now" },
      ],
    );
    if (go !== "open") {
      this.#setSignIn(undefined);
      return;
    }
    // The person is on GitHub's page now, for as long as they take: the
    // command that asked (`:Copilot signin` holds the Editor's keys) does
    // not wait for it. Its failure is said.
    this.continueSignIn().catch((failure: unknown) => {
      this.#deps.notify("error", `Copilot: ${failureText(failure)}`);
    });
  }

  /** Copy the code of the sign-in under way again (the page's `y`). */
  async copyCode(): Promise<void> {
    const flow = this.#signIn;
    if (flow === undefined) throw new Error("no sign-in is under way");
    await this.#deps.copy(flow.userCode);
    this.#deps.notify("info", `Copilot: ${flow.userCode} is on the clipboard`);
  }

  /**
   * Run the sign-in's command: the server opens GitHub's page
   * (`window/showDocument`) and answers once the person is done there.
   */
  async continueSignIn(): Promise<void> {
    const flow = this.#signIn;
    if (flow === undefined) throw new Error("no sign-in is under way");
    if (flow.waiting) return;
    this.#setSignIn({ ...flow, waiting: true });
    try {
      await this.#execute(flow.command);
    } finally {
      this.#setSignIn(undefined);
    }
  }

  /** Forget the sign-in under way (the page's Cancel). */
  cancelSignIn(): void {
    this.#setSignIn(undefined);
  }

  async signOut(): Promise<void> {
    const answer = await this.#deps.languages.sendRequest(SERVER, "signOut", {});
    const said = objectOf(answer)?.["status"];
    const status = typeof said === "string" ? said : "signed out";
    this.#deps.notify("info", `Copilot: ${status}`);
  }

  /** Run the command the status offers (sign in, quota). */
  async runStatusCommand(): Promise<void> {
    const command = this.#status?.command;
    if (command === undefined) throw new Error("the status offers no command");
    await this.#execute(command);
  }

  dispose(): void {
    for (const one of this.#subscriptions.splice(0)) one.dispose();
    this.#listeners.clear();
  }

  async #execute(command: LspCommand): Promise<void> {
    await this.#deps.languages.sendRequest(SERVER, "workspace/executeCommand", {
      command: command.command,
      arguments: [...command.arguments],
    });
  }

  #heard(params: Json): void {
    let status: CopilotStatus;
    try {
      status = readStatus(params);
    } catch (failure: unknown) {
      this.#deps.log.error(
        `a status Copilot sent cannot be read: ${failureText(failure)}`,
      );
      return;
    }
    this.#take(status);
  }

  #take(status: CopilotStatus): void {
    const first = !this.#running;
    this.#running = true;
    this.#status = status;
    this.#deps.languages.setStatus(SERVER, serverStatus(status));
    if (first) this.#focus();
    this.#changed();
  }

  /** The current file to the server, once it runs. */
  #focus(): void {
    if (!this.#running) return;
    const active = this.#active;
    this.#deps.languages.sendNotification(
      SERVER,
      "textDocument/didFocus",
      active === undefined ? {} : { textDocument: { uri: fileUri(active.file) } },
    );
  }

  /** DevHub's news of an item, as Copilot's notification `method`, with only `keys`. */
  #tell(method: string, params: Json, keys: readonly string[]): void {
    const news = objectOf(params);
    if (news === undefined) {
      this.#deps.log.error(`DevHub's ${method} news is not an object`);
      return;
    }
    const sent: { [key: string]: Json } = {};
    for (const key of keys) {
      const value = news[key];
      if (value === undefined) {
        this.#deps.log.error(`DevHub's ${method} news has no ${key}`);
        return;
      }
      sent[key] = value;
    }
    this.#deps.languages.sendNotification(SERVER, method, sent);
  }

  #setSignIn(flow: DeviceFlow | undefined): void {
    this.#signIn = flow;
    this.#changed();
  }

  #changed(): void {
    for (const fn of this.#listeners) fn();
  }
}

/**
 * `signIn`'s answer: the README's `{ userCode, command }`; or, when there
 * is nothing to sign in to, the server's own `status` (and `user`), said
 * as it is.
 */
export function readSignIn(
  answer: Json,
):
  | {
      readonly kind: "flow";
      readonly flow: { readonly userCode: string; readonly command: LspCommand };
    }
  | { readonly kind: "status"; readonly text: string } {
  const one = objectOf(answer);
  if (one === undefined) throw new Error("Copilot's signIn answered no object");
  const userCode = one["userCode"];
  if (typeof userCode === "string" && userCode !== "") {
    const command = readCommand(one["command"], "signIn's command");
    if (command === undefined)
      throw new Error("Copilot's signIn answered a code with no command");
    return { kind: "flow", flow: { userCode, command } };
  }
  const status = one["status"];
  if (typeof status === "string") {
    const user = one["user"];
    return {
      kind: "status",
      text: typeof user === "string" ? `${status} (${user})` : status,
    };
  }
  throw new Error("Copilot's signIn answered neither a code nor a status");
}
