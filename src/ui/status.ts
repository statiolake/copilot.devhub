/**
 * What Copilot's language server says of itself, read, and the one rule
 * that turns it, with the person's switch and the usage, into DevHub's
 * language item.
 *
 * - **`didChangeStatus`** (the README's "Status Notification"): `kind`
 *   (`Normal`, `Error`, `Warning`, `Inactive`), `message`, `busy` (a
 *   completion is in flight) and an optional `command`. Anything else is
 *   refused, said in the part's log by its caller, never guessed at.
 * - **The language item** (`languages.setStatus`, `itemStatus`): a word
 *   or two and a tone, by one rule; the sentence and the usage are its
 *   tooltip's. A click on it opens the dashboard in a card (the
 *   manifest's `statusPage`). On and off is not the part's word: it is the
 *   setting `enabled`, per file, and DevHub says it itself
 *   (`copilot: オフ`, with where it is set off) for a file it is off for.
 */
import type { Json, ServerStatus } from "@devhub/api";
import { knownQuota, quotaLines, type Usage } from "./quota.js";

export type StatusKind = "Normal" | "Error" | "Warning" | "Inactive";

/** An LSP `Command`, as the server sends it. */
export interface LspCommand {
  readonly title: string;
  readonly command: string;
  readonly arguments: readonly Json[];
}

export interface CopilotStatus {
  readonly kind: StatusKind;
  readonly message: string;
  readonly busy: boolean;
  /** What the server offers the person to do about it (sign in, quota). */
  readonly command?: LspCommand;
}

const KINDS: ReadonlySet<string> = new Set([
  "Normal",
  "Error",
  "Warning",
  "Inactive",
]);

/** `value` as a JSON object, or `undefined` when it is not one. */
export function objectOf(
  value: Json | undefined,
): { readonly [key: string]: Json } | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  return value as { readonly [key: string]: Json };
}

function record(value: Json, what: string): { readonly [key: string]: Json } {
  const one = objectOf(value);
  if (one === undefined) throw new Error(`${what} is not an object`);
  return one;
}

/** An LSP `Command`; `undefined` when absent. */
export function readCommand(
  value: Json | undefined,
  what: string,
): LspCommand | undefined {
  if (value === undefined || value === null) return undefined;
  const one = record(value, what);
  if (typeof one["command"] !== "string")
    throw new Error(`${what} names no command`);
  const args = one["arguments"];
  if (args !== undefined && !Array.isArray(args))
    throw new Error(`${what}'s arguments are not a list`);
  return {
    title: typeof one["title"] === "string" ? one["title"] : one["command"],
    command: one["command"],
    arguments: (args ?? []) as readonly Json[],
  };
}

/** `didChangeStatus`'s params. */
export function readStatus(params: Json): CopilotStatus {
  const one = record(params, "didChangeStatus");
  const kind = one["kind"];
  if (typeof kind !== "string" || !KINDS.has(kind))
    throw new Error(`didChangeStatus has the kind ${JSON.stringify(kind)}`);
  const message = one["message"];
  if (message !== undefined && typeof message !== "string")
    throw new Error("didChangeStatus's message is not text");
  const command = readCommand(one["command"], "didChangeStatus's command");
  return {
    kind: kind as StatusKind,
    message: message ?? "",
    busy: one["busy"] === true,
    ...(command === undefined ? {} : { command }),
  };
}

/**
 * Whether Copilot is on, at each scope of the setting `enabled` that
 * DevHub resolves for a file (its buffer's own value, else its language's,
 * else the global one): everywhere, and, for the file the dashboard is
 * about (the last file an Editor showed), its language and its buffer.
 * Each with its effective value; the language's and the buffer's say
 * whether they hold a value of their own, when that is known, and the
 * buffer's where its value comes from in `:set`'s words.
 */
export interface Scopes {
  /** The global value: for every file with no value of its own. */
  readonly everywhere: boolean;
  /** The file's language: `on` is its value, its own or everywhere's. */
  readonly language?: {
    readonly id: string;
    readonly on: boolean;
    /** It holds a value of its own; `undefined`: not known (the buffer's own value hides it). */
    readonly own: boolean | undefined;
  };
  /** The file's buffer: `on` is what DevHub resolves for it. */
  readonly buffer?: {
    readonly file: string;
    readonly on: boolean;
    readonly own: boolean;
    /** Where its value comes from (`this buffer`, `markdown, editor-settings.toml`), when known. */
    readonly from?: string;
  };
}

export const onOff = (on: boolean): string => (on ? "オン" : "オフ");

/**
 * Where a value comes from, for the person: DevHub gives it in fixed
 * English words (`ActiveEditor.settings`' `from`).
 */
export function fromText(from: string): string {
  const parts = from.split(", ");
  return parts
    .map((part) => {
      switch (part) {
        case "this buffer":
          return "このバッファの設定";
        case "this window":
          return "このペーンの設定";
        case "set for this run":
          return "DevHub を終了するまでの設定";
        case "the default":
          return "デフォルト";
        default:
          return part;
      }
    })
    .join("、");
}

/** The usage in lines (none while there is nothing to say). */
export function usageLines(usage: Usage): string[] {
  switch (usage.kind) {
    case "none":
      return [];
    case "signedOut":
      return ["使用量: サインインすると表示します"];
    case "asking":
      return usage.last === undefined
        ? ["使用量: 読み込み中…"]
        : quotaLines(usage.last);
    case "failed":
      return ["使用量: 読み込めませんでした"];
    case "known":
      return quotaLines(usage.quota);
  }
}

/** The completions quota is used up and no overage is permitted: no more suggestions this period. */
export function quotaReached(usage: Usage): boolean {
  const one = knownQuota(usage)?.completions;
  if (one === undefined) return false;
  return !one.unlimited && !one.overagePermitted && one.percentRemaining <= 0;
}

/** The code completions are used up, for the person. */
export const QUOTA_REACHED =
  "コード補完の使用量が上限に達しました。リセットされるまで提案は出ません。";

/** What a click on the item does, said last in its tooltip. */
export const CLICK = "クリックで Copilot のダッシュボードを開く";

/**
 * The language item's word: the one rule, a word or two and a tone (the
 * sentence is the tooltip's). `status` is the server's last
 * (`undefined` while it has said nothing: not running, DevHub's own word
 * stands). Exactly one of, in this order: signed out (`Error`, "When not
 * authorized and authenticated"; the whole server withheld, so DevHub
 * does not ask for ghost text that can only fail), the server's warning,
 * the completions quota used up, working (`busy`), inactive (the
 * server's `Inactive`), ready. Off is not the part's word: DevHub says
 * `copilot: オフ` for a file the setting `enabled` is off for, with where.
 */
export function itemStatus(
  status: CopilotStatus | undefined,
  usage: Usage,
): ServerStatus | undefined {
  if (status === undefined) return undefined;
  // The tooltip: what the word stands for, the usage, the click.
  const detail = (...first: string[]): string =>
    [...first, ...usageLines(usage), CLICK].join("\n");
  switch (status.kind) {
    case "Error":
      return {
        text: "未サインイン",
        tone: errorTone(status),
        detail: detail(said(status), "ダッシュボードからサインインできます"),
        serving: false,
      };
    case "Warning":
      return { text: "警告", tone: "warning", detail: detail(said(status)) };
    case "Inactive":
    case "Normal":
      if (quotaReached(usage))
        return {
          text: "上限に到達",
          tone: "warning",
          detail: detail(QUOTA_REACHED),
        };
      if (status.busy)
        return { text: "処理中", tone: "info", detail: detail("提案を作っています") };
      if (status.kind === "Inactive")
        return { text: "対象外", tone: "info", detail: detail(said(status)) };
      return { text: "準備完了", tone: "info", detail: detail("サインイン済みで、提案できます") };
  }
}

/** What the server says while nobody is signed in: not a failure, a step still to take. */
export const NOT_SIGNED_IN = "You are not signed into GitHub.";

/** An `Error` status's tone: signing in is still to do, or something is wrong. */
export const errorTone = (status: CopilotStatus): "warning" | "error" =>
  status.message.trim() === NOT_SIGNED_IN ? "warning" : "error";

/** The server's sentences the person meets, in Japanese. */
const SENTENCES: Readonly<Record<string, string>> = {
  [NOT_SIGNED_IN]: "GitHub にサインインしていません。",
  "Your GitHub account is not authorized for Copilot.":
    "この GitHub アカウントでは Copilot を使えません。Copilot のプランを確かめるか、別のアカウントでサインインしてください。",
};

/** What a status with no sentence of the server's says. */
const UNSAID: Readonly<Record<StatusKind, string>> = {
  Normal: "提案できます。",
  Error: "Copilot を使えません。もう一度サインインしてください。",
  Warning: "Copilot が問題を知らせていますが、理由は届いていません。",
  Inactive: "このファイルには提案しません。",
};

/** The status in a sentence: Japanese for what is known, else the server's own words, else what its kind means. */
export function said(status: CopilotStatus): string {
  const message = status.message.trim();
  return message === ""
    ? UNSAID[status.kind]
    : (SENTENCES[message] ?? message);
}

/**
 * `checkStatus`'s answer (`{ status, user? }`) as the status
 * `didChangeStatus` would have said: signed in (`OK`, `MaybeOK`,
 * `AlreadySignedIn`) is `Normal`; `NotSignedIn` is the server's own
 * "You are not signed into GitHub."; `NotAuthorized` an error too; any
 * other a warning naming it.
 */
export function statusOfCheck(answer: Json): CopilotStatus {
  const status = record(answer, "checkStatus's answer")["status"];
  if (typeof status !== "string")
    throw new Error("checkStatus's answer has no status");
  switch (status) {
    case "OK":
    case "MaybeOK":
    case "AlreadySignedIn":
      return { kind: "Normal", message: "", busy: false };
    case "NotSignedIn":
      return {
        kind: "Error",
        message: NOT_SIGNED_IN,
        busy: false,
      };
    case "NotAuthorized":
      return {
        kind: "Error",
        message: "Your GitHub account is not authorized for Copilot.",
        busy: false,
      };
    default:
      return { kind: "Warning", message: `Copilot の応答: ${status}`, busy: false };
  }
}
