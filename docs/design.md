# Copilot in DevHub: the design

GitHub Copilot's inline suggestions (ghost text) in DevHub's Editor, and
its sign-in, from GitHub's own language server,
[`@github/copilot-language-server`](https://www.npmjs.com/package/@github/copilot-language-server)
(MIT). This extension uses only what that package's README documents
(checked at 1.576.0). It does not present itself as any other editor: the
server is told `editorInfo` `DevHub` with DevHub's version and
`editorPluginInfo` `copilot.devhub` with this extension's version.

DevHub's design of it is the "Copilot" section of DevHub's
`docs/editor-extensions.md`. This page says what lives here and why.

## One fact in one place

| Concern | Lives in | Why |
| --- | --- | --- |
| Ghost text: asking for it while typing (75 ms after the last key, one cursor), drawing it, `<Tab>` accept, `<D-Right>` accept a word, `<M-]>`/`<M-[>` (and `<D-]>`/`<D-[>`) cycle, `<C-]>` dismiss, cancel on a move or leaving insert mode, `.` repeating accepted text, running the accepted item's `command` | DevHub (CP1) | It is the Editor's surface: any server with `textDocument/inlineCompletion` gets it |
| Running the server, syncing every Editor's documents to it, `initialize` with the manifest's options, `window/showDocument`, `window/showMessageRequest` | DevHub (LS14, and the host API below) | DevHub's LSP client does this for every server |
| `didChangeStatus` read and said; sign-in and sign-out; `didShowCompletion`/`didPartiallyAcceptCompletion`; `didFocus`; the proxy and GitHub Enterprise settings | here (`src/ui/`) | They are Copilot's own messages |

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

## Status

The server's `didChangeStatus` becomes the server's word in the Editor's
language item (`languages.setStatus`, DevHub's host API):

| `kind` | The item | Ghost text |
| --- | --- | --- |
| `Normal` | `copilot` | asked |
| `Error` ("not authorized and authenticated") | `copilot: You are not signed into GitHub.`, error colour | **withheld** (`serving: false`): DevHub asks nothing, rather than fail at each key |
| `Warning` | the message, warning colour | asked |
| `Inactive` | the message | asked |

The detail goes to the item's tooltip. The status's own `command` (a sign
in, a quota page), when it has one, is a button on the page.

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

`:Copilot signout` is `signOut`. `:Copilot status` says the status in one
line. `:Copilot` alone opens the page (a `page` buffer in the Editor: it is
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
- **Per-buffer `:Copilot` toggle, `enabled_languages`, `debounce_ms`**:
  each needs DevHub's Editor to ask, or not, per buffer or language; today
  the 75 ms debounce is fixed in DevHub and a part can only withhold its
  server as a whole.

## Tests

- `test/copilot.test.ts`: the part against `test/fakeServer.mjs`, a fake
  server speaking the README's messages as the real one does (probed at
  1.576.0: the unprompted `Error` status, error 1000 for ghost text while
  signed out, `signIn`, `finishDeviceFlow` through `window/showDocument`,
  `signOut`), driven by `test/devhub.ts` as DevHub drives the manifest's
  server.
- `test/real.test.ts`: the same against GitHub's server, when it is here
  and `COPILOT_REAL_SERVER=1`; signed out, in a scratch home. It never signs
  in.
