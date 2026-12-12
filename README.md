# copilot.devhub

GitHub Copilot for DevHub's Editor: inline suggestions (ghost text) while
you type in insert mode, turning it on and off, its usage, and the
sign-in, from GitHub's own
[Copilot language server](https://www.npmjs.com/package/@github/copilot-language-server).
The design is [`docs/design.md`](docs/design.md).

## What it needs

- A DevHub with extension API 3 (`apiVersion: 3`; DevHub `7270b509` or
  later): another API refuses this release at install.
- A GitHub account with Copilot (Copilot Free included).

## When it runs

The manifest's `activation` is `["startup"]`: the extension is to start
with DevHub, so its `ui` part hears the server's first status and the
Editor's language item says it from the first file. Opening `:Copilot` and
running a command start it too, as for every extension. A part that starts
after the server has spoken (DevHub `7270b509` starts a `ui` part only when
it is first used) asks the server how it stands (`checkStatus`), so the
page and `:Copilot status` are right either way. Its page is an Editor page
(`placement: "editor"`, a buffer `:Copilot` opens and `:q` closes), so it
takes no `page` choice in `settings.toml`: DevHub refuses `page` for it.

## Using it

| Keys and commands | What |
| --- | --- |
| `<Tab>` | accept the suggestion |
| `<D-Right>` | accept its next word |
| `<M-]>` `<D-]>` / `<M-[>` `<D-[>` | the next / previous suggestion (asks for one when none is shown) |
| `<C-]>` | dismiss it (leaving insert mode or moving does too) |
| `:Copilot` | Copilot's page: its state, on or off (`e`), its usage (`u` asks again), sign in (`s`), sign out (`S`) |
| `:Copilot enable`, `:Copilot disable`, `:Copilot toggle` | turn Copilot on or off, for this run of DevHub |
| `:Copilot usage` | ask for the usage again and say it in one line |
| `:Copilot signin` | sign in: the code is put on the clipboard; GitHub's page opens in DevHub's browser |
| `:Copilot signout`, `:Copilot status` | what they say |

Each is also a palette entry, and a command a key can be bound to,
`ext:statiolake/copilot.devhub:<id>`:

```toml
# settings.toml
[[keybindings]]
keys = "<D-q>C"
in = ["global"]
command = "ext:statiolake/copilot.devhub:toggle"
```

**On and off.** Copilot is on or off, one fact for all of DevHub: the
value `:Copilot enable`, `disable` or `toggle` set for this run, else your
setting `enabled` (below; on by default). A command's value is kept only
while it differs from your setting, so turning Copilot back to what your
setting says follows the setting again; it is gone when DevHub quits, as
`:setglobal`'s is. Off, DevHub asks Copilot's server for nothing (DevHub
withholds the server), from DevHub's start when the setting says off.

**The language item** in the Editor's status bar says exactly one of, in
this order: `off`; signed out (`You are not signed into GitHub.`, in the
error colour: no suggestion is asked for); the server's warning; `working`
(a suggestion is being made); the server's word for a file it ignores;
`ready`. Its tooltip says how it is switched and why, and the usage.

**The usage** is what Copilot's server answers for your account: the plan,
for code completions, chat messages and premium requests the share used
(or unlimited; on a plan billed by tokens, also how many are left), and
the reset date; what the server does not give is said as not given. It is
asked when Copilot's state changes while signed in (a sign-in, a warning),
when the page opens, and on `:Copilot usage` or `u`; signed out there is
none. It is shown in the language item's tooltip and on the page.

Not here: turning Copilot off for one buffer or one language. DevHub can
withhold a part's server only as a whole, and a part cannot tell in which
Workspace's Editor the person is typing, so it cannot be done soundly
here (`docs/design.md`).

The keys are DevHub's (its Editor draws the ghost text for any language
server that offers it).

## Settings

```toml
# settings.toml
[extensions."statiolake/copilot.devhub"]
version = "v0.3.0"   # a release tag; required
```

Its own settings are DevHub's settings tree's, under `[copilot]` in your
`editor-settings.toml` (beside `settings.toml`), not in the table above
(DevHub refuses a `settings` key there). All four are yours alone: a
Workspace's own files do not set them.

```toml
# editor-settings.toml
[copilot]
enabled = true            # false: off from DevHub's start (:Copilot enable turns it on for the run)
proxy = ""                # "http://proxy.example:8080", empty for none
proxy_strict_ssl = true
enterprise_uri = ""       # "https://example.ghe.com", empty for github.com
```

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

The vendored server is `@github/copilot-language-server`, MIT, © GitHub
(`server/LICENSE` in the release). Its version and sha512 are pinned in
`package.json` (`copilotLanguageServer`).
