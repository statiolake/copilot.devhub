/**
 * Copilot's `ui` part: a Worker of DevHub's UI part runner, listed to start
 * with DevHub (`startup`) so that it hears the server's first status; a
 * DevHub that starts it only when it is first used (its page, a command)
 * has it ask the server instead (`Copilot.probe`). Whether a file is
 * served is DevHub's, by the setting `enabled` (the manifest's
 * `enabledBy`). One `Copilot` for all of DevHub (its server is DevHub's, on this Mac), the
 * `:Copilot` commands and palette entries, and a dashboard per Editor
 * that opens it.
 */
import type { ExtensionContext, PartModule } from "@devhub/api";
import { Copilot, type Scope } from "./copilot.js";
import { CopilotPage } from "./page.js";

/** The switches' scopes, as the commands name them after their id. */
const SCOPES: Readonly<Record<string, Scope>> = {
  "--language": "language",
  "--buffer": "buffer",
};

const part: PartModule = {
  activate(ctx: ExtensionContext) {
    const say = (text: string): void => {
      ctx.ui.notify("error", text);
    };
    const copilot = new Copilot({
      languages: ctx.languages,
      notify: (kind, text) => {
        ctx.ui.notify(kind, text);
      },
      ask: (question, answers) => ctx.ui.ask(question, answers),
      onDidChangeActive: (fn) => ctx.ui.onDidChangeActive(fn),
      copy: (text) => ctx.clipboard.write(text),
      setting: (name, at) => ctx.settings.get(name, at),
      setSetting: (name, value, at) => ctx.settings.set(name, value, at),
      onDidChangeSettings: (fn) => ctx.settings.onDidChange(fn),
      log: ctx.log,
    });
    void copilot.probe();

    // `:Copilot <id>` and the palette's entries, each bindable as
    // `ext:statiolake/copilot.devhub:<id>` (`:Copilot` alone opens the
    // dashboard too). A failure is the command's: DevHub says it, and the
    // dashboard keeps it as the last error.
    const kept = async (run: () => void | Promise<void>): Promise<void> => {
      try {
        await run();
      } catch (failure: unknown) {
        copilot.noteError(
          failure instanceof Error ? failure.message : String(failure),
        );
        throw failure;
      }
    };
    const command = (id: string, run: () => void | Promise<void>): void => {
      ctx.commands.register(id, (args) => {
        if (args.length > 0)
          throw new Error(`:Copilot ${id} takes no words, not ${args.join(" ")}`);
        return kept(run);
      });
    };
    // The switches: everywhere, or `--language` / `--buffer` for the
    // file an Editor last showed.
    const switched = (id: string, to: boolean | "toggle"): void => {
      ctx.commands.register(
        id,
        (args) => {
          const scope = args.length === 1 ? SCOPES[args[0]!] : undefined;
          if (args.length > 0 && scope === undefined)
            throw new Error(
              `:Copilot ${id} takes only --language or --buffer, not ${args.join(" ")}`,
            );
          return kept(() => copilot.setEnabled(to, scope ?? "everywhere"));
        },
        (before) => (before.length === 0 ? Object.keys(SCOPES) : []),
      );
    };
    // The dashboard, where the last file an Editor showed is (the click
    // on the status bar's word comes from that Editor).
    command("dashboard", async () => {
      const workspace =
        copilot.workspace ?? (await ctx.ui.active())?.workspace.id;
      if (workspace === undefined)
        throw new Error(
          "no Editor has shown a file yet: open one, then :Copilot dashboard",
        );
      await ctx.pages.show(workspace);
    });
    command("signin", () => copilot.signIn());
    command("signout", () => copilot.signOut());
    switched("enable", true);
    switched("disable", false);
    switched("toggle", "toggle");

    ctx.pages.onOpen((page) => {
      const shown = new CopilotPage(page, copilot, say);
      page.onDidClose(() => {
        shown.dispose();
      });
    });
  },
};

export const { activate } = part;
