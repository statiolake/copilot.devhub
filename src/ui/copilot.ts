/**
 * Copilot in DevHub: the glue between DevHub's Editor and GitHub's Copilot
 * language server (`docs/design.md`). DevHub runs the server (the
 * manifest's `copilot` server, on this Mac), syncs every Editor's
 * documents to it, asks it for ghost text and draws it; this is what is
 * Copilot's own:
 *
 * - **On and off.** One DevHub setting, `enabled`, the server's gate (the
 *   manifest's `enabledBy`): DevHub gives the server a file only while its
 *   value for that file is true (its buffer's, its language's, or the
 *   global one), and says where it is off. This part holds no switch of
 *   its own: `:Copilot enable|disable|toggle` and the dashboard's
 *   switches set the setting's value for this run (`setEnabled`,
 *   `dropEnabled`), everywhere, for the file's language (`--language`) or
 *   for its buffer (`--buffer`), as `:setglobal`, `:setlanguage` and
 *   `:setbuffer` do. The file is the last one an Editor showed: the
 *   dashboard, a pane of its own, is about the file beside it.
 * - **Status.** The server's `didChangeStatus` and the usage become the
 *   language item's word by one rule (`itemStatus`,
 *   `status.ts`), set again whenever any of them changes, and the
 *   dashboard's (`page.ts`), which a click on that item opens.
 *   A part that starts after the server said it asks (`checkStatus`,
 *   `probe`). The server says each change twice more
 *   (`statusNotification`, `didChangeStatus/v2`): declared not heard, with
 *   why, as is every message of the server's this part has no use for
 *   (`serverMessages.ts`, the one table of them).
 * - **Usage.** `checkQuota`, asked when the server's status changes while
 *   signed in, when the server says the usage changed
 *   (`copilot/quotaChange`), and when the dashboard opens or is asked.
 *   A threshold the server says was crossed
 *   (`copilot/quotaWarning`) is a notice.
 * - **Sign-in** (the README's "Authentication"): `signIn` answers a
 *   `userCode` and a `command`. The code is put on the clipboard and shown
 *   (the quick pick, and the page while it lasts); when the person goes
 *   on, the command runs (`workspace/executeCommand`), and the server opens
 *   GitHub's page with `window/showDocument`, which DevHub opens in the
 *   Workspace's own browser. The new state comes as a status. `signOut`.
 *   The token is the server's own business: it never passes through here;
 *   the account's name is `checkStatus`'s `user`, asked once signed in.
 * - **The last error**: the last failure of the part's own (a command, the
 *   usage) or warning of the server's, kept for the dashboard.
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
import { knownQuota, readQuota, type Usage } from "./quota.js";
import {
  itemStatus,
  objectOf,
  onOff,
  readCommand,
  readStatus,
  said,
  statusOfCheck,
  type CopilotStatus,
  type LspCommand,
  type Scopes,
} from "./status.js";
import { IGNORED } from "./serverMessages.js";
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
    | "ignoreNotifications"
  >;
  notify(kind: "info" | "warning" | "error", text: string): void;
  ask<T extends string>(
    question: string,
    answers: readonly { readonly id: T; readonly label: string }[],
  ): Promise<T | undefined>;
  onDidChangeActive(fn: (active: ActiveEditor | undefined) => void): Disposable;
  copy(text: string): Promise<void>;
  /** A setting's value: global, or (`at`) for a language's files. */
  setting<T extends Json>(name: string, at?: { readonly languageId: string }): T;
  /**
   * Set a setting's value for this run (`settings.set`): global, a
   * language's, or a file's buffer's own; `undefined` drops it.
   */
  setSetting(
    name: string,
    value: boolean | undefined,
    at?: { readonly languageId: string } | { readonly file: string },
  ): Promise<void>;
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

/** A scope of the setting `enabled` the switches set. */
export type Scope = "everywhere" | "language" | "buffer";

/** What the server is asked to do, one of each at a time. */
export type Doing = "signIn" | "signOut" | "command";

/** What the dashboard draws. */
export interface CopilotState {
  /** The server has spoken since this part started: it is running. */
  readonly running: boolean;
  readonly status: CopilotStatus | undefined;
  readonly signIn: DeviceFlow | undefined;
  /** The signed-in account (`checkStatus`'s `user`), once known. */
  readonly account: string | undefined;
  /** Whether Copilot is on, at each scope. */
  readonly scopes: Scopes;
  readonly usage: Usage;
  /** What was pressed and is not answered yet: its button says so. */
  readonly doing: ReadonlySet<Doing>;
  /** The last failure or warning, with when. */
  readonly lastError: { readonly text: string; readonly at: Date } | undefined;
}

/** A switch for a file's language or buffer, with no file. */
export const NO_FILE =
  "エディタでまだファイルを開いていません。ファイルを開いてから、もう一度試してください。";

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
  readonly #doing = new Set<Doing>();
  #active: ActiveEditor | undefined;
  /** The last file an Editor showed: what the scopes are about. */
  #file: ActiveEditor | undefined;
  #account: string | undefined;
  #lastError: CopilotState["lastError"];
  #usage: Usage = { kind: "none" };
  /** The last `checkQuota` asked: an older answer is not taken. */
  #usageAsked = 0;
  /** What the language item was last told, so the same word is not sent again. */
  #published: string | undefined;

  constructor(deps: Deps) {
    this.#deps = deps;
    const { languages } = deps;
    languages.ignoreNotifications(SERVER, IGNORED);
    this.#subscriptions.push(
      languages.onNotification(SERVER, "didChangeStatus", (params) => {
        this.#heard(params);
      }),
      languages.onNotification(SERVER, "copilot/quotaChange", () => {
        if (this.#running) void this.refreshUsage();
      }),
      languages.onNotification(SERVER, "copilot/quotaWarning", (params) => {
        this.#quotaWarning(params);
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
        // A window with no file (the dashboard itself) leaves the file be.
        if (active !== undefined) this.#file = active;
        this.#focus();
        // Its values of `enabled` are the switches the dashboard shows.
        this.#changed();
      }),
      deps.onDidChangeSettings(() => {
        this.#changed();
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
      doing: new Set(this.#doing),
      account: this.#account,
      scopes: this.scopes,
      usage: this.#usage,
      lastError: this.#lastError,
    };
  }

  /** The Workspace of the last file an Editor showed: where the dashboard opens. */
  get workspace(): string | undefined {
    return this.#file?.workspace.id;
  }

  /**
   * Whether Copilot is on at each scope: everywhere (the global value),
   * and for the last file an Editor showed, its language's and its
   * buffer's, as DevHub resolves them (`ActiveEditor.settings` says the
   * buffer's own value and where the value in effect comes from).
   */
  get scopes(): Scopes {
    const everywhere = this.#deps.setting<boolean>("enabled");
    const file = this.#file;
    if (file === undefined) return { everywhere };
    const language = file.languageId;
    const forLanguage = this.#deps.setting<boolean>("enabled", {
      languageId: language,
    });
    const said = file.settings?.["enabled"];
    const own =
      said?.from === "this buffer" && typeof said.value === "boolean"
        ? said.value
        : undefined;
    return {
      everywhere,
      language: {
        id: language,
        on: forLanguage,
        // Under the buffer's own value the language's source is not said.
        own:
          own !== undefined || said === undefined
            ? undefined
            : said.from.startsWith(`${language}, `),
      },
      buffer: {
        file: file.file,
        on: own ?? forLanguage,
        own: own !== undefined,
        ...(said === undefined ? {} : { from: said.from }),
      },
    };
  }

  /**
   * `:Copilot enable|disable|toggle` and the dashboard's switches: the
   * setting `enabled` for this run, everywhere (`:setglobal
   * copilot.enabled`), for the file's language (`--language`,
   * `:setlanguage`) or its buffer (`--buffer`, `:setbuffer`); `toggle`
   * turns over the value in effect there. As the VS Code-era dashboard's
   * switches: everywhere, and for the current language, which goes before
   * everywhere's; a buffer's goes before both. Said.
   */
  async setEnabled(to: boolean | "toggle", where: Scope): Promise<void> {
    const scopes = this.scopes;
    if (where === "everywhere") {
      const on = to === "toggle" ? !scopes.everywhere : to;
      await this.#deps.setSetting("enabled", on);
      const language = scopes.language?.id;
      const own =
        language === undefined
          ? on
          : this.#deps.setting<boolean>("enabled", { languageId: language });
      this.#deps.notify(
        "info",
        `Copilot をすべてのファイルで${onOff(on)}にしました（DevHub を終了するまで）。${
          language !== undefined && own !== on
            ? `${language} には独自の設定があり、${onOff(own)}のままです。`
            : ""
        }`,
      );
      return;
    }
    const { language, buffer } = scopes;
    if (language === undefined || buffer === undefined)
      throw new Error(NO_FILE);
    if (where === "language") {
      const on = to === "toggle" ? !language.on : to;
      await this.#deps.setSetting("enabled", on, { languageId: language.id });
      this.#deps.notify(
        "info",
        `Copilot を ${language.id} で${onOff(on)}にしました（DevHub を終了するまで）。${
          buffer.own && buffer.on !== on
            ? `このバッファには独自の設定があり、${onOff(buffer.on)}のままです。`
            : ""
        }`,
      );
      return;
    }
    const on = to === "toggle" ? !buffer.on : to;
    await this.#deps.setSetting("enabled", on, { file: buffer.file });
    this.#ownValue(on);
    this.#deps.notify(
      "info",
      `Copilot をこのバッファ（${basename(buffer.file)}）で${onOff(on)}にしました。`,
    );
  }

  /**
   * Drop the language's or the buffer's value for this run, so the one
   * under it shows through (`:setlanguage --unset`, `:setbuffer --unset`).
   * Said.
   */
  async dropEnabled(where: "language" | "buffer"): Promise<void> {
    const { language, buffer } = this.scopes;
    if (language === undefined || buffer === undefined)
      throw new Error(NO_FILE);
    if (where === "language") {
      await this.#deps.setSetting("enabled", undefined, {
        languageId: language.id,
      });
      this.#deps.notify(
        "info",
        `Copilot: ${language.id} の設定を外しました。editor-settings.toml に書いた値は残ります。`,
      );
      return;
    }
    await this.#deps.setSetting("enabled", undefined, { file: buffer.file });
    this.#ownValue(undefined);
    this.#deps.notify(
      "info",
      `Copilot: このバッファ（${basename(buffer.file)}）の設定を外し、${language.id} の設定に従います。`,
    );
  }

  /** The buffer's own value as just set: DevHub says it again only when its window is current. */
  #ownValue(value: boolean | undefined): void {
    const file = this.#file;
    if (file === undefined) return;
    const rest = Object.fromEntries(
      Object.entries(file.settings ?? {}).filter(([key]) => key !== "enabled"),
    );
    this.#file = {
      ...file,
      settings:
        value === undefined
          ? rest
          : { ...rest, enabled: { value, from: "this buffer" } },
    };
    this.#changed();
  }

  /** A failure or a warning, kept for the dashboard. */
  noteError(text: string): void {
    this.#lastError = { text, at: new Date() };
    this.#changed();
  }

  /**
   * Ask the server for the usage (`checkQuota`) and keep its answer, or
   * why there is none; what was known stands until then. While it is not
   * running or signed out there is nothing to ask. A failure is logged and
   * kept, so it is said wherever the usage is shown.
   */
  async refreshUsage(): Promise<Usage> {
    // Every call is the latest word: an answer still on its way is not taken.
    const asked = ++this.#usageAsked;
    if (!this.#running || this.#status?.kind === "Error") {
      this.#setUsage(this.#running ? { kind: "signedOut" } : { kind: "none" });
      return this.#usage;
    }
    const last = knownQuota(this.#usage);
    this.#setUsage({ kind: "asking", ...(last === undefined ? {} : { last }) });
    const failed = (failure: unknown, said?: string): Usage => {
      this.#deps.log.error(
        `Copilot's usage could not be had: ${failureText(failure)}`,
      );
      return { kind: "failed", ...(said === undefined ? {} : { said }) };
    };
    const usage = await this.#deps.languages
      .sendRequest(SERVER, "checkQuota", {})
      .then(
        (answer): Usage => {
          try {
            return { kind: "known", quota: readQuota(answer) };
          } catch (failure: unknown) {
            return failed(failure);
          }
        },
        (failure: unknown) => failed(failure, failureText(failure)),
      );
    if (asked === this.#usageAsked) this.#setUsage(usage);
    return usage;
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
      this.#account = accountOf(answer);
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
        `Copilot: サインインの途中です。コードは ${this.#signIn.userCode} です。`,
      );
      return;
    }
    if (this.#doing.has("signIn")) return;
    const answer = await this.#during("signIn", () =>
      this.#deps.languages.sendRequest(SERVER, "signIn", {}),
    );
    const flow = readSignIn(answer);
    if (flow.kind === "status") {
      this.#deps.notify("info", flow.text);
      return;
    }
    this.#setSignIn({ ...flow.flow, waiting: false });
    await this.#deps.copy(flow.flow.userCode);
    const go = await this.#deps.ask(
      `GitHub のサインインページで ${flow.flow.userCode} を入力してください（クリップボードにコピーしました）`,
      [
        { id: "open", label: "サインインページを開く" },
        { id: "cancel", label: "キャンセル" },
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
    if (flow === undefined) throw new Error("サインインはもう終わっています。");
    await this.#deps.copy(flow.userCode);
    this.#deps.notify("info", `コピーしました: ${flow.userCode}`);
  }

  /**
   * Run the sign-in's command: the server opens GitHub's page
   * (`window/showDocument`) and answers once the person is done there.
   */
  async continueSignIn(): Promise<void> {
    const flow = this.#signIn;
    if (flow === undefined) throw new Error("サインインはもう終わっています。");
    if (flow.waiting) return;
    this.#setSignIn({ ...flow, waiting: true });
    try {
      await this.#answered(() => this.#execute(flow.command));
    } finally {
      this.#setSignIn(undefined);
    }
  }

  /** Forget the sign-in under way (the page's Cancel). */
  cancelSignIn(): void {
    this.#setSignIn(undefined);
  }

  async signOut(): Promise<void> {
    if (this.#doing.has("signOut")) return;
    const answer = await this.#during("signOut", () =>
      this.#deps.languages.sendRequest(SERVER, "signOut", {}),
    );
    const status = objectOf(answer)?.["status"];
    if (typeof status === "string" && status !== "NotSignedIn") {
      this.#deps.log.error(`Copilot's signOut answered ${status}`);
      throw new Error("Copilot からサインアウトできませんでした。もう一度試してください。");
    }
    this.#deps.notify("info", "Copilot からサインアウトしました。");
  }

  /** Run the command the status offers (sign in, quota). */
  async runStatusCommand(): Promise<void> {
    const command = this.#status?.command;
    if (command === undefined)
      throw new Error("Copilot の状態が変わり、この操作はもう要りません。");
    if (this.#doing.has("command")) return;
    await this.#during("command", () => this.#execute(command));
  }

  /** Asks the server for something, said as under way until it answers. */
  async #during<T>(what: Doing, run: () => Promise<T>): Promise<T> {
    this.#doing.add(what);
    this.#changed();
    try {
      return await this.#answered(run);
    } finally {
      this.#doing.delete(what);
      this.#changed();
    }
  }

  /** Runs a request the person made; the server's refusal is thrown as a sentence for them that quotes it. */
  async #answered<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (failure: unknown) {
      const said = failureText(failure);
      this.#deps.log.error(`Copilot's server refused: ${said}`);
      throw new Error(
        this.#running
          ? `Copilot に断られました。もう一度試してください。（Copilot の応答: ${said}）`
          : "Copilot はまだ動いていません。エディタでファイルを開いてから、もう一度試してください。",
      );
    }
  }

  dispose(): void {
    for (const one of this.#subscriptions.splice(0)) one.dispose();
    this.#listeners.clear();
  }

  /** `copilot/quotaWarning` (`{ title, message, severity }`): its message, as a notice of its severity. */
  #quotaWarning(params: Json): void {
    const warning = objectOf(params);
    const message = warning?.["message"];
    if (typeof message !== "string" || message.trim() === "") {
      this.#deps.log.error("a quota warning Copilot sent has no message");
      return;
    }
    this.#deps.notify(
      warning?.["severity"] === "warning" ? "warning" : "info",
      `Copilot: ${message}`,
    );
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
    const before = this.#status;
    this.#running = true;
    this.#status = status;
    if (first) this.#focus();
    this.#changed();
    // The usage is the account's: asked again when the server's word
    // changes (a sign-in, a sign-out, a warning), not at each `busy`.
    if (before?.kind !== status.kind || before.message !== status.message) {
      if (status.kind === "Warning") this.noteError(said(status));
      if (status.kind !== "Normal") this.#account = undefined;
      else if (before?.kind !== "Normal") void this.#askAccount();
      void this.refreshUsage();
    }
  }

  /** The signed-in account's name (`checkStatus`'s `user`); none is no news. */
  async #askAccount(): Promise<void> {
    try {
      const answer = await this.#deps.languages.sendRequest(
        SERVER,
        "checkStatus",
        {},
      );
      if (this.#status?.kind !== "Normal") return;
      this.#account = accountOf(answer);
      this.#changed();
    } catch (failure: unknown) {
      this.#deps.log.error(
        `Copilot's account could not be had: ${failureText(failure)}`,
      );
    }
  }

  #setUsage(usage: Usage): void {
    this.#usage = usage;
    this.#changed();
  }

  /** The language item's word, by the one rule, when it is not what it was. */
  #publish(): void {
    const word = itemStatus(this.#status, this.#usage);
    const json = JSON.stringify(word ?? null);
    if (json === this.#published) return;
    // Nothing said yet, and nothing to say: DevHub's default stands.
    if (this.#published === undefined && word === undefined) return;
    this.#published = json;
    this.#deps.languages.setStatus(SERVER, word);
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

  /** Any fact changed: the language item and the pages follow. */
  #changed(): void {
    this.#publish();
    for (const fn of this.#listeners) fn();
  }
}

/** `checkStatus`'s `user`, when it names one. */
function accountOf(answer: Json): string | undefined {
  const user = objectOf(answer)?.["user"];
  return typeof user === "string" && user.trim() !== "" ? user : undefined;
}

/** A path's last name. */
function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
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
  if (typeof one["status"] === "string") {
    const status = statusOfCheck(answer);
    if (status.kind !== "Normal") return { kind: "status", text: said(status) };
    const user = one["user"];
    return {
      kind: "status",
      text:
        typeof user === "string"
          ? `Copilot にはもう ${user} でサインインしています。`
          : "Copilot にはもうサインインしています。",
    };
  }
  throw new Error("Copilot's signIn answered neither a code nor a status");
}
