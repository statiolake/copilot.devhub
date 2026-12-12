# Copilot in DevHub: the design

GitHub Copilot's inline suggestions (ghost text) in DevHub's Editor,
turning it on and off, its usage, and its sign-in, from GitHub's own
language server,
[`@github/copilot-language-server`](https://www.npmjs.com/package/@github/copilot-language-server)
(MIT). This extension uses what that package's README documents (checked
at 1.576.0), and two requests its server serves to any client beside
those, which the README does not list: `checkStatus` (how it stands, for
a part that starts after it spoke) and `checkQuota` (the usage). Both are
registered in 1.576.0's `main.js` with the documented ones; neither names
another client. It does not present itself as any other editor: the
server is told `editorInfo` `DevHub` with DevHub's version and
`editorPluginInfo` `copilot.devhub` with this extension's version.

DevHub's design of it is the "Copilot" section of DevHub's
`docs/editor-extensions.md`. This page says what lives here and why.

## One fact in one place

| Concern | Lives in | Why |
| --- | --- | --- |
| Ghost text: asking for it while typing (75 ms after the last key, one cursor), drawing it, `<Tab>` accept, `<D-Right>` accept a word, `<M-]>`/`<M-[>` (and `<D-]>`/`<D-[>`) cycle, `<C-]>` dismiss, cancel on a move or leaving insert mode, `.` repeating accepted text, running the accepted item's `command` | DevHub (CP1) | It is the Editor's surface: any server with `textDocument/inlineCompletion` gets it |
| Running the server, syncing every Editor's documents to it, `initialize` with the manifest's options, `window/showDocument`, `window/showMessageRequest` | DevHub (LS14, and the host API below) | DevHub's LSP client does this for every server |
| `didChangeStatus` read and said; on and off; the usage (`checkQuota`); sign-in and sign-out; `didShowCompletion`/`didPartiallyAcceptCompletion`; `didFocus`; the proxy and GitHub Enterprise settings | here (`src/ui/`) | They are Copilot's own messages and choices |
| Withholding a server: asking it for nothing while its part says so (`setStatus` `serving: false`, signed out), and per document while the setting its manifest names (`enabledBy`) is false for it | DevHub | Any part's server may need it (a sign-in it lacks, a person's off for a file) |

## Where it runs

One part, `ui`, a sandboxed Worker in DevHub. Its server runs on this Mac
(the manifest's `copilot` server, `languages: ["*"]`), on DevHub's own
Electron as Node (`${node}`; the 1.576.0 entry point needs Node 22.13 or
later, Electron 43 has 24.21). Every Workspace's Editor feeds it, an SSH or
container Workspace's too, so the sign-in exists once, on the Mac, and no
token is copied to a remote machine. A Workspace folder that does not exist
on the Mac (an SSH Workspace's) is sent as a workspace folder: checked
against the real server, it raises no error.

The release vendors the pinned npm package's whole `dist/` under `server/`
(`scripts/fetch-server.sh`: the tarball checked against the pinned sha512
before anything is unpacked). Nothing is downloaded while DevHub runs.
`server/package.json` says `"type": "commonjs"`, since Node would otherwise
take `dist/`'s module type from whatever `package.json` lies above the
extension's directory.

## The token

The server keeps its own sign-in (DevHub's "third-party credentials", the
one stated exception to keys in DevHub's secret store). This extension never
reads, holds, logs or sends a token. The device code it shows is the one
the person types on GitHub's page (short-lived, and nothing without their
approval there): it is put on the clipboard and drawn, and, being in the
quick pick's question, it is in DevHub's in-memory call log as shown text,
as any question is. The extension's own log lines never carry it.

## On and off

Copilot is on or off **per file**, and it is not this extension's fact:
it is DevHub's setting `copilot.enabled`, declared in the manifest with
the scopes `global`, `language` and `buffer`, and named by the server as
its gate (`"enabledBy": "enabled"`). So:

- **Its value for a file** is DevHub's one resolver's: the buffer's own
  (`:setbuffer copilot.enabled false`), else the file's language's (this
  run's, `:setlanguage`, over `[language.<id>.copilot] enabled` in
  `editor-settings.toml`), else the global one (this run's, `:setglobal`,
  over `[copilot] enabled`), else the default, on. A language's value goes
  before the global one, as VS Code's `"[markdown]"` overrides did.
- **DevHub serves by it, level-triggered**: its LSP client gives the
  server a document only while the value is true for it (`didOpen` when
  it turns true, `didClose` when it turns false), so nothing is asked of
  the server for a file it is off for, ghost text included. The language
  item says `copilot: オフ` for such a file, with where it is set off.
- **`:Copilot enable|disable|toggle`** (palette entries too, so a key can
  be bound to `ext:statiolake/copilot.devhub:<id>`) are thin wrappers over
  DevHub's settings (`ctx.settings.set`): everywhere, `:setglobal
  copilot.enabled`; with `--language`, the current file's language,
  `:setlanguage copilot.enabled`; `toggle` turns over the value in effect
  there. These are the VS Code-era DevHub dashboard's two switches,
  everywhere and for the active language. They are for this run, as
  `:setglobal`'s are; `--persist` on DevHub's own commands writes the
  file. `:Copilot disable` says when the current file's language keeps a
  value of its own.
- **The part holds no switch**: no run-time store of its own, no
  `serving: false` for off. It reads the value for the current file from
  `ui.active()`'s settings (with its source) to show it on its page and in
  `:Copilot status`, and the global and language values from
  `ctx.settings.get`. `serving: false` stays for what is server-wide:
  signed out.

Snooze (the VS Code dashboard's "Snooze 5 min") is not built: it is a
timed run-time value that undoes itself, which DevHub's settings layers do
not hold (a run value stays until changed), and a part's timer setting
and unsetting `copilot.enabled` would lose a value the person set
meanwhile. It would want a layer of its own; nothing here needs it yet.

## Status

One rule turns the server's `didChangeStatus` (its last) and the usage
into the Editor's language item (`languages.setStatus`,
`itemStatus` in `src/ui/status.ts`), set again whenever any of them
changes (a word that did not change is not sent again). Exactly one of,
in this order:

| When | The item | The server |
| --- | --- | --- |
| `Error` ("not authorized and authenticated") | `copilot: You are not signed into GitHub.`, error colour | withheld: DevHub asks nothing, rather than fail at each key |
| `Warning` | the message, warning colour | asked |
| `busy` (`Normal` or `Inactive`) | `copilot: working` | asked |
| `Inactive` | the message | asked |
| `Normal` | `copilot: ready` | asked |

The server says `busy` while a completion is in flight (its
`trackCompletionJob`: true when the first starts, false when the last
ends), so `working` is the ghost text being made. The tooltip (`detail`)
says what the text does not: how to sign in, and the usage. Off for a
file is DevHub's word, not this rule's (above). The status's
own `command` (a sign in, a quota page), when it has one, is a button on
the page.

## Usage

`checkQuota` (no params) answers, for the signed-in account, `chat`,
`completions` and `premiumInteractions`, each `{ percentRemaining,
unlimited, overagePermitted }` (and, billed by tokens, `entitlement` and
`quotaRemaining`), `resetDate` and `copilotPlan`; signed out it fails
("Not signed in"). It is asked when the server's word changes while signed
in (its `kind` or `message`, not each `busy`), when the page opens, and
on `:Copilot usage` or the page's `u`; an older answer than the last asked
is not taken. Read strictly (`src/ui/quota.ts`): a snapshot without its
three fields is refused, logged and shown as why the usage is not known;
a plan or reset date the server leaves out is said as not given. Shown in
the language item's tooltip, on the page (a bar per limited kind) and in
one line by `:Copilot usage`.

## Sign-in

`:Copilot signin`, the palette's "Copilot: Sign In", or `s` on the page:

1. `signIn` answers `{ userCode, command }`. When there is nothing to sign
   in to, it answers a `status` instead (the real server says
   `AlreadySignedIn` and the user), which is said as it is.
2. The code goes on the clipboard and is shown: in a quick pick ("enter
   ABCD-EFGH on GitHub's sign-in page") and on the page while the sign-in
   lasts (`y` copies it again).
3. "Open GitHub's sign-in page" runs the command
   (`workspace/executeCommand`). The server asks `window/showDocument` for
   GitHub's device page, which DevHub opens in the Workspace's own browser.
   The command answers once the person is done there; the command that
   asked does not wait for it (`:Copilot signin` would hold the Editor's
   keys meanwhile). A failure is said.
4. The new state comes as a status.

`:Copilot signout` is `signOut`. `:Copilot status` says the status and
the switch in one line. `:Copilot` alone opens the page (a `page` buffer in the Editor: it is
about DevHub as a whole).

The server starts with the first document an Editor opens. Before that,
a sign-in is refused by DevHub, in its words ("copilot is not running: it
starts with a document of its languages"), and the page says to open a file.

## Configuration

`proxy`, `proxy_strict_ssl` and `enterprise_uri` (the extension's settings)
become the README's `http` and `github-enterprise` sections of
`workspace/didChangeConfiguration`: in the one DevHub sends after
`initialized` (a `send` hook on it, over the manifest's base settings), and
again on each change.

## Not here (yet)

- **Next Edit Suggestions** (`textDocument/copilotInlineEdit`) and the
  unified `textDocument/copilotSuggest`: they need a surface DevHub's
  Editor does not have (edits away from the cursor, a diff presentation).
- **Panel completions** (`textDocument/copilotPanelCompletion`).
- **Chat** and the ACP mode.
- **`debounce_ms`**: the 75 ms debounce is fixed in DevHub's Editor.
- **Snooze** ([On and off](#on-and-off)).

## Tests

- `test/copilot.test.ts`: the part against `test/fakeServer.mjs`, a fake
  server speaking the README's messages as the real one does (probed at
  1.576.0: the unprompted `Error` status, error 1000 for ghost text while
  signed out, `signIn`, `finishDeviceFlow` through `window/showDocument`,
  `signOut`, `busy` around a completion, `checkQuota`'s answer and its
  failure signed out), driven by `test/devhub.ts` as DevHub drives the
  manifest's server (its `typed` asks for ghost text only while the part
  has not withheld the server, as DevHub's page does). Off from the start
  and by each command asks nothing; the item's one rule; the usage, said
  and its failures shown; the commands through `activate`.
- `test/real.test.ts`: the same against GitHub's server, when it is here
  and `COPILOT_REAL_SERVER=1`; signed out, in a scratch home: no usage is
  asked, and `checkQuota` asked fails "Not signed in". It never signs in.
