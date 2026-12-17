/**
 * Copilot's dashboard: its page, a pane of its own in the Workspace that
 * opens it (it is about DevHub as a whole: the master's decision 4), drawn by
 * DevHub from the regions below, so it wears DevHub's theme. It is what
 * the VS Code era's status bar dashboard was, and it opens the same way:
 * a click on Copilot's word in the Editor's status bar (the manifest's
 * `statusPage`: the same page, in a card over the word), `:Copilot
 * dashboard` (or `:Copilot` alone), or a key bound to `ext:statiolake/copilot.devhub:dashboard`. Every action is on a
 * key; `<Tab>` moves between the regions.
 *
 * - **State and account**: the server's state in its tone (not running,
 *   signed out, ready, working, a warning, the quota reached), the
 *   account and plan; sign in (`s`) or out (`S`), and the status's own
 *   command (`r`). A sign-in under way shows its code instead: `y`
 *   copies it, `o` opens GitHub's page, `c` forgets it.
 * - **Suggestions**: the setting `enabled` at its three scopes, each with
 *   its value and where it comes from: everywhere, for the language of
 *   the file beside the dashboard, and for its buffer. `<CR>` or
 *   `<Space>` on a row turns it over; `x` drops a language's or a
 *   buffer's value, so the one under it shows through. For this run, as
 *   `:setglobal`, `:setlanguage` and `:setbuffer` do; `--persist` on
 *   those writes the file.
 * - **Usage**: the plan, a bar per limited kind with its share used, the
 *   reset date (`u` asks again; asked when the dashboard opens and when
 *   the server says it changed).
 * - **Trouble**: the last failure or warning, and where the server's own
 *   messages are (`:lsp trace copilot`).
 */
import type {
  Disposable,
  ListRow,
  Page,
  PageNode,
  Role,
} from "@devhub/api";
import type { Copilot, CopilotState } from "./copilot.js";
import { KINDS, planName, usageText, usedShare, type Usage } from "./quota.js";
import { quotaReached, said, type Scopes } from "./status.js";

export const ACTION = {
  signIn: "signIn",
  signOut: "signOut",
  copyCode: "copyCode",
  continueSignIn: "continueSignIn",
  cancelSignIn: "cancelSignIn",
  statusCommand: "statusCommand",
  /** A row of the switches: turned over (`<Space>`, and `<CR>`'s `activate`). */
  toggle: "toggle",
  activate: "activate",
  /** A row of the switches: its value dropped. */
  drop: "drop",
  refreshUsage: "refreshUsage",
} as const;

/** The switches' rows, by scope. */
export const ROW = {
  everywhere: "everywhere",
  language: "language",
  buffer: "buffer",
} as const;

const onOff = (on: boolean): string => (on ? "on" : "off");

/** The server's state in a few words, and its tone. */
export function stateLine(state: CopilotState): {
  readonly text: string;
  readonly tone?: Role;
} {
  if (!state.running)
    return {
      text: "Not running: Copilot's language server starts with the first file an Editor opens",
    };
  const status = state.status;
  if (status === undefined) return { text: "Running, no status yet" };
  switch (status.kind) {
    case "Error":
      return { text: `Signed out: ${said(status)}`, tone: "error" };
    case "Warning":
      return { text: `Warning: ${said(status)}`, tone: "warning" };
    case "Inactive":
    case "Normal":
      if (quotaReached(state.usage))
        return {
          text: "Quota reached: the code completions quota is used up",
          tone: "warning",
        };
      if (status.busy) return { text: "Working: making a suggestion", tone: "info" };
      if (status.kind === "Inactive")
        return { text: `Inactive: ${said(status)}`, tone: "info" };
      return { text: "Ready", tone: "added" };
  }
}

/** The server's state, the account, and signing in or out. */
function stateRegions(state: CopilotState): PageNode[] {
  const line = stateLine(state);
  const out: PageNode[] = [
    {
      type: "text",
      id: "state",
      text: line.text,
      ...(line.tone === undefined ? {} : { tone: line.tone }),
    },
  ];
  const flow = state.signIn;
  if (flow !== undefined) {
    out.push(
      {
        type: "text",
        id: "how",
        text: flow.waiting
          ? "GitHub's sign-in page is open in DevHub's browser. Enter this code there; Copilot's state changes here once you are done."
          : "Enter this code on GitHub's sign-in page. It is on the clipboard.",
      },
      { type: "badge", id: "code", text: flow.userCode, tone: "accent" },
      {
        type: "toolbar",
        id: "signing-in",
        items: [
          {
            kind: "button",
            action: ACTION.copyCode,
            label: "Copy the code",
            key: "y",
          },
          {
            kind: "button",
            action: ACTION.continueSignIn,
            label: "Open GitHub's sign-in page",
            key: "o",
            ...(flow.waiting ? { disabled: "It is open" } : {}),
          },
          {
            kind: "button",
            action: ACTION.cancelSignIn,
            label: "Cancel",
            key: "c",
          },
        ],
      },
    );
    return out;
  }
  const signedIn = state.status?.kind === "Normal" || state.status?.kind === "Inactive";
  const plan =
    state.usage.kind === "known" ? planName(state.usage.quota.plan) : undefined;
  const account = signedIn
    ? [
        state.account === undefined
          ? "Signed in"
          : `Signed in as ${state.account}`,
        plan,
      ]
        .filter((one) => one !== undefined)
        .join(" · ")
    : "Not signed in";
  const command = state.status?.command;
  out.push({
    type: "toolbar",
    id: "account",
    items: [
      { kind: "text", text: account },
      signedIn
        ? { kind: "button", action: ACTION.signOut, label: "Sign out", key: "S" }
        : {
            kind: "button",
            action: ACTION.signIn,
            label: "Sign in to GitHub",
            key: "s",
            ...(state.running
              ? {}
              : { disabled: "Its server starts with the first file an Editor opens" }),
          },
      ...(command === undefined
        ? []
        : [
            {
              kind: "button" as const,
              action: ACTION.statusCommand,
              label: command.title,
              key: "r",
            },
          ]),
    ],
  });
  return out;
}

/** The switches: the setting `enabled` at each scope, a row each. */
export function switchRows(scopes: Scopes): ListRow[] {
  const row = (
    id: string,
    label: string,
    on: boolean,
    description: string | undefined,
  ): ListRow => ({
    id,
    label,
    icon: on ? "pass" : "circle-slash",
    badge: onOff(on),
    ...(on ? {} : { tone: "warning" as const }),
    ...(description === undefined ? {} : { description }),
  });
  const rows = [row(ROW.everywhere, "Everywhere", scopes.everywhere, "every file with no value of its own")];
  const { language, buffer } = scopes;
  if (language === undefined || buffer === undefined) return rows;
  rows.push(
    row(
      ROW.language,
      `For ${language.id}`,
      language.on,
      language.own === undefined
        ? undefined
        : language.own
          ? "its own value: goes before everywhere's"
          : "as everywhere",
    ),
    row(
      ROW.buffer,
      `For this buffer (${basename(buffer.file)})`,
      buffer.on,
      buffer.own
        ? "its own value: goes before its language's"
        : `as ${language.id}${buffer.from === undefined ? "" : ` (${buffer.from})`}`,
    ),
  );
  return rows;
}

function switchRegions(scopes: Scopes): PageNode[] {
  const out: PageNode[] = [
    {
      type: "list",
      id: "switches",
      sections: [
        { id: "suggestions", title: "Suggestions", rows: switchRows(scopes) },
      ],
      actions: [
        { name: ACTION.toggle, label: "Turn on or off", key: "<Space>" },
        {
          name: ACTION.drop,
          label: "Drop its own value (the one under it shows through)",
          key: "x",
        },
      ],
    },
  ];
  out.push({
    type: "text",
    id: "switches-note",
    text:
      scopes.buffer === undefined
        ? "Open a file in an Editor to switch Copilot for its language and its buffer. These are for this run; :setglobal or :setlanguage copilot.enabled … --persist writes editor-settings.toml."
        : "These are for this run; :setglobal or :setlanguage copilot.enabled … --persist writes editor-settings.toml.",
  });
  return out;
}

/** The usage, once the server runs: the plan, a bar per limited kind, the reset date. */
function usageRegions(usage: Usage): PageNode[] {
  const refresh: PageNode = {
    type: "toolbar",
    id: "usage-actions",
    items: [
      {
        kind: "button",
        action: ACTION.refreshUsage,
        label: "Ask again",
        key: "u",
      },
    ],
  };
  switch (usage.kind) {
    case "none":
      return [];
    case "signedOut":
      return [{ type: "text", id: "usage", text: "Usage: sign in to see it." }];
    case "asking":
      return [
        { type: "progress", id: "usage", label: "Asking Copilot for the usage" },
      ];
    case "failed":
      return [
        {
          type: "text",
          id: "usage",
          text: `Usage not known: ${usage.message}`,
          tone: "error",
        },
        refresh,
      ];
    case "known": {
      const { quota } = usage;
      const out: PageNode[] = [
        {
          type: "text",
          id: "usage",
          text: `Usage: ${planName(quota.plan) ?? "plan not given by the server"} · resets ${quota.resetDate ?? "(not given by the server)"}`,
        },
      ];
      for (const [key, name] of KINDS) {
        const one = quota[key];
        const used = usedShare(one);
        out.push(
          used === undefined
            ? { type: "text", id: `usage-${key}`, text: `${name}: unlimited` }
            : {
                type: "progress",
                id: `usage-${key}`,
                value: used,
                label: `${name}: ${usageText(one)}`,
              },
        );
      }
      out.push(refresh);
      return out;
    }
  }
}

/** The last failure or warning, and where the server's messages are. */
function troubleRegions(state: CopilotState): PageNode[] {
  const last = state.lastError;
  return [
    last === undefined
      ? { type: "text", id: "last-error", text: "No error since DevHub started." }
      : {
          type: "text",
          id: "last-error",
          text: `Last error (${last.at.toLocaleTimeString()}): ${last.text}`,
          tone: "error",
        },
    { type: "text", id: "trace", text: "Copilot's server's messages, as they pass:" },
    { type: "kbd", id: "trace-keys", keys: ":lsp trace copilot<CR>" },
  ];
}

/** The dashboard's regions for a state. */
export function regions(state: CopilotState): PageNode[] {
  return [
    ...stateRegions(state),
    ...switchRegions(state.scopes),
    ...usageRegions(state.usage),
    ...troubleRegions(state),
  ];
}

/** A path's last name. */
function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** One opened dashboard over the one `Copilot`; a failed action is said and kept. */
export class CopilotPage {
  readonly #page: Page;
  readonly #copilot: Copilot;
  readonly #say: (text: string) => void;
  readonly #subscriptions: Disposable[] = [];

  constructor(page: Page, copilot: Copilot, say: (text: string) => void) {
    this.#page = page;
    this.#copilot = copilot;
    this.#say = say;
    this.#subscriptions.push(
      copilot.onDidChange(() => {
        this.draw();
      }),
      page.onAction((name, item) => {
        this.#act(name, item.row).catch((failure: unknown) => {
          const text = failure instanceof Error ? failure.message : String(failure);
          this.#copilot.noteError(text);
          this.#say(`Copilot: ${text}`);
        });
      }),
      // Shown again: the usage may have moved meanwhile.
      page.onDidShow(() => {
        void copilot.refreshUsage();
      }),
    );
    this.draw();
    // Opening the dashboard asks for the usage again.
    void copilot.refreshUsage();
  }

  draw(): void {
    this.#page.render(regions(this.#copilot.state));
  }

  dispose(): void {
    for (const one of this.#subscriptions.splice(0)) one.dispose();
  }

  async #act(name: string, row: string | undefined): Promise<void> {
    switch (name) {
      case ACTION.signIn:
        return this.#copilot.signIn();
      case ACTION.signOut:
        return this.#copilot.signOut();
      case ACTION.copyCode:
        return this.#copilot.copyCode();
      case ACTION.continueSignIn:
        return this.#copilot.continueSignIn();
      case ACTION.cancelSignIn:
        this.#copilot.cancelSignIn();
        return;
      case ACTION.statusCommand:
        return this.#copilot.runStatusCommand();
      case ACTION.toggle:
      case ACTION.activate:
        return this.#copilot.setEnabled("toggle", scopeOf(row));
      case ACTION.drop: {
        const scope = scopeOf(row);
        if (scope === "everywhere")
          throw new Error(
            "everywhere's value has none under it: turn it on or off",
          );
        return this.#copilot.dropEnabled(scope);
      }
      case ACTION.refreshUsage:
        await this.#copilot.refreshUsage();
        return;
      default:
        throw new Error(`the dashboard has no action ${name}`);
    }
  }
}

function scopeOf(row: string | undefined): "everywhere" | "language" | "buffer" {
  switch (row) {
    case ROW.everywhere:
    case ROW.language:
    case ROW.buffer:
      return row;
    default:
      throw new Error(`the switches have no row ${String(row)}`);
  }
}
