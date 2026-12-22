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
 *   reset date (`R` reads it again; what was known stands meanwhile; asked when the dashboard opens and when
 *   the server says it changed).
 * - **Trouble**, once there was one: the last failure or warning, and where
 *   the server's own messages are (`:lsp trace copilot`).
 *
 * A press is answered at once: its button has a spinner until the server
 * answers (`CopilotState.doing`, the usage's `asking`).
 */
import type {
  Disposable,
  ListRow,
  Page,
  PageNode,
  Role,
} from "@devhub/api";
import type { Copilot, CopilotState, Doing } from "./copilot.js";
import {
  KINDS,
  knownQuota,
  planName,
  usageText,
  usedShare,
  type Usage,
} from "./quota.js";
import {
  errorTone,
  fromText,
  onOff,
  QUOTA_REACHED,
  quotaReached,
  said,
  type Scopes,
} from "./status.js";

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

/** The server's state in a few words, and its tone. */
export function stateLine(state: CopilotState): {
  readonly text: string;
  readonly tone?: Role;
} {
  if (!state.running)
    return {
      text: "Copilot はまだ動いていません。エディタでファイルを開くと始まります。",
    };
  const status = state.status;
  if (status === undefined) return { text: "Copilot の状態を確認しています…" };
  switch (status.kind) {
    case "Error":
      return { text: said(status), tone: errorTone(status) };
    case "Warning":
      return { text: `警告: ${said(status)}`, tone: "warning" };
    case "Inactive":
    case "Normal":
      if (quotaReached(state.usage))
        return {
          text: QUOTA_REACHED,
          tone: "warning",
        };
      if (status.busy) return { text: "提案を作っています", tone: "info" };
      if (status.kind === "Inactive")
        return { text: `対象外: ${said(status)}`, tone: "info" };
      return { text: "準備完了", tone: "added" };
  }
}

/** The buttons the server names in a status, in Japanese; one not known here keeps its name. */
const COMMANDS: Readonly<Record<string, string>> = {
  "Sign in": "サインイン",
  "Sign In": "サインイン",
};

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
          ? "内蔵ブラウザで開いた GitHub のサインインページに、このコードを入力してください。終わると、ここの表示が変わります。"
          : "GitHub のサインインページで、このコードを入力してください。クリップボードにコピーしてあります。",
      },
      { type: "badge", id: "code", text: flow.userCode, tone: "accent" },
      {
        type: "toolbar",
        id: "signing-in",
        items: [
          {
            kind: "button",
            action: ACTION.copyCode,
            label: "コードをコピー",
            icon: "copy",
            key: "y",
          },
          {
            kind: "button",
            action: ACTION.continueSignIn,
            label: "サインインページを開く",
            icon: "link-external",
            key: "o",
            ...(flow.waiting ? { disabled: "もう開いています" } : {}),
          },
          {
            kind: "button",
            action: ACTION.cancelSignIn,
            label: "キャンセル",
            icon: "close",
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
          ? "サインイン済み"
          : `${state.account} でサインイン中`,
        plan,
      ]
        .filter((one) => one !== undefined)
        .join(" · ")
    : undefined;
  const command = state.status?.command;
  /** A button's icon, or that its press is under way. */
  const pressed = (what: Doing, icon: string, sentence: string) =>
    state.doing.has(what)
      ? { icon: "loading~spin", disabled: sentence }
      : { icon };
  out.push({
    type: "toolbar",
    id: "account",
    items: [
      ...(account === undefined ? [] : [{ kind: "text" as const, text: account }]),
      signedIn
        ? {
            kind: "button",
            action: ACTION.signOut,
            label: "サインアウト",
            key: "S",
            ...pressed("signOut", "sign-out", "サインアウトしています"),
          }
        : {
            kind: "button",
            action: ACTION.signIn,
            label: "サインイン",
            key: "s",
            ...pressed("signIn", "sign-in", "サインインを始めています"),
            ...(state.running
              ? {}
              : { disabled: "エディタでファイルを開くとサインインできます" }),
          },
      ...(command === undefined
        ? []
        : [
            {
              kind: "button" as const,
              action: ACTION.statusCommand,
              label: COMMANDS[command.title] ?? command.title,
              key: "r",
              ...pressed("command", "github", "実行しています"),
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
  const rows = [row(ROW.everywhere, "すべてのファイル", scopes.everywhere, "独自の設定がないファイル")];
  const { language, buffer } = scopes;
  if (language === undefined || buffer === undefined) return rows;
  rows.push(
    row(
      ROW.language,
      `${language.id} のファイル`,
      language.on,
      language.own === undefined
        ? undefined
        : language.own
          ? "独自の設定（すべてのファイルの設定より優先）"
          : "すべてのファイルの設定に従う",
    ),
    row(
      ROW.buffer,
      `このバッファ（${basename(buffer.file)}）`,
      buffer.on,
      buffer.own
        ? "独自の設定（言語の設定より優先）"
        : `${language.id} の設定に従う${buffer.from === undefined ? "" : `（${fromText(buffer.from)}）`}`,
    ),
  );
  return rows;
}

/** How long a switch turned here lasts, and how to keep it. */
const KEPT =
  "ここでの切り替えは DevHub を終了するまで有効です。ずっと使う設定は editor-settings.toml の copilot.enabled に書きます。";

function switchRegions(scopes: Scopes): PageNode[] {
  const out: PageNode[] = [
    {
      type: "list",
      id: "switches",
      sections: [
        { id: "suggestions", title: "提案", rows: switchRows(scopes) },
      ],
      actions: [
        { name: ACTION.toggle, label: "オンとオフを切り替え", key: "<Space>" },
        {
          name: ACTION.drop,
          label: "独自の設定を外す",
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
        ? `エディタでファイルを開くと、その言語とバッファだけの切り替えもここに並びます。${KEPT}`
        : KEPT,
  });
  return out;
}

/** The usage, once the server runs: the plan, a bar per limited kind, the reset date. */
function usageRegions(usage: Usage): PageNode[] {
  if (usage.kind === "none") return [];
  if (usage.kind === "signedOut")
    return [
      { type: "text", id: "usage", text: "使用量はサインインすると表示します。" },
    ];
  if (usage.kind === "failed")
    return [
      {
        type: "empty",
        id: "usage",
        state: "failure",
        title: "使用量を読み込めませんでした",
        message: `ネットワークとプロキシの設定を確かめて、もう一度試してください。${usage.said === undefined ? "" : `（Copilot の応答: ${usage.said}）`}`,
        buttons: [
          { action: ACTION.refreshUsage, label: "再試行", key: "R" },
        ],
      },
    ];
  const quota = knownQuota(usage);
  if (quota === undefined)
    return [
      {
        type: "empty",
        id: "usage",
        state: "waiting",
        message: "使用量を読み込み中…",
      },
    ];
  const out: PageNode[] = [
    {
      type: "text",
      id: "usage",
      text: `使用量: ${planName(quota.plan) ?? "プラン不明"} · リセット: ${quota.resetDate ?? "不明"}`,
    },
  ];
  for (const [key, name] of KINDS) {
    const one = quota[key];
    const used = usedShare(one);
    out.push(
      used === undefined
        ? { type: "text", id: `usage-${key}`, text: `${name}: 無制限` }
        : {
            type: "progress",
            id: `usage-${key}`,
            value: used,
            label: `${name}: ${usageText(one)}`,
          },
    );
  }
  out.push({
    type: "toolbar",
    id: "usage-actions",
    items: [
      {
        kind: "button",
        action: ACTION.refreshUsage,
        label: "再読み込み",
        key: "R",
        icon: usage.kind === "asking" ? "loading~spin" : "refresh",
      },
    ],
  });
  return out;
}

/** The last failure or warning, once there was one, and where the server's messages are. */
function troubleRegions(state: CopilotState): PageNode[] {
  const last = state.lastError;
  if (last === undefined) return [];
  return [
    {
      type: "text",
      id: "last-error",
      text: `最後のエラー（${last.at.toLocaleTimeString("ja-JP")}）: ${last.text}`,
      tone: "error",
    },
    {
      type: "text",
      id: "trace",
      text: "Copilot のサーバーとのやり取りは、次のコマンドで見られます。",
    },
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
            "すべてのファイルの設定は外せません。オンかオフに切り替えてください。",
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
