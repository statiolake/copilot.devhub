/**
 * What Copilot's language server says of itself, read, and the one rule
 * that turns it, with the person's switch and the usage, into DevHub's
 * language item.
 *
 * - **`didChangeStatus`** (the README's "Status Notification"): `kind`
 *   (`Normal`, `Error`, `Warning`, `Inactive`), `message`, `busy` (a
 *   completion is in flight) and an optional `command`. Anything else is
 *   refused, said in the part's log by its caller, never guessed at.
 * - **The language item** (`languages.setStatus`, `itemStatus`): exactly
 *   one of, in this order, signed out (`Error`, "When not authorized and
 *   authenticated"; the whole server withheld, so DevHub does not ask for
 *   ghost text that can only fail), the server's warning, working
 *   (`busy`), the server's `Inactive` word, or ready. Its tooltip says the
 *   state and the usage. On and off is not the part's word: it is the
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
 * Whether Copilot is on: for the current file, by DevHub's one resolver
 * (its buffer's, its language's or the global value of `enabled`), and
 * everywhere (the global value).
 */
export interface Switch {
  /** For the current file; without one, everywhere's. */
  readonly on: boolean;
  /** The global value: for every file with no value of its own. */
  readonly everywhere: boolean;
  /** The current file's language, when there is one. */
  readonly language?: string;
  /** Where the current file's value comes from, in `:set`'s words (`markdown, editor-settings.toml`). */
  readonly from?: string;
}

const onOff = (on: boolean): string => (on ? "on" : "off");

/** The switch in words: `Off for this markdown file (markdown, editor-settings.toml); on everywhere`. */
export function switchText(one: Switch): string {
  if (one.language === undefined) return `${one.on ? "On" : "Off"} everywhere`;
  const from = one.from === undefined ? "" : ` (${one.from})`;
  return `${one.on ? "On" : "Off"} for this ${one.language} file${from}; ${onOff(one.everywhere)} everywhere`;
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

/**
 * The language item's word: the one rule. `status` is the server's last
 * (`undefined` while it has said nothing: not running). Signed out, the
 * whole server is withheld (`serving: false`); a file it is off for is
 * withheld by DevHub itself (the manifest's `enabledBy`).
 */
export function itemStatus(
  status: CopilotStatus | undefined,
  usage: Usage,
): ServerStatus | undefined {
  // The tooltip, after the text DevHub draws it beside: what the text
  // does not say, then the usage.
  const detail = (...first: string[]): string =>
    [...first, ...usageLines(usage)].join("\n");
  if (status === undefined) return undefined;
  const text = said(status);
  switch (status.kind) {
    case "Error":
      return {
        text,
        tone: "error",
        detail: detail("Sign in with :Copilot signin"),
        serving: false,
      };
    case "Warning":
      return { text, tone: "warning", detail: detail() };
    case "Inactive":
    case "Normal":
      if (status.busy) return { text: "working", tone: "info", detail: detail() };
      return { text: status.kind === "Inactive" ? text : "ready", tone: "info", detail: detail() };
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
