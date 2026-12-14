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
| `didChangeStatus` read and said; on and off; the usage (`checkQuota`, again on `copilot/quotaChange`; `copilot/quotaWarning` said); sign-in and sign-out; `didShowCompletion`/`didPartiallyAcceptCompletion`; `didFocus`; the proxy and GitHub Enterprise settings | here (`src/ui/`) | They are Copilot's own messages and choices |
| What becomes of each message the server sends: heard here, DevHub's, declared not heard (with why), or never sent to this client | here (`src/ui/serverMessages.ts`, the one table) | No message is left to chance, and a notification nothing hears stays a real finding in DevHub's LSP trace |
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
  be bound to `ext:statiolake/copilot.devhub:<id>`) and the dashboard's
  switches are one mechanism (`Copilot.setEnabled`, `dropEnabled`), thin
  over DevHub's settings (`ctx.settings.set`): everywhere, `:setglobal
  copilot.enabled`; with `--language`, the file's language,
  `:setlanguage copilot.enabled`; with `--buffer`, the file's buffer,
  `:setbuffer copilot.enabled` (`settings.set` at a file, DevHub
  `copilot-status-api`); `toggle` turns over the value in effect there.
  These are the VS Code-era DevHub dashboard's switches, everywhere and
  for the active language, and the buffer's DevHub adds. They are for
  this run, as `:setglobal`'s are; `--persist` on DevHub's own commands
  writes the file (the API offers a part no persisting, so the dashboard
  says so rather than offer it). `:Copilot disable` says when the file's
  language keeps a value of its own.
- **The file** is the last one an Editor showed (`onDidChangeActive`; a
  window with no file, such as the dashboard's own, leaves it be), so the
  dashboard beside a file is about that file.
- **The part holds no switch**: no run-time store of its own, no
  `serving: false` for off. It reads the buffer's own value and where the
  value in effect comes from from `ui.active()`'s settings, and the global
  and language values from `ctx.settings.get`. DevHub says a buffer's
  value again only while its window is current, so the part takes the one
  it set itself as set. `serving: false` stays for what is server-wide:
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
| `Error` ("not authorized and authenticated") | `copilot: signed out`, error colour | withheld: DevHub asks nothing, rather than fail at each key |
| `Warning` | `copilot: warning`, warning colour | asked |
| the completions quota used up, no overage | `copilot: quota reached`, warning colour | asked |
| `busy` (`Normal` or `Inactive`) | `copilot: working` | asked |
| `Inactive` | `copilot: inactive` | asked |
| `Normal` | `copilot: ready` | asked |

The server says `busy` while a completion is in flight (its
`trackCompletionJob`: true when the first starts, false when the last
ends), so `working` is the ghost text being made. The bar holds a word,
no sentence: the tooltip (`detail`) says the server's sentence, how to
sign in, the usage, and that a click opens the dashboard. Off for a file
is DevHub's word, not this rule's (above). The status's own `command` (a
sign in, a quota page), when it has one, is a button on the dashboard.

## The dashboard

The VS Code-era status bar dashboard, as DevHub draws pages
(`src/ui/page.ts`; DevHub's own page nodes, so it wears DevHub's theme and
keys, and nothing is drawn in a frame of its own). The manifest's server
declares `"statusCommand": "dashboard"`, so a click on Copilot's word in
the Editor's language item runs `:Copilot dashboard`, which shows the page
in the Workspace of the file an Editor last showed (`pages.show`, which a
`ui` part may do only with `workspaces`). `:Copilot` alone opens it too.
What it shows, top to bottom:

- the state in a few words in its tone (as the item's rule), the account
  (`checkStatus`'s `user`, asked once signed in) and plan; sign in or
  out; the status's own command; a sign-in under way with its code;
- **Suggestions**: a list of the three scopes of `enabled`, each with its
  value and where it comes from; `<CR>` or `<Space>` turns a row over,
  `x` drops a language's or a buffer's value;
- **Usage**: the plan and reset date, a bar per limited kind (`u` asks
  again; asked when the dashboard opens or is shown, and on
  `copilot/quotaChange`);
- the last failure or warning (a command's, the usage's, the server's
  warning) and `:lsp trace copilot`, where the server's messages are.

Snooze is not built (above).

## The server's messages

Every message the pinned server (1.576.0) sends a client is in one table,
`src/ui/serverMessages.ts`, enumerated from its bundle (`dist/main.js`:
its message types and where it sends them) and its README, each with its
fate and why:

- **Heard here**: `didChangeStatus` (the status), `copilot/quotaChange`
  (the usage changed: `checkQuota` is asked again; its own snapshot is
  not read, so the usage has one source), `copilot/quotaWarning` (a
  threshold crossed: a notice in the server's words, warning or info by
  its `severity`).
- **DevHub's**: `window/logMessage` (the LSP trace), `window/showMessage`,
  `$/progress`; the requests `window/showMessageRequest`,
  `window/showDocument`, `workspace/configuration`,
  `workspace/workspaceFolders`, `client/registerCapability` and
  `unregisterCapability`, `window/workDoneProgress/create`,
  `workspace/applyEdit`.
- **Declared not heard** (`languages.ignoreNotifications`, each with its
  reason, so DevHub's trace records no anomaly for them and `:lsp info`
  says why): `statusNotification` and `didChangeStatus/v2` (below);
  `featureFlagsNotification` and `conversation/preconditionsNotification`
  (sent with each Copilot token, for chat and agent mode);
  `copilot/customAgent|customSkill|customPrompt|customInstruction|hook/didChange`,
  `copilot/plugins/didChange` (the real server sends these at start,
  signed out too), `copilot/mcpTools`, `copilot/mcpRuntimeLogs`,
  `copilot/ide/sessionStateChanged`.
- **Never sent to this client**: what the server sends only to a client
  that gives a `copilotCapabilities` flag DevHub does not
  (`copilot/didChangeFeatureFlags`, `copilot/ipCodeCitation`,
  `copilot/didChangeManagedSettings`, the requests `copilot/related`,
  `copilot/watchedFiles`, `copilot/token`, `copilot/fetch*`,
  `copilot/mcpElicitation`, `copilot/readMcpSamplingConfig`), or during
  requests this part never makes (panel completions, `signInWithDeviceFlow`,
  chat turns and agents, the Copilot CLI's IDE bridge). Not declared: if
  one came, the trace's anomaly would be right.

**One status, read once.** The server says each change of its status
three times (its `NotificationStatusReporter`): `statusNotification`
(`{ busy, kind, status, message }`, `status` `InProgress` while busy: the
legacy form), `didChangeStatus` (`{ busy, kind, message, command }`, the
README's) and `didChangeStatus/v2` (`{ statuses: [...] }`, only the
category that changed: `auth` with `kind`, `message`, `askToReSignin` and
the sign-in `result` (`status`, `user`); `cls` with `kind`, `message`,
`inactive`; `completion` with `busy`). v2 is richer in the sign-in's
detail, but it drops the `command` (the session-expired "Sign In", the
quota's "Learn More") that the page offers as a button, and it is not
the README's. So `didChangeStatus` stays the one source of the language
item and the page; the other two are declared not heard.

**`[relatedFiles] unknown language go`** is the server's own warning, once
per language: its related-files providers cover C, C++, C# and
TypeScript/JavaScript, and for another language it logs this. A client
can add files through `copilot/related` only if it gives
`copilotCapabilities.related` and answers that request; the README does
not document it, it is optional, and DevHub has no provider to answer
with, so it is left as it is.

## Usage

`checkQuota` (no params) answers, for the signed-in account, `chat`,
`completions` and `premiumInteractions`, each `{ percentRemaining,
unlimited, overagePermitted }` (and, billed by tokens, `entitlement` and
`quotaRemaining`), `resetDate` and `copilotPlan`; signed out it fails
("Not signed in"). It is asked when the server's word changes while signed
in (its `kind` or `message`, not each `busy`), when the server says it
changed (`copilot/quotaChange`), when the dashboard opens or is shown, and
on its `u`; an older answer than the last asked
is not taken. Read strictly (`src/ui/quota.ts`): a snapshot without its
three fields is refused, logged and shown as why the usage is not known;
a plan or reset date the server leaves out is said as not given. Shown in
the language item's tooltip and on the dashboard (a bar per limited
kind).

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

`:Copilot signout` is `signOut`. `:Copilot dashboard` (or `:Copilot`
alone, or a click on the status bar's word) opens the dashboard (the
extension's page, a pane of its own in the Workspace: it is about DevHub
as a whole).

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
  1.576.0: each status change in its three forms, `featureFlagsNotification`
  and `conversation/preconditionsNotification` at start,
  `copilot/quotaChange` after a completion, `copilot/quotaWarning`; the
  stand-in says, as DevHub's trace does, each notification nothing hears
  and none declares: none is left; the unprompted `Error` status, error 1000 for ghost text while
  signed out, `signIn`, `finishDeviceFlow` through `window/showDocument`,
  `signOut`, `busy` around a completion, `checkQuota`'s answer and its
  failure signed out), driven by `test/devhub.ts` as DevHub drives the
  manifest's server (its `typed` asks for ghost text only while the part
  has not withheld the server, as DevHub's page does). Off from the start
  and by each command asks nothing; the item's one rule; the usage, said
  and its failures shown; the commands through `activate`.
- `test/real.test.ts`: the same against GitHub's server, when it is here
  and `COPILOT_REAL_SERVER=1`; signed out, in a scratch home: no usage is
  asked, `checkQuota` asked fails "Not signed in", and every notification
  it sends is heard or declared (no anomaly). It never signs in.
