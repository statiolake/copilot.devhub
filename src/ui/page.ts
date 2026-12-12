/**
 * Copilot's page, a `page` buffer in the Editor that opens it (it is about
 * DevHub as a whole: the master's decision 4). It shows the state and the
 * sign-in, every action on a key:
 *
 * - **Not running**: the server starts with the first file an Editor opens.
 * - **A sign-in under way**: the code, `y` copies it, `o` opens GitHub's
 *   sign-in page (the server's command), `c` forgets it.
 * - **Otherwise**: the status in its tone; `s` signs in, `S` signs out,
 *   and the status's own command (the server's title) on `r`.
 *
 * And always: whether Copilot is on for the current file and everywhere,
 * and where the file's value comes from (`e` turns it on or off
 * everywhere, `l` for the current file's language, for this run), and,
 * once the server runs, its usage: the
 * plan, each kind's share used as a bar, the reset date (`u` asks again).
 */
import type { Disposable, Page, PageNode, Role } from "@devhub/api";
import type { Copilot, CopilotState } from "./copilot.js";
import { KINDS, usageText, usedShare, type Usage } from "./quota.js";
import { switchText } from "./status.js";

export const ACTION = {
  signIn: "signIn",
  signOut: "signOut",
  copyCode: "copyCode",
  continueSignIn: "continueSignIn",
  cancelSignIn: "cancelSignIn",
  statusCommand: "statusCommand",
  toggle: "toggle",
  toggleLanguage: "toggleLanguage",
  refreshUsage: "refreshUsage",
} as const;

const TONE: Readonly<Record<string, Role | undefined>> = {
  Normal: undefined,
  Error: "error",
  Warning: "warning",
  Inactive: "info",
};

/** Whether Copilot is on, with its key. */
function switchRegions(state: CopilotState): PageNode[] {
  return [
    {
      type: "toolbar",
      id: "switch",
      items: [
        { kind: "text", text: switchText(state.on) },
        {
          kind: "button",
          action: ACTION.toggle,
          label: state.on.everywhere ? "Turn off everywhere" : "Turn on everywhere",
          key: "e",
        },
        ...(state.on.language === undefined
          ? []
          : [
              {
                kind: "button" as const,
                action: ACTION.toggleLanguage,
                label: `Turn ${state.on.on ? "off" : "on"} for ${state.on.language}`,
                key: "l",
              },
            ]),
      ],
    },
  ];
}

/** The usage, once the server runs: a bar per limited kind. */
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
          text: `Usage: plan ${quota.plan ?? "not given by the server"}; resets ${quota.resetDate ?? "(not given by the server)"}`,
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

/** The page's regions for a state. */
export function regions(state: CopilotState): PageNode[] {
  return [...stateRegions(state), ...switchRegions(state), ...usageRegions(state.usage)];
}

/** The server's state and the sign-in. */
function stateRegions(state: CopilotState): PageNode[] {
  const flow = state.signIn;
  if (flow !== undefined) {
    return [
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
    ];
  }
  if (!state.running) {
    return [
      {
        type: "empty",
        id: "not-running",
        message:
          "Copilot's language server starts with the first file an Editor opens. Open one, then sign in here.",
        buttons: [{ action: ACTION.signIn, label: "Sign in", key: "s" }],
      },
    ];
  }
  const status = state.status;
  const out: PageNode[] = [];
  if (status === undefined) {
    out.push({ type: "text", id: "status", text: "Running, no status yet." });
  } else {
    const tone = TONE[status.kind];
    out.push({
      type: "text",
      id: "status",
      text: `${status.kind}${status.message === "" ? "" : `: ${status.message}`}${status.busy ? " (working)" : ""}`,
      ...(tone === undefined ? {} : { tone }),
    });
  }
  out.push({
    type: "toolbar",
    id: "account",
    items: [
      { kind: "button", action: ACTION.signIn, label: "Sign in", key: "s" },
      { kind: "button", action: ACTION.signOut, label: "Sign out", key: "S" },
      ...(status?.command === undefined
        ? []
        : [
            {
              kind: "button" as const,
              action: ACTION.statusCommand,
              label: status.command.title,
              key: "r",
            },
          ]),
    ],
  });
  return out;
}

/** One opened page over the one `Copilot`; a failed action is said. */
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
      page.onAction((name) => {
        this.#act(name).catch((failure: unknown) => {
          this.#say(
            `Copilot: ${failure instanceof Error ? failure.message : String(failure)}`,
          );
        });
      }),
    );
    this.draw();
    // Opening the page asks for the usage again.
    void copilot.refreshUsage();
  }

  draw(): void {
    this.#page.render(regions(this.#copilot.state));
  }

  dispose(): void {
    for (const one of this.#subscriptions.splice(0)) one.dispose();
  }

  async #act(name: string): Promise<void> {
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
        return this.#copilot.setEnabled("toggle", "everywhere");
      case ACTION.toggleLanguage:
        return this.#copilot.setEnabled("toggle", "language");
      case ACTION.refreshUsage:
        await this.#copilot.refreshUsage();
        return;
      default:
        throw new Error(`the page has no action ${name}`);
    }
  }
}
