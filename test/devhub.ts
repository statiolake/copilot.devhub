/**
 * A stand-in for what DevHub does with the manifest's `copilot` server, for
 * the tests: it starts a server process, sends `initialize` with the
 * manifest's `initializationOptions` (its `${devhub.version}` and
 * `${extension.version}` filled, as DevHub's main fills them), `initialized`,
 * then the manifest's `settings` as `workspace/didChangeConfiguration`
 * through the part's `send` hooks; it answers `window/showDocument` (DevHub
 * opens the page in the Workspace's browser) and hands the part
 * `languages` over that process. `FakeSettings` is DevHub's settings
 * layers for the extension's settings, resolved as DevHub's one resolver
 * does (a buffer's own value, then a language's, this run's over the
 * file's, before the global one); the stand-in gives the server a file
 * only while the server's `enabledBy` setting is true for it, as DevHub's
 * client does.
 * A notification of the server's that nothing hears (DevHub's client, the
 * part's `onNotification`) and the part did not declare it ignores
 * (`ignoreNotifications`) is an anomaly, as in DevHub's LSP trace
 * (`anomalies`); `$/` ones a client may ignore.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import type {
  Disposable,
  Json,
  LanguageMiddleware,
  Languages,
  ServerStatus,
} from "@devhub/api";

export const MANIFEST = JSON.parse(
  readFileSync(new URL("../manifest.json", import.meta.url), "utf8"),
) as {
  version: string;
  parts: {
    ui: {
      servers: {
        id: string;
        initializationOptions: Json;
        settings: Json;
        enabledBy?: string;
      }[];
    };
  };
  settings: {
    [name: string]: { default: Json; scopes?: readonly string[] };
  };
};

type Values = { [name: string]: Json };

/** The server's notifications DevHub's client hears itself. */
const DEVHUB_HEARS: ReadonlySet<string> = new Set([
  "window/logMessage",
  "window/showMessage",
  "textDocument/publishDiagnostics",
  "telemetry/event",
]);

/** The extension's settings as DevHub layers them: the files and this run, each global and per language. */
export class FakeSettings {
  readonly file: { global: Values; languages: { [id: string]: Values } } = {
    global: {},
    languages: {},
  };
  readonly run: { global: Values; languages: { [id: string]: Values } } = {
    global: {},
    languages: {},
  };
  /** Each file's buffer's own values (`:setbuffer`, `settings.set` at a file). */
  readonly buffers: { [file: string]: Values } = {};
  readonly #listeners = new Set<() => void>();

  /** As `ctx.settings.get`: a language's value when it holds one, else the global one; this run's over the file's. */
  get<T extends Json>(name: string, at?: { readonly languageId: string }): T {
    const declared = MANIFEST.settings[name];
    if (declared === undefined) throw new Error(`no setting ${name}`);
    const language =
      at !== undefined && (declared.scopes ?? []).includes("language")
        ? (this.run.languages[at.languageId]?.[name] ??
          this.file.languages[at.languageId]?.[name])
        : undefined;
    return (language ??
      this.run.global[name] ??
      this.file.global[name] ??
      declared.default) as T;
  }

  /** What DevHub resolves for a file's buffer: its own value, else `get`'s for its language. */
  resolve<T extends Json>(name: string, file: string, languageId: string): T {
    return (this.buffers[file]?.[name] ?? this.get(name, { languageId })) as T;
  }

  /** As `ctx.settings.set`: this run's value, global, a language's or a file's buffer's. */
  set(
    name: string,
    value: boolean | number | string | undefined,
    at?: { readonly languageId: string } | { readonly file: string },
  ): Promise<void> {
    const declared = MANIFEST.settings[name];
    if (declared === undefined)
      return Promise.reject(new Error(`no setting ${name}`));
    const scope =
      at === undefined ? "global" : "file" in at ? "buffer" : "language";
    if (!(declared.scopes ?? ["global"]).includes(scope))
      return Promise.reject(new Error(`${name} has no ${scope} value`));
    const values =
      at === undefined
        ? this.run.global
        : "file" in at
          ? (this.buffers[at.file] ??= {})
          : (this.run.languages[at.languageId] ??= {});
    if (value === undefined) delete values[name];
    else values[name] = value;
    this.changed();
    return Promise.resolve();
  }

  /** A file changed (the test wrote one): told as DevHub tells it. */
  changed(): void {
    for (const fn of this.#listeners) fn();
  }

  onDidChange(fn: () => void): Disposable {
    this.#listeners.add(fn);
    return { dispose: () => this.#listeners.delete(fn) };
  }
}

function filled(value: Json, devhub: string): Json {
  if (typeof value === "string")
    return value
      .replaceAll("${devhub.version}", devhub)
      .replaceAll("${extension.version}", MANIFEST.version);
  if (Array.isArray(value)) return value.map((one) => filled(one, devhub));
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, one]) => [key, filled(one, devhub)]),
    );
  return value;
}

interface Waiting {
  resolve(value: Json): void;
  reject(error: Error): void;
}

export class DevHubStandIn {
  readonly #child: ChildProcess;
  readonly #waiting = new Map<number, Waiting>();
  readonly #listeners = new Map<string, Set<(params: Json) => void>>();
  readonly #hooks: { methods: readonly string[]; hooks: LanguageMiddleware }[] =
    [];
  #next = 1;
  #buffer = Buffer.alloc(0);
  /** What `window/showDocument` asked to open. */
  readonly shown: Json[] = [];
  /** Every `setStatus` the part made, in order. */
  readonly statuses: (ServerStatus | undefined)[] = [];
  /** The notifications DevHub's trace would say nothing hears, in order. */
  readonly anomalies: string[] = [];
  /** What the part declared it does not hear, with why. */
  ignored: { readonly [method: string]: string } = {};

  /** The settings DevHub resolves the server's gate by (`enabledBy`). */
  readonly settings: FakeSettings;

  constructor(
    program: string,
    options: {
      readonly env?: NodeJS.ProcessEnv;
      readonly stderr?: boolean;
      readonly settings?: FakeSettings;
    } = {},
  ) {
    this.settings = options.settings ?? new FakeSettings();
    this.#child = spawn(process.execPath, [program, "--stdio"], {
      stdio: ["pipe", "pipe", options.stderr === false ? "ignore" : "inherit"],
      ...(options.env === undefined ? {} : { env: options.env }),
    });
    this.#child.stdout!.on("data", (chunk: Buffer) => {
      this.#read(chunk);
    });
    // A server that ends fails what waits on it, as DevHub's client does.
    this.#child.once("exit", (code, signal) => {
      for (const one of this.#waiting.values())
        one.reject(
          new Error(
            `the server ended (${signal ?? `exit ${String(code)}`}) before it answered`,
          ),
        );
      this.#waiting.clear();
    });
  }

  /** What the part is given as `ctx.languages`, for the manifest's server alone. */
  readonly languages: Pick<
    Languages,
    | "sendRequest"
    | "sendNotification"
    | "onNotification"
    | "middleware"
    | "setStatus"
    | "ignoreNotifications"
  > = {
    sendRequest: async <T extends Json | void = Json>(
      server: string,
      method: string,
      params: Json,
    ) => {
      this.#own(server);
      return (await this.request(method, params)) as T;
    },
    sendNotification: (server, method, params) => {
      this.#own(server);
      this.notify(method, params);
    },
    onNotification: (server, method, fn) => {
      this.#own(server);
      let set = this.#listeners.get(method);
      if (set === undefined) {
        set = new Set();
        this.#listeners.set(method, set);
      }
      set.add(fn);
      return { dispose: () => set.delete(fn) } satisfies Disposable;
    },
    middleware: (server, methods, hooks) => {
      this.#own(server);
      const one = { methods, hooks };
      this.#hooks.push(one);
      return {
        dispose: () => {
          this.#hooks.splice(this.#hooks.indexOf(one), 1);
        },
      };
    },
    setStatus: (server, status) => {
      this.#own(server);
      this.statuses.push(status);
    },
    ignoreNotifications: (server, methods) => {
      this.#own(server);
      for (const [method, why] of Object.entries(methods))
        if (why.trim() === "")
          throw new Error(`ignoreNotifications gives no reason for ${method}`);
      this.ignored = { ...methods };
    },
  };

  /** DevHub's start of the server: `initialize`, `initialized`, its configuration. */
  async start(devhubVersion: string, folder?: string): Promise<void> {
    const server = MANIFEST.parts.ui.servers[0]!;
    await this.request("initialize", {
      processId: process.pid,
      clientInfo: { name: "DevHub" },
      rootUri: null,
      workspaceFolders:
        folder === undefined
          ? null
          : [{ uri: `file://${folder}`, name: folder.split("/").at(-1)! }],
      capabilities: {},
      initializationOptions: filled(server.initializationOptions, devhubVersion),
    });
    this.notify("initialized", {});
    let params: Json = { settings: server.settings };
    for (const one of this.#hooks)
      if (one.methods.includes("workspace/didChangeConfiguration")) {
        const changed: Json | void = await one.hooks.send?.(
          "workspace/didChangeConfiguration",
          params,
        );
        if (changed !== undefined) params = changed;
      }
    this.notify("workspace/didChangeConfiguration", params);
  }

  /** DevHub's own news to the part (CP1's `devhub/inlineCompletion/*`). */
  tellPart(method: string, params: Json): void {
    for (const fn of this.#listeners.get(method) ?? []) fn(params);
  }

  /**
   * The page asking for ghost text at a key in a file of `languageId`, as
   * DevHub's does: only while the part has not withheld the server
   * (`serving: false`), as `lsp/provides` then names no feature, and while
   * the server's `enabledBy` setting is true for the file (else DevHub
   * never gave it the file). `undefined`: nothing was asked.
   */
  async typed(uri: string, languageId = "python"): Promise<Json | undefined> {
    if (this.statuses.at(-1)?.serving === false) return undefined;
    const gate = MANIFEST.parts.ui.servers[0]!.enabledBy;
    if (
      gate !== undefined &&
      this.settings.resolve(gate, new URL(uri).pathname, languageId) !== true
    )
      return undefined;
    return this.request("textDocument/inlineCompletion", {
      textDocument: { uri, version: 1 },
      position: { line: 0, character: 0 },
      context: { triggerKind: 2 },
      formattingOptions: { tabSize: 4, insertSpaces: true },
    });
  }

  /** What the server has received, in order. */
  async received(): Promise<{ method: string; params: Json }[]> {
    return (await this.request("fake/received", null)) as never;
  }

  request(method: string, params: Json): Promise<Json> {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      this.#write({ id, method, params });
    });
  }

  notify(method: string, params: Json): void {
    this.#write({ method, params });
  }

  async stop(): Promise<void> {
    if (this.#child.exitCode !== null || this.#child.signalCode !== null)
      return;
    await this.request("shutdown", null);
    this.notify("exit", null);
    await new Promise<void>((resolve) => {
      if (this.#child.exitCode !== null) resolve();
      else this.#child.once("exit", () => resolve());
    });
  }

  #own(server: string): void {
    if (server !== "copilot")
      throw new Error(`${server} is not a server the ui part declares`);
  }

  #write(message: { readonly [key: string]: Json | undefined }): void {
    const text = JSON.stringify({ jsonrpc: "2.0", ...message });
    this.#child.stdin!.write(
      `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
    );
  }

  #read(chunk: Buffer): void {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    for (;;) {
      const head = this.#buffer.indexOf("\r\n\r\n");
      if (head < 0) return;
      const length = Number(
        /Content-Length: (\d+)/iu.exec(
          this.#buffer.subarray(0, head).toString(),
        )?.[1],
      );
      if (this.#buffer.length < head + 4 + length) return;
      const message = JSON.parse(
        this.#buffer.subarray(head + 4, head + 4 + length).toString(),
      ) as {
        id?: number | string;
        method?: string;
        params?: Json;
        result?: Json;
        error?: { message: string; code: number };
      };
      this.#buffer = this.#buffer.subarray(head + 4 + length);
      this.#handle(message);
    }
  }

  #handle(message: {
    id?: number | string;
    method?: string;
    params?: Json;
    result?: Json;
    error?: { message: string; code: number };
  }): void {
    if (message.method === undefined) {
      const one = this.#waiting.get(message.id as number);
      this.#waiting.delete(message.id as number);
      if (message.error !== undefined)
        one?.reject(
          Object.assign(new Error(message.error.message), {
            code: message.error.code,
          }),
        );
      else one?.resolve(message.result ?? null);
      return;
    }
    if (message.id !== undefined) {
      if (message.method === "window/showDocument") {
        this.shown.push(message.params ?? null);
        this.#write({ id: message.id, result: { success: true } });
      } else {
        this.#write({
          id: message.id,
          error: { code: -32601, message: `no ${message.method}` } as never,
        });
      }
      return;
    }
    const listeners = this.#listeners.get(message.method);
    if (
      (listeners === undefined || listeners.size === 0) &&
      !DEVHUB_HEARS.has(message.method) &&
      !message.method.startsWith("$/") &&
      this.ignored[message.method] === undefined
    )
      this.anomalies.push(
        `the notification ${message.method}, which nothing here hears`,
      );
    for (const fn of listeners ?? []) fn(message.params ?? null);
  }
}
