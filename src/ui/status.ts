/**
 * What Copilot's language server says of itself, read and told to DevHub.
 *
 * - **`didChangeStatus`** (the README's "Status Notification"): `kind`
 *   (`Normal`, `Error`, `Warning`, `Inactive`), `message`, `busy` and an
 *   optional `command`. Anything else is refused, said in the part's log
 *   by its caller, never guessed at.
 * - **The language item** (`languages.setStatus`): `Normal` says nothing
 *   (the item shows `copilot` alone); `Error` ("When not authorized and
 *   authenticated") is the message in the error tone and withholds the
 *   server, so DevHub does not ask for ghost text that can only fail;
 *   `Warning` and `Inactive` are the message in their tone, still serving.
 */
import type { Json, ServerStatus } from "@devhub/api";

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

/** The language item's word for a status (`undefined`: nothing to say). */
export function serverStatus(status: CopilotStatus): ServerStatus | undefined {
  const text = status.message.trim() === "" ? status.kind : status.message;
  switch (status.kind) {
    case "Normal":
      return undefined;
    case "Error":
      return { text, tone: "error", serving: false };
    case "Warning":
      return { text, tone: "warning" };
    case "Inactive":
      return { text, tone: "info" };
  }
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
