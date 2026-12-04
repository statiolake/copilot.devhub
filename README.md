# copilot.devhub

GitHub Copilot for DevHub's Editor: inline suggestions (ghost text) while
you type in insert mode, and the sign-in, from GitHub's own
[Copilot language server](https://www.npmjs.com/package/@github/copilot-language-server).
The design is [`docs/design.md`](docs/design.md).

## What it needs

- A DevHub with the extension host protocol 4 (a part's `initializationOptions`
  and `settings` for its server, `languages.setStatus`, and a server's
  `window/showDocument` of a web page opened in DevHub's browser).
- A GitHub account with Copilot (Copilot Free included).

## Using it

| Keys and commands | What |
| --- | --- |
| `<Tab>` | accept the suggestion |
| `<D-Right>` | accept its next word |
| `<M-]>` `<D-]>` / `<M-[>` `<D-[>` | the next / previous suggestion (asks for one when none is shown) |
| `<C-]>` | dismiss it (leaving insert mode or moving does too) |
| `:Copilot` | Copilot's page: its state, sign in (`s`), sign out (`S`) |
| `:Copilot signin` | sign in: the code is put on the clipboard; GitHub's page opens in DevHub's browser |
| `:Copilot signout`, `:Copilot status` | what they say |

The Editor's language item says Copilot's state (`copilot: You are not
signed into GitHub.`). While signed out, no suggestion is asked for.

The keys are DevHub's (its Editor draws the ghost text for any language
server that offers it).

## Settings

```toml
[extensions."statiolake/copilot.devhub"]
version = "v0.1.0"   # a release tag; required
settings = { proxy = "", proxy_strict_ssl = true, enterprise_uri = "" }
# proxy: "http://proxy.example:8080", empty for none
# enterprise_uri: "https://example.ghe.com", empty for github.com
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
`devhub-extension.tgz` and its `SHA256SUMS` as that tag's release.

The vendored server is `@github/copilot-language-server`, MIT, © GitHub
(`server/LICENSE` in the release). Its version and sha512 are pinned in
`package.json` (`copilotLanguageServer`).
