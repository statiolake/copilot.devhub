# copilot.devhub

GitHub Copilot for DevHub's Editor: inline suggestions (ghost text) while
you type in insert mode, a dashboard from the status bar (turning it on
and off, its usage, the account), and the sign-in, from GitHub's own
[Copilot language server](https://www.npmjs.com/package/@github/copilot-language-server).
The design is [`docs/design.md`](docs/design.md).

## What it needs

- A DevHub with extension API 4 (`apiVersion: 4`), where a page is a pane
  of its own: DevHub `adef77ea` or later (what is on `main` since v0.6.0:
  `726ba606` or later, for the `state` and `title` of an `empty`). An older DevHub refuses this
  release's manifest at install, and a DevHub with API 4 refuses the
  releases before 0.5.0 (0.4.0 is the last for API 3).
- A GitHub account with Copilot (Copilot Free included).
- Since 0.4.0 it also asks for `workspaces`, which DevHub has you approve
  at the update: a `ui` part may show its page (the dashboard) in a
  Workspace only with it.

## When it runs

The manifest's `activation` is `["startup"]`: the extension is to start
with DevHub, so its `ui` part hears the server's first status and the
Editor's language item says it from the first file. Opening `:Copilot` and
running a command start it too, as for every extension. A part that starts
after the server has spoken (DevHub `7270b509` starts a `ui` part only when
it is first used) asks the server how it stands (`checkStatus`), so the
dashboard is right either way. Its page, the dashboard, is a pane of its
own (since 0.5.0; it was a split of the Editor): `:Copilot`, `:Copilot
dashboard` or `show_page:statiolake/copilot.devhub` opens it right of the
focused pane, or shows the pane it already has, and it is moved, resized,
zoomed and closed as any pane (the Editor's `:q` no longer closes it). A
click on the status bar's word (since 0.6.0) opens the same page in a card
over the word instead, drawn afresh each time and closed as the card is.
Closing it does not stop Copilot. `settings.toml` takes no `page` line for it.

## Using it

| Keys and commands | What |
| --- | --- |
| `<Tab>` | accept the suggestion |
| `<D-Right>` | accept its next word |
| `<M-]>` `<D-]>` / `<M-[>` `<D-[>` | the next / previous suggestion (asks for one when none is shown) |
| `<C-]>` | dismiss it (leaving insert mode or moving does too) |
| a click on `copilot` in the status bar | Copilot's dashboard (below), in a card over the word |
| `:Copilot dashboard`, `:Copilot` | Copilot's dashboard (below), as a pane |
| `:Copilot enable`, `:Copilot disable`, `:Copilot toggle` | turn Copilot on or off everywhere, for this run of DevHub (`:setglobal copilot.enabled …`) |
| `:Copilot enable --language`, `disable --language`, `toggle --language` | the same for the current file's language only (`:setlanguage copilot.enabled …`) |
| `:Copilot enable --buffer`, `disable --buffer`, `toggle --buffer` | the same for the current file's buffer only (`:setbuffer copilot.enabled …`) |
| `:Copilot signin` | sign in: the code is put on the clipboard; GitHub's page opens in DevHub's browser |
| `:Copilot signout` | sign out |

Each is also a palette entry, and a command a key can be bound to,
`ext:statiolake/copilot.devhub:<id>`:

```toml
# settings.toml
[[keybindings]]
keys = "<D-q>C"
in = ["global"]
command = "ext:statiolake/copilot.devhub:toggle"
```

**On and off, per file.** Whether Copilot serves a file is one DevHub
setting, `copilot.enabled`, resolved for that file as any of DevHub's
settings is: the buffer's own value (`:setbuffer copilot.enabled false`),
else its language's (`[language.markdown.copilot] enabled = false`, or
`:setlanguage` / `:Copilot disable --language` for this run; a buffer's,
`:Copilot disable --buffer`), else the
global one (`[copilot] enabled`, or `:setglobal` / `:Copilot disable`),
else on. A language's value goes before the global one, as VS Code's
`"[markdown]"` overrides did: `:Copilot disable` leaves a language you
turned on for itself on. DevHub gives Copilot's server a file only while
the value is true for it (the manifest's `enabledBy`), so nothing is asked
of the server for a file it is off for, and the language item says
`copilot: オフ` there, with where it is set off. `:set copilot.enabled`
says the value for the current file and its source. The commands' values
are for this run, gone when DevHub quits; `--persist` on `:setglobal` or
`:setlanguage` writes `editor-settings.toml`.

**The language item** in the Editor's status bar says `copilot:` and a
word: for a file Copilot is off for, `オフ` (DevHub's word, with where in
its tooltip); otherwise exactly one of, in this order: `未サインイン` (in
the warning colour, or the error's when the account cannot use Copilot: no
suggestion is asked for); `警告`; `上限に到達`
(the code completions quota is used up); `処理中` (a suggestion is being
made); `対象外` (the server ignores the file); `準備完了`. Its tooltip
says the server's sentence and the usage. A click on it opens the
dashboard in a card.

**The dashboard** is what the VS Code-era status bar dashboard was, as a
DevHub page, in a card over the status bar's word or in a pane beside the one you were in (every action on a key,
`<Tab>` between its parts):

- the state, the account and plan; sign in (`s`) or out (`S`), and the
  server's own command for its state (`r`); a sign-in under way with its
  code (`y` copies it, `o` opens GitHub's page, `c` forgets it);
- **Suggestions**: on or off everywhere, for the file's language and for
  its buffer, each with where its value comes from; `<CR>` or `<Space>`
  turns a row over, `x` drops the language's or the buffer's value so the
  one under it shows through. For this run, as the commands;
- **Usage**: the plan, a bar for each of code completions, chat messages
  and premium requests with the share used (how many are left, on a plan
  billed by tokens), and the reset date; `R` reads it again, what was known standing meanwhile;
- the last error, once there was one, and `:lsp trace copilot` for the server's messages.

**The usage** is what Copilot's server answers for your account: the plan,
for code completions, chat messages and premium requests the share used
(or unlimited; on a plan billed by tokens, also how many are left), and
the reset date; what the server does not give is said as not given. It is
asked when Copilot's state changes while signed in (a sign-in, a warning),
when the server says it changed, when the dashboard opens, and on `R`;
signed out there is none. It is shown in the language item's tooltip and
on the dashboard.

The keys are DevHub's (its Editor draws the ghost text for any language
server that offers it).

## Settings

```toml
# settings.toml
[extensions."statiolake/copilot.devhub"]
version = "v0.4.0"   # a release tag; required
```

Its own settings are DevHub's settings tree's, under `[copilot]` in your
`editor-settings.toml` (beside `settings.toml`), not in the table above
(DevHub refuses a `settings` key there). All four are yours alone: a
Workspace's own files do not set them (unless you trust its folder).
`enabled` also takes a value per language and per buffer.

```toml
# editor-settings.toml
[copilot]
enabled = true            # false: off for every file with no value of its own
proxy = ""                # "http://proxy.example:8080", empty for none
proxy_strict_ssl = true
enterprise_uri = ""       # "https://example.ghe.com", empty for github.com

[language.markdown.copilot]
enabled = false           # off for Markdown, whatever [copilot] says
```

It needs a DevHub whose extension settings take the language and buffer
scopes and whose client serves a server per document (`enabledBy`).



## Developing

```sh
pnpm install          # @devhub/api from DevHub's repository
pnpm check            # tsc
pnpm test             # against a fake Copilot server
pnpm server           # fetch the pinned Copilot server into server/
COPILOT_REAL_SERVER=1 pnpm test   # also against it, signed out
scripts/devhub-extension.sh       # devhub-extension.tgz, as the release packs it
```

CI builds and packs the extension with esbuild alone (no `@devhub/api`, no
token). A `v*` tag equal to the manifest's `version` publishes
`devhub-extension.tgz` and its `SHA256SUMS` as that tag's release, an
immutable one (`.github/workflows/release.yml`,
`scripts/publish-release.sh`: a draft, its assets, then published), which
DevHub requires. Turn on immutable releases in the repository's settings
first.
The same workflow can be started by hand on the default branch's newest
commit, once its CI is green (Actions > Release > Run workflow, with
`version` = `vX.Y.Z`): it makes the tag itself, last, with the commit's
subject as the release notes. `dry_run`, on by default, builds and checks
everything and publishes nothing.

The vendored server is `@github/copilot-language-server`, MIT, © GitHub
(`server/LICENSE` in the release). Its version and sha512 are pinned in
`package.json` (`copilotLanguageServer`).
