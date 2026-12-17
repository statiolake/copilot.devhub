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
import { quotaLines, type Usage } from "./quota.js";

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

const onOff = (on: boolean): string => (on ? "on" : "off");

/** The scopes in one line: `off for this markdown buffer (this buffer); on everywhere`. */
export function scopesText(one: Scopes): string {
  if (one.buffer === undefined || one.language === undefined)
    return `${onOff(one.everywhere)} everywhere`;
  const from = one.buffer.from === undefined ? "" : ` (${one.buffer.from})`;
  return `${onOff(one.buffer.on)} for this ${one.language.id} buffer${from}; ${onOff(one.everywhere)} everywhere`;
}

/** The usage in lines (none while there is nothing to say). */
export function usageLines(usage: Usage): string[] {
  switch (usage.kind) {
    case "none":
      return [];
    case "signedOut":
      return ["Usage: sign in to see it"];
    case "asking":
      return ["Usage: asking Copilot's server"];
    case "failed":
      return [`Usage: not known: ${usage.message}`];
    case "known":
      return quotaLines(usage.quota);
  }
}

/** The completions quota is used up and no overage is permitted: no more suggestions this period. */
export function quotaReached(usage: Usage): boolean {
  if (usage.kind !== "known") return false;
  const one = usage.quota.completions;
  return !one.unlimited && !one.overagePermitted && one.percentRemaining <= 0;
}

/** What a click on the item does, said last in its tooltip. */
export const CLICK = "Click for Copilot's dashboard (:Copilot dashboard)";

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
        text: "signed out",
        tone: "error",
        detail: detail(said(status), "Sign in with :Copilot signin"),
        serving: false,
      };
    case "Warning":
      return { text: "warning", tone: "warning", detail: detail(said(status)) };
    case "Inactive":
    case "Normal":
      if (quotaReached(usage))
        return {
          text: "quota reached",
          tone: "warning",
          detail: detail("The code completions quota is used up"),
        };
      if (status.busy)
        return { text: "working", tone: "info", detail: detail("Making a suggestion") };
      if (status.kind === "Inactive")
        return { text: "inactive", tone: "info", detail: detail(said(status)) };
      return { text: "ready", tone: "info", detail: detail("Signed in and ready") };
  }
}

/** The server's word for its status: its message, else its kind. */
export function said(status: CopilotStatus): string {
  return status.message.trim() === "" ? status.kind : status.message;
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
        message: "You are not signed into GitHub.",
        busy: false,
      };
    case "NotAuthorized":
      return {
        kind: "Error",
        message: "Your GitHub account is not authorized for Copilot.",
        busy: false,
      };
    default:
      return { kind: "Warning", message: `Copilot: ${status}`, busy: false };
  }
}
